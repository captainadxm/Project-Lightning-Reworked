// Import de bibliothèque Steam / Epic Games / GOG — canaux IPC « importacion:* ».
// Nouveau module : ne modifie ni biblioteca.db, ni les gestionnaires de téléchargement, ni le bypass.
// Données dans userData/store-import.json (fichier à part, ignoré par l'app d'origine en cas de retour arrière).
// Chaque store est derrière un interrupteur, DÉSACTIVÉ par défaut : sans action de l'utilisateur,
// la bibliothèque est exactement celle d'avant.
'use strict';

const { ipcMain, app, shell, BrowserWindow } = require('electron');
const fsp = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const scanners = require('./store-import/scanners');
// Visuels HD (Steam GetItems, IGDB via le proxy de l'app) et flux des mises en avant.
let medios = null;
try { medios = require('./media-lookup'); } catch (e) { console.warn('[importacion] recherche de visuels indisponible:', e?.message || e); }
let heroFeed = null;
try { heroFeed = require('./hero-feed'); } catch (e) { console.warn('[importacion] flux des mises en avant indisponible:', e?.message || e); }
// Options de lancement par jeu (module partagé avec biblioteca-ipc.js pour les jeux natifs).
let opciones = null;
try { opciones = require('./launch-options'); } catch (e) { console.warn('[importacion] options de lancement indisponibles:', e?.message || e); }

const STORES = ['steam', 'epic', 'gog'];

// ─── Ce qui n'est pas un jeu (masqué par défaut, réaffichable) ───
// Composants que Steam installe lui-même : redistribuables, runtimes Linux, Proton, SteamVR.
const STEAM_OUTILS = new Set([228980, 1070560, 1391110, 1628350, 1493710, 1887720, 2180100, 2348590, 2805730,
    1161040, 1826330, 250820, 961940, 930400, 996510, 1054830, 1113280, 1245040, 1420170, 1580130]);
// Types Steam considérés comme des jeux : jeu, démo, mod, bêta. Le reste (logiciel, outil, musique,
// vidéo, DLC…) est masqué — ex. Wallpaper Engine est un « logiciel ».
const TIPOS_JUEGO = new Set([0, 1, 2, 12]);
const NO_JUEGO_RE = /\b(redistributables?|steamworks common|steam linux runtime|proton( experimental| hotfix| \d)|steamvr|soundtrack|dedicated server|sdk|wallpaper engine)\b/i;
const REINTENTO_TIPO = 30 * 864e5;

function noEsJuego(j) {
    if (!j) return false;
    if (j.store === 'steam') {
        if (STEAM_OUTILS.has(Number(j.storeId))) return true;
        if (typeof j.steamTipo === 'number' && !TIPOS_JUEGO.has(j.steamTipo)) return true;
    }
    return NO_JUEGO_RE.test(String(j.nombre || ''));
}
/** Choix explicite de l'utilisateur d'abord ; sinon masqué seulement si ce n'est pas un jeu. */
const estaOculto = (j) => (typeof j.oculto === 'boolean' ? j.oculto : noEsJuego(j));
const DATA_PATH = () => path.join(app.getPath('userData'), 'store-import.json');

const STORE_INFO = {
    steam: { proceso: 'steam.exe', protocolo: 'HKCR\\steam\\shell\\open\\command' },
    epic: { proceso: 'epicgameslauncher.exe', protocolo: 'HKCR\\com.epicgames.launcher\\shell\\open\\command' },
    gog: { proceso: 'galaxyclient.exe', protocolo: null }
};

let estado = null;          // données en mémoire
let escaneo = null;         // promesse du scan en cours (un seul à la fois)

function datosVacios() {
    return { version: 1, ajustes: { steam: false, epic: false, gog: false }, juegos: {}, ultimoEscaneo: null, ocultosNativos: {} };
}

