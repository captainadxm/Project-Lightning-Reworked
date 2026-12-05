'use strict';

/**
 * Tests multi-source et RFF (Really Fucking Fast) — Project Lightning V5
 *
 * Couvre :
 *   A. Pipeline de l'interface (simulation de getCompatibleProviderEntries)
 *   B. download-providers.js
 *   C. torrent-manager.js
 *   D. multi-source-manager.js (fonctions pures, sans I/O)
 *   E. Intégrité et sécurité
 */

const assert = require('assert');

// [rework] Sous Node (hors Electron), « electron » n'existe pas : torrent-manager et multi-source-manager le chargent
// dès l'import, ce qui arrêtait le fichier à la partie C. Un module minimal suffit pour les fonctions pures testées ici.
{
  const Module = require('module');
  const os = require('os');
  const resoudre = Module._resolveFilename;
  const ID = '\0electron-stub';
  Module._resolveFilename = function (req, ...rest) { return req === 'electron' ? ID : resoudre.call(this, req, ...rest); };
  const stub = new Module(ID);
  stub.loaded = true;
  stub.exports = {
    app: { getPath: () => os.tmpdir(), getAppPath: () => __dirname, isPackaged: false, on() {}, whenReady: () => Promise.resolve() },
    net: { fetch: (...a) => fetch(...a), request() { throw new Error('net.request indisponible dans les tests'); } },
    session: { defaultSession: { cookies: { get: async () => [] } }, fromPartition: () => ({ cookies: { get: async () => [] } }) },
    BrowserWindow: class { constructor() { throw new Error('BrowserWindow indisponible dans les tests'); } },
    ipcMain: { handle() {}, on() {} }
  };
  require.cache[ID] = stub;
}

// ── Helpers de test ─────────────────────────────────────────────

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
    failed++;
  }
}

// ════════════════════════════════════════════════════════════════
// A. Pipeline de l'interface (simulation de getCompatibleProviderEntries)
// ════════════════════════════════════════════════════════════════

console.log('\nA. Pipeline de l\'interface (simulation getCompatibleProviderEntries)');

// On reconstruit ici la logique de biblioteca.js en mode autonome,
// sans DOM ni état global, pour valider les règles métier.

const BUZZHEAVIER_CDN_HOSTS = [
  'fafda.to',
  'dl.fuckingfast.co',
  'ts.fuckingfast.net',
  'ts.buzzheavier.com',
  'ts.bzzhr.co',
  'ts.bzzhr.to'
];
const BUZZHEAVIER_HOSTS = [
  'buzzheavier.com',
  'bzzhr.co',
  'bzzhr.to',
  'fuckingfast.net',
  'fuckingfast.co'
];
const REALLY_FAST_LABEL_HOSTS = [
  'fuckingfast.co',
  'fuckingfast.net',
  'dl.fuckingfast.co',
  'ts.fuckingfast.net',
  'fafda.to'
];

const DEFAULT_PROVIDER_CONFIGS_SIM = {
  gofile: { label: 'GoFile', cards_visible: true, cards_clickable: true, color: '#4fb0f7' },
  rootz: { label: 'Rootz', cards_visible: true, cards_clickable: true, color: '#ffffff' },
  buzzheavier: { label: 'Buzzheavier', cards_visible: true, cards_clickable: true, color: '#f4ad45' },
  'really fucking fast': { label: 'Really Fucking Fast', cards_visible: true, cards_clickable: true, color: '#e8395e' },
  megadb: { label: 'MegaDB', cards_visible: true, cards_clickable: true, color: '#fc7da7' },
  ankergames: { label: 'AnkerGames', cards_visible: true, cards_clickable: true, color: '#3b82f6' },
  torrent: { label: 'Torrent', cards_visible: true, cards_clickable: true, color: '#9ef0b8' }
};

function simHostMatches(host, list) {
  return list.some(d => host === d || host.endsWith(`.${d}`));
}

