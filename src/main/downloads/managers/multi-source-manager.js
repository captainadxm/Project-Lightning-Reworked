'use strict';

// ═══════════════════════════════════════════════════════════════
// CONVERGENCE DES SOURCES — téléchargement multi-miroirs  ([design], module ajouté)
//
// Un même fichier (archive de jeu) est souvent publié sur plusieurs sources
// et plusieurs hébergeurs (GoFile, Buzzheavier, Really Fucking Fast, Rootz,
// MegaDB, AnkerGames). Chaque connexion est bridée par l'hébergeur : en
// découpant le fichier en tranches et en servant chaque tranche depuis un
// hébergeur différent, les débits s'additionnent (×3, ×4… au lieu de ×1).
//
// SÉCURITÉ DES OCTETS : on ne mélange jamais deux fichiers différents.
//   - avant de combiner : même taille totale (Content-Range) et mêmes
//     empreintes SHA-256 sur 3 fenêtres (début, milieu, fin) ;
//   - pendant : chaque octet écrit est haché, chaque écriture est contrôlée
//     (écriture partielle refusée), les tranches sont disjointes ;
//   - après : la couverture du fichier est recalculée (aucun trou, aucun
//     chevauchement), la taille sur disque est vérifiée, puis des fenêtres
//     tirées au hasard sont comparées aux autres miroirs. Un désaccord
//     persistant fait échouer le téléchargement au lieu de livrer un fichier
//     douteux ; la fenêtre concernée est d'abord retéléchargée.
//
// REPRISE : les plages réellement écrites (avec leur SHA-256) sont notées dans
// un point de contrôle `<fichier>.part.state.json` toutes les 2 s, après un
// fsync. Une interruption (pause, coupure) conserve donc l'acquis : à la
// reprise, seules les plages manquantes sont demandées. Si la taille, la
// découpe ou l'empreinte du fichier ne correspondent plus, le point de contrôle
// est ignoré et tout est retéléchargé — jamais de mélange entre deux versions.
//
// RÉSEAU : requêtes http/https natives (pas de fetch/undici). Avec plusieurs
// grosses réponses en parallèle, le parseur HTTP d'undici (Node/Electron) peut
// lever une assertion non interceptable quand le serveur ferme la connexion
// pendant une pause de flux — déjà observé en test réel. Les flux natifs ne
// présentent pas ce défaut.
//
// RÉPARTITION : les tranches sont fines et attribuées dynamiquement au miroir
// qui offre le meilleur débit mesuré (débit / connexions en cours). Les miroirs
// rapides absorbent donc la fin du fichier au lieu d'attendre les lents.
// ═══════════════════════════════════════════════════════════════

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');

const MIN_MULTI_SOURCE_SIZE = 32 * 1024 * 1024; // en dessous, la convergence n'apporte rien
const PROBE_TIMEOUT_MS = 20000;
const PROBE_SAMPLE_BYTES = 64 * 1024;
const MAX_PARALLEL_CONNECTIONS = 192;           // plafond global (RFF bride ~1 Mo/s par connexion : le débit vient du nombre)
const MAX_POOL_CONNECTIONS = 128;               // plafond par hébergeur ; les 429 (AIMD + plafond appris) fixent la vraie limite
const START_POOL_CONNECTIONS = 16;              // connexions ouvertes au départ sur chaque hébergeur
const SINGLE_SOURCE_START_CONNECTIONS = 32;     // un seul lien : l'hébergeur bride chaque connexion, on attaque à 32
const SINGLE_SOURCE_MAX_CONNECTIONS = 192;      // ... et on monte jusqu'au plafond global si l'hébergeur le tolère
const POOL_GROWTH_BYTES = 1 * 1024 * 1024;      // +1 connexion par hébergeur tous les 1 Mo livrés (2→1 pour accélérer la montée)
const POOL_SHRINK_FACTOR = 0.6;                 // 429/503 : on divise la voilure de l'hébergeur (AIMD)
const POOL_SHRINK_DEBOUNCE_MS = 2500;           // une rafale de 429 ne doit réduire qu'une fois
const POOL_CEILING_PROBE_MS = 60000;            // après un 429 : on ne retente au-dessus du plafond appris qu'une fois par minute
const POOL_MIN_TARGET = 4;                      // plancher : 1 connexion ne sert plus à rien
const POOL_MAX_STALL_BURSTS = 4;                // 4 paliers de suite sans un octet = hébergeur bloqué
const MAX_CHUNK_BYTES = 8 * 1024 * 1024;        // tranches courtes : la charge se rééquilibre vite entre miroirs
const MIN_CHUNK_BYTES = 4 * 1024 * 1024;
const TARGET_CHUNKS = 256;                      // tranches fines : un miroir lent ne peut immobiliser que 8 Mo par connexion
const CHUNK_RETRIES = 2;                        // réessais par tranche, sur un autre miroir
const IDLE_TIMEOUT_MS = 8000;                  // aucune donnée pendant 8 s une fois la réponse entamée -> miroir suivant
const CONNECT_TIMEOUT_MS = 30000;               // un hébergeur peut mettre longtemps à répondre avant le premier octet
const CHUNK_DEADLINE_MS = 180000;               // garde-fou : une tranche ne peut pas bloquer indéfiniment
//Une connexion lente ne doit pas immobiliser sa tranche : au-delà de ces
//seuils, le reste de la tranche est remis à la file pour une autre connexion.
const STALL_SPLIT_MS = 10000;                   // aucune donnée pendant 10 s
const SPLIT_AFTER_MS = 15000;                   // tranche entamée depuis 15 s…
const SPLIT_MIN_BYTES = 2 * 1024 * 1024;        // …avec plus de 2 Mo restants
const SPLIT_SLOW_BPS = 384 * 1024;              // …et moins de 384 Ko/s sur cette connexion
const PROGRESS_INTERVAL_MS = 500;
const MAX_REDIRECTS = 5;

// ── Reprise ────────────────────────────────────────────────────
const CHECKPOINT_VERSION = 2;
const CHECKPOINT_EXT = '.state.json';
const CHECKPOINT_INTERVAL_MS = 2000;            // fsync + état sur disque toutes les 2 s
const RESUME_VERIFY_SAMPLES = 8;                // plages recontrôlées à la reprise
const RESUME_VERIFY_BUDGET_BYTES = 4 * 1024 * 1024 * 1024; // au-delà, on cesse de revérifier (disque lent)

// ── Contre-vérification entre miroirs ──────────────────────────
const VERIFY_WINDOWS = 8;                       // fenêtres comparées en fin de téléchargement
const VERIFY_WINDOW_BYTES = 512 * 1024;         // taille d'une fenêtre
const VERIFY_MAX_SOURCES = 3;                   // miroirs interrogés par fenêtre

/**
 * Journal de diagnostic : la console est invisible dans l'app installée, donc on
 * écrit aussi dans userData/converge-debug.log (tronqué au-delà de 2 Mo).
 */
function debugLog(line) {
  try { console.log(line); } catch { /*ignore*/ }
  try {
    const { app } = require('electron');
    const file = path.join(app.getPath('userData'), 'converge-debug.log');
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 2 * 1024 * 1024) fs.unlinkSync(file);
    } catch { /*ignore*/ }
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch { /*ignore*/ }
}

