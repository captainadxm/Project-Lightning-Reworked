// [design] « Pour toi » v2 : collecte des signaux (bibliothèque, sessions, Steam, notes, Ma liste, goûts, journal),
// requêtes IGDB (file ≤ 3 req/s), rangées Nexus (principale, contexte, intention, à reprendre, pile),
// journal d'interactions, apprentissage en ligne et note sur la fiche jeu.
// Le calcul lui-même est dans reco-core.js (fonctions pures, testées avec node).
import { queryIGDB } from './igdb.js';
import { t } from './i18n.js';
import * as core from './reco-core.js';

const H = 3600 * 1000;
const TTL_LISTE = 6 * H;
const TTL_META = 7 * 24 * H;
const META_MAX = 650;
const NB_AFFICHES = 24;
const NB_RANGEE = 12;
const VERSION = 5;
// v3 : profil faible, planchers de qualité — clés de cache versionnées (l'ancienne liste n'est plus affichée)
// v4 : éditeurs, carte Steam multi-id, séries anciennes exclues
const CLE_ROWS = 'rows-v5', CLE_POOL = 'pool-v5', META_V = 4, CLE_STEAM = 'steammap-v4';
const CLES_PERIMEES = ['rows', 'pool', 'rows-v3', 'pool-v3', 'rows-v4', 'pool-v4', 'steammap'];

// ─── Textes ──────────────────────────────────────────────────────────────
const FR = {
    'titulo': 'Recommandé pour toi',
    'sous-titre': "D'après ton temps de jeu, tes notes et tes goûts",
    'sous-titre-froid': 'Choisis quelques genres que tu aimes pour des recommandations sur mesure',
    'mes-gouts': 'Mes goûts',
    'pas-pour-moi': 'Pas pour moi',
    'ajouter-liste': '+ Ma liste',
    'dans-liste': '✓ Ma liste',
    'retirer-liste': 'Retirer de Ma liste',
    'raison-joue': 'Parce que tu as joué {h} h à {jeu}',
    'raison-note': 'Parce que tu as aimé {jeu}',
    'raison-liste': 'Proche de {jeu}, dans ta liste',
    'raison-possede': 'Dans la lignée de {jeu}',
    'raison-a': 'Parce que tu as {jeu}',
    'raison-studio': 'Du même studio que {jeu}',
    'raison-serie': 'De la même série que {jeu}',
    'raison-gouts': 'Tu aimes : {liste}',
    'raison-qualite': 'Très bien noté · {note}/100',
    'raison-populaire': 'Très populaire en ce moment',
    'affinite': '{p} % pour toi',
    'gouts-titre': 'Genres et ambiances',
    'gouts-aide': "Une fois : j'aime · deux fois : je n'aime pas · trois fois : neutre",
    'notes-titre': 'Tes notes',
    'notes-vide': "Note des jeux depuis leur fiche pour affiner tes recommandations.",
    'masques-titre': 'Jeux masqués',
    'annuler': 'Annuler',
    'retablir': 'Rétablir',
    'fermer': 'Fermer',
    'vide': "Pas encore assez d'informations. Choisis quelques goûts ou note des jeux.",
    'erreur': 'Recommandations indisponibles pour le moment (IGDB injoignable).',
    'ta-note': 'Ta note',
    'etoiles': '{n} sur 5',
    'aime': "J'aime",
    'aime-pas': "Je n'aime pas",
    'raison-similaire': 'Similaire à {jeu}',
    'raison-ctx': 'Tu joues souvent à ce genre {moment}',
    'raison-ctx-pad': 'Tu y joues souvent à la manette',
    'raison-reprendre': 'Tu en es à {h} h',
    'raison-reprendre-debut': 'Tu viens de le commencer',
    'moment-nuit': 'la nuit', 'moment-matin': 'le matin', 'moment-aprem': "l'après-midi", 'moment-soir': 'le soir', 'moment-we': 'le week-end',
    'rangee-ctx-nuit': 'Cette nuit', 'rangee-ctx-matin': 'Ce matin', 'rangee-ctx-aprem': 'Cet après-midi', 'rangee-ctx-soir': 'Ce soir',
    'rangee-ctx-we': 'Ce week-end', 'rangee-ctx-pad': 'Manette branchée',
    'sous-ctx-nuit': 'Cette nuit · tes jeux de nuit', 'sous-ctx-matin': 'Ce matin · tes jeux du matin', 'sous-ctx-aprem': "Cet après-midi · tes jeux de l'après-midi",
    'sous-ctx-soir': 'Ce soir · tes jeux du soir', 'sous-ctx-we': 'Ce week-end · tes jeux du week-end', 'sous-ctx-pad': 'Manette branchée · tes jeux à la manette',
    'rangee-intent': 'Parce que tu viens de regarder {jeu}',
    'rangee-resume': 'À reprendre',
    'rangee-pile': 'Ta pile de jeux',
    'decouverte': 'Découverte',
    'curseur-titre': 'Découverte ↔ Valeurs sûres',
    'curseur-decouverte': 'Découverte',
    'curseur-surs': 'Valeurs sûres',
    'fenetre-titre': 'Date de sortie',
    'fenetre-all': 'Toutes', 'fenetre-2y': '< 2 ans', 'fenetre-5y': '< 5 ans', 'fenetre-classic': 'Classiques',
    'moins': 'Moins', 'plus': 'Plus'
};
const EN = {
    'titulo': 'Recommended for you',
    'sous-titre': 'Based on your playtime, ratings and tastes',
    'sous-titre-froid': 'Pick a few genres you like for tailored recommendations',
    'mes-gouts': 'My tastes',
    'pas-pour-moi': 'Not for me',
    'ajouter-liste': '+ My list',
    'dans-liste': '✓ My list',
    'retirer-liste': 'Remove from My list',
    'raison-joue': 'Because you played {jeu} for {h} h',
    'raison-note': 'Because you liked {jeu}',
    'raison-liste': 'Close to {jeu}, on your list',
    'raison-possede': 'In the vein of {jeu}',
    'raison-a': 'Because you own {jeu}',
    'raison-studio': 'From the studio behind {jeu}',
    'raison-serie': 'From the same series as {jeu}',
    'raison-gouts': 'You like: {liste}',
    'raison-qualite': 'Highly rated · {note}/100',
    'raison-populaire': 'Very popular right now',
    'affinite': '{p}% match',
    'gouts-titre': 'Genres and themes',
    'gouts-aide': "Once: like · twice: dislike · three times: neutral",
    'notes-titre': 'Your ratings',
    'notes-vide': 'Rate games from their page to refine your recommendations.',
    'masques-titre': 'Hidden games',
    'annuler': 'Undo',
    'retablir': 'Restore',
    'fermer': 'Close',
    'vide': 'Not enough information yet. Pick a few tastes or rate some games.',
    'erreur': 'Recommendations unavailable right now (IGDB unreachable).',
    'ta-note': 'Your rating',
    'etoiles': '{n} out of 5',
    'aime': 'Like',
    'aime-pas': 'Dislike',
    'raison-similaire': 'Similar to {jeu}',
    'raison-ctx': 'You often play this genre {moment}',
    'raison-ctx-pad': 'You often play this with a controller',
    'raison-reprendre': "You're {h} h in",
    'raison-reprendre-debut': 'You just started it',
    'moment-nuit': 'at night', 'moment-matin': 'in the morning', 'moment-aprem': 'in the afternoon', 'moment-soir': 'in the evening', 'moment-we': 'on weekends',
    'rangee-ctx-nuit': 'Tonight', 'rangee-ctx-matin': 'This morning', 'rangee-ctx-aprem': 'This afternoon', 'rangee-ctx-soir': 'This evening',
    'rangee-ctx-we': 'This weekend', 'rangee-ctx-pad': 'Controller connected',
    'sous-ctx-nuit': 'Tonight · your late-night games', 'sous-ctx-matin': 'This morning · your morning games', 'sous-ctx-aprem': 'This afternoon · your afternoon games',
    'sous-ctx-soir': 'This evening · your evening games', 'sous-ctx-we': 'This weekend · your weekend games', 'sous-ctx-pad': 'Controller connected · your controller games',
    'rangee-intent': 'Because you just looked at {jeu}',
    'rangee-resume': 'Pick up where you left off',
    'rangee-pile': 'Your backlog',
    'decouverte': 'Discovery',
    'curseur-titre': 'Discovery ↔ Safe bets',
    'curseur-decouverte': 'Discovery',
    'curseur-surs': 'Safe bets',
    'fenetre-titre': 'Release date',
    'fenetre-all': 'All', 'fenetre-2y': '< 2 years', 'fenetre-5y': '< 5 years', 'fenetre-classic': 'Classics',
    'moins': 'Less', 'plus': 'More'
};