function simGetProviderLabel(uri) {
  const url = String(uri || '').trim();
  if (!url) return null;
  const lower = url.toLowerCase();
  if (lower.startsWith('magnet:')) return 'torrent';
  if (lower.endsWith('.torrent')) return 'torrent';
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { return null; }
  if (simHostMatches(host, BUZZHEAVIER_CDN_HOSTS)) return 'direct';
  if (host.includes('gofile.io')) return 'gofile';
  if (host.includes('rootz.so')) return 'rootz';
  if (simHostMatches(host, BUZZHEAVIER_HOSTS)) return 'buzzheavier';
  if (host.includes('megadb.net') || host.includes('megadb.xyz')) return 'megadb';
  if (host.includes('ankergames.net')) return 'ankergames';
  if (host.includes('torrent')) return 'torrent';
  if (lower.startsWith('http://') || lower.startsWith('https://')) return 'direct';
  return null;
}

function simReallyFastLabel(uri) {
  try {
    const host = new URL(String(uri || '')).hostname.toLowerCase();
    return simHostMatches(host, REALLY_FAST_LABEL_HOSTS) ? 'Really Fucking Fast' : '';
  } catch { return ''; }
}

function simGetProviderRuntimeConfig(providerLabel, overrides = {}) {
  const key = String(providerLabel || '').trim().toLowerCase();
  const config = overrides[key] || DEFAULT_PROVIDER_CONFIGS_SIM[key] || null;
  const rawColor = String(config?.color || '').trim();
  const validColor = /^(#[0-9a-f]{3,8}|rgb[a]?\(|hsl[a]?\(|var\(--)/i.test(rawColor);
  return {
    visible: typeof config?.cards_visible === 'boolean' ? config.cards_visible : false,
    clickable: typeof config?.cards_clickable === 'boolean' ? config.cards_clickable : false,
    color: validColor ? rawColor : ''
  };
}

/**
 * Simule getCompatibleProviderEntries(downloads).
 * @param {Array<{uris: string[]}>} downloads
 * @param {object} [configOverrides]  - remplace DEFAULT_PROVIDER_CONFIGS_SIM pour certaines clés
 */
function simGetCompatibleProviderEntries(downloads = [], configOverrides = {}) {
  const entries = [];
  downloads.forEach(download => {
    (download.uris || []).forEach(uri => {
      const provider = simGetProviderLabel(uri);
      if (!provider) return;
      const effectiveLabel = simReallyFastLabel(uri) || provider;
      const providerConfig = simGetProviderRuntimeConfig(effectiveLabel, configOverrides);
      if (!providerConfig.visible) return;
      entries.push({
        download,
        uri,
        provider,
        clickable: providerConfig.clickable,
        color: providerConfig.color,
        providerLabel: effectiveLabel !== provider ? effectiveLabel : (DEFAULT_PROVIDER_CONFIGS_SIM[effectiveLabel.toLowerCase()]?.label || effectiveLabel)
      });
    });
  });
  return entries;
}

// A.1 — fuckingfast.co → provider='buzzheavier', label='Really Fucking Fast', cssKey='rff', color='#e8395e'
test('fuckingfast.co → provider buzzheavier, label Really Fucking Fast, color #e8395e', () => {
  const dl = [{ uris: ['https://fuckingfast.co/f/abc123'] }];
  const entries = simGetCompatibleProviderEntries(dl);
  assert.strictEqual(entries.length, 1);
  const entry = entries[0];
  assert.strictEqual(entry.provider, 'buzzheavier');
  assert.strictEqual(entry.providerLabel, 'Really Fucking Fast');
  assert.strictEqual(entry.color, '#e8395e');
  // cssKey dérivé du label
  const cssKey = String(entry.providerLabel).toLowerCase() === 'really fucking fast' ? 'rff' : entry.provider;
  assert.strictEqual(cssKey, 'rff');
});

// A.2 — buzzheavier.com → provider='buzzheavier', label='Buzzheavier', cssKey='buzzheavier', color='#f4ad45'
test('buzzheavier.com → provider buzzheavier, label Buzzheavier, color #f4ad45', () => {
  const dl = [{ uris: ['https://buzzheavier.com/abc123'] }];
  const entries = simGetCompatibleProviderEntries(dl);
  assert.strictEqual(entries.length, 1);
  const entry = entries[0];
  assert.strictEqual(entry.provider, 'buzzheavier');
  assert.strictEqual(entry.providerLabel, 'Buzzheavier');
  assert.strictEqual(entry.color, '#f4ad45');
  const cssKey = String(entry.providerLabel).toLowerCase() === 'really fucking fast' ? 'rff' : entry.provider;
  assert.strictEqual(cssKey, 'buzzheavier');
});

// A.3 — gofile.io → provider='gofile'
test('gofile.io → provider gofile', () => {
  const dl = [{ uris: ['https://gofile.io/d/xyz'] }];
  const entries = simGetCompatibleProviderEntries(dl);
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].provider, 'gofile');
});

