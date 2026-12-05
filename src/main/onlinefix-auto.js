// [rework] OnlineFix appliqué automatiquement après l'installation d'un jeu.
// • Réglage : config.json « onlineFixAuto » (Paramètres › Bibliothèque), activé par défaut.
// • Catalogue : le même que la page OnlineFix (onlinefix-fixes.json : title, appId, uris, uploadDate).
// • Correspondance STRICTE (jamais le fix d'un autre jeu) :
//     – la fiche a un AppID Steam → seulement une entrée du catalogue avec ce même AppID ;
//     – sinon → titre identique une fois normalisé (accents, ™®©, ponctuation), et un seul jeu possible
//       (deux AppID différents pour le même titre = ambigu = rien).
// • Téléchargement / extraction : la fonction de la page OnlineFix (main.js, descargarOnlineFix).
// • Journal : userData/onlinefix-auto.json (50 dernières applications) + console « [onlinefix-auto] ».
'use strict';

const fs = require('fs');
const path = require('path');

const CATALOGO_URL = 'https://nexus-links-alpha.vercel.app/onlinefix-fixes.json';
const CATALOGO_TTL_MS = 60 * 60 * 1000;
const MAX_HISTORIAL = 50;

// ───────────────────────── Fonctions pures (testées) ─────────────────────────
function normalizarTitulo(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/[™®©]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}

const fechaDe = (e) => Date.parse(e?.uploadDate || '') || 0;
const masReciente = (lista) => lista.slice().sort((a, b) => fechaDe(b) - fechaDe(a))[0] || null;

/**
 * @param juego fiche de la bibliothèque { nombre, steam_id }
 * @param catalogo entrées { title, appId, uris, uploadDate }
 * @returns {{ entrada: object|null, motivo: string }}
 */
function emparejar(juego, catalogo) {
    const lista = (Array.isArray(catalogo) ? catalogo : []).filter((e) => e && Array.isArray(e.uris) && e.uris.length);
    const steam = Number(juego?.steam_id) || null;
    const titulo = normalizarTitulo(juego?.nombre);
    if (steam) {
        const porId = lista.filter((e) => Number(e.appId) === steam);
        if (porId.length) return { entrada: masReciente(porId), motivo: 'appid' };
        // Entrée sans AppID au titre identique : acceptée. Avec un AUTRE AppID : refusée (autre jeu / autre édition).
        const sinId = lista.filter((e) => !Number(e.appId) && titulo && normalizarTitulo(e.title) === titulo);
        if (sinId.length) return { entrada: masReciente(sinId), motivo: 'titre' };
        return { entrada: null, motivo: 'aucun' };
    }
    if (!titulo) return { entrada: null, motivo: 'aucun' };
    const porTitulo = lista.filter((e) => normalizarTitulo(e.title) === titulo);
    if (!porTitulo.length) return { entrada: null, motivo: 'aucun' };
    const ids = new Set(porTitulo.map((e) => Number(e.appId) || 0));
    if (ids.size > 1) return { entrada: null, motivo: 'ambigu' };
    return { entrada: masReciente(porTitulo), motivo: 'titre' };
}

/**
 * Dossier racine du jeu dans le dossier d'installation : on descend tant qu'il n'y a qu'un seul sous-dossier
 * et aucun fichier utile (repack « Jeu\Jeu\… »). L'OnlineFix s'extrait à côté de l'exécutable principal
 * quand il est connu et situé dans ce dossier.
 */
function racineJeu(racine, exe = '', fsx = fs) {
    let dir = String(racine || '').trim();
    if (!dir) return '';
    const exeDir = exe ? path.dirname(String(exe)) : '';
    for (let i = 0; i < 4; i++) {
        let entradas;
        try { entradas = fsx.readdirSync(dir, { withFileTypes: true }); } catch { break; }
        const dirs = entradas.filter((e) => e.isDirectory());
        const ficheros = entradas.filter((e) => e.isFile() && !/\.(txt|url|nfo|ico|ini|log|md)$/i.test(e.name));
        if (dirs.length === 1 && ficheros.length === 0) dir = path.join(dir, dirs[0].name);
        else break;
    }
    // exe principal juste dans un sous-dossier de la racine (« Jeu\Binaries\Win64\x.exe ») : on reste à la racine ;
    // exe à la racine trouvée ou au-dessus : la racine trouvée.
    if (exeDir && path.resolve(exeDir).toLowerCase() === path.resolve(dir).toLowerCase()) return exeDir;
    return dir;
}

// ───────────────────────── Électron (réglage, journal, application) ─────────────────────────
let deps = { descargar: null };
let cacheCatalogo = { en: 0, datos: null };
const enCurso = new Set();

function configurar(d = {}) { deps = { ...deps, ...d }; }

function userData() { return require('electron').app.getPath('userData'); }