// Noms IGDB (anglais) → traductions
const NOMS = {
    fr: {
        'Point-and-click': 'Point & click', 'Fighting': 'Combat', 'Shooter': 'Tir', 'Music': 'Musique', 'Platform': 'Plateforme',
        'Puzzle': 'Réflexion', 'Racing': 'Course', 'Real Time Strategy (RTS)': 'Stratégie temps réel', 'Role-playing (RPG)': 'RPG',
        'Simulator': 'Simulation', 'Sport': 'Sport', 'Strategy': 'Stratégie', 'Turn-based strategy (TBS)': 'Stratégie au tour par tour',
        'Tactical': 'Tactique', "Hack and slash/Beat 'em up": "Beat 'em all", 'Quiz/Trivia': 'Quiz', 'Adventure': 'Aventure',
        'Indie': 'Indé', 'Arcade': 'Arcade', 'Visual Novel': 'Visual novel', 'Card & Board Game': 'Cartes et plateau', 'MOBA': 'MOBA',
        'Action': 'Action', 'Fantasy': 'Fantasy', 'Science fiction': 'Science-fiction', 'Horror': 'Horreur', 'Thriller': 'Thriller',
        'Survival': 'Survie', 'Historical': 'Historique', 'Stealth': 'Infiltration', 'Comedy': 'Comédie', 'Business': 'Gestion',
        'Drama': 'Drame', 'Non-fiction': 'Non-fiction', 'Sandbox': 'Bac à sable', 'Educational': 'Éducatif', 'Kids': 'Enfants',
        'Open world': 'Monde ouvert', 'Warfare': 'Guerre', 'Party': 'Party game', '4X (explore, expand, exploit, and exterminate)': '4X',
        'Mystery': 'Mystère', 'Romance': 'Romance',
        'First person': 'Vue à la 1re personne', 'Third person': 'Vue à la 3e personne', 'Bird view / Isometric': 'Vue isométrique',
        'Side view': 'Vue de côté', 'Virtual Reality': 'Réalité virtuelle',
        'Single player': 'Solo', 'Multiplayer': 'Multijoueur', 'Co-operative': 'Coopération', 'Split screen': 'Écran partagé',
        'Massively Multiplayer Online (MMO)': 'MMO', 'Battle Royale': 'Battle royale'
    },
    es: {
        'Fighting': 'Lucha', 'Shooter': 'Disparos', 'Music': 'Música', 'Platform': 'Plataformas', 'Puzzle': 'Puzles', 'Racing': 'Carreras',
        'Real Time Strategy (RTS)': 'Estrategia en tiempo real', 'Role-playing (RPG)': 'RPG', 'Simulator': 'Simulación', 'Sport': 'Deportes',
        'Strategy': 'Estrategia', 'Turn-based strategy (TBS)': 'Estrategia por turnos', 'Tactical': 'Táctico', "Hack and slash/Beat 'em up": 'Hack and slash',
        'Adventure': 'Aventura', 'Indie': 'Indie', 'Card & Board Game': 'Cartas y tablero', 'Action': 'Acción', 'Fantasy': 'Fantasía',
        'Science fiction': 'Ciencia ficción', 'Horror': 'Terror', 'Survival': 'Supervivencia', 'Historical': 'Histórico', 'Stealth': 'Sigilo',
        'Comedy': 'Comedia', 'Business': 'Gestión', 'Drama': 'Drama', 'Sandbox': 'Sandbox', 'Open world': 'Mundo abierto', 'Warfare': 'Bélico',
        'Mystery': 'Misterio', 'Romance': 'Romance', 'First person': 'Primera persona', 'Third person': 'Tercera persona',
        'Single player': 'Un jugador', 'Multiplayer': 'Multijugador', 'Co-operative': 'Cooperativo'
    }
};

// Repli si IGDB ne répond pas pour la liste des genres/thèmes
const TAXO_REPLI = [
    ['genre', 12, 'Role-playing (RPG)'], ['genre', 5, 'Shooter'], ['genre', 31, 'Adventure'], ['genre', 8, 'Platform'],
    ['genre', 9, 'Puzzle'], ['genre', 10, 'Racing'], ['genre', 13, 'Simulator'], ['genre', 14, 'Sport'], ['genre', 15, 'Strategy'],
    ['genre', 4, 'Fighting'], ['genre', 32, 'Indie'], ['theme', 1, 'Action'], ['theme', 17, 'Fantasy'], ['theme', 18, 'Science fiction'],
    ['theme', 19, 'Horror'], ['theme', 21, 'Survival'], ['theme', 23, 'Stealth'], ['theme', 38, 'Open world']
].map(([ns, id, name]) => ({ key: `${ns}:${id}`, name }));

function langue() {
    return String(document.documentElement.lang || localStorage.getItem('idioma-preferido') || 'fr').slice(0, 2).toLowerCase();
}

function tr(cle, vars = {}) {
    let s = t(`reco.${cle}`);
    if (!s || typeof s !== 'string' || s === `reco.${cle}`) s = (langue() === 'fr' ? FR : EN)[cle] ?? FR[cle] ?? cle;
    return s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
}

function nomTraduit(nom, cle = '') {
    const n = NOMS[langue()]?.[nom] ?? nom;
    return cle.startsWith('kw:') ? n.charAt(0).toUpperCase() + n.slice(1) : n;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));
const reduit = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
// Rend la main au navigateur entre deux phases de calcul (aucune tâche longue)
const repos = () => new Promise((r) => (window.requestIdleCallback ? window.requestIdleCallback(() => r(), { timeout: 250 }) : setTimeout(r, 16)));
const manette = () => { try { return Array.from(navigator.getGamepads?.() || []).some((p) => p && p.connected); } catch { return false; } };

async function api(canal, arg) {
    if (!window.api?.ejecutarAsync) return null;
    try { return await window.api.ejecutarAsync(canal, arg); } catch (e) { console.warn(`[reco] ${canal}:`, e?.message || e); return null; }
}

// ─── File IGDB : ≤ 3 requêtes/s, un nouvel essai en cas d'échec ──────────
const file = [];
let pompeActive = false;
let derniere = 0;
function igdb(endpoint, query, essais = 2) {
    return new Promise((resolve) => { file.push({ endpoint, query, essais, resolve }); pomper(); });
}
async function pomper() {
    if (pompeActive) return;
    pompeActive = true;
    while (file.length) {
        const job = file.shift();
        let r = null;
        for (let essai = 0; essai < job.essais && r == null; essai++) {
            const delai = derniere + (essai ? 1200 : 340) - Date.now();
            if (delai > 0) await attendre(delai);
            derniere = Date.now();
            try { r = await queryIGDB(job.endpoint, job.query); } catch { r = null; }
        }
        job.resolve(r);
    }
    pompeActive = false;
}

// Champs : variante complète, puis variante sûre si IGDB refuse un champ déprécié
const CHAMPS = {
    h: 'name, cover.url, first_release_date, total_rating, total_rating_count, hypes, genres.name, themes.name, keywords.name, player_perspectives.name, game_modes.name, involved_companies.company.name, involved_companies.developer, involved_companies.publisher, franchise, franchises, collection, collections, similar_games, platforms, version_parent, game_type',
    a: 'name, cover.url, first_release_date, total_rating, total_rating_count, genres.name, themes.name, keywords.name, player_perspectives.name, game_modes.name, involved_companies.company.name, involved_companies.developer, involved_companies.publisher, franchise, franchises, collection, collections, similar_games, platforms, version_parent, game_type',
    b: 'name, cover.url, first_release_date, total_rating, total_rating_count, genres.name, themes.name, keywords.name, player_perspectives.name, game_modes.name, involved_companies.company.name, involved_companies.developer, involved_companies.publisher, franchises, collections, similar_games, platforms, version_parent'
};
const TYPE = { h: 'game_type = (0,4,8,9) & ', a: 'game_type = (0,4,8,9) & ', b: '' };
const REPLI = { h: 'a', a: 'b' };
let variante = (() => { try { const v = localStorage.getItem('reco-igdb-variante'); return v === 'b' || v === 'a' ? v : 'h'; } catch { return 'h'; } })();

async function requeteJeux(endpoint, construire) {
    let r = await igdb(endpoint, construire(CHAMPS[variante], TYPE[variante]));
    // champ refusé : variante plus sûre, retenue seulement si elle répond
    while (r == null && REPLI[variante]) {
        const v = REPLI[variante];
        r = await igdb(endpoint, construire(CHAMPS[v], TYPE[v]));
        if (r == null) break;
        variante = v;
        try { localStorage.setItem('reco-igdb-variante', v); } catch { /* rien */ }
    }
    return r;
}

// ─── Cache local (via reco-store) ────────────────────────────────────────
async function chargerMemo() {
    const [meta, steam, ttb] = await Promise.all([api('reco:getCache', { key: 'meta' }), api('reco:getCache', { key: CLE_STEAM }), api('reco:getCache', { key: 'ttb' })]);
    const objet = (x) => (x && typeof x === 'object' ? x : {});
    return { meta: objet(meta), steam: objet(steam), ttb: objet(ttb), metaSale: false, steamSale: false, ttbSale: false };
}

async function sauverMemo(memo) {
    if (memo.metaSale) {
        const entrees = Object.entries(memo.meta).sort((a, b) => (b[1].vu || 0) - (a[1].vu || 0)).slice(0, META_MAX);
        memo.meta = Object.fromEntries(entrees);
        await api('reco:setCache', { key: 'meta', value: memo.meta, ttlMs: TTL_META });
    }
    if (memo.steamSale) await api('reco:setCache', { key: CLE_STEAM, value: memo.steam, ttlMs: 30 * 24 * H });
    if (memo.ttbSale) await api('reco:setCache', { key: 'ttb', value: memo.ttb, ttlMs: 30 * 24 * H });
    memo.metaSale = memo.steamSale = memo.ttbSale = false;
}

// Métadonnées mises en cache allégées (mots-clés limités) pour tenir sous la taille du profil
const alleger = (g) => ({ ...g, keywords: (g.keywords || []).slice(0, 15) });

async function chargerMeta(ids, memo, { reseau = true } = {}) {
    const out = new Map();
    const now = Date.now();
    const manquants = [];
    for (const id of new Set(ids)) {
        const e = memo.meta[id];
        if (e?.g && e.v === META_V && now - (e.t || 0) < TTL_META) { out.set(Number(id), e.g); e.vu = now; memo.metaSale = true; }
        else manquants.push(id);
    }
    if (!reseau) return out;
    for (let i = 0; i < manquants.length; i += 300) {
        const lot = manquants.slice(i, i + 300);
        const r = await requeteJeux('games', (champs) => `fields ${champs}; where id = (${lot.join(',')}); limit 500;`);
        for (const raw of Array.isArray(r) ? r : []) {
            const g = core.normaliserJeu(raw);
            if (!g) continue;
            const l = alleger(g);
            out.set(g.id, l);
            memo.meta[g.id] = { g: l, t: now, vu: now, v: META_V };
            memo.metaSale = true;
        }
    }
    return out;
}

