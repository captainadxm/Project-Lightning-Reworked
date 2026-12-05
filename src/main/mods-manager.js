// [design] Gestionnaire de mods — canaux IPC « mods:* ».
// • Clé API Nexus Mods FACULTATIVE, chiffrée par Windows (safeStorage) dans userData/mods/config.json,
//   envoyée uniquement à api.nexusmods.com.
// • Liens « nxm:// » (bouton « Mod Manager Download » du site) : l'app ne les prend en charge que si l'utilisateur
//   l'active (interrupteur désactivé par défaut). L'association précédente (Vortex, MO2…) est sauvegardée et
//   remise en place quand on désactive. Un lien nxm contient une autorisation temporaire (key + expires) :
//   le téléchargement marche donc aussi en compte gratuit.
// • Archives .zip / .7z / .rar décompressées par le 7z.exe déjà livré avec l'app, dans une zone de préparation.
// • Installateurs FOMOD : fomod/ModuleConfig.xml est analysé et l'écran de choix est proposé à l'utilisateur.
// • Déploiement par LIEN DUR quand le volume le permet (instantané, sans doubler l'espace), sinon copie.
//   Tout fichier du jeu écrasé par un mod est sauvegardé, puis remis en place au retrait.
// • Conflits calculés par fichier, profils de mods, liste de plugins (plugins.txt / loadorder.txt),
//   vérification des mises à jour et navigation Nexus Mods intégrée.
// Arborescence : userData/mods/<domaine>/{etat.json, archives/, staging/<id>/, respaldo/}
'use strict';

const { ipcMain, app, net, dialog, shell, safeStorage, BrowserWindow } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const locator = require('./game-locator');
const nexusDomain = require('./nexus-domain');
const fomodLib = require('./fomod');
const navegadorNexus = require('./nexus-browser');

const API = 'https://api.nexusmods.com/v1';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const RAIZ = () => path.join(app.getPath('userData'), 'mods');
const CONFIG = () => path.join(RAIZ(), 'config.json');
const DOMINIO_OK = /^[a-z0-9_-]{2,64}$/;
const EXT_PLUGIN = /\.(esp|esm|esl)$/i;

// Jeux connus : sous-dossier de déploiement + dossier LocalAppData où le jeu lit plugins.txt.
// `sub: ''` = racine du jeu (archives qui contiennent déjà data/, bin/, archive/…).
const JUEGOS = {
    skyrimspecialedition: { sub: 'Data', plugins: 'Skyrim Special Edition' },
    skyrim: { sub: 'Data', plugins: 'Skyrim' },
    fallout4: { sub: 'Data', plugins: 'Fallout4' },
    fallout3: { sub: 'Data', plugins: 'Fallout3' },
    newvegas: { sub: 'Data', plugins: 'FalloutNV' },
    oblivion: { sub: 'Data', plugins: 'Oblivion' },
    morrowind: { sub: 'Data Files', plugins: null },
    starfield: { sub: 'Data', plugins: 'Starfield' },
    enderal: { sub: 'Data', plugins: 'Enderal' },
    enderalspecialedition: { sub: 'Data', plugins: 'Enderal Special Edition' },
    cyberpunk2077: { sub: '', plugins: null },
    witcher3: { sub: 'mods', plugins: null },
    baldursgate3: { sub: '', plugins: null },
    stardewvalley: { sub: 'Mods', plugins: null },
    mountandblade2bannerlord: { sub: 'Modules', plugins: null },
    kingdomcomedeliverance2: { sub: 'Mods', plugins: null },
    hogwartslegacy: { sub: '~mods', plugins: null }
};
const SUBCARPETA = Object.fromEntries(Object.entries(JUEGOS).map(([k, v]) => [k, v.sub]));
const LISTAS_NEXUS = { trending: 'trending', nuevos: 'latest_added', actualizados: 'latest_updated' };

// ───────────────────────── Utilitaires ─────────────────────────
function broadcast(canal, data) {
    for (const w of BrowserWindow.getAllWindows()) { try { if (!w.isDestroyed()) w.webContents.send(canal, data); } catch {} }
}
async function leerJSON(p, def) { try { return JSON.parse(await fsp.readFile(p, 'utf8')); } catch { return def; } }
async function escribirJSON(p, d) {
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p + '.tmp', JSON.stringify(d, null, 1), 'utf8');
    await fsp.rename(p + '.tmp', p);
}
const dirDominio = (d) => {
    if (!DOMINIO_OK.test(String(d || ''))) throw new Error('Domaine Nexus invalide');
    return path.join(RAIZ(), d);
};
// Un chemin relatif venu d'une archive ne doit jamais sortir de son dossier.
function dentro(base, rel) {
    const p = path.resolve(base, rel);
    const b = path.resolve(base) + path.sep;
    if (!p.startsWith(b)) throw new Error('Chemin hors du dossier : ' + rel);
    return p;
}
async function listar(dir, base = dir, out = []) {
    let ents = [];
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of ents) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) await listar(p, base, out);
        else if (e.isFile()) out.push(path.relative(base, p));
    }
    return out;
}
async function quitarVacios(dir, tope) {
    // Remonte depuis dir jusqu'à tope (exclu) en supprimant les dossiers devenus vides.
    let d = path.resolve(dir);
    const t = path.resolve(tope);
    while (d.startsWith(t + path.sep)) {
        try { if ((await fsp.readdir(d)).length) break; await fsp.rmdir(d); } catch { break; }
        d = path.dirname(d);
    }
}
async function hashRapido(p) {
    try {
        const st = await fsp.stat(p);
        const h = crypto.createHash('sha1');
        const fd = await fsp.open(p, 'r');
        try {
            const n = Math.min(st.size, 1 << 20);
            const b = Buffer.alloc(n);
            await fd.read(b, 0, n, 0); h.update(b);
            if (st.size > n) { await fd.read(b, 0, n, st.size - n); h.update(b); }
        } finally { await fd.close(); }
        h.update(String(st.size));
        return h.digest('hex');
    } catch { return null; }
}

// ───────────────────────── Déploiement : liens durs ─────────────────────────
// Un lien dur est instantané et ne consomme pas d'espace ; si le volume ne le
// permet pas (autre disque, FAT32…), on retombe sur une copie classique.
async function enlaceDuro(src, dest) {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    try {
        await fsp.rm(dest, { force: true });
        await fsp.link(src, dest);
        return 'link';
    } catch {
        await fsp.copyFile(src, dest);
        return 'copy';
    }
}

// ───────────────────────── FOMOD (module pur : ./fomod.js) ─────────────────────────
const parseXml = fomodLib.parseXml;
const analizarFomodXml = (xml, info) => fomodLib.analizar(xml, info);
async function buscarFomod(staging) {
    let ents = [];
    try { ents = await fsp.readdir(staging, { withFileTypes: true }); } catch { return null; }
    const dir = ents.find((e) => e.isDirectory() && e.name.toLowerCase() === 'fomod');
    if (!dir) return null;
    const base = path.join(staging, dir.name);
    let files = [];
    try { files = await fsp.readdir(base); } catch { return null; }
    const xmlName = files.find((f) => /^moduleconfig\.xml$/i.test(f));
    if (!xmlName) return null;
    const infoName = files.find((f) => /^info\.xml$/i.test(f));
    try {
        const info = infoName ? await fsp.readFile(path.join(base, infoName)).catch(() => null) : null;
        // Lu en binaire : beaucoup d'installateurs sont en UTF-16.
        return analizarFomodXml(await fsp.readFile(path.join(base, xmlName)), info);
    } catch { return null; }
}
// Etat d'un fichier pour les conditions <fileDependency> : Active / Inactive / Missing.
function contextoFomod(e) {
    const activos = new Set(), inactivos = new Set();
    for (const m of e?.mods || []) for (const rel of m.ficheros || []) (m.activo ? activos : inactivos).add(path.basename(rel).toLowerCase());
    let dest = null;
    try { dest = e?.carpetaJuego ? destino(e) : null; } catch {}
    return {
        estadoFichero(nombre) {
            const n = String(nombre || '').replace(/\\/g, '/');
            const b = path.basename(n).toLowerCase();
            if (activos.has(b)) return 'Active';
            if (dest) { try { if (fs.existsSync(dentro(dest, n))) return 'Active'; } catch {} }
            if (inactivos.has(b)) return 'Inactive';
            return 'Missing';
        }
    };
}
// Applique les choix FOMOD puis remplace le staging par le résultat.
// Fichiers requis + options choisies (étapes visibles) + installations conditionnelles,
// copiés par priorité croissante : la priorité la plus haute écrase en dernier.
async function aplicarFomodEnSitio(staging, fomod, seleccion, ctx = {}) {
    const applied = path.join(staging, '.fomod-applied');
    await fsp.rm(applied, { recursive: true, force: true });
    await fsp.mkdir(applied, { recursive: true });
    const copiar = async (entrada) => {
        let src;
        try { src = dentro(staging, String(entrada.source).replace(/\\/g, '/')); } catch { return; }
        const st = await fsp.stat(src).catch(() => null);
        if (!st) return;
        const rel = fomodLib.destinoDe({ ...entrada, carpeta: st.isDirectory() });
        // Dossier : on copie son CONTENU (destination vide = racine du mod).
        if (st.isDirectory()) {
            const destBase = rel ? dentro(applied, rel) : applied;
            await fsp.mkdir(destBase, { recursive: true });
            for (const n of await fsp.readdir(src)) {
                await fsp.cp(path.join(src, n), path.join(destBase, n), { recursive: true, force: true });
            }
            return;
        }
        const dest = dentro(applied, rel);
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        await fsp.copyFile(src, dest);
    };
    const { ficheros } = fomodLib.resolver(fomod, seleccion || {}, ctx);
    for (const e of ficheros) await copiar(e);
    for (const n of await fsp.readdir(staging)) {
        if (n !== '.fomod-applied') await fsp.rm(path.join(staging, n), { recursive: true, force: true });
    }
    for (const n of await fsp.readdir(applied)) await fsp.rename(path.join(applied, n), path.join(staging, n));
    await fsp.rmdir(applied).catch(() => {});
}

