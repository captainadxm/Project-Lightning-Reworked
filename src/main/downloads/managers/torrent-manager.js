const fs = require('fs');
const path = require('path');
const torrentService = require('./torrent-native-service');

const STATUS_INTERVAL_MS = 900;
const MAX_TORRENT_METADATA_BYTES = 16 * 1024 * 1024;

let parseTorrentPromise;
async function torrentParser() {
  parseTorrentPromise ||= Promise.all([import('parse-torrent'), import('magnet-uri')])
    .then(([parser, magnet]) => ({ parse: parser.default, encode: magnet.encode }));
  return parseTorrentPromise;
}

async function readTorrentResponse(url, signal) {
  const response = await fetch(url, { signal, headers: { 'user-agent': 'Project Lightning' } });
  if (!response.ok) throw new Error(`No se pudo descargar el archivo .torrent (${response.status}).`);
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > MAX_TORRENT_METADATA_BYTES) {
    throw new Error('El archivo .torrent supera el tamaño máximo permitido.');
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_TORRENT_METADATA_BYTES) throw new Error('El archivo .torrent supera el tamaño máximo permitido.');
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_TORRENT_METADATA_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error('El archivo .torrent supera el tamaño máximo permitido.');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, length);
}

async function sourceAsMagnet(source, signal) {
  const value = String(source || '').trim();
  if (/^magnet:\?/i.test(value)) return value;

  let metadata;
  if (/^https?:\/\//i.test(value)) {
    metadata = await readTorrentResponse(value, signal);
  } else {
    metadata = await fs.promises.readFile(path.resolve(value));
    if (metadata.length > MAX_TORRENT_METADATA_BYTES) {
      throw new Error('El archivo .torrent supera el tamaño máximo permitido.');
    }
  }

  const { parse, encode } = await torrentParser();
  const parsed = await parse(metadata);
  if (!parsed?.infoHash) throw new Error('El archivo .torrent no contiene un info hash válido.');
  return encode({
    infoHash: parsed.infoHash,
    name: parsed.name,
    announce: parsed.announce || [],
    urlList: parsed.urlList || []
  });
}

function formatStatus(status) {
  if (!status || typeof status !== 'object') return null;
  const total = Math.max(0, Number(status.fileSize) || 0);
  const received = Math.max(0, Number(status.bytesDownloaded) || 0);
  return {
    total,
    received: total ? Math.min(received, total) : received,
    speedBps: Math.max(0, Number(status.downloadSpeed) || 0),
    progress: Math.max(0, Math.min(1, Number(status.progress) || 0)),
    state: Number(status.status)
  };
}

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

async function downloadTorrent({
  torrentUrl,
  title,
  downloadId,
  item,
  downloadDir,
  onProgress,
  onQueueTick
}) {
  const targetDir = downloadDir;
  await fs.promises.mkdir(targetDir, { recursive: true });

  return new Promise((resolve, reject) => {
    let settled = false;
    let started = false;
    const resolver = new AbortController();

    const clearItemState = () => {
      if (item.torrentReject === fail) item.torrentReject = null;
      if (item.torrentResolveController === resolver) item.torrentResolveController = null;
      item.torrentStarted = false;
    };

    const fail = (error) => {
      if (settled) return;
      settled = true;
      resolver.abort();
      clearItemState();
      reject(error instanceof Error ? error : new Error(String(error)));
    };

    item.torrentReject = fail;
    item.torrentResolveController = resolver;
    item.path = targetDir;
    item.status = 'downloading';

    const emitProgress = (status) => {
      const values = formatStatus(status);
      if (!values) return;
      item.total = values.total || item.total || 0;
      item.received = values.received;
      try {
        onProgress({
          id: downloadId,
          status: item.abortReason === 'paused' ? 'paused' : 'downloading',
          received: item.received,
          total: item.total,
          path: targetDir,
          speedBps: values.speedBps
        });
      } catch {
        // La descarga sigue aunque la ventana se cierre durante el progreso.
      }
    };

    const run = async () => {
      const magnet = await sourceAsMagnet(torrentUrl, resolver.signal);
      if (item.abortReason) throw new Error(item.abortReason);

      started = true;
      item.torrentStarted = true;
      await torrentService.call('action', {
        action: 'start',
        game_id: downloadId,
        url: magnet,
        save_path: targetDir
      });
      try { onQueueTick(); } catch { /* Puede que no haya ventana abierta. */ }

      while (!settled) {
        if (item.abortReason) throw new Error(item.abortReason);
        const current = await torrentService.call('status');
        const values = formatStatus(current);
        if (values) {
          emitProgress(current);
          if (values.state === 4 || values.state === 5) {
            await torrentService.call('action', { action: 'cancel', game_id: downloadId });
            started = false;
            item.torrentStarted = false;
            if (settled) return;
            settled = true;
            clearItemState();
            emitProgress(current);
            try { onQueueTick(); } catch { /* Sin ventana activa. */ }
            resolve(targetDir);
            return;
          }
        }
        await sleep(STATUS_INTERVAL_MS);
      }
    };

    run().catch(async (error) => {
      if (started && item.abortReason !== 'paused') {
        await torrentService.call('action', { action: 'cancel', game_id: downloadId }).catch(() => {});
      }
      fail(error);
    });
  });
}

async function destroyTorrentDownload(item) {
  if (!item) return;
  item.torrentResolveController?.abort();
  const action = item.abortReason === 'paused' ? 'pause' : 'cancel';
  const shouldSendAction = item.torrentStarted;
  const rejectDownload = item.torrentReject;
  if (typeof rejectDownload === 'function') rejectDownload(new Error(item.abortReason || 'Torrent detenido'));
  if (shouldSendAction) {
    await torrentService.call('action', { action, game_id: item.id });
  }
  if (action === 'cancel') item.torrentStarted = false;
}

