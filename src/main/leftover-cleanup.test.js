// [rework] Tests du nettoyage des restes de téléchargement (leftover-cleanup.js + exécution sur un dossier temporaire).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const lc = require('./leftover-cleanup');
const run = require('./leftover-cleanup-run');

const GiB = 1024 ** 3;
const ROOT = path.resolve(os.tmpdir(), 'pl-jeux-factices');
const GAME = path.join(ROOT, 'Grand Theft Auto VI');
const EXE = path.join(GAME, 'Grand Theft Auto VI', 'AmericasLauncher.exe');
const f = (rel, size) => ({ path: path.join(GAME, rel), size, mtimeMs: Date.parse('2026-12-01T10:00:00Z'), isDir: false });
const AT = '2026-12-01T12:00:00Z'; //extraction enregistrée après le téléchargement
const T0 = Date.parse('2026-12-01T10:00:00Z');
const d = (rel) => ({ path: path.join(GAME, rel), size: 0, isDir: true });
const installed = { instalado: 1, install_stage: null, ruta_ejecutable: EXE, exeExists: true };

//Dossier type de l'ami : jeu extrait + 3 volumes RAR oubliés à la racine.
function rarLayout() {
  return [
    f('gta6.part1.rar', 50 * GiB), f('gta6.part2.rar', 50 * GiB), f('gta6.part3.rar', 47 * GiB),
    f('Read Me.txt', 1919), f('Run Me!.bat', 1549),
    d('Grand Theft Auto VI'), f(path.join('Grand Theft Auto VI', 'AmericasLauncher.exe'), 163859504),
    d(path.join('Grand Theft Auto VI', 'game')), f(path.join('Grand Theft Auto VI', 'game', 'levels.rpf'), 76 * GiB)
  ];
}
const verified = { [path.join(GAME, 'gta6.part1.rar')]: { ok: true, ratio: 1 } };

test('archiveVolumeInfo : volumes d\'une même archive regroupés, premier volume repéré', () => {
  assert.deepStrictEqual(lc.archiveVolumeInfo('jeu.part01.rar'), { key: 'jeu|partrar', first: true });
  assert.deepStrictEqual(lc.archiveVolumeInfo('jeu.part12.rar'), { key: 'jeu|partrar', first: false });
  assert.deepStrictEqual(lc.archiveVolumeInfo('jeu.7z.001'), { key: 'jeu|7zsplit', first: true });
  assert.deepStrictEqual(lc.archiveVolumeInfo('jeu.r07'), { key: 'jeu|rar', first: false });
  assert.deepStrictEqual(lc.archiveVolumeInfo('jeu.z01'), { key: 'jeu|zip', first: false });
  assert.deepStrictEqual(lc.archiveVolumeInfo('jeu.002'), { key: 'jeu|split', first: false });
  assert.strictEqual(lc.archiveVolumeInfo('levels.rpf'), null);
  assert.strictEqual(lc.archiveVolumeInfo('fg-01.bin'), null);
});

test('extraction terminée + RAR multi-volumes confirmé par 7z : tous les volumes supprimés', () => {
  const first = lc.planLeftoverCleanup({ gameDir: GAME, entries: rarLayout(), game: installed });
  assert.deepStrictEqual(first.deletions, []);
  assert.deepStrictEqual(first.needsListing, [path.join(GAME, 'gta6.part1.rar')]);
  const plan = lc.planLeftoverCleanup({ gameDir: GAME, entries: rarLayout(), game: installed, verifications: verified });
  assert.deepStrictEqual(plan.deletions.map((x) => path.basename(x.path)).sort(), ['gta6.part1.rar', 'gta6.part2.rar', 'gta6.part3.rar']);
  assert.strictEqual(plan.freedBytes, 147 * GiB);
  assert.strictEqual(plan.status, 'a-nettoyer');
});

test('extraction non enregistrée comme terminée : rien n\'est supprimé', () => {
  for (const game of [
    null,
    { ...installed, instalado: 0 },
    { ...installed, install_stage: 'installer_pending' },
    { ...installed, exeExists: false },
    { ...installed, ruta_ejecutable: '' }
  ]) {
    const plan = lc.planLeftoverCleanup({ gameDir: GAME, entries: rarLayout(), game, verifications: verified });
    assert.deepStrictEqual(plan.deletions, [], JSON.stringify(game));
  }
  //Registre de l'app : extraction pas terminée.
  const record = { gameDir: GAME, extracted: false, archives: [path.join(GAME, 'gta6.part2.rar')] };
  assert.deepStrictEqual(lc.planLeftoverCleanup({ gameDir: GAME, entries: rarLayout(), record }).deletions, []);
});

