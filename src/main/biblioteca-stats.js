// [design] Statistiques de la bibliothèque, en lecture seule, calculées en SQL.
// Isolé du reste (pas d'electron) pour être testable avec node:sqlite.
'use strict';

const JOUR_MS = 24 * 60 * 60 * 1000;
// une session restée ouverte (crash, arrêt brutal) ne compte jamais plus de 12 h
const SESSION_OUVERTE_MAX_MS = 12 * 60 * 60 * 1000;

// fin effective d'une session : fin réelle, sinon début + durée, sinon « maintenant » plafonné
const SQL_SESSIONS = `
    WITH s AS (
        SELECT s.juego_id, s.inicio,
               CASE WHEN s.fin IS NOT NULL THEN s.fin
                    WHEN s.duracion_s IS NOT NULL THEN s.inicio + s.duracion_s * 1000
                    ELSE MIN(@ahora, s.inicio + @maxAbierta) END AS fin_ef
        FROM sesiones s JOIN juegos j ON j.id = s.juego_id
        WHERE j.activo = 1 AND s.inicio <= @ahora
    )
    SELECT juego_id,
           SUM(MAX(0, MIN(fin_ef, @ahora) - MAX(inicio, @desde7)))  / 3600000.0 AS horas7d,
           SUM(MAX(0, MIN(fin_ef, @ahora) - MAX(inicio, @desde30))) / 3600000.0 AS horas30d,
           COUNT(*) AS sesiones
    FROM s
    GROUP BY juego_id
    ORDER BY horas7d DESC, horas30d DESC`;

const SQL_TOTAL = `SELECT COALESCE(SUM(horas_jugadas), 0) AS total FROM juegos WHERE activo = 1`;

// jours (heure locale) où au moins une session a commencé
const SQL_JOURS = `
    SELECT DISTINCT date(s.inicio / 1000, 'unixepoch', 'localtime') AS d
    FROM sesiones s JOIN juegos j ON j.id = s.juego_id
    WHERE j.activo = 1 AND s.inicio <= @ahora
    ORDER BY d DESC
    LIMIT 400`;

const SQL_AUJOURDHUI = `SELECT date(@ahora / 1000, 'unixepoch', 'localtime') AS hoy`;

const arrondi = (n) => Math.round((Number(n) || 0) * 100) / 100;

// 'YYYY-MM-DD' → jour précédent (calcul en UTC : pas de piège d'heure d'été)
function jourPrecedent(iso) {
    const d = new Date(`${iso}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
}

// Série de jours consécutifs avec au moins une session, finissant aujourd'hui ou hier.
function calculerSerie(joursDesc, hoy) {
    if (!joursDesc.length || !hoy) return 0;
    const jours = new Set(joursDesc);
    let curseur = jours.has(hoy) ? hoy : jourPrecedent(hoy);
    let serie = 0;
    while (jours.has(curseur)) {
        serie++;
        curseur = jourPrecedent(curseur);
    }
    return serie;
}

/**
 * @param db base better-sqlite3 (ou node:sqlite : même API prepare().get()/all())
 * @param ahora horodatage de référence en ms (tests)
 * @returns {{totalHoras:number, horasSemana:number, porJuego:Array<{juego_id:number,horas7d:number,horas30d:number,sesiones:number}>, rachaDias:number}}
 */
function calcularEstadisticas(db, ahora = Date.now()) {
    const ref = Number(ahora) || Date.now();
    const porJuego = db.prepare(SQL_SESSIONS).all({
        ahora: ref,
        maxAbierta: SESSION_OUVERTE_MAX_MS,
        desde7: ref - 7 * JOUR_MS,
        desde30: ref - 30 * JOUR_MS
    }).map((r) => ({
        juego_id: Number(r.juego_id),
        horas7d: arrondi(r.horas7d),
        horas30d: arrondi(r.horas30d),
        sesiones: Number(r.sesiones) || 0
    }));

    const totalHoras = arrondi(db.prepare(SQL_TOTAL).get()?.total);
    const horasSemana = arrondi(porJuego.reduce((acc, r) => acc + r.horas7d, 0));
    const jours = db.prepare(SQL_JOURS).all({ ahora: ref }).map((r) => r.d).filter(Boolean);
    const hoy = db.prepare(SQL_AUJOURDHUI).get({ ahora: ref })?.hoy;

    return { totalHoras, horasSemana, porJuego, rachaDias: calculerSerie(jours, hoy) };
}

module.exports = { calcularEstadisticas, calculerSerie, jourPrecedent };
