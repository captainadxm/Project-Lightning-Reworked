// [design] Recommandations « Pour toi » : profil de goûts (notes, refus, goûts explicites),
// cache des métadonnées IGDB et temps de jeu Steam lu localement (localconfig.vdf).
// Fichier : userData/reco-profile.json, écrit de façon atomique (tmp + rename).
// v2 : journal d'interactions (anneau ≤ 5000), modèle appris, bandits, préférences ; sessions lues en lecture seule.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const TAILLE_MAX = 2 * 1024 * 1024;        // fichier < 2 Mo
const TAILLE_CIBLE = 1.6 * 1024 * 1024;    // après élagage
const TTL_MAX = 30 * 24 * 3600 * 1000;
const RE_GOUT = /^(genre|theme|kw|persp|mode|dev|franchise|collection):\d{1,10}$/;
const EV_MAX = 5000;
const TYPES_EV = new Set(['imp', 'hov', 'det', 'trl', 'add', 'dis', 'rat', 'lau', 'dl', 'view', 'srch']);
const RANGEES_EV = new Set(['', 'main', 'ctx', 'intent', 'resume', 'pile']);
const RE_BANDIT = /^([a-z]+:\d{1,10}|main|ctx|intent|resume|pile)$/;
const FENETRES = new Set(['all', '2y', '5y', 'classic']);
const NB_COMPOSANTES = 9;   // sim, sg, q, pop, fresh, watch, ctx, explore, aff (v3 : ancien modèle à 8 poids écarté)
const JOUR = 864e5;

