// [rework] Phases du téléchargement et formats de taille — module pur, sans import
// (chargé par la fenêtre principale et la Bibliothèque, testé par main/download-phases.test.js).

/** Étapes visibles, dans l'ordre. « resolving » et « paused » restent rattachés au téléchargement. */
export const PHASE_STEPS = ['downloading', 'verifying', 'extracting', 'installing', 'done'];

/** Statut envoyé par le processus principal → phase affichée. */
export function phaseFromStatus(status, previous = '') {
    switch (status) {
        case 'resolving': return 'resolving';
        case 'downloading':
        case 'searching': return 'downloading';
        case 'paused': return 'paused';
        case 'verifying': return 'verifying';
        case 'extracting': return 'extracting';
        case 'installing': return 'installing';
        case 'done': return 'done';
        case 'error':
        case 'extract-failed': return 'error';
        case 'stopped': return 'stopped';
        default: return previous || '';
    }
}

/** Index de l'étape (pour le fil d'étapes) ; -1 si aucune. */
export function phaseStepIndex(phase) {
    if (phase === 'resolving' || phase === 'paused') return 0;
    return PHASE_STEPS.indexOf(phase);
}

/** Clé i18n du libellé de statut d'une phase. */
export function phaseLabelKey(phase, { extractPhase = 'extract' } = {}) {
    switch (phase) {
        case 'resolving': return 'download.resolviendo';
        case 'downloading': return 'download.descargando';
        case 'paused': return 'download.pausado';
        case 'verifying': return 'download.verificando';
        case 'extracting': return extractPhase === 'repair' ? 'download.reparando' : 'download.descomprimiendo';
        case 'installing': return 'download.instalando';
        case 'done': return 'download.completado';
        case 'stopped': return 'download.detenido';
        case 'error': return 'download.error';
        default: return 'download.preparando';
    }
}

/** Phases sans pourcentage mesurable : la barre passe en mode « indéterminé ». */
export function phaseIsIndeterminate(phase, phasePercent) {
    if (phase === 'installing' || phase === 'verifying') return true;
    if (phase === 'extracting') return !(typeof phasePercent === 'number' && phasePercent > 0);
    return false;
}

/**
 * Temps restant d'une phase mesurée en pourcentage (décompression) :
 * vitesse moyenne depuis le début de la phase. 0 = inconnu.
 */
export function etaFromProgress({ startPercent = 0, startedAt = 0, percent = 0, now = Date.now() } = {}) {
    const done = Number(percent) - Number(startPercent);
    const elapsed = (Number(now) - Number(startedAt)) / 1000;
    if (!(done >= 1) || !(elapsed >= 5) || !(percent < 100)) return 0;
    const rate = done / elapsed;
    return rate > 0 ? (100 - percent) / rate : 0;
}

const UNITS = {
    fr: ['o', 'Ko', 'Mo', 'Go', 'To'],
    default: ['B', 'KB', 'MB', 'GB', 'TB']
};

function unitsFor(lang) {
    const code = String(lang || '').split('-')[0].toLowerCase();
    return UNITS[code] || UNITS.default;
}

/**
 * Une seule façon d'écrire une taille partout : unités binaires (1 Go = 1024³ o,
 * comme l'Explorateur Windows et les catalogues), deux décimales, « Go » en français.
 */