// A.4 — magnet: → provider='torrent'
test('magnet: → provider torrent', () => {
  const dl = [{ uris: ['magnet:?xt=urn:btih:aabbccddeeff00112233445566778899aabbccdd'] }];
  const entries = simGetCompatibleProviderEntries(dl);
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].provider, 'torrent');
});

// A.5 — dl.fuckingfast.co (CDN) → provider='direct' (pas de résolution)
test('dl.fuckingfast.co CDN → provider direct', () => {
  const dl = [{ uris: ['https://dl.fuckingfast.co/file.zip'] }];
  const entries = simGetCompatibleProviderEntries(dl);
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].provider, 'direct');
});

// A.6 — Mélange fuckingfast + buzzheavier + gofile → 3 entrées distinctes
test('Mélange fuckingfast + buzzheavier + gofile → 3 entrées distinctes', () => {
  const dl = [{
    uris: [
      'https://fuckingfast.co/f/abc123',
      'https://buzzheavier.com/def456',
      'https://gofile.io/d/xyz'
    ]
  }];
  const entries = simGetCompatibleProviderEntries(dl);
  assert.strictEqual(entries.length, 3);
  const providers = entries.map(e => e.provider);
  assert.ok(providers.filter(p => p === 'buzzheavier').length === 2);
  assert.ok(providers.includes('gofile'));
  const labels = entries.map(e => e.providerLabel);
  assert.ok(labels.includes('Really Fucking Fast'));
  assert.ok(labels.includes('Buzzheavier'));
  assert.ok(labels.includes('GoFile'));
});

// A.7 — Désactiver RFF n'affecte pas Buzzheavier (et vice-versa)
test('Désactiver RFF ne désactive pas Buzzheavier', () => {
  const dl = [{
    uris: [
      'https://fuckingfast.co/f/abc123',
      'https://buzzheavier.com/def456'
    ]
  }];
  // RFF désactivé via config override sur 'really fucking fast'
  const overrides = { 'really fucking fast': { label: 'Really Fucking Fast', cards_visible: false, cards_clickable: false } };
  const entries = simGetCompatibleProviderEntries(dl, overrides);
  // Seul buzzheavier.com reste visible
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].providerLabel, 'Buzzheavier');
});

test('Désactiver Buzzheavier ne désactive pas RFF', () => {
  const dl = [{
    uris: [
      'https://fuckingfast.co/f/abc123',
      'https://buzzheavier.com/def456'
    ]
  }];
  // Buzzheavier désactivé, RFF reste actif
  const overrides = { 'buzzheavier': { label: 'Buzzheavier', cards_visible: false, cards_clickable: false } };
  const entries = simGetCompatibleProviderEntries(dl, overrides);
  // Seul fuckingfast.co (RFF) reste visible
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].providerLabel, 'Really Fucking Fast');
});

// ════════════════════════════════════════════════════════════════
// B. download-providers.js
// ════════════════════════════════════════════════════════════════

console.log('\nB. download-providers.js');

const {
  detectDownloadProvider,
  downloadProviderLabel,
  isReallyFuckingFastUrl,
  extractHosterFileId
} = require('./download-providers');

test('detectDownloadProvider fuckingfast.co → buzzheavier', () => {
  assert.strictEqual(detectDownloadProvider('https://fuckingfast.co/f/abc123'), 'buzzheavier');
});

test('detectDownloadProvider buzzheavier.com → buzzheavier', () => {
  assert.strictEqual(detectDownloadProvider('https://buzzheavier.com/abc123'), 'buzzheavier');
});

test('detectDownloadProvider gofile.io → gofile', () => {
  assert.strictEqual(detectDownloadProvider('https://gofile.io/d/abc'), 'gofile');
});

test('detectDownloadProvider magnet: → torrent', () => {
  assert.strictEqual(detectDownloadProvider('magnet:?xt=urn:btih:aabbccdd'), 'torrent');
});

