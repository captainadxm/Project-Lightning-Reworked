// [rework] Suivi du temps de jeu : règles et accès SQL isolés (sans electron) pour être testés avec node:sqlite.
//
// Corrige trois sources de temps fantôme constatées (GTA VI : 16,5 h comptées pour une soirée) :
//   1. session restée ouverte quand l'app (ou le PC) s'arrête : elle était fermée au PROCHAIN démarrage avec
//      fin = maintenant → toute la nuit comptée. Désormais chaque session a un « battement » (colonne visto) mis à
//      jour à chaque passage du moniteur ; une session interrompue est fermée à son dernier battement ;
//   2. veille / hibernation avec le jeu ouvert : un trou de plus de HUECO_MAX_MS entre deux battements coupe la
//      session au dernier battement (le temps de veille n'est pas compté), puis une nouvelle session reprend ;
//   3. lanceur resté ouvert (AmericasLauncher…) : quand un « exécutable à suivre » est défini, SEUL ce processus
//      compte. Le lanceur (ou son PID) garde le jeu « en cours » à l'écran mais n'ajoute pas d'heures.
'use strict';

const path = require('path');

// Moniteur toutes les 7,5 s ; tasklist peut être lent : 90 s sans battement = interruption (veille, app fermée…).
const HUECO_MAX_MS = 90 * 1000;
// Après un lancement via l'app, délai d'attente de l'exécutable suivi (lanceur qui se met à jour, écran de démarrage).
const ESPERA_LANZADOR_MS = 3 * 60 * 1000;

const nombreExe = (ruta) => {
    const s = String(ruta || '').trim();
    return s ? path.win32.basename(s).toLowerCase() || null : null;
};

/** Noms d'exécutables d'une fiche : { seguido } (à suivre, s'il est défini) et { lanzador } (lancé par l'app). */
function exesDe(juego) {
    return { seguido: nombreExe(juego?.ruta_seguimiento), lanzador: nombreExe(juego?.ruta_ejecutable) };
}

/**
 * État d'un jeu à un passage du moniteur.
 * @returns {{ jugando: boolean, mantener: boolean }} jugando = le temps compte ; mantener = le jeu reste « en cours »
 */
function decidirEstado({ exes, procesos, pidVivo = false, esperando = false }) {
    const corre = (n) => Boolean(n) && procesos.has(n);
    if (exes.seguido) {
        const jugando = corre(exes.seguido);
        return { jugando, mantener: jugando || esperando || pidVivo };
    }
    const jugando = pidVivo || corre(exes.lanzador) || esperando;
    return { jugando, mantener: jugando };
}

function asegurarColumnas(db) {
    const cols = db.prepare('PRAGMA table_info(sesiones)').all().map((c) => c.name);
    if (!cols.includes('visto')) db.prepare('ALTER TABLE sesiones ADD COLUMN visto INTEGER').run();
}

function sesionAbierta(db, juegoId) {
    return db.prepare('SELECT id, inicio, visto FROM sesiones WHERE juego_id = ? AND fin IS NULL ORDER BY inicio DESC').get(juegoId) || null;
}

function abrirSesion(db, juegoId, ahora = Date.now()) {
    const ex = sesionAbierta(db, juegoId);
    if (ex) return ex.id;
    const r = db.prepare('INSERT INTO sesiones (juego_id, inicio, visto) VALUES (?, ?, ?)').run(juegoId, ahora, ahora);
    db.prepare('UPDATE juegos SET last_played = ? WHERE id = ?').run(ahora, juegoId);
    return Number(r.lastInsertRowid);
}

/** Fin réelle d'une session : maintenant si le battement est récent, sinon le dernier battement (début si aucun). */
function finEfectivo(sesion, ahora = Date.now(), huecoMax = HUECO_MAX_MS) {
    const ref = Number(sesion.visto) || Number(sesion.inicio);
    const fin = ahora - ref > huecoMax ? ref : ahora;
    return Math.max(Number(sesion.inicio), fin);
}

function cerrarSesion(db, juegoId, ahora = Date.now(), huecoMax = HUECO_MAX_MS) {
    const s = sesionAbierta(db, juegoId);
    if (!s) return null;
    const fin = finEfectivo(s, ahora, huecoMax);
    const duracion_s = Math.max(0, Math.floor((fin - s.inicio) / 1000));
    db.prepare('UPDATE sesiones SET fin = ?, duracion_s = ?, visto = ? WHERE id = ?').run(fin, duracion_s, fin, s.id);
    db.prepare('UPDATE juegos SET horas_jugadas = horas_jugadas + ?, last_played = MAX(COALESCE(last_played, 0), ?) WHERE id = ?')
        .run(duracion_s / 3600, fin, juegoId);
    return { sesionId: s.id, duracion_s, horasExtra: duracion_s / 3600, fin, interrumpida: fin !== ahora };
}

/**
 * Battement d'une session en cours. Après un trou (veille, app fermée), la session est coupée au dernier battement
 * et une nouvelle commence maintenant.
 * @returns {{ sesionId:number, cortada: null | object }}
 */
function latido(db, juegoId, ahora = Date.now(), huecoMax = HUECO_MAX_MS) {
    const s = sesionAbierta(db, juegoId);
    if (!s) return { sesionId: abrirSesion(db, juegoId, ahora), cortada: null };
    const ref = Number(s.visto) || Number(s.inicio);
    if (ahora - ref > huecoMax) {
        const cortada = cerrarSesion(db, juegoId, ahora, huecoMax);
        return { sesionId: abrirSesion(db, juegoId, ahora), cortada };
    }
    db.prepare('UPDATE sesiones SET visto = ? WHERE id = ?').run(ahora, s.id);
    return { sesionId: s.id, cortada: null };
}

module.exports = { HUECO_MAX_MS, ESPERA_LANZADOR_MS, exesDe, decidirEstado, asegurarColumnas, sesionAbierta, abrirSesion, cerrarSesion, latido, finEfectivo };