// Images du FOMOD (chemins relatifs à l'archive) → chemins absolus existants, pour l'assistant.
async function imagenesFomod(staging, fomod) {
    const out = {};
    const rutas = new Set([fomod?.imagen].filter(Boolean));
    for (const st of fomod?.steps || []) for (const g of st.grupos || []) for (const p of g.plugins || []) if (p.imagen) rutas.add(p.imagen);
    for (const r of rutas) {
        try {
            const abs = dentro(staging, String(r).replace(/\\/g, '/'));
            if (fs.existsSync(abs)) out[r] = abs;
        } catch {}
    }
    return out;
}

// ───────────────────────── Configuration (clé API, nxm) ─────────────────────────
let config = null;
async function cargarConfig() {
    if (!config) config = await leerJSON(CONFIG(), {});
    return config;
}
async function guardarConfig() { await escribirJSON(CONFIG(), config); }

async function leerClave() {
    const c = await cargarConfig();
    if (!c.clave) return null;
    try {
        if (c.claveCifrada && safeStorage.isEncryptionAvailable()) return safeStorage.decryptString(Buffer.from(c.clave, 'base64'));
        return Buffer.from(c.clave, 'base64').toString('utf8');
    } catch { return null; }
}
async function definirClave(clave) {
    const c = await cargarConfig();
    clave = String(clave || '').trim();
    if (!clave) { delete c.clave; delete c.claveCifrada; delete c.usuario; await guardarConfig(); return { ok: true, borrada: true }; }
    const v = await validarClave(clave);
    if (!v.ok) return v;
    const cifrar = safeStorage.isEncryptionAvailable();
    c.clave = (cifrar ? safeStorage.encryptString(clave) : Buffer.from(clave, 'utf8')).toString('base64');
    c.claveCifrada = cifrar;
    c.usuario = { nombre: v.nombre, premium: v.premium };
    await guardarConfig();
    return { ok: true, nombre: v.nombre, premium: v.premium };
}

// ───────────────────────── Réseau ─────────────────────────
function pedir(url, { headers = {}, json = true, timeout = 20000 } = {}) {
    return new Promise((res, rej) => {
        const req = net.request({ url, method: 'GET', redirect: 'follow' });
        for (const [k, v] of Object.entries(headers)) req.setHeader(k, v);
        const t = setTimeout(() => { try { req.abort(); } catch {} rej(new Error('Délai dépassé')); }, timeout);
        const trozos = [];
        req.on('response', (r) => {
            r.on('data', (d) => trozos.push(d));
            r.on('end', () => {
                clearTimeout(t);
                const cuerpo = Buffer.concat(trozos).toString('utf8');
                if (r.statusCode >= 400) {
                    let msg = `HTTP ${r.statusCode}`;
                    try { msg = JSON.parse(cuerpo).message || msg; } catch {}
                    const e = new Error(msg); e.status = r.statusCode; e.cuerpo = cuerpo; return rej(e);
                }
                if (!json) return res(cuerpo);
                try { res(JSON.parse(cuerpo)); } catch (e) { rej(e); }
            });
        });
        req.on('error', (e) => { clearTimeout(t); rej(e); });
        req.end();
    });
}
const cabeceras = (clave) => ({ apikey: clave, 'Application-Name': 'Project Lightning', 'Application-Version': app.getVersion(), Accept: 'application/json' });

async function validarClave(clave) {
    try {
        const u = await pedir(`${API}/users/validate.json`, { headers: cabeceras(clave) });
        return { ok: true, nombre: u.name, premium: !!u.is_premium };
    } catch (e) {
        return { ok: false, error: e.status === 401 ? 'Clé refusée par Nexus Mods' : String(e.message || e) };
    }
}

function descargarArchivo(url, destino, onProgreso) {
    return new Promise((res, rej) => {
        const req = net.request({
            url, method: 'GET', redirect: 'follow',
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                'Accept': '*/*'
            }
        });
        let total = 0, recibido = 0, ultimo = 0;
        const ws = fs.createWriteStream(destino + '.part');
        req.on('response', (r) => {
            if (r.statusCode >= 400) { ws.destroy(); return rej(new Error(`HTTP ${r.statusCode}`)); }
            total = Number(r.headers['content-length'] || 0) || 0;
            r.on('data', (d) => {
                ws.write(d); recibido += d.length;
                const ahora = Date.now();
                if (ahora - ultimo > 250) { ultimo = ahora; onProgreso?.(recibido, total); }
            });
            r.on('end', () => ws.end(async () => {
                try { await fsp.rename(destino + '.part', destino); onProgreso?.(recibido, total); res(destino); } catch (e) { rej(e); }
            }));
            r.on('error', (e) => { ws.destroy(); rej(e); });
        });
        req.on('error', (e) => { ws.destroy(); rej(e); });
        req.end();
    });
}

// ───────────────────────── 7z ─────────────────────────
function ruta7z() {
    const cands = [
        path.join(process.resourcesPath || '', 'binaries', 'win', '7z.exe'),
        path.join(__dirname, '..', '..', 'binaries', 'win', '7z.exe')
    ];
    for (const c of cands) if (fs.existsSync(c)) return c;
    try { return require('7zip-bin').path7za.replace('app.asar', 'app.asar.unpacked'); } catch { return null; }
}
function extraer(archivo, destino) {
    return new Promise((res, rej) => {
        const bin = ruta7z();
        if (!bin) return rej(new Error('7-Zip introuvable'));
        const p = spawn(bin, ['x', archivo, `-o${destino}`, '-y', '-bso0', '-bsp0'], { windowsHide: true });
        let err = '';
        p.stderr.on('data', (d) => { err += d; });
        p.on('error', rej);
        p.on('close', (code) => (code === 0 || code === 1 ? res() : rej(new Error(`7-Zip a échoué (${code}) ${err.trim()}`))));
    });
}

// ───────────────────────── État d'un jeu ─────────────────────────
const estados = new Map();
async function estado(dominio) {
    if (estados.has(dominio)) return estados.get(dominio);
    const e = await leerJSON(path.join(dirDominio(dominio), 'etat.json'), null) || {};
    e.dominio = dominio;
    e.carpetaJuego = e.carpetaJuego || null;
    e.subcarpeta = e.subcarpeta ?? (SUBCARPETA[dominio] ?? '');
    e.mods = Array.isArray(e.mods) ? e.mods : [];
    e.despliegue = e.despliegue || { ficheros: {}, respaldos: [] };
    e.perfiles = e.perfiles && typeof e.perfiles === 'object' ? e.perfiles : {};
    e.pendientes = e.pendientes && typeof e.pendientes === 'object' ? e.pendientes : {};
    e.ordenPlugins = Array.isArray(e.ordenPlugins) ? e.ordenPlugins : null;
    estados.set(dominio, e);
    return e;
}
async function guardarEstado(e) { await escribirJSON(path.join(dirDominio(e.dominio), 'etat.json'), e); }

function publico(e) {
    return {
        dominio: e.dominio, nombre: e.nombre || e.dominio, carpetaJuego: e.carpetaJuego, subcarpeta: e.subcarpeta,
        desplegado: Object.keys(e.despliegue.ficheros || {}).length,
        cambiosPendientes: !!e.cambiosPendientes,
        perfiles: Object.keys(e.perfiles || {}),
        perfilActivo: e.perfilActivo || null,
        ordenPlugins: e.ordenPlugins || null,
        pluginsSoportados: !!(JUEGOS[e.dominio]?.plugins),
        pendientes: Object.entries(e.pendientes || {}).map(([id, p]) => ({ id, nombre: p?.meta?.nombre || id, fomod: p?.fomod || null })),
        conflictosPorMod: resumenConflictos(e),
        respaldados: (e.despliegue.respaldos || []).length,
        mods: e.mods.map(({ ficheros, ...m }) => ({ ...m, nFicheros: ficheros?.length || 0 }))
    };
}

// Une archive enveloppe souvent tout dans « NomDuMod/ » : on retire cette enveloppe.
// Si le dossier unique est un conteneur connu (Data, bin, archive…) différent de la cible,
// on le garde pour respecter l'arborescence du jeu.
async function normalizarRaiz(staging, e) {
    for (let i = 0; i < 3; i++) {
        const todos = await fsp.readdir(staging, { withFileTypes: true });
        // Un installateur FOMOD décrit ses sources par rapport à la racine : on ne la remanie pas.
        if (todos.some((x) => x.isDirectory() && /^fomod$/i.test(x.name))) break;
        const ents = todos.filter((x) => !/^fomod$/i.test(x.name));
        const dirs = ents.filter((x) => x.isDirectory());
        const files = ents.filter((x) => x.isFile() && !/\.(txt|md|url|jpg|png|pdf)$/i.test(x.name));
        if (dirs.length !== 1 || files.length) break;
        const unico = dirs[0].name;
        // Dossiers « racine de données » : les remonter casserait les chemins du mod
        // (un mod Skyrim archivé en « textures/… » deviendrait « armure.dds » à la racine).
        const conocidas = /^(data|bin|binaries|archive|archives|r6|red4ext|engine|mods|plugins|bepinex|win64|x64|content|game|modules|~mods|textures|meshes|materials|sound|sounds|music|scripts|source|interface|menus|shaders|fonts|video|videos|distantlod|lodsettings|seq|grass|terrain|trees|weapons|actors|character|characters|clothes|armor|armour|facegen|lod|nvse|f4se|skse|obse|mwse|asi|dashboard|pak|paks|localization|config|movies|ui|hud|particles|effects|vfx|anims|animations|skeleton|behaviors)$/i;
        const esDestino = e.subcarpeta && unico.toLowerCase() === e.subcarpeta.toLowerCase();
        if (conocidas.test(unico) && !esDestino) break;
        const sub = path.join(staging, unico);
        for (const n of await fsp.readdir(sub)) await fsp.rename(path.join(sub, n), path.join(staging, n));
        await fsp.rmdir(sub);
    }
}