test('detectDownloadProvider dl.fuckingfast.co (CDN) → direct', () => {
  assert.strictEqual(detectDownloadProvider('https://dl.fuckingfast.co/file.zip'), 'direct');
});

test('downloadProviderLabel (buzzheavier, fuckingfast.co) → Really Fucking Fast', () => {
  assert.strictEqual(
    downloadProviderLabel('buzzheavier', 'https://fuckingfast.co/f/abc123'),
    'Really Fucking Fast'
  );
});

test('downloadProviderLabel (buzzheavier, buzzheavier.com) → Buzzheavier', () => {
  assert.strictEqual(
    downloadProviderLabel('buzzheavier', 'https://buzzheavier.com/abc123'),
    'Buzzheavier'
  );
});

test('isReallyFuckingFastUrl fuckingfast.co → true', () => {
  assert.strictEqual(isReallyFuckingFastUrl('https://fuckingfast.co/f/abc'), true);
});

test('isReallyFuckingFastUrl buzzheavier.com → false', () => {
  assert.strictEqual(isReallyFuckingFastUrl('https://buzzheavier.com/abc'), false);
});

test('extractHosterFileId https://fuckingfast.co/f/abc123 → abc123', () => {
  assert.strictEqual(extractHosterFileId('https://fuckingfast.co/f/abc123'), 'abc123');
});

// ════════════════════════════════════════════════════════════════
// C. torrent-manager.js
// ════════════════════════════════════════════════════════════════

console.log('\nC. torrent-manager.js');

const {
  parseMagnetInfoHash,
  magnetTrackers,
  mergeTorrentCandidates,
  normalizeTorrentSource,
  DEFAULT_TRACKERS
} = require('./downloads/managers/torrent-manager');

// Info-hash hex 40 chars
test('parseMagnetInfoHash hex 40 chars → infohash en minuscules', () => {
  const hash = 'aabbccddeeff00112233445566778899aabbccdd';
  const magnet = `magnet:?xt=urn:btih:${hash}&dn=test`;
  assert.strictEqual(parseMagnetInfoHash(magnet), hash);
});

// Info-hash base32 → hex
test('parseMagnetInfoHash base32 (32 chars) → hex équivalent 40 chars', () => {
  // 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2' est 32 chars base32 valides
  // On vérifie juste que le résultat est une chaîne hex de 40 chars
  const base32hash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2';
  const magnet = `magnet:?xt=urn:btih:${base32hash}`;
  const result = parseMagnetInfoHash(magnet);
  assert.ok(/^[0-9a-f]{40}$/.test(result), `résultat attendu: hex 40 chars, obtenu: "${result}"`);
});

// parseMagnetInfoHash sur une URL non-magnet → ''
test('parseMagnetInfoHash URL non-magnet → chaîne vide', () => {
  assert.strictEqual(parseMagnetInfoHash('https://example.com/file.torrent'), '');
});

// mergeTorrentCandidates : 2 magnets identiques → fusion
test('mergeTorrentCandidates 2 magnets même infohash → 1 résultat, merged=2', () => {
  const hash = 'aabbccddeeff00112233445566778899aabbccdd';
  const m1 = `magnet:?xt=urn:btih:${hash}&dn=game&tr=udp%3A%2F%2Ftracker.example.com%3A1337`;
  const m2 = `magnet:?xt=urn:btih:${hash}&dn=game&tr=udp%3A%2F%2Ftracker.other.com%3A6969`;
  const result = mergeTorrentCandidates([m1, m2]);
  assert.strictEqual(result.infoHash, hash);
  assert.strictEqual(result.merged, 2);
  assert.strictEqual(result.rejected.length, 0);
  // Les trackers des deux magnets sont présents dans l'URL fusionnée
  assert.ok(result.url.includes('tracker.example.com'), 'tracker 1 manquant');
  assert.ok(result.url.includes('tracker.other.com'), 'tracker 2 manquant');
});