const HTTP_AGENT = new http.Agent({ keepAlive: true, maxSockets: MAX_PARALLEL_CONNECTIONS + 4 });
const HTTPS_AGENT = new https.Agent({ keepAlive: true, maxSockets: MAX_PARALLEL_CONNECTIONS + 4 });

// ── Profils d'hébergeurs ───────────────────────────────────────
// Chaque hôte a son propre plafond par connexion et son propre seuil de 429.
// Retenir ce qui a réellement fonctionné évite de repartir de 16 connexions à
// chaque téléchargement et de repayer la phase de croissance (ou la rafale de
// 429 quand l'hôte est plus strict que prévu).
const HOST_PROFILE_FILE = 'converge-hosts.json';
const HOST_PROFILE_VERSION = 1;

function hostProfilePath() {
  try {
    const { app } = require('electron');
    return path.join(app.getPath('userData'), HOST_PROFILE_FILE);
  } catch {
    return '';
  }
}

function loadHostProfiles() {
  const file = hostProfilePath();
  if (!file) return {};
  try {
    const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!payload || payload.v !== HOST_PROFILE_VERSION || typeof payload.hosts !== 'object') return {};
    return payload.hosts || {};
  } catch {
    return {};
  }
}

function saveHostProfiles(hosts) {
  const file = hostProfilePath();
  if (!file) return;
  try {
    fs.writeFileSync(file, JSON.stringify({ v: HOST_PROFILE_VERSION, hosts }, null, 1));
  } catch { /*ignore*/ }
}

/** Cible de départ conseillée par l'historique (0 = aucune donnée). */
function learnedTarget(profile, cap) {
  const target = Number(profile?.target) || 0;
  if (!Number.isFinite(target) || target <= 0) return 0;
  return Math.min(cap, Math.max(POOL_MIN_TARGET, Math.round(target)));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function abortError(reason) {
  const err = new Error(reason || 'aborted');
  err.name = 'AbortError';
  err.abortReason = reason || 'aborted';
  return err;
}

function parseContentRange(value) {
  if (!value) return null;
  const match = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(String(value));
  if (!match) return null;
  return {
    start: Number(match[1]),
    end: Number(match[2]),
    total: match[3] === '*' ? 0 : Number(match[3])
  };
}

function parseContentDisposition(value) {
  if (!value) return '';
  const text = String(value);

  let match = text.match(/filename\*\s*=\s*([^;]+)/i);
  if (match?.[1]) {
    let encoded = match[1].trim().replace(/^"(.*)"$/, '$1');
    const utf8 = encoded.match(/^[^']*''(.+)$/);
    if (utf8?.[1]) encoded = utf8[1];
    try {
      return decodeURIComponent(encoded);
    } catch {
      return encoded;
    }
  }

  match = text.match(/filename\s*=\s*([^;]+)/i);
  if (match?.[1]) return match[1].trim().replace(/^"(.*)"$/, '$1');
  return '';
}

function sourceHeaders(source) {
  return { ...(source?.requestHeaders || {}) };
}

function displayLabel(source) {
  return String(source?.label || source?.provider || 'source');
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

// ───────────────────────────────────────────────────────────────
// 0. Réseau natif : requête + redirections, sans undici
// ───────────────────────────────────────────────────────────────

function openRequest(targetUrl, { method = 'GET', headers = {}, timeoutMs = CONNECT_TIMEOUT_MS, signal } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (error) {
      reject(error);
      return;
    }

    const isHttp = parsed.protocol === 'http:';
    const transport = isHttp ? http : https;

    const request = transport.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || undefined,
      path: `${parsed.pathname}${parsed.search}`,
      method,
      headers,
      agent: isHttp ? HTTP_AGENT : HTTPS_AGENT
    }, (response) => resolve({ request, response, url: targetUrl }));

    request.setTimeout(timeoutMs, () => request.destroy(new Error('expiration de la connexion')));
    request.on('error', reject);
    if (signal) {
      if (signal.aborted) request.destroy(abortError('aborted'));
      else signal.addEventListener('abort', () => request.destroy(abortError('aborted')), { once: true });
    }
    request.end();
  });
}

async function openFollowingRedirects(targetUrl, options = {}, redirects = MAX_REDIRECTS) {
  const opened = await openRequest(targetUrl, options);
  const status = opened.response.statusCode || 0;
  const location = opened.response.headers.location;

  if (location && [301, 302, 303, 307, 308].includes(status) && redirects > 0) {
    opened.response.on('error', () => undefined);
    opened.response.resume();
    const nextUrl = new URL(location, targetUrl).toString();
    const nextMethod = status === 303 ? 'GET' : (options.method || 'GET');
    return openFollowingRedirects(nextUrl, { ...options, method: nextMethod }, redirects - 1);
  }

  return { ...opened, status, finalUrl: targetUrl };
}

/** URL finale (après redirections) : évite de repayer la chaîne de redirections à chaque tranche. */
function connectUrl(source) {
  return source.finalUrl || source.directLink;
}

function readAll(response, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    response.on('data', (chunk) => {
      total += chunk.length;
      if (total <= maxBytes) chunks.push(chunk);
    });
    response.on('end', () => resolve(Buffer.concat(chunks)));
    response.on('error', reject);
  });
}

function discard(response) {
  response.on('error', () => undefined);
  try { response.destroy(); } catch { /*ignore*/ }
}

// ───────────────────────────────────────────────────────────────
// 1. Sonde : taille totale + support des requêtes Range
// ───────────────────────────────────────────────────────────────

async function probeSourceWithRetry(source) {
  try {
    return await probeSource(source);
  } catch (error) {
    debugLog(`[converge] ${displayLabel(source)} : sonde en échec (${error?.message || error}), nouvel essai`);
    await sleep(2500);
    return probeSource(source);
  }
}

async function sampleFingerprintWithRetry(source, totalLength) {
  try {
    return await sampleFingerprint(source, totalLength);
  } catch (error) {
    await sleep(2000);
    return sampleFingerprint(source, totalLength);
  }
}

async function probeSource(source) {
  const opened = await openFollowingRedirects(source.directLink, {
    headers: { ...sourceHeaders(source), Range: 'bytes=0-0' },
    timeoutMs: PROBE_TIMEOUT_MS
  });
  const { response, status } = opened;

  const disposition = parseContentDisposition(response.headers['content-disposition']);
  const contentType = String(response.headers['content-type'] || '').split(';')[0].trim();

  if (status === 206) {
    await readAll(response, 4096);
    const range = parseContentRange(response.headers['content-range']);
    const total = range?.total || 0;
    if (!total) throw new Error('Content-Range sans taille totale');
    return {
      ...source,
      status,
      totalLength: total,
      supportsRanges: true,
      finalUrl: opened.finalUrl || source.directLink,
      filename: disposition || source.filename || '',
      contentType
    };
  }

  const total = Number(response.headers['content-length']) || 0;
  discard(response);
  if (status !== 200) throw new Error(`HTTP ${status}`);
  // 200 sur une requête Range = serveur qui ignore les plages : inutilisable ici.
  return {
    ...source,
    status,
    totalLength: total,
    supportsRanges: false,
    filename: disposition || source.filename || '',
    contentType
  };
}

// ───────────────────────────────────────────────────────────────
// 2. Empreinte d'échantillons : preuve que les miroirs servent le même fichier
// ───────────────────────────────────────────────────────────────

