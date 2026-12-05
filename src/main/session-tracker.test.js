// [rework] Temps de jeu : node --test src/main/session-tracker.test.js (node:sqlite, même API que better-sqlite3)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const T = require('./session-tracker');

let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); } catch { DatabaseSync = null; }

const S = 1000, MIN = 60 * S, H = 60 * MIN;
const T0 = Date.UTC(2026, 11, 4, 20, 9, 18);

function base({ sinVisto = false } = {}) {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE juegos (id INTEGER PRIMARY KEY, nombre TEXT, horas_jugadas REAL DEFAULT 0, last_played INTEGER DEFAULT 0,
                 ruta_ejecutable TEXT, ruta_seguimiento TEXT);
             CREATE TABLE sesiones (id INTEGER PRIMARY KEY AUTOINCREMENT, juego_id INTEGER NOT NULL, inicio INTEGER NOT NULL, fin INTEGER, duracion_s INTEGER);
             INSERT INTO juegos (id, nombre) VALUES (7, 'Grand Theft Auto VI');`);
    if (!sinVisto) T.asegurarColumnas(db);
    return db;
}
const horas = (db) => db.prepare('SELECT horas_jugadas AS h FROM juegos WHERE id = 7').get().h;
/** Joue de `desde` à `hasta` : un battement toutes les 7,5 s (comme le moniteur). */
function jugar(db, desde, hasta) { for (let t = desde; t <= hasta; t += 7500) T.latido(db, 7, t); }

test('session normale : 1 h jouée = 1 h comptée', { skip: !DatabaseSync }, () => {
    const db = base();
    T.abrirSesion(db, 7, T0);
    jugar(db, T0, T0 + H);
    const r = T.cerrarSesion(db, 7, T0 + H + 5 * S);
    assert.ok(Math.abs(horas(db) - (H + 5 * S) / H) < 0.01);
    assert.equal(r.interrumpida, false);
});

test('app ou PC arrêté jeu ouvert : la session se ferme au dernier battement, pas au démarrage suivant (cas GTA VI)', { skip: !DatabaseSync }, () => {
    const db = base();
    T.abrirSesion(db, 7, T0);
    jugar(db, T0, T0 + H);                       // 1 h de jeu, puis arrêt du PC (aucun battement)
    const r = T.cerrarSesion(db, 7, T0 + 16.5 * H);   // démarrage le lendemain : le jeu ne tourne plus
    assert.equal(r.interrumpida, true);
    assert.ok(Math.abs(horas(db) - 1) < 0.01, `attendu ~1 h, obtenu ${horas(db)}`);
});

test('veille avec le jeu ouvert : le temps de veille n’est pas compté', { skip: !DatabaseSync }, () => {
    const db = base();
    T.abrirSesion(db, 7, T0);
    jugar(db, T0, T0 + H);                       // 1 h
    const { cortada } = T.latido(db, 7, T0 + 9 * H);   // réveil 8 h plus tard, le jeu tourne encore
    assert.ok(cortada && Math.abs(cortada.duracion_s / 3600 - 1) < 0.01);
    jugar(db, T0 + 9 * H, T0 + 9.5 * H);         // encore 30 min
    T.cerrarSesion(db, 7, T0 + 9.5 * H + 3 * S);
    assert.ok(Math.abs(horas(db) - 1.5) < 0.01, `attendu ~1,5 h, obtenu ${horas(db)}`);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sesiones WHERE juego_id = 7').get().n, 2);
});

test('ancienne session sans battement, interrompue : rien n’est inventé', { skip: !DatabaseSync }, () => {
    const db = base({ sinVisto: true });
    db.prepare('INSERT INTO sesiones (juego_id, inicio) VALUES (7, ?)').run(T0);
    T.asegurarColumnas(db);
    T.asegurarColumnas(db);                       // idempotent
    T.cerrarSesion(db, 7, T0 + 16 * H);
    assert.equal(horas(db), 0);
});

test('une seule session ouverte par jeu, jamais de chevauchement', { skip: !DatabaseSync }, () => {
    const db = base();
    const a = T.abrirSesion(db, 7, T0);
    const b = T.abrirSesion(db, 7, T0 + MIN);
    assert.equal(a, b);
    T.latido(db, 7, T0 + 2 * MIN);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sesiones WHERE fin IS NULL').get().n, 1);
});

test('lanceur + exécutable suivi : seul le jeu compte, le lanceur garde le jeu « en cours »', () => {
    const exes = T.exesDe({ ruta_ejecutable: 'C:\\Jeux\\GTA VI\\AmericasLauncher.exe', ruta_seguimiento: 'C:\\Jeux\\GTA VI\\game\\game_scarlett_master.exe' });
    assert.deepEqual(exes, { seguido: 'game_scarlett_master.exe', lanzador: 'americaslauncher.exe' });
    // lanceur ouvert seul (PID vivant, processus présent) : pas d'heures
    assert.deepEqual(T.decidirEstado({ exes, procesos: new Set(['americaslauncher.exe']), pidVivo: true }), { jugando: false, mantener: true });
    // en attente du jeu après lancement : pas d'heures
    assert.deepEqual(T.decidirEstado({ exes, procesos: new Set(), esperando: true }), { jugando: false, mantener: true });
    // jeu lancé : les heures comptent (une seule fois, lanceur ou non)
    assert.deepEqual(T.decidirEstado({ exes, procesos: new Set(['americaslauncher.exe', 'game_scarlett_master.exe']), pidVivo: true }), { jugando: true, mantener: true });
    // lanceur fermé, plus d'attente, pas de jeu : terminé
    assert.deepEqual(T.decidirEstado({ exes, procesos: new Set() }), { jugando: false, mantener: false });
});

test('jeu sans exécutable suivi : l’exécutable lancé compte', () => {
    const exes = T.exesDe({ ruta_ejecutable: 'D:\\Jeux\\Hades\\Hades.exe' });
    assert.deepEqual(T.decidirEstado({ exes, procesos: new Set(['hades.exe']) }), { jugando: true, mantener: true });
    assert.deepEqual(T.decidirEstado({ exes, procesos: new Set(), pidVivo: true }), { jugando: true, mantener: true });
    assert.deepEqual(T.decidirEstado({ exes, procesos: new Set() }), { jugando: false, mantener: false });
});
