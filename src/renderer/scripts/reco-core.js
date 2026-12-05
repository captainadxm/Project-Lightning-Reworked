// [design] Moteur « Pour toi » v2 : fonctions pures (aucun DOM, aucun réseau), testées avec node.
// Étiquettes d'engagement (temps / durée de vie) → graines pondérées et amorties → profil signé par champ
// (IDF du catalogue) → valeur S (similarité, jeux similaires, qualité, popularité, fraîcheur, liste, contexte)
// apprise en ligne (régression logistique + IPS) → calibrage de Steck, exploration (Thompson), rangées.

export const NS_POIDS = { genre: 0.8, theme: 1.2, kw: 0.6, persp: 0.7, mode: 0.5, dev: 0.9, franchise: 1.0, collection: 1.0 };
export const KW_MAX = 12;
export const DELTA_NOTE = { 5: 1.0, 4: 0.55, 3: 0.1, 2: -0.6, 1: -1.0 };
export const TYPES_OK = [0, 4, 8, 9];   // jeu principal, extension autonome, remake, remaster (pas d'éditions)
const JOUR = 864e5;

// β par champ (similarité cosinus par champ)
export const BETA = { genre: 1.0, theme: 1.0, kw: 0.6, persp: 0.5, mode: 0.5, franchise: 0.8, dev: 0.4 };
// Profil faible : mots-clés rares (IDF) moins décisifs, studio/série plus forts
export const BETA_FAIBLE = { genre: 1.0, theme: 0.7, kw: 0.25, persp: 0.5, mode: 0.3, franchise: 1.0, dev: 0.8 };
const CHAMP_DE = { genre: 'genre', theme: 'theme', kw: 'kw', persp: 'persp', mode: 'mode', dev: 'dev', franchise: 'franchise', collection: 'franchise' };
// Composantes de S (ordre fixe : modèle appris ; nouvelles composantes ajoutées en fin)
export const COMPOSANTES = ['sim', 'sg', 'q', 'pop', 'fresh', 'watch', 'ctx', 'explore', 'aff'];
export const POIDS_MAIN = [1.0, 1.2, 0.8, 0.3, 0.3, 0.4, 0.6, 0, 0.5];   // pop : λpop (curseur) s'ajoute
// Profil faible (< 5 h de jeu) : jeux similaires, studio/série et qualité dominent
export const POIDS_FAIBLE = [0.7, 1.4, 1.2, 0.8, 0.1, 0.4, 0.3, 0, 0.9];
export const HEURES_FAIBLE = 5;
const I_POP = 3;
// Planchers de qualité (votes IGDB, note bayésienne /100)
export const PLANCHERS = { main: { votes: 80, hype: 200, note: 72 }, explo: { votes: 40, hype: 100, note: 68 } };
export const PLAFOND_GRAPPE = 0.35;   // part max d'un genre/thème dans la rangée principale
const THEME_EROTIQUE = 42, GENRE_VN = 34, GENRE_SIMU = 13, THEME_HORREUR = 19;
export const DEMI_VIE = { jeu: 120, note: 730, ui: 14, refus: 180 };
export const POIDS_LABEL = { hov: 0.3, det: 1, trl: 1.5, add: 3, lau: 5, dl: 3 };
const SEUIL_REJET = -0.25;   // similarité signée en dessous : clairement rejeté
const FENETRES = { all: null, '2y': [0, 2], '5y': [0, 5], classic: [10, Infinity] };

