'use strict';

// ═══════════════════════════════════════════════════════════════
// AJOUTS MANUELS AU CATALOGUE DE TÉLÉCHARGEMENT
//
// Les flux distants (FitGirl, DODI, SteamRip…) sont mis à jour avec du retard :
// un jeu publié hier n'y figure pas encore. Ce module tient un petit catalogue
// local, fusionné avec les sources distantes, et sait lire une page de repack
// pour en extraire le magnet ou les liens d'hébergeurs supportés.
// ═══════════════════════════════════════════════════════════════

const fs = require('fs');
const path = require('path');

const STORE_FILE = 'descargas-personalizadas.json';
const STORE_VERSION = 1;
const SEED_ID = 'gta6-xbox-recompile';

const REPACK_PAGE_RE = /(^|\.)(fitgirl-repacks\.site|dodi-repacks\.site|steamrip\.com|igg-games\.com|rexagames\.com)$/i;
const SUPPORTED_LINK_RE = /(^|\.)(fuckingfast\.(co|net)|buzzheavier\.com|bzzhr\.(co|to)|gofile\.io|pixeldrain\.com|rootz\.so|megadb\.(com|net)|ankergames\.net)$/i;
//Hôtes dont les liens « partie01.rar, partie02.rar… » sont résolubles par
//l'app (famille Buzzheavier / Really Fucking Fast). Les autres hébergeurs de
//la page (DataNodes, FileKeeper) exigent un navigateur : on les ignore.
const RESOLVABLE_PART_HOST_RE = /(^|\.)(fuckingfast\.(co|net))$/i;
const ARCHIVE_PART_RE = /\.(rar|zip|7z|001)(\b|#|\?|$)|part[\s._-]*\d+/i;

//Ajout demandé explicitement : le flux FitGirl ne connaît pas encore ce jeu
//(publié le 2 décembre 2026). Le magnet est celui de la page officielle.
const GTA6_ENTRY = {
  id: SEED_ID,
  title: 'Grand Theft Auto VI – v1.0.2.1 Xbox Series Recompile + Americas Launcher',
  uploadDate: '2026-12-02T21:28:42+00:00',
  fileSize: '147.4 GB',
  source: 'FitGirl',
  pageUrl: 'https://fitgirl-repacks.site/grand-theft-auto-6-xbox-recompile/',
  uris: [
    'magnet:?xt=urn:btih:00D4FB6A08723291E813E590AF693EA10214E3ED' +
    '&dn=Grand+Theft+Auto+VI+%28v1.0.2.1+Xbox+Series+Recompile+%2B+Americas+Launcher%2C+MULTi13%29+%5BFitGirl+Repack%5D' +
    '&tr=udp%3A%2F%2Fopentor.net%3A6969%2Fannounce' +
    '&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce' +
    '&tr=udp%3A%2F%2Ftracker.torrent.eu.org%3A451%2Fannounce' +
    '&tr=udp%3A%2F%2Ftracker.qu.ax%3A6969%2Fannounce' +
    '&tr=udp%3A%2F%2Ftracker.openbittorrent.com%3A6969%2Fannounce'
  ]
};

function storePath() {
  const { app } = require('electron');
  return path.join(app.getPath('userData'), STORE_FILE);
}

function emptyStore() {
  return { v: STORE_VERSION, seeded: [], downloads: [] };
}

function readStore() {
  try {
    const payload = JSON.parse(fs.readFileSync(storePath(), 'utf8'));
    if (!payload || payload.v !== STORE_VERSION) return emptyStore();
    return {
      v: STORE_VERSION,
      seeded: Array.isArray(payload.seeded) ? payload.seeded : [],
      downloads: Array.isArray(payload.downloads) ? payload.downloads : []
    };
  } catch {
    return emptyStore();
  }
}

function writeStore(store) {
  const file = storePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(store, null, 1), 'utf8');
}

