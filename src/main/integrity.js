// [design] Vérification d'intégrité des jeux — canaux IPC « integ:* ».
// Trois méthodes, selon le jeu :
//   1. Jeux Steam / Epic importés : on demande au store de vérifier (steam://validate, action=verify d'Epic).
//      GOG Galaxy n'a pas de lien pour ça : l'interface explique où cliquer.
//   2. Fichiers d'empreintes livrés avec les jeux téléchargés (.md5 / .sfv / .sha1 / .sha256, ceux que lit
//      QuickSFV.exe) : vérifiés ici, sans lancer QuickSFV. Ils contrôlent les fichiers TÉLÉCHARGÉS (setup, .bin),
//      donc à faire avant ou après l'installation, tant que ces fichiers sont là.
//   3. Référence locale : instantané du dossier du jeu installé (chemin, taille, empreinte rapide = SHA-1 du premier
//      et du dernier Mo + taille ; option « complète » = SHA-1 du fichier entier), puis comparaison :
//      manquants / modifiés / ajoutés. userData/integrity/<clé>.json.
// Rien n'est jamais écrit dans le dossier du jeu ni dans biblioteca.db. Pas de réparation hors store (rien à
// retélécharger) : on signale seulement.
'use strict';

const { ipcMain, app, shell, dialog, BrowserWindow } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const DIR = () => path.join(app.getPath('userData'), 'integrity');
const CLAVE_OK = /^[a-z0-9:_.-]{1,120}$/i;
const EXT_SUMAS = /\.(md5|sfv|sha1|sha256)$/i;
let tarea = null;   // { cancelada }

function broadcast(data) {
    for (const w of BrowserWindow.getAllWindows()) { try { if (!w.isDestroyed()) w.webContents.send('integ:progreso', data); } catch {} }
}
function archivoRef(clave) {
    if (!CLAVE_OK.test(String(clave || ''))) throw new Error('Clé de jeu invalide');
    return path.join(DIR(), String(clave).replace(/:/g, '_') + '.json');
}
function nuevaTarea() {
    if (tarea && !tarea.terminada) throw new Error('Une vérification est déjà en cours');
    tarea = { cancelada: false, terminada: false };
    return tarea;
}
const fin = (t) => { t.terminada = true; };

// ───────────────────────── Empreintes ─────────────────────────
let CRC_TABLA = null;
function crc32Js(buf, crc) {
    if (!CRC_TABLA) {
        CRC_TABLA = new Int32Array(256);
        for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLA[n] = c; }
    }
    crc = ~crc;
    for (let i = 0; i < buf.length; i++) crc = CRC_TABLA[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    return ~crc >>> 0;
}
const crc32 = typeof zlib.crc32 === 'function' ? (b, c) => zlib.crc32(b, c) : crc32Js;

/** Empreinte d'un fichier entier, en flux, avec progression (octets lus). */
function hashArchivo(p, algo, t, onBytes) {
    return new Promise((res, rej) => {
        const h = algo === 'crc32' ? null : crypto.createHash(algo);
        let crc = 0;
        const s = fs.createReadStream(p, { highWaterMark: 1 << 20 });
        s.on('data', (b) => {
            if (t?.cancelada) { s.destroy(); return rej(Object.assign(new Error('Annulé'), { cancel: true })); }
            if (h) h.update(b); else crc = crc32(b, crc);
            onBytes?.(b.length);
        });
        s.on('error', rej);
        s.on('end', () => res(h ? h.digest('hex') : crc.toString(16).padStart(8, '0')));
    });
}
async function hashRapido(p, size) {
    const h = crypto.createHash('sha1');
    const fd = await fsp.open(p, 'r');
    try {
        const n = Math.min(size, 1 << 20);
        const b = Buffer.alloc(n);
        await fd.read(b, 0, n, 0); h.update(b);
        if (size > n) { const { bytesRead } = await fd.read(b, 0, n, size - n); h.update(b.subarray(0, bytesRead)); }
    } finally { await fd.close(); }
    h.update(String(size));
    return h.digest('hex');
}

async function recorrer(dir, base = dir, out = [], t = null) {
    if (t?.cancelada) return out;
    let ents = [];
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of ents) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) await recorrer(p, base, out, t);
        else if (e.isFile()) out.push(path.relative(base, p));
    }
    return out;
}

// ───────────────────────── 3. Référence locale ─────────────────────────
async function leerRef(clave) { try { return JSON.parse(await fsp.readFile(archivoRef(clave), 'utf8')); } catch { return null; } }