async function fetchSpan(source, start, end) {
  const opened = await openFollowingRedirects(connectUrl(source), {
    headers: { ...sourceHeaders(source), Range: `bytes=${start}-${end}` },
    timeoutMs: PROBE_TIMEOUT_MS
  });
  const { response, status } = opened;

  if (status !== 206) {
    discard(response);
    throw new Error(`échantillon HTTP ${status}`);
  }

  const buffer = await readAll(response, end - start + 1 + 4096);
  if (buffer.length !== (end - start + 1)) throw new Error('échantillon incomplet');
  return buffer;
}

async function fetchSpanHash(source, start, end) {
  return sha256(await fetchSpan(source, start, end));
}

async function sampleFingerprint(source, totalLength) {
  const size = Math.min(PROBE_SAMPLE_BYTES, Math.max(4096, Math.floor(totalLength / 16)));
  const middleStart = Math.max(0, Math.floor(totalLength / 2) - Math.floor(size / 2));
  const spans = [
    [0, size - 1],
    [middleStart, Math.min(totalLength - 1, middleStart + size - 1)],
    [Math.max(0, totalLength - size), totalLength - 1]
  ];
  const hashes = await Promise.all(spans.map(([start, end]) => fetchSpanHash(source, start, end)));
  return hashes.join(':');
}

// ───────────────────────────────────────────────────────────────
// 3. Plan : quels miroirs peuvent collaborer sur CE fichier ?
// ───────────────────────────────────────────────────────────────

/**
 * @param {{entries: Array<{directLink:string, requestHeaders?:object, provider?:string, label?:string}>}} params
 * @returns {Promise<null | {totalLength:number, filename:string, contentType:string, fingerprint:string, sources:object[]}>}
 */
async function planConvergedDownload({ entries = [], duplicateSingle = false } = {}) {
  const list = (entries || []).filter((entry) => entry && entry.directLink);
  if (!list.length) return null;
  if (list.length < 2 && !duplicateSingle) return null;

  const probes = (await Promise.allSettled(list.map((entry) => probeSourceWithRetry(entry))))
    .map((result, index) => {
      if (result.status === 'fulfilled') return result.value;
      console.warn(`[converge] ${displayLabel(list[index])} : sonde impossible —`, result.reason?.message || result.reason);
      return null;
    })
    .filter(Boolean);

  for (const probe of probes) {
    debugLog(`[converge] sonde ${displayLabel(probe)} : HTTP ${probe.status || '?'} · ${probe.totalLength} o · ` +
      `ranges ${probe.supportsRanges ? 'oui' : 'non'} · ${String(probe.finalUrl || probe.directLink).slice(0, 90)}`);
  }

  const primary = probes.find((probe) => probe.supportsRanges && probe.totalLength >= MIN_MULTI_SOURCE_SIZE);
  if (!primary) {
    debugLog('[converge] aucune source exploitable en tranches (taille/plages)');
    return null;
  }

  const sameSize = probes.filter((probe) => (
    probe.supportsRanges
    && probe.totalLength === primary.totalLength
    && probe.directLink !== primary.directLink
  ));
  for (const probe of probes) {
    if (probe === primary || sameSize.includes(probe)) continue;
    debugLog(`[converge] ${displayLabel(probe)} écarté : ${probe.supportsRanges ? 'taille différente' : 'pas de support des plages'} ` +
      `(${probe.totalLength} o contre ${primary.totalLength} o)`);
  }
  if (!sameSize.length) {
    //Aucun miroir jumeau : si l'utilisateur a demandé le mode multi-source, on
    //découpe quand même le fichier sur plusieurs connexions de la même source.
    if (!duplicateSingle || !primary.supportsRanges) return null;
    //Un seul fichier exploitable : inutile de dupliquer la même entrée (le
    //nombre de connexions est régulé par hébergeur dans downloadFromConvergedSources).
    let singleFingerprint = '';
    try {
      singleFingerprint = await sampleFingerprintWithRetry(primary, primary.totalLength);
    } catch { /*empreinte facultative pour un miroir unique */ }
    return {
      totalLength: primary.totalLength,
      filename: primary.filename || '',
      contentType: primary.contentType || '',
      fingerprint: singleFingerprint,
      sources: [primary]
    };
  }

  let primaryFingerprint;
  try {
    primaryFingerprint = await sampleFingerprintWithRetry(primary, primary.totalLength);
  } catch (error) {
    console.warn('[converge] empreinte de la source principale impossible —', error?.message || error);
    return null;
  }

  const verdicts = await Promise.allSettled(
    sameSize.map((probe) => sampleFingerprintWithRetry(probe, probe.totalLength))
  );

  const verified = [];
  verdicts.forEach((verdict, index) => {
    const candidate = sameSize[index];
    if (verdict.status === 'fulfilled' && verdict.value === primaryFingerprint) {
      verified.push(candidate);
      return;
    }
    const reason = verdict.status === 'rejected'
      ? (verdict.reason?.message || verdict.reason)
      : 'contenu différent';
    console.warn(`[converge] ${displayLabel(candidate)} écarté (${reason})`);
  });

  debugLog(`[converge] plan : ${1 + verified.length}/${probes.length} miroirs utilisables — ` +
    `principal ${displayLabel(primary)}, jumeaux ${verified.map((source) => displayLabel(source)).join(', ') || 'aucun'}`);

  if (!verified.length) return null;

  return {
    totalLength: primary.totalLength,
    filename: primary.filename || verified.find((source) => source.filename)?.filename || '',
    contentType: primary.contentType || '',
    fingerprint: primaryFingerprint,
    sources: [primary, ...verified]
  };
}

// ───────────────────────────────────────────────────────────────
// 4. Reprise : point de contrôle des plages déjà écrites
// ───────────────────────────────────────────────────────────────

function checkpointPath(tempPath) {
  return `${tempPath}${CHECKPOINT_EXT}`;
}

async function readRange(fileHandle, start, end) {
  const length = end - start + 1;
  const buffer = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const { bytesRead } = await fileHandle.read(buffer, read, length - read, start + read);
    if (!bytesRead) throw new Error(`lecture incomplète à l'offset ${start + read}`);
    read += bytesRead;
  }
  return buffer;
}

function isValidRangeEntry(entry, totalLength) {
  if (!Array.isArray(entry) || entry.length !== 3) return false;
  const start = Number(entry[0]);
  const end = Number(entry[1]);
  const hash = String(entry[2] || '');
  return Number.isInteger(start) && Number.isInteger(end)
    && start >= 0 && end >= start && end < totalLength
    && /^[0-9a-f]{64}$/.test(hash);
}

/**
 * Charge le point de contrôle et ne garde que les plages réellement présentes
 * sur le disque. Quelques plages sont revérifiées (SHA-256) : un fichier
 * tronqué ou remplacé par un autre est détecté avant de reprendre.
 */