function activo() {
    try {
        const c = JSON.parse(fs.readFileSync(path.join(userData(), 'config.json'), 'utf8'));
        return c.onlineFixAuto !== false;
    } catch { return true; }
}

const FICHERO = () => path.join(userData(), 'onlinefix-auto.json');
function leerHistorial() { try { const d = JSON.parse(fs.readFileSync(FICHERO(), 'utf8')); return Array.isArray(d.historial) ? d.historial : []; } catch { return []; } }
function anotar(entrada) {
    const h = [entrada, ...leerHistorial()].slice(0, MAX_HISTORIAL);
    try { fs.writeFileSync(FICHERO(), JSON.stringify({ historial: h }, null, 2), 'utf8'); } catch (e) { console.warn('[onlinefix-auto] journal non écrit :', e?.message || e); }
}

async function catalogo() {
    if (cacheCatalogo.datos && Date.now() - cacheCatalogo.en < CATALOGO_TTL_MS) return cacheCatalogo.datos;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    try {
        const r = await fetch(CATALOGO_URL, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const d = await r.json();
        cacheCatalogo = { en: Date.now(), datos: Array.isArray(d?.downloads) ? d.downloads : [] };
        return cacheCatalogo.datos;
    } finally { clearTimeout(t); }
}

function avisar(datos) {
    try {
        const { BrowserWindow } = require('electron');
        for (const w of BrowserWindow.getAllWindows()) { try { if (!w.isDestroyed()) w.webContents.send('onlinefix:auto', datos); } catch { /*ignore*/ } }
    } catch { /*ignore*/ }
}

/**
 * Après l'installation d'un jeu (biblioteca-ipc.autoConfigurerJuego, motif « installation »).
 * @param juego fiche { id, nombre, steam_id, ruta_ejecutable }
 * @param racine dossier d'installation
 */
async function trasInstalacion({ juego, racine, exe = '' } = {}) {
    const nombre = String(juego?.nombre || '');
    if (!juego || !racine) return { ok: false, raison: 'donnees' };
    if (!activo()) { console.log(`[onlinefix-auto] ${nombre} : désactivé dans les paramètres`); return { ok: false, raison: 'desactive' }; }
    if (typeof deps.descargar !== 'function') return { ok: false, raison: 'indisponible' };
    const cle = `${juego.id}`;
    if (enCurso.has(cle)) return { ok: false, raison: 'en-cours' };
    enCurso.add(cle);
    try {
        let cat;
        try { cat = await catalogo(); } catch (e) { console.warn(`[onlinefix-auto] ${nombre} : catalogue indisponible (${e?.message || e})`); return { ok: false, raison: 'catalogue' }; }
        const { entrada, motivo } = emparejar(juego, cat);
        if (!entrada) { console.log(`[onlinefix-auto] ${nombre} : aucun OnlineFix (${motivo})`); return { ok: false, raison: motivo }; }
        const deja = leerHistorial().find((h) => h.ok && h.juegoId === juego.id && Number(h.appId || 0) === Number(entrada.appId || 0) && h.uploadDate === entrada.uploadDate);
        if (deja) { console.log(`[onlinefix-auto] ${nombre} : déjà appliqué le ${deja.en}`); return { ok: false, raison: 'deja' }; }
        const destino = racineJeu(racine, exe || juego.ruta_ejecutable);
        console.log(`[onlinefix-auto] ${nombre} : application de « ${entrada.title} » (AppID ${entrada.appId || '—'}, ${motivo}, ${entrada.uploadDate || 'date ?'}) dans ${destino}`);
        avisar({ fase: 'inicio', juegoId: juego.id, nombre, fix: entrada.title });
        let r;
        try { r = await deps.descargar({ uris: entrada.uris, destinationDir: destino, gameTitle: entrada.title }); }
        catch (e) { r = { ok: false, message: String(e?.message || e) }; }
        const reg = {
            en: new Date().toISOString(), juegoId: juego.id, nombre, steamId: Number(juego.steam_id) || null,
            fix: entrada.title, appId: Number(entrada.appId) || null, uploadDate: entrada.uploadDate || null, motivo, destino,
            ok: !!r?.ok, mensaje: String(r?.message || '').slice(0, 500)
        };
        anotar(reg);
        console.log(`[onlinefix-auto] ${nombre} : ${reg.ok ? 'appliqué' : 'échec'} — ${reg.mensaje}`);
        avisar({ fase: reg.ok ? 'fin' : 'error', juegoId: juego.id, nombre, fix: entrada.title, mensaje: reg.mensaje });
        return { ok: reg.ok, ...reg };
    } finally { enCurso.delete(cle); }
}

function registrarIPC() {
    const { ipcMain } = require('electron');
    ipcMain.handle('onlinefix:auto:historial', () => leerHistorial());
}

module.exports = { normalizarTitulo, emparejar, racineJeu, configurar, trasInstalacion, registrarIPC, activo };