// ─── Parseur KeyValues (VDF texte) tolérant ──────────────────────────────
function parseVDF(texte) {
    const s = String(texte || '');
    const n = s.length;
    let i = 0;
    const racine = {};
    const pile = [racine];
    let cle = null;

    const lireChaine = () => {           // après le guillemet ouvrant
        let out = '';
        while (i < n) {
            const c = s[i++];
            if (c === '"') return out;
            if (c === '\\' && i < n) {
                const e = s[i++];
                out += e === 'n' ? '\n' : e === 't' ? '\t' : e;
            } else out += c;
        }
        return out;                       // guillemet non fermé : on garde ce qu'on a
    };
    const affecter = (k, v) => {
        const cible = pile[pile.length - 1];
        const avant = cible[k];
        if (avant && typeof avant === 'object' && v && typeof v === 'object') Object.assign(avant, v);
        else cible[k] = v;
    };

    while (i < n) {
        const c = s[i];
        if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\uFEFF') { i++; continue; }
        if (c === '/' && s[i + 1] === '/') { while (i < n && s[i] !== '\n') i++; continue; }
        if (c === '[') { while (i < n && s[i] !== ']' && s[i] !== '\n') i++; i++; continue; }   // conditions [$WIN32]
        if (c === '{') {
            i++;
            const obj = {};
            if (cle !== null) {
                const cible = pile[pile.length - 1];
                const avant = cible[cle];
                const dest = avant && typeof avant === 'object' ? avant : obj;   // clés en double : fusion
                cible[cle] = dest;
                pile.push(dest);
                cle = null;
            } else pile.push(obj);          // bloc anonyme : ignoré mais équilibré
            continue;
        }
        if (c === '}') {
            i++;
            if (pile.length > 1) pile.pop();
            cle = null;
            continue;
        }
        let jeton;
        if (c === '"') { i++; jeton = lireChaine(); }
        else {
            const d = i;
            while (i < n && !/[\s{}"]/.test(s[i])) i++;
            jeton = s.slice(d, i);
        }
        if (cle === null) cle = jeton;
        else { affecter(cle, jeton); cle = null; }
    }
    return racine;
}

// Accès insensible à la casse (Steam écrit « apps » ou « Apps » selon les versions)
function enfant(obj, nom) {
    if (!obj || typeof obj !== 'object') return null;
    if (obj[nom] !== undefined) return obj[nom];
    const bas = nom.toLowerCase();
    for (const k of Object.keys(obj)) if (k.toLowerCase() === bas) return obj[k];
    return null;
}

// UserLocalConfigStore > Software > Valve > Steam > apps > <appid> > { Playtime, LastPlayed }
function extrairePlaytimes(vdf) {
    let noeud = vdf;
    for (const p of ['UserLocalConfigStore', 'Software', 'Valve', 'Steam', 'apps']) noeud = enfant(noeud, p);
    const out = [];
    if (!noeud || typeof noeud !== 'object') return out;
    for (const [appid, v] of Object.entries(noeud)) {
        if (!/^\d+$/.test(appid) || !v || typeof v !== 'object') continue;
        const minutes = Number(enfant(v, 'Playtime')) || 0;
        const lastS = Number(enfant(v, 'LastPlayed')) || 0;
        if (minutes <= 0 && lastS <= 0) continue;
        out.push({ appid: Number(appid), minutes: Math.max(0, Math.round(minutes)), lastPlayed: lastS > 0 ? lastS * 1000 : 0 });
    }
    return out;
}

// Fusion entre plusieurs comptes Steam : on garde le max
function fusionnerPlaytimes(listes) {
    const m = new Map();
    for (const liste of listes) for (const e of liste || []) {
        const a = m.get(e.appid);
        if (!a) m.set(e.appid, { ...e });
        else { a.minutes = Math.max(a.minutes, e.minutes); a.lastPlayed = Math.max(a.lastPlayed, e.lastPlayed); }
    }
    return [...m.values()].sort((x, y) => y.minutes - x.minutes);
}

function cheminSteam() {
    return new Promise((resolve) => {
        if (process.platform !== 'win32') return resolve(null);
        try {
            execFile('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { timeout: 4000, windowsHide: true }, (err, stdout) => {
                if (err) return resolve(null);
                const m = /SteamPath\s+REG_\w+\s+(.+)/i.exec(String(stdout || ''));
                resolve(m ? m[1].trim().replace(/\//g, path.sep) : null);
            });
        } catch { resolve(null); }
    });
}

async function lirePlaytimesSteam() {
    const candidats = [];
    const reg = await cheminSteam();
    if (reg) candidats.push(reg);
    candidats.push('C:/Program Files (x86)/Steam', 'C:/Program Files/Steam');
    for (const racine of candidats) {
        const dossier = path.join(racine, 'userdata');
        let ids;
        try { ids = await fs.promises.readdir(dossier); } catch { continue; }
        const listes = [];
        for (const id of ids) {
            if (!/^\d+$/.test(id)) continue;
            try {
                const txt = await fs.promises.readFile(path.join(dossier, id, 'config', 'localconfig.vdf'), 'utf8');
                listes.push(extrairePlaytimes(parseVDF(txt)));
            } catch { /* compte sans config */ }
        }
        if (listes.length) return fusionnerPlaytimes(listes);
    }
    return [];
}

// ─── Profil persistant ───────────────────────────────────────────────────
function idValide(v) {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 && n < 1e9 ? n : null;
}

function profilVide() {
    return { version: 2, rev: 0, ratings: {}, ratedAt: {}, dismissed: [], dismissedAt: {}, tastes: {}, names: {}, prefs: { pop: 0, window: 'all' }, ev: [], model: null, bandit: { clusters: {}, rows: {} }, cache: {} };
}

const fini = (x, a, b) => { const n = Number(x); return Number.isFinite(n) ? Math.max(a, Math.min(b, n)) : null; };

// Événement → forme compacte [t(s), type, id, pos, rangée, explore, manette] ; null si invalide
function compacterEvenement(e) {
    if (Array.isArray(e)) e = { t: e[0] * 1000, k: e[1], id: e[2], pos: e[3], row: e[4], x: e[5], pad: e[6] };
    if (!e || typeof e !== 'object' || !TYPES_EV.has(e.k)) return null;
    const t = Number(e.t);
    const id = idValide(e.id);
    if (!Number.isFinite(t) || t < 1.5e12 || t > Date.now() + 864e5 || !id) return null;
    const pos = Number.isInteger(Number(e.pos)) ? Math.max(-1, Math.min(99, Number(e.pos))) : -1;
    const row = RANGEES_EV.has(e.row) ? e.row : '';
    return [Math.round(t / 1000), e.k, id, pos, row, e.x ? 1 : 0, e.pad ? 1 : 0];
}
const deplierEvenement = (a) => ({ t: a[0] * 1000, k: a[1], id: a[2], pos: a[3], row: a[4], x: a[5], pad: a[6] });

function normaliserModele(m) {
    if (!m || typeof m !== 'object' || !Array.isArray(m.w) || m.w.length !== NB_COMPOSANTES) return null;
    const w = m.w.map((x) => fini(x, -20, 20));
    const b = fini(m.b, -50, 50);
    if (w.some((x) => x === null) || b === null) return null;
    return { w, b, n: Math.max(0, Math.min(1e9, Math.floor(Number(m.n) || 0))) };
}

function normaliserBeta(obj) {
    const out = {};
    for (const [k, v] of Object.entries(obj && typeof obj === 'object' ? obj : {}).slice(0, 300)) {
        if (!RE_BANDIT.test(k) || !v || typeof v !== 'object') continue;
        const s = fini(v.s, 0, 1e6), f = fini(v.f, 0, 1e6), t = fini(v.t, 0, 1e14);
        if (s !== null && f !== null) out[k] = { s, f, t: t || Date.now() };
    }
    return out;
}

const horodatages = (obj, valides) => {
    const out = {};
    for (const [k, v] of Object.entries(obj && typeof obj === 'object' ? obj : {})) {
        const id = idValide(k), t = Number(v);
        if (id && valides(id) && Number.isFinite(t) && t > 0) out[id] = t;
    }
    return out;
};

function creerStore(fichier) {
    let p = null;

    const normaliser = (d) => {
        const o = profilVide();
        if (!d || typeof d !== 'object') return o;
        o.rev = Number.isFinite(d.rev) ? d.rev : 0;
        for (const [k, v] of Object.entries(d.ratings || {})) {
            const id = idValide(k), r = Number(v);
            if (id && Number.isInteger(r) && r >= 1 && r <= 5) o.ratings[id] = r;
        }
        o.dismissed = [...new Set((Array.isArray(d.dismissed) ? d.dismissed : []).map(idValide).filter(Boolean))];
        for (const [k, v] of Object.entries(d.tastes || {})) {
            const x = Number(v);
            if (RE_GOUT.test(k) && Number.isFinite(x) && x !== 0) o.tastes[k] = Math.max(-1, Math.min(1, x));
        }
        for (const [k, v] of Object.entries(d.names || {})) if (idValide(k) && typeof v === 'string') o.names[k] = v.slice(0, 200);
        o.ratedAt = horodatages(d.ratedAt, (id) => id in o.ratings);
        o.dismissedAt = horodatages(d.dismissedAt, (id) => o.dismissed.includes(id));
        if (d.prefs && typeof d.prefs === 'object') {
            o.prefs.pop = fini(d.prefs.pop, -0.5, 0.5) ?? 0;
            o.prefs.window = FENETRES.has(d.prefs.window) ? d.prefs.window : 'all';
        }
        if (Array.isArray(d.ev)) o.ev = d.ev.map(compacterEvenement).filter(Boolean).slice(-EV_MAX);
        o.model = normaliserModele(d.model);
        o.bandit = { clusters: normaliserBeta(d.bandit?.clusters), rows: normaliserBeta(d.bandit?.rows) };
        if (d.cache && typeof d.cache === 'object') o.cache = d.cache;
        return o;
    };

    const charger = () => {
        if (p) return p;
        try { p = normaliser(JSON.parse(fs.readFileSync(fichier, 'utf8'))); } catch { p = profilVide(); }
        return p;
    };

    const elaguer = () => {
        const now = Date.now();
        for (const [k, e] of Object.entries(p.cache)) if (!e || typeof e !== 'object' || e.exp < now) delete p.cache[k];
        let json = JSON.stringify(p);
        if (json.length <= TAILLE_MAX) return json;
        const parAge = Object.entries(p.cache).sort((a, b) => (a[1].t || 0) - (b[1].t || 0));
        for (const [k] of parAge) {
            delete p.cache[k];
            json = JSON.stringify(p);
            if (json.length <= TAILLE_CIBLE) break;
        }
        return json;
    };

    const enregistrer = () => {
        const json = elaguer();
        try {
            fs.mkdirSync(path.dirname(fichier), { recursive: true });
            fs.writeFileSync(fichier + '.tmp', json, 'utf8');
            fs.renameSync(fichier + '.tmp', fichier);
        } catch (e) { console.error('[reco] écriture du profil impossible:', e?.message || e); }
    };

    const muter = (fn) => { charger(); fn(); p.rev++; enregistrer(); return { ok: true, rev: p.rev }; };

    return {
        getProfile() {
            const d = charger();
            return {
                rev: d.rev, ratings: { ...d.ratings }, ratedAt: { ...d.ratedAt }, dismissed: [...d.dismissed], dismissedAt: { ...d.dismissedAt },
                tastes: { ...d.tastes }, names: { ...d.names }, prefs: { ...d.prefs }
            };
        },
        setRating({ igdbId, rating, name } = {}) {
            const id = idValide(igdbId), r = Number(rating);
            if (!id || !Number.isInteger(r) || r < 0 || r > 5) return { ok: false, error: 'entrée invalide' };
            return muter(() => {
                if (r === 0) { delete p.ratings[id]; delete p.ratedAt[id]; } else { p.ratings[id] = r; p.ratedAt[id] = Date.now(); }
                if (typeof name === 'string' && name.trim()) p.names[id] = name.trim().slice(0, 200);
            });
        },
        dismiss({ igdbId, name } = {}) {
            const id = idValide(igdbId);
            if (!id) return { ok: false, error: 'entrée invalide' };
            return muter(() => {
                if (!p.dismissed.includes(id)) { p.dismissed.push(id); p.dismissedAt[id] = Date.now(); }
                if (p.dismissed.length > 2000) {
                    for (const x of p.dismissed.slice(0, p.dismissed.length - 2000)) delete p.dismissedAt[x];
                    p.dismissed = p.dismissed.slice(-2000);
                }
                if (typeof name === 'string' && name.trim()) p.names[id] = name.trim().slice(0, 200);
            });
        },
        undismiss({ igdbId } = {}) {
            const id = idValide(igdbId);
            if (!id) return { ok: false, error: 'entrée invalide' };
            return muter(() => { p.dismissed = p.dismissed.filter((x) => x !== id); delete p.dismissedAt[id]; });
        },
        setTaste({ key, value } = {}) {
            const v = Number(value);
            if (typeof key !== 'string' || !RE_GOUT.test(key) || !Number.isFinite(v) || v < -1 || v > 1) return { ok: false, error: 'entrée invalide' };
            return muter(() => { if (v === 0) delete p.tastes[key]; else p.tastes[key] = v; });
        },
        setPrefs({ pop, window } = {}) {
            const v = pop === undefined ? undefined : fini(pop, -0.5, 0.5);
            if (v === null || (window !== undefined && !FENETRES.has(window))) return { ok: false, error: 'entrée invalide' };
            return muter(() => {
                if (v !== undefined) p.prefs.pop = Math.round(v * 100) / 100;
                if (window !== undefined) p.prefs.window = window;
            });
        },
        // Journal : lot d'événements, anneau ≤ 5000 (pas de rev++ : n'invalide pas la liste)
        logEvents({ events } = {}) {
            if (!Array.isArray(events)) return { ok: false, error: 'entrée invalide' };
            charger();
            const lot = events.slice(0, 500).map(compacterEvenement).filter(Boolean);
            if (lot.length) {
                p.ev.push(...lot);
                if (p.ev.length > EV_MAX) p.ev = p.ev.slice(-EV_MAX);
                enregistrer();
            }
            return { ok: true, n: lot.length };
        },
        getLearn({ jours = 365 } = {}) {
            const d = charger();
            const depuis = (Date.now() - Math.max(1, Math.min(3650, Number(jours) || 365)) * JOUR) / 1000;
            return { events: d.ev.filter((a) => a[0] >= depuis).map(deplierEvenement), model: d.model, bandit: { clusters: { ...d.bandit.clusters }, rows: { ...d.bandit.rows } } };
        },
        setLearn({ model, bandit } = {}) {
            charger();
            if (model !== undefined) { const m = normaliserModele(model); if (!m) return { ok: false, error: 'modèle invalide' }; p.model = m; }
            if (bandit && typeof bandit === 'object') {
                p.bandit = { clusters: normaliserBeta(bandit.clusters ?? p.bandit.clusters), rows: normaliserBeta(bandit.rows ?? p.bandit.rows) };
            }
            enregistrer();
            return { ok: true };
        },
        getCache({ key } = {}) {
            if (typeof key !== 'string' || !key || key.length > 200) return null;
            const e = charger().cache[key];
            if (!e || e.exp < Date.now()) return null;
            return e.v === undefined ? null : e.v;
        },
        setCache({ key, value, ttlMs } = {}) {
            if (typeof key !== 'string' || !key || key.length > 200) return { ok: false, error: 'clé invalide' };
            charger();
            const ttl = Math.max(1000, Math.min(TTL_MAX, Number(ttlMs) || 6 * 3600 * 1000));
            if (value === null || value === undefined) delete p.cache[key];
            else {
                let taille = 0;
                try { taille = JSON.stringify(value).length; } catch { return { ok: false, error: 'valeur non sérialisable' }; }
                if (taille > TAILLE_MAX * 0.8) return { ok: false, error: 'valeur trop grande' };
                p.cache[key] = { v: value, exp: Date.now() + ttl, t: Date.now() };
            }
            enregistrer();
            return { ok: true };
        },
        _brut: () => charger()
    };
}

function lireVigilance(fichier) {
    try {
        const d = JSON.parse(fs.readFileSync(fichier, 'utf8'));
        return Array.isArray(d?.vigilancia) ? d.vigilancia.filter((v) => v && (v.tipo === 'steam' || v.tipo === 'igdb') && Number(v.id) > 0) : [];
    } catch { return []; }
}

// Sessions de jeu (biblioteca.db, lecture seule) des 365 derniers jours ; échec silencieux → []
function lireSessions(fichier, now = Date.now()) {
    let Database;
    try { Database = require('better-sqlite3'); } catch { return []; }
    if (!fichier || !fs.existsSync(fichier)) return [];
    let db = null;
    try {
        db = new Database(fichier, { readonly: true, fileMustExist: true });
        const depuis = now - 365 * JOUR;
        const rows = db.prepare('SELECT juego_id, inicio, fin, duracion_s FROM sesiones WHERE inicio >= ? OR inicio >= ? ORDER BY inicio LIMIT 20000').all(depuis, depuis / 1000);
        const ms = (v) => { const n = Number(v) || 0; return n > 0 && n < 1e12 ? n * 1000 : n; };   // secondes ou ms
        return rows.map((r) => {
            const inicio = ms(r.inicio), fin = ms(r.fin);
            const dur = Number(r.duracion_s) > 0 ? Number(r.duracion_s) : (fin > inicio ? Math.floor((fin - inicio) / 1000) : 0);
            return { juegoId: Number(r.juego_id), inicio, fin, dur: Math.min(dur, 24 * 3600) };
        }).filter((s) => s.juegoId > 0 && s.inicio >= depuis && s.inicio <= now + JOUR);
    } catch { return []; } finally { try { db?.close(); } catch { /* rien */ } }
}

function registrarRecoIPC() {
    const { app, ipcMain } = require('electron');
    const store = creerStore(path.join(app.getPath('userData'), 'reco-profile.json'));
    let steamCache = null;   // { t, data } : 10 min

    const sur = (canal, fn) => {
        try { ipcMain.removeHandler(canal); } catch { /* rien */ }
        ipcMain.handle(canal, async (_e, arg) => {
            try { return await fn(arg || {}); } catch (e) { console.error(`[reco] ${canal}:`, e?.message || e); return null; }
        });
    };

    sur('reco:getProfile', () => store.getProfile());
    sur('reco:setRating', (a) => store.setRating(a));
    sur('reco:dismiss', (a) => store.dismiss(a));
    sur('reco:undismiss', (a) => store.undismiss(a));
    sur('reco:setTaste', (a) => store.setTaste(a));
    sur('reco:setPrefs', (a) => store.setPrefs(a));
    sur('reco:logEvents', (a) => store.logEvents(a));
    sur('reco:getLearn', (a) => store.getLearn(a));
    sur('reco:setLearn', (a) => store.setLearn(a));
    sur('reco:sessions', () => lireSessions(path.join(app.getPath('userData'), 'biblioteca.db')));
    sur('reco:getCache', (a) => store.getCache(a));
    sur('reco:setCache', (a) => store.setCache(a));
    sur('reco:steamPlaytime', async () => {
        if (steamCache && Date.now() - steamCache.t < 10 * 60 * 1000) return steamCache.data;
        let data = [];
        try { data = await lirePlaytimesSteam(); } catch { data = []; }
        steamCache = { t: Date.now(), data };
        return data;
    });
    sur('reco:watchlist', () => lireVigilance(path.join(app.getPath('userData'), 'hero-feed.json')));
}

module.exports = { registrarRecoIPC, parseVDF, extrairePlaytimes, fusionnerPlaytimes, creerStore, lireVigilance, lireSessions, compacterEvenement };
