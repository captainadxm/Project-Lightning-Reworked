// [rework] « Meilleurs jeux du moment » de l'accueil : sélection et classement, fonctions pures (testées).
// Entrées : détails Steam (media-lookup.steamItems, avec avis, descripteurs de contenu et tags) et rangs
// dans les listes publiques : top ventes, plus joués, nouveautés populaires, plus souhaités.
// Règles :
//   • jeux uniquement (pas de DLC, bande-son, logiciel, matériel, démo) ;
//   • jamais de contenu adulte (descripteurs Steam 3/4, tags Hentai / NSFW) ;
//   • sortis : avis positifs ≥ 75 % avec assez d'avis, ET sortis depuis moins de 12 mois OU encore dans
//     les top ventes / plus joués ; classés par un score (qualité + popularité + fraîcheur + volume d'avis) ;
//   • à venir : seulement depuis le haut des « plus souhaités », avec bande-annonce.
'use strict';

const JOUR = 864e5;
// EStoreAppType : 0 = jeu. Les autres (1 démo, 4 DLC, 6 logiciel, 10 matériel, 11 musique…) sont exclus.
const TYPE_JEU = 0;
// Descripteurs de contenu Steam : 3 = contenu sexuel réservé aux adultes, 4 = nudité / contenu sexuel fréquent.
const DESCRIPTEURS_ADULTES = new Set([3, 4]);
// Tags Steam : 9130 = Hentai, 24904 = NSFW.
const TAGS_ADULTES = new Set([9130, 24904]);

const SEUIL_AVIS_PCT = 75;
const MIN_AVIS_RECENT = 200;      // sorti depuis moins de 30 jours
const MIN_AVIS = 1000;
const FENETRE_RECENT_J = 365;
const MAX_RANG_VENTES = 25;
const MAX_RANG_JOUES = 50;
const MAX_RANG_NOUVEAUX = 30;
const MAX_RANG_SOUHAITS = 15;

function adulte(d) {
    const desc = Array.isArray(d?.descriptores) ? d.descriptores : [];
    const tags = Array.isArray(d?.tags) ? d.tags : [];
    return desc.some((x) => DESCRIPTEURS_ADULTES.has(Number(x))) || tags.some((x) => TAGS_ADULTES.has(Number(x)));
}

/** Un jeu (pas un DLC / logiciel / matériel), non adulte, avec un visuel plein cadre. */
function elegible(d) {
    if (!d || !d.appid || !d.heroe) return false;
    if (d.tipo != null && Number(d.tipo) !== TYPE_JEU) return false;
    return !adulte(d);
}

function rangDans(liste, appid) {
    if (!Array.isArray(liste)) return null;
    const i = liste.indexOf(Number(appid));
    return i < 0 ? null : i;
}

/**
 * Score d'un jeu SORTI, ou null s'il ne mérite pas d'être mis en avant.
 * @param d détails Steam
 * @param rangs { ventes, joues, nouveaux } (index 0 = premier, null = absent)
 */
function scoreSorti(d, rangs = {}, ahora = Date.now()) {
    if (!elegible(d) || d.proximamente) return null;
    if (d.salida && d.salida > ahora) return null;
    const pct = Number(d.resenas?.pct) || 0;
    const n = Number(d.resenas?.n) || 0;
    const ageJ = d.salida ? (ahora - d.salida) / JOUR : Infinity;
    const minAvis = ageJ <= 30 ? MIN_AVIS_RECENT : MIN_AVIS;
    if (pct < SEUIL_AVIS_PCT || n < minAvis) return null;
    const ventes = rangs.ventes != null && rangs.ventes < MAX_RANG_VENTES ? rangs.ventes : null;
    const joues = rangs.joues != null && rangs.joues < MAX_RANG_JOUES ? rangs.joues : null;
    const nouveaux = rangs.nouveaux != null && rangs.nouveaux < MAX_RANG_NOUVEAUX ? rangs.nouveaux : null;
    const recent = ageJ <= FENETRE_RECENT_J;
    if (!recent && ventes == null && joues == null) return null;   // vieux jeu qui n'est plus dans les tops
    let s = Math.min(45, (pct - 70) * 1.5);                          // qualité
    if (ventes != null) s += 30 * (1 - ventes / MAX_RANG_VENTES);   // popularité actuelle
    if (joues != null) s += 25 * (1 - joues / MAX_RANG_JOUES);
    if (nouveaux != null) s += 20 * (1 - nouveaux / MAX_RANG_NOUVEAUX);
    s += Math.min(15, Math.log10(Math.max(1, n)) * 3);               // volume d'avis
    s += recent ? 20 * (1 - ageJ / FENETRE_RECENT_J) : -10;          // fraîcheur (les classiques passent après)
    return Math.round(s * 10) / 10;
}

/**
 * Meilleurs jeux sortis du moment, triés par score décroissant, sans doublon de titre.
 * @returns Array<{ d, score, tipo: 'nouveau'|'tendance' }>
 */
function meilleursDuMoment(det, listas = {}, { ahora = Date.now(), n = 6 } = {}) {
    const ids = new Set([...(listas.ventes || []), ...(listas.joues || []), ...(listas.nouveaux || [])].map(Number));
    const out = [];
    for (const id of ids) {
        const d = det.get(id);
        if (!d) continue;
        const score = scoreSorti(d, {
            ventes: rangDans(listas.ventes, id), joues: rangDans(listas.joues, id), nouveaux: rangDans(listas.nouveaux, id)
        }, ahora);
        if (score == null) continue;
        const ageJ = d.salida ? (ahora - d.salida) / JOUR : Infinity;
        out.push({ d, score, tipo: ageJ <= 120 ? 'nouveau' : 'tendance' });
    }
    out.sort((a, b) => b.score - a.score || a.d.appid - b.d.appid);
    const vus = new Set();
    return out.filter((x) => { const k = titreCle(x.d.nombre); if (vus.has(k)) return false; vus.add(k); return true; }).slice(0, n);
}

/** Jeux à venir dignes d'être mis en avant : haut des « plus souhaités », avec bande-annonce, non adultes. */
function attendus(det, souhaits = [], { ahora = Date.now(), n = 4, maxRang = MAX_RANG_SOUHAITS } = {}) {
    return (souhaits || []).slice(0, maxRang).map((id) => det.get(Number(id)))
        .filter((d) => elegible(d) && d.trailer && (d.proximamente || (d.salida && d.salida > ahora)))
        .slice(0, n);
}

/** Sorties imminentes (moins de 14 jours, date au jour près) parmi les plus souhaités, jamais adultes. */
function imminents(det, souhaits = [], { ahora = Date.now(), n = 2, maxRang = 25 } = {}) {
    return (souhaits || []).slice(0, maxRang).map((id) => det.get(Number(id)))
        .filter((d) => elegible(d) && d.salidaPrecision === 'date_full' && d.salida && d.salida > ahora && d.salida - ahora < 14 * JOUR)
        .sort((a, b) => a.salida - b.salida)
        .slice(0, n);
}

const titreCle = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

module.exports = { elegible, adulte, scoreSorti, meilleursDuMoment, attendus, imminents, titreCle, SEUIL_AVIS_PCT };