// Durées de vie IGDB (game_time_to_beats) ; 0 = inconnue (pas de nouvel essai avant 30 j)
async function chargerTempsFin(ids, memo) {
    const manquants = [...new Set(ids)].filter((id) => !(id in memo.ttb)).slice(0, 300);
    if (!manquants.length) return;
    const r = await igdb('game_time_to_beats', `fields game_id, normally, hastily, completely; where game_id = (${manquants.join(',')}); limit 500;`, 1);
    if (!Array.isArray(r)) return;              // point d'accès indisponible : on réessaiera
    for (const row of r) { const x = core.lireTempsFin(row); if (x) memo.ttb[x.id] = Math.round(x.heures * 10) / 10; }
    for (const id of manquants) if (!(id in memo.ttb)) memo.ttb[id] = 0;
    memo.ttbSale = true;
}

const tempsFin = (memo) => new Map(Object.entries(memo.ttb).filter(([, v]) => v > 0).map(([k, v]) => [Number(k), v]));

// appid Steam → id IGDB (external_games, source 1 = Steam)
async function mapperSteam(appids, memo) {
    const manquants = [...new Set(appids.map(String))].filter((a) => /^\d+$/.test(a) && !(a in memo.steam));
    for (let i = 0; i < manquants.length; i += 200) {
        const lot = manquants.slice(i, i + 200);
        const liste = lot.map((a) => `"${a}"`).join(',');
        let r = await igdb('external_games', `fields game, uid; where external_game_source = 1 & uid = (${liste}); limit 500;`);
        if (r == null) r = await igdb('external_games', `fields game, uid; where category = 1 & uid = (${liste}); limit 500;`);
        if (!Array.isArray(r)) continue;
        const trouves = {};
        for (const row of r) {
            const id = Number(row?.game?.id ?? row?.game);
            if (row?.uid && id > 0) (trouves[row.uid] ||= new Set()).add(id);
        }
        for (const [uid, ids] of Object.entries(trouves)) memo.steam[uid] = [...ids];
        for (const a of lot) if (!(a in memo.steam)) memo.steam[a] = 0;
        memo.steamSale = true;
    }
    return memo.steam;
}

// ─── Journal d'interactions (lot → reco:logEvents) ───────────────────────
const JOURNAL = { tampon: [], minuteur: 0 };
function journaliser(k, id, extra = {}) {
    id = Number(id);
    if (!(id > 0)) return;
    const e = { t: Date.now(), k, id, pos: extra.pos ?? -1, row: extra.row || '', x: extra.x ? 1 : 0, pad: manette() ? 1 : 0 };
    JOURNAL.tampon.push(e);
    if (!JOURNAL.minuteur) JOURNAL.minuteur = setTimeout(vider, 10000);
}
function vider() {
    clearTimeout(JOURNAL.minuteur);
    JOURNAL.minuteur = 0;
    if (JOURNAL.tampon.length) api('reco:logEvents', { events: JOURNAL.tampon.splice(0) });
    sauverApprentissage();
}

// ─── Apprentissage en ligne (LR + bandits), état en mémoire ──────────────
const APP = { modele: null, bandit: { clusters: {}, rows: {} }, exemples: [], sale: false, impr: new Map() };

function apprendre(imp, y, poids) {
    if (!imp?.comps || !(poids > 0)) return;
    APP.exemples.push({ x: imp.comps, y, w: y ? poids * core.ipsPoids(imp.pos) : poids });
    APP.sale = true;
}
function banditMaj(imp, succes) {
    const now = Date.now();
    const gs = imp.genres || [];
    for (const g of gs) core.majBeta(APP.bandit.clusters, g, succes ? 1 / gs.length : 0, succes ? 0 : 1 / gs.length, now);
    if (imp.row) core.majBeta(APP.bandit.rows, imp.row, succes ? 1 : 0, succes ? 0 : 1, now);
    APP.sale = true;
}
// Action sur un jeu montré : succès (une fois) + incrément de label pour la LR
function signaler(id, action) {
    const lw = core.POIDS_LABEL[action] || 0;
    for (const imp of APP.impr.values()) {
        if (imp.id !== id) continue;
        if (!imp.resolu && action !== 'hov') { imp.resolu = true; banditMaj(imp, true); }
        if (lw > imp.label) { apprendre(imp, 1, lw - imp.label); imp.label = lw; }
    }
}
// Impressions restées sans interaction : échec
function resoudreImpressions(age = 0) {
    const now = Date.now();
    for (const [cle, imp] of APP.impr) {
        if (!imp.resolu && now - imp.t >= age) {
            imp.resolu = true;
            if (imp.label <= 0) { banditMaj(imp, false); apprendre(imp, 0, 1); }
        }
        if (now - imp.t > 2 * H) APP.impr.delete(cle);
    }
}
function sauverApprentissage() {
    if (!APP.sale) return;
    if (APP.exemples.length) APP.modele = core.majModele(APP.modele || core.modeleInitial(), APP.exemples.splice(0));
    APP.sale = false;
    api('reco:setLearn', { model: APP.modele || undefined, bandit: APP.bandit });
}

// ─── Collecte des signaux ────────────────────────────────────────────────
const enMs = (v) => { const n = Number(v) || 0; return n > 0 && n < 1e12 ? n * 1000 : n; };

// Manette au lancement d'une session : état journalisé le plus proche (≤ 2 h avant)
function annoterManette(sessions, evenements) {
    const ev = evenements.filter((e) => e.pad != null).sort((a, b) => a.t - b.t);
    let j = 0;
    for (const s of sessions.slice().sort((a, b) => a.start - b.start)) {
        while (j + 1 < ev.length && ev[j + 1].t <= s.start) j++;
        const e = ev[j];
        if (e && e.t <= s.start && s.start - e.t < 2 * H) s.pad = !!e.pad;
    }
    return sessions;
}

async function recolter(memo) {
    const [lib, steam, profil, watch, sess, learn] = await Promise.all([
        api('biblioteca:getJuegos'), api('reco:steamPlaytime'), api('reco:getProfile'), api('reco:watchlist'), api('reco:sessions'), api('reco:getLearn')
    ]);
    const biblio = Array.isArray(lib) ? lib : [];
    const steamPt = Array.isArray(steam) ? steam : [];
    const vig = Array.isArray(watch) ? watch : [];
    const p = profil && typeof profil === 'object' ? profil : { rev: 0, ratings: {}, dismissed: [], tastes: {}, names: {}, prefs: {} };
    const now = Date.now();
    if (!APP.modele && learn?.model) APP.modele = learn.model;
    if (learn?.bandit && !APP.sale) APP.bandit = { clusters: { ...learn.bandit.clusters }, rows: { ...learn.bandit.rows } };
    // journal persistant + événements de cette session pas encore écrits
    const vus = new Set();
    const evenements = [...(Array.isArray(learn?.events) ? learn.events : []), ...JOURNAL.tampon].filter((e) => {
        const k = `${Math.round(e.t / 1000)}:${e.k}:${e.id}`;
        if (vus.has(k)) return false;
        vus.add(k);
        return true;
    });

    const appids = new Set();
    for (const j of biblio) if (!(Number(j.igdb_id) > 0) && Number(j.steam_id) > 0) appids.add(String(j.steam_id));
    // Toute entrée Steam (même quelques minutes) : un jeu possédé est un signal en profil faible
    steamPt.filter((s) => s.minutes > 0 || s.lastPlayed > 0)
        .sort((a, b) => b.minutes - a.minutes || b.lastPlayed - a.lastPlayed).slice(0, 300).forEach((s) => appids.add(String(s.appid)));
    for (const v of vig) if (v.tipo === 'steam') appids.add(String(v.id));
    const carte = appids.size ? await mapperSteam([...appids], memo) : memo.steam;
    // Tous les ids IGDB d'un appid ; graine : le plus récent connu (CS2 plutôt que CS:GO)
    const idsSteam = (a) => { const v = carte[String(a)]; return (Array.isArray(v) ? v : [v]).map(Number).filter((x) => x > 0); };
    const dateMeta = (id) => Number(memo.meta[id]?.g?.date) || 0;
    const viaSteam = (a) => idsSteam(a).sort((x, y) => dateMeta(y) - dateMeta(x))[0] || 0;

    const library = biblio.map((j) => ({
        igdbId: Number(j.igdb_id) > 0 ? Number(j.igdb_id) : viaSteam(j.steam_id), libId: j.id,
        name: j.nombre || '', hours: Number(j.horas_jugadas) || 0, lastPlayed: enMs(j.last_played), added: enMs(j.fecha_agregado)
    })).filter((j) => j.igdbId > 0);
    const parLib = new Map(library.map((j) => [String(j.libId), j.igdbId]));
    const sessions = annoterManette((Array.isArray(sess) ? sess : [])
        .map((s) => ({ igdbId: parLib.get(String(s.juegoId)) || 0, start: Number(s.inicio) || 0, dur: Number(s.dur) || 0 }))
        .filter((s) => s.igdbId > 0 && s.start > 0), evenements);
    const steamJeux = steamPt.map((s) => ({ igdbId: viaSteam(s.appid), minutes: s.minutes, lastPlayed: s.lastPlayed })).filter((s) => s.igdbId > 0);
    const liste = vig.map((v) => ({ id: v.tipo === 'igdb' ? Number(v.id) : viaSteam(v.id), name: v.nombre || '' })).filter((v) => v.id > 0);

    // Conversions (ajout en bibliothèque / lancement après une recommandation)
    for (const e of core.conversions(evenements, { library, sessions }, now)) {
        journaliser(e.k, e.id);
        signaler(e.id, e.k);
        evenements.push({ ...e, pos: -1, row: '', x: 0, pad: 0 });
    }

    // Possédés : bibliothèque + tout appid Steam (tous ses ids IGDB) → jamais recommandés
    const ownedIds = [...new Set([...library.map((j) => j.igdbId), ...steamJeux.map((s) => s.igdbId),
        ...steamPt.flatMap((x) => idsSteam(x.appid)), ...biblio.flatMap((j) => (Number(j.steam_id) > 0 ? idsSteam(j.steam_id) : []))])];
    const metaLocale = await chargerMeta(ownedIds, memo, { reseau: false });
    const graines = core.construireGraines2({
        library, steam: steamJeux, ratings: p.ratings || {}, ratedAt: p.ratedAt || {}, watch: liste,
        dismissed: p.dismissed || [], dismissedAt: p.dismissedAt || {}, names: p.names || {}, sessions,
        ttb: tempsFin(memo), metaParId: metaLocale, evenements, now
    });
    const exclus = new Set([...ownedIds, ...(p.dismissed || [])]);
    const prefs = { pop: Number(p.prefs?.pop) || 0, window: p.prefs?.window || 'all' };
    const cleSignaux = core.empreinte({ v: VERSION, r: p.rev || 0, t: p.tastes, w: prefs.window, g: graines.slice(0, 80).map((s) => [s.id, Math.round(s.weight * 4)]) });
    return {
        graines, exclus, tastes: p.tastes || {}, profil: p, prefs, cleSignaux, sessions, evenements, library,
        watchIds: new Set(liste.map((v) => v.id)),
        faible: core.profilFaible(graines),
        froid: !graines.some((s) => s.weight > 0) && !Object.values(p.tastes || {}).some((v) => v > 0)
    };
}