// ── [design] Identité des torrents : fusion des magnets qui décrivent le même contenu (main.js) ──
const DEFAULT_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://tracker.openbittorrent.com:6969/announce',
  'udp://tracker.moeking.me:6969/announce'
];

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/** 32 caractères base32 -> 20 octets -> 40 caractères hexadécimaux. */
function base32ToHex(value) {
  let bits = 0;
  let buffer = 0;
  const bytes = [];
  for (const character of String(value).toLowerCase()) {
    const index = BASE32_ALPHABET.indexOf(character);
    if (index < 0) return '';
    buffer = (buffer << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  if (bytes.length < 20) return '';
  return bytes.slice(0, 20).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Info-hash d'un magnet, normalisé en 40 caractères hexadécimaux.
 * Chaîne vide pour un fichier .torrent ou un magnet sans `xt=urn:btih:`.
 */
function parseMagnetInfoHash(url) {
  const value = String(url || '').trim();
  if (!value.toLowerCase().startsWith('magnet:')) return '';
  const match = /xt=urn:btih:([^&]+)/i.exec(value);
  if (!match?.[1]) return '';
  let raw = match[1];
  try { raw = decodeURIComponent(raw); } catch { /*ignore*/ }
  raw = raw.trim();
  if (/^[0-9a-f]{40}$/i.test(raw)) return raw.toLowerCase();
  if (/^[a-z2-7]{32}$/i.test(raw)) return base32ToHex(raw);
  return '';
}

function magnetTrackers(url) {
  const value = String(url || '');
  const trackers = [];
  const pattern = /[?&]tr=([^&#]+)/g;
  let match;
  while ((match = pattern.exec(value)) !== null) {
    let tracker = match[1];
    try { tracker = decodeURIComponent(tracker); } catch { /*ignore*/ }
    if (tracker && !trackers.includes(tracker)) trackers.push(tracker);
  }
  return trackers;
}

function magnetDisplayName(url) {
  const match = /[?&]dn=([^&#]+)/i.exec(String(url || ''));
  if (!match?.[1]) return '';
  try { return decodeURIComponent(match[1]); } catch { return match[1]; }
}

/**
 * Choisit UN torrent parmi les liens fournis par les sources.
 *
 * - Les magnets qui partagent le même info-hash décrivent le même contenu :
 *   on les fusionne (union des trackers), ce qui ajoute des pairs sans jamais
 *   mélanger deux fichiers.
 * - Un info-hash différent = un contenu différent : jamais combiné. On garde le
 *   premier et on signale les autres, plutôt que de risquer une autre édition.
 * - Un fichier .torrent n'expose pas son info-hash sans le charger : impossible
 *   de prouver l'identité de deux .torrent, donc un seul est retenu.
 *
 * @param {string[]} urls
 * @returns {{url:string, infoHash:string, merged:number, rejected:Array<{url:string, reason:string}>}}
 */
function mergeTorrentCandidates(urls) {
  const rejected = [];
  const magnets = new Map();
  let firstFile = '';

  for (const raw of (Array.isArray(urls) ? urls : [])) {
    const url = String(raw || '').trim();
    if (!url) continue;

    if (!url.toLowerCase().startsWith('magnet:')) {
      if (!firstFile) firstFile = url;
      else rejected.push({ url, reason: 'fichier .torrent : identité impossible à prouver' });
      continue;
    }

    const infoHash = parseMagnetInfoHash(url);
    if (!infoHash) {
      rejected.push({ url, reason: 'magnet sans info-hash (xt=urn:btih:)' });
      continue;
    }
    const group = magnets.get(infoHash) || [];
    group.push(url);
    magnets.set(infoHash, group);
  }

  const chosen = [...magnets.entries()][0];
  if (!chosen) {
    return { url: firstFile, infoHash: '', merged: firstFile ? 1 : 0, rejected };
  }

  const [infoHash, group] = chosen;
  for (const otherHash of [...magnets.keys()].slice(1)) {
    for (const url of magnets.get(otherHash)) {
      rejected.push({ url, reason: `info-hash différent (${otherHash.slice(0, 12)}…) : autre contenu` });
    }
  }
  if (firstFile) rejected.push({ url: firstFile, reason: 'mélange magnet/.torrent impossible à vérifier' });

  //Union des trackers de tous les magnets identiques : plus de pairs possibles.
  const base = group[0];
  const trackers = [];
  for (const url of group) {
    for (const tracker of magnetTrackers(url)) {
      if (!trackers.includes(tracker)) trackers.push(tracker);
    }
  }

  let merged = base;
  const present = magnetTrackers(base);
  for (const tracker of trackers) {
    if (present.includes(tracker)) continue;
    merged += `${merged.includes('?') ? '&' : '?'}tr=${encodeURIComponent(tracker)}`;
  }

  return { url: merged, infoHash, merged: group.length, rejected };
}

function normalizeTorrentSource(url) {
  const value = String(url || '').trim();
  if (!value.toLowerCase().startsWith('magnet:?')) return value;
  if (/[?&]tr=/i.test(value)) return value;

  let result = value;
  for (const tracker of DEFAULT_TRACKERS) {
    result += `${result.includes('?') ? '&' : '?'}tr=${encodeURIComponent(tracker)}`;
  }
  return result;
}

module.exports = {
  downloadTorrent,
  destroyTorrentDownload,
  shutdownTorrentEngine: () => torrentService.shutdownEngine(),
  parseMagnetInfoHash,
  magnetTrackers,
  magnetDisplayName,
  mergeTorrentCandidates,
  normalizeTorrentSource,
  DEFAULT_TRACKERS
};
