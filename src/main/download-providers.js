const http = require('http');
const https = require('https');
const path = require('path');

// Pages de partage de la famille Buzzheavier. Les trois premières sont les
// domaines historiques ; fuckingfast.net et fuckingfast.co sont les miroirs
// « Really Fucking Fast » (même service, même CDN, interface htmx plus récente).
const BUZZHEAVIER_DOMAINS = [
  'buzzheavier.com',
  'bzzhr.co',
  'bzzhr.to',
  'fuckingfast.net',
  'fuckingfast.co'
];

// CDN finaux : une URL de ces hôtes EST déjà le fichier (Range supporté), elle
// ne doit donc jamais être envoyée au résolveur de page.
const BUZZHEAVIER_CDN_DOMAINS = [
  'fafda.to',
  'dl.fuckingfast.co',
  'ts.fuckingfast.net',
  'ts.buzzheavier.com',
  'ts.bzzhr.co',
  'ts.bzzhr.to',
  // Nouveau CDN de la famille (2026) : `dl.xh.ax/d/<id>?v=<jeton>`.
  'xh.ax'
];

// `dl.xh.ax` mais aussi `xh.ax.bzzhr.to` (miroir 2) : le motif n'est pas un
// simple suffixe de domaine, il faut tester la présence du label `xh.ax`.
const BUZZHEAVIER_CDN_HOST_RE = /(^|\.)xh\.ax(\.|$)/i;

// Le service renvoie sa page réelle seulement avec ce référent ; sans lui il
// redirige vers la page d'accueil du catalogue et aucun bouton n'est trouvé.
const HOSTER_REFERER = 'https://steamrip.com/';

// Miroirs Really Fucking Fast (pages + CDN) : sert à nommer la source dans les
// journaux et l'interface au lieu de la fondre dans « Buzzheavier ».
const REALLY_FAST_DOMAINS = [
  'fuckingfast.co',
  'fuckingfast.net',
  'dl.fuckingfast.co',
  'ts.fuckingfast.net',
  'fafda.to'
];

const MEGADB_DOMAINS = [
  'megadb.net',
  'megadb.xyz'
];
const ROOTZ_DOMAINS = [
  'rootz.so'
];
const ANKERGAMES_DOMAINS = [
  'ankergames.net'
];
const CATBOX_DOMAINS = [
  'files.catbox.moe',
  'catbox.moe'
];

const PIXELDRAIN_DOMAINS = [
  'pixeldrain.com'
];

const HOSTER_USER_AGENT = process.env.HOSTER_USER_AGENT
  || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_REDIRECTS = 5;

const IPV4_HTTP_AGENT = new http.Agent({ family: 4, keepAlive: true });
const IPV4_HTTPS_AGENT = new https.Agent({ family: 4, keepAlive: true });

function normalizeUrl(value) {
  return String(value || '').trim();
}

