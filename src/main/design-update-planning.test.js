'use strict';
// [rework] tests de la planification des contrôles de mise à jour (design-update-planning.js)
const test = require('node:test');
const assert = require('node:assert');
const P = require('./design-update-planning');

const T0 = Date.UTC(2026, 11, 5, 12, 0, 0);

test('premier contrôle rapide, puis toutes les minutes', () => {
    assert.ok(P.PREMIER_CONTROLE_MS <= 10000);
    assert.strictEqual(P.prochainControle({ statut: 200, maintenant: T0 }).delai, 60000);
    assert.strictEqual(P.prochainControle({ statut: 304, maintenant: T0 }).delai, 60000);
});

test('403/429 : au moins 15 min', () => {
    assert.strictEqual(P.prochainControle({ statut: 403, maintenant: T0 }).delai, 15 * 60000);
    assert.strictEqual(P.prochainControle({ statut: 429, entetes: {}, maintenant: T0 }).delai, 15 * 60000);
});

test('Retry-After (secondes et date HTTP) est respecté s\'il dépasse 15 min', () => {
    assert.strictEqual(P.prochainControle({ statut: 429, entetes: { 'retry-after': '1800' }, maintenant: T0 }).delai, 1800000);
    const date = new Date(T0 + 40 * 60000).toUTCString();
    assert.strictEqual(P.prochainControle({ statut: 403, entetes: { 'retry-after': date }, maintenant: T0 }).delai, 40 * 60000);
    // Retry-After court : le repli de 15 min reste le minimum
    assert.strictEqual(P.prochainControle({ statut: 429, entetes: { 'retry-after': '30' }, maintenant: T0 }).delai, 15 * 60000);
});

test('X-RateLimit-Reset est respecté', () => {
    const reset = String(Math.floor((T0 + 50 * 60000) / 1000));
    assert.strictEqual(P.prochainControle({ statut: 403, entetes: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset }, maintenant: T0 }).delai, 50 * 60000);
    // 200 avec quota épuisé : on attend la remise à zéro
    const r = P.prochainControle({ statut: 200, entetes: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor((T0 + 20 * 60000) / 1000)) }, maintenant: T0 });
    assert.strictEqual(r.delai, 20 * 60000);
    // quota restant : rythme normal
    assert.strictEqual(P.prochainControle({ statut: 200, entetes: { 'x-ratelimit-remaining': '12' }, maintenant: T0 }).delai, 60000);
});

test('quota bas : le reste est étalé jusqu\'à la remise à zéro', () => {
    const reset = String(Math.floor((T0 + 40 * 60000) / 1000));
    assert.strictEqual(P.prochainControle({ statut: 304, entetes: { 'x-ratelimit-remaining': '4', 'x-ratelimit-reset': reset }, maintenant: T0 }).delai, 10 * 60000);
    // quota bas mais remise à zéro proche : rythme normal
    const proche = String(Math.floor((T0 + 2 * 60000) / 1000));
    assert.strictEqual(P.prochainControle({ statut: 200, entetes: { 'x-ratelimit-remaining': '10', 'x-ratelimit-reset': proche }, maintenant: T0 }).delai, 60000);
});

test('plafond de 2 h et erreurs réseau espacées', () => {
    assert.strictEqual(P.prochainControle({ statut: 429, entetes: { 'retry-after': '999999' }, maintenant: T0 }).delai, P.PLAFOND_MS);
    assert.strictEqual(P.prochainControle({ erreur: true, maintenant: T0 }).delai, P.REPLI_ERREUR_MS);
    assert.strictEqual(P.prochainControle({ statut: 500, maintenant: T0 }).delai, P.REPLI_ERREUR_MS);
});

test('valeurs d\'en-tête invalides ignorées', () => {
    assert.strictEqual(P.lireRetryAfter('n/a', T0), null);
    assert.strictEqual(P.lireReset('abc', T0), null);
    assert.strictEqual(P.prochainControle({ statut: 429, entetes: { 'retry-after': 'n/a', 'x-ratelimit-reset': 'x' }, maintenant: T0 }).delai, 15 * 60000);
});