async function finalizarInstalacion(dominio, id, meta) {
    const e = await estado(dominio);
    const staging = path.join(dirDominio(dominio), 'staging', id);
    // Ni le dossier fomod ni les notices posées à la racine du mod ne vont dans le jeu.
    const ficheros = (await listar(staging)).filter((r) => !/^fomod[\\/]/i.test(r) && !/^[^\\/]+\.(txt|md|pdf|url|html?|jpe?g|png)$/i.test(r));
    if (!ficheros.length) throw new Error('Archive vide');
    const previo = e.mods.findIndex((m) => m.id === id);
    const mod = {
        id,
        nombre: meta.nombre || path.basename(meta.archivo || '') || id,
        version: meta.version || meta.fomodInfo?.version || '',
        autor: meta.autor || meta.fomodInfo?.autor || '',
        imagen: meta.imagen || '',
        nota: previo >= 0 ? (e.mods[previo].nota || '') : '',   // [design] note perso conservée à la réinstallation
        descripcion: meta.descripcion || '',
        categoria: meta.categoria || '',
        nexusUrl: meta.nexusUrl || '',
        endorsements: meta.endorsements || 0,
        descargas: meta.descargas || 0,
        archivo: meta.archivo ? path.basename(meta.archivo) : '',
        modId: meta.modId || null,
        fileId: meta.fileId || null,
        activo: previo >= 0 ? e.mods[previo].activo : true,
        instaladoEn: Date.now(),
        fomod: !!meta.fomodAplicado,
        ficheros
    };
    if (previo >= 0) e.mods[previo] = mod; else e.mods.push(mod);
    delete e.pendientes[id];
    e.cambiosPendientes = true;
    await guardarEstado(e);
    broadcast('mods:progreso', { dominio, id, fase: 'listo', nombre: mod.nombre });
    // Comme Vortex : l'installation se déploie tout de suite si le dossier du jeu est connu.
    const c = await cargarConfig();
    if (c.autoDesplegar !== false && e.carpetaJuego) {
        try { await desplegar(dominio); }
        catch (err) { broadcast('mods:aviso', { dominio, error: String(err?.message || err) }); }
    }
    broadcast('mods:estado', publico(e));
    return { ...publico(e), instalado: { id, nombre: mod.nombre } };
}

async function instalarArchivo(dominio, archivo, meta = {}) {
    const e = await estado(dominio);
    // Même archive réinstallée = même identifiant : elle remplace l'ancienne au lieu de faire un doublon.
    const id = meta.id || ('local-' + crypto.createHash('sha1').update(path.basename(archivo).toLowerCase()).digest('hex').slice(0, 10));
    const staging = path.join(dirDominio(dominio), 'staging', id);
    await fsp.rm(staging, { recursive: true, force: true });
    await fsp.mkdir(staging, { recursive: true });
    broadcast('mods:progreso', { dominio, id, fase: 'extraction', nombre: meta.nombre || path.basename(archivo) });
    await extraer(archivo, staging);
    await normalizarRaiz(staging, e);
    const fomod = await buscarFomod(staging);
    if (fomod) {
        // On garde la préparation en attente : l'utilisateur choisit les options dans l'interface.
        e.pendientes[id] = {
            meta: { ...meta, archivo, nombre: meta.nombre || path.basename(archivo).replace(/\.(zip|7z|rar)$/i, '') },
            fomod,
            creadoEn: Date.now()
        };
        await guardarEstado(e);
        broadcast('mods:progreso', { dominio, id, fase: 'fomod', nombre: meta.nombre });
        broadcast('mods:estado', publico(e));
        return { ok: true, fomodPendiente: true, dominio, id, fomod, nombre: meta.nombre || path.basename(archivo) };
    }
    return finalizarInstalacion(dominio, id, { ...meta, archivo });
}

// ───────────────────────── Déploiement ─────────────────────────
function destino(e) {
    if (!e.carpetaJuego) throw new Error('Choisis d’abord le dossier du jeu');
    return e.subcarpeta ? path.join(e.carpetaJuego, e.subcarpeta) : e.carpetaJuego;
}

// [design] Sécurité du déploiement :
// • les originaux du jeu sont sauvegardés UNE fois (chemin relatif au dossier du jeu) et restaurés au retrait ;
// • le manifeste (fichier → mod, empreinte) garantit qu'on ne supprime jamais un fichier qu'on n'a pas posé :
//   un fichier modifié depuis (mise à jour du jeu, autre outil) est laissé en place et signalé ;
// • redéploiement incrémental : seuls les fichiers qui changent sont touchés.
function rutaRespaldo(e, rel) {
    const r = path.join(dirDominio(e.dominio), 'respaldo');
    // Anciennes installations : sauvegardes relatives au sous-dossier cible.
    if (e.despliegue.base !== 'juego' || !e.subcarpeta) return dentro(r, rel);
    return dentro(r, path.join(e.subcarpeta, rel));
}
// 'ausente' | 'nuestro' | 'modificado'
async function estadoDesplegado(p, info) {
    const h = await hashRapido(p);
    if (!h) return 'ausente';
    if (!info?.hash || h === info.hash) return 'nuestro';
    return 'modificado';
}
// Sauvegarde devenue obsolète : mise de côté, jamais effacée.
async function apartarRespaldo(e, rel) {
    try {
        const b = rutaRespaldo(e, rel);
        if (!fs.existsSync(b)) return;
        const c = dentro(path.join(dirDominio(e.dominio), 'respaldo-conserve', String(Date.now())), rel);
        await fsp.mkdir(path.dirname(c), { recursive: true });
        await fsp.rename(b, c).catch(async () => { await fsp.copyFile(b, c); await fsp.rm(b, { force: true }); });
    } catch {}
}
async function restaurarRespaldo(e, dest, rel) {
    const b = rutaRespaldo(e, rel);
    const p = dentro(dest, rel);
    if (!fs.existsSync(b)) return 'sauvegarde manquante ' + rel;
    if (fs.existsSync(p)) { await apartarRespaldo(e, rel); return 'conservé (fichier présent) ' + rel; }
    try { await fsp.mkdir(path.dirname(p), { recursive: true }); await fsp.rename(b, p); }
    catch { try { await fsp.copyFile(b, p); await fsp.rm(b, { force: true }); } catch { return 'restauration ' + rel; } }
    return null;
}
const quitarRespaldo = (e, rel) => { const k = rel.toLowerCase(); e.despliegue.respaldos = (e.despliegue.respaldos || []).filter((r) => r.toLowerCase() !== k); };
const tieneRespaldo = (e, rel) => (e.despliegue.respaldos || []).some((r) => r.toLowerCase() === rel.toLowerCase());

// Retire UN fichier posé par l'app. restaurar = remettre l'original s'il y en a un.
async function quitarDesplegado(e, dest, rel, info, { restaurar }) {
    const p = dentro(dest, rel);
    const st = await estadoDesplegado(p, info);
    if (st === 'modificado') {
        // Ce n'est plus notre fichier : on le laisse, l'ancienne sauvegarde est mise de côté.
        if (tieneRespaldo(e, rel)) { await apartarRespaldo(e, rel); quitarRespaldo(e, rel); }
        return 'modifié depuis le déploiement, laissé en place : ' + rel;
    }
    if (st === 'nuestro') await fsp.rm(p, { force: true });
    let aviso = null;
    if (restaurar && tieneRespaldo(e, rel)) { aviso = await restaurarRespaldo(e, dest, rel); quitarRespaldo(e, rel); }
    await quitarVacios(path.dirname(p), dest);
    return aviso;
}

async function retirar(e) {
    if (!Object.keys(e.despliegue.ficheros || {}).length && !(e.despliegue.respaldos || []).length) return [];
    const dest = destino(e);
    const respaldo = path.join(dirDominio(e.dominio), 'respaldo');
    const avisos = [];
    for (const [rel, info] of Object.entries(e.despliegue.ficheros || {})) {
        const a = await quitarDesplegado(e, dest, rel, info, { restaurar: true });
        if (a) avisos.push(a);
        delete e.despliegue.ficheros[rel];
    }
    // Sauvegardes orphelines (déploiement interrompu) : restaurées si la place est libre.
    for (const rel of [...(e.despliegue.respaldos || [])]) {
        const a = await restaurarRespaldo(e, dest, rel);
        if (a) avisos.push(a);
    }
    if (!(await listar(respaldo)).length) await fsp.rm(respaldo, { recursive: true, force: true });
    e.despliegue = { ficheros: {}, respaldos: [] };
    return avisos;
}

// Le fichier déployé est-il toujours identique à celui du mod (réinstallation, modification) ?
async function intacto(p, src, info) {
    try {
        const [a, b] = await Promise.all([fsp.stat(p), fsp.stat(src)]);
        if (info.tipo === 'link' && a.ino && a.ino === b.ino && a.size === b.size) return true;
        if (a.size !== b.size) return false;
    } catch { return false; }
    const [hp, hs] = await Promise.all([hashRapido(p), hashRapido(src)]);
    return !!hp && hp === info.hash && hs === info.hash;
}

// Fichiers voulus : le dernier mod actif de la liste (priorité la plus haute) gagne.
function mapaDespliegue(e) {
    const mapa = new Map();
    for (const m of e.mods) if (m.activo) for (const rel of m.ficheros) mapa.set(rel.toLowerCase(), { rel, id: m.id });
    return mapa;
}

async function desplegar(dominio) {
    const e = await estado(dominio);
    const dest = destino(e);
    if (!fs.existsSync(e.carpetaJuego)) throw new Error('Dossier du jeu introuvable');
    const d = e.despliegue;
    d.ficheros = d.ficheros || {};
    d.respaldos = d.respaldos || [];
    if (!Object.keys(d.ficheros).length && !d.respaldos.length) d.base = 'juego';
    const mapa = mapaDespliegue(e);
    const staging = (id) => path.join(dirDominio(dominio), 'staging', id);
    const avisos = [];
    let conservados = 0, retirados = 0;
    // 1. Fichiers déjà en place : gardés s'ils sont identiques, sinon retirés (original remis si plus voulu).
    for (const [rel, info] of Object.entries(d.ficheros)) {
        const want = mapa.get(rel.toLowerCase());
        if (want && want.id === info.mod && want.rel === rel && await intacto(dentro(dest, rel), dentro(staging(want.id), rel), info)) {
            want.hecho = true; conservados++; continue;
        }
        const a = await quitarDesplegado(e, dest, rel, info, { restaurar: !want });
        if (a) avisos.push(a);
        delete d.ficheros[rel];
        retirados++;
    }
    await guardarEstado(e);
    // 2. Nouveaux fichiers : original sauvegardé une seule fois, puis lien dur (ou copie).
    const total = [...mapa.values()].filter((w) => !w.hecho).length;
    let n = 0, enlaces = 0;
    for (const w of mapa.values()) {
        if (w.hecho) continue;
        const src = dentro(staging(w.id), w.rel);
        const p = dentro(dest, w.rel);
        if (fs.existsSync(p) && !tieneRespaldo(e, w.rel)) {
            const b = rutaRespaldo(e, w.rel);
            await fsp.mkdir(path.dirname(b), { recursive: true });
            if (!fs.existsSync(b)) await fsp.copyFile(p, b);
            d.respaldos.push(w.rel);
        }
        const tipo = await enlaceDuro(src, p);
        if (tipo === 'link') enlaces++;
        d.ficheros[w.rel] = { mod: w.id, hash: await hashRapido(p), tipo };
        if (++n % 50 === 0) { broadcast('mods:progreso', { dominio, fase: 'despliegue', hechos: n, total }); await guardarEstado(e); }
    }
    e.cambiosPendientes = false;
    e.desplegadoEn = Date.now();
    await guardarEstado(e);
    broadcast('mods:estado', publico(e));
    return { ...publico(e), copiados: n, enlaces, conservados, retirados, respaldados: d.respaldos.length, avisos };
}