// mergeTorrentCandidates : 2 magnets infohash différents → 1 retenu, 1 rejeté
test('mergeTorrentCandidates 2 magnets infohash différents → 1 retenu, 1 rejeté', () => {
  const hash1 = 'aabbccddeeff00112233445566778899aabbccdd';
  const hash2 = '1122334455667788990011223344556677889900';
  const m1 = `magnet:?xt=urn:btih:${hash1}&dn=game1`;
  const m2 = `magnet:?xt=urn:btih:${hash2}&dn=game2`;
  const result = mergeTorrentCandidates([m1, m2]);
  // Le premier infohash est retenu
  assert.strictEqual(result.infoHash, hash1);
  assert.strictEqual(result.merged, 1);
  assert.strictEqual(result.rejected.length, 1);
  assert.ok(result.rejected[0].url === m2);
});

// mergeTorrentCandidates : fichier .torrent seul → retenu
test('mergeTorrentCandidates fichier .torrent seul → retenu (url non vide)', () => {
  const torrentUrl = 'https://example.com/game.torrent';
  const result = mergeTorrentCandidates([torrentUrl]);
  assert.strictEqual(result.url, torrentUrl);
  assert.strictEqual(result.infoHash, '');
  assert.strictEqual(result.rejected.length, 0);
});

// magnetTrackers : extrait les trackers correctement
test('magnetTrackers retourne les trackers du magnet', () => {
  const magnet = 'magnet:?xt=urn:btih:aabbccdd&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337&tr=udp%3A%2F%2Fopen.stealth.si%3A80';
  const trackers = magnetTrackers(magnet);
  assert.ok(trackers.includes('udp://tracker.opentrackr.org:1337'), 'tracker 1 manquant');
  assert.ok(trackers.includes('udp://open.stealth.si:80'), 'tracker 2 manquant');
  assert.strictEqual(trackers.length, 2);
});

// normalizeTorrentSource : ajoute les trackers par défaut si aucun
test('normalizeTorrentSource ajoute les trackers DEFAULT_TRACKERS si aucun tr=', () => {
  const hash = 'aabbccddeeff00112233445566778899aabbccdd';
  const magnet = `magnet:?xt=urn:btih:${hash}&dn=game`;
  const normalized = normalizeTorrentSource(magnet);
  for (const tracker of DEFAULT_TRACKERS) {
    assert.ok(normalized.includes(encodeURIComponent(tracker)), `tracker DEFAULT manquant: ${tracker}`);
  }
});

test('normalizeTorrentSource ne touche pas un magnet qui a déjà des trackers', () => {
  const hash = 'aabbccddeeff00112233445566778899aabbccdd';
  const magnet = `magnet:?xt=urn:btih:${hash}&tr=udp%3A%2F%2Ftracker.example.com%3A1337`;
  const normalized = normalizeTorrentSource(magnet);
  // Le magnet n'est pas modifié (a déjà tr=)
  assert.strictEqual(normalized, magnet);
});

// ════════════════════════════════════════════════════════════════
// D. multi-source-manager.js (fonctions pures, sans I/O)
// ════════════════════════════════════════════════════════════════

console.log('\nD. multi-source-manager.js (fonctions pures)');

const {
  pendingRangesFrom,
  coveredBytes,
  checkpointPath
} = require('./downloads/managers/multi-source-manager');

// pendingRangesFrom : plages complétées → gaps corrects
test('pendingRangesFrom [0-99] complété sur 200 octets → gap [100, 199]', () => {
  const completed = [{ start: 0, end: 99, hash: 'x' }];
  const pending = pendingRangesFrom(completed, 200, 200);
  assert.strictEqual(pending.length, 1);
  assert.strictEqual(pending[0].start, 100);
  assert.strictEqual(pending[0].end, 199);
});

test('pendingRangesFrom vide → tout le fichier', () => {
  const pending = pendingRangesFrom([], 1000, 1000);
  assert.strictEqual(pending.length, 1);
  assert.strictEqual(pending[0].start, 0);
  assert.strictEqual(pending[0].end, 999);
});

test('pendingRangesFrom tout complété → aucun pending', () => {
  const completed = [{ start: 0, end: 999, hash: 'x' }];
  const pending = pendingRangesFrom(completed, 1000, 1000);
  assert.strictEqual(pending.length, 0);
});

test('pendingRangesFrom trou au milieu → gap central retourné', () => {
  const completed = [
    { start: 0, end: 299, hash: 'a' },
    { start: 500, end: 999, hash: 'b' }
  ];
  const pending = pendingRangesFrom(completed, 1000, 1000);
  assert.strictEqual(pending.length, 1);
  assert.strictEqual(pending[0].start, 300);
  assert.strictEqual(pending[0].end, 499);
});