// Clé de classement : signaux + contexte (moment, manette) + intention + fatigue + modèle
function cleClassement(etat) {
    const now = Date.now();
    const b = core.bucketDe(now, manette());
    const recents = etat.evenements.filter((e) => ['view', 'trl', 'srch', 'hov'].includes(e.k) && now - e.t < 30 * 60000).map((e) => e.id);
    const caches = [...core.statsImpressions(etat.evenements).entries()].filter(([, s]) => core.fatigue(s, now).cache).length;
    return core.empreinte({ s: etat.cleSignaux, p: etat.prefs.pop, b: b.key, m: b.pad, i: [...new Set(recents)].slice(-5), c: caches, n: Math.floor((APP.modele?.n || 0) / 50) });
}

// ─── Candidats (≈ 300, plusieurs sources) ────────────────────────────────
const CHAMP_NS = { genre: 'genres', theme: 'themes', kw: 'keywords' };
const GENRES_CONNUS = [2, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 24, 25, 26, 31, 32, 33, 34, 35, 36];

async function rassembler(etat, memo) {
    const pos = etat.graines.filter((s) => s.weight > 0 && !s.dismissed);
    const possedes = etat.graines.filter((s) => s.owned);
    const ids = [...new Set([...etat.graines.slice(0, 80).map((s) => s.id), ...possedes.slice(0, 120).map((s) => s.id),
        ...etat.evenements.filter((e) => ['view', 'trl', 'srch'].includes(e.k) && Date.now() - e.t < 30 * 60000).map((e) => e.id)])];
    const metaGraines = await chargerMeta(ids, memo);
    await chargerTempsFin(possedes.filter((s) => s.hours > 0).slice(0, 120).map((s) => s.id), memo);
    const sources = new Map();
    const marquer = (id, src) => { if (!sources.has(id)) sources.set(id, src); };

    // Profil provisoire (IDF du catalogue en cache) pour orienter les requêtes
    const catalogue = Object.values(memo.meta).map((e) => e.g).filter(Boolean);
    const stats = core.frequences(catalogue.length ? catalogue : [...metaGraines.values()]);
    const vecs = new Map([...metaGraines.values()].map((g) => [g.id, core.vecteurChamps(g, stats)]));
    const P = core.profilChamps(etat.graines, vecs, etat.tastes);
    const profil = core.polariser(P);
    // Séries (franchises / collections) et studios des graines positives
    const metaPos = pos.slice(0, 30).map((s) => metaGraines.get(s.id)).filter(Boolean);
    const franchises = [...new Set(metaPos.flatMap((g) => g.franchises || []))].slice(0, 40);
    const collections = [...new Set(metaPos.flatMap((g) => g.collections || []))].slice(0, 40);
    const studios = [...new Set(metaPos.flatMap((g) => (g.devs || []).map((d) => d.id)))].slice(0, 12);
    const serie = franchises.length > 0 || collections.length > 0;
    const topGenres = core.meilleuresCaracteristiques(profil, ['genre'], serie ? 4 : 5);
    const autres = core.meilleuresCaracteristiques(profil, ['theme', 'kw'], 2);

    // (a) similar_games des 15 meilleures graines (sg = Σ w·r)
    const sg = new Map();
    for (const s of pos.slice(0, etat.faible ? 30 : 15)) for (const id of metaGraines.get(s.id)?.similar || []) if (!etat.exclus.has(id)) sg.set(id, (sg.get(id) || 0) + s.weight);
    const idsSg = [...sg.entries()].sort((a, b) => b[1] - a[1]).slice(0, 150).map(([id]) => id);
    idsSg.forEach((id) => marquer(id, 'sg'));
    // (b) les plus proches du profil dans le catalogue en cache
    const idsCat = catalogue.filter((g) => !etat.exclus.has(g.id) && !metaGraines.has(g.id))
        .map((g) => [g.id, core.simChamps(P, core.vecteurChamps(g, stats))]).filter(([, s]) => s > 0.15)
        .sort((a, b) => b[1] - a[1]).slice(0, 60).map(([id]) => id);
    idsCat.forEach((id) => marquer(id, 'cat'));
    // (e) Ma liste
    const idsListe = [...etat.watchIds].filter((id) => !etat.exclus.has(id));
    idsListe.forEach((id) => marquer(id, 'watch'));
    // (f) jeux des mêmes studios (companies.developed) ; échec toléré
    let idsDev = [];
    if (studios.length) {
        const r = await igdb('companies', `fields developed; where id = (${studios.join(',')}); limit 50;`, 1);
        const vusD = new Set([...idsSg, ...idsCat, ...idsListe]);
        for (const co of Array.isArray(r) ? r : []) {
            for (const id of (Array.isArray(co?.developed) ? co.developed : []).map((x) => Number(x?.id ?? x)).filter((x) => x > 0).slice(-40)) {
                if (!etat.exclus.has(id) && !vusD.has(id)) { vusD.add(id); idsDev.push(id); }
            }
        }
        idsDev = idsDev.slice(0, 150);
        idsDev.forEach((id) => marquer(id, 'dev'));
    }

    // (c) populaires / mieux notés des 5 genres favoris, (d) exploration hors top 5, + récents / classiques
    const nowS = Math.floor(Date.now() / 1000);
    const an = 365.25 * 86400;
    const fenetre = { all: '', '2y': ` & first_release_date > ${Math.floor(nowS - 2 * an)}`, '5y': ` & first_release_date > ${Math.floor(nowS - 5 * an)}`, classic: ` & first_release_date < ${Math.floor(nowS - 10 * an)}` }[etat.prefs.window] || '';
    const hors = GENRES_CONNUS.filter((g) => !topGenres.some((f) => f.key === `genre:${g}`));
    const decalage = (Math.floor(Date.now() / 864e5) % 4) * 40;
    const multi = (champs, type) => {
        const base = `version_parent = null & ${type}platforms = (6) & cover != null & first_release_date < ${nowS}${fenetre}`;
        const q = [];
        if (serie) {
            const cond = [franchises.length ? `franchises = (${franchises.join(',')})` : '', collections.length ? `collections = (${collections.join(',')})` : ''].filter(Boolean).join(' | ');
            q.push(`query games "serie" { fields ${champs}; where (${cond}) & total_rating_count > 20 & ${base}; sort total_rating_count desc; limit 50; };`);
        }
        topGenres.forEach((f, i) => q.push(`query games "g${i}" { fields ${champs}; where genres = (${Number(f.key.split(':')[1])}) & total_rating_count > 40 & ${base}; sort total_rating_count desc; limit 40; };`));
        autres.forEach((f, i) => { const [ns, id] = f.key.split(':'); q.push(`query games "t${i}" { fields ${champs}; where ${CHAMP_NS[ns]} = (${Number(id)}) & total_rating > 75 & total_rating_count > 40 & ${base}; sort total_rating desc; limit 30; };`); });
        q.push(`query games "explo" { fields ${champs}; where genres = (${hors.join(',')}) & total_rating > 78 & total_rating_count > 120 & ${base}; sort total_rating_count desc; limit 40; offset ${decalage}; };`);
        if (etat.prefs.window !== 'classic') q.push(`query games "recents" { fields ${champs}; where first_release_date > ${nowS - 548 * 86400} & total_rating > 75 & total_rating_count > 30 & ${base}; sort total_rating_count desc; limit 30; };`);
        q.push(`query games "classiques" { fields ${champs}; where total_rating > 82 & total_rating_count > 300 & ${base}; sort total_rating_count desc; limit ${etat.froid ? 60 : 30}; };`);
        return q.slice(0, 10).join('\n');
    };
    const [metaSim, mq] = await Promise.all([chargerMeta([...idsSg, ...idsCat, ...idsListe, ...idsDev], memo), requeteJeux('multiquery', multi)]);
    const candidats = [...metaSim.values()];
    let reponses = 0;
    for (const bloc of Array.isArray(mq) ? mq : []) {
        if (Array.isArray(bloc?.result)) reponses++;
        const src = bloc?.name === 'explo' ? 'explo' : bloc?.name === 'serie' ? 'serie' : /^g\d|^t\d/.test(bloc?.name || '') ? 'genre' : 'pop';
        for (const raw of bloc?.result || []) {
            const g = core.normaliserJeu(raw);
            if (!g) continue;
            const l = alleger(g);
            candidats.push(l);
            marquer(g.id, src);
            if (memo.meta[g.id]?.v !== META_V) { memo.meta[g.id] = { g: l, t: Date.now(), vu: Date.now(), v: META_V }; memo.metaSale = true; }
        }
    }
    if (!candidats.length && !reponses) return null;   // IGDB injoignable
    const vu = new Set();
    const pool = candidats.filter((c) => c.cover && !vu.has(c.id) && vu.add(c.id));
    return { pool, metaGraines, sources, catalogue };
}