test('contenu de l\'archive absent du disque (7z) ou premier volume manquant : on garde', () => {
  const bad = { [path.join(GAME, 'gta6.part1.rar')]: { ok: false, ratio: 0.2 } };
  assert.deepStrictEqual(lc.planLeftoverCleanup({ gameDir: GAME, entries: rarLayout(), game: installed, verifications: bad }).deletions, []);
  const sansPremier = rarLayout().filter((e) => !/part1\.rar$/.test(e.path));
  const plan = lc.planLeftoverCleanup({ gameDir: GAME, entries: sansPremier, game: installed, verifications: verified });
  assert.deepStrictEqual(plan.deletions, []);
  assert.ok(plan.kept.every((k) => k.reason === 'premier-volume-absent'));
});

test('exécutable du jeu hors du dossier de l\'archive : contenu extrait introuvable, on garde', () => {
  const ailleurs = { ...installed, ruta_ejecutable: path.join(ROOT, 'Autre', 'jeu.exe') };
  const plan = lc.planLeftoverCleanup({ gameDir: GAME, entries: rarLayout(), game: ailleurs, verifications: verified });
  assert.deepStrictEqual(plan.deletions, []);
});

test('verifyExtracted : ≥ 90 % des octets présents avec la même taille', () => {
  const listing = [
    { name: 'Grand Theft Auto VI\\game\\levels.rpf', size: 1000 },
    { name: 'Grand Theft Auto VI\\Data\\runners.json', size: 10 },
    { name: 'Grand Theft Auto VI\\game', size: 0, isDir: true }
  ];
  const ok = lc.verifyExtracted(listing, (rel) => (/levels/.test(rel) ? 1000 : 25)); //runners.json modifié par un mod
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.matchedFiles, 1);
  const ko = lc.verifyExtracted(listing, () => null);
  assert.strictEqual(ko.ok, false);
  assert.strictEqual(lc.verifyExtracted([], () => 1).ok, false);
});

test('FitGirl : setup.exe, fg-*.bin et MD5 gardés sans installation enregistrée ailleurs', () => {
  const repack = path.join(GAME, 'Grand Theft Auto VI [FitGirl Repack]');
  const entries = [
    d('Grand Theft Auto VI [FitGirl Repack]'),
    { path: path.join(repack, 'setup.exe'), size: 6 * 1024 ** 2, mtimeMs: T0, isDir: false },
    { path: path.join(repack, 'fg-01.bin'), size: 4 * GiB, mtimeMs: T0, isDir: false },
    { path: path.join(repack, 'fg-02.bin'), size: 4 * GiB, mtimeMs: T0, isDir: false },
    { path: path.join(repack, 'MD5'), size: 0, isDir: true },
    { path: path.join(repack, 'MD5', 'fitgirl-bins.md5'), size: 900, mtimeMs: T0, isDir: false }
  ];
  const destino = path.join(path.parse(ROOT).root, 'Jeux installes', 'Grand Theft Auto VI');
  const gameAilleurs = { ...installed, ruta_ejecutable: path.join(destino, 'GTA6.exe') };
  //Sans registre : rien.
  let plan = lc.planLeftoverCleanup({ gameDir: GAME, entries, game: gameAilleurs });
  assert.deepStrictEqual(plan.deletions, []);
  assert.ok(plan.kept.some((k) => /fg-01\.bin$/.test(k.path) && k.reason === 'installeur'));
  //Installeur lancé mais fin non enregistrée : rien.
  const record = { gameDir: GAME, extracted: false, installer: { setupPath: path.join(repack, 'setup.exe'), destino, finished: false, at: AT } };
  assert.deepStrictEqual(lc.planLeftoverCleanup({ gameDir: GAME, entries, game: gameAilleurs, record }).deletions, []);
  //Installé dans le dossier du repack lui-même : rien.
  const memeDossier = { ...record, installer: { ...record.installer, finished: true, destino: repack } };
  assert.deepStrictEqual(lc.planLeftoverCleanup({ gameDir: GAME, entries, game: { ...installed, ruta_ejecutable: path.join(repack, 'GTA6.exe') }, record: memeDossier }).deletions, []);
  //Installé ailleurs, fin enregistrée, exécutable présent : les données d'installeur partent.
  const fini = { ...record, installer: { ...record.installer, finished: true } };
  plan = lc.planLeftoverCleanup({ gameDir: GAME, entries, game: gameAilleurs, record: fini });
  assert.deepStrictEqual(plan.deletions.map((x) => path.basename(x.path)).sort(), ['fg-01.bin', 'fg-02.bin', 'fitgirl-bins.md5', 'setup.exe']);
  //Repack retéléchargé après l'installation (fichiers plus récents) : gardé.
  const recents = entries.map((e) => (e.isDir ? e : { ...e, mtimeMs: Date.parse('2026-12-04T10:00:00Z') }));
  assert.deepStrictEqual(lc.planLeftoverCleanup({ gameDir: GAME, entries: recents, game: gameAilleurs, record: fini }).deletions, []);
  //… mais pas si l'exécutable installé a disparu.
  assert.deepStrictEqual(lc.planLeftoverCleanup({ gameDir: GAME, entries, game: { ...gameAilleurs, exeExists: false }, record: fini }).deletions, []);
});