function normalizeTitle(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Catalogue local, au même format que les flux distants. */
function list() {
  const store = readStore();
  return store.downloads.map((entry) => ({
    title: entry.title,
    uploadDate: entry.uploadDate || '',
    fileSize: entry.fileSize || '',
    installedSize: entry.installedSize || '', // [rework] « Original Size » de la page : espace nécessaire honnête
    source: entry.source || 'Ajout manuel',
    pageUrl: entry.pageUrl || '',
    uris: Array.isArray(entry.uris) ? entry.uris.filter(Boolean) : [],
    parts: Array.isArray(entry.parts) ? entry.parts.filter((part) => part?.url) : []
  }));
}

function upsert(entry) {
  const title = String(entry?.title || '').trim();
  if (!title) throw new Error('Titre manquant');
  const uris = [...new Set((Array.isArray(entry?.uris) ? entry.uris : []).map((uri) => String(uri || '').trim()).filter(Boolean))];
  if (!uris.length) throw new Error('Aucun lien téléchargeable trouvé');

  const store = readStore();
  const key = normalizeTitle(title);
  const existing = store.downloads.find((item) => normalizeTitle(item.title) === key);
  const parts = (Array.isArray(entry?.parts) ? entry.parts : existing?.parts || [])
    .map((part) => ({
      url: String(part?.url || part || '').trim(),
      filename: String(part?.filename || '').trim()
    }))
    .filter((part) => part.url);
  const next = {
    id: entry.id || existing?.id || `custom-${Date.now()}`,
    title,
    uploadDate: entry.uploadDate || existing?.uploadDate || '',
    fileSize: entry.fileSize || existing?.fileSize || '',
    installedSize: entry.installedSize || existing?.installedSize || '', // [rework]
    source: entry.source || existing?.source || 'Ajout manuel',
    pageUrl: entry.pageUrl || existing?.pageUrl || '',
    uris,
    parts,
    addedAt: existing?.addedAt || Date.now()
  };
  store.downloads = store.downloads.filter((item) => normalizeTitle(item.title) !== key);
  store.downloads.unshift(next);
  writeStore(store);
  return next;
}

function remove(titleOrId) {
  const store = readStore();
  const key = normalizeTitle(titleOrId);
  store.downloads = store.downloads.filter((item) => (
    item.id !== titleOrId && normalizeTitle(item.title) !== key
  ));
  writeStore(store);
  return store.downloads.length;
}

/** Ajoute les entrées fournies avec l'app une seule fois (sans réimposer après suppression). */
function ensureSeeds() {
  const store = readStore();
  if (store.seeded.includes(SEED_ID)) return false;
  if (!store.downloads.some((item) => item.id === SEED_ID || normalizeTitle(item.title) === normalizeTitle(GTA6_ENTRY.title))) {
    store.downloads.unshift({ ...GTA6_ENTRY, addedAt: Date.now() });
  }
  store.seeded.push(SEED_ID);
  writeStore(store);
  return true;
}

function decodeHtml(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

function stripTags(value) {
  return decodeHtml(String(value || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

const repackPartsCache = new Map();

/**
 * Lit une page de repack et en extrait ce que l'app sait télécharger.
 * @returns {Promise<{ok:boolean, entry?:object, parts?:string[], warning?:string, error?:string}>}
 */
async function resolveRepackPage(url) {
  let parsed;
  try {
    parsed = new URL(String(url || '').trim());
  } catch {
    return { ok: false, error: 'URL invalide' };
  }
  if (!REPACK_PAGE_RE.test(parsed.hostname)) {
    return { ok: false, error: 'Page de repack non reconnue' };
  }

  const pageKey = parsed.toString();
  let html = '';
  let lastFetchError = '';
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const response = await fetch(pageKey, {
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36',
          'accept-language': 'en-US,en;q=0.9'
        }
      });
      if (response.ok) {
        html = await response.text();
        break;
      }
      lastFetchError = `HTTP ${response.status}`;
    } catch (error) {
      lastFetchError = String(error?.message || error);
    }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 1200));
  }
  if (!html) {
    const cached = repackPartsCache.get(pageKey)
      || readStore().downloads.find((d) => d?.pageUrl === pageKey && Array.isArray(d?.parts) && d.parts.length);
    if (cached) {
      const cachedParts = Array.isArray(cached) ? cached : cached.parts;
      return { ok: true, entry: Array.isArray(cached) ? { pageUrl: pageKey, parts: cachedParts } : cached, parts: cachedParts };
    }
    return { ok: false, error: lastFetchError || 'Page inaccessible' };
  }

  const titleTag = (html.match(/<h1[^>]*class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i)
    || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)
    || html.match(/<title>([\s\S]*?)<\/title>/i)
    || [])[1];
  let title = stripTags(titleTag)
    .replace(/\s*[-–|]\s*(FitGirl Repacks|DODI Repacks|SteamRip|IGG Games|ReXaGames)\s*$/i, '')
    .trim();
  if (!title) title = parsed.pathname.split('/').filter(Boolean).pop() || 'Jeu';

  const fileSize = (html.match(/Repack Size\s*:?\s*([\d.,]+\s*(?:GB|MB))/i) || [])[1] || '';
  const uploadDate = (html.match(/"datePublished"\s*:\s*"([^"]+)"/i) || [])[1] || '';
  // [rework] taille une fois installé (FitGirl : « Original Size: 210 GB ») ; « from X » / « X~Y » : on prend le max
  const originalSizeRaw = (html.match(/Original Size\s*:?\s*(?:<[^>]*>\s*)*([^<\n]{1,40})/i) || [])[1] || '';
  const originalSizes = [...originalSizeRaw.matchAll(/([\d.,]+)\s*(TB|GB|MB)/gi)].map((m) => `${m[1]} ${m[2].toUpperCase()}`);
  const installedSize = originalSizes.length ? originalSizes[originalSizes.length - 1] : '';

  const magnets = [...new Set(
    [...html.matchAll(/magnet:\?[^"'<>\s]+/g)].map((match) => decodeHtml(match[0]))
  )];

  const hrefs = [...html.matchAll(/href=["']([^"']+)["']/g)].map((match) => decodeHtml(match[1]));
  const supported = [...new Set(hrefs.filter((href) => {
    try { return SUPPORTED_LINK_RE.test(new URL(href).hostname); } catch { return false; }
  }))];

  //Parties d'une archive multi-volumes. FitGirl publie 3 hébergeurs × N parties :
  //seul Really Fucking Fast est résoluble sans navigateur, et c'est justement le
  //plus rapide. On garde ses parties dans l'ordre, avec leur vrai nom de fichier
  //(porté par le fragment #… quand le chemin ne le contient pas).
  const partLinks = [...new Set(hrefs.filter((href) => {
    if (!ARCHIVE_PART_RE.test(href)) return false;
    try { return RESOLVABLE_PART_HOST_RE.test(new URL(href).hostname); } catch { return false; }
  }))];
  const parts = partLinks.map((href) => {
    let filename = '';
    try {
      const parsedHref = new URL(href);
      if (parsedHref.hash && parsedHref.hash.length > 1) filename = decodeURIComponent(parsedHref.hash.slice(1));
      if (!filename) filename = decodeURIComponent(parsedHref.pathname.split('/').filter(Boolean).pop() || '');
    } catch { /*ignore*/ }
    const match = /part[\s._-]*0*(\d+)/i.exec(filename || href);
    return { url: href, filename, order: match ? Number(match[1]) : 0 };
  }).sort((a, b) => a.order - b.order).map(({ url, filename }) => ({ url, filename }));

  //Plusieurs liens d'un même hôte avec des noms de fichiers différents = une
  //archive multi-parties. L'app télécharge un fichier à la fois : on ne les
  //traite pas comme des miroirs interchangeables (ce serait un fichier corrompu).
  const names = new Set(supported.map((href) => {
    try { return decodeURIComponent(new URL(href).pathname.split('/').filter(Boolean).pop() || ''); } catch { return href; }
  }));
  const multipart = parts.length > 1 || (supported.length > 1 && names.size > 1);

  const uris = magnets.length ? magnets : (multipart ? [] : supported);
  if (!uris.length && !parts.length) {
    return {
      ok: false,
      error: multipart
        ? 'Archive en plusieurs parties : aucun lien téléchargeable (magnet ou hébergeur reconnu)'
        : 'Aucun lien téléchargeable trouvé sur cette page'
    };
  }

  const entry = {
    title,
    uploadDate,
    fileSize,
    installedSize,
    source: /fitgirl/i.test(parsed.hostname) ? 'FitGirl' : /dodi/i.test(parsed.hostname) ? 'DODI' : 'Ajout manuel',
    pageUrl: parsed.toString(),
    uris,
    parts
  };
  if (parts.length) {
    repackPartsCache.set(parsed.toString(), parts);
    try {
      const store = readStore();
      const idx = store.downloads.findIndex((d) => d?.pageUrl === entry.pageUrl);
      if (idx >= 0 && (!Array.isArray(store.downloads[idx].parts) || store.downloads[idx].parts.length !== parts.length)) {
        store.downloads[idx] = { ...store.downloads[idx], parts };
        writeStore(store);
      }
    } catch { /*ignore*/ }
  }
  return {
    ok: true,
    entry,
    parts,
    warning: parts.length
      ? `${parts.length} parties HTTP disponibles : téléchargement multi-connexions.`
      : (multipart ? `${supported.length} parties détectées : le magnet est utilisé.` : undefined)
  };
}

async function addByUrl(url) {
  const result = await resolveRepackPage(url);
  if (!result.ok) return result;
  const saved = upsert(result.entry);
  return { ...result, entry: saved };
}

module.exports = {
  list,
  upsert,
  remove,
  ensureSeeds,
  resolveRepackPage,
  addByUrl,
  GTA6_ENTRY
};