// Classement pur, découpé en phases (requestIdleCallback entre chacune)
async function classer(etat, { pool, metaGraines, sources, catalogue }, memo) {
    const t0 = performance.now();
    const metaParId = new Map(metaGraines);
    await repos();
    const c = core.preparer({
        graines: etat.graines, metaParId, candidats: pool, tastes: etat.tastes, exclus: etat.exclus, now: Date.now(),
        catalogue, sessions: etat.sessions, contexte: { ms: Date.now(), pad: manette() }, evenements: etat.evenements,
        modele: APP.modele, prefs: etat.prefs, bandit: APP.bandit, ttb: tempsFin(memo), sources
    });
    const t1 = performance.now();
    await repos();
    core.scorerTout(c);
    const t2 = performance.now();
    await repos();
    const res = core.composer(c, { k: NB_AFFICHES, reserve: 12, kRangee: NB_RANGEE });
    const t3 = performance.now();
    if (Math.max(t1 - t0, t2 - t1, t3 - t2) > 50) console.debug(`[reco] phases ${Math.round(t1 - t0)}/${Math.round(t2 - t1)}/${Math.round(t3 - t2)} ms`);
    return res;
}

// ─── Rendu Nexus ─────────────────────────────────────────────────────────
const ETAT = { items: [], reserve: [], rows: [], ctx: null, watch: new Set(), etat: null, cle: null, jeton: 0, enCours: null, lie: false, minuteur: 0, rangeesPool: null };

function texteRaison(r) {
    if (!r) return '';
    if (['seed', 'similar', 'studio', 'series'].includes(r.type)) {
        const jeu = r.seedName;
        if (r.type === 'similar') return tr('raison-similaire', { jeu });
        if (r.type === 'studio') return tr('raison-studio', { jeu });
        if (r.type === 'series') return tr('raison-serie', { jeu });
        if (r.kind === 'played') return tr('raison-joue', { h: Math.max(1, r.hours), jeu });
        if (r.kind === 'rated') return tr('raison-note', { jeu });
        if (r.kind === 'watch') return tr('raison-liste', { jeu });
        return r.link ? tr('raison-similaire', { jeu }) : tr('raison-a', { jeu });
    }
    if (r.type === 'ctx') return r.ctx === 'pad' ? tr('raison-ctx-pad') : tr('raison-ctx', { moment: tr(`moment-${r.ctx === 'we' ? 'we' : r.tod}`) });
    if (r.type === 'resume') return r.hours >= 1 ? tr('raison-reprendre', { h: r.hours }) : tr('raison-reprendre-debut');
    if (r.type === 'tastes') return tr('raison-gouts', { liste: r.features.map((f) => nomTraduit(f.name, f.key)).join(' · ') });
    return r.rating ? tr('raison-qualite', { note: r.rating }) : tr('raison-populaire');
}

const ICONE_PLUS = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
const ICONE_OK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const ICONE_X = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';

const contenuListe = (on) => `${on ? ICONE_OK : ICONE_PLUS}<span class="pl-reco-btn-label">${esc((on ? tr('dans-liste') : tr('ajouter-liste')).replace(/^[+✓]\s*/, ''))}</span>`;
const possedeRangee = (row) => row === 'resume' || row === 'pile';

function carteHTML(it, row = 'main', pos = 0) {
    const dans = ETAT.watch.has(it.id);
    const raison = texteRaison(it.reason);
    const possede = possedeRangee(row);
    const chip = it.explore ? `<span class="pl-reco-explore">${esc(tr('decouverte'))}</span>` : '';
    return `
        <div class="game-card-portrait pl-reco-card focusable" tabindex="0" data-gamepad-focus
            data-game-id="${it.id}" data-name="${esc(it.name)}" data-row="${row}" data-pos="${pos}" data-explore="${it.explore ? 1 : 0}"${it.libId ? ` data-lib-id="${esc(it.libId)}"` : ''}
            aria-label="${esc(possede ? `${it.name}. ${raison}` : `${it.name} — ${tr('affinite', { p: it.match })}. ${raison}`)}">
            <img src="${esc(it.cover)}" alt="" loading="lazy" decoding="async" onload="this.classList.add('loaded')">
            ${possede ? '' : `<span class="pl-reco-match" aria-hidden="true">${it.match}<small>%</small></span>
            <div class="pl-reco-actions">
                <button type="button" class="pl-reco-btn pl-reco-watch focusable${dans ? ' is-on' : ''}" tabindex="0" data-gamepad-focus data-act="watch"
                    aria-pressed="${dans}" title="${esc(dans ? tr('retirer-liste') : tr('ajouter-liste'))}" aria-label="${esc(`${tr('ajouter-liste')} : ${it.name}`)}">${contenuListe(dans)}</button>
                <button type="button" class="pl-reco-btn pl-reco-nope focusable" tabindex="0" data-gamepad-focus data-act="dismiss"
                    title="${esc(tr('pas-pour-moi'))}" aria-label="${esc(`${tr('pas-pour-moi')} : ${it.name}`)}">${ICONE_X}</button>
            </div>`}
            <div class="game-card-overlay pl-reco-overlay">
                ${chip}
                <h3 class="game-card-title">${esc(it.name)}</h3>
                <p class="pl-reco-reason">${esc(raison)}</p>
            </div>
        </div>`;
}

const squelettes = (n) => Array.from({ length: n }, () => '<div class="pl-reco-skel" aria-hidden="true"></div>').join('');

function sousTitreContexte(ctx) {
    if (!ctx?.ok) return null;
    return tr(`sous-ctx-${ctx.type === 'pad' ? 'pad' : ctx.type === 'we' ? 'we' : ctx.tod}`);
}

function titreRangee(r) {
    if (r.key === 'ctx') return tr(`rangee-ctx-${r.ctx?.type === 'pad' ? 'pad' : r.ctx?.type === 'we' ? 'we' : r.ctx?.tod}`);
    if (r.key === 'intent') return tr('rangee-intent', { jeu: r.seedName || '' });
    return tr(`rangee-${r.key}`);
}

function appliquerTextes(sec) {
    const titre = sec.querySelector('[data-reco-txt="titulo"]');
    if (titre) titre.textContent = tr('titulo');
    const sous = sec.querySelector('.pl-reco-sub');
    if (sous) sous.textContent = ETAT.etat?.froid ? tr('sous-titre-froid') : (sousTitreContexte(ETAT.ctx) || tr('sous-titre'));
    const bt = sec.querySelector('[data-reco-txt="mes-gouts"]');
    if (bt) bt.textContent = tr('mes-gouts');
}

function conteneurExtra(sec) {
    let box = sec.querySelector('#pl-reco-extra');
    if (!box) {
        box = document.createElement('div');
        box.id = 'pl-reco-extra';
        box.className = 'pl-reco-extra';
        (sec.querySelector('#pl-reco-empty') || sec.lastElementChild).insertAdjacentElement('afterend', box);
    }
    return box;
}

// Rangée principale (garde le focus manette sur le même jeu si possible)
function afficher(items, reserve = []) {
    const sec = document.getElementById('pl-reco');
    const row = sec?.querySelector('#pl-reco-row');
    if (!row) return;
    const exclus = ETAT.etat?.exclus;
    const filtre = (x) => x && x.cover && !(exclus && exclus.has(x.id));
    ETAT.items = items.filter(filtre).slice(0, NB_AFFICHES);
    ETAT.reserve = [...items.filter(filtre).slice(NB_AFFICHES), ...reserve.filter(filtre)];
    const actif = row.contains(document.activeElement) ? document.activeElement.closest('.pl-reco-card')?.dataset.gameId : null;
    const pad = !!row.querySelector('.gamepad-focused');
    row.dataset.row = 'main';
    row.innerHTML = ETAT.items.map((it, i) => carteHTML(it, 'main', i)).join('');
    sec.querySelector('#pl-reco-empty')?.setAttribute('hidden', '');
    row.hidden = false;
    if (actif) {
        const c = row.querySelector(`.pl-reco-card[data-game-id="${actif}"]`) || row.querySelector('.pl-reco-card');
        if (c) pad && window.gamepadManager?.setFocus ? window.gamepadManager.setFocus(c) : c.focus({ preventScroll: true });
    }
    observerCartes(row);
    window.gamepadManager?.updateNavigableElements?.();
}

function afficherExtras(rows) {
    const sec = document.getElementById('pl-reco');
    if (!sec) return;
    const box = conteneurExtra(sec);
    const extras = (rows || []).filter((r) => r.key !== 'main' && r.items?.length);
    const sig = extras.map((r) => `${r.key}:${r.items.map((x) => x.id).join(',')}`).join('|');
    if (box.dataset.sig === sig) { box.querySelectorAll('.pl-reco-row-title').forEach((h, i) => { h.textContent = titreRangee(extras[i]); }); return; }
    box.dataset.sig = sig;
    const actif = box.contains(document.activeElement) ? document.activeElement.closest('.pl-reco-card') : null;
    box.innerHTML = extras.map((r) => `
        <div class="pl-reco-shelf" data-row="${r.key}">
            <h3 class="pl-reco-row-title">${esc(titreRangee(r))}</h3>
            <div class="games-grid-3x5 pl-reco-row" data-row="${r.key}">${r.items.map((it, i) => carteHTML(it, r.key, i)).join('')}</div>
        </div>`).join('');
    if (actif) {
        const c = box.querySelector(`.pl-reco-row[data-row="${actif.dataset.row}"] .pl-reco-card[data-game-id="${actif.dataset.gameId}"]`);
        if (c) c.focus({ preventScroll: true });
    }
    box.querySelectorAll('.pl-reco-row').forEach(observerCartes);
    window.gamepadManager?.updateNavigableElements?.();
}