export function formatSize(bytes, lang = 'fr') {
    const units = unitsFor(lang);
    const value = Number(bytes);
    if (!Number.isFinite(value) || value <= 0) return `0 ${units[2]}`;
    let index = 2;
    let scaled = value / 1024 ** 2;
    while (scaled >= 1024 && index < units.length - 1) {
        scaled /= 1024;
        index += 1;
    }
    let text;
    try {
        text = new Intl.NumberFormat(lang || 'fr', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(scaled);
    } catch {
        text = scaled.toFixed(2);
    }
    return `${text} ${units[index]}`;
}

export function formatSpeed(bps, lang = 'fr') {
    return `${formatSize(bps, lang)}/s`;
}

/** « 147.4 GB » / « 147,4 Go » → octets (binaires, comme formatSize). */
export function sizeLabelToBytes(label) {
    const match = /([\d][\d\s.,]*)\s*(TB|GB|MB|KB|To|Go|Mo|Ko|TiB|GiB|MiB|KiB)/i.exec(String(label || ''));
    if (!match) return 0;
    const raw = match[1].replace(/\s/g, '');
    const normalized = /,\d{3}(\.|$)/.test(raw) && raw.includes('.') ? raw.replace(/,/g, '') : raw.replace(',', '.');
    const value = Number(normalized);
    const unit = match[2].toUpperCase().replace('IB', 'B').replace('O', 'B');
    const factor = unit === 'TB' ? 1024 ** 4 : unit === 'GB' ? 1024 ** 3 : unit === 'MB' ? 1024 ** 2 : 1024;
    return Number.isFinite(value) ? Math.round(value * factor) : 0;
}

/**
 * Espace disque nécessaire au pic : pendant la décompression, l'archive et les
 * fichiers extraits coexistent. Taille installée connue → archive + installé ;
 * sinon estimation archive × 2 (signalée comme estimation).
 */
export function diskNeed({ archiveBytes = 0, installedBytes = 0 } = {}) {
    const archive = Math.max(0, Number(archiveBytes) || 0);
    const installed = Math.max(0, Number(installedBytes) || 0);
    if (!archive && !installed) return { needBytes: 0, estimated: true };
    return {
        needBytes: archive + (installed || archive),
        estimated: !installed
    };
}

/**
 * [rework] Contrôle avant de lancer un téléchargement : téléchargement complet + pic
 * d'extraction (diskNeed), moins les parties déjà sur le disque (reprise).
 * Espace libre inconnu → jamais bloquant.
 */
export function downloadSpaceCheck({ archiveBytes = 0, installedBytes = 0, alreadyBytes = 0, extractedBytes = 0, freeBytes = null } = {}) {
    const { needBytes, estimated } = diskNeed({ archiveBytes, installedBytes });
    const already = Math.min(Math.max(0, Number(alreadyBytes) || 0), Math.max(0, Number(archiveBytes) || 0));
    // [rework] contenu déjà décompressé à côté (repack FitGirl/DODI) : déduit de la part « extraction »
    const extractPart = Math.max(0, needBytes - Math.max(0, Number(archiveBytes) || 0));
    const extracted = Math.min(Math.max(0, Number(extractedBytes) || 0), extractPart);
    const requiredBytes = Math.max(0, needBytes - already - extracted);
    const known = freeBytes != null && freeBytes !== '' && Number.isFinite(Number(freeBytes));
    const free = known ? Math.max(0, Number(freeBytes)) : null;
    const missingBytes = known && requiredBytes > free ? requiredBytes - free : 0;
    return { needBytes, requiredBytes, alreadyBytes: already, extractedBytes: extracted, freeBytes: free, missingBytes, short: missingBytes > 0, estimated };
}

/**
 * [rework] Jeu déjà sur le disque (« prêt à installer ») : seule la taille installée
 * (connue, sinon estimation) est exigée sur le lecteur d'installation ; les volumes
 * redondants supprimés juste avant l'installeur comptent comme place libre s'ils sont
 * sur le même lecteur. Archives à décompresser : le contenu listé par 7z.
 * (Même règle que ready-install.js côté processus principal.)
 */
export function localSpaceCheck({ state, installedBytes = 0, installEstimateBytes = 0, extractBytes = 0, redundantBytes = 0, freeBytes = null, sameDrive = false } = {}) {
    let requiredBytes = 0;
    let estimated = false;
    if (state === 'pret-a-installer') {
        requiredBytes = Number(installedBytes) > 0 ? Number(installedBytes) : Number(installEstimateBytes) || 0;
        estimated = !(Number(installedBytes) > 0);
    } else if (state === 'archives-a-extraire') {
        requiredBytes = Number(extractBytes) || 0;
    }
    const known = freeBytes != null && freeBytes !== '' && Number.isFinite(Number(freeBytes));
    const free = known ? Math.max(0, Number(freeBytes)) + (sameDrive ? Math.max(0, Number(redundantBytes) || 0) : 0) : null;
    const missingBytes = known && requiredBytes > free ? requiredBytes - free : 0;
    return { requiredBytes, freeBytes: free, missingBytes, short: missingBytes > 0, estimated };
}

/** Vrai si l'espace libre connu ne suffit pas. */
export function diskIsShort(needBytes, freeBytes) {
    if (freeBytes == null || freeBytes === '') return false; // espace libre inconnu : pas d'alerte
    const need = Number(needBytes) || 0;
    const free = Number(freeBytes);
    return need > 0 && Number.isFinite(free) && free >= 0 && free < need;
}
