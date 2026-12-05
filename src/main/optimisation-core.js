'use strict';

// [rework] Optimisation automatique par PC (module pur, testé par optimisation-core.test.js).
// 1. classerPC : PC modeste / moyen / puissant à partir du CPU, de la RAM et des cartes graphiques ;
//    la carte retenue pour le jeu est la meilleure carte COMPATIBLE avec ReVIctory (Direct3D 12, shader model 6.6
//    et mesh shaders : NVIDIA RTX 20 / GTX 16 et plus, AMD RDNA 2 et plus — Radeon RX 6000+, 680M/780M/890M,
//    « AMD Radeon Graphics » des Ryzen 6000-9000 —, Intel Arc). Une GTX 750 Ti à côté d'un Ryzen 7000 ne compte donc
//    pas : c'est le GPU intégré qui fait tourner le jeu.
// 2. reglagesAmericas : clés de %LOCALAPPDATA%\AmericasLauncher\config.json pour le runner choisi.
// 3. appliquer / restaurer : n'écrase jamais une valeur changée à la main (registre de ce qu'on a posé).

const norm = (s) => String(s || '').toLowerCase().replace(/[®™()]/g, ' ').replace(/\btm\b/g, ' ').replace(/\s+/g, ' ').trim();

function fournisseur(nom) {
    const s = norm(nom);
    if (/nvidia|geforce|quadro|rtx|gtx/.test(s)) return 'nvidia';
    if (/amd|radeon|ati\b/.test(s)) return 'amd';
    if (/intel|arc\b|iris|uhd/.test(s)) return 'intel';
    return 'autre';
}

function estIntegre(nom) {
    const s = norm(nom);
    if (/^amd radeon graphics$|radeon vega \d+ graphics|vega (3|6|7|8|10|11) graphics|radeon \d{3}m\b|radeon graphics$/.test(s)) return true;
    if (/intel.*(uhd|iris|hd graphics)|arc (1[34]0v|graphics)$|^intel graphics$/.test(s)) return true;
    return false;
}

// Mesh shaders + SM 6.6 (exigence de ReVIctory).
function estCompatible(nom, cpu = '') {
    const s = norm(nom);
    const v = fournisseur(s);
    if (v === 'nvidia') return /rtx|gtx\s*16\d\d|titan\s*rtx/.test(s);
    if (v === 'amd') {
        if (/rx\s*[6-9]\d{3}|radeon\s*(6[6-9]0m|7[0-9]0m|8[0-9]0m)|radeon pro w[67]\d{3}/.test(s)) return true;
        // iGPU « AMD Radeon Graphics » : RDNA 2+ sur Ryzen 6000-9000 (et Z1/AI)
        if (/^amd radeon graphics$|^radeon graphics$/.test(s)) return /ryzen\s*(?:ai\s*)?(?:[3579]|z\d)\s*(?:pro\s*)?[6-9]\d{3}|ryzen\s*ai|ryzen\s*z\d/i.test(cpu);
        return false;
    }
    if (v === 'intel') return /arc\s*[ab]\d{3}|arc\s*(1[34]0v|graphics)/.test(s);
    return false;
}

/**
 * @param {{ cpu?: string, cpuScore?: number|null, ramGB?: number, gpus?: Array<{ nom: string, score?: number|null, vramGB?: number|null }> }} hw
 */
function classerPC(hw = {}) {
    const cpu = String(hw.cpu || '');
    const ramGB = Number(hw.ramGB) || 0;
    const cartes = (hw.gpus || []).filter((g) => g && g.nom).map((g) => ({
        nom: g.nom,
        score: Number.isFinite(g.score) ? g.score : null,
        vramGB: Number.isFinite(g.vramGB) ? g.vramGB : null,
        fournisseur: fournisseur(g.nom),
        integre: estIntegre(g.nom),
        compatible: estCompatible(g.nom, cpu)
    }));
    const parScore = (a, b) => ((b.score ?? -1) - (a.score ?? -1)) || ((b.vramGB ?? 0) - (a.vramGB ?? 0));
    const compatibles = cartes.filter((c) => c.compatible).sort(parScore);
    const carte = compatibles[0] || [...cartes].sort(parScore)[0] || null;
    const integre = carte ? (carte.integre || (carte.vramGB != null && carte.vramGB < 1.5 && carte.fournisseur !== 'nvidia')) : true;
    const score = carte?.score ?? 0;
    const vram = carte?.vramGB ?? (integre ? 0.5 : null);

    let classe;
    if (integre || score < 60 || (vram != null && vram <= 4) || (ramGB && ramGB <= 8)) classe = 'faible';
    else if (score >= 200 && (vram == null || vram >= 8) && ramGB >= 16) classe = 'fort';
    else classe = 'moyen';

    return {
        classe,
        integre,
        gpu: carte?.nom || '',
        fournisseur: carte?.fournisseur || 'autre',
        compatible: Boolean(carte?.compatible),
        vramGB: vram,
        ramGB,
        cpu,
        cpuScore: hw.cpuScore ?? null,
        gpuScore: carte?.score ?? null,
        autresGpus: cartes.filter((c) => c !== carte).map((c) => c.nom)
    };
}