async function crearReferencia({ clave, carpeta, completo = false }) {
    if (!carpeta || !fs.existsSync(carpeta)) throw new Error('Dossier du jeu introuvable');
    const t = nuevaTarea();
    try {
        const rels = await recorrer(carpeta, carpeta, [], t);
        const ficheros = {};
        let i = 0;
        for (const rel of rels) {
            if (t.cancelada) throw Object.assign(new Error('Annulé'), { cancel: true });
            const p = path.join(carpeta, rel);
            const st = await fsp.stat(p);
            ficheros[rel] = { t: st.size, h: completo ? await hashArchivo(p, 'sha1', t) : await hashRapido(p, st.size) };
            if (++i % 25 === 0 || i === rels.length) broadcast({ fase: 'referencia', hechos: i, total: rels.length });
        }
        const ref = { version: 1, carpeta: path.resolve(carpeta), completo, fecha: Date.now(), ficheros };
        await fsp.mkdir(DIR(), { recursive: true });
        await fsp.writeFile(archivoRef(clave) + '.tmp', JSON.stringify(ref), 'utf8');
        await fsp.rename(archivoRef(clave) + '.tmp', archivoRef(clave));
        return { ok: true, n: rels.length, fecha: ref.fecha, completo };
    } finally { fin(t); }
}

async function verificarReferencia({ clave, carpeta }) {
    const ref = await leerRef(clave);
    if (!ref) throw new Error('Aucune référence pour ce jeu : crée-la d’abord');
    carpeta = carpeta || ref.carpeta;
    if (!fs.existsSync(carpeta)) throw new Error('Dossier du jeu introuvable');
    const t = nuevaTarea();
    try {
        const actuales = new Set(await recorrer(carpeta, carpeta, [], t));
        const faltantes = [], modificados = [], anadidos = [];
        const rels = Object.keys(ref.ficheros);
        let i = 0;
        for (const rel of rels) {
            if (t.cancelada) throw Object.assign(new Error('Annulé'), { cancel: true });
            const r = ref.ficheros[rel];
            if (!actuales.has(rel)) faltantes.push(rel);
            else {
                actuales.delete(rel);
                const p = path.join(carpeta, rel);
                const st = await fsp.stat(p);
                if (st.size !== r.t) modificados.push(rel);
                else {
                    const h = ref.completo ? await hashArchivo(p, 'sha1', t) : await hashRapido(p, st.size);
                    if (h !== r.h) modificados.push(rel);
                }
            }
            if (++i % 25 === 0 || i === rels.length) broadcast({ fase: 'verificacion', hechos: i, total: rels.length });
        }
        anadidos.push(...actuales);
        return { ok: true, total: rels.length, faltantes, modificados, anadidos, fechaRef: ref.fecha, completo: !!ref.completo };
    } finally { fin(t); }
}

// ───────────────────────── 2. Fichiers d'empreintes (QuickSFV) ─────────────────────────
async function buscarSumas(carpetas) {
    const out = [];
    const vistos = new Set();
    async function walk(d, prof, raiz = d) {
        let ents = [];
        try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
            const p = path.join(d, e.name);
            if (e.isFile() && EXT_SUMAS.test(e.name)) {
                const k = p.toLowerCase();
                if (vistos.has(k)) continue;
                vistos.add(k);
                try {
                    const n = analizarSumas(await fsp.readFile(p, 'utf8'), e.name).length;
                    if (n) out.push({ archivo: p, nombre: path.relative(raiz, p), tipo: tipoSuma(e.name), n });
                } catch {}
            } else if (e.isDirectory() && prof < 2 && !/^(\$recycle|system volume)/i.test(e.name)) await walk(p, prof + 1, raiz);
        }
    }
    for (const c of carpetas.filter(Boolean)) if (fs.existsSync(c)) await walk(c, 0);
    return out;
}
const tipoSuma = (n) => ({ sfv: 'crc32', md5: 'md5', sha1: 'sha1', sha256: 'sha256' }[path.extname(n).slice(1).toLowerCase()]);

/** Lignes « hash *fichier » / « hash  fichier » (md5/sha) ou « fichier CRC32 » (sfv). Les « ; » sont des commentaires. */
function analizarSumas(texto, nombre) {
    const tipo = tipoSuma(nombre);
    const len = { crc32: 8, md5: 32, sha1: 40, sha256: 64 }[tipo];
    const out = [];
    for (let l of String(texto).replace(/^﻿/, '').split(/\r?\n/)) {
        l = l.trim();
        if (!l || l.startsWith(';') || l.startsWith('#')) continue;
        let m;
        if (tipo === 'crc32') { const s = l.match(/^(.+?)\s+([0-9a-f]{8})$/i); if (s) m = [null, s[2], s[1]]; }
        else {
            m = l.match(new RegExp(`^([0-9a-f]{${len}})\\s+\\*?(.+)$`, 'i'));
            if (!m) { const b = l.match(new RegExp(`^[A-Z0-9-]+\\s*\\((.+)\\)\\s*=\\s*([0-9a-f]{${len}})$`, 'i')); if (b) m = [null, b[2], b[1]]; }   // format BSD
        }
        if (m) out.push({ hash: m[1].toLowerCase(), rel: m[2].trim().replace(/^\.[\\/]/, '') });
    }
    return out;
}

