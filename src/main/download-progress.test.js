// [rework] Tests de la logique pure de suivi : tailles, total multi-parties, décompression, volumes.
const test = require('node:test');
const assert = require('node:assert');
const {
  sizeLabelToBytes,
  reconcileMultipartTotal,
  extractPhasePercent,
  archiveVolumeSet
} = require('./download-progress');

const GiB = 1024 ** 3;

test('sizeLabelToBytes lit les libellés de catalogue en unités binaires', () => {
  assert.strictEqual(sizeLabelToBytes('147.4 GB'), Math.round(147.4 * GiB));
  assert.strictEqual(sizeLabelToBytes('147,4 Go'), Math.round(147.4 * GiB));
  assert.strictEqual(sizeLabelToBytes('900 MB'), 900 * 1024 ** 2);
  assert.strictEqual(sizeLabelToBytes('1,234.5 GB'), Math.round(1234.5 * GiB));
  assert.strictEqual(sizeLabelToBytes('2 TiB'), 2 * 1024 ** 4);
  assert.strictEqual(sizeLabelToBytes('from 60.2 GB [Selective]'), Math.round(60.2 * GiB));
  assert.strictEqual(sizeLabelToBytes(''), 0);
  assert.strictEqual(sizeLabelToBytes('inconnu'), 0);
});

test('reconcileMultipartTotal : toutes les tailles connues → somme exacte, pas l\'annonce', () => {
  const parts = [50 * GiB, 50 * GiB, 48.91 * GiB];
  const total = reconcileMultipartTotal({ announced: 147.4 * GiB, partTotals: parts, partCount: 3 });
  assert.strictEqual(total, Math.round(148.91 * GiB));
});

test('reconcileMultipartTotal : parties inconnues estimées sur le reste de l\'annonce', () => {
  const total = reconcileMultipartTotal({ announced: 100 * GiB, partTotals: [30 * GiB, 0, 0, 0], partCount: 4 });
  assert.strictEqual(total, 100 * GiB);
});

test('reconcileMultipartTotal : annonce trop petite → moyenne des parties connues', () => {
  //Annonce 10 Go mais deux parties de 8 Go déjà mesurées sur 4.
  const total = reconcileMultipartTotal({ announced: 10 * GiB, partTotals: [8 * GiB, 8 * GiB], partCount: 4 });
  assert.strictEqual(total, 32 * GiB);
});

test('reconcileMultipartTotal : jamais inférieur au reçu, annonce seule sans partie', () => {
  assert.strictEqual(reconcileMultipartTotal({ announced: 10, partTotals: [], partCount: 0, received: 25 }), 25);
  assert.strictEqual(reconcileMultipartTotal({ announced: 1000, partTotals: [], partCount: 0 }), 1000);
  assert.strictEqual(reconcileMultipartTotal({ announced: 0, partTotals: [0, 0], partCount: 2, received: 7 }), 7);
});

test('extractPhasePercent : 0-89 % de 7z et 90-99 % de réparation ramenés à 0-100 %', () => {
  assert.strictEqual(extractPhasePercent(0, 'extract'), 0);
  assert.strictEqual(extractPhasePercent(44.5, 'extract'), 50);
  assert.strictEqual(extractPhasePercent(89, 'extract'), 100);
  assert.strictEqual(extractPhasePercent(95, 'extract'), 100);
  assert.strictEqual(extractPhasePercent(90, 'repair'), 0);
  assert.strictEqual(extractPhasePercent(99, 'repair'), 100);
  assert.strictEqual(extractPhasePercent(undefined), null);
});

test('archiveVolumeSet : tous les volumes RAR partNN', () => {
  const siblings = ['GTA.part001.rar', 'GTA.part002.rar', 'GTA.part010.rar', 'Other.part002.rar', 'setup.exe', 'GTA.part002.rar.part'];
  assert.deepStrictEqual(
    archiveVolumeSet('GTA.part001.rar', siblings).sort(),
    ['GTA.part001.rar', 'GTA.part002.rar', 'GTA.part010.rar']
  );
});

test('archiveVolumeSet : volumes .001/.002, ancien style .r00, zip .z01', () => {
  assert.deepStrictEqual(archiveVolumeSet('game.7z.001', ['game.7z.001', 'game.7z.002', 'game.7z.0010', 'game.zip']).sort(),
    ['game.7z.001', 'game.7z.0010', 'game.7z.002']);
  assert.deepStrictEqual(archiveVolumeSet('game.rar', ['game.rar', 'game.r00', 'game.r01', 'game.rar.bak']).sort(),
    ['game.r00', 'game.r01', 'game.rar']);
  assert.deepStrictEqual(archiveVolumeSet('game.zip', ['game.zip', 'game.z01']).sort(), ['game.z01', 'game.zip']);
  assert.deepStrictEqual(archiveVolumeSet('solo.7z', ['solo.7z', 'solo.7z.bak']), ['solo.7z']);
  //Les caractères spéciaux du nom ne cassent pas le motif
  assert.deepStrictEqual(archiveVolumeSet('a+b (1).part1.rar', ['a+b (1).part1.rar', 'a+b (1).part2.rar', 'aab (1).part2.rar']).sort(),
    ['a+b (1).part1.rar', 'a+b (1).part2.rar']);
});
