// Recherche de visuels HD et de bandes-annonces, sans clé ni compte :
//   - Steam : API publiques du store (IStoreBrowseService/GetItems, storesearch, listes de recherche) ;
//   - IGDB  : via le proxy Nexus que l'app utilise déjà pour sa recherche de jeux (main/nexus-api.js).
// Tout passe par le processus main (l'API du store Steam n'autorise pas les appels depuis le renderer).
'use strict';

const { fetchNexusApi } = require('./nexus-api');

const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ProjectLightning' };
const STEAM_ASSETS = 'https://shared.akamai.steamstatic.com/store_item_assets/';
const STEAM_VIDEO = 'https://video.akamai.steamstatic.com/store_trailers/';
const IGDB_IMG = (size, id) => `https://images.igdb.com/igdb/image/upload/${size}/${id}.jpg`;

// Certaines fiches (ex. ROB RUN en français) sont enregistrées chez Steam en UTF-8 relu comme Windows-1252 :
// « rÃ©unissant » au lieu de « réunissant ». On répare seulement si le motif est présent et que le résultat est propre.
const CP1252 = { '\u20ac': 0x80, '\u201a': 0x82, '\u0192': 0x83, '\u201e': 0x84, '\u2026': 0x85, '\u2020': 0x86, '\u2021': 0x87, '\u02c6': 0x88, '\u2030': 0x89, '\u0160': 0x8a, '\u2039': 0x8b, '\u0152': 0x8c, '\u017d': 0x8e, '\u2018': 0x91, '\u2019': 0x92, '\u201c': 0x93, '\u201d': 0x94, '\u2022': 0x95, '\u2013': 0x96, '\u2014': 0x97, '\u02dc': 0x98, '\u2122': 0x99, '\u0161': 0x9a, '\u203a': 0x9b, '\u0153': 0x9c, '\u017e': 0x9e, '\u0178': 0x9f };
const MOJIBAKE = /[\u00c2-\u00f4][\u0080-\u00bf\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u0192\u02c6\u02dc\u2013\u2014\u2018-\u201e\u2020-\u2022\u2026\u2030\u2039\u203a\u20ac\u2122]/;
function reparar(s) {
    if (typeof s !== 'string' || !MOJIBAKE.test(s)) return s;
    const bytes = [];
    for (const ch of s) {
        const c = ch.codePointAt(0);
        if (c < 0x100) bytes.push(c);
        else if (CP1252[ch] !== undefined) bytes.push(CP1252[ch]);
        else return s;                                   // caractère hors Windows-1252 : ce n'est pas ce défaut
    }
    const t = Buffer.from(bytes).toString('utf8');
    return t.includes('\ufffd') ? s : t;
}

async function fetchJson(url, { timeout = 12000, ...opts } = {}) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    try {
        const r = await fetch(url, { ...opts, headers: { ...UA, ...(opts.headers || {}) }, signal: ctrl.signal });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return await r.json();
    } finally { clearTimeout(t); }
}

// ─── Steam ─────────────────────────────────────────────────────────────────────
const idioma = (lang) => ({ fr: 'french', en: 'english', es: 'spanish', de: 'german', pt: 'brazilian' }[lang] || 'english');
const pays = (lang) => ({ fr: 'FR', en: 'US', es: 'ES', de: 'DE', pt: 'BR' }[lang] || 'US');

function assetUrl(assets, key) {
    if (!assets || !assets[key] || !assets.asset_url_format) return null;
    return STEAM_ASSETS + assets.asset_url_format.replace('${FILENAME}', assets[key]);
}

/** Détails Steam de plusieurs jeux en un appel : visuels HD, sortie, description, bande-annonce DASH. */
async function steamItems(appids, lang = 'fr') {
    const ids = [...new Set(appids.map(Number).filter(Boolean))];
    const out = new Map();
    for (let i = 0; i < ids.length; i += 25) {
        const input = {
            ids: ids.slice(i, i + 25).map((appid) => ({ appid })),
            context: { language: idioma(lang), country_code: pays(lang) },
            data_request: { include_assets: true, include_release: true, include_trailers: true, include_basic_info: true, include_reviews: true, include_tag_count: 20 }   // [rework] avis + tags : classement et filtre adulte
        };
        const d = await fetchJson('https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=' + encodeURIComponent(JSON.stringify(input)));
        for (const it of d?.response?.store_items || []) {
            if (!it || it.success !== 1 && !it.name) continue;
            const a = it.assets || {};
            const tr = (it.trailers?.highlights || [])[0] || (it.trailers?.other_trailers || [])[0] || null;
            const dash = tr?.adaptive_trailers?.find((x) => x.encoding === 'dash_h264');
            const rel = it.release || {};
            out.set(Number(it.appid || it.id), {
                appid: Number(it.appid || it.id),
                // EStoreAppType : 0 jeu, 1 démo, 2 mod, 4 DLC, 6 logiciel, 11 musique, 12 bêta, 13 outil…
                tipo: typeof it.type === 'number' ? it.type : null,
                nombre: reparar(it.name || ''),
                descripcion: reparar(it.basic_info?.short_description || ''),
                heroe: assetUrl(a, 'library_hero_2x') || assetUrl(a, 'library_hero') || assetUrl(a, 'page_background'),
                heroeAncho: a.library_hero_2x ? 3840 : (a.library_hero ? 1920 : 1438),
                portada: assetUrl(a, 'library_capsule_2x') || assetUrl(a, 'library_capsule'),
                cabecera: assetUrl(a, 'header_2x') || assetUrl(a, 'header'),
                logo: `${STEAM_ASSETS}steam/apps/${Number(it.appid || it.id)}/logo_2x.png`,
                logoRespaldo: `${STEAM_ASSETS}steam/apps/${Number(it.appid || it.id)}/logo.png`,
                salida: rel.steam_release_date ? rel.steam_release_date * 1000 : null,
                proximamente: Boolean(rel.is_coming_soon),
                salidaTexto: rel.custom_release_date_message || '',
                // date_full (jour connu), date_month, date_quarter, date_year, text_tba…
                salidaPrecision: rel.coming_soon_display || (rel.steam_release_date ? 'date_full' : ''),
                // [rework] avis Steam (filtrés), descripteurs de contenu (3/4 = adulte) et tags : main/hero-rank.js
                resenas: it.reviews?.summary_filtered ? { pct: Number(it.reviews.summary_filtered.percent_positive) || 0, n: Number(it.reviews.summary_filtered.review_count) || 0 } : null,
                descriptores: Array.isArray(it.content_descriptorids) ? it.content_descriptorids.map(Number) : [],
                tags: Array.isArray(it.tagids) ? it.tagids.map(Number) : [],
                trailer: dash ? {
                    tipo: 'dash',
                    url: STEAM_VIDEO + dash.cdn_path,
                    nombre: tr.trailer_name || '',
                    poster: tr.screenshot_full ? STEAM_ASSETS + tr.trailer_url_format.replace('${FILENAME}', tr.screenshot_full) : null
                } : null
            });
        }
    }
    return out;
}