async function loadCheckpoint({ tempPath, totalLength, fingerprint }) {
  const file = checkpointPath(tempPath);
  if (!fs.existsSync(file) || !fs.existsSync(tempPath)) return null;

  let payload;
  try {
    payload = JSON.parse(await fs.promises.readFile(file, 'utf8'));
  } catch {
    return null;
  }

  if (!payload || payload.v !== CHECKPOINT_VERSION) return null;
  if (Number(payload.totalLength) !== Number(totalLength)) return null;
  //Empreinte du plan : deux fichiers de même taille mais de contenu différent
  //ne doivent jamais partager le même .part.
  if (fingerprint && payload.fingerprint && payload.fingerprint !== fingerprint) return null;

  const stat = await fs.promises.stat(tempPath).catch(() => null);
  if (!stat || !stat.isFile()) return null;

  const ranges = (Array.isArray(payload.ranges) ? payload.ranges : [])
    .filter((entry) => isValidRangeEntry(entry, totalLength))
    .map(([start, end, hash]) => ({ start, end, hash }))
    .filter((range) => range.end < stat.size);

  if (!ranges.length) return null;

  let fileHandle = null;
  try {
    fileHandle = await fs.promises.open(tempPath, 'r');
    const samples = [];
    const step = Math.max(1, Math.floor(ranges.length / RESUME_VERIFY_SAMPLES));
    let budget = RESUME_VERIFY_BUDGET_BYTES;
    for (let i = 0; i < ranges.length && samples.length < RESUME_VERIFY_SAMPLES; i += step) {
      samples.push(i);
    }
    if (!samples.includes(ranges.length - 1)) samples.push(ranges.length - 1);

    const bad = new Set();
    for (const index of samples) {
      const range = ranges[index];
      const size = range.end - range.start + 1;
      if (size > budget) continue;
      budget -= size;
      const buffer = await readRange(fileHandle, range.start, range.end);
      if (sha256(buffer) !== range.hash) bad.add(index);
    }

    //Deux plages fausses = le fichier n'est pas celui du point de contrôle.
    if (bad.size >= 2) {
      debugLog(`[converge] reprise abandonnée : ${bad.size} plages revérifiées ne correspondent pas`);
      return null;
    }
    for (const index of [...bad].sort((a, b) => b - a)) ranges.splice(index, 1);
  } catch (error) {
    debugLog(`[converge] reprise abandonnée (${error?.message || error})`);
    return null;
  } finally {
    await fileHandle?.close().catch(() => undefined);
  }

  //[correctif 99 %] plages qui se chevauchent (tranche cédée pendant une écriture) : on compte l'union.
  const bytes = coveredBytes(ranges);
  debugLog(`[converge] reprise : ${ranges.length} plages déjà écrites (${(bytes / 1048576).toFixed(1)} Mo)`);
  return { ranges, bytes };
}

async function saveCheckpoint({ fileHandle, tempPath, totalLength, fingerprint, ranges }) {
  try {
    await fileHandle?.datasync?.().catch(() => undefined);
    const payload = JSON.stringify({
      v: CHECKPOINT_VERSION,
      totalLength,
      fingerprint: fingerprint || '',
      ranges: ranges.map((range) => [range.start, range.end, range.hash])
    });
    const file = checkpointPath(tempPath);
    await fs.promises.writeFile(`${file}.tmp`, payload, 'utf8');
    await fs.promises.rename(`${file}.tmp`, file);
    return true;
  } catch (error) {
    debugLog(`[converge] point de contrôle non écrit (${error?.message || error})`);
    return false;
  }
}

async function removeCheckpoint(tempPath) {
  try { await fs.promises.unlink(checkpointPath(tempPath)); } catch { /*ignore*/ }
}

/** Parties du fichier encore absentes, découpées en tranches. */
function pendingRangesFrom(completedRanges, totalLength, chunkSize) {
  const sorted = [...completedRanges].sort((a, b) => a.start - b.start);
  const gaps = [];
  let cursor = 0;
  for (const range of sorted) {
    if (range.start > cursor) gaps.push([cursor, range.start - 1]);
    cursor = Math.max(cursor, range.end + 1);
  }
  if (cursor < totalLength) gaps.push([cursor, totalLength - 1]);

  const pending = [];
  for (const [gapStart, gapEnd] of gaps) {
    for (let start = gapStart; start <= gapEnd; start += chunkSize) {
      pending.push({ start, end: Math.min(gapEnd, start + chunkSize - 1) });
    }
  }
  return pending;
}

function coveredBytes(ranges) {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  let total = 0;
  let cursor = 0;
  for (const range of sorted) {
    const start = Math.max(range.start, cursor);
    if (range.end >= start) total += range.end - start + 1;
    cursor = Math.max(cursor, range.end + 1);
  }
  return total;
}

// ───────────────────────────────────────────────────────────────
// 5. Contre-vérification : les miroirs servent-ils les mêmes octets ?
// ───────────────────────────────────────────────────────────────

/**
 * Compare des fenêtres tirées au hasard avec les autres miroirs. Une fenêtre
 * discordante est d'abord retéléchargée ; si le désaccord persiste, le
 * téléchargement échoue : mieux vaut signaler que livrer un fichier douteux.
 */
async function verifyCompletedFile({
  fileHandle,
  sources,
  totalLength,
  chunkSize,
  onRepair
}) {
  if (!Array.isArray(sources) || sources.length < 2 || totalLength <= 0) {
    return { checked: 0, repaired: 0, ok: true };
  }

  const totalChunks = Math.max(1, Math.ceil(totalLength / chunkSize));
  const count = Math.min(VERIFY_WINDOWS, totalChunks);
  const windows = [];
  for (let i = 0; i < count; i += 1) {
    const index = Math.min(totalChunks - 1, Math.floor(((i + 0.5) * totalChunks) / count));
    const start = index * chunkSize;
    const end = Math.min(totalLength - 1, start + VERIFY_WINDOW_BYTES - 1);
    windows.push({ start, end });
  }

  const candidates = sources.slice(0, VERIFY_MAX_SOURCES);
  let repaired = 0;
  let unconfirmed = 0;

  const probeWindow = async (window) => {
    const local = sha256(await readRange(fileHandle, window.start, window.end));
    const results = await Promise.allSettled(
      candidates.map((source) => fetchSpanHash(source, window.start, window.end))
    );
    //On garde la correspondance miroir -> empreinte : un résultat en échec ne
    //doit pas décaler l'index des miroirs suivants.
    const seen = [];
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') seen.push({ source: candidates[index], hash: result.value });
    });
    return { local, seen };
  };

  /**
   * Empreinte majoritaire. `agreeCount` compte les miroirs qui la servent ;
   * `consensus` vaut null quand plusieurs empreintes sont à égalité — dans ce
   * cas aucun miroir ne peut être désigné comme la référence.
   */
  const summarize = (seen) => {
    const counts = new Map();
    for (const entry of seen) counts.set(entry.hash, (counts.get(entry.hash) || 0) + 1);
    const max = Math.max(0, ...counts.values());
    const top = [...counts.entries()].filter(([, count]) => count === max);
    return {
      agreeCount: top.length === 1 ? max : 0,
      consensus: top.length === 1 ? top[0][0] : null,
      versions: counts.size
    };
  };

  for (const window of windows) {
    let probe = await probeWindow(window);
    let tally = summarize(probe.seen);
    //Valide seulement si une majorité (au moins deux miroirs) confirme le disque :
    //un miroir seul peut reproduire ses propres octets corrompus.
    if (tally.consensus && tally.agreeCount >= 2 && probe.local === tally.consensus) continue;

    //Un échantillon peut aussi être corrompu par un incident réseau : on redemande.
    probe = await probeWindow(window);
    tally = summarize(probe.seen);
    if (tally.consensus && tally.agreeCount >= 2 && probe.local === tally.consensus) continue;

    if (tally.consensus && probe.local === tally.consensus) {
      //Un seul miroir confirme cette fenêtre : pas de majorité possible, mais
      //personne ne la contredit. On garde et on le signale.
      unconfirmed += 1;
      debugLog(`[converge] fenêtre ${window.start}-${window.end} : confirmée par un seul miroir`);
      continue;
    }

    if (tally.consensus && tally.agreeCount >= 2) {
      //Les miroirs s'accordent sur une autre version que le disque :
      //la fenêtre locale est fausse, on la remplace par celle de la majorité.
      const { source } = probe.seen.find((entry) => entry.hash === tally.consensus);
      try {
        await onRepair({ source, start: window.start, end: window.end });
        const repairedHash = sha256(await readRange(fileHandle, window.start, window.end));
        if (repairedHash === tally.consensus) {
          repaired += 1;
          debugLog(`[converge] fenêtre ${window.start}-${window.end} retéléchargée depuis ${displayLabel(source)}`);
          continue;
        }
      } catch (error) {
        debugLog(`[converge] réparation ${window.start}-${window.end} impossible (${error?.message || error})`);
      }
    }

    throw new Error(
      `Sources incohérentes sur les octets ${window.start}-${window.end} : ` +
      `${tally.versions} version(s) différentes servies par les miroirs`
    );
  }

  debugLog(`[converge] contre-vérification : ${windows.length} fenêtres contrôlées, ` +
    `${repaired} réparée(s), ${unconfirmed} confirmée(s) par un seul miroir`);
  return { checked: windows.length, repaired, unconfirmed, ok: true };
}