// Contrôle du déploiement à partir du manifeste.
async function verificarDespliegue(dominio) {
    const e = await estado(dominio);
    const d = e.despliegue;
    const out = { ok: true, total: 0, intactos: 0, manquants: [], modifies: [], respaldosManquants: [] };
    if (!Object.keys(d.ficheros || {}).length && !(d.respaldos || []).length) return out;
    const dest = destino(e);
    for (const [rel, info] of Object.entries(d.ficheros || {})) {
        out.total++;
        const st = await estadoDesplegado(dentro(dest, rel), info);
        if (st === 'ausente') out.manquants.push(rel);
        else if (st === 'modificado') out.modifies.push(rel);
        else out.intactos++;
    }
    for (const rel of d.respaldos || []) if (!fs.existsSync(rutaRespaldo(e, rel))) out.respaldosManquants.push(rel);
    out.sain = !out.manquants.length && !out.modifies.length && !out.respaldosManquants.length;
    return out;
}

async function retirarTodo(dominio) {
    const e = await estado(dominio);
    const avisos = await retirar(e);
    e.cambiosPendientes = e.mods.some((m) => m.activo);
    await guardarEstado(e);
    broadcast('mods:estado', publico(e));
    return { ...publico(e), avisos };
}

// ───────────────────────── Conflits ─────────────────────────
function conflictos(e) {
    const porFichero = new Map();
    e.mods.forEach((m) => {
        if (!m.activo) return;
        for (const rel of m.ficheros) {
            const k = rel.toLowerCase();
            if (!porFichero.has(k)) porFichero.set(k, { rel, mods: [] });
            porFichero.get(k).mods.push({ id: m.id, nombre: m.nombre });
        }
    });
    const out = [];
    for (const v of porFichero.values()) {
        if (v.mods.length < 2) continue;
        out.push({ archivo: v.rel, gana: v.mods[v.mods.length - 1], perdedores: v.mods.slice(0, -1) });
    }
    return out;
}
// [design] Conflits regroupés par paire (perdant → gagnant) avec la liste des fichiers concernés.
function conflictosGrupos(e) {
    const pos = new Map(e.mods.map((m, i) => [m.id, i]));
    const grupos = new Map();
    for (const c of conflictos(e)) for (const p of c.perdedores) {
        const k = p.id + '\u0000' + c.gana.id;
        if (!grupos.has(k)) grupos.set(k, { gana: { ...c.gana, pos: pos.get(c.gana.id) }, pierde: { ...p, pos: pos.get(p.id) }, ficheros: [] });
        grupos.get(k).ficheros.push(c.archivo);
    }
    return [...grupos.values()].sort((a, b) => b.ficheros.length - a.ficheros.length);
}
// Par mod : nombre de fichiers gagnés / perdus.
function resumenConflictos(e) {
    const out = {};
    for (const c of conflictos(e)) {
        (out[c.gana.id] ||= { gana: 0, pierde: 0 }).gana++;
        for (const p of c.perdedores) (out[p.id] ||= { gana: 0, pierde: 0 }).pierde++;
    }
    return out;
}
// Place le mod `id` juste après `sobre` : il gagne alors ses conflits avec lui.
function priorizar(e, id, sobre) {
    const i = e.mods.findIndex((m) => m.id === id);
    const j = e.mods.findIndex((m) => m.id === sobre);
    if (i < 0 || j < 0) throw new Error('Mod introuvable');
    if (i > j) return false;
    const [m] = e.mods.splice(i, 1);
    e.mods.splice(j, 0, m);
    return true;
}

// ───────────────────────── Profils ─────────────────────────
function snapshotPerfil(e) {
    return {
        orden: e.mods.map((m) => m.id),
        activos: Object.fromEntries(e.mods.map((m) => [m.id, !!m.activo])),
        plugins: e.ordenPlugins || null,
        creadoEn: Date.now()
    };
}
async function guardarPerfil(dominio, nombre) {
    nombre = String(nombre || '').trim();
    if (!nombre) throw new Error('Nom de profil requis');
    const e = await estado(dominio);
    e.perfiles[nombre] = snapshotPerfil(e);
    e.perfilActivo = nombre;
    await guardarEstado(e);
    broadcast('mods:estado', publico(e));
    return publico(e);
}
async function cargarPerfil(dominio, nombre) {
    const e = await estado(dominio);
    const p = e.perfiles[String(nombre || '')];
    if (!p) throw new Error('Profil introuvable');
    const porId = new Map(e.mods.map((m) => [m.id, m]));
    const orden = (p.orden || []).filter((id) => porId.has(id));
    for (const m of e.mods) if (!orden.includes(m.id)) orden.push(m.id);
    e.mods = orden.map((id) => porId.get(id));
    for (const m of e.mods) m.activo = !!p.activos?.[m.id];
    e.ordenPlugins = Array.isArray(p.plugins) ? p.plugins : null;
    e.perfilActivo = String(nombre);
    e.cambiosPendientes = true;
    await guardarEstado(e);
    broadcast('mods:estado', publico(e));
    return publico(e);
}
async function eliminarPerfil(dominio, nombre) {
    const e = await estado(dominio);
    delete e.perfiles[String(nombre || '')];
    if (e.perfilActivo === nombre) e.perfilActivo = null;
    await guardarEstado(e);
    return publico(e);
}

// ───────────────────────── Plugins / ordre de chargement ─────────────────────────
async function leerMasters(p) {
    let fd;
    try {
        fd = await fsp.open(p, 'r');
        const st = await fd.stat();
        const n = Math.min(st.size, 262144);
        const buf = Buffer.alloc(n);
        await fd.read(buf, 0, n, 0);
        if (buf.toString('latin1', 0, 4) !== 'TES4') return [];
        const masters = [];
        let off = 24;
        while (off + 6 <= n) {
            const sig = buf.toString('latin1', off, off + 4);
            const size = buf.readUInt16LE(off + 4);
            if (off + 6 + size > n) break;
            if (sig === 'MAST') masters.push(buf.toString('latin1', off + 6, off + 6 + size).replace(/\0[\s\S]*$/, '').trim());
            off += 6 + size;
            if (masters.length > 300) break;
        }
        return masters;
    } catch { return []; } finally { try { await fd?.close(); } catch {} }
}
async function pluginsActivos(e) {
    const out = [];
    for (const m of e.mods) {
        if (!m.activo) continue;
        for (const rel of m.ficheros) {
            if (!EXT_PLUGIN.test(rel)) continue;
            out.push({ nombre: path.basename(rel), ruta: dentro(path.join(dirDominio(e.dominio), 'staging', m.id), rel), mod: m.id });
        }
    }
    return out;
}
async function ordenarPlugins(plugins) {
    const masters = new Map();
    for (const p of plugins) masters.set(p.nombre.toLowerCase(), await leerMasters(p.ruta));
    const porNombre = new Map(plugins.map((p) => [p.nombre.toLowerCase(), p.nombre]));
    const visto = new Set(), pila = new Set(), out = [];
    const visitar = (nombre) => {
        const k = nombre.toLowerCase();
        if (visto.has(k) || pila.has(k)) return;
        pila.add(k);
        for (const m of masters.get(k) || []) if (porNombre.has(m.toLowerCase())) visitar(porNombre.get(m.toLowerCase()));
        pila.delete(k);
        visto.add(k);
        out.push(nombre);
    };
    for (const p of plugins) visitar(p.nombre);
    return out;
}
function dirPlugins(dominio) {
    const info = JUEGOS[dominio];
    if (!info?.plugins) return null;
    const base = process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local');
    return path.join(base, info.plugins);
}
async function escribirOrden(dominio, orden) {
    const dir = dirPlugins(dominio);
    if (!dir) throw new Error('Ce jeu n’utilise pas de liste de plugins');
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, 'plugins.txt'), '# Généré par Project Lightning\n' + orden.map((p) => '*' + p).join('\n') + '\n', 'utf8');
    await fsp.writeFile(path.join(dir, 'loadorder.txt'), orden.join('\n') + '\n', 'utf8');
    return dir;
}

// ───────────────────────── Mises à jour ─────────────────────────
// « v1.2 » = « 1.2.0 » ; une version inconnue localement n'est pas une mise à jour.
function versionDistinta(ultima, actual) {
    const n = (v) => String(v || '').trim().toLowerCase().replace(/^v/, '').replace(/(\.0+)+$/, '');
    if (!n(actual)) return false;
    return n(ultima) !== n(actual);
}
async function comprobarActualizaciones(dominio) {
    const clave = await leerClave();
    const e = await estado(dominio);
    const out = {};
    if (!clave) {
        // [design] Sans clé : API publique GraphQL (4 requêtes à la fois au plus).
        const lista = e.mods.filter((m) => m.modId);
        let i = 0;
        const obrero = async () => {
            while (i < lista.length) {
                const m = lista[i++];
                try {
                    const mod = await nexusModPublico(dominio, m.modId);
                    if (mod?.version && versionDistinta(mod.version, m.version)) {
                        out[m.id] = { actual: m.version || '', ultima: String(mod.version), url: `https://www.nexusmods.com/${dominio}/mods/${m.modId}?tab=files` };
                    }
                } catch {}
            }
        };
        await Promise.all(Array.from({ length: Math.min(4, lista.length) }, obrero));
        return out;
    }
    for (const m of e.mods) {
        if (!m.modId) continue;
        try {
            const mod = await pedir(`${API}/games/${dominio}/mods/${m.modId}.json`, { headers: cabeceras(clave) });
            if (mod?.version && String(mod.version) !== String(m.version || '')) {
                out[m.id] = { actual: m.version || '', ultima: String(mod.version), url: `https://www.nexusmods.com/${dominio}/mods/${m.modId}` };
            }
        } catch {}
    }
    return out;
}

