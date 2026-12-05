// [rework] Test du module pur renderer/scripts/download-phases.js (module ES chargé via une URL data:)
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');

const GiB = 1024 ** 3;
let mod;
test.before(async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'scripts', 'download-phases.js'), 'utf8');
  mod = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
});

test('phaseFromStatus : chaque statut du processus principal a sa phase', () => {
  assert.strictEqual(mod.phaseFromStatus('searching'), 'downloading');
  assert.strictEqual(mod.phaseFromStatus('verifying'), 'verifying');
  assert.strictEqual(mod.phaseFromStatus('extracting'), 'extracting');
  assert.strictEqual(mod.phaseFromStatus('installing'), 'installing');
  assert.strictEqual(mod.phaseFromStatus('extract-failed'), 'error');
  assert.strictEqual(mod.phaseFromStatus(undefined, 'extracting'), 'extracting');
});

test('phaseLabelKey : le statut suit la phase, pas le téléchargement', () => {
  assert.strictEqual(mod.phaseLabelKey('downloading'), 'download.descargando');
  assert.strictEqual(mod.phaseLabelKey('extracting'), 'download.descomprimiendo');
  assert.strictEqual(mod.phaseLabelKey('extracting', { extractPhase: 'repair' }), 'download.reparando');
  assert.strictEqual(mod.phaseLabelKey('installing'), 'download.instalando');
  assert.strictEqual(mod.phaseLabelKey('verifying'), 'download.verificando');
  assert.strictEqual(mod.phaseLabelKey('done'), 'download.completado');
});

test('phaseStepIndex et indéterminé', () => {
  assert.deepStrictEqual(mod.PHASE_STEPS, ['downloading', 'verifying', 'extracting', 'installing', 'done']);
  assert.strictEqual(mod.phaseStepIndex('paused'), 0);
  assert.strictEqual(mod.phaseStepIndex('extracting'), 2);
  assert.strictEqual(mod.phaseStepIndex('error'), -1);
  assert.strictEqual(mod.phaseIsIndeterminate('installing'), true);
  assert.strictEqual(mod.phaseIsIndeterminate('extracting', 0), true);
  assert.strictEqual(mod.phaseIsIndeterminate('extracting', 12), false);
  assert.strictEqual(mod.phaseIsIndeterminate('downloading'), false);
});

test('etaFromProgress : temps restant de la décompression', () => {
  //De 20 % à 50 % en 180 s (1/6 %/s) → 50 % restants = 300 s
  assert.strictEqual(Math.round(mod.etaFromProgress({ startPercent: 20, startedAt: 0, percent: 50, now: 180000 })), 300);
  assert.strictEqual(mod.etaFromProgress({ startPercent: 10, startedAt: 0, percent: 10.5, now: 60000 }), 0);
  assert.strictEqual(mod.etaFromProgress({ startPercent: 0, startedAt: 0, percent: 50, now: 1000 }), 0);
  assert.strictEqual(mod.etaFromProgress({ startPercent: 0, startedAt: 0, percent: 100, now: 60000 }), 0);
});

test('formatSize : même unité partout, deux décimales, « Go » en français', () => {
  assert.strictEqual(mod.formatSize(Math.round(147.4 * GiB), 'fr'), '147,40 Go');
  assert.strictEqual(mod.formatSize(Math.round(148.91 * GiB), 'en'), '148.91 GB');
  assert.strictEqual(mod.formatSize(512 * 1024 ** 2, 'fr'), '512,00 Mo');
  assert.strictEqual(mod.formatSize(0, 'fr'), '0 Mo');
  assert.strictEqual(mod.formatSize(2 * 1024 ** 4, 'es'), '2,00 TB');
  assert.strictEqual(mod.formatSpeed(25 * 1024 ** 2, 'en'), '25.00 MB/s');
});

test('sizeLabelToBytes (renderer) = même lecture que le processus principal', () => {
  const main = require('./download-progress');
  for (const label of ['147.4 GB', '147,4 Go', '900 MB', '1,234.5 GB', '2 TiB', 'n/a']) {
    assert.strictEqual(mod.sizeLabelToBytes(label), main.sizeLabelToBytes(label), label);
  }
  //Aller-retour : l'annonce du catalogue s'affiche telle quelle
  assert.strictEqual(mod.formatSize(mod.sizeLabelToBytes('147.4 GB'), 'fr'), '147,40 Go');
});