// ───────────────────────────────────────────────────────────────
// 6. Téléchargement : tranches réparties sur les miroirs
// ───────────────────────────────────────────────────────────────

/**
 * Télécharge le fichier en tranches disjointes, chaque tranche servie par le
 * miroir le plus rapide disponible, et écrit chaque tranche à son offset exact.
 * Une tranche interrompue est reprise par un autre miroir.
 *
 * Concurrence régulée par hébergeur (AIMD) : le nombre de connexions monte de
 * +1 tous les 2 Mo livrés et redescend (x0,6) dès qu'un 429/503 arrive. C'est ce
 * qui évite de saturer GoFile/Buzzheavier - cause de l'oscillation 6-16 Mo/s -
 * tout en gardant autant de tuyaux que l'hébergeur en tolère.
 *
 * @param {object} params
 * @param {object[]} params.sources        miroirs validés (planConvergedDownload)
 * @param {boolean} [params.allowSingle]   accepte une source unique (multi-source forcé sur un seul lien)
 * @param {number} params.totalLength      taille totale du fichier
 * @param {string} params.tempPath         fichier .part à écrire
 * @param {string} [params.fingerprint]    empreinte du plan (identité du .part)
 * @param {string} params.downloadId       identifiant de la progression
 * @param {AbortSignal} [params.signal]    annulation (pause/stop)
 * @param {() => string} [params.shouldAbort] renvoie la raison d'abandon, ou ''
 * @param {boolean} [params.resume]        reprendre un .part existant (défaut : oui)
 * @param {(progress:{received:number, speedBps:number}) => void} [params.onProgress]
 * @returns {Promise<{received:number, sourceCount:number, bytesBySource:object, resumedBytes:number, repairedWindows:number, checkedWindows:number}>}
 */
function hostKey(source) {
  try {
    const host = new URL(connectUrl(source)).host;
    if (host) return host;
  } catch { /*ignore*/ }
  return displayLabel(source);
}