// ───────────────────────── Navigateur Nexus ─────────────────────────
const cacheNexus = new Map();
async function nexusCache(clave, fn, ttl = 5 * 60 * 1000) {
    const hit = cacheNexus.get(clave);
    if (hit && Date.now() - hit.t < ttl) return hit.v;
    const v = await fn();
    cacheNexus.set(clave, { t: Date.now(), v });
    return v;
}
async function nexusApi(ruta, params = {}) {
    const clave = await leerClave();
    if (!clave) { const e = new Error('Clé API Nexus Mods requise pour parcourir le catalogue.'); e.code = 'SIN_CLAVE'; throw e; }
    const u = new URL(API + ruta);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
    return pedir(u.toString(), { headers: cabeceras(clave) });
}
function normalizarMod(m, dominio) {
    return {
        modId: m.mod_id,
        nombre: m.name || '',
        autor: m.author || '',
        version: m.version || '',
        resume: m.summary || '',
        descripcion: m.description || '',
        imagen: m.picture_url || '',
        categoria: m.category_name || '',
        endorsements: m.endorsement_count ?? m.endorsements ?? 0,
        descargas: m.mod_downloads ?? m.downloads ?? 0,
        adultos: !!m.contains_adult_content,
        url: `https://www.nexusmods.com/${dominio}/mods/${m.mod_id}`,
        actualizado: m.updated_timestamp ? m.updated_timestamp * 1000 : null
    };
}
// [design] Catalogue sans clé API : l'API publique GraphQL v2 de Nexus Mods (lecture seule) suffit pour parcourir.
const GQL = 'https://api.nexusmods.com/v2/graphql';
const TRI_GQL = { trending: 'endorsements', nuevos: 'createdAt', actualizados: 'updatedAt', populares: 'downloads' };
async function nexusGql(query, variables) {
    const r = await net.fetch(GQL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Application-Name': 'ProjectLightning', 'Application-Version': app.getVersion() }, body: JSON.stringify({ query, variables }) });
    if (!r.ok) throw new Error(`Nexus Mods indisponible (${r.status})`);
    const j = await r.json();
    if (j.errors?.length) throw new Error(j.errors[0].message || 'Erreur Nexus Mods');
    return j.data;
}
function normalizarGql(m, dominio) {
    return {
        modId: m.modId, nombre: m.name || '', autor: m.author || m.uploader?.name || '', version: m.version || '',
        resume: m.summary || '', descripcion: m.description || '', imagen: m.pictureUrl || m.thumbnailUrl || '',
        categoria: m.modCategory?.name || '', endorsements: m.endorsements ?? 0, descargas: m.downloads ?? 0,
        miniatura: m.thumbnailUrl || m.pictureUrl || '',
        adultos: !!m.adultContent, url: `https://www.nexusmods.com/${dominio}/mods/${m.modId}`,
        actualizado: m.updatedAt ? Date.parse(m.updatedAt) : null, sinClave: true
    };
}
const CAMPOS_GQL = 'modId gameId name summary pictureUrl thumbnailUrl downloads endorsements version updatedAt author adultContent uploader { name } modCategory { name }';
async function nexusListaPublica(dominio, tipo) {
    const campo = TRI_GQL[tipo] || TRI_GQL.trending;
    const filtro = { gameDomainName: [{ value: dominio, op: 'EQUALS' }] };
    if (tipo === 'trending') filtro.updatedAt = [{ value: String(Math.floor((Date.now() - 45 * 864e5) / 1000)), op: 'GT' }];
    const d = await nexusGql(`query($f: ModsFilter, $s: [ModsSort!]) { mods(filter: $f, sort: $s, count: 40) { nodes { ${CAMPOS_GQL} } } }`,
        { f: filtro, s: [{ [campo]: { direction: 'DESC' } }] });
    const nodos = d?.mods?.nodes || [];
    if (nodos[0]?.gameId) idsJuegoGql.set(dominio, nodos[0].gameId);
    return nodos.filter((m) => !m.adultContent).map((m) => normalizarGql(m, dominio));
}
const idsJuegoGql = new Map();
async function idJuegoGql(dominio) {
    let gameId = idsJuegoGql.get(dominio);
    if (gameId) return gameId;
    const g = await nexusGql('query($f: ModsFilter) { mods(filter: $f, count: 1) { nodes { gameId } } }', { f: { gameDomainName: [{ value: dominio, op: 'EQUALS' }] } });
    gameId = g?.mods?.nodes?.[0]?.gameId;
    if (gameId) idsJuegoGql.set(dominio, gameId);
    return gameId || null;
}
async function nexusModPublico(dominio, modId) {
    const gameId = await idJuegoGql(dominio);
    if (!gameId) return null;
    const d = await nexusGql(`query($f: ModsFilter) { mods(filter: $f, count: 1) { nodes { ${CAMPOS_GQL} description } } }`,
        { f: { gameId: [{ value: String(gameId), op: 'EQUALS' }], modId: [{ value: String(modId), op: 'EQUALS' }] } });
    const m = d?.mods?.nodes?.[0];
    return m ? normalizarGql(m, dominio) : null;
}
// [design] Recherche publique (sans clé) : nom contenant le texte, tri populaires / récents / mis à jour / soutiens.
const TRI_BUSQUEDA = { populares: 'downloads', endorsements: 'endorsements', recientes: 'createdAt', actualizados: 'updatedAt', nuevos: 'createdAt', trending: 'endorsements' };
async function nexusBuscar(dominio, q, tri) {
    q = String(q || '').trim().slice(0, 80);
    if (!DOMINIO_OK.test(String(dominio || ''))) throw new Error('Domaine Nexus invalide');
    if (q.length < 2) return nexusLista(dominio, tri === 'populares' ? 'populares' : (tri || 'trending'));
    const campo = TRI_BUSQUEDA[tri] || 'downloads';
    return nexusCache(`buscar:${dominio}:${campo}:${q.toLowerCase()}`, async () => {
        const d = await nexusGql(`query($f: ModsFilter, $s: [ModsSort!]) { mods(filter: $f, sort: $s, count: 40) { nodes { ${CAMPOS_GQL} } } }`, {
            f: { gameDomainName: [{ value: dominio, op: 'EQUALS' }], name: [{ value: q, op: 'WILDCARD' }] },
            s: [{ [campo]: { direction: 'DESC' } }]
        });
        return (d?.mods?.nodes || []).filter((m) => !m.adultContent).map((m) => normalizarGql(m, dominio));
    }, 3 * 60 * 1000);
}
// [design] Fichiers d'un mod sans clé (modFiles public) : identifiant, version, catégorie, nom CDN.
async function nexusArchivosPublicos(dominio, modId) {
    return nexusCache(`filespub:${dominio}:${modId}`, async () => {
        const gameId = await idJuegoGql(dominio);
        if (!gameId) return [];
        const d = await nexusGql('query($m: ID!, $g: ID!) { modFiles(modId: $m, gameId: $g) { fileId name version category uri sizeInBytes size date } }', { m: String(modId), g: String(gameId) });
        return (d?.modFiles || [])
            .filter((f) => !/^(ARCHIVED|DELETED|REMOVED)$/i.test(f.category || ''))
            .map((f) => ({
                fileId: f.fileId, nombre: f.name || '', version: f.version || '', categoria: f.category || '', uri: f.uri || '',
                tamano: f.sizeInBytes ? Math.round(Number(f.sizeInBytes) / 1024) : (f.size || 0),
                subido: f.date ? f.date * 1000 : null, principal: /MAIN|OPTIONAL|UPDATE/i.test(f.category || ''), sinClave: true
            }))
            .sort((a, b) => (b.subido || 0) - (a.subido || 0));
    }, 10 * 60 * 1000);
}
// [design] Navigateur Nexus intégré (créé à la demande).
let navegador = null;
function obtenerNavegador() {
    if (navegador) return navegador;
    navegador = navegadorNexus.crear({
        instalar: (d, archivo, meta) => instalarArchivo(d, archivo, meta),
        broadcast,
        archivosPublicos: (d, modId) => nexusArchivosPublicos(d, modId),
        modPublico: (d, modId) => nexusCache(`modpub:${d}:${modId}`, () => nexusModPublico(d, modId), 10 * 60 * 1000),
        dirArchivos: (d) => path.join(dirDominio(d), 'archives'),
        dominiosConocidos: async () => {
            const c = await cargarConfig();
            const out = new Set(Array.isArray(c.dominios) ? c.dominios : []);
            try { for (const d of await fsp.readdir(RAIZ(), { withFileTypes: true })) if (d.isDirectory()) out.add(d.name); } catch {}
            return [...out];
        }
    });
    return navegador;
}
function urlFicheroNexus(dominio, modId, fileId) {
    return `https://www.nexusmods.com/${dominio}/mods/${modId}?tab=files${fileId ? `&file_id=${encodeURIComponent(fileId)}` : ''}`;
}
async function nexusLista(dominio, tipo) {
    const endpoint = LISTAS_NEXUS[tipo] || LISTAS_NEXUS.trending;
    if (!(await leerClave()) || !LISTAS_NEXUS[tipo]) return nexusCache(`publica:${dominio}:${tipo}`, () => nexusListaPublica(dominio, tipo));
    return nexusCache(`lista:${dominio}:${endpoint}`, async () => {
        const arr = await nexusApi(`/games/${dominio}/mods/${endpoint}.json`);
        return (Array.isArray(arr) ? arr : []).map((m) => normalizarMod(m, dominio));
    });
}
async function nexusMod(dominio, modId) {
    if (!(await leerClave())) return nexusCache(`modpub:${dominio}:${modId}`, () => nexusModPublico(dominio, modId), 10 * 60 * 1000);
    return nexusCache(`mod:${dominio}:${modId}`, async () => {
        const m = await nexusApi(`/games/${dominio}/mods/${modId}.json`);
        return normalizarMod(m, dominio);
    }, 10 * 60 * 1000);
}
async function nexusArchivos(dominio, modId) {
    if (!(await leerClave())) return nexusArchivosPublicos(dominio, modId);
    return nexusCache(`files:${dominio}:${modId}`, async () => {
        const r = await nexusApi(`/games/${dominio}/mods/${modId}/files.json`);
        return (r?.files || []).map((f) => ({
            fileId: f.file_id, nombre: f.name || '', version: f.version || '', categoria: f.category_name || '',
            tamano: f.size_kb || 0, subido: f.uploaded_timestamp ? f.uploaded_timestamp * 1000 : null,
            principal: /MAIN|OPTIONAL|UPDATE/i.test(f.category_name || '')
        }));
    }, 10 * 60 * 1000);
}
async function nexusInstalar(dominio, modId, fileId) {
    const clave = await leerClave();
    if (!clave) {
        // [design] Sans clé : navigateur Nexus intégré sur la page du fichier ; « Slow download » l'installe ici.
        const r = obtenerNavegador().abrir({ dominio, url: urlFicheroNexus(dominio, modId, fileId) });
        return { ok: true, navegador: true, url: r.url };
    }
    const c = await cargarConfig();
    const mod = await nexusMod(dominio, modId);
    const archivos = await nexusArchivos(dominio, modId);
    let f = fileId ? archivos.find((x) => String(x.fileId) === String(fileId)) : null;
    if (!f) f = archivos.find((x) => /^MAIN$/i.test(x.categoria)) || archivos[0];
    if (!f) throw new Error('Aucun fichier téléchargeable pour ce mod');
    const id = `${modId}-${f.fileId}`;
    broadcast('mods:progreso', { dominio, id, fase: 'preparation', nombre: mod.nombre });
    let enlaces;
    try {
        enlaces = await nexusApi(`/games/${dominio}/mods/${modId}/files/${f.fileId}/download_link.json`);
    } catch (e) {
        if (e.status === 403 && !c.usuario?.premium) {
            // [design] Compte gratuit : le navigateur intégré prend le relais (« Slow download »).
            const r = obtenerNavegador().abrir({ dominio, url: urlFicheroNexus(dominio, modId, f.fileId) });
            return { ok: true, navegador: true, url: r.url };
        }
        throw e;
    }
    const uri = Array.isArray(enlaces) ? enlaces[0]?.URI : enlaces?.URI;
    if (!uri) throw new Error('Nexus Mods n’a pas fourni de lien de téléchargement');
    const nombreArchivo = path.basename(String(uri).split('?')[0]) || `${id}.zip`;
    const dirA = path.join(dirDominio(dominio), 'archives');
    await fsp.mkdir(dirA, { recursive: true });
    const archivo = path.join(dirA, nombreArchivo.replace(/[<>:"/\\|?*]/g, '_'));
    await descargarArchivo(uri, archivo, (r, t) => broadcast('mods:progreso', { dominio, id, fase: 'telechargement', nombre: mod.nombre, recibido: r, total: t }));
    return instalarArchivo(dominio, archivo, {
        id, nombre: mod.nombre, version: f.version || mod.version, modId, fileId: f.fileId,
        autor: mod.autor, imagen: mod.imagen, descripcion: mod.resume, categoria: mod.categoria,
        nexusUrl: mod.url, endorsements: mod.endorsements, descargas: mod.descargas
    });
}

// ───────────────────────── nxm:// ─────────────────────────
function analizarNxm(url) {
    const m = String(url || '').match(/^nxm:\/\/([a-z0-9_-]+)\/mods\/(\d+)\/files\/(\d+)\/?\?([^#\s]*)/i);
    if (!m) return null;
    const q = new URLSearchParams(m[4]);
    return { dominio: m[1].toLowerCase(), modId: m[2], fileId: m[3], key: q.get('key'), expires: q.get('expires'), userId: q.get('user_id') };
}

async function descargarNxm(url) {
    const n = analizarNxm(url);
    if (!n) throw new Error('Lien nxm invalide');
    const clave = await leerClave();
    // Un lien nxm porte sa propre autorisation temporaire : il fonctionne aussi sans clé API
    // (compte gratuit). On n'envoie l'en-tête apikey que si une clé est configurée.
    const h = clave ? { headers: cabeceras(clave) } : {};
    const base = `${API}/games/${n.dominio}/mods/${n.modId}`;
    broadcast('mods:progreso', { dominio: n.dominio, id: `${n.modId}-${n.fileId}`, fase: 'preparation' });
    const [mod, fichero] = await Promise.all([
        pedir(`${base}.json`, h).catch(() => ({})),
        pedir(`${base}/files/${n.fileId}.json`, h).catch(() => ({}))
    ]);
    const qs = n.key ? `?key=${encodeURIComponent(n.key)}&expires=${encodeURIComponent(n.expires || '')}` : '';
    const enlaces = await pedir(`${base}/files/${n.fileId}/download_link.json${qs}`, h);
    const enlace = Array.isArray(enlaces) ? enlaces[0]?.URI : enlaces?.URI;
    if (!enlace) throw new Error('Nexus Mods n’a pas fourni de lien de téléchargement');
    const nombreArchivo = path.basename(String(enlace).split('?')[0]) || `${n.modId}-${n.fileId}.zip`;
    const dirA = path.join(dirDominio(n.dominio), 'archives');
    await fsp.mkdir(dirA, { recursive: true });
    const archivo = path.join(dirA, nombreArchivo.replace(/[<>:"/\\|?*]/g, '_'));
    const id = `${n.modId}-${n.fileId}`;
    const nombre = mod.name || fichero.name || nombreArchivo;
    await descargarArchivo(enlace, archivo, (r, t) => broadcast('mods:progreso', { dominio: n.dominio, id, fase: 'telechargement', nombre, recibido: r, total: t }));
    return instalarArchivo(n.dominio, archivo, {
        id, nombre, version: fichero.version || mod.version || '', modId: n.modId, fileId: n.fileId,
        autor: mod.author || '', imagen: mod.picture_url || '', descripcion: mod.summary || '',
        categoria: mod.category_name || '', nexusUrl: `https://www.nexusmods.com/${n.dominio}/mods/${n.modId}`,
        endorsements: mod.endorsement_count || 0, descargas: mod.mod_downloads || 0
    });
}

const colaNxm = [];
let ventanaLista = false;
async function recibirNxm(url) {
    const c = await cargarConfig();
    if (!c.nxmActivo) return;
    if (!ventanaLista) { colaNxm.push(url); return; }
    const n = analizarNxm(url);
    broadcast('mods:abrir', { dominio: n?.dominio || null });
    try { await descargarNxm(url); }
    catch (e) { broadcast('mods:progreso', { dominio: n?.dominio, fase: 'error', error: String(e.message || e) }); }
}
function recibirArgs(argv = []) {
    for (const a of argv) if (/^nxm:\/\//i.test(String(a))) recibirNxm(String(a));
}

// Registre Windows : qui gère nxm aujourd'hui ?
function regQuery(clave) {
    return new Promise((res) => execFile('reg', ['query', clave, '/ve'], { windowsHide: true }, (err, out) => {
        if (err) return res(null);
        const m = String(out).match(/REG_(?:EXPAND_)?SZ\s+(.*)/);
        res(m ? m[1].trim() : '');
    }));
}
function regAdd(clave, valor, nombre) {
    const args = ['add', clave, '/f'];
    if (nombre) args.push('/v', nombre); else args.push('/ve');
    if (valor != null) args.push('/d', valor);
    return new Promise((res) => execFile('reg', args, { windowsHide: true }, (err) => res(!err)));
}
async function propietarioNxm() {
    const cmd = await regQuery('HKCU\\Software\\Classes\\nxm\\shell\\open\\command') ?? await regQuery('HKLM\\Software\\Classes\\nxm\\shell\\open\\command');
    if (!cmd) return { comando: null, nombre: null, nosotros: false };
    const nosotros = cmd.toLowerCase().includes(path.basename(process.execPath).toLowerCase()) && cmd.toLowerCase().includes(path.dirname(process.execPath).toLowerCase());
    const nombre = /vortex/i.test(cmd) ? 'Vortex' : /nxmhandler|modorganizer|mo2/i.test(cmd) ? 'Mod Organizer 2' : nosotros ? 'Project Lightning' : path.basename(cmd.replace(/^"([^"]+)".*$/, '$1').split(' ')[0]);
    return { comando: cmd, nombre, nosotros };
}

async function activarNxm(activo, { forzar = false } = {}) {
    const c = await cargarConfig();
    if (activo) {
        const prop = await propietarioNxm();
        if (prop.comando && !prop.nosotros && !forzar) return { ok: false, conflicto: prop.nombre };
        if (prop.comando && !prop.nosotros) c.respaldoNxm = { comando: prop.comando, nombre: prop.nombre };
        const ok = app.setAsDefaultProtocolClient('nxm');
        if (!ok) return { ok: false, error: 'Windows a refusé l’association' };
        c.nxmActivo = true;
    } else {
        try { app.removeAsDefaultProtocolClient('nxm'); } catch {}
        if (c.respaldoNxm?.comando) {
            await regAdd('HKCU\\Software\\Classes\\nxm', 'URL:NXM Protocol');
            await regAdd('HKCU\\Software\\Classes\\nxm', '', 'URL Protocol');
            await regAdd('HKCU\\Software\\Classes\\nxm\\shell\\open\\command', c.respaldoNxm.comando);
        }
        c.nxmActivo = false;
    }
    await guardarConfig();
    return { ok: true, ...(await estadoConfig()) };
}

async function estadoConfig() {
    const c = await cargarConfig();
    const prop = process.platform === 'win32' ? await propietarioNxm() : { nombre: null };
    return { tieneClave: !!c.clave, usuario: c.usuario || null, nxmActivo: !!c.nxmActivo, nxmPropietario: prop.nombre, respaldo: c.respaldoNxm?.nombre || null, autoDesplegar: c.autoDesplegar !== false };
}

// ───────────────────────── Détection automatique des jeux ─────────────────────────
// Le domaine Nexus n'est jamais demandé à l'utilisateur : on le déduit du titre puis on
// vérifie qu'il existe vraiment sur le site (200/3xx), pour ne jamais ouvrir une page 404.
const dominiosVivos = new Map();   // domaine -> { ok, ts }

function existeDominioNexus(dominio) {
    const k = String(dominio || '').toLowerCase();
    if (!DOMINIO_OK.test(k)) return Promise.resolve(false);
    const m = dominiosVivos.get(k);
    const vida = m?.ok ? 7 * 24 * 3600 * 1000 : 15 * 60 * 1000;   // un 404 peut être un raté réseau
    if (m && Date.now() - m.ts < vida) return Promise.resolve(m.ok);
    return new Promise((res) => {
        let cerrado = false;
        const req = net.request({ url: `https://www.nexusmods.com/${k}`, method: 'GET', redirect: 'follow' });
        const fin = (v) => {
            if (cerrado) return;
            cerrado = true;
            clearTimeout(temporizador);
            dominiosVivos.set(k, { ok: v, ts: Date.now() });
            res(v);
        };
        const temporizador = setTimeout(() => { try { req.abort(); } catch {} fin(false); }, 12000);
        req.setHeader('User-Agent', UA);
        req.setHeader('Accept', 'text/html,application/xhtml+xml');
        req.on('response', (r) => {
            const ok = r.statusCode >= 200 && r.statusCode < 400;
            try { r.destroy?.(); } catch {}
            try { req.abort(); } catch {}
            fin(ok);
        });
        req.on('error', () => fin(false));
        try { req.end(); } catch { fin(false); }
    });
}

async function resolverJuego({ nombre, carpeta, exe, max, estricto } = {}) {
    const clave = nexusDomain.normalizar(nombre);
    if (!clave) return { dominio: null, verificado: false };
    // Mode strict (entrées du registre Windows) : seuls les jeux de la table connue sont
    // acceptés, sinon « Discord » deviendrait le domaine « discord ».
    if (estricto && !nexusDomain.conocido(nombre)) return { dominio: null, verificado: false, estricto: true };
    const c = await cargarConfig();
    c.resueltos = c.resueltos && typeof c.resueltos === 'object' ? c.resueltos : {};
    const guardado = c.resueltos[clave];
    // Un échec n'est pas une vérité : on le retente vite au lieu de le figer 30 jours.
    const vida = guardado?.dominio ? 30 * 24 * 3600 * 1000 : 10 * 60 * 1000;
    if (guardado && Date.now() - Number(guardado.ts || 0) < vida) {
        return { dominio: guardado.dominio || null, verificado: !!guardado.dominio, guardado: true };
    }
    const extra = [];
    if (carpeta) extra.push(path.basename(String(carpeta).replace(/[\\/]+$/, '')));
    if (exe) extra.push(path.basename(String(exe)).replace(/\.exe$/i, ''));
    const r = await nexusDomain.resolver(nombre, {
        probe: existeDominioNexus,
        extra,
        maxCandidatos: Math.max(1, Math.min(8, Number(max) || 6))
    });
    c.resueltos[clave] = { dominio: r.dominio, ts: Date.now() };
    await guardarConfig();
    return r;
}

// Résout plusieurs jeux en parallèle modéré : le site n'aime pas les rafales.
async function resolverVarios(juegos, { limite = 3, max } = {}) {
    const lista = Array.isArray(juegos) ? juegos.slice(0, 300) : [];
    const out = new Array(lista.length);
    let siguiente = 0;
    const obrero = async () => {
        while (siguiente < lista.length) {
            const i = siguiente++;
            const j = lista[i] || {};
            try { out[i] = { ...j, ...(await resolverJuego({ ...j, max })) }; }
            catch { out[i] = { ...j, dominio: null, verificado: false }; }
        }
    };
    await Promise.all(Array.from({ length: Math.min(limite, lista.length || 1) }, obrero));
    return out;
}

// ───────────────────────── IPC ─────────────────────────
function registrarModsIPC() {
    const h = (canal, fn) => ipcMain.handle(canal, async (_e, p = {}) => {
        try { return await fn(p || {}); } catch (err) { return { ok: false, error: String(err?.message || err), code: err?.code, url: err?.url }; }
    });
    h('mods:config', () => estadoConfig());
    h('mods:detectarJuegos', async ({ forzar } = {}) => ({ ok: true, juegos: await locator.escanear({ forzar: !!forzar }) }));
    h('mods:resolverJuegos', ({ juegos, max } = {}) => resolverVarios(juegos, { max }));
    h('mods:resolverJuego', (j = {}) => resolverJuego(j));
    h('mods:setAutoDesplegar', async ({ activo }) => {
        const c = await cargarConfig();
        c.autoDesplegar = !!activo;
        await guardarConfig();
        return { ok: true, autoDesplegar: c.autoDesplegar };
    });
    h('mods:setClave', ({ clave }) => definirClave(clave));
    h('mods:setNxm', ({ activo, forzar }) => activarNxm(!!activo, { forzar: !!forzar }));
    h('mods:juegos', async () => {
        const nombres = new Set();
        try {
            for (const d of await fsp.readdir(RAIZ(), { withFileTypes: true })) {
                if (d.isDirectory() && DOMINIO_OK.test(d.name)) nombres.add(d.name);
            }
        } catch {}
        const c = await cargarConfig();
        for (const d of Array.isArray(c.dominios) ? c.dominios : []) if (DOMINIO_OK.test(d)) nombres.add(d);
        return Promise.all([...nombres].map(async (d) => publico(await estado(d))));
    });
    h('mods:elegirJuego', async () => {
        const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow() || undefined, {
            properties: ['openDirectory'], title: 'Dossier d’installation du jeu'
        });
        if (r.canceled || !r.filePaths[0]) return { ok: true, cancelado: true };
        const carpeta = path.resolve(r.filePaths[0]);
        const detectados = await locator.escanear();
        const juego = locator.buscarPorCarpeta(detectados, carpeta);
        const nombre = juego?.nombre || path.basename(carpeta);
        const exe = juego?.exe || locator.extraerExe(carpeta);
        const res = await resolverJuego({ nombre, carpeta, exe });
        const d = res.dominio || ('local-' + crypto.createHash('sha1').update(nexusDomain.normalizar(nombre)).digest('hex').slice(0, 10));
        const c = await cargarConfig();
        c.dominios = Array.isArray(c.dominios) ? c.dominios : [];
        if (!c.dominios.includes(d)) { c.dominios.push(d); await guardarConfig(); }
        const e = await estado(d);
        e.nombre = nombre;
        e.carpetaJuego = carpeta;
        await guardarEstado(e);
        return { ok: true, dominio: d, nombre, sinNexus: !res.dominio, estado: publico(e) };
    });
    h('mods:agregarJuego', async ({ dominio, carpeta, nombre, exe } = {}) => {
        let d = String(dominio || '').toLowerCase().trim();
        if (!DOMINIO_OK.test(d)) {
            // Aucun domaine fourni : on le déduit du titre (ou du dossier) et on le vérifie.
            const etiqueta = nombre || (carpeta ? path.basename(String(carpeta).replace(/[\\/]+$/, '')) : '');
            const r = await resolverJuego({ nombre: etiqueta, carpeta: carpeta || null, exe: exe || null });
            // Jeu absent de Nexus : il garde un identifiant local, ses profils et son déploiement.
            d = r.dominio || ('local-' + crypto.createHash('sha1').update(nexusDomain.normalizar(etiqueta) || String(Date.now())).digest('hex').slice(0, 10));
        }
        const c = await cargarConfig();
        c.dominios = Array.isArray(c.dominios) ? c.dominios : [];
        if (!c.dominios.includes(d)) { c.dominios.push(d); await guardarConfig(); }
        await fsp.mkdir(dirDominio(d), { recursive: true });
        const e = await estado(d);
        if (carpeta && !e.carpetaJuego) { e.carpetaJuego = path.resolve(String(carpeta)); await guardarEstado(e); }
        if (nombre && !e.nombre) { e.nombre = String(nombre); await guardarEstado(e); }
        return publico(e);
    });
    h('mods:estado', async ({ dominio }) => publico(await estado(String(dominio || '').toLowerCase())));
    h('mods:setCarpeta', async ({ dominio, carpeta, elegir, sugerida }) => {
        const e = await estado(dominio);
        if (elegir) {
            const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow() || undefined, { properties: ['openDirectory'], defaultPath: sugerida || e.carpetaJuego || undefined });
            if (r.canceled || !r.filePaths[0]) return publico(e);
            carpeta = r.filePaths[0];
        }
        if (Object.keys(e.despliegue.ficheros).length && carpeta !== e.carpetaJuego) throw new Error('Retire d’abord les mods déployés avant de changer de dossier');
        e.carpetaJuego = carpeta ? path.resolve(String(carpeta)) : null;
        await guardarEstado(e);
        return publico(e);
    });
    h('mods:setSubcarpeta', async ({ dominio, subcarpeta }) => {
        const e = await estado(dominio);
        if (Object.keys(e.despliegue.ficheros).length) throw new Error('Retire d’abord les mods déployés');
        const s = String(subcarpeta || '').replace(/^[\\/]+|[\\/]+$/g, '');
        if (s && (s.includes('..') || path.isAbsolute(s))) throw new Error('Sous-dossier invalide');
        e.subcarpeta = s;
        await guardarEstado(e);
        return publico(e);
    });
    h('mods:instalarArchivo', async ({ dominio }) => {
        const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow() || undefined, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Archives', extensions: ['zip', '7z', 'rar'] }] });
        if (r.canceled) return { ok: true, cancelado: true };
        let ult = null;
        for (const f of r.filePaths) ult = await instalarArchivo(dominio, f);
        return ult;
    });
    h('mods:instalarRuta', ({ dominio, ruta }) => instalarArchivo(dominio, String(ruta)));   // tests et glisser-déposer
    h('mods:fomodInstalar', async ({ dominio, id, seleccion }) => {
        const e = await estado(dominio);
        const p = e.pendientes[id];
        if (!p) throw new Error('Installation en attente introuvable');
        const staging = path.join(dirDominio(dominio), 'staging', id);
        broadcast('mods:progreso', { dominio, id, fase: 'extraction', nombre: p.meta?.nombre });
        await aplicarFomodEnSitio(staging, p.fomod, seleccion || {}, contextoFomod(e));
        return finalizarInstalacion(dominio, id, { ...p.meta, fomodInfo: p.fomod?.info || null, fomodAplicado: true });
    });
    // [design] Assistant FOMOD : données complètes (images résolues) puis évaluation à chaque choix.
    h('mods:fomodDatos', async ({ dominio, id }) => {
        const e = await estado(dominio);
        const p = e.pendientes[id];
        if (!p?.fomod) throw new Error('Installation en attente introuvable');
        const staging = path.join(dirDominio(dominio), 'staging', id);
        const ev = fomodLib.evaluarTodo(p.fomod, {}, contextoFomod(e));
        return { ok: true, id, nombre: p.meta?.nombre || id, fomod: p.fomod, imagenes: await imagenesFomod(staging, p.fomod), ...ev };
    });
    h('mods:fomodEvaluar', async ({ dominio, id, seleccion }) => {
        const e = await estado(dominio);
        const p = e.pendientes[id];
        if (!p?.fomod) throw new Error('Installation en attente introuvable');
        const ctx = contextoFomod(e);
        const r = fomodLib.resolver(p.fomod, seleccion || {}, ctx);
        return { ok: true, ...r.evaluacion, nFicheros: r.ficheros.length };
    });
    // [design] Navigateur Nexus intégré (téléchargement sans clé API).
    h('mods:nexusNavegador', ({ dominio, url, modId, fileId } = {}) => {
        const d = String(dominio || '').toLowerCase();
        const u = url || (modId && DOMINIO_OK.test(d) ? urlFicheroNexus(d, modId, fileId) : null);
        return obtenerNavegador().abrir({ dominio: DOMINIO_OK.test(d) ? d : null, url: u });
    });
    h('mods:nexusNavegadorDominio', ({ dominio }) => { obtenerNavegador().setDominio(String(dominio || '').toLowerCase()); return { ok: true }; });
    h('mods:nexusOlvidar', () => obtenerNavegador().olvidar());
    h('mods:nexusBuscar', ({ dominio, q, tri }) => nexusBuscar(String(dominio || '').toLowerCase(), q, tri));
    h('mods:nexusArchivos', ({ dominio, modId }) => nexusArchivos(dominio, modId));
    // [design] Priorité, notes, vérification du déploiement.
    h('mods:conflictosGrupos', async ({ dominio }) => conflictosGrupos(await estado(dominio)));
    h('mods:priorizar', async ({ dominio, id, sobre }) => {
        const e = await estado(dominio);
        if (priorizar(e, id, sobre)) { e.cambiosPendientes = true; await guardarEstado(e); }
        return publico(e);
    });
    h('mods:nota', async ({ dominio, id, nota }) => {
        const e = await estado(dominio);
        const m = e.mods.find((x) => x.id === id);
        if (!m) throw new Error('Mod introuvable');
        m.nota = String(nota || '').slice(0, 2000);
        await guardarEstado(e);
        return publico(e);
    });
    h('mods:verificar', ({ dominio }) => verificarDespliegue(dominio));
    h('mods:fomodCancelar', async ({ dominio, id }) => {
        const e = await estado(dominio);
        delete e.pendientes[id];
        await fsp.rm(path.join(dirDominio(dominio), 'staging', id), { recursive: true, force: true });
        await guardarEstado(e);
        return publico(e);
    });
    h('mods:actualizar', async ({ dominio, id, activo, mover, posicion }) => {
        const e = await estado(dominio);
        const i = e.mods.findIndex((m) => m.id === id);
        if (i < 0) throw new Error('Mod introuvable');
        if (typeof activo === 'boolean') e.mods[i].activo = activo;
        if (mover === -1 && i > 0) [e.mods[i - 1], e.mods[i]] = [e.mods[i], e.mods[i - 1]];
        if (mover === 1 && i < e.mods.length - 1) [e.mods[i + 1], e.mods[i]] = [e.mods[i], e.mods[i + 1]];
        // [design] glisser-déposer : position cible directe
        if (Number.isInteger(posicion) && posicion >= 0 && posicion < e.mods.length && posicion !== i) {
            const [m] = e.mods.splice(i, 1);
            e.mods.splice(posicion, 0, m);
        }
        e.cambiosPendientes = true;
        await guardarEstado(e);
        return publico(e);
    });
    // [design] tout activer / tout désactiver en un appel
    h('mods:activarTodos', async ({ dominio, activo }) => {
        const e = await estado(dominio);
        for (const m of e.mods) m.activo = !!activo;
        e.cambiosPendientes = true;
        await guardarEstado(e);
        return publico(e);
    });
    h('mods:eliminar', async ({ dominio, id }) => {
        const e = await estado(dominio);
        if (Object.values(e.despliegue.ficheros).some((f) => f.mod === id)) throw new Error('Retire d’abord les mods déployés, puis supprime');
        e.mods = e.mods.filter((m) => m.id !== id);
        delete e.pendientes[id];
        await fsp.rm(path.join(dirDominio(dominio), 'staging', id), { recursive: true, force: true });
        await guardarEstado(e);
        return publico(e);
    });
    h('mods:desplegar', ({ dominio }) => desplegar(dominio));
    h('mods:retirar', ({ dominio }) => retirarTodo(dominio));
    h('mods:conflictos', async ({ dominio }) => conflictos(await estado(dominio)));
    h('mods:perfilGuardar', ({ dominio, nombre }) => guardarPerfil(dominio, nombre));
    h('mods:perfilCargar', ({ dominio, nombre }) => cargarPerfil(dominio, nombre));
    h('mods:perfilEliminar', ({ dominio, nombre }) => eliminarPerfil(dominio, nombre));
    h('mods:ordenAuto', async ({ dominio }) => {
        const e = await estado(dominio);
        const plugins = await pluginsActivos(e);
        const orden = await ordenarPlugins(plugins);
        return { ok: true, orden, plugins: plugins.map((p) => p.nombre) };
    });
    h('mods:ordenGuardar', async ({ dominio, orden }) => {
        const e = await estado(dominio);
        const plugins = await pluginsActivos(e);
        const permitidos = new Set(plugins.map((p) => p.nombre));
        const lista = (Array.isArray(orden) && orden.length ? orden : await ordenarPlugins(plugins)).filter((n) => permitidos.has(n));
        e.ordenPlugins = lista;
        await guardarEstado(e);
        const dir = await escribirOrden(dominio, lista);
        return { ok: true, orden: lista, dir };
    });
    h('mods:actualizaciones', ({ dominio }) => comprobarActualizaciones(dominio));
    h('mods:nexusLista', ({ dominio, tipo }) => nexusLista(dominio, tipo));
    h('mods:nexusMod', async ({ dominio, modId }) => ({ mod: await nexusMod(dominio, modId), archivos: await nexusArchivos(dominio, modId) }));
    h('mods:nexusInstalar', ({ dominio, modId, fileId }) => nexusInstalar(dominio, modId, fileId));
    h('mods:nexusSeguidos', async ({ dominio }) => {
        const clave = await leerClave();
        if (!clave) throw new Error('Clé API Nexus Mods requise.');
        const lista = await nexusApi('/user/tracked_mods.json');
        const ids = (Array.isArray(lista) ? lista : []).filter((x) => x.domain_name === dominio).slice(0, 24).map((x) => x.mod_id);
        const mods = [];
        for (const id of ids) { try { mods.push(await nexusMod(dominio, id)); } catch {} }
        return mods;
    });
    h('mods:abrirNexus', ({ dominio, url }) => { shell.openExternal(url || `https://www.nexusmods.com/${DOMINIO_OK.test(dominio) ? dominio : ''}`); return true; });
    // [rework] Repli quand le captcha échoue dans la fenêtre intégrée : Nexus s'ouvre dans le navigateur du système et
    // le bouton « Mod Manager Download » (lien nxm://) installe le mod ici. Les liens nxm sont activés au passage si
    // aucune autre application ne les gère ; sinon on le dit (l'utilisateur choisit dans Paramètres › Nexus Mods).
    h('mods:nexusExterno', async ({ dominio, url } = {}) => {
        const d = String(dominio || '').toLowerCase();
        const destino = url && /^https:\/\/([a-z0-9-]+\.)*nexusmods\.com(\/|$)/i.test(String(url)) ? String(url)
            : `https://www.nexusmods.com/${DOMINIO_OK.test(d) && !/^local-/.test(d) ? d : ''}`;
        let r = await estadoConfig();
        let activado = false;
        if (!r.nxmActivo && process.platform === 'win32') {
            const a = await activarNxm(true);
            if (a?.ok) { r = a; activado = true; }
            else r = { ...r, conflicto: a?.conflicto || null, error: a?.error || null };
        }
        await shell.openExternal(destino);
        console.log(`[mods] Nexus ouvert dans le navigateur du système (${destino}) ; nxm actif : ${!!r.nxmActivo}${activado ? ' (activé maintenant)' : ''}`);
        return { ok: true, url: destino, nxmActivo: !!r.nxmActivo, activado, conflicto: r.conflicto || null, error: r.error || null };
    });
    h('mods:abrirCarpeta', async ({ dominio }) => { const e = await estado(dominio); if (e.carpetaJuego) shell.openPath(e.carpetaJuego); return true; });
    h('mods:abrirStaging', async ({ dominio, id }) => { shell.openPath(path.join(dirDominio(dominio), 'staging', id)); return true; });
    h('mods:nxm', ({ url }) => descargarNxm(url));
    h('mods:listo', () => {   // l'interface est prête : on traite les liens arrivés au démarrage
        ventanaLista = true;
        const cola = colaNxm.splice(0);
        cola.forEach((u) => recibirNxm(u));
        return true;
    });
    // Lien nxm qui a lancé l'app à froid.
    recibirArgs(process.argv);
}

module.exports = {
    registrarModsIPC, recibirArgs, analizarNxm, normalizarRaiz, conflictos, ordenarPlugins, analizarFomodXml, parseXml, aplicarFomodEnSitio,
    // [design] exposés pour les tests
    conflictosGrupos, resumenConflictos, priorizar, versionDistinta, desplegar, retirarTodo, verificarDespliegue, _estado: estado
};