const borner = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const mediane = (arr) => {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// ─── Normalisation d'un jeu IGDB ─────────────────────────────────────────
const idsDe = (v) => (Array.isArray(v) ? v : v == null ? [] : [v])
    .map((x) => (x && typeof x === 'object' ? x.id : x)).map(Number).filter((n) => Number.isInteger(n) && n > 0);
const nommes = (arr, max = 99) => (Array.isArray(arr) ? arr : [])
    .filter((x) => x && typeof x === 'object' && Number(x.id) > 0)
    .slice(0, max).map((x) => ({ id: Number(x.id), name: String(x.name || '') }));

export function normaliserJeu(raw) {
    if (!raw || !(Number(raw.id) > 0)) return null;
    const cover = raw.cover?.url ? `https:${String(raw.cover.url).replace(/^https?:/, '').replace('t_thumb', 't_cover_big')}` : (typeof raw.cover === 'string' ? raw.cover : null);
    const devs = (Array.isArray(raw.involved_companies) ? raw.involved_companies : [])
        .filter((c) => c && c.developer && c.company && Number(c.company.id ?? c.company) > 0)
        .slice(0, 4)
        .map((c) => ({ id: Number(c.company.id ?? c.company), name: String(c.company.name || '') }));
    const pubs = (Array.isArray(raw.involved_companies) ? raw.involved_companies : [])
        .filter((c) => c && c.publisher && c.company && Number(c.company.id ?? c.company) > 0)
        .slice(0, 4).map((c) => Number(c.company.id ?? c.company));
    return {
        id: Number(raw.id),
        name: String(raw.name || ''),
        cover,
        date: Number(raw.first_release_date) || 0,
        rating: Number(raw.total_rating) || 0,
        ratingCount: Number(raw.total_rating_count) || 0,
        hypes: Math.max(Number(raw.hypes) || 0, Number(raw.follows) || 0),
        genres: nommes(raw.genres),
        themes: nommes(raw.themes),
        keywords: nommes(raw.keywords, 30),
        persp: nommes(raw.player_perspectives),
        modes: nommes(raw.game_modes),
        devs,
        pubs,
        franchises: [...new Set([...idsDe(raw.franchise), ...idsDe(raw.franchises)])],
        collections: [...new Set([...idsDe(raw.collection), ...idsDe(raw.collections)])],
        similar: idsDe(raw.similar_games).slice(0, 20),
        platforms: raw.platforms == null ? null : idsDe(raw.platforms),
        versionParent: Number(raw.version_parent) || 0,
        gameType: raw.game_type != null ? Number(raw.game_type?.id ?? raw.game_type) : (raw.category != null ? Number(raw.category) : null)
    };
}

// Durée de vie IGDB (game_time_to_beats) : noms de champs vérifiés de façon défensive → heures
export function lireTempsFin(row) {
    if (!row || typeof row !== 'object') return null;
    const id = Number(row.game_id?.id ?? row.game_id ?? row.game?.id ?? row.game) || 0;
    const sec = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
    const normal = sec(row.normally ?? row.normal), vite = sec(row.hastily ?? row.hastly), complet = sec(row.completely ?? row.complete);
    const s = normal || (vite && complet ? (vite + complet) / 2 : vite || complet);
    return id > 0 && s > 0 ? { id, heures: s / 3600 } : null;
}

// ─── Caractéristiques ────────────────────────────────────────────────────
function clesBrutes(g) {
    const out = [];
    for (const x of g.genres || []) out.push(`genre:${x.id}`);
    for (const x of g.themes || []) out.push(`theme:${x.id}`);
    for (const x of g.keywords || []) out.push(`kw:${x.id}`);
    for (const x of g.persp || []) out.push(`persp:${x.id}`);
    for (const x of g.modes || []) out.push(`mode:${x.id}`);
    for (const x of g.devs || []) out.push(`dev:${x.id}`);
    for (const x of g.franchises || []) out.push(`franchise:${x}`);
    for (const x of g.collections || []) out.push(`collection:${x}`);
    return out;
}

export function frequences(jeux) {
    const df = new Map();
    for (const g of jeux) for (const k of new Set(clesBrutes(g))) df.set(k, (df.get(k) || 0) + 1);
    return { df, n: jeux.length };
}

// IDF amorti
export function idf({ df, n }, cle) {
    return 1 + 0.5 * Math.log((n + 1) / ((df.get(cle) || 0) + 1));
}

const motsCles = (g, stats) => (g.keywords || []).map((k) => `kw:${k.id}`)
    .sort((a, b) => (stats.df.get(b) || 0) - (stats.df.get(a) || 0) || a.localeCompare(b))
    .slice(0, KW_MAX);

// Vecteur global (L2) — gardé pour compatibilité
export function vecteur(g, stats) {
    const v = new Map();
    const cles = clesBrutes(g).filter((k) => !k.startsWith('kw:')).concat(motsCles(g, stats));
    for (const k of cles) v.set(k, (NS_POIDS[k.split(':')[0]] || 0.5) * idf(stats, k));
    let norme = 0;
    for (const x of v.values()) norme += x * x;
    norme = Math.sqrt(norme) || 1;
    for (const [k, x] of v) v.set(k, x / norme);
    return v;
}

export function cosinus(a, b) {
    if (!a || !b || !a.size || !b.size) return 0;
    const [p, q] = a.size < b.size ? [a, b] : [b, a];
    let dot = 0, na = 0, nb = 0;
    for (const [k, x] of p) { const y = q.get(k); if (y) dot += x * y; }
    for (const x of a.values()) na += x * x;
    for (const x of b.values()) nb += x * x;
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

// Vecteur par champ : { genre: Map, theme: Map, … }, chaque champ normalisé (L2), poids IDF
export function vecteurChamps(g, stats) {
    const out = {};
    const cles = clesBrutes(g).filter((k) => !k.startsWith('kw:')).concat(motsCles(g, stats));
    for (const k of cles) {
        const f = CHAMP_DE[k.split(':')[0]];
        if (!f) continue;
        (out[f] ||= new Map()).set(k, idf(stats, k));
    }
    for (const f of Object.keys(out)) {
        let n = 0;
        for (const x of out[f].values()) n += x * x;
        n = Math.sqrt(n) || 1;
        for (const [k, x] of out[f]) out[f].set(k, x / n);
    }
    return out;
}

// Normes mémorisées : vecteurs et profils ne sont plus modifiés une fois construits
const NORMES = new WeakMap();
const normeMap = (m) => {
    let n = NORMES.get(m);
    if (n === undefined) { n = 0; for (const x of m.values()) n += x * x; n = Math.sqrt(n); NORMES.set(m, n); }
    return n;
};
const produit = (a, b) => {
    const [p, q] = a.size < b.size ? [a, b] : [b, a];
    let d = 0;
    for (const [k, x] of p) { const y = q.get(k); if (y) d += x * y; }
    return d;
};

// Similarité par champ : Σβ·cos / Σβ (champs communs) × couverture ; signée si a est un profil signé
export function simChamps(a, b, beta = BETA) {
    if (!a || !b) return 0;
    let num = 0, den = 0, denA = 0;
    for (const f in beta) {
        const af = a[f];
        if (!af || !af.size) continue;
        const na = normeMap(af);
        if (!na) continue;
        denA += beta[f];
        const bf = b[f];
        if (!bf || !bf.size) continue;
        const nb = normeMap(bf);
        if (!nb) continue;
        den += beta[f];
        num += beta[f] * produit(af, bf) / (na * nb);
    }
    return den ? (num / den) * (0.5 + 0.5 * den / denA) : 0;
}

export function nomsCaracteristiques(jeux) {
    const m = new Map();
    for (const g of jeux) {
        for (const [ns, arr] of [['genre', g.genres], ['theme', g.themes], ['kw', g.keywords], ['persp', g.persp], ['mode', g.modes], ['dev', g.devs]]) {
            for (const x of arr || []) if (x.name && !m.has(`${ns}:${x.id}`)) m.set(`${ns}:${x.id}`, x.name);
        }
    }
    return m;
}

// ─── Graines v1 (compatibilité) ──────────────────────────────────────────
export function poidsGraine({ hours = 0, lastPlayed = 0, owned = false, rating = 0, watch = false, now = Date.now() }) {
    let w = 0;
    let abandonne = false;
    if (hours > 0) {
        const engagement = Math.min(1.3, Math.log2(1 + hours) / Math.log2(101));
        const jours = lastPlayed > 0 ? Math.max(0, (now - lastPlayed) / JOUR) : 365;
        w = engagement * (0.5 + 0.5 * Math.exp(-jours / 120));
        if (hours < 1 && jours > 30) { w = -0.15; abandonne = true; }
    } else if (owned) w = 0.12;
    if (watch) w = Math.max(w, 0.45);
    const d = DELTA_NOTE[rating];
    if (d !== undefined) w = d > 0 ? Math.max(0, w) + d : d;
    return { weight: w, abandonne };
}

export function construireGraines({ library = [], steam = [], ratings = {}, watch = [], names = {}, now = Date.now() }) {
    const m = new Map();
    const prendre = (id) => {
        id = Number(id);
        if (!(id > 0)) return null;
        if (!m.has(id)) m.set(id, { id, name: names[id] || '', hours: 0, lastPlayed: 0, owned: false, rating: 0, watch: false });
        return m.get(id);
    };
    for (const j of library) {
        const s = prendre(j.igdbId); if (!s) continue;
        s.owned = true;
        s.hours = Math.max(s.hours, Number(j.hours) || 0);
        s.lastPlayed = Math.max(s.lastPlayed, Number(j.lastPlayed) || 0);
        if (j.name && !s.name) s.name = j.name;
    }
    for (const j of steam) {
        const s = prendre(j.igdbId); if (!s) continue;
        s.owned = true;
        s.hours = Math.max(s.hours, (Number(j.minutes) || 0) / 60);
        s.lastPlayed = Math.max(s.lastPlayed, Number(j.lastPlayed) || 0);
        if (j.name && !s.name) s.name = j.name;
    }
    for (const [id, r] of Object.entries(ratings)) { const s = prendre(id); if (s) s.rating = Number(r) || 0; }
    for (const w of watch) { const s = prendre(w.id); if (s) { s.watch = true; if (w.name && !s.name) s.name = w.name; } }
    const out = [];
    for (const s of m.values()) {
        const { weight, abandonne } = poidsGraine({ ...s, now });
        if (Math.abs(weight) < 0.01) continue;
        out.push({ ...s, weight, abandonne });
    }
    return out.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
}

// ─── 1. Étiquette d'engagement ───────────────────────────────────────────
// h heures, T durée de vie (h, 0 = inconnue → Tdefaut), pct = rang centile de h parmi les jeux du joueur
export function etiquette({ h = 0, T = 0, Tdefaut = 20, sessions = 0, lancements = null, joursDepuis = 365, pct = 0, note = 0 } = {}) {
    const Tc = T > 0 ? T : Tdefaut;
    const comp = Math.min(h / Tc, 1.5);
    const nl = lancements ?? (sessions || (h > 0 ? 1 : 0));
    let r, kind = 'normal';
    if (nl >= 1 && h < 0.5 && joursDepuis >= 1) { r = -0.5; kind = 'bounce'; }   // rebond (≥ 1 j de recul)
    else if (h < Math.max(1.5, 0.15 * Tc) && sessions >= 2 && joursDepuis > 30) { r = -0.3; kind = 'abandon'; }
    else if (h <= 0) { r = 0; kind = 'unplayed'; }
    else if (T > 0) r = borner(Math.log1p(h) / Math.log1p(T), 0, 1.2);
    else r = borner(pct, 0, 1);
    let c = 1 + 2 * Math.log(1 + h / 0.5);
    if (note >= 1 && note <= 5) { r = (note - 3) / 2; c = 6; kind = 'rating'; }
    return { r, c, comp, kind };
}

// ─── 2. Amortissement ────────────────────────────────────────────────────
export const amortir = (c, jours, H) => c * Math.pow(0.5, Math.max(0, jours) / H);

const rangCentile = (valeurs) => {
    const tri = valeurs.slice().sort((a, b) => a - b);
    return (h) => {
        if (tri.length < 2) return h > 0 ? 0.5 : 0;
        let i = 0;
        while (i < tri.length && tri[i] < h) i++;
        let j = i;
        while (j < tri.length && tri[j] === h) j++;
        return ((i + j) / 2) / (tri.length - 1 || 1);
    };
};

// Heures engagées (jeux possédés) : sous HEURES_FAIBLE, le temps de jeu ne dit presque rien
export const heuresEngagees = (graines = []) => graines.reduce((t, s) => t + (s.owned ? Number(s.hours) || 0 : 0), 0);
export const profilFaible = (graines = []) => heuresEngagees(graines) < HEURES_FAIBLE;

// Graines v2. library : [{igdbId, libId, name, hours, lastPlayed, added}] ; steam : [{igdbId, minutes, lastPlayed}] ;
// sessions : [{igdbId, start, dur}] ; ttb : Map|obj id → heures ; evenements : [{t,k,id}] (signaux d'interface)
export function construireGraines2({ library = [], steam = [], ratings = {}, ratedAt = {}, watch = [], dismissed = [], dismissedAt = {},
    names = {}, sessions = [], ttb = new Map(), metaParId = new Map(), evenements = [], now = Date.now() } = {}) {
    const T = ttb instanceof Map ? ttb : new Map(Object.entries(ttb || {}).map(([k, v]) => [Number(k), Number(v)]));
    const m = new Map();
    const prendre = (id) => {
        id = Number(id);
        if (!(id > 0)) return null;
        if (!m.has(id)) m.set(id, { id, name: names[id] || '', hours: 0, lastPlayed: 0, owned: false, rating: 0, watch: false, dismissed: false, libId: 0, sessions: 0, ui: 0, added: 0 });
        return m.get(id);
    };
    for (const j of library) {
        const s = prendre(j.igdbId); if (!s) continue;
        s.owned = true;
        s.hours = Math.max(s.hours, Number(j.hours) || 0);
        s.lastPlayed = Math.max(s.lastPlayed, Number(j.lastPlayed) || 0);
        s.added = Math.max(s.added, Number(j.added) || 0);
        if (j.libId && !s.libId) s.libId = j.libId;
        if (j.name && !s.name) s.name = j.name;
    }
    for (const j of steam) {
        const s = prendre(j.igdbId); if (!s) continue;
        s.owned = true;
        s.hours = Math.max(s.hours, (Number(j.minutes) || 0) / 60);
        s.lastPlayed = Math.max(s.lastPlayed, Number(j.lastPlayed) || 0);
        if (j.name && !s.name) s.name = j.name;
    }
    for (const se of sessions) {
        const s = m.get(Number(se.igdbId));
        if (!s) continue;
        s.sessions++;
        s.lastPlayed = Math.max(s.lastPlayed, Number(se.start) || 0);
    }
    for (const [id, r] of Object.entries(ratings || {})) { const s = prendre(id); if (s) s.rating = Number(r) || 0; }
    for (const w of watch) { const s = prendre(w.id); if (s) { s.watch = true; if (w.name && !s.name) s.name = w.name; } }
    for (const id of dismissed || []) { const s = prendre(id); if (s) s.dismissed = true; }
    const AUI = { det: 0.3, view: 0.3, trl: 0.5, add: 0.6, hov: 0.1, srch: 0.3 };
    for (const e of evenements || []) {
        const a = AUI[e.k];
        if (!a || !(e.id > 0)) continue;
        const jours = (now - e.t) / JOUR;
        if (jours > 90 || jours < 0) continue;
        const s = prendre(e.id);
        if (s) s.ui += a * Math.pow(0.5, jours / DEMI_VIE.ui);
    }
    // Durée de vie par défaut : médiane des genres du jeu (jeux du joueur), sinon 20 h
    const parGenre = new Map();
    for (const s of m.values()) {
        const t = T.get(s.id);
        if (!(t > 0)) continue;
        for (const g of metaParId.get(s.id)?.genres || []) (parGenre.get(g.id) || parGenre.set(g.id, []).get(g.id)).push(t);
    }
    const tDefaut = (id) => {
        const ms = (metaParId.get(id)?.genres || []).map((g) => parGenre.get(g.id)).filter((a) => a && a.length).map(mediane);
        return ms.length ? mediane(ms) : 20;
    };
    const jeux = [...m.values()].filter((s) => !metaParId.has(s.id) || estJeu(metaParId.get(s.id)));
    // centile, plancher absolu (11 h restent un vrai engagement même en bas de bibliothèque)
    const pct = rangCentile(jeux.filter((s) => s.owned && s.hours > 0).map((s) => s.hours));
    const faible = profilFaible(jeux);
    const out = [];
    for (const s of jeux) {
        let w = 0, r = 0, c = 0, kind = 'none', comp = 0;
        const Tj = T.get(s.id) || 0;
        if (s.dismissed) {
            const j = dismissedAt?.[s.id] ? (now - dismissedAt[s.id]) / JOUR : 0;
            c = 6; r = -1; kind = 'dismiss'; w = amortir(c, j, DEMI_VIE.refus);
        } else if (s.rating >= 1 && s.rating <= 5) {
            const j = ratedAt?.[s.id] ? (now - ratedAt[s.id]) / JOUR : 0;
            ({ r, c, kind, comp } = etiquette({ h: s.hours, T: Tj, note: s.rating }));
            w = amortir(c, j, DEMI_VIE.note);
        } else if (faible && (s.owned || s.watch)) {
            // Profil faible : posséder / mettre en liste = signal fort (pas de « rebond » sur quelques minutes)
            const jAjout = s.added > 0 ? Math.max(0, (now - s.added) / JOUR) : 365;
            const recence = 0.8 + 0.2 * Math.exp(-jAjout / 180);
            r = s.owned ? Math.min(1, 0.6 * recence + 0.1 * Math.min(1, s.hours / 2)) : 0;
            if (s.watch) r = Math.max(r, 0.7);
            r = Math.min(1, r + Math.min(0.2, s.ui));
            c = 1; w = 1; kind = s.owned ? 'owned' : 'watch';
        } else if (s.owned) {
            const jours = s.lastPlayed > 0 ? Math.max(0, (now - s.lastPlayed) / JOUR) : 365;
            ({ r, c, kind, comp } = etiquette({ h: s.hours, T: Tj, Tdefaut: tDefaut(s.id), sessions: s.sessions, lancements: s.sessions || (s.hours > 0 || s.lastPlayed > 0 ? 1 : 0), joursDepuis: jours, pct: Math.max(pct(s.hours), 0.6 * Math.log1p(s.hours) / Math.log1p(30)) }));
            w = amortir(c, jours, DEMI_VIE.jeu);
        } else if (s.watch || s.ui > 0) {
            r = Math.min(1, (s.watch ? 0.5 : 0) + s.ui); c = s.watch ? 2 : 1; kind = s.watch ? 'watch' : 'ui'; w = c;
        }
        const weight = w * r;
        out.push({ ...s, r, c, w, comp, kind, T: Tj, weight, abandonne: kind === 'abandon' || kind === 'bounce' });
    }
    return out.filter((s) => Math.abs(s.weight) >= 0.01 || s.owned)
        .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
}

// ─── 3. Profil signé par champ ───────────────────────────────────────────
export function profilChamps(graines, vecs, tastes = {}) {
    const P = {};
    const ajouter = (f, k, x) => { const m = (P[f] ||= new Map()); m.set(k, (m.get(k) || 0) + x); };
    for (const s of graines) {
        const v = vecs.get(s.id);
        if (!v || !s.weight) continue;
        for (const f in v) for (const [k, x] of v[f]) ajouter(f, k, s.weight * x);
    }
    for (const [k, val] of Object.entries(tastes || {})) {
        const v = Number(val) || 0, f = CHAMP_DE[k.split(':')[0]];
        if (!f || !v) continue;
        ajouter(f, k, v > 0 ? 2 * v : 3 * v);   // a priori : +2 j'aime, −3 je n'aime pas
    }
    for (const f in P) for (const [k, x] of P[f]) if (Math.abs(x) < 1e-9) P[f].delete(k);
    return P;
}

// Parties positive / négative (normalisées au max) : affichage, requêtes, compatibilité
export function polariser(P) {
    const pos = new Map(), neg = new Map();
    for (const f in P) for (const [k, x] of P[f]) (x > 0 ? pos : neg).set(k, Math.abs(x));
    for (const m of [pos, neg]) {
        let max = 0;
        for (const x of m.values()) max = Math.max(max, x);
        if (max > 0) for (const [k, x] of m) m.set(k, x / max);
    }
    return { pos, neg };
}

export function meilleuresCaracteristiques(profil, espaces = ['genre', 'theme', 'kw'], n = 4) {
    return [...profil.pos.entries()]
        .filter(([k]) => espaces.includes(k.split(':')[0]))
        .sort((a, b) => b[1] - a[1])
        .slice(0, n)
        .map(([k, v]) => ({ key: k, weight: v }));
}

// Distribution des genres de l'historique (calibrage)
export function distributionGenres(elements) {
    const d = new Map();
    let tot = 0;
    for (const { game, poids } of elements) {
        const gs = game?.genres || [];
        if (!gs.length || !(poids > 0)) continue;
        for (const g of gs) d.set(`genre:${g.id}`, (d.get(`genre:${g.id}`) || 0) + poids / gs.length);
        tot += poids;
    }
    if (tot > 0) for (const [k, x] of d) d.set(k, x / tot);
    return d;
}

// sg : Σ w·r des graines qui citent le candidat ; un refus pénalise ses similaires (−0.3·w)
export function similariteGraines2(graines, metaParId) {
    const s = new Map(), source = new Map();
    for (const g of graines) {
        const sim = metaParId.get(g.id)?.similar || [];
        const apport = g.dismissed ? -0.3 * Math.abs(g.w || 1) : g.weight;
        if (!apport) continue;
        for (const id of sim) {
            s.set(id, (s.get(id) || 0) + apport);
            if (apport > 0 && apport > (source.get(id)?.a || 0)) source.set(id, { a: apport, seed: g.id });
        }
    }
    return { s, source };
}

// ─── 5. Qualité, contexte ────────────────────────────────────────────────
export function qualiteBayes(R, v) {
    v = Number(v) || 0;
    return ((v * (Number(R) || 0) + 50 * 70) / (v + 50)) / 100;   // a priori 70, 50 votes
}

// Composante q étalée sur 0..1 (60 → 0, 95 → 1) : la note bayésienne brute variait trop peu
export const qualiteComp = (g) => borner((qualiteBayes(g.rating, g.ratingCount) - 0.6) / 0.35);

// Plancher de qualité : assez de votes (ou attente forte si sorti depuis < 18 mois) et note bayésienne
export function qualiteOk(g, niveau = 'main', now = Date.now()) {
    const s = PLANCHERS[niveau] || PLANCHERS.main;
    if (!g) return false;
    const recent = g.date > 0 && (now / 1000 - g.date) < 548 * 86400;
    const assez = (g.ratingCount || 0) >= s.votes || (recent && (g.hypes || 0) >= s.hype);
    return assez && qualiteBayes(g.rating, g.ratingCount) * 100 >= s.note;
}

// Part de l'historique positif portant chaque genre/thème (pondérée)
export function partsHistorique(elements) {
    const d = new Map();
    let tot = 0;
    for (const { game, poids } of elements) {
        if (!game || !(poids > 0)) continue;
        tot += poids;
        for (const k of new Set(clesGrappe(game))) d.set(k, (d.get(k) || 0) + poids);
    }
    if (tot > 0) for (const [k, x] of d) d.set(k, x / tot);
    return d;
}
const clesGrappe = (g) => [...(g?.genres || []).map((x) => `genre:${x.id}`), ...(g?.themes || []).map((x) => `theme:${x.id}`)];

const RE_EDITION = /\b(bundle|soundtrack|season pass|dlc|expansion pass|upgrade|(digital )?(deluxe|ultimate|gold|premium|collector'?s|anniversary) edition)\b/i;

export const estJeu = (g) => !!g && (g.genres || []).length > 0 && (g.gameType == null || TYPES_OK.includes(g.gameType));

// Exclusions dures : érotique, sans jaquette, DLC/éditions, visual novel ou simulateur « jetable » sans affinité
export function exclusionDure(g, { vn = false, simu = false } = {}) {
    if (!g || !g.cover) return 'cover';
    if (!(g.genres || []).length) return 'genres';
    if ((g.themes || []).some((t) => t.id === THEME_EROTIQUE)) return 'adult';
    if (g.gameType != null && !TYPES_OK.includes(g.gameType)) return 'type';
    if (RE_EDITION.test(g.name || '')) return 'edition';
    if (!vn && (g.genres || []).some((x) => x.id === GENRE_VN)) return 'vn';
    if (!simu && /simulat/i.test(g.name || '') && (g.ratingCount || 0) < 150) return 'simu';
    return '';
}

const DUREE_GENRE = { 4: 0.5, 5: 1.0, 7: 0.5, 8: 0.8, 9: 0.6, 10: 0.6, 11: 1.5, 12: 2.0, 13: 1.5, 14: 0.7, 15: 2.0, 16: 2.0, 24: 1.5, 25: 1.0, 26: 0.4, 30: 0.4, 31: 1.5, 32: 1.0, 33: 0.5, 34: 1.0, 35: 0.7, 36: 0.8 };

export function bucketDe(ms, pad = null) {
    const d = new Date(ms);
    const h = d.getHours(), j = d.getDay();
    const tod = h < 6 ? 'nuit' : h < 12 ? 'matin' : h < 18 ? 'aprem' : 'soir';
    const we = j === 0 || j === 6;
    return { tod, we, key: `${tod}-${we ? 'we' : 'sem'}`, pad: pad == null ? null : !!pad };
}

const clustersDe = (g) => [
    ...(g?.genres || []).map((x) => `genre:${x.id}`),
    ...(g?.themes || []).map((x) => `theme:${x.id}`),
    ...(g?.persp || []).map((x) => `persp:${x.id}`)
];

// Profil de contexte : heures par case (moment × semaine/week-end, manette) et par grappe
export function profilContexte(sessions = [], metaParId = new Map()) {
    const cp = { H: 0, tot: new Map(), b: {}, pad: {}, lens: [], lensG: new Map() };
    const caseDe = (obj, k) => (obj[k] ||= { h: 0, f: new Map(), lens: [] });
    for (const s of sessions) {
        const g = metaParId.get(Number(s.igdbId));
        const h = (Number(s.dur) || 0) / 3600;
        if (!g || !(h > 0)) continue;
        const cl = clustersDe(g);
        if (!cl.length) continue;
        cp.H += h;
        cp.lens.push(h);
        for (const f of cl) cp.tot.set(f, (cp.tot.get(f) || 0) + h);
        const cases = [caseDe(cp.b, bucketDe(s.start).key)];
        if (s.pad != null) cases.push(caseDe(cp.pad, s.pad ? '1' : '0'));
        for (const B of cases) {
            B.h += h; B.lens.push(h);
            for (const f of cl) B.f.set(f, (B.f.get(f) || 0) + h);
        }
        for (const x of g.genres || []) { const k = `genre:${x.id}`; (cp.lensG.get(k) || cp.lensG.set(k, []).get(k)).push(h); }
    }
    return cp;
}

const partCase = (cp, B, f) => {
    const sg = (cp.tot.get(f) || 0) / cp.H;
    if (!(sg > 0)) return 1;
    const sb = ((B?.f.get(f) || 0) + 10 * sg) / ((B?.h || 0) + 10);
    return borner(Math.sqrt(sb / sg), 0.7, 1.4);
};

const MEDIANES = new WeakMap();   // médianes mémorisées (tableaux figés après profilContexte)

// Multiplicateur de contexte m, adéquation de durée de session fit, composante ctx = m·(0.75+0.25·fit) − 1
export function multiplicateurContexte(cp, g, bucket, ttbH = 0) {
    const neutre = { m: 1, fit: 1, score: 0, top: null };
    if (!cp || !(cp.H >= 2) || !g || !bucket) return neutre;
    const cl = clustersDe(g).filter((f) => cp.tot.get(f) > 0);
    const B = cp.b[bucket.key];
    let m = 1, top = null, best = 0;
    if (cl.length) {
        let s = 0;
        for (const f of cl) { const p = partCase(cp, B, f); s += p; if (p > best) { best = p; top = f; } }
        m = s / cl.length;
    }
    const P = bucket.pad == null ? null : cp.pad[bucket.pad ? '1' : '0'];
    if (P && P.h > 0 && cl.length) {
        let s = 0;
        for (const f of cl) s += partCase(cp, P, f);
        m = borner(m * (s / cl.length), 0.7, 1.4);
    }
    const med = (arr) => { let v = MEDIANES.get(arr); if (v === undefined) { v = mediane(arr); MEDIANES.set(arr, v); } return v; };
    const Lb = B && B.lens.length >= 3 ? med(B.lens) : cp.lens.length >= 3 ? med(cp.lens) : 0;
    let Li = 0;
    const gs = (g.genres || []).map((x) => cp.lensG.get(`genre:${x.id}`)).filter((a) => a && a.length >= 3).sort((a, b) => b.length - a.length);
    if (gs.length) Li = med(gs[0]);
    else if (ttbH > 0) Li = borner(ttbH / 15, 0.3, 3);
    else { const d = (g.genres || []).map((x) => DUREE_GENRE[x.id]).filter(Boolean); Li = d.length ? mediane(d) : 1; }
    const fit = Lb > 0 && Li > 0 ? Math.exp(-Math.pow(Math.log(Li / Lb), 2) / 0.5) : 1;
    return { m, fit, score: m * (0.75 + 0.25 * fit) - 1, top };
}

// Le contexte est-il assez marqué pour l'annoncer ? (case ≥ 3 h, une grappe nettement sur-représentée)
export function contexteSignificatif(cp, bucket) {
    const non = { ok: false };
    if (!cp || !(cp.H >= 2) || !bucket) return non;
    const examiner = (B, type) => {
        if (!B || B.h < 3) return null;
        let top = null, best = 0;
        for (const [f, h] of B.f) {
            if (h < 1) continue;
            const p = partCase(cp, B, f);
            if (p > best) { best = p; top = f; }
        }
        return best >= 1.15 ? { ok: true, type, top, ratio: best, tod: bucket.tod, we: bucket.we } : null;
    };
    return (bucket.pad ? examiner(cp.pad['1'], 'pad') : null) || examiner(cp.b[bucket.key], bucket.we ? 'we' : 'tod') || non;
}

// ─── 6. Fatigue d'impression ─────────────────────────────────────────────
const CLICS = new Set(['det', 'add', 'trl', 'lau', 'dl']);
export function statsImpressions(evenements = []) {
    const m = new Map();
    for (const e of evenements.slice().sort((a, b) => a.t - b.t)) {
        if (!(e.id > 0)) continue;
        if (e.k === 'imp') {
            const s = m.get(e.id) || { n: 0, noclick: 0, last: 0 };
            s.n++; s.noclick++; s.last = e.t;
            m.set(e.id, s);
        } else if (CLICS.has(e.k) && m.has(e.id)) m.get(e.id).noclick = 0;
    }
    return m;
}

export function fatigue(st, now = Date.now()) {
    if (!st) return { mult: 1, cache: false };
    const cache = st.noclick >= 8 && now - st.last < 30 * JOUR;
    return { mult: Math.pow(0.85, Math.max(0, st.noclick - 2)), cache };
}

// ─── 8. Thompson (grappes, rangées) ──────────────────────────────────────
export function rngSeed(seed) {
    let a = (Number(seed) >>> 0) || 0x9e3779b9;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const normale = (rng) => Math.sqrt(-2 * Math.log(rng() || 1e-12)) * Math.cos(2 * Math.PI * rng());
function gamma(a, rng) {
    if (a < 1) return gamma(a + 1, rng) * Math.pow(rng() || 1e-12, 1 / a);
    const d = a - 1 / 3, c = 1 / Math.sqrt(9 * d);
    for (;;) {
        let x, v;
        do { x = normale(rng); v = 1 + c * x; } while (v <= 0);
        v = v * v * v;
        const u = rng() || 1e-12;
        if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
    }
}
export function echantillonBeta(a, b, rng) {
    const x = gamma(a, rng), y = gamma(b, rng);
    return x + y > 0 ? x / (x + y) : 0.5;
}

export function betaDecru(e, now = Date.now()) {
    if (!e) return { s: 0, f: 0 };
    const jours = Math.max(0, (now - (e.t || now)) / JOUR);
    const k = Math.pow(0.98, jours);
    return { s: (e.s || 0) * k, f: (e.f || 0) * k };
}

export function majBeta(etat, cle, succes, echec, now = Date.now()) {
    const e = betaDecru(etat[cle], now);
    etat[cle] = { s: e.s + succes, f: e.f + echec, t: now };
    return etat;
}

export function tirage(etat, cle, rng, now = Date.now()) {
    const e = betaDecru(etat?.[cle], now);
    return echantillonBeta(1 + e.s, 1 + e.f, rng);
}

const genresDe = (g) => (g?.genres || []).map((x) => `genre:${x.id}`);

// 2 places sur 10 (rangs 4 et 8) pour des grappes hors top 5, choisies par échantillonnage de Thompson
// strict : préférer les grappes sans aucun genre du top ; ok(x, res, i) : veto (ex. plafond de grappe)
export function insererExploration(liste, pool, { top = new Set(), bandit = {}, rng = Math.random, now = Date.now(), places = [3, 7], strict: preferStrict = true, ok = null } = {}) {
    const res = liste.slice();
    const pris = new Set(res.map((x) => x.id));
    const elig = pool.filter((x) => (x.comps?.sim ?? 0) >= 0 && genresDe(x.game).some((c) => !top.has(c)));
    const strict = preferStrict ? elig.filter((x) => !genresDe(x.game).some((c) => top.has(c))) : [];
    const utilises = new Set();
    for (let base = 0; base < res.length; base += 10) {
        for (const off of places) {
            const i = base + off;
            if (i >= res.length) break;
            const libre = (x) => !pris.has(x.id) && (!ok || ok(x, res, i));
            let src = strict.filter(libre);
            if (!src.length) src = elig.filter(libre);
            const grappes = [...new Set(src.flatMap((x) => genresDe(x.game).filter((c) => !top.has(c))))];
            const libres = grappes.filter((c) => !utilises.has(c));
            const choix = libres.length ? libres : grappes;
            if (!choix.length) continue;
            let gc = null, gv = -1;
            for (const c of choix) { const v = tirage(bandit, c, rng, now); if (v > gv) { gv = v; gc = c; } }
            let item = null;
            for (const x of src) if (genresDe(x.game).includes(gc) && (!item || x.S > item.S)) item = x;
            if (!item) continue;
            utilises.add(gc);
            pris.add(item.id);
            res.splice(i, 0, { ...item, explore: 1, cluster: gc, comps: { ...item.comps, explore: 1 } });
        }
    }
    return res.slice(0, liste.length);
}

// ─── 10. Apprentissage en ligne (régression logistique, IPS) ─────────────
export function modeleInitial() {
    return { w: POIDS_MAIN.slice(), b: -3, n: 0 };
}

export const ipsPoids = (pos) => Math.min(10, Math.pow(1 + Math.max(0, pos || 0), 0.7));

export const vecComps = (c) => COMPOSANTES.map((k) => Number(c?.[k]) || 0);

// exemples : [{ x: comps, y: 0|1, w: poids }]
export function majModele(modele, exemples, { eta = 0.03, lambda = 1e-2 } = {}) {
    const m = { w: (modele?.w?.length === COMPOSANTES.length ? modele.w : POIDS_MAIN).slice(), b: Number.isFinite(modele?.b) ? modele.b : -3, n: modele?.n || 0 };
    for (const ex of exemples) {
        const x = Array.isArray(ex.x) ? ex.x : vecComps(ex.x);
        let z = m.b;
        for (let i = 0; i < x.length; i++) z += m.w[i] * x[i];
        const p = 1 / (1 + Math.exp(-z));
        const g = (p - (ex.y ? 1 : 0)) * (ex.w ?? 1);
        for (let i = 0; i < x.length; i++) m.w[i] -= eta * (g * x[i] + lambda * (m.w[i] - POIDS_MAIN[i]));
        m.b -= eta * g;
        m.n++;
    }
    return m;
}

// Poids utilisés : réglés à la main tant que < 200 événements (jeu « faible » si peu d'heures) ; λpop s'ajoute toujours
export function poidsEffectifs(modele, lambdaPop = 0, faible = false) {
    const w = modele && modele.n >= 200 && modele.w?.length === COMPOSANTES.length ? modele.w.slice() : (faible ? POIDS_FAIBLE : POIDS_MAIN).slice();
    w[I_POP] += borner(Number(lambdaPop) || 0, -0.5, 0.5);
    return w;
}

// ─── 12. Intention de session ────────────────────────────────────────────
const A_INTENT = { hov: 0.5, view: 1, trl: 2, srch: 1.5 };
export function intentionSession(evenements = [], vecs = new Map(), now = Date.now()) {
    const vec = {};
    const parId = new Map();
    let poids = 0;
    for (const e of evenements) {
        const a = A_INTENT[e.k];
        const dmin = (now - e.t) / 60000;
        if (!a || dmin < 0 || dmin > 30) continue;
        const v = vecs.get(e.id);
        if (!v) continue;
        const w = a * Math.exp(-dmin / 10);
        poids += w;
        parId.set(e.id, (parId.get(e.id) || 0) + w);
        for (const f in v) { const m = (vec[f] ||= new Map()); for (const [k, x] of v[f]) m.set(k, (m.get(k) || 0) + w * x); }
    }
    let topId = 0, best = 0;
    for (const [id, w] of parId) if (w > best) { best = w; topId = id; }
    return { poids, vec, topId };
}

// p' = 0.7·p̂ + 0.3·ŝ (chaque profil normalisé L2 sur tous les champs)
export function melangerProfils(P, S, a = 0.7, b = 0.3) {
    const norme = (X) => { let n = 0; for (const f in X) for (const x of X[f].values()) n += x * x; return Math.sqrt(n) || 1; };
    const nP = norme(P), nS = norme(S), out = {};
    for (const [X, c] of [[P, a / nP], [S, b / nS]]) {
        for (const f in X) { const m = (out[f] ||= new Map()); for (const [k, x] of X[f]) m.set(k, (m.get(k) || 0) + c * x); }
    }
    return out;
}

// ─── 11. Règles dures, calibrage de Steck, MMR ───────────────────────────
const groupes = (g) => [...(g.franchises || []).map((x) => `f:${x}`), ...(g.collections || []).map((x) => `c:${x}`)];
const devsDe = (g) => (g.devs || []).map((d) => `d:${d.id}`);

function regleOk(x, choisis, comptes, adjacent = true) {
    const gs = groupes(x.game);
    if (gs.some((k) => (comptes.get(k) || 0) >= 2)) return false;                 // ≤ 2 par franchise
    if (adjacent && choisis.length) {
        const prev = choisis[choisis.length - 1].game;
        const pk = new Set([...groupes(prev), ...devsDe(prev)]);
        if ([...gs, ...devsDe(x.game)].some((k) => pk.has(k))) return false;   // pas deux voisins de même franchise/studio
    }
    return true;
}
const compter = (comptes, x) => { for (const k of groupes(x.game)) comptes.set(k, (comptes.get(k) || 0) + 1); };

// Plafond de grappe : un genre/thème ≤ max(35 %, sa part dans l'historique) de la rangée (fenêtre ≥ 10)
export function limiteGrappe(parts, cle, n, frac = PLAFOND_GRAPPE) {
    const p = parts?.get(cle) || 0;
    const f = p > frac ? p + 0.15 : frac;   // historique concentré : sa part + marge
    return f >= 1 ? Infinity : Math.max(1, Math.floor(f * Math.max(n, 10) + 1e-9));
}
const plafondOk = (x, comptesG, n, parts) => clesGrappe(x.game).every((k) => (comptesG.get(k) || 0) + 1 <= limiteGrappe(parts, k, n));

// Choix glouton avec règles (adjacence, puis plafond, relâchés seulement si rien d'autre n'est possible)
function gloutonRegle(reste, k, valeur, parts = null) {
    const choisis = [], comptes = new Map(), comptesG = new Map();
    reste = reste.slice();
    const niveaux = parts ? [[true, true], [false, true], [false, false]] : [[true, false], [false, false]];
    while (choisis.length < k && reste.length) {
        let best = -1, bv = -Infinity;
        for (const [adj, cap] of niveaux) {
            for (let i = 0; i < reste.length; i++) {
                if (!regleOk(reste[i], choisis, comptes, adj)) continue;
                if (cap && !plafondOk(reste[i], comptesG, choisis.length + 1, parts)) continue;
                const v = valeur(reste[i], choisis);
                if (v > bv) { bv = v; best = i; }
            }
            if (best >= 0) break;
        }
        if (best < 0) break;
        const x = reste.splice(best, 1)[0];
        choisis.push(x);
        compter(comptes, x);
        for (const c of new Set(clesGrappe(x.game))) comptesG.set(c, (comptesG.get(c) || 0) + 1);
    }
    return choisis;
}

export function appliquerRegles(pool, k, parts = null) {
    return gloutonRegle(pool, k, (x) => x.S, parts);
}

// KL(p ‖ q̃), q̃ = 0.99·q + 0.01·p (p : historique, q : liste)
export function divergenceKL(p, qSomme, qTot, alpha = 0.01) {
    let kl = 0;
    for (const [g, pg] of p) {
        if (!(pg > 0)) continue;
        const q = qTot > 0 ? (qSomme.get(g) || 0) / qTot : 0;
        kl += pg * Math.log(pg / ((1 - alpha) * q + alpha * pg));
    }
    return kl;
}

export function calibrationSteck(pool, p, k, { lambda = 0.5, alpha = 0.01, parts = null } = {}) {
    const qSomme = new Map();
    let qTot = 0, sommeS = 0, dernier = 0;
    return gloutonRegle(pool, k, (x, choisis) => {
        if (choisis.length !== dernier) {   // mise à jour incrémentale de q après chaque choix
            const y = choisis[choisis.length - 1];
            const gs = genresDe(y.game);
            for (const g of gs) qSomme.set(g, (qSomme.get(g) || 0) + 1 / gs.length);
            if (gs.length) qTot++;
            sommeS += y.S;
            dernier = choisis.length;
        }
        const gs = genresDe(x.game);
        for (const g of gs) qSomme.set(g, (qSomme.get(g) || 0) + 1 / gs.length);
        const kl = divergenceKL(p, qSomme, qTot + (gs.length ? 1 : 0), alpha);
        for (const g of gs) qSomme.set(g, qSomme.get(g) - 1 / gs.length);
        return (1 - lambda) * (sommeS + x.S) - lambda * kl;
    }, parts);
}

const ensembleJ = (g) => new Set([...genresDe(g), ...(g.themes || []).map((x) => `theme:${x.id}`), ...groupes(g)]);
const jaccard = (a, b) => {
    if (!a.size && !b.size) return 0;
    let i = 0;
    for (const x of a) if (b.has(x)) i++;
    return i / (a.size + b.size - i);
};

// MMR : 0.7·S − 0.3·max Jaccard(genres, thèmes, franchise)
export function mmrJaccard(pool, k) {
    if (!pool.length) return [];
    const max = Math.max(...pool.map((x) => x.S)), min = Math.min(...pool.map((x) => x.S));
    const norm = (s) => (max > min ? (s - min) / (max - min) : 1);
    const ens = new Map(pool.map((x) => [x.id, ensembleJ(x.game)]));
    return gloutonRegle(pool, k, (x, choisis) => {
        let mj = 0;
        const ex = ens.get(x.id);
        for (const y of choisis) mj = Math.max(mj, jaccard(ex, ens.get(y.id)));
        return 0.7 * norm(x.S) - 0.3 * mj;
    });
}

// % d'affinité : moitié absolu, moitié relatif, borné 55–99
export function calibrer(choisis) {
    if (!choisis.length) return [];
    const scores = choisis.map((x) => x.S ?? x.score ?? 0);
    const max = Math.max(...scores), min = Math.min(...scores);
    return scores.map((s) => {
        const abs = borner(s / 2);
        const rel = max > min ? (s - min) / (max - min) : 1;
        return Math.round(55 + 44 * borner(0.5 * abs + 0.5 * rel));
    });
}

// ─── Conversions détectées (ajout en bibliothèque, lancement) après une impression ───
export function conversions(evenements = [], { library = [], sessions = [] } = {}, now = Date.now()) {
    const premier = new Map(), deja = new Set();
    for (const e of evenements) {
        if ((e.k === 'imp' || e.k === 'det') && now - e.t < 30 * JOUR && (!premier.has(e.id) || e.t < premier.get(e.id))) premier.set(e.id, e.t);
        if (e.k === 'dl' || e.k === 'lau') deja.add(`${e.k}:${e.id}`);
    }
    const out = [];
    for (const j of library) {
        const t0 = premier.get(j.igdbId);
        if (t0 && j.added > t0 && !deja.has(`dl:${j.igdbId}`)) { out.push({ t: j.added, k: 'dl', id: j.igdbId }); deja.add(`dl:${j.igdbId}`); }
    }
    for (const s of sessions) {
        const t0 = premier.get(s.igdbId);
        if (t0 && s.start > t0 && !deja.has(`lau:${s.igdbId}`)) { out.push({ t: s.start, k: 'lau', id: s.igdbId }); deja.add(`lau:${s.igdbId}`); }
    }
    return out;
}

// ─── Orchestration pure ──────────────────────────────────────────────────
// Phase 1 : filtre des candidats, vecteurs, profil, contexte
export function preparer({ graines = [], metaParId = new Map(), candidats = [], tastes = {}, exclus = new Set(), now = Date.now(),
    plateforme = 6, catalogue = [], sessions = [], contexte = null, evenements = [], modele = null, prefs = {}, bandit = {}, rng = null,
    ttb = new Map(), sources = new Map(), explorer = true } = {}) {
    const exclusGraines = new Set(graines.filter((s) => s.owned || s.rating || s.dismissed).map((s) => s.id));
    graines = graines.filter((s) => !metaParId.has(s.id) || estJeu(metaParId.get(s.id)));
    // Série vraiment jouée (≥ 2 h) : date de l'entrée la plus récente (remakes / remasters ignorés) ; possédé peu joué → préquelles permises
    const serieDate = new Map();
    for (const s of graines) {
        const g = s.owned && !s.dismissed && s.hours >= 2 ? metaParId.get(s.id) : null;
        if (!g || !(g.date > 0) || g.gameType === 8 || g.gameType === 9) continue;
        for (const k of groupes(g)) serieDate.set(k, Math.max(serieDate.get(k) || 0, g.date));
    }
    const fen = FENETRES[prefs?.window] || null;
    const faible = profilFaible(graines);
    // Parts genre/thème de l'historique positif (+ goûts) : plafond de grappe et affinités VN / simulation
    const parts = partsHistorique([
        ...graines.filter((s) => s.weight > 0 && !s.dismissed).map((s) => ({ game: metaParId.get(s.id), poids: s.weight })),
        ...Object.entries(tastes || {}).filter(([k, v]) => /^(genre|theme):/.test(k) && v > 0)
            .map(([k]) => { const [ns, id] = k.split(':'); return { game: { [ns === 'genre' ? 'genres' : 'themes']: [{ id: Number(id) }] }, poids: 2 }; })
    ]);
    const aime = (cle) => (parts.get(cle) || 0) >= 0.15 || Number(tastes?.[cle]) > 0;
    const affinites = { vn: aime(`genre:${GENRE_VN}`), simu: aime(`genre:${GENRE_SIMU}`) };
    const vus = new Set();
    const cands = [];
    for (const c of candidats) {
        if (!c || vus.has(c.id) || exclusGraines.has(c.id) || exclus.has(c.id)) continue;
        vus.add(c.id);
        if (!c.name || !c.date || c.date * 1000 > now) continue;              // pas encore sorti
        if (c.versionParent) continue;                                        // éditions
        if (groupes(c).some((k) => serieDate.get(k) > c.date)) continue;     // ancienne entrée d'une série jouée
        if (exclusionDure(c, affinites)) continue;                            // adulte, DLC, VN, simulateur jetable…
        if (plateforme && Array.isArray(c.platforms) && c.platforms.length && !c.platforms.includes(plateforme)) continue;
        if (fen) { const ans = (now / 1000 - c.date) / (365.25 * 86400); if (ans < fen[0] || ans > fen[1]) continue; }
        cands.push(c);
    }
    const metaGraines = graines.map((s) => metaParId.get(s.id)).filter(Boolean);
    const intentIds = new Set(evenements.filter((e) => A_INTENT[e.k] && now - e.t < 30 * 60000).map((e) => e.id));
    const metaIntent = [...intentIds].map((id) => metaParId.get(id)).filter(Boolean);
    const tous = new Map();
    for (const g of [...catalogue, ...metaGraines, ...metaIntent, ...cands]) if (g && !tous.has(g.id)) tous.set(g.id, g);
    const stats = frequences([...tous.values()]);   // IDF sur le catalogue en cache
    const vecs = new Map();
    for (const g of [...metaGraines, ...metaIntent, ...cands]) if (!vecs.has(g.id)) vecs.set(g.id, vecteurChamps(g, stats));
    let P = profilChamps(graines, vecs, tastes);
    const intention = intentionSession(evenements, vecs, now);
    const Pbase = P;
    if (intention.poids >= 2) P = melangerProfils(P, intention.vec);
    const { s: sg, source: sgSource } = similariteGraines2(graines, metaParId);
    const cp = profilContexte(sessions, metaParId);
    const bucket = contexte ? bucketDe(contexte.ms ?? now, contexte.pad ?? null) : null;
    const histoire = distributionGenres([
        ...graines.filter((s) => s.weight > 0 && !s.dismissed).map((s) => ({ game: metaParId.get(s.id), poids: s.weight })),
        ...Object.entries(tastes || {}).filter(([k, v]) => k.startsWith('genre:') && v > 0).map(([k]) => ({ game: { genres: [{ id: Number(k.split(':')[1]) }] }, poids: 2 }))
    ]);
    const top = new Set([...(Pbase.genre || new Map()).entries()].filter(([, x]) => x > 0).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => k));
    const topPersp = new Set([...(Pbase.persp || new Map()).entries()].filter(([, x]) => x > 0).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => k));
    const grainesPos = graines.filter((s) => s.weight > 0 && !s.dismissed).sort((a, b) => b.weight - a.weight).slice(0, 60);
    // Affinité studio / série : meilleure graine positive (poids relatif) par développeur, franchise, collection
    const affDev = new Map(), affSerie = new Map();
    const maxW = grainesPos[0]?.weight || 1;
    for (const s of grainesPos) {
        const g = metaParId.get(s.id);
        if (!g) continue;
        const w = s.weight / maxW;
        for (const d of g.devs || []) if (w > (affDev.get(d.id)?.w || 0)) affDev.set(d.id, { w, seed: s });
        for (const k of groupes(g)) if (w > (affSerie.get(k)?.w || 0)) affSerie.set(k, { w, seed: s });
    }
    return {
        graines, metaParId, cands, vecs, P, Pbase, profil: polariser(Pbase), intention, sg, sgSource, cp, bucket,
        ctxSig: contexteSignificatif(cp, bucket), histoire, top, topPersp, now, tastes, prefs: prefs || {},
        faible, parts, affDev, affSerie, beta: faible ? BETA_FAIBLE : BETA,
        poids: poidsEffectifs(modele, prefs?.pop, faible), impressions: statsImpressions(evenements), bandit: bandit || {},
        rng: rng || rngSeed(Math.floor(now / 3.6e6)), ttb: ttb instanceof Map ? ttb : new Map(Object.entries(ttb || {}).map(([k, v]) => [Number(k), Number(v)])),
        sources, explorer, noms: nomsCaracteristiques([...metaGraines, ...cands]),
        grainesPos,
        watchIds: new Set(graines.filter((s) => s.watch).map((s) => s.id)),
        poidsSeed: new Map(graines.filter((s) => !s.dismissed && s.weight).map((s) => [s.id, s.weight])),
        maxVotes: Math.max(0, ...cands.map(votesPop))
    };
}

// Popularité : votes + moitié de l'attente (hypes) pour les jeux récents
const votesPop = (g) => (g.ratingCount || 0) + 0.5 * (g.hypes || 0);

// Affinité studio / série d'un candidat : { v ∈ [0,1], seed, via: 'serie'|'dev' }
function affinite(g, c) {
    let best = { v: 0, seed: null, via: '' };
    for (const k of groupes(g)) { const a = c.affSerie?.get(k); if (a && a.w > best.v) best = { v: a.w, seed: a.seed, via: 'serie' }; }
    for (const d of g.devs || []) { const a = c.affDev?.get(d.id); if (a && 0.8 * a.w > best.v) best = { v: 0.8 * a.w, seed: a.seed, via: 'dev' }; }
    return best;
}

// Phase 2 : composantes et valeur S
export function scorer2(g, c) {
    const x = c.vecs.get(g.id);
    const sim = simChamps(c.P, x, c.beta || BETA);
    let sgv = c.sg.get(g.id) || 0;
    for (const sid of g.similar || []) { const w = c.poidsSeed.get(sid); if (w > 0) sgv += w; }   // lien réciproque
    const q = qualiteComp(g);
    const pop = c.maxVotes > 0 ? borner(Math.log1p(votesPop(g)) / Math.log1p(c.maxVotes)) : 0;
    const ageJ = g.date ? Math.max(0, (c.now / 1000 - g.date) / 86400) : 3650;
    const cx = multiplicateurContexte(c.cp, g, c.bucket, c.ttb.get(g.id) || 0);
    const af = affinite(g, c);
    return {
        sgBrut: sgv, ctxM: cx.m, ctxTop: cx.top, aff: af,
        comps: { sim, sg: sgv, q, pop, fresh: Math.exp(-ageJ / 365), watch: c.watchIds.has(g.id) ? 1 : 0, ctx: cx.score, explore: 0, aff: af.v }
    };
}

const valeur = (w, comps) => { let s = 0; for (let i = 0; i < COMPOSANTES.length; i++) s += w[i] * (comps[COMPOSANTES[i]] || 0); return s; };

export function scorerTout(c) {
    const brut = c.cands.map((g) => ({ id: g.id, game: g, ...scorer2(g, c) }));
    const possedes = c.graines.filter((s) => s.owned && !s.dismissed && c.metaParId.get(s.id)?.cover)
        .map((s) => { const g = c.metaParId.get(s.id); if (!c.vecs.has(g.id)) c.vecs.set(g.id, vecteurChamps(g, frequences([g]))); return { id: g.id, game: g, seed: s, ...scorer2(g, c) }; });
    let sgMax = 0;
    for (const x of brut) sgMax = Math.max(sgMax, x.sgBrut);
    sgMax = sgMax || 1;
    const fin = (x) => {
        x.comps.sg = borner(x.sgBrut / sgMax, -1, 1);
        x.S = valeur(c.poids, x.comps);
        const f = fatigue(c.impressions.get(x.id), c.now);
        x.cache = f.cache;
        x.S -= (1 - f.mult) * Math.abs(x.S);
        return x;
    };
    c.notes = brut.map(fin);
    c.possedes = possedes.map(fin);
    return c;
}

// Part de la pertinence (w_sim·sim + w_sg·sg + w_aff·aff) expliquée par une seule graine
export const PART_RAISON = 0.35;
const APPORT_MIN = 0.3;   // apport absolu minimal (évite « parce que tu as joué » pour un lien ténu)
export function graineDominante(x, c) {
    const v = c.vecs.get(x.id);
    const w = c.poids || POIDS_MAIN;
    const iAff = COMPOSANTES.indexOf('aff');
    const pSim = Math.max(0, w[0]) * Math.max(0, x.comps?.sim || 0);
    const pSg = Math.max(0, w[1]) * Math.max(0, x.comps?.sg || 0);
    const pAff = Math.max(0, w[iAff] || 0) * Math.max(0, x.comps?.aff || 0);
    const R = pSim + pSg + pAff;
    if (!(R > 0.05)) return null;
    const seriesX = new Set(groupes(x.game));
    const devsX = new Set((x.game.devs || []).map((d) => d.id)), pubsX = new Set(x.game.pubs || []);
    const maxW = c.grainesPos[0]?.weight || 1;
    const lignes = [];
    let sommeCos = 0;
    for (const s of c.grainesPos) {
        if (s.id === x.id) continue;
        const gs = c.metaParId.get(s.id);
        const cos = Math.max(0, simChamps(c.vecs.get(s.id), v));
        const liens = ((gs?.similar || []).includes(x.id) ? 1 : 0) + ((x.game.similar || []).includes(s.id) ? 1 : 0);
        const serie = !!gs && groupes(gs).some((k) => seriesX.has(k));
        // même studio : développeur commun, ou développeur de l'un éditeur de l'autre
        const studio = !!gs && ((gs.devs || []).some((d) => devsX.has(d.id) || pubsX.has(d.id)) || (gs.pubs || []).some((p) => devsX.has(p)));
        sommeCos += s.weight * cos;
        lignes.push({ s, cos, liens, serie, studio });
    }
    let best = null;
    for (const l of lignes) {
        const cSim = sommeCos > 0 ? pSim * l.s.weight * l.cos / sommeCos : 0;
        const cSg = l.liens && x.sgBrut > 0 ? pSg * Math.min(1, l.liens * l.s.weight / x.sgBrut) : 0;
        const cAff = l.serie || l.studio ? Math.min(pAff, Math.max(0, w[iAff] || 0) * (l.serie ? 1 : 0.8) * l.s.weight / maxW) : 0;
        const part = (cSim + cSg + cAff) / R;
        if (!best || part > best.part) best = { s: l.s, part, apport: part * R, lien: l.liens > 0, serie: l.serie, studio: l.studio };
    }
    return best;
}

// Raison lisible (structurée ; le texte est composé par l'interface)
export function raison2(x, c, rangee = 'main') {
    if (rangee === 'ctx' && c.ctxSig?.ok && x.ctxTop && x.ctxM > 1.02) {
        return { type: 'ctx', ctx: c.ctxSig.type, tod: c.ctxSig.tod, feature: { key: x.ctxTop, name: c.noms.get(x.ctxTop) || '' } };
    }
    if (rangee === 'resume' && x.seed) return { type: 'resume', hours: Math.round(x.seed.hours) };
    const v = c.vecs.get(x.id);
    const best = graineDominante(x, c);
    if (best && best.part >= PART_RAISON && best.apport >= APPORT_MIN && best.s.name) {
        const s = best.s;
        const kind = s.rating >= 4 ? 'rated' : s.hours >= 1 ? 'played' : s.watch && !s.owned ? 'watch' : 'owned';
        // Autre jeu du même studio > « tu as joué / aimé » > similaire > même série > « tu as »
        const type = best.studio && !best.serie ? 'studio' : kind !== 'owned' ? 'seed' : best.lien ? 'similar' : best.serie ? 'series' : 'seed';
        return { type, kind, seedId: s.id, seedName: s.name, hours: Math.round(s.hours), link: best.lien, share: Math.round(best.part * 100) / 100 };
    }
    const communs = [];
    for (const f in v || {}) {
        for (const [k, xv] of v[f]) {
            const ns = k.split(':')[0];
            if (!['genre', 'theme', 'kw', 'persp', 'dev'].includes(ns)) continue;
            const p = c.profil.pos.get(k) || 0;
            const nom = c.noms.get(k);
            if (p > 0 && nom) communs.push({ key: k, name: nom, w: p * xv * (ns === 'theme' || ns === 'genre' ? 1.3 : ns === 'persp' ? 0.4 : 1) });
        }
    }
    communs.sort((a, b) => b.w - a.w);
    if (communs.length) return { type: 'tastes', features: communs.slice(0, 2).map(({ key, name }) => ({ key, name })) };
    return { type: 'quality', rating: Math.round(x.game.rating || 0) };
}

const arrondi = (comps) => Object.fromEntries(COMPOSANTES.map((k) => [k, Math.round((comps[k] || 0) * 1000) / 1000]));

// Phase 3 : rangées (principale calibrée + exploration, contexte, intention, à reprendre, pile)
export function composer(c, { k = 24, reserve = 12, kRangee = 12, maxRangees = 3 } = {}) {
    const enListe = (x) => c.watchIds?.has(x.id);
    // Plancher « exploration » pour toutes les rangées, plancher « principal » pour Pour toi
    const visibles = c.notes.filter((x) => !x.cache && x.comps.sim >= SEUIL_REJET && (enListe(x) || qualiteOk(x.game, 'explo', c.now)))
        .sort((a, b) => b.S - a.S).slice(0, 260);
    let poolMain = visibles.filter((x) => enListe(x) || qualiteOk(x.game, 'main', c.now));
    if (poolMain.length < k + reserve) {   // catalogue maigre : complément pénalisé
        const ids = new Set(poolMain.map((x) => x.id));
        poolMain = [...poolMain, ...visibles.filter((x) => !ids.has(x.id)).map((x) => ({ ...x, S: x.S - 0.5 }))];
    }
    let main = c.histoire.size ? calibrationSteck(poolMain, c.histoire, k + reserve, { parts: c.parts }) : appliquerRegles(poolMain, k + reserve, c.parts);
    if (c.explorer && main.length >= 4) {
        // Découverte : bien noté, voisin d'une grappe du joueur (genre ou perspective), 1 place (profil faible) ou 2 sur 10
        const voisin = (g) => genresDe(g).some((k2) => c.top.has(k2)) || (g.persp || []).some((p) => c.topPersp?.has(`persp:${p.id}`));
        const poolX = visibles.filter((x) => voisin(x.game) && x.comps.q >= 0.25);
        const ok = (x, res, i) => {
            const base = i - (i % 10), fen = res.slice(base, base + 9);
            return clesGrappe(x.game).every((cl) => fen.filter((y) => clesGrappe(y.game).includes(cl)).length + 1 <= limiteGrappe(c.parts, cl, 10));
        };
        main = insererExploration(main, poolX, { top: c.top, bandit: c.bandit.clusters || {}, rng: c.rng, now: c.now, places: c.faible ? [6] : [3, 7], strict: false, ok });
    }
    const sortie = (liste, rangee) => {
        const pct = calibrer(liste);
        return liste.map((x, i) => ({
            id: x.id, name: x.game.name, cover: x.game.cover, match: pct[i], score: Number(x.S.toFixed(4)),
            groups: groupes(x.game), genres: genresDe(x.game), reason: raison2(x, c, rangee), explore: x.explore ? 1 : 0,
            comps: arrondi(x.comps), libId: x.seed?.libId || 0, src: c.sources.get(x.id) || (c.sgSource.get(x.id) ? 'sg' : '')
        }));
    };
    const extras = [];
    const dejaTop = new Set(main.slice(0, 12).map((x) => x.id));
    if (c.ctxSig?.ok) {
        const cand = visibles.filter((x) => x.ctxM >= 1.05 && !dejaTop.has(x.id)).map((x) => ({ ...x, S: x.S + 1.2 * x.comps.ctx }));
        const it = mmrJaccard(cand.sort((a, b) => b.S - a.S).slice(0, 120), kRangee);
        if (it.length >= 4) extras.push({ key: 'ctx', items: sortie(it, 'ctx'), ctx: c.ctxSig });
    }
    if (c.intention.poids >= 2 && c.intention.topId) {
        const vi = c.intention.vec, topG = c.metaParId.get(c.intention.topId);
        const cand = visibles.filter((x) => x.id !== c.intention.topId && !dejaTop.has(x.id)).map((x) => ({
            ...x, S: 0.6 * simChamps(vi, c.vecs.get(x.id)) + 0.4 * x.S + ((topG?.similar || []).includes(x.id) || (x.game.similar || []).includes(c.intention.topId) ? 0.5 : 0)
        }));
        const it = mmrJaccard(cand.sort((a, b) => b.S - a.S).slice(0, 120), kRangee);
        if (it.length >= 4) extras.push({ key: 'intent', items: sortie(it, 'intent'), seedId: c.intention.topId, seedName: topG?.name || '' });
    }
    const jours = (s) => (s.lastPlayed > 0 ? (c.now - s.lastPlayed) / JOUR : 999);
    const reprendre = c.possedes.filter((x) => x.seed.comp < 0.9 && jours(x.seed) <= 21 && x.seed.r > 0).sort((a, b) => b.S - a.S).slice(0, kRangee);
    if (reprendre.length) extras.push({ key: 'resume', items: sortie(reprendre, 'resume') });
    const pile = c.possedes.filter((x) => x.seed.hours < 1 && x.seed.r >= 0).sort((a, b) => b.S - a.S).slice(0, kRangee);
    if (pile.length >= 3) extras.push({ key: 'pile', items: sortie(pile, 'pile') });
    // Rangées supplémentaires ordonnées par Thompson sur le CTR de rangée ; « Pour toi » reste en tête
    const br = c.bandit.rows || {};
    const tirages = new Map(extras.map((r) => [r.key, tirage(br, r.key, c.rng, c.now)]));
    extras.sort((a, b) => tirages.get(b.key) - tirages.get(a.key));
    const rows = [{ key: 'main', items: sortie(main, 'main') }, ...extras.slice(0, Math.max(0, maxRangees - 1))];
    return { items: rows[0].items, rows, profil: c.profil, contexte: c.ctxSig, top: [...c.top] };
}

// Tout en un (tests, petits volumes)
export function recommander(opts = {}) {
    const c = preparer(opts);
    scorerTout(c);
    return composer(c, { k: opts.k ?? 24, reserve: opts.reserve ?? 12, kRangee: opts.kRangee ?? 12 });
}

// Empreinte courte (FNV-1a 32 bits) pour clé de cache
export function empreinte(obj) {
    const s = typeof obj === 'string' ? obj : JSON.stringify(obj);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
}
