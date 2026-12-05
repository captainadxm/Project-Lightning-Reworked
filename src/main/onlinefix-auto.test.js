// [rework] OnlineFix automatique : correspondance stricte et dossier cible. node --test src/main/onlinefix-auto.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const O = require('./onlinefix-auto');

const e = (title, appId, uploadDate = '2026-11-01T00:00:00Z') => ({ title, appId, uploadDate, uris: [`https://gofile.io/d/${title.length}${appId}`] });
const CAT = [
    e('Cyberpunk 2077', 1091500, '2026-12-05T06:47:47+00:00'),
    e('Cyberpunk 2077', 1091500, '2026-10-01T00:00:00+00:00'),
    e('ELDEN RING NIGHTREIGN', 2622380),
    e('Elden Ring', 1245620),
    e('Dead Space', 1693980),
    e('Dead Space', 47780),                 // ancien jeu, même titre : ambigu sans AppID
    e('Tom Clancy’s The Division® 2', 2221490),
    { title: 'Sans lien', appId: 42 }       // pas d'URI : ignoré
];

test('AppID Steam : seulement la même entrée, la plus récente', () => {
    const r = O.emparejar({ nombre: 'Cyberpunk 2077 Ultimate Edition', steam_id: 1091500 }, CAT);
    assert.equal(r.motivo, 'appid');
    assert.equal(r.entrada.uploadDate, '2026-12-05T06:47:47+00:00');
});

test('AppID Steam différent : jamais le fix d’un autre jeu, même si le titre est identique', () => {
    assert.equal(O.emparejar({ nombre: 'Elden Ring', steam_id: 999999 }, CAT).entrada, null);
    assert.equal(O.emparejar({ nombre: 'Elden Ring Nightreign', steam_id: 1245620 }, CAT).entrada.title, 'Elden Ring');   // l'AppID prime
});

test('sans AppID : titre identique une fois normalisé, sinon rien', () => {
    assert.equal(O.emparejar({ nombre: 'elden ring' }, CAT).entrada.appId, 1245620);
    assert.equal(O.emparejar({ nombre: 'Tom Clancy’s The Division 2' }, CAT).entrada.appId, 2221490);   // ™®© et ponctuation
    assert.equal(O.emparejar({ nombre: 'Elden' }, CAT).entrada, null);                                    // pas de correspondance partielle
    assert.equal(O.emparejar({ nombre: 'Elden Ring Nightreign Deluxe' }, CAT).entrada, null);
    assert.equal(O.emparejar({ nombre: 'Grand Theft Auto VI' }, CAT).motivo, 'aucun');
    assert.equal(O.emparejar({ nombre: 'Sans lien' }, CAT).entrada, null);
});

test('titre partagé par deux jeux (AppID différents) : ambigu, rien n’est appliqué', () => {
    const r = O.emparejar({ nombre: 'Dead Space' }, CAT);
    assert.equal(r.entrada, null);
    assert.equal(r.motivo, 'ambigu');
    assert.equal(O.emparejar({ nombre: 'Dead Space', steam_id: 1693980 }, CAT).entrada.appId, 1693980);
});

test('dossier cible : on descend dans « Jeu\\Jeu\\ » du repack, pas plus loin', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olf-'));
    try {
        const jeu = path.join(tmp, 'Grand Jeu', 'Grand Jeu');
        fs.mkdirSync(path.join(jeu, 'Binaries', 'Win64'), { recursive: true });
        fs.mkdirSync(path.join(jeu, 'Content'), { recursive: true });
        fs.writeFileSync(path.join(tmp, 'Grand Jeu', 'lisez-moi.txt'), 'x');
        fs.writeFileSync(path.join(jeu, 'Jeu.exe'), 'x');
        assert.equal(O.racineJeu(path.join(tmp, 'Grand Jeu')), jeu);
        assert.equal(O.racineJeu(jeu, path.join(jeu, 'Binaries', 'Win64', 'Jeu-Win64-Shipping.exe')), jeu);
        assert.equal(O.racineJeu(''), '');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
