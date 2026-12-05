'use strict';

// [rework] Planification des contrôles de mise à jour du design (module pur, testé par design-update-planning.test.js).
// L'API GitHub sans authentification autorise 60 requêtes/heure par IP. Contrôle toutes les minutes avec
// une requête conditionnelle (If-None-Match) : une réponse 304 ne compte pas dans ce quota. Sur 403/429
// (limite atteinte), on espace à 15 min au moins en respectant Retry-After / X-RateLimit-Reset.

const PREMIER_CONTROLE_MS = 5 * 1000;
const INTERVALLE_MS = 60 * 1000;
const REPLI_LIMITE_MS = 15 * 60 * 1000;
const REPLI_ERREUR_MS = 5 * 60 * 1000;
const PLAFOND_MS = 2 * 3600 * 1000;

function entete(entetes, nom) {
    if (!entetes) return undefined;
    const v = entetes[nom] ?? entetes[nom.toLowerCase()];
    return Array.isArray(v) ? v[0] : v;
}

// Retry-After : secondes ou date HTTP. Renvoie un délai en ms, ou null.
function lireRetryAfter(valeur, maintenant) {
    if (valeur == null || valeur === '') return null;
    const s = String(valeur).trim();
    if (/^\d+$/.test(s)) return Number(s) * 1000;
    const t = Date.parse(s);
    return Number.isFinite(t) ? Math.max(0, t - maintenant) : null;
}

// X-RateLimit-Reset : horodatage Unix en secondes. Renvoie un délai en ms, ou null.
function lireReset(valeur, maintenant) {
    if (valeur == null || !/^\d+$/.test(String(valeur).trim())) return null;
    return Math.max(0, Number(valeur) * 1000 - maintenant);
}

// 403 GitHub = limite primaire ou secondaire ; un autre 403 est traité pareil : inutile d'insister toutes les minutes.
function estLimite(statut) { return statut === 429 || statut === 403; }

/**
 * Délai avant le prochain contrôle.
 * @param {{ statut?: number, entetes?: object, erreur?: boolean, maintenant?: number,
 *           intervalle?: number, repliLimite?: number, repliErreur?: number }} r
 * @returns {{ delai: number, raison: string }}
 */
function prochainControle(r = {}) {
    const maintenant = r.maintenant ?? Date.now();
    const intervalle = r.intervalle ?? INTERVALLE_MS;
    const repliLimite = r.repliLimite ?? REPLI_LIMITE_MS;
    const repliErreur = r.repliErreur ?? REPLI_ERREUR_MS;
    const borne = (ms) => Math.min(PLAFOND_MS, Math.max(intervalle, Math.round(ms)));
    const { statut, entetes } = r;

    if (estLimite(statut)) {
        const ra = lireRetryAfter(entete(entetes, 'retry-after'), maintenant);
        const reset = lireReset(entete(entetes, 'x-ratelimit-reset'), maintenant);
        const attente = Math.max(repliLimite, ra ?? 0, reset ?? 0);
        return { delai: borne(attente), raison: `limite (${statut})` };
    }
    if (r.erreur || (statut && statut !== 200 && statut !== 304)) {
        return { delai: borne(repliErreur), raison: statut ? `HTTP ${statut}` : 'erreur' };
    }
    // Réponse correcte mais quota épuisé : attendre la remise à zéro plutôt que se faire refuser.
    // Quota bas (< 15, partagé avec les autres appels GitHub de l'app et du PC) : on étale ce qui reste jusqu'à la remise à zéro.
    const resteBrut = entete(entetes, 'x-ratelimit-remaining');
    const reste = resteBrut != null && /^\d+$/.test(String(resteBrut)) ? Number(resteBrut) : null;
    const reset = lireReset(entete(entetes, 'x-ratelimit-reset'), maintenant);
    if (reste === 0 && reset != null) return { delai: borne(Math.max(intervalle, reset)), raison: 'quota épuisé' };
    if (reste != null && reste < 15 && reset != null) {
        const etale = reset / reste;
        if (etale > intervalle) return { delai: borne(etale), raison: `quota bas (${reste})` };
    }
    return { delai: intervalle, raison: 'normal' };
}

module.exports = { prochainControle, lireRetryAfter, lireReset, PREMIER_CONTROLE_MS, INTERVALLE_MS, REPLI_LIMITE_MS, REPLI_ERREUR_MS, PLAFOND_MS };