test('rien à supprimer : dossier de jeu propre, .zip de données du jeu en profondeur ignoré', () => {
  const entries = [
    d('Grand Theft Auto VI'), f(path.join('Grand Theft Auto VI', 'AmericasLauncher.exe'), 100),
    d(path.join('Grand Theft Auto VI', 'game')), f(path.join('Grand Theft Auto VI', 'game', 'data.zip'), 5 * GiB),
    f('Read Me.txt', 10)
  ];
  const plan = lc.planLeftoverCleanup({ gameDir: GAME, entries, game: installed, verifications: verified });
  assert.deepStrictEqual(plan.deletions, []);
  assert.deepStrictEqual(plan.needsListing, []);
  assert.strictEqual(plan.freedBytes, 0);
});

test('fichiers hors du dossier du jeu, racine du lecteur, racine de bibliothèque : jamais', () => {
  const dehors = path.join(ROOT, 'Autre jeu', 'autre.part1.rar');
  const record = { gameDir: GAME, extracted: true, at: AT, archives: [dehors, path.join(GAME, '..', 'Autre jeu', 'x.rar')] };
  const entries = [...rarLayout(), { path: dehors, size: 9 * GiB, isDir: false }];
  const plan = lc.planLeftoverCleanup({ gameDir: GAME, entries, game: installed, record });
  assert.ok(plan.deletions.every((x) => lc.isInside(GAME, x.path)));
  assert.ok(plan.kept.some((k) => k.path === dehors && k.reason === 'hors-du-dossier'));
  const racine = path.parse(GAME).root;
  assert.strictEqual(lc.planLeftoverCleanup({ gameDir: racine, entries, game: installed, verifications: verified }).deletions.length, 0);
  assert.strictEqual(lc.planLeftoverCleanup({ gameDir: GAME, entries, game: installed, verifications: verified, forbiddenDirs: [GAME] }).status, 'racine-bibliotheque');
});

test('registre de l\'app : volumes listés après une extraction vérifiée supprimés, exécutable jamais', () => {
  const record = { gameDir: GAME, extracted: true, at: AT, archives: [path.join(GAME, 'gta6.part2.rar'), path.join(GAME, 'gta6.part3.rar'), EXE] };
  const plan = lc.planLeftoverCleanup({ gameDir: GAME, entries: rarLayout(), record });
  assert.deepStrictEqual(plan.deletions.map((x) => path.basename(x.path)).sort(), ['gta6.part2.rar', 'gta6.part3.rar']);
  assert.ok(plan.kept.some((k) => k.path === EXE));
});

test('nouveau téléchargement du même jeu : volume plus récent que le registre gardé, .part en cours = rien', () => {
  const record = { gameDir: GAME, extracted: true, at: AT, archives: [path.join(GAME, 'gta6.part2.rar'), path.join(GAME, 'gta6.part3.rar')] };
  const entries = rarLayout().map((e) => (/part3\.rar$/.test(e.path) ? { ...e, mtimeMs: Date.parse('2026-12-05T09:00:00Z') } : e));
  const plan = lc.planLeftoverCleanup({ gameDir: GAME, entries, record });
  assert.deepStrictEqual(plan.deletions.map((x) => path.basename(x.path)), ['gta6.part2.rar']);
  assert.ok(plan.kept.some((k) => /part3\.rar$/.test(k.path) && k.reason === 'plus-recent-que-le-registre'));
  const enCours = [...rarLayout(), f('gta6.part4.rar.part', GiB), f('gta6.part4.rar.part.state.json', 100)];
  const bloque = lc.planLeftoverCleanup({ gameDir: GAME, entries: enCours, game: installed, record, verifications: verified });
  assert.deepStrictEqual(bloque.deletions, []);
  assert.strictEqual(bloque.status, 'telechargement-inacheve');
});