/**
 * Réglages d'Americas Launcher pour un profil.
 * - ConsoleMode[runner] : « series-s » (profil le plus léger, sortie 1080p, FSR PC possible) sur PC modeste/moyen,
 *   « series-x » sur PC puissant (1440p testé) ;
 * - RunnerGpu[runner] : « nvidia » si la carte du jeu est NVIDIA, sinon « amd » (chemin par défaut, AMD/Intel) ;
 *   jamais « off », qui désactive les réglages recommandés ;
 * - UseRecommended : true (réglages recommandés du runner pour ce GPU).
 */
function reglagesAmericas(profil, runner = 'revictory') {
    const r = String(runner || 'revictory');
    return {
        [`ConsoleMode.${r}`]: profil.classe === 'fort' ? 'series-x' : 'series-s',
        [`RunnerGpu.${r}`]: profil.fournisseur === 'nvidia' ? 'nvidia' : 'amd',
        UseRecommended: true
    };
}

function lire(obj, cle) {
    const [a, b] = cle.split('.');
    if (b === undefined) return obj?.[a];
    const sous = obj?.[a];
    return sous && typeof sous === 'object' ? sous[b] : undefined;
}
function ecrire(obj, cle, valeur) {
    const [a, b] = cle.split('.');
    if (b === undefined) { if (valeur === undefined) delete obj[a]; else obj[a] = valeur; return; }
    if (!obj[a] || typeof obj[a] !== 'object' || Array.isArray(obj[a])) obj[a] = {};
    if (valeur === undefined) delete obj[a][b]; else obj[a][b] = valeur;
}
const egal = (x, y) => JSON.stringify(x) === JSON.stringify(y);

/**
 * Applique `voulus` à `config` sans écraser ce que l'utilisateur a changé.
 * registre : { [cle]: { valeur, precedent } } — ce que l'app a posé la dernière fois et la valeur d'avant.
 * Une clé déjà dans le registre n'est re-posée que si elle vaut encore notre valeur ou si elle a disparu.
 * @returns {{ config: object, registre: object, modifiees: string[], ignorees: string[] }}
 */
function appliquerReglages(config, voulus, registre = {}) {
    const cfg = JSON.parse(JSON.stringify(config || {}));
    const reg = { ...(registre || {}) };
    const modifiees = [];
    const ignorees = [];
    for (const [cle, valeur] of Object.entries(voulus)) {
        const actuel = lire(cfg, cle);
        const trace = reg[cle];
        if (trace) {
            const nousEncore = actuel === undefined || egal(actuel, trace.valeur);
            if (!nousEncore) { ignorees.push(cle); continue; }      // changé à la main : on ne touche plus
            if (!egal(actuel, valeur)) { ecrire(cfg, cle, valeur); modifiees.push(cle); }
            reg[cle] = { valeur, precedent: trace.precedent };
        } else {
            if (!egal(actuel, valeur)) { ecrire(cfg, cle, valeur); modifiees.push(cle); }
            reg[cle] = { valeur, precedent: actuel === undefined ? null : actuel };
        }
    }
    return { config: cfg, registre: reg, modifiees, ignorees };
}

/** Remet les valeurs d'avant pour les clés qui valent encore la nôtre (désactivation de l'auto-optimisation). */
function restaurerReglages(config, registre = {}) {
    const cfg = JSON.parse(JSON.stringify(config || {}));
    const restaurees = [];
    for (const [cle, trace] of Object.entries(registre || {})) {
        if (!egal(lire(cfg, cle), trace.valeur)) continue;
        ecrire(cfg, cle, trace.precedent === null ? undefined : trace.precedent);
        restaurees.push(cle);
    }
    return { config: cfg, restaurees };
}

module.exports = { classerPC, reglagesAmericas, appliquerReglages, restaurerReglages, estCompatible, estIntegre, fournisseur };