function afficherTout(res) {
    ETAT.rows = res.rows || [{ key: 'main', items: res.items || [] }];
    ETAT.ctx = res.contexte || null;
    const main = ETAT.rows.find((r) => r.key === 'main')?.items || [];
    afficher(main.slice(0, NB_AFFICHES), main.slice(NB_AFFICHES));
    afficherExtras(ETAT.rows);
    const sec = document.getElementById('pl-reco');
    if (sec) appliquerTextes(sec);
}

function afficherMessage(cle) {
    const sec = document.getElementById('pl-reco');
    if (!sec) return;
    const row = sec.querySelector('#pl-reco-row');
    const vide = sec.querySelector('#pl-reco-empty');
    if (row && !row.querySelector('.pl-reco-card')) { row.innerHTML = ''; row.hidden = true; }
    if (vide && !row?.querySelector('.pl-reco-card')) { vide.textContent = tr(cle); vide.hidden = false; }
}

// ─── Impressions qualifiées (≥ 50 % visible pendant ≥ 1 s) et survol ≥ 1,5 s ───
const VUES = { obs: null, minuteurs: new WeakMap(), vues: new Set() };
const donneesCarte = (card) => {
    const id = Number(card.dataset.gameId);
    const row = card.dataset.row || 'main';
    const it = (row === 'main' ? ETAT.items : ETAT.rows.find((r) => r.key === row)?.items || []).find((x) => x.id === id);
    return { id, row, pos: Number(card.dataset.pos) || 0, x: card.dataset.explore === '1' ? 1 : 0, comps: it?.comps ? core.vecComps(it.comps) : null, genres: it?.genres || [] };
};

function observerCartes(rangee) {
    if (!('IntersectionObserver' in window) || !rangee) return;
    if (!VUES.obs) {
        VUES.obs = new IntersectionObserver((entrees) => {
            for (const e of entrees) {
                const card = e.target;
                clearTimeout(VUES.minuteurs.get(card));
                if (e.intersectionRatio >= 0.5 && !document.hidden) {
                    VUES.minuteurs.set(card, setTimeout(() => impression(card), 1000));
                }
            }
        }, { threshold: [0, 0.5] });
    }
    rangee.querySelectorAll('.pl-reco-card').forEach((c) => VUES.obs.observe(c));
}

function impression(card) {
    if (!card.isConnected) return;
    const d = donneesCarte(card);
    const cle = `${d.row}:${d.id}`;
    if (!(d.id > 0) || VUES.vues.has(cle)) return;   // une fois par affichage de page
    VUES.vues.add(cle);
    journaliser('imp', d.id, d);
    if (!possedeRangee(d.row)) APP.impr.set(cle, { ...d, t: Date.now(), label: 0, resolu: false });
    else APP.impr.set(cle, { ...d, comps: null, t: Date.now(), label: 0, resolu: false });
    setTimeout(() => resoudreImpressions(3 * 60000), 3 * 60000 + 500);
}

const SURVOL = new WeakMap();
function debutSurvol(card) {
    if (!card || SURVOL.has(card)) return;
    SURVOL.set(card, setTimeout(() => {
        const d = donneesCarte(card);
        journaliser('hov', d.id, d);
        signaler(d.id, 'hov');
    }, 1500));
}
function finSurvol(card) { if (card) { clearTimeout(SURVOL.get(card)); SURVOL.delete(card); } }

// ─── Exécution ───────────────────────────────────────────────────────────
export function initRecoNexus({ forcer = false } = {}) {
    if (ETAT.enCours && !forcer) return ETAT.enCours;
    const p = executer(forcer).catch((e) => console.error('[reco]', e)).finally(() => { if (ETAT.enCours === p) ETAT.enCours = null; });
    ETAT.enCours = p;
    return p;
}

async function executer(forcer) {
    const sec = document.getElementById('pl-reco');
    if (!sec) return;
    lier();
    VUES.vues.clear();
    appliquerTextes(sec);
    const jeton = ++ETAT.jeton;
    const row = sec.querySelector('#pl-reco-row');
    if (row && !row.querySelector('.pl-reco-card')) { row.hidden = false; row.innerHTML = squelettes(8); }

    try {
        if (localStorage.getItem('reco-purge') !== String(VERSION)) {
            localStorage.setItem('reco-purge', String(VERSION));
            for (const key of CLES_PERIMEES) api('reco:setCache', { key, value: null });
        }
    } catch { /* rien */ }
    // 1. rangées en cache : affichées tout de suite
    const cache = await api('reco:getCache', { key: CLE_ROWS });
    if (jeton !== ETAT.jeton) return;
    const enCache = cache?.rows?.length && cache.rows[0]?.items?.length;
    if (enCache && !row?.querySelector('.pl-reco-card')) { ETAT.cle = cache.cle; afficherTout(cache); }

    // 2. signaux locaux (rapides) → empreintes
    const memo = await chargerMemo();
    const etat = await recolter(memo);
    if (jeton !== ETAT.jeton) return;
    ETAT.etat = etat;
    ETAT.watch = etat.watchIds;
    appliquerTextes(sec);
    if (etat.froid) {
        let vu = false;
        try { vu = localStorage.getItem('reco-gouts-vu') === '1'; } catch { /* rien */ }
        if (!vu) { try { localStorage.setItem('reco-gouts-vu', '1'); } catch { /* rien */ } basculerPanneau(true); }
    }
    if (document.getElementById('pl-reco-panel')?.hidden === false) rendrePanneau();

    const cle = cleClassement(etat);
    const aRafraichir = () => !row?.querySelector('.pl-reco-card') || ETAT.items.some((x) => etat.exclus.has(x.id));
    if (!forcer && enCache && cache.cle === cle) {
        ETAT.cle = cle;
        if (aRafraichir()) afficherTout(cache);
        await sauverMemo(memo);
        return;
    }
    if (enCache && aRafraichir()) afficherTout(cache);

    // 3. candidats : réutilisés si les signaux n'ont pas changé (seul le contexte / l'intention a bougé)
    let src = null;
    try {
        const pc = await api('reco:getCache', { key: CLE_POOL });
        if (!forcer && pc?.cle === etat.cleSignaux && Array.isArray(pc.ids) && pc.ids.length) {
            const ids = [...new Set([...etat.graines.slice(0, 80).map((s) => s.id), ...etat.graines.filter((s) => s.owned).slice(0, 120).map((s) => s.id),
                ...etat.evenements.filter((e) => Date.now() - e.t < 30 * 60000).map((e) => e.id)])];
            const [metaG, metaP] = await Promise.all([chargerMeta(ids, memo), chargerMeta(pc.ids, memo, { reseau: false })]);
            if (metaP.size >= pc.ids.length * 0.8) {
                src = { pool: [...metaP.values()], metaGraines: metaG, sources: new Map(Object.entries(pc.src || {}).map(([k, v]) => [Number(k), v])), catalogue: Object.values(memo.meta).map((e) => e.g).filter(Boolean) };
            }
        }
        if (!src) {
            src = await rassembler(etat, memo);
            if (src) await api('reco:setCache', { key: CLE_POOL, value: { cle: etat.cleSignaux, ids: src.pool.map((g) => g.id), src: Object.fromEntries(src.sources) }, ttlMs: TTL_LISTE });
        }
    } catch (e) { console.error('[reco] candidats:', e); }
    if (jeton !== ETAT.jeton) { await sauverMemo(memo); return; }
    if (!src) { await sauverMemo(memo); afficherMessage('erreur'); return; }
    let res = null;
    try { res = await classer(etat, src, memo); } catch (e) { console.error('[reco] calcul:', e); }
    await sauverMemo(memo);
    if (jeton !== ETAT.jeton) return;
    if (!res) { afficherMessage('erreur'); return; }
    if (!res.items.length && !res.rows.some((r) => r.items.length)) { afficherMessage('vide'); return; }
    ETAT.cle = cle;
    const valeur = { cle, rows: res.rows, contexte: res.contexte, t: Date.now() };
    afficherTout(valeur);
    await api('reco:setCache', { key: CLE_ROWS, value: valeur, ttlMs: TTL_LISTE });
}

function planifierRecalcul(forcer = true) {
    clearTimeout(ETAT.minuteur);
    ETAT.minuteur = setTimeout(() => { ETAT.enCours = null; initRecoNexus({ forcer }); }, 700);
}

function sauverRangees() {
    const rows = ETAT.rows.map((r) => (r.key === 'main' ? { ...r, items: [...ETAT.items, ...ETAT.reserve] } : r));
    api('reco:setCache', { key: CLE_ROWS, value: { cle: ETAT.cle, rows, contexte: ETAT.ctx, t: Date.now() }, ttlMs: TTL_LISTE });
}

async function refuser(card) {
    const id = Number(card.dataset.gameId);
    if (!(id > 0) || card.classList.contains('is-leaving')) return;
    const d = donneesCarte(card);
    const row = card.parentElement;
    const avaitFocus = card.contains(document.activeElement);
    const pad = !!card.querySelector('.gamepad-focused') || card.classList.contains('gamepad-focused');
    const voisin = card.nextElementSibling || card.previousElementSibling;
    card.classList.add('is-leaving');
    api('reco:dismiss', { igdbId: id, name: card.dataset.name || '' });
    journaliser('dis', id, d);
    for (const imp of APP.impr.values()) if (imp.id === id && !imp.resolu) { imp.resolu = true; banditMaj(imp, false); apprendre(imp, 0, 2); }
    ETAT.etat?.exclus.add(id);
    ETAT.items = ETAT.items.filter((x) => x.id !== id);
    for (const r of ETAT.rows) if (r.key !== 'main') r.items = r.items.filter((x) => x.id !== id);
    await attendre(reduit() ? 0 : 260);
    card.remove();
    document.querySelectorAll(`#pl-reco .pl-reco-card[data-game-id="${id}"]`).forEach((c) => c.remove());
    const suivant = d.row === 'main' ? ETAT.reserve.shift() : null;
    if (suivant && row) {
        ETAT.items.push(suivant);
        row.insertAdjacentHTML('beforeend', carteHTML(suivant, 'main', ETAT.items.length - 1));
        const nouvelle = row.lastElementChild;
        VUES.obs?.observe(nouvelle);
        if (!reduit()) { nouvelle.classList.add('is-entering'); requestAnimationFrame(() => requestAnimationFrame(() => nouvelle.classList.remove('is-entering'))); }
    }
    if (avaitFocus && voisin?.isConnected) {
        if (pad && window.gamepadManager?.setFocus) window.gamepadManager.setFocus(voisin); else voisin.focus({ preventScroll: true });
    }
    window.gamepadManager?.updateNavigableElements?.();
    sauverRangees();
    if (document.getElementById('pl-reco-panel')?.hidden === false) rendrePanneau();
}

