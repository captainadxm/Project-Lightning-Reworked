'use strict';
// [rework] tests de l'optimisation automatique par PC (optimisation-core.js)
const test = require('node:test');
const assert = require('node:assert');
const O = require('./optimisation-core');

test('PC de test : Ryzen 7800X3D + GTX 750 Ti + iGPU => iGPU AMD (seul compatible), PC modeste, Series S', () => {
    const p = O.classerPC({
        cpu: 'AMD Ryzen 7 7800X3D 8-Core Processor', cpuScore: 363, ramGB: 32,
        gpus: [{ nom: 'NVIDIA GeForce GTX 750 Ti', score: 29, vramGB: 2 }, { nom: 'AMD Radeon(TM) Graphics', score: 10, vramGB: 0.5 }]
    });
    assert.strictEqual(p.gpu, 'AMD Radeon(TM) Graphics');
    assert.strictEqual(p.integre, true);
    assert.strictEqual(p.compatible, true);
    assert.strictEqual(p.classe, 'faible');
    assert.deepStrictEqual(O.reglagesAmericas(p), { 'ConsoleMode.revictory': 'series-s', 'RunnerGpu.revictory': 'amd', UseRecommended: true });
});

test('portable Intel UHD + 8 Go => modeste, chemin AMD par défaut', () => {
    const p = O.classerPC({ cpu: 'Intel Core i5-8250U', ramGB: 8, gpus: [{ nom: 'Intel(R) UHD Graphics 620', score: 12 }] });
    assert.strictEqual(p.classe, 'faible');
    assert.strictEqual(p.integre, true);
    assert.strictEqual(O.reglagesAmericas(p)['RunnerGpu.revictory'], 'amd');
});

test('RTX 3060 12 Go => puissant ; GTX 1660 Super 6 Go => moyen ; RTX 4070 Super à côté d\'un iGPU => la RTX, Series X', () => {
    const m = O.classerPC({ cpu: 'Intel Core i5-12400F', ramGB: 16, gpus: [{ nom: 'NVIDIA GeForce RTX 3060', score: 210, vramGB: 12 }] });
    assert.strictEqual(m.classe, 'fort');
    const moyen = O.classerPC({ cpu: 'Intel Core i5-10400F', ramGB: 16, gpus: [{ nom: 'NVIDIA GeForce GTX 1660 SUPER', score: 145, vramGB: 6 }] });
    assert.strictEqual(moyen.classe, 'moyen');
    assert.strictEqual(O.reglagesAmericas(moyen)['ConsoleMode.revictory'], 'series-s');
    const f = O.classerPC({ cpu: 'AMD Ryzen 7 7700X', ramGB: 32, gpus: [{ nom: 'NVIDIA GeForce RTX 4070 SUPER', score: 488, vramGB: 12 }, { nom: 'AMD Radeon(TM) Graphics', score: 10 }] });
    assert.strictEqual(f.classe, 'fort');
    assert.strictEqual(f.gpu, 'NVIDIA GeForce RTX 4070 SUPER');
    assert.deepStrictEqual(O.reglagesAmericas(f, 'darner'), { 'ConsoleMode.darner': 'series-x', 'RunnerGpu.darner': 'nvidia', UseRecommended: true });
});

test('compatibilité mesh shaders', () => {
    assert.ok(!O.estCompatible('NVIDIA GeForce GTX 1080 Ti'));
    assert.ok(O.estCompatible('NVIDIA GeForce GTX 1650'));
    assert.ok(O.estCompatible('AMD Radeon RX 6600'));
    assert.ok(!O.estCompatible('AMD Radeon RX 580'));
    assert.ok(O.estCompatible('AMD Radeon(TM) Graphics', 'AMD Ryzen 5 7600'));
    assert.ok(!O.estCompatible('AMD Radeon(TM) Graphics', 'AMD Ryzen 5 5600G'));
    assert.ok(O.estCompatible('Intel(R) Arc(TM) A750 Graphics'));
});

test('appliquer : première fois on pose et on garde la valeur d\'avant', () => {
    const cfg = { UseRecommended: false, RunnerGpu: { revictory: 'nvidia' }, ConsoleMode: { revictory: 'off' }, Autre: 1 };
    const voulus = { 'ConsoleMode.revictory': 'series-s', 'RunnerGpu.revictory': 'amd', UseRecommended: true };
    const r = O.appliquerReglages(cfg, voulus, {});
    assert.deepStrictEqual(r.config, { UseRecommended: true, RunnerGpu: { revictory: 'amd' }, ConsoleMode: { revictory: 'series-s' }, Autre: 1 });
    assert.deepStrictEqual(r.registre['RunnerGpu.revictory'], { valeur: 'amd', precedent: 'nvidia' });
    assert.strictEqual(r.modifiees.length, 3);
    assert.strictEqual(cfg.UseRecommended, false, 'entrée non modifiée');
});

test('ré-application : une valeur changée à la main n\'est jamais écrasée ; une clé disparue est remise', () => {
    const voulus = { 'ConsoleMode.revictory': 'series-s', 'RunnerGpu.revictory': 'amd', UseRecommended: true };
    const { registre } = O.appliquerReglages({}, voulus, {});
    // l'utilisateur repasse en Series X ; une mise à jour du lanceur a effacé RunnerGpu
    const cfg = { ConsoleMode: { revictory: 'series-x' }, UseRecommended: true };
    const r = O.appliquerReglages(cfg, voulus, registre);
    assert.strictEqual(r.config.ConsoleMode.revictory, 'series-x');
    assert.strictEqual(r.config.RunnerGpu.revictory, 'amd');
    assert.deepStrictEqual(r.ignorees, ['ConsoleMode.revictory']);
    assert.deepStrictEqual(r.modifiees, ['RunnerGpu.revictory']);
    // rien à faire la fois suivante
    assert.deepStrictEqual(O.appliquerReglages(r.config, voulus, r.registre).modifiees, []);
});

test('restaurer : seules les clés qui valent encore la nôtre reviennent à leur valeur d\'avant', () => {
    const avant = { RunnerGpu: { revictory: 'nvidia' }, ConsoleMode: { revictory: 'off' } };
    const voulus = { 'ConsoleMode.revictory': 'series-s', 'RunnerGpu.revictory': 'amd', UseRecommended: true };
    const a = O.appliquerReglages(avant, voulus, {});
    a.config.ConsoleMode.revictory = 'series-x';       // changé à la main
    const r = O.restaurerReglages(a.config, a.registre);
    assert.deepStrictEqual(r.config, { RunnerGpu: { revictory: 'nvidia' }, ConsoleMode: { revictory: 'series-x' } });
    assert.deepStrictEqual(r.restaurees.sort(), ['RunnerGpu.revictory', 'UseRecommended']);
});