async function downloadFromConvergedSources({
  sources = [],
  totalLength,
  tempPath,
  fingerprint = '',
  downloadId,
  signal,
  shouldAbort,
  onProgress,
  allowSingle = false,
  resume = true,
  initialTargets = []
}) {
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new Error('Convergence impossible : aucune source');
  }
  if (sources.length < 2 && !allowSingle) {
    throw new Error('Convergence impossible : moins de deux miroirs');
  }
  if (!totalLength || totalLength <= 0) {
    throw new Error('Convergence impossible : taille du fichier inconnue');
  }

  const chunkSize = Math.min(
    MAX_CHUNK_BYTES,
    Math.max(MIN_CHUNK_BYTES, Math.ceil(totalLength / TARGET_CHUNKS))
  );
  const totalChunks = Math.ceil(totalLength / chunkSize);
  const singleHost = sources.length === 1;
  const hostProfiles = loadHostProfiles();

  const resumed = resume ? await loadCheckpoint({ tempPath, totalLength, fingerprint }) : null;
  const completedRanges = resumed ? [...resumed.ranges] : [];

  const workerCount = Math.min(MAX_PARALLEL_CONNECTIONS, Math.max(1, totalChunks));

  //Un "pool" par hébergeur : plusieurs liens du même hôte partagent le même
  //budget de connexions, sinon on multiplie les 429 sans gagner de débit.
  const pools = new Map();
  const poolFor = (source, index) => {
    const key = hostKey(source);
    let pool = pools.get(key);
    if (!pool) {
      const cap = singleHost ? SINGLE_SOURCE_MAX_CONNECTIONS : MAX_POOL_CONNECTIONS;
      const start = singleHost ? SINGLE_SOURCE_START_CONNECTIONS : START_POOL_CONNECTIONS;
      //Trois indications se complètent : un plancher agressif, ce que
      //l'hébergeur a réellement accepté la dernière fois, et la mesure de débit
      //faite juste avant ce téléchargement.
      const hint = learnedTarget(hostProfiles[key], cap);
      const measured = Number(initialTargets[index]) || 0;
      const target = Math.min(cap, Math.max(start, hint, measured));
      pool = {
        key,
        target,
        cap,
        label: displayLabel(source),
        inflight: 0,
        growBytes: 0,
        cooldownUntil: 0,
        bytes: 0,
        stallBursts: 0
      };
      if (hint || measured) {
        debugLog(`[converge] ${pool.label} : départ à ${target} connexions ` +
          `(historique ${hint || '—'}, mesure ${measured || '—'}, plafond ${cap})`);
      }
      pools.set(key, pool);
    }
    return pool;
  };

  const states = sources.map((source, index) => ({
    source,
    label: displayLabel(source),
    pool: poolFor(source, index),
    inflight: 0,
    throughput: 0,
    bytes: 0,
    failures: 0,
    dead: false,
    cooldownUntil: 0
  }));

  const fileExists = fs.existsSync(tempPath);
  //'w+' : tronquer puis écrire ET relire (la contre-vérification relit le
  //fichier ; un descripteur ouvert en écriture seule refuserait la lecture).
  const fileHandle = await fs.promises.open(tempPath, resumed && fileExists ? 'r+' : 'w+');
  const downloadStartedAt = Date.now();

  let received = resumed?.bytes || 0;
  const pending = pendingRangesFrom(completedRanges, totalLength, chunkSize);
  let releasedRanges = 0;
  let lastEmit = Date.now();
  let totalInflight = 0;
  const bytesBySource = {};
  let retryCount = 0;
  let throttleCount = 0;
  const requestsBySource = {};
  let checkpointing = false;
  let finished = false;

  const abortReason = () => (typeof shouldAbort === 'function' ? String(shouldAbort() || '') : '');
  const checkAborted = () => {
    const reason = abortReason() || (signal?.aborted ? 'aborted' : '');
    if (reason) throw abortError(reason);
  };

  //Moyenne glissante sur 5 s : un débit instantané oscille de 0 au pic et rend
  //l'affichage (et l'estimation de temps restant) illisible.
  const speedWindow = [];
  const emit = (force = false) => {
    const now = Date.now();
    if (!force && (now - lastEmit) < PROGRESS_INTERVAL_MS) return;
    speedWindow.push({ t: now, bytes: received });
    while (speedWindow.length > 2 && (now - speedWindow[0].t) > 5000) speedWindow.shift();
    const oldest = speedWindow[0];
    const span = (now - oldest.t) / 1000;
    const speed = span > 0 ? (received - oldest.bytes) / span : 0;
    lastEmit = now;
    if (typeof onProgress === 'function') {
      onProgress({
        received,
        speedBps: speed,
        //Connexions réellement ouvertes à cet instant (et objectif par hébergeur).
        connections: totalInflight,
        targets: [...pools.values()].map((pool) => `${pool.key}:${pool.target}`)
      });
    }
  };

  /**
   * Emplacement libre = hébergeur sous son objectif de connexions et plafond
   * global non atteint. Entre eux, on prend le meilleur débit par connexion :
   * un miroir lent ne retient plus la file d'attente.
   */
  function pickState(cursor) {
    if (totalInflight >= MAX_PARALLEL_CONNECTIONS) return null;
    const now = Date.now();
    let best = null;
    let bestScore = -1;
    for (let i = 0; i < states.length; i += 1) {
      const candidate = states[(cursor + i) % states.length];
      if (candidate.dead || candidate.cooldownUntil > now) continue;
      const pool = candidate.pool;
      if (pool.disabled || pool.cooldownUntil > now) continue;
      const headroom = pool.target - pool.inflight;
      if (headroom <= 0) continue;
      const perConnection = candidate.throughput > 0 ? candidate.throughput : 1;
      const score = (perConnection * headroom) / (candidate.inflight + 1);
      if (score > bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
    return best;
  }

  //Plafond appris : sans lui, la cible remonte à la limite en quelques
  //secondes, reprend un 429, redescend... (3 000 refus observés sur GoFile en
  //15 min). On s'installe juste sous la limite et on ne la resonde qu'une fois
  //par minute sans refus.
  function growPool(pool, bytes) {
    const now = Date.now();
    if (pool.ceiling && (now - (pool.lastShrinkAt || 0)) > POOL_CEILING_PROBE_MS
      && (now - (pool.ceilingProbeAt || 0)) > POOL_CEILING_PROBE_MS) {
      pool.ceilingProbeAt = now;
      pool.ceiling = Math.min(pool.cap, pool.ceiling + 1);
    }
    const limit = Math.min(pool.cap, pool.ceiling || pool.cap);
    if (pool.target >= limit) return;
    pool.growBytes += bytes;
    while (pool.growBytes >= POOL_GROWTH_BYTES && pool.target < limit) {
      pool.growBytes -= POOL_GROWTH_BYTES;
      pool.target += 1;
    }
    if (pool.target >= limit) pool.growBytes = 0;
  }

  function shrinkPool(pool, cooldownMs, status) {
    const now = Date.now();
    pool.growBytes = 0;
    pool.cooldownUntil = Math.max(pool.cooldownUntil, now + cooldownMs);

    //Un hébergeur qui limite renvoie plusieurs 429 dans la même milliseconde :
    //une seule réduction par rafale, sinon la cible s'effondre (19 -> 1 en 5 ms
    //observé en conditions réelles).
    if ((now - (pool.lastShrinkAt || 0)) < POOL_SHRINK_DEBOUNCE_MS) return;
    pool.lastShrinkAt = now;

    //Des paliers successifs sans le moindre octet livré = l'hébergeur ne répond
    //plus que par des 429 : on l'écarte au lieu de le laisser tourner à vide.
    pool.stallBursts = pool.bytes > (pool.lastShrinkBytes || 0) ? 0 : pool.stallBursts + 1;
    pool.lastShrinkBytes = pool.bytes;
    //Un hébergeur qui ne livre plus rien est écarté — mais jamais le dernier :
    //sur une source unique, une coupure passagère de 10 s ne doit pas tuer un
    //téléchargement de 100 Go. On espace alors les tentatives (3, 6, 12… s) et
    //on laisse le délai de tranche (3 min) servir de garde-fou.
    const usablePools = [...pools.values()].filter((candidate) => !candidate.disabled);
    if (usablePools.length > 1 && pool.stallBursts >= POOL_MAX_STALL_BURSTS) {
      pool.disabled = true;
    } else if (!pool.disabled && usablePools.length <= 1 && pool.stallBursts > 0) {
      const backoff = Math.min(30000, 3000 * (2 ** (pool.stallBursts - 1)));
      pool.cooldownUntil = Math.max(pool.cooldownUntil, now + backoff);
      debugLog(`[converge] ${pool.label} : source unique, silence prolongé — ` +
        `nouvelle tentative dans ${Math.round(backoff / 1000)} s (palier ${pool.stallBursts})`);
    }

    const before = pool.target;
    pool.target = Math.max(POOL_MIN_TARGET, Math.floor(pool.target * POOL_SHRINK_FACTOR));
    //La limite de l'hébergeur est sous `before` : on retient un plafond juste en dessous.
    pool.ceiling = Math.max(POOL_MIN_TARGET, Math.min(pool.ceiling || before, Math.floor(before * 0.85)));
    if (pool.target !== before) {
      debugLog(`[converge] ${pool.label} : ${status} — l'hébergeur refuse plus de connexions ` +
        `(cible ${before} -> ${pool.target}, palier ${pool.stallBursts})`);
    }
    if (pool.disabled) {
      debugLog(`[converge] ${pool.label} : limite persistante, hébergeur écarté ` +
        `(${pool.stallBursts} paliers sans octet)`);
    }
  }

  async function downloadChunk({ start, end, workerIndex }) {
    let offset = start;
    let attempt = 0;
    let cursor = workerIndex;
    const chunkDeadline = Date.now() + CHUNK_DEADLINE_MS;

    while (offset <= end) {
      checkAborted();
      if (Date.now() > chunkDeadline) {
        throw new Error(`Tranche ${start}-${end} : délai dépassé`);
      }

      const picked = pickState(cursor);
      if (!picked) {
        if (states.every((state) => state.dead || state.pool.disabled)) {
          throw new Error('Tous les miroirs ont échoué');
        }
        await sleep(80); // tous les hébergeurs sont à leur plafond (ou en pause après 429)
        continue;
      }

      cursor = states.indexOf(picked) + 1;
      const pool = picked.pool;
      picked.inflight += 1;
      pool.inflight += 1;
      totalInflight += 1;
      requestsBySource[picked.label] = (requestsBySource[picked.label] || 0) + 1;
      const requestStart = Date.now();
      const requestStartOffset = offset;

      //Écriture par blocs de 1 Mo : des milliers d'écritures de 64 Ko saturent le
      //threadpool de Node et plafonnent le débit bien avant le réseau.
      const FLUSH_BYTES = 1024 * 1024;
      let writtenOffset = offset;
      let pendingBuffers = [];
      let pendingBytes = 0;
      //Chaque octet réellement écrit est haché : la reprise ne se fie pas au
      //compteur, elle se fie à ce qui est sur le disque.
      const hasher = crypto.createHash('sha256');
      let recorded = false;

      const flush = async () => {
        if (!pendingBytes) return;
        const buffer = pendingBuffers.length === 1 ? pendingBuffers[0] : Buffer.concat(pendingBuffers, pendingBytes);
        let written = 0;
        while (written < buffer.length) {
          const { bytesWritten } = await fileHandle.write(
            buffer,
            written,
            buffer.length - written,
            writtenOffset + written
          );
          if (!bytesWritten) throw new Error('écriture disque incomplète');
          written += bytesWritten;
        }
        hasher.update(buffer);
        writtenOffset += buffer.length;
        received += buffer.length;
        picked.bytes += buffer.length;
        pool.bytes += buffer.length;
        bytesBySource[picked.label] = (bytesBySource[picked.label] || 0) + buffer.length;
        pendingBuffers = [];
        pendingBytes = 0;
        emit();
      };

      const recordProgress = () => {
        if (recorded) return;
        if (writtenOffset <= requestStartOffset) return;
        recorded = true;
        completedRanges.push({
          start: requestStartOffset,
          end: writtenOffset - 1,
          hash: hasher.digest('hex')
        });
      };

      let inFlightRequest = null;
      let released = false;
      let lastDataAt = Date.now();
      const splitTimer = setInterval(() => {
        if (released || offset > end) return;
        const remaining = end - writtenOffset + 1;
        if (remaining <= 0) return;
        const quiet = Date.now() - lastDataAt;
        const elapsed = Date.now() - requestStart;
        const speed = (writtenOffset - requestStartOffset) / Math.max(0.001, elapsed / 1000);
        const stuck = quiet > STALL_SPLIT_MS;
        const tooSlow = elapsed > SPLIT_AFTER_MS && remaining > SPLIT_MIN_BYTES && speed < SPLIT_SLOW_BPS;
        if (!stuck && !tooSlow) return;

        released = true;
        releasedRanges += 1;
        //Seul le reste est remis en file : les octets déjà écrits ne sont pas redemandés.
        if (writtenOffset <= end) pending.push({ start: writtenOffset, end });
        debugLog(`[converge] ${picked.label} : tranche ${start}-${end} cédée après le reste ` +
          `(${((writtenOffset - requestStartOffset) / 1048576).toFixed(1)} Mo à ${(speed / 1048576).toFixed(2)} Mo/s)`);
        try { inFlightRequest?.destroy(new Error('tranche cédée')); } catch { /*ignore*/ }
      }, 2000);

      try {
        const opened = await openFollowingRedirects(connectUrl(picked.source), {
          headers: { ...sourceHeaders(picked.source), Range: `bytes=${offset}-${end}` },
          timeoutMs: CONNECT_TIMEOUT_MS,
          signal
        });
        inFlightRequest = opened.request;
        const { response, status } = opened;
        //Une fois la réponse entamée, seule l'inactivité compte.
        opened.request.setTimeout(IDLE_TIMEOUT_MS);

        if (status !== 206) {
          const retryAfter = Number(response.headers['retry-after']) || 0;
          discard(response);
          // 200 = le serveur ignore Range : miroir inutilisable pour la convergence.
          if (status === 200 || status === 404 || status === 410) picked.dead = true;
          // 429/503 = trop de connexions : on réduit la voilure de l'hébergeur.
          if (status === 429 || status === 503) {
            throttleCount += 1;
            shrinkPool(pool, retryAfter > 0 ? Math.min(60000, retryAfter * 1000) : 3000, status);
          }
          throw new Error(`HTTP ${status}`);
        }

        for await (const chunk of response) {
          checkAborted();
          if (released) break;
          lastDataAt = Date.now();

          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          const remaining = end - offset + 1;
          const slice = buffer.length > remaining ? buffer.subarray(0, remaining) : buffer;

          pendingBuffers.push(slice);
          pendingBytes += slice.length;
          offset += slice.length;

          if (pendingBytes >= FLUSH_BYTES) await flush();
          if (offset > end) break;
        }

        await flush();
        if (released) { recordProgress(); return; }
        if (offset <= end) throw new Error('flux interrompu avant la fin de la tranche');
        recordProgress();

        //Débit observé sur cette connexion : oriente la répartition suivante.
        const seconds = Math.max(0.001, (Date.now() - requestStart) / 1000);
        const observed = (writtenOffset - requestStartOffset) / seconds;
        picked.throughput = picked.throughput > 0
          ? (picked.throughput * 0.7 + observed * 0.3)
          : observed;
        picked.failures = 0;
        growPool(pool, writtenOffset - requestStartOffset);
        return;
      } catch (error) {
        const reason = abortReason() || (signal?.aborted ? 'aborted' : '');
        if (reason) {
          //Ce qui est déjà écrit reste acquis pour la reprise.
          try { await flush(); } catch { /*ignore*/ }
          recordProgress();
          throw abortError(reason);
        }
        //Tranche cédée : le reste est déjà en file, cette connexion passe à autre chose.
        if (released) {
          await flush();
          recordProgress();
          return;
        }

        try { await flush(); } catch { /*ignore*/ }
        recordProgress();

        //Reprise exactement après les octets réellement écrits (le tampon non écrit est jeté).
        offset = writtenOffset;
        pendingBuffers = [];
        pendingBytes = 0;
        attempt += 1;
        retryCount += 1;
        picked.failures += 1;
        picked.throughput = picked.throughput > 0 ? picked.throughput * 0.7 : 0;

        //429/503 : le pool a déjà été réduit plus haut. Autres erreurs (socket,
        //délai) : simple pause de ce miroir, on ne casse pas le débit global.
        const throttled = /HTTP (429|503)/.test(String(error?.message || ''));
        if (!throttled) {
          picked.cooldownUntil = Date.now() + Math.min(1200 * attempt, 4000);
          if (picked.failures >= 4) shrinkPool(pool, 2000);
        }
        //Avec un seul hébergeur utilisable, on insiste jusqu'au délai de tranche :
        //abandonner sur un compteur de réessais tuerait le téléchargement pour
        //une coupure de quelques secondes.
        const usablePools = new Set(
          states.filter((state) => !state.dead && !state.pool.disabled).map((state) => state.pool)
        ).size;
        if (usablePools > 1 && attempt > states.length * (CHUNK_RETRIES + 1) + 32) {
          throw new Error(`Tranche ${start}-${end} impossible (${error?.message || error})`);
        }
        console.warn(`[converge] ${picked.label} : tranche ${start}-${end} reprise par un autre miroir (${error?.message || error})`);
        await sleep(Math.min(200 * attempt, 1200));
      } finally {
        clearInterval(splitTimer);
        picked.inflight -= 1;
        pool.inflight -= 1;
        totalInflight -= 1;
      }
    }
  }

  const statsTimer = setInterval(() => {
    const elapsed = Math.max(1, (Date.now() - downloadStartedAt) / 1000);
    debugLog(`[converge] +${elapsed.toFixed(0)} s : ${(received / 1048576).toFixed(0)} Mo à ` +
      `${(received / 1048576 / elapsed).toFixed(1)} Mo/s · connexions ${totalInflight} · ` +
      `cibles ${[...pools.values()].map((pool) => `${pool.key}=${pool.target}`).join(',')} · ` +
      `reprises ${retryCount} · 429/503 ${throttleCount}`);
  }, 20000);

  //Point de contrôle : fsync puis état, toutes les 2 s. Une coupure ne coûte
  //que les 2 dernières secondes, jamais le fichier entier.
  const checkpointTimer = setInterval(async () => {
    if (checkpointing || finished) return;
    checkpointing = true;
    try {
      await saveCheckpoint({ fileHandle, tempPath, totalLength, fingerprint, ranges: completedRanges });
    } finally {
      checkpointing = false;
    }
  }, CHECKPOINT_INTERVAL_MS);

  try {
    emit(true);

    //Une erreur dans une connexion doit arrêter la file sans laisser d'autres
    //écritures en cours : on attend que TOUS les ouvriers aient rendu la main
    //avant de fermer le fichier ou d'écrire le point de contrôle.
    let workerFailure = null;
    const workers = [];
    for (let workerIndex = 0; workerIndex < workerCount; workerIndex += 1) {
      workers.push((async () => {
        while (true) {
          checkAborted();
          if (workerFailure) throw workerFailure;
          const range = pending.shift();
          if (!range) return;
          try {
            await downloadChunk({ ...range, workerIndex });
          } catch (error) {
            if (!workerFailure) workerFailure = error;
            throw error;
          }
        }
      })());
    }

    const settled = await Promise.allSettled(workers);
    const failed = settled.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
    checkAborted();
    finished = true;
    clearInterval(checkpointTimer);

    await fileHandle.sync().catch(() => undefined);

    const stat = await fileHandle.stat();
    if (stat.size !== totalLength) {
      throw new Error(`Convergence incomplète : ${stat.size}/${totalLength} octets sur le disque`);
    }
    const covered = coveredBytes(completedRanges);
    if (covered !== totalLength) {
      throw new Error(`Convergence incomplète : ${covered}/${totalLength} octets couverts (trou ou chevauchement)`);
    }
    //[correctif 99 %] Le compteur peut dépasser la taille (octets d'une tranche cédée réécrits
    //par une autre connexion). Seuls comptent la taille sur disque et la couverture, vérifiées
    //ci-dessus, puis le contrôle des fenêtres ci-dessous.
    if (received !== totalLength) {
      debugLog(`[converge] compteur ${received}/${totalLength} octets (chevauchements) : couverture complète, on continue`);
      received = totalLength;
    }

    const verification = await verifyCompletedFile({
      fileHandle,
      sources,
      totalLength,
      chunkSize,
      onRepair: async ({ source, start, end }) => {
        const buffer = await fetchSpan(source, start, end);
        let written = 0;
        while (written < buffer.length) {
          const { bytesWritten } = await fileHandle.write(
            buffer,
            written,
            buffer.length - written,
            start + written
          );
          if (!bytesWritten) throw new Error('écriture de réparation incomplète');
          written += bytesWritten;
        }
        await fileHandle.sync().catch(() => undefined);
      }
    });

    emit(true);
    clearInterval(statsTimer);

    const repaired = verification.repaired || 0;
    const bytesBySourceText = Object.entries(bytesBySource)
      .map(([label, bytes]) => `${label}=${(bytes / 1048576).toFixed(0)} Mo/${requestsBySource[label] || 0} req`)
      .join(' + ');
    debugLog(`[converge] bilan : ${bytesBySourceText} · reprises ${retryCount} · 429/503 ${throttleCount} · ` +
      `tranches cédées ${releasedRanges} · repris ${((resumed?.bytes || 0) / 1048576).toFixed(1)} Mo · ` +
      `fenêtres vérifiées ${verification.checked} (${repaired} réparée(s))`);
    console.log(`[converge] ${(received / 1048576).toFixed(0)} Mo en ${((Date.now() - downloadStartedAt) / 1000).toFixed(1)} s — ` +
      Object.entries(bytesBySource).map(([label, bytes]) => `${label}=${(bytes / 1048576).toFixed(0)}`).join(' + ') +
      ` (connexions finales : ${[...pools.values()].map((pool) => `${pool.key}=${pool.target}`).join(', ')})`);

    //Mémorise ce que cet hébergeur a réellement accepté : le prochain
    //téléchargement démarrera directement à la bonne voilure.
    try {
      const elapsed = Math.max(1, (Date.now() - downloadStartedAt) / 1000);
      const nextProfiles = { ...hostProfiles };
      for (const pool of pools.values()) {
        const bps = pool.bytes / elapsed;
        if (bps < 1024 * 1024) continue;
        nextProfiles[pool.key] = {
          target: pool.target,
          bps: Math.round(bps),
          perConnection: Math.round(bps / Math.max(1, pool.target)),
          updatedAt: Date.now()
        };
      }
      saveHostProfiles(nextProfiles);
    } catch { /*ignore*/ }

    await removeCheckpoint(tempPath);
    return {
      received,
      sourceCount: sources.length,
      bytesBySource,
      resumedBytes: resumed?.bytes || 0,
      newBytes: received - (resumed?.bytes || 0),
      repairedWindows: repaired,
      unconfirmedWindows: verification.unconfirmed || 0,
      checkedWindows: verification.checked || 0,
      downloadId
    };
  } catch (error) {
    finished = true;
    clearInterval(checkpointTimer);
    //Pause, arrêt ou coupure : on garde l'acquis pour reprendre sans tout refaire.
    await saveCheckpoint({ fileHandle, tempPath, totalLength, fingerprint, ranges: completedRanges });
    throw error;
  } finally {
    clearInterval(statsTimer);
    clearInterval(checkpointTimer);
    await fileHandle.close().catch(() => undefined);
  }
}

/**
 * Taille totale annoncée par un miroir, sans télécharger le fichier.
 * Sert à refuser un torrent qui ne correspond pas (autre édition, autre taille).
 */
async function probeSourceLength(source, { timeoutMs = 8000 } = {}) {
  const { response, status } = await openFollowingRedirects(connectUrl(source), {
    headers: { ...sourceHeaders(source), Range: 'bytes=0-0' },
    timeoutMs
  });
  const header = response.headers['content-range'] || '';
  const total = Number((/(\d+)\s*$/.exec(header) || [])[1] || 0);
  if (status === 206 && total > 0) {
    discard(response);
    return total;
  }
  //Serveur qui ignore Range : la longueur est dans Content-Length (200).
  const length = Number(response.headers['content-length'] || 0);
  discard(response);
  return status === 200 && length > 0 ? length : 0;
}

async function measureSourceThroughput(source, { bytes = 32 * 1024 * 1024, timeoutMs = 6000 } = {}) {
  const started = Date.now();
  const { response, status } = await openFollowingRedirects(connectUrl(source), {
    headers: { ...sourceHeaders(source), Range: `bytes=0-${bytes - 1}` },
    timeoutMs: IDLE_TIMEOUT_MS
  });
  if (status !== 206) {
    discard(response);
    return 0;
  }
  let got = 0;
  try {
    for await (const chunk of response) {
      got += chunk.length;
      if (got >= bytes || Date.now() - started > timeoutMs) break;
    }
  } finally {
    response.destroy();
  }
  return got / Math.max(0.001, (Date.now() - started) / 1000);
}

module.exports = {
  MIN_MULTI_SOURCE_SIZE,
  planConvergedDownload,
  downloadFromConvergedSources,
  measureSourceThroughput,
  probeSourceLength,
  //Exposés pour les tests de reprise/intégrité.
  verifyCompletedFile,
  checkpointPath,
  coveredBytes,
  pendingRangesFrom
};