async function basculerListe(btn, card) {
    const id = Number(card.dataset.gameId);
    if (!(id > 0) || btn.disabled) return;
    const dans = ETAT.watch.has(id);
    btn.disabled = true;
    const r = await api(dans ? 'hero:vigilancia:quitar' : 'hero:vigilancia:agregar', { tipo: 'igdb', id, nombre: card.dataset.name || '', lang: langue() });
    btn.disabled = false;
    if (r == null) return;
    if (dans) ETAT.watch.delete(id); else { ETAT.watch.add(id); journaliser('add', id, donneesCarte(card)); signaler(id, 'add'); }
    const on = !dans;
    document.querySelectorAll(`#pl-reco .pl-reco-card[data-game-id="${id}"] .pl-reco-watch`).forEach((b) => {
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-pressed', String(on));
        b.title = on ? tr('retirer-liste') : tr('ajouter-liste');
        b.innerHTML = contenuListe(on);
    });
}

// Ouverture : fiche jeu (recommandations) ou bibliothèque (jeux possédés)
function ouvrirCarte(card) {
    const id = Number(card.dataset.gameId);
    if (!(id > 0)) return;
    const d = donneesCarte(card);
    if (possedeRangee(d.row)) {
        journaliser('det', id, d);
        signaler(id, 'det');
        if (d.row === 'resume' && card.dataset.libId) window.__heroJugar = { id: card.dataset.libId };   // même chemin que le héros d'accueil
        const nav = document.querySelector('.btn-nav[data-i18n$=".biblioteca"]');
        if (nav) nav.click(); else window.navigateTo?.('../pages/biblioteca/biblioteca.html', 'biblioteca');
        return;
    }
    journaliser('det', id, d);
    signaler(id, 'det');
    window.abrirDetalleJuego?.(id);
}

// ─── Panneau « Mes goûts » ───────────────────────────────────────────────
async function taxonomie() {
    const c = await api('reco:getCache', { key: 'taxo' });
    if (Array.isArray(c) && c.length) return c;
    const r = await igdb('multiquery', 'query genres "g" { fields name; limit 50; };\nquery themes "t" { fields name; limit 50; };');
    if (!Array.isArray(r)) return TAXO_REPLI;
    const out = [];
    for (const bloc of r) {
        const ns = bloc?.name === 'g' ? 'genre' : 'theme';
        for (const x of bloc?.result || []) if (x?.id && x.name && !/erotic/i.test(x.name)) out.push({ key: `${ns}:${x.id}`, name: x.name });
    }
    if (!out.length) return TAXO_REPLI;
    await api('reco:setCache', { key: 'taxo', value: out, ttlMs: 30 * 24 * H });
    return out;
}

function basculerPanneau(ouvrir) {
    const panel = document.getElementById('pl-reco-panel');
    const btn = document.getElementById('pl-reco-tastes-btn');
    if (!panel || !btn) return;
    const ouvert = ouvrir ?? panel.hidden;
    panel.hidden = !ouvert;
    btn.setAttribute('aria-expanded', String(ouvert));
    btn.classList.toggle('is-on', ouvert);
    if (ouvert) rendrePanneau();
    window.gamepadManager?.updateNavigableElements?.();
}

const FENETRES = ['all', '2y', '5y', 'classic'];

async function rendrePanneau() {
    const panel = document.getElementById('pl-reco-panel');
    if (!panel) return;
    const [taxo, profil] = await Promise.all([taxonomie(), api('reco:getProfile')]);
    const p = profil || { ratings: {}, dismissed: [], tastes: {}, names: {}, prefs: {} };
    const pop = Number(p.prefs?.pop) || 0;
    const fen = p.prefs?.window || 'all';
    const etoiles = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);
    const puce = (x) => {
        const v = Number(p.tastes?.[x.key]) || 0;
        const etat = v > 0 ? 'like' : v < 0 ? 'dislike' : 'neutral';
        const nom = nomTraduit(x.name, x.key);
        const aria = v > 0 ? `${nom} — ${tr('aime')}` : v < 0 ? `${nom} — ${tr('aime-pas')}` : nom;
        return `<button type="button" class="pl-reco-chip focusable" tabindex="0" data-gamepad-focus data-taste="${esc(x.key)}" data-state="${etat}" aria-label="${esc(aria)}">${v > 0 ? '<i aria-hidden="true">♥</i>' : v < 0 ? '<i aria-hidden="true">⊘</i>' : ''}${esc(nom)}</button>`;
    };
    const tri = (a, b) => nomTraduit(a.name).localeCompare(nomTraduit(b.name), langue());
    const genres = taxo.filter((x) => x.key.startsWith('genre:')).sort(tri);
    const themes = taxo.filter((x) => x.key.startsWith('theme:')).sort(tri);
    const notes = Object.entries(p.ratings || {}).map(([id, r]) => ({ id: Number(id), r, name: p.names?.[id] || `#${id}` }));
    const masques = (p.dismissed || []).slice(-12).reverse().map((id) => ({ id, name: p.names?.[id] || `#${id}` }));
    panel.innerHTML = `
        <div class="pl-reco-panel-head">
            <div><h3>${esc(tr('gouts-titre'))}</h3><p>${esc(tr('gouts-aide'))}</p></div>
            <button type="button" class="pl-reco-btn pl-reco-close focusable" tabindex="0" data-gamepad-focus data-act="close" aria-label="${esc(tr('fermer'))}">${ICONE_X}</button>
        </div>
        <div class="pl-reco-reglages">
            <div class="pl-reco-reglage">
                <h4 id="pl-reco-pop-lbl">${esc(tr('curseur-titre'))}</h4>
                <div class="pl-reco-curseur">
                    <button type="button" class="pl-reco-pill focusable" tabindex="0" data-gamepad-focus data-act="pop-moins" aria-label="${esc(`${tr('curseur-decouverte')} — ${tr('moins')}`)}">−</button>
                    <span class="pl-reco-curseur-txt">${esc(tr('curseur-decouverte'))}</span>
                    <input type="range" class="pl-reco-range focusable" tabindex="0" data-gamepad-focus id="pl-reco-pop" min="-0.5" max="0.5" step="0.1" value="${pop}" aria-labelledby="pl-reco-pop-lbl">
                    <span class="pl-reco-curseur-txt">${esc(tr('curseur-surs'))}</span>
                    <button type="button" class="pl-reco-pill focusable" tabindex="0" data-gamepad-focus data-act="pop-plus" aria-label="${esc(`${tr('curseur-surs')} — ${tr('plus')}`)}">+</button>
                </div>
            </div>
            <div class="pl-reco-reglage">
                <h4 id="pl-reco-fen-lbl">${esc(tr('fenetre-titre'))}</h4>
                <div class="pl-reco-segments" role="radiogroup" aria-labelledby="pl-reco-fen-lbl">
                    ${FENETRES.map((f) => `<button type="button" class="pl-reco-chip pl-reco-seg focusable" tabindex="0" data-gamepad-focus role="radio" aria-checked="${f === fen}" data-window="${f}" data-state="${f === fen ? 'like' : 'neutral'}">${esc(tr(`fenetre-${f}`))}</button>`).join('')}
                </div>
            </div>
        </div>
        <div class="pl-reco-chips">${genres.map(puce).join('')}</div>
        <div class="pl-reco-chips">${themes.map(puce).join('')}</div>
        <div class="pl-reco-lists">
            <section>
                <h4>${esc(tr('notes-titre'))}</h4>
                ${notes.length ? `<ul>${notes.map((n) => `<li><span class="pl-reco-li-name">${esc(n.name)}</span><span class="pl-reco-li-stars" aria-label="${esc(tr('etoiles', { n: n.r }))}">${etoiles(n.r)}</span><button type="button" class="pl-reco-pill focusable" tabindex="0" data-gamepad-focus data-act="unrate" data-id="${n.id}">${esc(tr('annuler'))}</button></li>`).join('')}</ul>` : `<p class="pl-reco-muted">${esc(tr('notes-vide'))}</p>`}
            </section>
            ${masques.length ? `<section>
                <h4>${esc(tr('masques-titre'))}</h4>
                <ul>${masques.map((m) => `<li><span class="pl-reco-li-name">${esc(m.name)}</span><button type="button" class="pl-reco-pill focusable" tabindex="0" data-gamepad-focus data-act="undismiss" data-id="${m.id}">${esc(tr('retablir'))}</button></li>`).join('')}</ul>
            </section>` : ''}
        </div>`;
    window.gamepadManager?.updateNavigableElements?.();
}

// Curseur λpop : reclassement seul (pas de requête IGDB)
let minuteurPop = 0;
function reglerPop(v) {
    const pop = Math.max(-0.5, Math.min(0.5, Math.round(Number(v) * 10) / 10));
    const input = document.getElementById('pl-reco-pop');
    if (input) input.value = String(pop);
    clearTimeout(minuteurPop);
    minuteurPop = setTimeout(async () => {
        const r = await api('reco:setPrefs', { pop });
        if (r?.ok) planifierRecalcul(false);
    }, 250);
}

