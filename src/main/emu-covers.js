// [rework] Jaquettes des jeux rétro (Émulateurs › Mes jeux).
// 1. libretro-thumbnails (GitHub, sans clé) : liste Named_Boxarts du système (API git/trees, mise en
//    cache 14 j), correspondance par nom normalisé (tags de région/version retirés), image via raw.githubusercontent.
// 2. Sinon le renderer interroge IGDB (proxy de l'application) et demande ici la mise en cache de l'URL.
// Les images sont copiées dans userData/emu-covers ; un échec est mémorisé 7 jours (pas de requêtes en boucle).
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

// Dépôts libretro-thumbnails par système de l'application.
const SISTEMA_LIBRETRO = {
    gc: 'Nintendo - GameCube', wii: 'Nintendo - Wii', wiiu: 'Nintendo - Wii U', '3ds': 'Nintendo - Nintendo 3DS',
    nes: 'Nintendo - Nintendo Entertainment System', snes: 'Nintendo - Super Nintendo Entertainment System',
    n64: 'Nintendo - Nintendo 64', gb: 'Nintendo - Game Boy', gbc: 'Nintendo - Game Boy Color',
    gba: 'Nintendo - Game Boy Advance', nds: 'Nintendo - Nintendo DS',
    ps1: 'Sony - PlayStation', ps2: 'Sony - PlayStation 2', ps3: 'Sony - PlayStation 3',
    psp: 'Sony - PlayStation Portable', psvita: 'Sony - PlayStation Vita',
    genesis: 'Sega - Mega Drive - Genesis', sms: 'Sega - Master System - Mark III', gg: 'Sega - Game Gear',
    saturn: 'Sega - Saturn', dreamcast: 'Sega - Dreamcast',
    xbox: 'Microsoft - Xbox', xbox360: 'Microsoft - Xbox 360', arcade: 'MAME'
};

// Plateformes IGDB (repli côté renderer).
const PLATAFORMA_IGDB = {
    gc: 21, wii: 5, wiiu: 41, switch: 130, ps1: 7, ps2: 8, ps3: 9, psp: 38, psvita: 46, ps4: 48,
    nes: 18, snes: 19, n64: 4, gb: 33, gbc: 22, gba: 24, nds: 20, '3ds': 37, genesis: 29, sms: 64,
    gg: 35, saturn: 32, dreamcast: 23, xbox: 11, xbox360: 12, arcade: 52
};

const HOTES_IMAGES = /^https:\/\/(raw\.githubusercontent\.com\/libretro-thumbnails\/|images\.igdb\.com\/igdb\/image\/upload\/)/i;
const TTL_LISTE = 14 * 24 * 3600 * 1000;
const TTL_ECHEC = 7 * 24 * 3600 * 1000;
const UA = 'ProjectLightning-Emulateurs';

// ─────────────────────────── Noms ───────────────────────────
/** Titre lisible d'un fichier de jeu : sans extension, tags (région, version, « -RVZ »…) ni soulignés. */
function tituloLimpio(nombre = '') {
    let s = String(nombre).replace(/\.[a-z0-9]{1,5}$/i, '');
    s = s.replace(/[_]+/g, ' ');
    s = s.replace(/\s*[[(][^\])]*[\])]/g, ' ');                       // (Europe) [!] (En,Fr,De) (Rev 1)
    s = s.replace(/[\s._-]+(rvz|nkit|iso|wbfs|ciso|gcz|chd|cso|pbp|scrubbed|repack|eur|usa|pal|ntsc(-[uj])?|jpn?|multi\d*)$/i, ' ');
    s = s.replace(/[\s._-]+(rvz|nkit|iso|wbfs|ciso|gcz|chd|cso|pbp|scrubbed|repack|eur|usa|pal|ntsc(-[uj])?|jpn?|multi\d*)$/i, ' ');
    s = s.replace(/\s+(disc|disk|cd)\s*\d+$/i, ' ');
    return s.replace(/\s+/g, ' ').trim();
}