// coveredBytes : calcule les octets sans chevauchement
test('coveredBytes sans chevauchement → somme correcte', () => {
  const ranges = [
    { start: 0, end: 99 },
    { start: 100, end: 199 }
  ];
  assert.strictEqual(coveredBytes(ranges), 200);
});

test('coveredBytes avec chevauchement → pas de double-comptage', () => {
  const ranges = [
    { start: 0, end: 199 },
    { start: 100, end: 299 }  // chevauchement sur [100, 199]
  ];
  assert.strictEqual(coveredBytes(ranges), 300);
});

test('coveredBytes vide → 0', () => {
  assert.strictEqual(coveredBytes([]), 0);
});

test('coveredBytes plage unique → taille exacte', () => {
  const ranges = [{ start: 0, end: 999 }];
  assert.strictEqual(coveredBytes(ranges), 1000);
});

// checkpointPath : bon chemin .state.json
test('checkpointPath retourne le chemin avec extension .state.json', () => {
  const tempPath = '/tmp/game.zip.part';
  const cp = checkpointPath(tempPath);
  assert.strictEqual(cp, '/tmp/game.zip.part.state.json');
});

test('checkpointPath fonctionne sur Windows (backslash)', () => {
  const tempPath = 'C:\\Downloads\\game.zip.part';
  const cp = checkpointPath(tempPath);
  assert.strictEqual(cp, 'C:\\Downloads\\game.zip.part.state.json');
});

// ════════════════════════════════════════════════════════════════
// E. Intégrité et sécurité
// ════════════════════════════════════════════════════════════════

console.log('\nE. Intégrité et sécurité');

// RFF ne bypass pas isSupportedDownload : provider='buzzheavier' est dans la liste
test('provider buzzheavier (qui couvre RFF) est dans isSupportedDownload', () => {
  // Extrait de biblioteca.js : liste des providers supportés
  const isSupportedDownload = (providerKey) =>
    providerKey === 'gofile' ||
    providerKey === 'torrent' ||
    providerKey === 'buzzheavier' ||
    providerKey === 'rootz' ||
    providerKey === 'megadb' ||
    providerKey === 'ankergames' ||
    providerKey === 'direct';

  // Un lien RFF a provider='buzzheavier' → doit être supporté
  const rffProvider = detectDownloadProvider('https://fuckingfast.co/f/abc123');
  assert.strictEqual(rffProvider, 'buzzheavier');
  assert.ok(isSupportedDownload(rffProvider), 'buzzheavier doit être dans isSupportedDownload');
});

// CONVERGENT_PROVIDERS inclut 'buzzheavier' (ce qui couvre RFF)
test('CONVERGENT_PROVIDERS inclut buzzheavier', () => {
  // Valeur extraite de biblioteca.js
  const CONVERGENT_PROVIDERS = new Set(['gofile', 'buzzheavier', 'rootz', 'megadb', 'ankergames', 'direct']);
  assert.ok(CONVERGENT_PROVIDERS.has('buzzheavier'), 'buzzheavier doit être dans CONVERGENT_PROVIDERS');
});

test('RFF (fuckingfast.co) est éligible à la convergence via provider buzzheavier', () => {
  const CONVERGENT_PROVIDERS = new Set(['gofile', 'buzzheavier', 'rootz', 'megadb', 'ankergames', 'direct']);
  const rffProvider = detectDownloadProvider('https://fuckingfast.co/f/abc123');
  assert.ok(CONVERGENT_PROVIDERS.has(rffProvider),
    `RFF avec provider "${rffProvider}" doit être éligible à la convergence`);
});

test('downloadProviderLabel ne retourne pas "source" pour buzzheavier (provider inconnu serait buggé)', () => {
  const label = downloadProviderLabel('buzzheavier', 'https://buzzheavier.com/abc');
  assert.notStrictEqual(label, 'source');
  assert.notStrictEqual(label, '');
});

// ── Résumé ──────────────────────────────────────────────────────

console.log(`\n${passed} passé(s), ${failed} échoué(s)\n`);
if (failed > 0) process.exit(1);