async function reglerFenetre(btn) {
    const window_ = btn.dataset.window;
    const r = await api('reco:setPrefs', { window: window_ });
    if (!r?.ok) return;
    btn.parentElement.querySelectorAll('.pl-reco-seg').forEach((b) => {
        const on = b === btn;
        b.dataset.state = on ? 'like' : 'neutral';
        b.setAttribute('aria-checked', String(on));
    });
    planifierRecalcul(false);   // la clé des signaux change : nouveaux candidats
}

async function cyclerGout(chip) {
    const key = chip.dataset.taste;
    const suivant = { neutral: 1, like: -1, dislike: 0 }[chip.dataset.state] ?? 1;
    const r = await api('reco:setTaste', { key, value: suivant });
    if (!r?.ok) return;
    chip.dataset.state = suivant > 0 ? 'like' : suivant < 0 ? 'dislike' : 'neutral';
    const nom = chip.textContent.replace(/^[♥⊘]/, '');
    chip.innerHTML = `${suivant > 0 ? '<i aria-hidden="true">♥</i>' : suivant < 0 ? '<i aria-hidden="true">⊘</i>' : ''}${esc(nom)}`;
    chip.setAttribute('aria-label', suivant > 0 ? `${nom} — ${tr('aime')}` : suivant < 0 ? `${nom} — ${tr('aime-pas')}` : nom);
    planifierRecalcul();
}

// Délégation unique : la section peut être recréée (restauration du contenu de Nexus)
function lier() {
    if (ETAT.lie) return;
    ETAT.lie = true;
    document.addEventListener('click', (e) => {
        const sec = e.target.closest?.('#pl-reco');
        if (!sec) return;
        const act = e.target.closest('[data-act]');
        const card = e.target.closest('.pl-reco-card');
        if (act) {
            e.preventDefault(); e.stopPropagation();
            const a = act.dataset.act;
            if (a === 'dismiss' && card) refuser(card);
            else if (a === 'watch' && card) basculerListe(act, card);
            else if (a === 'close') { basculerPanneau(false); document.getElementById('pl-reco-tastes-btn')?.focus({ preventScroll: true }); }
            else if (a === 'unrate') api('reco:setRating', { igdbId: Number(act.dataset.id), rating: 0 }).then(() => { rendrePanneau(); planifierRecalcul(); });
            else if (a === 'undismiss') api('reco:undismiss', { igdbId: Number(act.dataset.id) }).then(() => { rendrePanneau(); planifierRecalcul(); });
            else if (a === 'pop-moins' || a === 'pop-plus') reglerPop((Number(document.getElementById('pl-reco-pop')?.value) || 0) + (a === 'pop-plus' ? 0.1 : -0.1));
            return;
        }
        const seg = e.target.closest('.pl-reco-seg');
        if (seg) { reglerFenetre(seg); return; }
        const chip = e.target.closest('.pl-reco-chip');
        if (chip) { cyclerGout(chip); return; }
        if (e.target.closest('#pl-reco-tastes-btn')) { basculerPanneau(); return; }
        if (card) ouvrirCarte(card);
    });
    document.addEventListener('change', (e) => { if (e.target?.id === 'pl-reco-pop') reglerPop(e.target.value); });
    document.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('pl-reco-card')) {
            e.preventDefault();
            ouvrirCarte(e.target);
        }
        if (e.key === 'Escape' && e.target.closest?.('#pl-reco-panel')) basculerPanneau(false);
    });
    // Survol / focus prolongé (> 1,5 s)
    document.addEventListener('mouseover', (e) => { const c = e.target.closest?.('#pl-reco .pl-reco-card'); if (c && !c.contains(e.relatedTarget)) debutSurvol(c); });
    document.addEventListener('mouseout', (e) => { const c = e.target.closest?.('#pl-reco .pl-reco-card'); if (c && !c.contains(e.relatedTarget)) finSurvol(c); });
    document.addEventListener('focusin', (e) => { const c = e.target.closest?.('#pl-reco .pl-reco-card'); if (c) debutSurvol(c); });
    document.addEventListener('focusout', (e) => { const c = e.target.closest?.('#pl-reco .pl-reco-card'); if (c && !c.contains(e.relatedTarget)) finSurvol(c); });
    document.addEventListener('languageChanged', () => {
        const sec = document.getElementById('pl-reco');
        if (!sec) return;
        appliquerTextes(sec);
        if (ETAT.items.length) afficher(ETAT.items, ETAT.reserve);
        const box = sec.querySelector('#pl-reco-extra');
        if (box) { box.dataset.sig = ''; afficherExtras(ETAT.rows); }
        if (document.getElementById('pl-reco-panel')?.hidden === false) rendrePanneau();
    });
    // Manette branchée / débranchée : reclassement (contexte)
    const surManette = () => { if (document.getElementById('pl-reco')) planifierRecalcul(false); };
    window.addEventListener('gamepadconnected', surManette);
    window.addEventListener('gamepaddisconnected', surManette);
}

// ─── Signaux hors section : fiche jeu, bande-annonce, recherche, sortie ──
let globauxLies = false;
function lierGlobaux() {
    if (globauxLies) return;
    globauxLies = true;
    document.addEventListener('click', (e) => {
        const v = e.target.closest?.('[onclick*="abrirVideo"]');
        if (v) {
            const id = Number(document.getElementById('pl-rate')?.dataset.igdbId || window.__pendingGameDetailId);
            if (id > 0) { journaliser('trl', id); signaler(id, 'trl'); }
            return;
        }
        const s = e.target.closest?.('.search-game-card');
        if (s) {
            const m = /abrirDetalleJuego\((\d+)\)/.exec(s.getAttribute('onclick') || '');
            if (m) journaliser('srch', Number(m[1]));
        }
    }, true);
    document.addEventListener('visibilitychange', () => { if (document.hidden) { resoudreImpressions(0); vider(); } });
    window.addEventListener('beforeunload', () => { resoudreImpressions(0); vider(); });
}
lierGlobaux();

// Retour sur Nexus : rafraîchit (reclassement si le moment, la manette ou l'intention ont changé)
document.addEventListener('pageReady', (e) => {
    if (e.detail?.pagina === 'nexus' && document.getElementById('pl-reco')) initRecoNexus();
    else { resoudreImpressions(0); vider(); }
});

// ─── Note sur la fiche jeu ───────────────────────────────────────────────
let noteLiee = false;

function majNote(box, note, refuse) {
    box.dataset.note = String(note);
    box.querySelectorAll('.pl-rate-star').forEach((b) => {
        const v = Number(b.dataset.v);
        b.classList.toggle('is-on', v <= note);
        b.setAttribute('aria-checked', String(v === note));
        b.setAttribute('aria-label', tr('etoiles', { n: v }));
    });
    const nope = box.querySelector('.pl-rate-nope');
    if (nope) { nope.classList.toggle('is-on', refuse); nope.setAttribute('aria-pressed', String(refuse)); }
    const lbl = box.querySelector('.pl-rate-label');
    if (lbl) lbl.textContent = tr('ta-note');
    const nopeTxt = box.querySelector('.pl-rate-nope span');
    if (nopeTxt) nopeTxt.textContent = tr('pas-pour-moi');
}

function apercu(box, n) {
    box.querySelectorAll('.pl-rate-star').forEach((b) => b.classList.toggle('is-preview', Number(b.dataset.v) <= n));
}

function lierNote() {
    if (noteLiee) return;
    noteLiee = true;
    document.addEventListener('click', async (e) => {
        const box = e.target.closest?.('#pl-rate');
        if (!box) return;
        const id = Number(box.dataset.igdbId);
        if (!(id > 0)) return;
        const star = e.target.closest('.pl-rate-star');
        const nope = e.target.closest('.pl-rate-nope');
        if (!star && !nope) return;
        e.preventDefault();
        const name = box.dataset.name || '';
        const refuse = box.querySelector('.pl-rate-nope')?.classList.contains('is-on') || false;
        if (star) {
            const v = Number(star.dataset.v);
            const note = Number(box.dataset.note) === v ? 0 : v;   // re-clic : retire la note
            const r = await api('reco:setRating', { igdbId: id, rating: note, name });
            if (!r?.ok) return;
            if (note) journaliser('rat', id);
            let ref = refuse;
            if (note >= 4 && refuse) { await api('reco:undismiss', { igdbId: id }); ref = false; }
            majNote(box, note, ref);
        } else {
            const r = await api(refuse ? 'reco:undismiss' : 'reco:dismiss', { igdbId: id, name });
            if (!r?.ok) return;
            if (!refuse) journaliser('dis', id);
            majNote(box, Number(box.dataset.note) || 0, !refuse);
        }
        await api('reco:setCache', { key: CLE_ROWS, value: null });   // invalide les rangées calculées
    });
    const survol = (e) => {
        const star = e.target.closest?.('#pl-rate .pl-rate-star');
        const box = e.target.closest?.('#pl-rate');
        if (box) apercu(box, star ? Number(star.dataset.v) : 0);
    };
    document.addEventListener('mouseover', survol);
    document.addEventListener('focusin', survol);
    document.addEventListener('mouseout', (e) => { const box = e.target.closest?.('#pl-rate'); if (box && !box.contains(e.relatedTarget)) apercu(box, 0); });
    document.addEventListener('focusout', (e) => { const box = e.target.closest?.('#pl-rate'); if (box && !box.contains(e.relatedTarget)) apercu(box, 0); });
}

export async function initNoteJeu(gameId, name = null) {
    const box = document.getElementById('pl-rate');
    const id = Number(gameId);
    if (!box || !(id > 0)) return;
    lierNote();
    const change = Number(box.dataset.igdbId) !== id;
    if (change) journaliser('view', id);   // vue de fiche (intention de session)
    box.dataset.igdbId = String(id);
    if (name) box.dataset.name = name;
    else if (change) box.dataset.name = '';
    if (change) majNote(box, 0, false);
    const p = await api('reco:getProfile');
    if (Number(box.dataset.igdbId) !== id || !p) return;
    majNote(box, Number(p.ratings?.[id]) || 0, (p.dismissed || []).includes(id));
}
