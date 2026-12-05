'use strict';

/**
 * Tests pour download-providers.js
 * Couvre la détection des fournisseurs, notamment RFF (Really Fucking Fast).
 */
const assert = require('assert');
const {
  detectDownloadProvider,
  downloadProviderLabel,
  isBuzzheavierUrl,
  isBuzzheavierCdnUrl,
  isReallyFuckingFastUrl,
  extractHosterFileId,
  isDirectFileResponse,
  BUZZHEAVIER_DOMAINS,
  BUZZHEAVIER_CDN_DOMAINS,
  REALLY_FAST_DOMAINS
} = require('./download-providers');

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

// ── detectDownloadProvider ──────────────────────────────────────

console.log('\ndetectDownloadProvider');

test('GoFile par défaut', () => {
  assert.strictEqual(detectDownloadProvider('https://gofile.io/d/abc123'), 'gofile');
});

test('Buzzheavier (buzzheavier.com)', () => {
  assert.strictEqual(detectDownloadProvider('https://buzzheavier.com/abc123'), 'buzzheavier');
});

test('Buzzheavier (bzzhr.co)', () => {
  assert.strictEqual(detectDownloadProvider('https://bzzhr.co/abc123'), 'buzzheavier');
});

test('RFF (fuckingfast.co) → buzzheavier (même résolveur)', () => {
  // RFF partage le provider 'buzzheavier' : même résolveur, même CDN.
  assert.strictEqual(detectDownloadProvider('https://fuckingfast.co/f/abc123'), 'buzzheavier');
});

test('RFF (fuckingfast.net) → buzzheavier', () => {
  assert.strictEqual(detectDownloadProvider('https://fuckingfast.net/f/abc123'), 'buzzheavier');
});

test('CDN RFF (dl.fuckingfast.co) → direct (déjà le fichier)', () => {
  assert.strictEqual(detectDownloadProvider('https://dl.fuckingfast.co/file.zip'), 'direct');
});

test('CDN Buzzheavier (ts.buzzheavier.com) → direct', () => {
  assert.strictEqual(detectDownloadProvider('https://ts.buzzheavier.com/file.zip'), 'direct');
});

test('MegaDB', () => {
  assert.strictEqual(detectDownloadProvider('https://megadb.net/dl/file'), 'megadb');
});

test('Rootz', () => {
  assert.strictEqual(detectDownloadProvider('https://rootz.so/dl/file'), 'rootz');
});

test('AnkerGames', () => {
  assert.strictEqual(detectDownloadProvider('https://ankergames.net/dl/file'), 'ankergames');
});

test('Torrent magnet', () => {
  assert.strictEqual(detectDownloadProvider('magnet:?xt=urn:btih:abc'), 'torrent');
});

test('Torrent .torrent', () => {
  assert.strictEqual(detectDownloadProvider('https://example.com/file.torrent'), 'torrent');
});

// ── downloadProviderLabel ───────────────────────────────────────

console.log('\ndownloadProviderLabel');

test('Buzzheavier avec URL non-RFF → "Buzzheavier"', () => {
  const label = downloadProviderLabel('buzzheavier', 'https://buzzheavier.com/abc');
  assert.strictEqual(label, 'Buzzheavier');
});

test('Buzzheavier avec URL fuckingfast.co → "Really Fucking Fast"', () => {
  const label = downloadProviderLabel('buzzheavier', 'https://fuckingfast.co/f/abc');
  assert.strictEqual(label, 'Really Fucking Fast');
});

test('Buzzheavier avec URL fuckingfast.net → "Really Fucking Fast"', () => {
  const label = downloadProviderLabel('buzzheavier', 'https://fuckingfast.net/f/abc');
  assert.strictEqual(label, 'Really Fucking Fast');
});

test('Buzzheavier avec CDN dl.fuckingfast.co → "Really Fucking Fast"', () => {
  const label = downloadProviderLabel('buzzheavier', 'https://dl.fuckingfast.co/file.zip');
  assert.strictEqual(label, 'Really Fucking Fast');
});

test('GoFile → "GoFile"', () => {
  assert.strictEqual(downloadProviderLabel('gofile', 'https://gofile.io/d/x'), 'GoFile');
});

test('Rootz → "Rootz"', () => {
  assert.strictEqual(downloadProviderLabel('rootz', 'https://rootz.so/x'), 'Rootz');
});

test('MegaDB → "MegaDB"', () => {
  assert.strictEqual(downloadProviderLabel('megadb', 'https://megadb.net/x'), 'MegaDB');
});

test('AnkerGames → "AnkerGames"', () => {
  assert.strictEqual(downloadProviderLabel('ankergames', 'https://ankergames.net/x'), 'AnkerGames');
});

// ── isReallyFuckingFastUrl ──────────────────────────────────────