async function verificarSumas({ archivo }) {
    if (!EXT_SUMAS.test(String(archivo || '')) || !fs.existsSync(archivo)) throw new Error('Fichier d’empreintes introuvable');
    const tipo = tipoSuma(archivo);
    const lineas = analizarSumas(await fsp.readFile(archivo, 'utf8'), archivo);
    if (!lineas.length) throw new Error('Fichier d’empreintes vide ou illisible');
    const base = path.dirname(archivo);
    const raiz = path.dirname(base);   // on n'accepte que des fichiers dans ce dossier ou son parent (cas « MD5\… »)
    // Chemin de chaque fichier : relatif au fichier d'empreintes, sinon à son dossier parent.
    const resolver = (rel) => {
        for (const b of [base, raiz]) {
            const p = path.resolve(b, rel);
            if ((p + path.sep).toLowerCase().startsWith(raiz.toLowerCase() + path.sep) && fs.existsSync(p)) return p;
        }
        return null;
    };
    const t = nuevaTarea();
    try {
        const rutas = lineas.map((l) => ({ ...l, p: resolver(l.rel) }));
        let total = 0, hechos = 0, ultimo = 0;
        for (const r of rutas) if (r.p) { try { r.t = (await fsp.stat(r.p)).size; total += r.t; } catch { r.p = null; } }
        const malos = [], faltantes = [];
        let ok = 0, i = 0;
        for (const r of rutas) {
            i++;
            if (!r.p) { faltantes.push(r.rel); continue; }
            const h = await hashArchivo(r.p, tipo, t, (n) => {
                hechos += n;
                const ahora = Date.now();
                if (ahora - ultimo > 200) { ultimo = ahora; broadcast({ fase: 'sumas', hechos, total, fichero: r.rel, i, n: rutas.length }); }
            });
            if (h === r.hash) ok++; else malos.push(r.rel);
        }
        broadcast({ fase: 'sumas', hechos: total, total, i: rutas.length, n: rutas.length });
        return { ok: true, tipo, total: rutas.length, correctos: ok, malos, faltantes, archivo };
    } finally { fin(t); }
}

// ───────────────────────── 1. Stores ─────────────────────────
async function verificarStore({ store, storeId }) {
    storeId = String(storeId || '');
    if (store === 'steam' && /^\d+$/.test(storeId)) { await shell.openExternal(`steam://validate/${storeId}`); return { ok: true, store }; }
    if (store === 'epic' && /^[A-Za-z0-9_.:-]+$/.test(storeId)) { await shell.openExternal(`com.epicgames.launcher://apps/${encodeURIComponent(storeId)}?action=verify&silent=false`); return { ok: true, store }; }
    return { ok: false, error: 'Ce store ne permet pas de lancer la vérification depuis une autre application' };
}

// ───────────────────────── IPC ─────────────────────────
function registrarIntegridadIPC({ obtenerJuegoImportado } = {}) {
    const h = (canal, fn) => ipcMain.handle(canal, async (_e, p = {}) => {
        try { return await fn(p || {}); } catch (err) { return { ok: false, cancelada: !!err?.cancel, error: String(err?.message || err) }; }
    });
    // Contexte d'un jeu : importé (clé « steam:… ») ou natif (chemins fournis par l'interface depuis la bibliothèque).
    h('integ:info', async ({ clave, carpetaJuego, carpetaDescarga }) => {
        let store = 'lightning', storeId = null, nombre = null;
        if (/^(steam|epic|gog|local):/i.test(String(clave || '')) && obtenerJuegoImportado) {
            const j = await obtenerJuegoImportado(clave);
            if (j) { store = j.store; storeId = j.storeId; nombre = j.nombre; carpetaJuego = j.installPath || carpetaJuego; }
        }
        const ref = await leerRef(clave);
        const carpetas = [carpetaDescarga, carpetaJuego].filter((c, i, a) => c && a.indexOf(c) === i);
        const sumas = await buscarSumas(carpetas);
        return {
            ok: true, clave, store, storeId, nombre, carpetaJuego: carpetaJuego || null, carpetaDescarga: carpetaDescarga || null,
            referencia: ref ? { fecha: ref.fecha, n: Object.keys(ref.ficheros).length, completo: !!ref.completo, carpeta: ref.carpeta } : null,
            sumas, quickSfv: carpetas.some((c) => fs.existsSync(path.join(c, 'QuickSFV.exe')) || fs.existsSync(path.join(c, 'QuickSFV.EXE')))
        };
    });
    h('integ:buscarSumas', async () => {
        const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow() || undefined, { properties: ['openDirectory'] });
        if (r.canceled || !r.filePaths[0]) return { ok: true, sumas: null };
        return { ok: true, carpeta: r.filePaths[0], sumas: await buscarSumas([r.filePaths[0]]) };
    });
    h('integ:crearReferencia', (p) => crearReferencia(p));
    h('integ:verificarReferencia', (p) => verificarReferencia(p));
    h('integ:verificarSumas', (p) => verificarSumas(p));
    h('integ:store', (p) => verificarStore(p));
    h('integ:cancelar', async () => { if (tarea) tarea.cancelada = true; return { ok: true }; });
    h('integ:abrir', async ({ ruta }) => { if (ruta && fs.existsSync(ruta)) shell.showItemInFolder(ruta); return { ok: true }; });
}

module.exports = { registrarIntegridadIPC, analizarSumas, crc32Js, verificarSumas, crearReferencia, verificarReferencia };