/** Clé de comparaison : minuscules, sans accents ni ponctuation, article « The » normalisé. */
function normalizar(nombre = '') {
    let s = tituloLimpio(nombre).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    s = s.replace(/^(.*),\s*the\b(.*)$/, 'the $1$2');            // « Legend of Zelda, The - … »
    s = s.replace(/&/g, ' and ').replace(/['’`]/g, '');
    s = s.replace(/[^a-z0-9]+/g, ' ').trim();
    s = s.replace(/^the /, '');
    return s;
}

/** Région préférée d'après les tags du nom de fichier (sinon Europe → France → USA → Monde → Japon). */
function regionesPreferidas(nombre = '') {
    const tags = (String(nombre).match(/\(([^)]+)\)/g) || []).join(' ').toLowerCase();
    const base = ['europe', 'france', 'usa', 'world', 'japan'];
    if (/\b(usa|ntsc-u)\b/.test(tags) || /[\s_-](usa|ntsc-u)\b/i.test(nombre)) return ['usa', 'world', 'europe', 'france', 'japan'];
    if (/\bjapan\b/.test(tags)) return ['japan', 'world', 'usa', 'europe'];
    if (/\bfrance\b/.test(tags)) return ['france', 'europe', 'world', 'usa', 'japan'];
    return base;
}

const motsDe = (s) => new Set(String(s).split(' ').filter(Boolean));
function similitud(a, b) {
    const A = motsDe(a), B = motsDe(b);
    if (!A.size || !B.size) return 0;
    let inter = 0;
    for (const m of A) if (B.has(m)) inter++;
    return inter / (A.size + B.size - inter);
}

/** Meilleur fichier de la liste Named_Boxarts pour ce jeu, ou null. `fichiers` = noms « X (Region).png ». */
function mejorCoincidencia(nombreRom, fichiers = []) {
    const cible = normalizar(nombreRom);
    if (!cible) return null;
    const regiones = regionesPreferidas(nombreRom);
    const indice = new Map();
    for (const f of fichiers) {
        const k = normalizar(f);
        if (!indice.has(k)) indice.set(k, []);
        indice.get(k).push(f);
    }
    let candidatos = indice.get(cible);
    if (!candidatos) {
        // Repli : meilleur score de mots (≥ 0,75), ex. « Mario Kart Double Dash » ↔ « Mario Kart - Double Dash!! ».
        let mejor = null, score = 0;
        for (const [k, l] of indice) {
            const s = similitud(cible, k);
            if (s > score) { score = s; mejor = l; }
        }
        if (score >= 0.75) candidatos = mejor;
    }
    if (!candidatos?.length) return null;
    const rang = (f) => {
        const t = f.toLowerCase();
        const r = regiones.findIndex((reg) => t.includes(`(${reg}`) || t.includes(`, ${reg}`) || t.includes(`${reg})`));
        const penal = /(debug|beta|proto|demo|sample|bonus|kiosk)/.test(t) ? 100 : 0;
        const multi = /\((en,|.*,en\b)/.test(t) ? -0.5 : 0;   // version multilingue d'abord à région égale
        return (r < 0 ? 50 : r) + penal + multi;
    };
    return [...candidatos].sort((a, b) => rang(a) - rang(b) || a.length - b.length)[0];
}

function urlLibretro(sistema, fichier) {
    const repo = SISTEMA_LIBRETRO[sistema];
    if (!repo || !fichier) return null;
    return `https://raw.githubusercontent.com/libretro-thumbnails/${repo.replace(/ /g, '_')}/master/Named_Boxarts/${encodeURIComponent(fichier)}`;
}

// ─────────────────────────── Réseau + cache ───────────────────────────
function dossierCache() {
    let base;
    try { base = require('electron').app.getPath('userData'); } catch { base = path.join(os.tmpdir(), 'project-lightning'); }
    const d = path.join(base, 'emu-covers');
    fs.mkdirSync(d, { recursive: true });
    return d;
}
const fichierIndex = () => path.join(dossierCache(), 'index.json');
let indexCache = null;
function lireIndex() {
    if (indexCache) return indexCache;
    try { indexCache = JSON.parse(fs.readFileSync(fichierIndex(), 'utf8')) || {}; } catch { indexCache = {}; }
    indexCache.listes ||= {};
    indexCache.jeux ||= {};
    return indexCache;
}
let ecritureEnAttente = null;
function sauverIndex() {
    clearTimeout(ecritureEnAttente);
    ecritureEnAttente = setTimeout(() => {
        try { fs.writeFileSync(fichierIndex(), JSON.stringify(lireIndex())); } catch { /* cache non critique */ }
    }, 400);
}

const cleJeu = (sistema, nombre) => `${sistema}|${normalizar(nombre)}`;

async function obtenirJson(url) {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
    return r.json();
}

const listesEnCours = new Map();
/** Noms des boxarts d'un système (2 appels à l'API GitHub, puis cache 14 jours). */
async function listeBoxarts(sistema) {
    const repo = SISTEMA_LIBRETRO[sistema];
    if (!repo) return [];
    const idx = lireIndex();
    const enCache = idx.listes[sistema];
    if (enCache && Date.now() - enCache.t < TTL_LISTE && Array.isArray(enCache.f)) return enCache.f;
    if (listesEnCours.has(sistema)) return listesEnCours.get(sistema);
    const p = (async () => {
        try {
            const nomRepo = repo.replace(/ /g, '_');
            const racine = await obtenirJson(`https://api.github.com/repos/libretro-thumbnails/${encodeURIComponent(nomRepo)}/git/trees/master`);
            const boxarts = (racine.tree || []).find((e) => e.path === 'Named_Boxarts' && e.type === 'tree');
            if (!boxarts) return [];
            const arbre = await obtenirJson(`https://api.github.com/repos/libretro-thumbnails/${encodeURIComponent(nomRepo)}/git/trees/${boxarts.sha}`);
            // mode 120000 = lien symbolique (le fichier brut ne contient que le chemin cible) : ignoré.
            const f = (arbre.tree || []).filter((e) => e.type === 'blob' && e.mode !== '120000' && /\.png$/i.test(e.path)).map((e) => e.path);
            idx.listes[sistema] = { t: Date.now(), f };
            sauverIndex();
            return f;
        } catch (err) {
            if (enCache?.f) return enCache.f;   // liste périmée plutôt que rien (limite de l'API atteinte)
            throw err;
        } finally {
            listesEnCours.delete(sistema);
        }
    })();
    listesEnCours.set(sistema, p);
    return p;
}

async function telecharger(url, destino) {
    if (!HOTES_IMAGES.test(url)) throw new Error('Source d’image non autorisée.');
    const r = await fetch(url, { headers: { 'User-Agent': UA } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const type = r.headers.get('content-type') || '';
    if (!/^image\//i.test(type)) throw new Error('Réponse non image.');
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 800 || buf.length > 15 * 1024 * 1024) throw new Error('Taille d’image inattendue.');
    await fsp.writeFile(destino, buf);
    return destino;
}

function nomFichier(cle, url) {
    const ext = /\.png(\?|$)/i.test(url) ? '.png' : '.jpg';
    return crypto.createHash('sha1').update(cle).digest('hex').slice(0, 20) + ext;
}

const vuesFichier = (p) => pathToFileURL(p).href;

/** Jaquette en cache, ou null ; `echec: true` si une recherche récente n'a rien donné. */
function enCache(sistema, nombre) {
    const e = lireIndex().jeux[cleJeu(sistema, nombre)];
    if (!e) return null;
    if (e.f) {
        const p = path.join(dossierCache(), e.f);
        if (fs.existsSync(p)) return { url: vuesFichier(p), source: e.s };
        return null;
    }
    if (e.echec && Date.now() - e.t < TTL_ECHEC) return { url: null, echec: true, igdbTente: !!e.igdb };
    return null;
}

/** Cherche (libretro) et met en cache la jaquette d'un jeu. */
async function resoudre({ name, system }) {
    const deja = enCache(system, name);
    if (deja?.url) return deja;
    if (deja?.echec) return deja;
    const cle = cleJeu(system, name);
    const idx = lireIndex();
    try {
        const fichiers = await listeBoxarts(system);
        const f = mejorCoincidencia(name, fichiers);
        if (f) {
            const url = urlLibretro(system, f);
            const nom = nomFichier(cle, url);
            await telecharger(url, path.join(dossierCache(), nom));
            idx.jeux[cle] = { f: nom, s: 'libretro', u: url, t: Date.now() };
            sauverIndex();
            return { url: vuesFichier(path.join(dossierCache(), nom)), source: 'libretro', distante: url };
        }
        idx.jeux[cle] = { echec: true, t: Date.now() };
        sauverIndex();
        return { url: null, echec: true };
    } catch (err) {
        return { url: null, erreur: err.message };
    }
}

/** Met en cache une URL trouvée par le renderer (IGDB), ou mémorise l'échec. */
async function memoriser({ name, system, url }) {
    const cle = cleJeu(system, name);
    const idx = lireIndex();
    if (!url) {
        idx.jeux[cle] = { echec: true, igdb: true, t: Date.now() };
        sauverIndex();
        return { url: null };
    }
    const nom = nomFichier(cle, url);
    await telecharger(url, path.join(dossierCache(), nom));
    idx.jeux[cle] = { f: nom, s: 'igdb', u: url, t: Date.now() };
    sauverIndex();
    return { url: vuesFichier(path.join(dossierCache(), nom)), source: 'igdb' };
}

module.exports = {
    SISTEMA_LIBRETRO, PLATAFORMA_IGDB,
    tituloLimpio, normalizar, mejorCoincidencia, urlLibretro, regionesPreferidas,
    listeBoxarts, resoudre, memoriser, enCache
};