async function cargar() {
    if (estado) return estado;
    try {
        const d = JSON.parse(await fsp.readFile(DATA_PATH(), 'utf8'));
        estado = { ...datosVacios(), ...d, ajustes: { ...datosVacios().ajustes, ...(d.ajustes || {}) }, juegos: d.juegos || {}, ocultosNativos: d.ocultosNativos || {} };
    } catch {
        estado = datosVacios();
    }
    return estado;
}

async function guardar() {
    const file = DATA_PATH();
    const tmp = file + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(estado, null, 1), 'utf8');
    await fsp.rename(tmp, file); // écriture atomique
}

function broadcast(canal, data) {
    for (const w of BrowserWindow.getAllWindows()) {
        try { if (!w.isDestroyed()) w.webContents.send(canal, data); } catch {}
    }
}

function resumen() {
    const porStore = {};
    for (const s of STORES) porStore[s] = { instalados: 0, ausentes: 0 };
    for (const j of Object.values(estado.juegos)) {
        if (!porStore[j.store]) continue;
        if (j.estado === 'instalado') porStore[j.store].instalados++;
        else porStore[j.store].ausentes++;
    }
    return { ajustes: { ...estado.ajustes }, porStore, ultimoEscaneo: estado.ultimoEscaneo, escaneando: Boolean(escaneo) };
}

/** Fusion d'un résultat de scan. Clé unique = store + identifiant de store (jamais le titre). */
function fusionar(res, ahora) {
    const informe = { store: res.store, estado: res.estado, detalle: res.detalle || null, encontrados: 0, nuevos: 0, ausentes: 0, recuperados: 0,
        avertissements: res.avertissements || [], dossiers: res.dossiers || [] };
    if (res.estado === 'erreur') return informe; // on ne touche à rien si la lecture a échoué

    const vistos = new Set();
    for (const g of res.juegos || []) {
        const key = `${g.store}:${g.storeId}`;
        vistos.add(key);
        const prev = estado.juegos[key];
        const nuevoEstado = g.presente ? 'instalado' : 'absent';
        if (!prev) informe.nuevos++;
        else if (prev.estado === 'absent' && nuevoEstado === 'instalado') informe.recuperados++;
        estado.juegos[key] = {
            ...(prev || {}),
            key, store: g.store, storeId: g.storeId, nombre: g.nombre,
            installPath: g.installPath, tamano: g.tamano,
            cover: g.cover, hero: g.hero, logo: g.logo,
            ejecutable: g.ejecutable || null,
            lastPlayed: Math.max(Number(prev?.lastPlayed) || 0, Number(g.lastPlayed) || 0),
            agregadoEn: prev?.agregadoEn || ahora,
            estado: nuevoEstado,
            ausenteDesde: nuevoEstado === 'absent' ? (prev?.ausenteDesde || ahora) : null
        };
        if (nuevoEstado === 'instalado') informe.encontrados++;
        else informe.ausentes++;
    }
    // Déjà connus mais plus trouvés (désinstallés, ou store disparu) → « absent », jamais supprimés.
    for (const [key, j] of Object.entries(estado.juegos)) {
        if (j.store !== res.store || vistos.has(key)) continue;
        if (j.estado !== 'absent') { j.estado = 'absent'; j.ausenteDesde = ahora; }
        informe.ausentes++;
    }
    return informe;
}