test('exécution réelle sur un dossier temporaire : suppression, journal, fichier modifié gardé', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-nettoyage-'));
  const userData = path.join(tmp, 'data');
  const game = path.join(tmp, 'Jeu');
  fs.mkdirSync(path.join(game, 'Jeu'), { recursive: true });
  fs.mkdirSync(userData);
  fs.writeFileSync(path.join(game, 'Jeu', 'jeu.exe'), 'exe');
  fs.writeFileSync(path.join(game, 'jeu.part1.rar'), Buffer.alloc(1000));
  fs.writeFileSync(path.join(game, 'jeu.part2.rar'), Buffer.alloc(500));
  try {
    const record = { id: 'dl-1', gameDir: game, extracted: true, at: new Date(Date.now() + 60000).toISOString(), archives: [path.join(game, 'jeu.part1.rar'), path.join(game, 'jeu.part2.rar')] };
    run.upsertRecord(userData, record);
    assert.strictEqual(run.readRecords(userData).records.length, 1);
    const target = { name: 'Jeu', gameDir: game, game: { instalado: 1, ruta_ejecutable: path.join(game, 'Jeu', 'jeu.exe') }, record };
    const dry = await run.runCleanup({ targets: [target], userDataDir: userData, dryRun: true });
    assert.strictEqual(dry.totalBytes, 1500);
    assert.ok(fs.existsSync(path.join(game, 'jeu.part1.rar')), 'simulation : rien supprimé');
    const busy = await run.runCleanup({ targets: [target], userDataDir: userData, isBusy: () => true });
    assert.strictEqual(busy.aborted, true);
    assert.ok(fs.existsSync(path.join(game, 'jeu.part1.rar')), 'téléchargement actif : rien supprimé');
    const report = await run.runCleanup({ targets: [target], userDataDir: userData });
    assert.strictEqual(report.totalBytes, 1500);
    assert.ok(!fs.existsSync(path.join(game, 'jeu.part1.rar')));
    assert.ok(fs.existsSync(path.join(game, 'Jeu', 'jeu.exe')));
    const log = fs.readFileSync(path.join(userData, run.LOG_FILE), 'utf8');
    assert.match(log, /SUPPRIME 1000 o .*jeu\.part1\.rar/);
    assert.match(log, /BILAN Jeu : 2 fichier\(s\), 1500 o/);
    fs.writeFileSync(path.join(userData, run.FLAG_FILE), '1');
    assert.strictEqual(run.consumeUpdateFlag(userData), true);
    assert.strictEqual(run.consumeUpdateFlag(userData), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── [rework] Repack FitGirl décompressé, JAMAIS installé, sans registre (cas réel de l'ami) ──
const ready = require('./ready-install');
const MB = 1024 ** 2;
const VOL = 2048000 * 1024; //volumes de 2 048 000 Ko
function fitgirlNonInstalle() {
  const out = [];
  for (let i = 1; i <= 76; i += 1) out.push(f(`Grand_Theft_Auto_VI_Xbox_Recompile_-_FitGirl.part${String(i).padStart(2, '0')}.rar`, VOL));
  out.push(f('setup.exe', 6 * MB), d('MD5'), f(path.join('MD5', 'fitgirl-bins.md5'), 900), f(path.join('MD5', 'QuickSFV.EXE'), 100000));
  for (let i = 1; i <= 6; i += 1) out.push(f(`fg-0${i}.bin`, 25 * GiB));
  return out;
}
//Contenu de l'archive tel que 7z le liste : le repack lui-même.
function listingRepack() {
  const l = [{ name: 'setup.exe', size: 6 * MB }, { name: 'MD5', size: 0, isDir: true }, { name: 'MD5\\fitgirl-bins.md5', size: 900 }, { name: 'MD5\\QuickSFV.EXE', size: 100000 }];
  for (let i = 1; i <= 6; i += 1) l.push({ name: `fg-0${i}.bin`, size: 25 * GiB });
  return l;
}
const PREMIER = path.join(GAME, 'Grand_Theft_Auto_VI_Xbox_Recompile_-_FitGirl.part01.rar');
const disque = (entries) => {
  const m = new Map(entries.filter((e) => !e.isDir).map((e) => [path.relative(GAME, e.path).toLowerCase(), e.size]));
  return (rel) => m.get(String(rel).replace(/[\\/]+/g, path.sep).toLowerCase()) ?? null;
};

test('FitGirl décompressé non installé + 76 volumes RAR : 7z prouve tout → volumes supprimés, setup.exe / fg-*.bin / MD5 gardés', () => {
  const entries = fitgirlNonInstalle();
  const first = lc.planLeftoverCleanup({ gameDir: GAME, entries, game: null, record: null });
  assert.deepStrictEqual(first.deletions, []);
  assert.deepStrictEqual(first.needsListing, [PREMIER]);
  assert.strictEqual(first.status, 'a-verifier');
  const check = lc.verifyExtracted(listingRepack(), disque(entries));
  assert.strictEqual(check.complete, true);
  const plan = lc.planLeftoverCleanup({ gameDir: GAME, entries, verifications: { [PREMIER]: check } });
  assert.strictEqual(plan.deletions.length, 76);
  assert.ok(plan.deletions.every((x) => /\.part\d+\.rar$/.test(x.path) && x.reason === 'volume-extrait-prouve-7z'));
  assert.strictEqual(plan.freedBytes, 76 * VOL);
  for (const keep of ['setup.exe', 'fg-01.bin', 'fg-06.bin', 'fitgirl-bins.md5', 'QuickSFV.EXE']) {
    assert.ok(!plan.deletions.some((x) => path.basename(x.path) === keep), keep);
    assert.ok(plan.kept.some((k) => path.basename(k.path) === keep), `${keep} gardé`);
  }
  //Même jeu dans la bibliothèque mais « installer_pending » / jamais lancé : même résultat.
  const pending = { instalado: 0, install_stage: 'installer_pending', ruta_ejecutable: '', exeExists: false };
  assert.strictEqual(lc.planLeftoverCleanup({ gameDir: GAME, entries, game: pending, verifications: { [PREMIER]: check } }).deletions.length, 76);
});

test('FitGirl non installé : un fichier extrait manquant ou de taille différente → rien supprimé', () => {
  const entries = fitgirlNonInstalle();
  const sansBin = entries.filter((e) => !/fg-06\.bin$/.test(e.path));
  const tronque = entries.map((e) => (/fg-03\.bin$/.test(e.path) ? { ...e, size: e.size - 1 } : e));
  const sansMd5 = entries.filter((e) => !/fitgirl-bins\.md5$/.test(e.path));
  for (const [nom, layout] of [['fg-06 absent', sansBin], ['fg-03 tronqué', tronque], ['md5 absent (petit fichier)', sansMd5]]) {
    const check = lc.verifyExtracted(listingRepack(), disque(layout));
    assert.strictEqual(check.complete, false, nom);
    const plan = lc.planLeftoverCleanup({ gameDir: GAME, entries: layout, verifications: { [PREMIER]: check } });
    assert.deepStrictEqual(plan.deletions, [], nom);
    assert.ok(plan.kept.some((k) => /part01\.rar$/.test(k.path) && k.reason === 'extraction-non-confirmee'), nom);
  }
  //7z incapable de lister (archive chiffrée / volume manquant) : rien.
  const illisible = { ok: false, complete: false, listedFiles: 0, matchedFiles: 0, listedBytes: 0, matchedBytes: 0, ratio: 0 };
  assert.deepStrictEqual(lc.planLeftoverCleanup({ gameDir: GAME, entries, verifications: { [PREMIER]: illisible } }).deletions, []);
  //Ancienne preuve « ≥ 90 % » sans `complete` : insuffisante pour un jeu non installé.
  assert.deepStrictEqual(lc.planLeftoverCleanup({ gameDir: GAME, entries, verifications: { [PREMIER]: { ok: true, ratio: 0.95 } } }).deletions, []);
  //Téléchargement en cours dans le dossier : rien, même avec la preuve.
  const enCours = [...entries, f('Grand_Theft_Auto_VI_Xbox_Recompile_-_FitGirl.part77.rar.part', GiB)];
  const check = lc.verifyExtracted(listingRepack(), disque(entries));
  assert.strictEqual(lc.planLeftoverCleanup({ gameDir: GAME, entries: enCours, verifications: { [PREMIER]: check } }).status, 'telechargement-inacheve');
});

test('détection « prêt à installer » : repack FitGirl décompressé + RAR prouvés redondants', () => {
  const entries = fitgirlNonInstalle();
  const first = ready.decideLocalState({ gameDir: GAME, entries });
  assert.strictEqual(first.state, 'a-verifier');
  assert.deepStrictEqual(first.needsListing, [PREMIER]);
  const check = lc.verifyExtracted(listingRepack(), disque(entries));
  const res = ready.decideLocalState({ gameDir: GAME, entries, verifications: { [PREMIER]: check } });
  assert.strictEqual(res.state, 'pret-a-installer');
  assert.strictEqual(res.flavor, 'fitgirl');
  assert.strictEqual(res.setupPath, path.join(GAME, 'setup.exe'));
  assert.strictEqual(res.redundantBytes, 76 * VOL);
  assert.strictEqual(res.redundantVolumes, 76);
  assert.strictEqual(res.installEstimateBytes, Math.round(res.repackBytes * 1.5));
  //Sans archives : prêt aussi ; fg-04 manquant : incomplet.
  const sansRar = entries.filter((e) => !/\.rar$/.test(e.path));
  assert.strictEqual(ready.decideLocalState({ gameDir: GAME, entries: sansRar }).state, 'pret-a-installer');
  assert.strictEqual(ready.decideLocalState({ gameDir: GAME, entries: sansRar.filter((e) => !/fg-04/.test(e.path)) }).state, 'incomplet');
  //Archive lisible mais repack pas entièrement extrait : « Décompresser et installer ».
  const partiel = entries.filter((e) => !/fg-06\.bin$/.test(e.path));
  const ko = lc.verifyExtracted(listingRepack(), disque(partiel));
  const re = ready.decideLocalState({ gameDir: GAME, entries: partiel, verifications: { [PREMIER]: ko } });
  assert.strictEqual(re.state, 'archives-a-extraire');
  assert.strictEqual(re.firstArchive, PREMIER);
  //Seulement des archives, complètes et lisibles : à extraire ; volume 40 manquant : incomplet.
  const archivesSeules = entries.filter((e) => /\.rar$/.test(e.path));
  const aExtraire = ready.decideLocalState({ gameDir: GAME, entries: archivesSeules, verifications: { [PREMIER]: lc.verifyExtracted(listingRepack(), () => null) } });
  assert.strictEqual(aExtraire.state, 'archives-a-extraire');
  assert.strictEqual(aExtraire.extractBytes, 6 * 25 * GiB + 6 * MB + 900 + 100000);
  assert.strictEqual(ready.decideLocalState({ gameDir: GAME, entries: archivesSeules.filter((e) => !/part40\.rar$/.test(e.path)) }).state, 'incomplet');
  assert.strictEqual(ready.decideLocalState({ gameDir: GAME, entries: archivesSeules, verifications: { [PREMIER]: null } }).state, 'incomplet');
  //DODI : setup.exe + .bin (sans fg-).
  const dodi = [f('setup.exe', 3 * MB), f('data1.bin', 4 * GiB), f('data2.bin', 4 * GiB)];
  assert.strictEqual(ready.decideLocalState({ gameDir: GAME, entries: dodi }).flavor, 'dodi');
  assert.strictEqual(ready.decideLocalState({ gameDir: GAME, entries: [...dodi, f('data2.bin.part', 1)] }).state, 'telechargement-inacheve');
  assert.strictEqual(ready.decideLocalState({ gameDir: GAME, entries: [f('setup.exe', 3 * MB)] }).state, 'aucun');
});

test('volumesContiguous : trous et premier volume', () => {
  const mk = (names) => ({ first: names[0], volumes: names.map((n) => ({ path: path.join(GAME, n), size: 1 })) });
  assert.strictEqual(ready.volumesContiguous(mk(['a.part1.rar', 'a.part2.rar', 'a.part3.rar'])), true);
  assert.strictEqual(ready.volumesContiguous(mk(['a.part1.rar', 'a.part3.rar'])), false);
  assert.strictEqual(ready.volumesContiguous(mk(['a.7z.001', 'a.7z.002'])), true);
  assert.strictEqual(ready.volumesContiguous(mk(['a.rar', 'a.r00', 'a.r01'])), true);
  assert.strictEqual(ready.volumesContiguous(mk(['a.rar', 'a.r01'])), false);
});

test('onDiskIn refuse une entrée d\'archive qui sort du dossier', () => {
  const look = run.onDiskIn(os.tmpdir());
  assert.strictEqual(look('..\\..\\Windows\\win.ini'), null);
  assert.strictEqual(look('../etc/passwd'), null);
});
