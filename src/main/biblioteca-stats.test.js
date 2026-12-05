// [design] Test des statistiques de bibliothèque : node src/main/biblioteca-stats.test.js
// better-sqlite3 est compilé pour Electron : on teste avec node:sqlite (même API prepare/get/all).
const assert = require('assert');
const { calcularEstadisticas, calculerSerie, jourPrecedent } = require('./biblioteca-stats');

let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); } catch {
    console.log('node:sqlite indisponible (Node < 22.5) : test ignoré');
    process.exit(0);
}

const H = 3600 * 1000;
const J = 24 * H;
// midi local : les sessions de test ne chevauchent pas minuit
const now = (() => { const d = new Date(); d.setHours(12, 0, 0, 0); return d.getTime(); })();

const db = new DatabaseSync(':memory:');
db.exec(`
    CREATE TABLE juegos (id INTEGER PRIMARY KEY, nombre TEXT, horas_jugadas REAL DEFAULT 0, activo INTEGER DEFAULT 1);
    CREATE TABLE sesiones (id INTEGER PRIMARY KEY AUTOINCREMENT, juego_id INTEGER NOT NULL, inicio INTEGER NOT NULL, fin INTEGER, duracion_s INTEGER);
    INSERT INTO juegos (id, nombre, horas_jugadas, activo) VALUES (1, 'A', 10, 1), (2, 'B', 4.5, 1), (3, 'Retiré', 100, 0);
`);
const ins = db.prepare('INSERT INTO sesiones (juego_id, inicio, fin, duracion_s) VALUES (?, ?, ?, ?)');
const ses = (id, debut, duree) => ins.run(id, debut, debut + duree, Math.round(duree / 1000));
ses(1, now - 2 * H, 1 * H);            // aujourd'hui, 1 h
ses(1, now - 1 * J - 2 * H, 2 * H);    // hier, 2 h
ses(1, now - 2 * J - 2 * H, 30 * 60 * 1000); // avant-hier, 30 min
ses(2, now - 10 * J, 3 * H);           // il y a 10 j : 30 j seulement
ses(2, now - 7 * J - 1 * H, 2 * H);    // chevauche la limite des 7 j : 1 h dedans
ses(3, now - 3 * H, 1 * H);            // jeu retiré : ignoré
ins.run(2, now - 30 * 60 * 1000, null, null); // session en cours : 30 min

const st = calcularEstadisticas(db, now);
assert.strictEqual(st.totalHoras, 14.5, 'total = somme des horas_jugadas des jeux actifs');
const a = st.porJuego.find((r) => r.juego_id === 1);
const b = st.porJuego.find((r) => r.juego_id === 2);
assert.ok(!st.porJuego.some((r) => r.juego_id === 3), 'jeu retiré exclu');
assert.strictEqual(a.horas7d, 3.5);
assert.strictEqual(a.horas30d, 3.5);
assert.strictEqual(a.sesiones, 3);
assert.strictEqual(b.horas7d, 1.5, 'session à cheval coupée + session en cours');
assert.strictEqual(b.horas30d, 5.5);
assert.strictEqual(b.sesiones, 3);
assert.strictEqual(st.horasSemana, 5);
assert.strictEqual(st.rachaDias, 3, 'aujourd’hui, hier, avant-hier');

// session ouverte oubliée : plafonnée à 12 h
ins.run(1, now - 5 * J, null, null);
assert.strictEqual(calcularEstadisticas(db, now).porJuego.find((r) => r.juego_id === 1).horas7d, 15.5);

// série
assert.strictEqual(jourPrecedent('2026-03-01'), '2026-02-28');
assert.strictEqual(calculerSerie(['2026-03-04', '2026-03-03', '2026-03-01'], '2026-03-05'), 2, 'finit hier');
assert.strictEqual(calculerSerie(['2026-03-02'], '2026-03-05'), 0);
assert.strictEqual(calculerSerie([], '2026-03-05'), 0);

// base vide
const vide = new DatabaseSync(':memory:');
vide.exec('CREATE TABLE juegos (id INTEGER PRIMARY KEY, horas_jugadas REAL, activo INTEGER); CREATE TABLE sesiones (id INTEGER PRIMARY KEY, juego_id INTEGER, inicio INTEGER, fin INTEGER, duracion_s INTEGER);');
assert.deepStrictEqual(calcularEstadisticas(vide, now), { totalHoras: 0, horasSemana: 0, porJuego: [], rachaDias: 0 });

console.log('biblioteca-stats : OK');
