// [rework] Sélection des « meilleurs jeux du moment » de l'accueil : node --test src/main/hero-rank.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const R = require('./hero-rank');

const J = 864e5;
const AHORA = Date.UTC(2026, 11, 5, 12);
const jeu = (appid, o = {}) => ({
    appid, tipo: 0, nombre: o.nombre || `Jeu ${appid}`, heroe: 'https://x/hero.jpg', trailer: o.trailer === undefined ? { tipo: 'dash' } : o.trailer,
    salida: o.salida === undefined ? AHORA - 60 * J : o.salida, proximamente: !!o.proximamente, salidaPrecision: o.precision || 'date_full',
    resenas: o.resenas === undefined ? { pct: 90, n: 20000 } : o.resenas, descriptores: o.desc || [], tags: o.tags || [], ...(o.extra || {})
});
const mapa = (...js) => new Map(js.map((d) => [d.appid, d]));

test('exclut DLC, logiciels, matériel et jeux sans visuel', () => {
    assert.equal(R.elegible(jeu(1)), true);
    assert.equal(R.elegible({ ...jeu(2), tipo: 4 }), false);    // DLC
    assert.equal(R.elegible({ ...jeu(3), tipo: 6 }), false);    // logiciel
    assert.equal(R.elegible({ ...jeu(4), tipo: 10 }), false);   // matériel (Steam Machine)
    assert.equal(R.elegible({ ...jeu(5), tipo: 11 }), false);   // bande-son
    assert.equal(R.elegible({ ...jeu(6), heroe: null }), false);
});

test('exclut le contenu adulte (descripteurs 3/4, tags Hentai/NSFW) mais pas la violence ni le contenu mature', () => {
    assert.equal(R.elegible(jeu(1, { desc: [3] })), false);
    assert.equal(R.elegible(jeu(2, { desc: [4] })), false);
    assert.equal(R.elegible(jeu(3, { tags: [4085, 9130] })), false);   // « PUKEY GODDESS SHOT TRICK »
    assert.equal(R.elegible(jeu(4, { tags: [24904] })), false);
    assert.equal(R.elegible(jeu(5, { desc: [1, 2, 5], tags: [12095] })), true);   // Cyberpunk, RDR2…
});

test('jeu sorti : seuil d’avis et nombre minimal d’avis', () => {
    assert.equal(R.scoreSorti(jeu(1, { resenas: { pct: 50, n: 160000 } }), { ventes: 0 }, AHORA), null);   // ROB RUN 50 %
    assert.equal(R.scoreSorti(jeu(2, { resenas: { pct: 74, n: 50000 } }), {}, AHORA), null);
    assert.equal(R.scoreSorti(jeu(3, { resenas: { pct: 95, n: 300 } }), {}, AHORA), null);                // trop peu d’avis (60 j)
    assert.notEqual(R.scoreSorti(jeu(4, { salida: AHORA - 3 * J, resenas: { pct: 95, n: 300 } }), {}, AHORA), null);   // tout récent
    assert.equal(R.scoreSorti(jeu(5, { resenas: null }), {}, AHORA), null);
    assert.equal(R.scoreSorti(jeu(6, { proximamente: true, salida: AHORA + 5 * J }), {}, AHORA), null);
});

test('vieux jeu : seulement s’il est encore en tête des ventes ou des plus joués', () => {
    const vieux = jeu(730, { salida: AHORA - 5000 * J, resenas: { pct: 86, n: 10000000 } });
    assert.equal(R.scoreSorti(vieux, {}, AHORA), null);
    assert.notEqual(R.scoreSorti(vieux, { joues: 0 }, AHORA), null);
    assert.notEqual(R.scoreSorti(vieux, { ventes: 3 }, AHORA), null);
    assert.equal(R.scoreSorti(vieux, { joues: 80 }, AHORA), null);   // hors du top 50
});

test('classement : récent, bien noté et populaire passe devant le classique ; doublons de titre écartés', () => {
    const det = mapa(
        jeu(1, { nombre: 'Nouveau Hit', salida: AHORA - 10 * J, resenas: { pct: 92, n: 40000 } }),
        jeu(2, { nombre: 'Classique', salida: AHORA - 3000 * J, resenas: { pct: 92, n: 900000 } }),
        jeu(3, { nombre: 'Moyen', salida: AHORA - 200 * J, resenas: { pct: 78, n: 5000 } }),
        jeu(4, { nombre: 'Nouveau Hit™', salida: AHORA - 10 * J, resenas: { pct: 92, n: 40000 } }),
        jeu(5, { nombre: 'Mauvais', salida: AHORA - 10 * J, resenas: { pct: 40, n: 40000 } }),
        { ...jeu(6, { nombre: 'Un DLC' }), tipo: 4 }
    );
    const r = R.meilleursDuMoment(det, { ventes: [5, 1, 2, 4, 6], joues: [2, 3], nouveaux: [1, 4] }, { ahora: AHORA, n: 6 });
    assert.deepEqual(r.map((x) => x.d.appid), [1, 2, 3]);
    assert.equal(r[0].tipo, 'nouveau');
    assert.equal(r[1].tipo, 'tendance');
    assert.ok(r[0].score > r[1].score && r[1].score > r[2].score);
});

test('attendus et imminents : haut des plus souhaités, jamais adulte, avec bande-annonce', () => {
    const det = mapa(
        jeu(10, { proximamente: true, salida: AHORA + 3 * J, tags: [9130], resenas: null }),   // adulte imminent → exclu
        jeu(11, { proximamente: true, salida: AHORA + 80 * J, resenas: null }),
        jeu(12, { proximamente: true, salida: null, precision: 'text_tba', trailer: null, resenas: null }),
        jeu(13, { proximamente: true, salida: AHORA + 5 * J, resenas: null })
    );
    const souhaits = [10, 11, 12, 13];
    assert.deepEqual(R.imminents(det, souhaits, { ahora: AHORA }).map((d) => d.appid), [13]);
    assert.deepEqual(R.attendus(det, souhaits, { ahora: AHORA }).map((d) => d.appid), [11, 13]);
    assert.deepEqual(R.attendus(det, souhaits, { ahora: AHORA, maxRang: 2 }).map((d) => d.appid), [11]);
});