function hostOf(url) {
  try {
    return new URL(normalizeUrl(url)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function matchesDomain(url, domains) {
  const host = hostOf(url);
  if (!host) {
    //Certains liens arrivent sans schéma : on retombe sur la recherche brute.
    const lower = normalizeUrl(url).toLowerCase();
    return domains.some(domain => lower.includes(domain));
  }
  return domains.some(domain => host === domain || host.endsWith(`.${domain}`));
}

function isTorrentUrl(url) {
  const lower = normalizeUrl(url).toLowerCase();
  return lower.startsWith('magnet:') || lower.endsWith('.torrent');
}

function isBuzzheavierCdnUrl(url) {
  const host = hostOf(url);
  if (host && BUZZHEAVIER_CDN_HOST_RE.test(host)) return true;
  if (matchesDomain(url, BUZZHEAVIER_CDN_DOMAINS)) return true;
  //Certains miroirs servent le fichier sur l'hôte de partage lui-même :
  //`https://fuckingfast.co/dl/<jeton>` répond 206 avec `Content-Disposition`.
  if (matchesDomain(url, BUZZHEAVIER_DOMAINS)) {
    try {
      return /^\/(d|dl)\//i.test(new URL(String(url)).pathname);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Page de partage Buzzheavier / Really Fucking Fast. Un lien CDN (fafda.to,
 * dl.fuckingfast.co…) n'en est pas une : il pointe déjà sur le fichier.
 */
function isBuzzheavierUrl(url) {
  const value = normalizeUrl(url);
  if (!value) return false;
  const host = hostOf(value);
  //Un vrai CDN n'est pas une page de partage : il sert directement le fichier.
  //`fuckingfast.co/dl/<jeton>`, lui, reste l'hôte de partage (Cloudflare).
  if (host && BUZZHEAVIER_CDN_HOST_RE.test(host)) return false;
  if (matchesDomain(value, BUZZHEAVIER_CDN_DOMAINS)) return false;
  return matchesDomain(value, BUZZHEAVIER_DOMAINS);
}

function isReallyFuckingFastUrl(url) {
  return matchesDomain(url, REALLY_FAST_DOMAINS);
}

function isRootzUrl(url) {
  return matchesDomain(url, ROOTZ_DOMAINS);
}

function isMegadbUrl(url) {
  return matchesDomain(url, MEGADB_DOMAINS);
}

function isAnkerGamesUrl(url) {
  return matchesDomain(url, ANKERGAMES_DOMAINS);
}

function isCatboxUrl(url) {
  const lower = normalizeUrl(url).toLowerCase();
  return CATBOX_DOMAINS.some(domain => lower.includes(domain));
}

function isPixeldrainUrl(url) {
  return matchesDomain(url, PIXELDRAIN_DOMAINS);
}

/**
 * Lien direct d'un fichier Pixeldrain.
 * `https://pixeldrain.com/u/<id>` est une page HTML ; l'API sert les octets :
 * `https://pixeldrain.com/api/file/<id>?download`.
 */
function resolvePixeldrainDirectLink(url) {
  const value = normalizeUrl(url);
  if (!value) throw new Error('Pixeldrain URL invalide');
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Pixeldrain URL invalide : ${value}`);
  }
  const match = /^\/(?:u|api\/file)\/([A-Za-z0-9]+)\/?$/.exec(parsed.pathname);
  const id = match?.[1] || '';
  if (!id) throw new Error(`Identifiant Pixeldrain introuvable : ${value}`);
  return {
    directLink: `https://pixeldrain.com/api/file/${id}?download`,
    filename: '',
    requestHeaders: {}
  };
}

/**
 * Un `/d/…` ou `/dl/…` servi par l'hôte de partage lui-même (et non par un
 * domaine CDN listé) reste derrière Cloudflare : il doit passer par le
 * résolveur Buzzheavier, pas par « direct » (`fetch` de Node y reçoit un 403).
 */
function isShareHostFilePath(url) {
  const host = hostOf(url);
  if (!host) return false;
  if (matchesDomain(url, BUZZHEAVIER_CDN_DOMAINS) || BUZZHEAVIER_CDN_HOST_RE.test(host)) return false;
  if (!isBuzzheavierUrl(url)) return false;
  try {
    return /^\/(d|dl)\//i.test(new URL(String(url)).pathname);
  } catch {
    return false;
  }
}

/**
 * Hébergeur d'une URL.
 *
 * `gofile` reste la valeur par défaut historique : main.js la convertit en
 * « direct » quand l'URL n'a pas d'identifiant GoFile. On ne la remplace pas ici
 * pour ne pas changer le comportement des appels existants.
 */
function detectDownloadProvider(url) {
  if (isTorrentUrl(url)) return 'torrent';
  if (isShareHostFilePath(url)) return 'buzzheavier';
  if (isBuzzheavierCdnUrl(url)) return 'direct';
  if (isRootzUrl(url)) return 'rootz';
  if (isBuzzheavierUrl(url)) return 'buzzheavier';
  if (isMegadbUrl(url)) return 'megadb';
  if (isAnkerGamesUrl(url)) return 'ankergames';
  if (isCatboxUrl(url)) return 'catbox';
  if (isPixeldrainUrl(url)) return 'pixeldrain';
  return 'gofile';
}

/** Nom lisible d'une source, pour les journaux et la fenêtre de téléchargement. */
function downloadProviderLabel(provider, url) {
  const key = String(provider || '').toLowerCase();
  if (key === 'buzzheavier' && isReallyFuckingFastUrl(url)) return 'Really Fucking Fast';
  return {
    gofile: 'GoFile',
    buzzheavier: 'Buzzheavier',
    rootz: 'Rootz',
    megadb: 'MegaDB',
    ankergames: 'AnkerGames',
    pixeldrain: 'Pixeldrain',
    direct: 'Lien direct'
  }[key] || provider || 'source';
}

function buildAbsoluteUrl(baseUrl, maybeRelative) {
  const value = String(maybeRelative || '').trim();
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value;
  try {
    return new URL(value, baseUrl).toString();
  } catch {
    return '';
  }
}

function safeFileName(name) {
  return String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseContentDispositionFileName(disposition) {
  if (!disposition) return '';
  const value = String(disposition);

  //RFC 5987 filename*=UTF-8''...
  let match = value.match(/filename\*\s*=\s*([^;]+)/i);
  if (match?.[1]) {
    let encoded = match[1].trim().replace(/^"(.*)"$/, '$1');
    const utf8Prefix = encoded.match(/^[^']*''(.+)$/);
    if (utf8Prefix?.[1]) encoded = utf8Prefix[1];
    try {
      return safeFileName(decodeURIComponent(encoded));
    } catch {
      return safeFileName(encoded);
    }
  }

  match = value.match(/filename\s*=\s*([^;]+)/i);
  if (match?.[1]) {
    return safeFileName(match[1].trim().replace(/^"(.*)"$/, '$1'));
  }

  return '';
}

function getFileNameFromUrl(url) {
  try {
    const parsed = new URL(url);
    const fromPath = safeFileName(path.basename(parsed.pathname || ''));
    return fromPath;
  } catch {
    return '';
  }
}

function requestRaw(targetUrl, { method = 'GET', headers = {}, timeoutMs = 30000, readBody = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      reject(new Error('Invalid URL'));
      return;
    }

    const transport = parsed.protocol === 'http:' ? http : https;
    const agent = parsed.protocol === 'http:' ? IPV4_HTTP_AGENT : IPV4_HTTPS_AGENT;

    const req = transport.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || undefined,
      path: `${parsed.pathname}${parsed.search}`,
      method,
      headers,
      agent,
      family: 4
    }, (res) => {
      const chunks = [];
      let kept = 0;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve({
          status: res.statusCode || 0,
          headers: res.headers || {},
          body: readBody ? Buffer.concat(chunks).toString('utf8') : ''
        });
      };
      res.on('data', (chunk) => {
        if (!readBody) return;
        if (kept >= readBody) {
          //Plafond atteint : on coupe la réponse au lieu de laisser filer un
          //fichier de plusieurs Go simplement pour y chercher une page.
          if (!res.destroyed) res.destroy();
          return;
        }
        const take = chunk.subarray(0, Math.max(0, readBody - kept));
        if (take.length) { chunks.push(take); kept += take.length; }
      });
      //SANS CORPS DEMANDÉ, ON CONSOMME POUR LIBÉRER LE SOCKET.
      if (!readBody) res.resume();
      res.on('error', finish);
      res.on('end', finish);
      res.on('close', finish);
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('Request timeout'));
    });
    req.on('error', reject);
    req.end();
  });
}

async function requestWithRedirects(targetUrl, options = {}, redirects = MAX_REDIRECTS) {
  const response = await requestRaw(targetUrl, options);
  const status = Number(response.status || 0);
  const location = response.headers?.location;
  if (location && [301, 302, 303, 307, 308].includes(status) && redirects > 0) {
    const nextUrl = buildAbsoluteUrl(targetUrl, location);
    const nextMethod = status === 303 ? 'GET' : (options.method || 'GET');
    return requestWithRedirects(nextUrl, { ...options, method: nextMethod }, redirects - 1);
  }
  return response;
}

function normalizeHosterFilename(directLink, headers) {
  const disposition = headers?.['content-disposition'];
  const fromDisposition = parseContentDispositionFileName(
    Array.isArray(disposition) ? disposition[0] : disposition
  );
  if (fromDisposition) return fromDisposition;
  return getFileNameFromUrl(directLink);
}

function headerValue(headers, name) {
  const value = headers?.[name] ?? headers?.[String(name).toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * La réponse est-elle déjà le fichier, et non une page de partage ?
 *
 * Le service publie par exemple un échantillon de test de débit à une adresse
 * sans identifiant de fichier : un GET dessus renvoie les octets du fichier.
 * Sans ce test, le résolveur l'aspirait en entier pour y chercher un bouton.
 */
function isDirectFileResponse(headers) {
  const type = String(headerValue(headers, 'content-type') || '').toLowerCase();
  const disposition = String(headerValue(headers, 'content-disposition') || '');
  const length = Number(headerValue(headers, 'content-length') || 0);
  const ranges = /bytes/i.test(String(headerValue(headers, 'accept-ranges') || ''));
  if (/attachment/i.test(disposition)) return true;
  if (/^(text\/html|application\/xhtml)/.test(type)) return false;
  //Sans type MIME, seul un fichier annonce sa taille et accepte les plages.
  if (!type) return length > 0 && ranges;
  return /octet-stream|binary/.test(type) && length > 0;
}

/** En-tête de redirection htmx (`hx-redirect`) ou HTTP classique (`location`). */
function pickRedirectTarget(response) {
  return headerValue(response?.headers, 'hx-redirect')
    || headerValue(response?.headers, 'location')
    || '';
}

/**
 * Identifiant du fichier dans une URL de partage.
 *   https://buzzheavier.com/abc123            -> abc123
 *   https://fuckingfast.co/abc123             -> abc123
 *   https://fuckingfast.co/f/abc123/go        -> abc123
 */
function extractHosterFileId(url) {
  const reserved = new Set(['f', 'd', 'dl', 'go', 'download', 'file', 'files', 'api']);
  for (const suffix of ['/go', '/download']) {
    const clean = normalizeUrl(url).split('#')[0].split('?')[0];
    if (clean.toLowerCase().endsWith(suffix)) {
      //Un lien vers l'action elle-même : on retire l'action avant de lire l'id.
      return extractHosterFileId(clean.slice(0, -suffix.length));
    }
  }
  try {
    const parts = new URL(normalizeUrl(url)).pathname.split('/').filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const part = parts[i];
      if (reserved.has(part.toLowerCase())) continue;
      return decodeURIComponent(part);
    }
    return '';
  } catch {
    return '';
  }
}

/** Base de la page de partage : schéma + hôte (sans query, sans slash final). */
function shareBaseUrl(url) {
  try {
    const parsed = new URL(normalizeUrl(url));
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '';
  }
}

function isUsableDirectLink(link, baseUrl) {
  const value = normalizeUrl(link);
  if (!/^https?:\/\//i.test(value)) return false;
  const host = hostOf(value);
  if (!host) return false;
  //Une page du catalogue n'est jamais un fichier.
  if (/(^|\.)steamrip\.com$/i.test(host)) return false;
  const baseHost = hostOf(baseUrl);
  if (baseHost && host === baseHost) {
    //Même hôte que la page de partage : seul un chemin de fichier est valide
    //(`/d/…`, `/dl/…`, `/download`), pas la page elle-même.
    return /\/(d|dl|download)(\/|$|\?)/i.test(value);
  }
  //Tout autre hôte renvoyé par `hx-redirect`/`location` est le CDN : les
  //domaines changent (dl.xh.ax, ts.*, fafda.to…), on ne les liste pas.
  return true;
}

const HOSTER_COMMON_HEADERS = () => ({
  'User-Agent': HOSTER_USER_AGENT,
  'Accept': '*/*',
  'Accept-Language': 'en-US,en;q=0.9',
  'Connection': 'keep-alive'
});

/**
 * Résolution d'une page Buzzheavier / Really Fucking Fast vers le fichier.
 *
 * Deux interfaces coexistent :
 *   1. historique : `HEAD /download` (hx-request) renvoie `hx-redirect` ;
 *   2. actuelle (fuckingfast.co/.net) : la page ne contient pas `hx-get`, c'est
 *      `POST /f/{id}/go` qui renvoie `hx-redirect`.
 * Le code tente la seconde quand la page l'annonce, puis la première, puis les
 * liens absolus présents dans le HTML. Sans navigateur, Cloudflare peut encore
 * répondre 403 : l'erreur le dit explicitement, la passerelle Electron prend
 * alors le relais (voir buzzheavier-cookie-bridge.js).
 */
async function resolveBuzzheavierDirectLink(url, { allowAnyHost = false } = {}) {
  const originalUrl = normalizeUrl(url);
  if (!originalUrl) {
    throw new Error('Buzzheavier URL invalida');
  }

  const baseHeaders = { ...HOSTER_COMMON_HEADERS(), 'Referer': HOSTER_REFERER };

  //Un lien CDN est déjà le fichier : rien à résoudre.
  if (isBuzzheavierCdnUrl(originalUrl)) {
    return {
      directLink: originalUrl,
      filename: getFileNameFromUrl(originalUrl),
      requestHeaders: { 'User-Agent': HOSTER_USER_AGENT }
    };
  }

  //`allowAnyHost` sert aux tests : le serveur local joue l'hôte, sans DNS.
  if (!allowAnyHost && !isBuzzheavierUrl(originalUrl)) {
    throw new Error('URL no compatible con Buzzheavier');
  }

  //Un HEAD suffit à reconnaître une adresse qui sert déjà le fichier (lien
  //« brut », échantillon de test de débit) : la page n'est alors pas du HTML.
  try {
    const head = await requestRaw(originalUrl, { method: 'HEAD', headers: baseHeaders, timeoutMs: 10000 });
    if (head.status >= 200 && head.status < 300 && isDirectFileResponse(head.headers)) {
      return {
        directLink: originalUrl,
        filename: normalizeHosterFilename(originalUrl, head.headers),
        requestHeaders: { 'User-Agent': HOSTER_USER_AGENT }
      };
    }
  } catch { /*HEAD refusé : on continue avec la page.*/ }

  const baseUrl = shareBaseUrl(originalUrl);
  const fileId = extractHosterFileId(originalUrl);
  const shareUrl = fileId ? `${baseUrl}/${fileId}` : originalUrl.split('#')[0];
  const attempts = [];

  // ── Page HTML : quelle interface sert ce lien ? ──────────────────────────
  let pageBody = '';
  try {
    const page = await requestRaw(shareUrl, { method: 'GET', headers: baseHeaders, readBody: 512 * 1024, timeoutMs: 15000 });
    pageBody = String(page.body || '');
    if (page.status === 403 || page.status === 503 || /<title>\s*Just a moment/i.test(pageBody)) {
      const mitigated = headerValue(page.headers, 'cf-mitigated');
      throw new Error(`Cloudflare bloque la requête (HTTP ${page.status}${mitigated ? `, ${mitigated}` : ''})`);
    }
  } catch (error) {
    attempts.push(`page: ${error?.message || error}`);
  }

  //Les deux interfaces déclarent leur action en htmx : `<a hx-get="…/download?t=…">`
  //(BZZHR actuel) ou `<button hx-post="/f/{id}/go">` (RFF historique).
  const htmxMatch = /hx-(get|post)="([^"]*(?:\/download|\/go)[^"]*)"/i.exec(pageBody);
  const htmxMethod = htmxMatch ? htmxMatch[1].toUpperCase() : '';
  const htmxPath = htmxMatch ? htmxMatch[2].replace(/&amp;/g, '&') : '';
  const htmlDirect = /["'](https?:\/\/[^"'\s]+\/(?:d|dl)\/[^"']+)["']/i.exec(pageBody)?.[1] || '';

  const finish = (directLink, referer) => ({
    directLink,
    filename: normalizeHosterFilename(directLink, {}),
    requestHeaders: {
      'User-Agent': HOSTER_USER_AGENT,
      'Referer': referer || shareUrl
    }
  });

  const fromResponse = (response, referer) => {
    const target = pickRedirectTarget(response);
    if (!target) return '';
    const link = buildAbsoluteUrl(baseUrl, target);
    return isUsableDirectLink(link, baseUrl) ? link : '';
  };

  const callAction = async (method, actionPath, label) => {
    const actionUrl = buildAbsoluteUrl(baseUrl, actionPath);
    try {
      const response = await requestRaw(actionUrl, {
        method,
        headers: {
          ...baseHeaders,
          ...(method === 'POST' ? { 'Content-Length': '0' } : {}),
          'hx-request': 'true',
          'hx-current-url': shareUrl,
          'Referer': shareUrl
        },
        timeoutMs: 15000
      });
      const link = fromResponse(response, shareUrl);
      if (link) return finish(link, shareUrl);
      attempts.push(`${label}: HTTP ${response.status} sans hx-redirect`);
      return null;
    } catch (error) {
      attempts.push(`${label}: ${error?.message || error}`);
      return null;
    }
  };

  // ── 1. Interface actuelle : GET /{id}/download?t=… (BZZHR) ─────────────
  if (htmxMethod === 'GET' && htmxPath) {
    const resolved = await callAction('GET', htmxPath, `GET ${htmxPath.split('?')[0]}`);
    if (resolved) return resolved;
  }

  // ── 2. Interface RFF : POST /f/{id}/go ─────────────────────────────────
  if (fileId) {
    const goPath = htmxMethod === 'POST' && htmxPath ? htmxPath : `/f/${encodeURIComponent(fileId)}/go`;
    const resolved = await callAction('POST', goPath, `POST ${goPath.split('?')[0]}`);
    if (resolved) return resolved;
  }

  // ── 3. Interface historique : GET/HEAD /download ───────────────────────
  for (const downloadPath of ['/download']) {
    for (const method of ['GET', 'HEAD']) {
      const resolved = await callAction(method, downloadPath, `${method} ${downloadPath}`);
      if (resolved) return resolved;
    }
  }

  // ── 4. Lien absolu déjà présent dans la page ───────────────────────────
  if (htmlDirect && isUsableDirectLink(htmlDirect, baseUrl)) {
    return finish(htmlDirect, shareUrl);
  }

  throw new Error(`No se pudo resolver la descarga (${attempts.join(' | ') || 'sin respuesta'})`);
}

module.exports = {
  detectDownloadProvider,
  downloadProviderLabel,
  resolveBuzzheavierDirectLink,
  isTorrentUrl,
  isBuzzheavierUrl,
  isBuzzheavierCdnUrl,
  isReallyFuckingFastUrl,
  isRootzUrl,
  isMegadbUrl,
  isAnkerGamesUrl,
  isCatboxUrl,
  isPixeldrainUrl,
  resolvePixeldrainDirectLink,
  extractHosterFileId,
  isDirectFileResponse,
  HOSTER_USER_AGENT,
  HOSTER_REFERER,
  BUZZHEAVIER_DOMAINS,
  BUZZHEAVIER_CDN_DOMAINS,
  REALLY_FAST_DOMAINS
};