async function escanear() {
    if (escaneo) return escaneo;
    escaneo = (async () => {
        await cargar();
        const ahora = Date.now();
        const activos = STORES.filter((s) => estado.ajustes[s]);
        const informes = {};
        broadcast('importacion:progreso', { fase: 'inicio', stores: activos });
        for (const store of activos) {
            const onProgress = (p) => broadcast('importacion:progreso', { fase: 'store', ...p });
            let res;
            try {
                if (store === 'steam') res = await scanners.scanSteam({ onProgress });
                else if (store === 'epic') res = await scanners.scanEpic({ onProgress });
                else {
                    const galaxy = await scanners.findGogGalaxy();
                    const extra = galaxy ? [path.join(path.dirname(galaxy), 'Games')] : [];
                    res = await scanners.scanGog({ onProgress, extraDirs: extra });
                }
            } catch (err) {
                res = { store, estado: 'erreur', detalle: String(err?.message || err), juegos: [], avertissements: [] };
            }
            informes[store] = fusionar(res, ahora);
            broadcast('importacion:progreso', { fase: 'store-fin', store, informe: informes[store] });
        }
        // Jeux ajoutés à la main : présents si leur exécutable existe encore.
        for (const j of Object.values(estado.juegos)) {
            if (j.store !== 'local') continue;
            const ok = await existe(j.ejecutable?.ruta);
            if (!ok && j.estado !== 'absent') { j.estado = 'absent'; j.ausenteDesde = ahora; }
            if (ok) { j.estado = 'instalado'; j.ausenteDesde = null; }
        }
        estado.ultimoEscaneo = { en: ahora, duracionMs: Date.now() - ahora, informes };
        await guardar();
        broadcast('importacion:progreso', { fase: 'fin' });
        enriquecerMedios().catch(() => {});   // en arrière-plan, n'allonge pas l'analyse
        return { ...resumen(), informes };
    })();
    try { return await escaneo; } finally { escaneo = null; }
}

/** Forme attendue par biblioteca.js (mêmes noms de champs que la table juegos). */
function aJuegoBiblioteca(j) {
    return {
        id: j.key,
        nombre: j.nombre,
        origen_store: j.store,
        store_id: j.storeId,
        estado_store: j.estado,
        steam_id: j.store === 'steam' ? Number(j.storeId) : null,
        cover_url: (esLocal(j.cover) ? j.cover : null) || j.medios?.portada || j.cover || null,
        art_url: (esLocal(j.hero) ? j.hero : null) || j.medios?.heroe || j.hero || null,
        logo_url: j.logo || null,
        install_path: j.installPath || null,
        tamano: j.tamano || null,
        instalado: j.estado === 'instalado' ? 1 : 0,
        ruta_ejecutable: null,
        descripcion: null, genero: null, anio: null,
        horas_jugadas: 0,
        last_played: Number(j.lastPlayed) || 0,
        fecha_agregado: Number(j.agregadoEn) || 0,
        oculto: estaOculto(j),
        oculto_auto: typeof j.oculto !== 'boolean' && noEsJuego(j)
    };
}

async function protocoloRegistrado(store) {
    const key = STORE_INFO[store]?.protocolo;
    if (!key) return true;
    return Boolean(await scanners.regQuery(key));
}

const existe = (p) => (p ? fsp.access(p).then(() => true, () => false) : Promise.resolve(false));
const esCarpeta = (p) => (p ? fsp.stat(p).then((st) => st.isDirectory(), () => false) : Promise.resolve(false));
const visible = (j) => j && (j.store === 'local' || Boolean(estado.ajustes[j.store]));
const separar = (t) => (opciones ? opciones.separarArgumentos(t) : String(t || '').split(/\s+/).filter(Boolean));

/** Lance un exécutable détaché ; rejette si le fichier ne peut pas démarrer (ENOENT, accès refusé…). */
function lanzarDirecto(ruta, args, cwd) {
    return new Promise((resolve, reject) => {
        let child;
        try { child = spawn(ruta, args, { cwd: cwd || path.dirname(ruta), detached: true, stdio: 'ignore' }); }
        catch (err) { reject(err); return; }
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(child.pid); });
    });
}

