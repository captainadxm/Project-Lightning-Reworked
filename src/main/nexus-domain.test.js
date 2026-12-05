// Tests des fonctions pures de nexus-domain.js (aucun accès réseau).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const nd = require('./nexus-domain');

test('normalizar : accents, ponctuation, « & » et casse', () => {
    assert.equal(nd.normalizar('Baldur’s Gate 3™'), 'baldurs gate 3');
    assert.equal(nd.normalizar('Mount & Blade II'), 'mount and blade ii');
    assert.equal(nd.normalizar('Pokémon Légendes'), 'pokemon legendes');
});

test('candidatos : chiffres romains collés au mot (« Part I » → part1)', () => {
    const c = nd.candidatos('The Last of Us Part I');
    assert.equal(c[0], 'thelastofuspart1');
    assert.ok(!c.includes('thelastofusparti'));
});

test('candidatos : mots d’édition retirés', () => {
    const c = nd.candidatos('Skyrim Special Edition');
    assert.ok(c.includes('skyrim'));
    assert.equal(c[0], 'skyrimspecialedition');
});

test('candidatos : article initial retiré', () => {
    const c = nd.candidatos('The Witcher 3: Wild Hunt');
    assert.ok(c.includes('witcher3'));
    assert.equal(c[0], 'witcher3');
});

test('candidatos : rien de parasite pour un titre simple', () => {
    const c = nd.candidatos('Balatro');
    assert.deepEqual(c, ['balatro']);
});

test('candidatos : un domaine invalide n’est jamais proposé', () => {
    for (const d of nd.candidatos('??? ### 1234567890123456789012345678901234567890123456789012345678901234567890')) {
        assert.match(d, /^[a-z0-9_-]{2,64}$/);
    }
});

test('resolver : garde le premier candidat qui répond', async () => {
    const vistos = [];
    const r = await nd.resolver('The Last of Us Part I', {
        probe: async (d) => { vistos.push(d); return d === 'thelastofuspart1'; }
    });
    assert.equal(r.dominio, 'thelastofuspart1');
    assert.equal(r.verificado, true);
    assert.equal(vistos[0], 'thelastofuspart1');
});

test('resolver : passe au candidat suivant quand le premier renvoie 404', async () => {
    const r = await nd.resolver('Skyrim Special Edition', {
        probe: async (d) => d !== 'skyrimspecialedition'
    });
    assert.equal(r.dominio, 'skyrim');
    assert.equal(r.candidato, 1);
});

test('resolver : aucun domaine inventé quand tout échoue', async () => {
    const r = await nd.resolver('Jeu Totalement Inconnu 3000', { probe: async () => false, maxCandidatos: 3 });
    assert.equal(r.dominio, null);
    assert.equal(r.verificado, false);
});

test('resolver : limite le nombre de tests réseau', async () => {
    let n = 0;
    await nd.resolver('A B C D E F G H', { probe: async () => { n++; return false; }, maxCandidatos: 2 });
    assert.ok(n <= 2, `appels = ${n}`);
});

test('resolver : les indices (dossier, exe) sont explorés aussi', async () => {
    const r = await nd.resolver('Nom Interne Du Jeu', {
        probe: async (d) => d === 'skyrim',
        extra: ['Skyrim Special Edition']
    });
    assert.equal(r.dominio, 'skyrim');
});