console.log('\nisReallyFuckingFastUrl');

test('fuckingfast.co → true', () => {
  assert.strictEqual(isReallyFuckingFastUrl('https://fuckingfast.co/f/abc'), true);
});

test('fuckingfast.net → true', () => {
  assert.strictEqual(isReallyFuckingFastUrl('https://fuckingfast.net/f/abc'), true);
});

test('dl.fuckingfast.co (CDN) → true', () => {
  assert.strictEqual(isReallyFuckingFastUrl('https://dl.fuckingfast.co/file.zip'), true);
});

test('fafda.to (CDN RFF) → true', () => {
  assert.strictEqual(isReallyFuckingFastUrl('https://fafda.to/file.zip'), true);
});

test('buzzheavier.com → false (pas RFF)', () => {
  assert.strictEqual(isReallyFuckingFastUrl('https://buzzheavier.com/abc'), false);
});

// ── isBuzzheavierUrl ────────────────────────────────────────────

console.log('\nisBuzzheavierUrl');

test('buzzheavier.com → true', () => {
  assert.strictEqual(isBuzzheavierUrl('https://buzzheavier.com/abc'), true);
});

test('fuckingfast.co (page) → true (RFF fait partie de la famille)', () => {
  assert.strictEqual(isBuzzheavierUrl('https://fuckingfast.co/f/abc'), true);
});

test('dl.fuckingfast.co (CDN) → false (déjà le fichier)', () => {
  assert.strictEqual(isBuzzheavierUrl('https://dl.fuckingfast.co/file.zip'), false);
});

test('ts.buzzheavier.com (CDN) → false', () => {
  assert.strictEqual(isBuzzheavierUrl('https://ts.buzzheavier.com/file.zip'), false);
});

// ── extractHosterFileId ─────────────────────────────────────────

console.log('\nextractHosterFileId');

test('fuckingfast.co/f/abc123 → abc123', () => {
  assert.strictEqual(extractHosterFileId('https://fuckingfast.co/f/abc123'), 'abc123');
});

test('fuckingfast.co/f/abc123/go → abc123', () => {
  assert.strictEqual(extractHosterFileId('https://fuckingfast.co/f/abc123/go'), 'abc123');
});

test('buzzheavier.com/abc123 → abc123', () => {
  assert.strictEqual(extractHosterFileId('https://buzzheavier.com/abc123'), 'abc123');
});

// ── Cohérence des constantes exportées ──────────────────────────

console.log('\nconstantes');

test('REALLY_FAST_DOMAINS inclut fuckingfast.co', () => {
  assert.ok(REALLY_FAST_DOMAINS.includes('fuckingfast.co'));
});

test('REALLY_FAST_DOMAINS inclut fuckingfast.net', () => {
  assert.ok(REALLY_FAST_DOMAINS.includes('fuckingfast.net'));
});

test('BUZZHEAVIER_DOMAINS inclut fuckingfast.co', () => {
  assert.ok(BUZZHEAVIER_DOMAINS.includes('fuckingfast.co'));
});

test('BUZZHEAVIER_CDN_DOMAINS inclut dl.fuckingfast.co', () => {
  assert.ok(BUZZHEAVIER_CDN_DOMAINS.includes('dl.fuckingfast.co'));
});

// ── Liens `/dl/` servis par l'hôte de partage (Cloudflare) ────────────────
//Ils doivent passer par le résolveur Buzzheavier (session Electron) et non
//par « direct », dont la sonde `fetch` de Node reçoit un 403.

test('fuckingfast.co/dl/<jeton> → buzzheavier (hôte de partage protégé)', () => {
  assert.strictEqual(detectDownloadProvider('https://fuckingfast.co/dl/abc123'), 'buzzheavier');
});

test('bzzhr.to/dl/<jeton> → buzzheavier', () => {
  assert.strictEqual(detectDownloadProvider('https://bzzhr.to/dl/abc123'), 'buzzheavier');
});

test('dl.fuckingfast.co/dl/<jeton> → direct (vrai CDN, sans défi)', () => {
  assert.strictEqual(detectDownloadProvider('https://dl.fuckingfast.co/dl/abc123'), 'direct');
});

test('isBuzzheavierCdnUrl reconnaît /dl/ sur l’hôte de partage', () => {
  assert.strictEqual(isBuzzheavierCdnUrl('https://fuckingfast.co/dl/abc123'), true);
});

test('isBuzzheavierCdnUrl reconnaît le CDN 2026 dl.xh.ax', () => {
  assert.strictEqual(isBuzzheavierCdnUrl('https://dl.xh.ax/d/abc123?v=token'), true);
});

// ── Résumé ──────────────────────────────────────────────────────

console.log(`\n${passed} passé(s), ${failed} échoué(s)\n`);
if (failed > 0) process.exit(1);