async function lanzar({ key, iniciarStore = false } = {}) {
    await cargar();
    const j = estado.juegos[String(key || '')];
    if (!visible(j)) return { ok: false, codigo: 'DESCONOCIDO' };
    const presente = j.store === 'local' ? await existe(j.ejecutable?.ruta) : await esCarpeta(j.installPath);
    if (!presente) {
        j.estado = 'absent'; j.ausenteDesde = j.ausenteDesde || Date.now();
        await guardar();
        return { ok: false, codigo: 'JUEGO_AUSENTE', store: j.store };
    }

    const extra = opciones ? opciones.getArgumentos(j.key) : [];
    // Lancement direct par l'exécutable : jeux locaux, et Epic / GOG quand des options sont saisies
    // (leurs liens de lancement n'acceptent pas d'arguments).
    let directo = j.store === 'local' || (extra.length > 0 && (j.store === 'epic' || j.store === 'gog'));
    let galaxy = null;
    if (j.store === 'gog' && !directo) {
        galaxy = await scanners.findGogGalaxy();
        if (!galaxy) directo = true;
    }

    if (!directo) {
        if (!(await protocoloRegistrado(j.store))) return { ok: false, codigo: 'STORE_AUSENTE', store: j.store };
        const procesos = await scanners.listProcesses();
        const abierto = procesos.has(STORE_INFO[j.store].proceso);
        if (!abierto && !iniciarStore) return { ok: false, codigo: 'STORE_CERRADO', store: j.store };
    }

    try {
        if (directo) {
            if (!j.ejecutable?.ruta) return { ok: false, codigo: 'SIN_EJECUTABLE', store: j.store };
            await lanzarDirecto(j.ejecutable.ruta, [...separar(j.ejecutable.argumentos), ...extra], j.ejecutable.directorio);
        } else if (j.store === 'steam') {
            if (extra.length) {
                // Équivalent des « options de lancement » de Steam, sans écrire dans la configuration de Steam.
                const root = await scanners.findSteamRoot();
                const steamExe = root ? path.join(root, 'steam.exe') : null;
                if (!steamExe || !(await existe(steamExe))) return { ok: false, codigo: 'STORE_AUSENTE', store: 'steam' };
                await lanzarDirecto(steamExe, ['-applaunch', String(j.storeId), ...extra], root);
            } else {
                await shell.openExternal(`steam://rungameid/${encodeURIComponent(j.storeId)}`);
            }
        } else if (j.store === 'epic') {
            await shell.openExternal(`com.epicgames.launcher://apps/${encodeURIComponent(j.storeId)}?action=launch&silent=true`);
        } else {
            // GOG Galaxy : lancement par le client (l'URI goggalaxy:// n'ouvre que la fiche du jeu).
            await lanzarDirecto(galaxy, ['/command=runGame', `/gameId=${j.storeId}`, `/path=${j.installPath}`], path.dirname(galaxy));
        }
    } catch (err) {
        return { ok: false, codigo: 'ERROR', store: j.store, detalle: String(err?.message || err) };
    }
    j.lastPlayed = Date.now();
    await guardar();
    return { ok: true, store: j.store, directo, argumentos: extra };
}

const NOMBRES_GENERICOS = /^(game|launcher|start|play|run|client|main|app|setup)(-?win(32|64)|-?x64|-?shipping)?$/i;

/** Ajoute un jeu à la main à partir de son exécutable (jeu installé ailleurs, jeu créé par l'utilisateur…). */
async function agregarLocal({ ruta } = {}) {
    await cargar();
    const exe = path.normalize(String(ruta || '').trim());
    if (!exe || !(await existe(exe))) return { ok: false, codigo: 'NO_EXISTE' };
    if (process.platform === 'win32' && !/\.exe$/i.test(exe)) return { ok: false, codigo: 'NO_EXE' };
    const key = 'local:' + crypto.createHash('sha1').update(exe.toLowerCase()).digest('hex').slice(0, 12);
    const base = path.basename(exe).replace(/\.exe$/i, '');
    const nombre = NOMBRES_GENERICOS.test(base) ? path.basename(path.dirname(exe)) : base;
    if (estado.juegos[key]) return { ok: false, codigo: 'EXISTE', juego: estado.juegos[key].nombre, key };
    let tamano = null;
    try { tamano = (await fsp.stat(exe)).size; } catch {}
    estado.juegos[key] = {
        key, store: 'local', storeId: key.slice(6), nombre, installPath: path.dirname(exe), tamano,
        cover: null, hero: null, logo: null,
        ejecutable: { ruta: exe, argumentos: '', directorio: path.dirname(exe) },
        lastPlayed: 0, agregadoEn: Date.now(), estado: 'instalado', ausenteDesde: null
    };
    await guardar();
    return { ok: true, key, juego: nombre };
}

