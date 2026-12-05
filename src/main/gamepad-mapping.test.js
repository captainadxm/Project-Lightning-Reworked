// [rework] Tests du remappage des touches (renderer/scripts/gamepad-mapping.js, module ES sans import).
const test = require('node:test');
const assert = require('assert');
const path = require('path');
const fs = require('fs');

const charger = async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'scripts', 'gamepad-mapping.js'), 'utf8');
    return import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
};
const memoire = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
const btn = (...appuyes) => Array.from({ length: 17 }, (_, k) => ({ pressed: appuyes.includes(k), value: appuyes.includes(k) ? 1 : 0 }));

test('marque : une manette Xbox Bluetooth n’est plus prise pour une PlayStation', async () => {
    const m = await charger();
    assert.strictEqual(m.marqueManette('Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)'), 'xbox');
    assert.strictEqual(m.marqueManette('Xbox 360 Controller (XInput STANDARD GAMEPAD)'), 'xbox');
    assert.strictEqual(m.marqueManette('DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)'), 'playstation');
    assert.strictEqual(m.marqueManette('Wireless Controller'), 'playstation');
    assert.strictEqual(m.marqueManette('Generic USB Joystick'), 'xbox');
});

test('cle : vendor/product stables, sinon identifiant', async () => {
    const m = await charger();
    assert.strictEqual(m.cleManette('Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)'), '045e:0b13');
    assert.strictEqual(m.cleManette('046d-c216-Logitech Dual Action'), '046d:c216');
    assert.strictEqual(m.cleManette('  Mon   Pad '), 'mon pad');
});

test('appliquerMapping : échange A/B et retire l’ancienne action du bouton déplacé', async () => {
    const m = await charger();
    const map = { 0: 1, 1: 0 };
    const out = m.appliquerMapping(btn(1), map);       // bouton physique 1 enfoncé
    assert.strictEqual(out[0].pressed, true);           // → Valider
    assert.strictEqual(out[1].pressed, false);
    const seul = m.appliquerMapping(btn(2), { 0: 2 });  // bouton 2 déplacé vers Valider
    assert.strictEqual(seul[0].pressed, true);
    assert.strictEqual(seul[2].pressed, false);         // ne déclenche plus Action 1
    assert.ok(m.appliquerMapping([], {}).length >= 17);
});

test('disposition DirectInput Logitech : A physique (1) = Valider, B physique (2) = Retour', async () => {
    const m = await charger();
    const pad = { id: 'Logitech Dual Action (Vendor: 046d Product: c216)', mapping: '' };
    const map = m.mappingParDefaut(pad);
    assert.deepStrictEqual(m.appliquerMapping(btn(1), map).slice(0, 4).map((b) => b.pressed), [true, false, false, false]);
    assert.deepStrictEqual(m.appliquerMapping(btn(2), map).slice(0, 4).map((b) => b.pressed), [false, true, false, false]);
    assert.deepStrictEqual(m.mappingParDefaut({ id: 'Xbox', mapping: 'standard' }), {});
});

test('validation, conflits, capture', async () => {
    const m = await charger();
    assert.deepStrictEqual(m.validerMapping({ 0: 3, 1: -1, 99: 2, 4: 'x', 5: 40 }), { 0: 3 });
    assert.deepStrictEqual(m.conflits({ 0: 3, 1: 3, 2: 4 }), [[0, 1]]);
    assert.strictEqual(m.nouvellePression(btn(0), btn(0, 5)), 5);
    assert.strictEqual(m.nouvellePression(btn(0), btn(0)), -1);
});

test('stockage par manette + réinitialisation', async () => {
    const m = await charger();
    const st = memoire();
    const pad = { id: 'Pad X (Vendor: 1234 Product: abcd)', mapping: '' };
    assert.strictEqual(m.doitProposerConfiguration(st, pad), true);
    m.enregistrerMapping(st, pad.id, { 0: 2, 1: 1 });
    assert.deepStrictEqual(m.mappingPour(st, { ...pad, id: 'autre nom (Vendor: 1234 Product: abcd)' }), { 0: 2, 1: 1 });
    assert.strictEqual(m.doitProposerConfiguration(st, pad), false);
    m.reinitialiserMapping(st, pad.id);
    assert.deepStrictEqual(m.mappingPour(st, pad), {});
    assert.strictEqual(m.doitProposerConfiguration(st, { id: 'x', mapping: 'standard' }), false);
});