/** Liste publique du store (« Les plus souhaités », « Nouveautés populaires »…) → identifiants. */
async function steamLista(filtro, lang = 'fr', n = 12) {
    const url = `https://store.steampowered.com/search/results/?filter=${encodeURIComponent(filtro)}&count=${n}&infinite=1&cc=${pays(lang)}&l=${idioma(lang)}`;
    const d = await fetchJson(url);
    const html = String(d?.results_html || '');
    return [...html.matchAll(/data-ds-appid="(\d+)"/g)].map((m) => Number(m[1]));
}

// [rework] Jeux les plus joués sur Steam (classement public, sans clé) → identifiants, du premier au dernier.
async function steamMasJugados(n = 50) {
    const d = await fetchJson('https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/');
    return (d?.response?.ranks || []).slice().sort((a, b) => (a.rank || 0) - (b.rank || 0)).map((r) => Number(r.appid)).filter(Boolean).slice(0, n);
}

async function steamBuscar(term, lang = 'fr') {
    const d = await fetchJson(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&l=${idioma(lang)}&cc=${pays(lang)}`);
    return (d?.items || []).filter((x) => x.type === 'app').map((x) => ({ tipo: 'steam', id: Number(x.id), nombre: x.name, imagen: x.tiny_image || null }));
}

// ─── IGDB (proxy Nexus de l'app) ───────────────────────────────────────────────
async function igdb(endpoint, query) {
    const r = await fetchNexusApi({ type: 'igdb', endpoint }, { method: 'POST', headers: { Accept: 'application/json' }, body: query });
    if (!r.ok) throw new Error(`IGDB ${r.status}`);
    return r.json();
}

const normaliser = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[™®©:'’.,!?\-–—]/g, ' ').replace(/\s+/g, ' ').trim();

function igdbVers(g) {
    if (!g) return null;
    const art = (g.artworks || [])[0]?.image_id || (g.screenshots || [])[0]?.image_id || null;
    const vid = (g.videos || [])[0]?.video_id || null;
    return {
        igdbId: g.id,
        nombre: g.name,
        descripcion: reparar(g.summary || ''),
        heroe: art ? IGDB_IMG('t_original', art) : null,
        heroeAncho: art ? 3840 : 0,   // t_original : taille d'origine (souvent 1920 à 3840) ; mesurée côté interface
        portada: g.cover?.image_id ? IGDB_IMG('t_cover_big_2x', g.cover.image_id) : null,
        portadaOriginal: g.cover?.image_id ? IGDB_IMG('t_original', g.cover.image_id) : null,
        salida: g.first_release_date ? g.first_release_date * 1000 : null,
        // Plateforme 6 = PC (Windows) dans IGDB.
        salidaPC: (() => { const d = (g.release_dates || []).filter((r) => r.platform === 6 && r.date).map((r) => r.date * 1000).sort((x, y) => x - y)[0]; return d || null; })(),
        trailer: vid ? { tipo: 'youtube', id: vid } : null
    };
}

const IGDB_CAMPOS = 'fields name,summary,first_release_date,release_dates.date,release_dates.platform,cover.image_id,artworks.image_id,screenshots.image_id,videos.video_id,category,version_parent;';

async function igdbPorId(id) {
    const r = await igdb('games', `${IGDB_CAMPOS} where id = ${Number(id)};`);
    return igdbVers(r?.[0]);
}

async function igdbBuscar(term, n = 8) {
    const q = String(term).replace(/"/g, '');
    const r = await igdb('games', `search "${q}"; ${IGDB_CAMPOS} limit ${n};`);
    return (r || []).map(igdbVers).filter(Boolean);
}

/**
 * Meilleure correspondance IGDB pour un nom de jeu (jaquette de Fortnite, d'un jeu GOG…).
 * Prudence : on n'accepte qu'un nom identique une fois normalisé, sinon rien (jamais une mauvaise jaquette).
 */
async function igdbPorNombre(nombre) {
    const lista = await igdbBuscar(nombre, 10);
    const n = normaliser(nombre);
    return lista.find((g) => normaliser(g.nombre) === n && g.portada) || null;
}

module.exports = { reparar, steamItems, steamLista, steamMasJugados, steamBuscar, igdbPorId, igdbBuscar, igdbPorNombre, normaliser, fetchJson };