async function quitarLocal(key) {
    await cargar();
    const j = estado.juegos[String(key || '')];
    if (!j || j.store !== 'local') return { ok: false };
    delete estado.juegos[j.key];
    await guardar();
    try { opciones?.setTexto(j.key, ''); } catch {}
    return { ok: true };
}

const esLocal = (u) => typeof u === 'string' && u.startsWith('file:');
const REINTENTO_MEDIOS = 7 * 864e5;
let enriqueciendo = null;

/**
 * Jaquette et visuel HD pour les jeux qui n'en ont pas en local :
 *  - Steam : library_capsule_2x / library_hero_2x (API GetItems), y compris pour les jeux récents absents de l'ancien CDN ;
 *  - Epic, GOG, jeux locaux : jaquette et artwork IGDB, uniquement si le nom est identique (jamais une mauvaise jaquette).
 * Un essai par jeu tous les 7 jours au plus.
 */
async function enriquecerMedios() {
    if (!medios || enriqueciendo) return enriqueciendo;
    enriqueciendo = (async () => {
        await cargar();
        const ahora = Date.now();
        const candidatos = Object.values(estado.juegos).filter((j) => visible(j)
            && !(esLocal(j.cover) && esLocal(j.hero))
            && !(j.mediosIntento && ahora - j.mediosIntento < REINTENTO_MEDIOS));
        // Type d'appli Steam (jeu, logiciel, outil…) pour masquer ce qui n'est pas un jeu.
        const sinTipo = Object.values(estado.juegos).filter((j) => visible(j) && j.store === 'steam'
            && !(j.tipoIntento && ahora - j.tipoIntento < REINTENTO_TIPO));
        if (!candidatos.length && !sinTipo.length) return 0;
        let cambios = 0;
        const steam = candidatos.filter((j) => j.store === 'steam');
        if (steam.length || sinTipo.length) {
            try {
                const det = await medios.steamItems([...new Set([...steam, ...sinTipo].map((j) => j.storeId))]);
                for (const j of sinTipo) {
                    const d = det.get(Number(j.storeId));
                    const antes = estaOculto(j);
                    j.steamTipo = d && typeof d.tipo === 'number' ? d.tipo : null;
                    j.tipoIntento = ahora;
                    if (estaOculto(j) !== antes) cambios++;
                }
                for (const j of steam) {
                    const d = det.get(Number(j.storeId));
                    j.mediosIntento = ahora;
                    if (d && (d.portada || d.heroe)) { j.medios = { portada: d.portada, heroe: d.heroe, fuente: 'steam', en: ahora }; cambios++; }
                }
            } catch (e) { console.warn('[importacion] visuels Steam indisponibles:', e?.message || e); }
        }
        for (const j of candidatos.filter((x) => x.store !== 'steam')) {
            try {
                const g = await medios.igdbPorNombre(j.nombre);
                j.mediosIntento = ahora;
                if (g) { j.medios = { portada: g.portada, heroe: g.heroe, fuente: 'igdb', igdbId: g.igdbId, en: ahora }; cambios++; }
            } catch (e) { console.warn('[importacion] visuels IGDB indisponibles pour', j.nombre, e?.message || e); }
        }
        await guardar();
        if (cambios) broadcast('importacion:medios-actualizados', { cambios });
        return cambios;
    })();
    try { return await enriqueciendo; } finally { enriqueciendo = null; }
}