test('diskNeed : archive + installé, ou estimation archive × 2', () => {
  assert.deepStrictEqual(mod.diskNeed({ archiveBytes: 150 * GiB, installedBytes: 200 * GiB }), { needBytes: 350 * GiB, estimated: false });
  assert.deepStrictEqual(mod.diskNeed({ archiveBytes: 150 * GiB }), { needBytes: 300 * GiB, estimated: true });
  assert.deepStrictEqual(mod.diskNeed({}), { needBytes: 0, estimated: true });
  assert.strictEqual(mod.diskIsShort(300 * GiB, 120 * GiB), true);
  assert.strictEqual(mod.diskIsShort(300 * GiB, 500 * GiB), false);
  assert.strictEqual(mod.diskIsShort(300 * GiB, null), false);
});

test('downloadSpaceCheck : bloque si le disque est trop petit, déduit les parties déjà téléchargées', () => {
  //GTA VI : 147 Go d'archive, installé inconnu → ~294 Go ; 120 Go libres → il manque 174 Go.
  const short = mod.downloadSpaceCheck({ archiveBytes: 147 * GiB, freeBytes: 120 * GiB });
  assert.strictEqual(short.short, true);
  assert.strictEqual(short.requiredBytes, 294 * GiB);
  assert.strictEqual(short.missingBytes, 174 * GiB);
  assert.strictEqual(short.estimated, true);
  //Reprise : 100 Go déjà là → il faut 194 Go.
  const resume = mod.downloadSpaceCheck({ archiveBytes: 147 * GiB, installedBytes: 150 * GiB, alreadyBytes: 100 * GiB, freeBytes: 200 * GiB });
  assert.strictEqual(resume.requiredBytes, 197 * GiB);
  assert.strictEqual(resume.short, false);
  //Déjà téléchargé ne dépasse jamais l'archive ; espace libre inconnu → jamais bloquant.
  assert.strictEqual(mod.downloadSpaceCheck({ archiveBytes: 10 * GiB, alreadyBytes: 50 * GiB, freeBytes: 0 }).requiredBytes, 10 * GiB);
  assert.strictEqual(mod.downloadSpaceCheck({ archiveBytes: 147 * GiB, freeBytes: null }).short, false);
  assert.strictEqual(mod.downloadSpaceCheck({ freeBytes: 0 }).short, false);
});

test('[rework] espace : contenu déjà décompressé déduit ; prêt à installer = taille installée seulement', () => {
  //GTA VI chez l'ami : 147 Go d'archive + 150 Go de repack déjà là → plus rien à trouver.
  const deja = mod.downloadSpaceCheck({ archiveBytes: 147 * GiB, alreadyBytes: 147 * GiB, extractedBytes: 150 * GiB, freeBytes: 96 * GiB });
  assert.strictEqual(deja.requiredBytes, 0);
  assert.strictEqual(deja.short, false);
  //Seul le repack décompressé est là (archives supprimées) : seule la part « téléchargement » reste.
  assert.strictEqual(mod.downloadSpaceCheck({ archiveBytes: 147 * GiB, extractedBytes: 150 * GiB, freeBytes: 0 }).requiredBytes, 147 * GiB);
  //Prêt à installer : estimation repack × 1,5 ; 147 Go de volumes libérés sur le même lecteur.
  const s = mod.localSpaceCheck({ state: 'pret-a-installer', installEstimateBytes: 225 * GiB, redundantBytes: 147 * GiB, freeBytes: 96 * GiB, sameDrive: true });
  assert.strictEqual(s.requiredBytes, 225 * GiB);
  assert.strictEqual(s.estimated, true);
  assert.strictEqual(s.short, false);
  const autre = mod.localSpaceCheck({ state: 'pret-a-installer', installedBytes: 209 * GiB, redundantBytes: 147 * GiB, freeBytes: 96 * GiB, sameDrive: false });
  assert.strictEqual(autre.estimated, false);
  assert.strictEqual(autre.missingBytes, 113 * GiB);
  assert.strictEqual(mod.localSpaceCheck({ state: 'archives-a-extraire', extractBytes: 10, freeBytes: null }).short, false);
});