function registrarImportacionIPC() {
    ipcMain.handle('importacion:getEstado', async () => { await cargar(); return resumen(); });

    ipcMain.handle('importacion:setStore', async (_e, { store, activo } = {}) => {
        await cargar();
        if (!STORES.includes(store)) throw new Error('Store inconnu');
        estado.ajustes[store] = Boolean(activo);
        await guardar();
        return resumen();
    });

    ipcMain.handle('importacion:escanear', async () => escanear());

    // Par défaut sans les jeux masqués (mises en avant, ancien appel) ; la bibliothèque demande tout.
    ipcMain.handle('importacion:getJuegosBiblioteca', async (_e, opts = {}) => {
        await cargar();
        const lista = Object.values(estado.juegos).filter(visible);
        return (opts && opts.incluirOcultos ? lista : lista.filter((j) => !estaOculto(j))).map(aJuegoBiblioteca);
    });

    // Masquer / réafficher un jeu. Jeux natifs : liste à part ici, biblioteca.db n'est jamais modifiée.
    ipcMain.handle('importacion:getOcultosNativos', async () => {
        await cargar();
        return Object.keys(estado.ocultosNativos).filter((k) => estado.ocultosNativos[k]);
    });
    ipcMain.handle('importacion:setOculto', async (_e, { clave, nativo = false, oculto } = {}) => {
        await cargar();
        const k = String(clave ?? '');
        if (!k) throw new Error('Jeu invalide');
        if (nativo) {
            if (oculto) estado.ocultosNativos[k] = true; else delete estado.ocultosNativos[k];
        } else {
            const j = estado.juegos[k];
            if (!j) throw new Error('Jeu inconnu');
            j.oculto = Boolean(oculto);
        }
        await guardar();
        return { ok: true };
    });

    ipcMain.handle('importacion:lanzar', async (_e, payload) => lanzar(payload));
    ipcMain.handle('importacion:enriquecerMedios', async () => enriquecerMedios());
    try { heroFeed?.registrarHeroIPC(); } catch (e) { console.error('[importacion] flux des mises en avant : IPC impossible', e); }
    try { require('./hw-info').registrarHwIPC(); } catch (e) { console.error('[importacion] pastille de compatibilité : IPC impossible', e); }
    try { require('./mods-manager').registrarModsIPC(); } catch (e) { console.error('[importacion] gestionnaire de mods : IPC impossible', e); }
    try { require('./integrity').registrarIntegridadIPC({ obtenerJuegoImportado }); } catch (e) { console.error('[importacion] intégrité : IPC impossible', e); }
    setTimeout(() => enriquecerMedios().catch(() => {}), 15000).unref?.();
    ipcMain.handle('importacion:agregarLocal', async (_e, payload) => agregarLocal(payload));
    ipcMain.handle('importacion:quitarLocal', async (_e, key) => quitarLocal(key));
    // Options de lancement (tous les jeux) : enregistrées ici pour ne pas toucher davantage à main.js.
    try { opciones?.registrarOpcionesLanzamientoIPC(); } catch (e) { console.error('[importacion] options de lancement : IPC impossible', e); }

    ipcMain.handle('importacion:abrirCarpeta', async (_e, key) => {
        await cargar();
        const j = estado.juegos[String(key || '')];
        if (!j?.installPath) return { ok: false };
        const err = await shell.openPath(j.installPath);
        return { ok: !err, error: err || null };
    });
}

// [design] lecture seule, pour la vérification d'intégrité (integrity.js)
async function obtenerJuegoImportado(key) { await cargar(); const j = estado.juegos[String(key || '')]; return j ? { store: j.store, storeId: j.storeId, nombre: j.nombre, installPath: j.installPath || null } : null; }

module.exports = { registrarImportacionIPC, obtenerJuegoImportado };
