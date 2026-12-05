// [rework] Logique pure du suivi de téléchargement (aucune dépendance Electron) :
// tailles annoncées, total réel d'une archive multi-parties, progression de la
// décompression et volumes d'une archive à supprimer après extraction.
// Testé par download-progress.test.js.
'use strict';

const GiB = 1024 ** 3;

/**
 * « 147.4 GB », « 147,4 Go », « 900 MB » → octets.
 * Les catalogues (FitGirl, DODI…) affichent des tailles binaires sous le nom
 * « GB » : comme l'Explorateur Windows, on lit 1 Go = 1024³ octets.
 */
function sizeLabelToBytes(label) {
  const match = /([\d][\d\s.,]*)\s*(TB|GB|MB|KB|To|Go|Mo|Ko|TiB|GiB|MiB|KiB)/i.exec(String(label || ''));
  if (!match) return 0;
  const raw = match[1].replace(/\s/g, '');
  //« 1,234.5 » (milliers anglais) ou « 147,4 » (décimale française)
  const normalized = /,\d{3}(\.|$)/.test(raw) && raw.includes('.') ? raw.replace(/,/g, '') : raw.replace(',', '.');
  const value = Number(normalized);
  const unit = match[2].toUpperCase().replace('IB', 'B').replace('O', 'B');
  const factor = unit === 'TB' ? 1024 ** 4 : unit === 'GB' ? GiB : unit === 'MB' ? 1024 ** 2 : 1024;
  return Number.isFinite(value) ? Math.round(value * factor) : 0;
}

/**
 * Total d'une archive en plusieurs parties.
 * Avant : le total était la taille ANNONCÉE par le catalogue (« 147.4 GB »)
 * alors que l'en-tête affichait les octets RÉELS reçus (148,91 Go à la fin) :
 * reçu > total, barre bloquée à 99 %, « moins d'une minute ».
 * Maintenant : chaque partie dont le serveur a donné la taille (Content-Length)
 * compte pour sa vraie taille ; les parties pas encore ouvertes sont estimées
 * (reste de l'annonce, sinon moyenne des parties connues). Le total n'est
 * jamais inférieur à ce qui a déjà été reçu.
 */
function reconcileMultipartTotal({ announced = 0, partTotals = [], partCount = 0, received = 0 } = {}) {
  const count = Math.max(Number(partCount) || 0, partTotals.length);
  const known = [];
  for (let i = 0; i < count; i += 1) {
    const value = Number(partTotals[i]) || 0;
    if (value > 0) known.push(value);
  }
  const knownSum = known.reduce((sum, n) => sum + n, 0);
  const unknownCount = Math.max(0, count - known.length);
  let estimate = knownSum;
  if (unknownCount > 0) {
    const announcedRest = (Number(announced) || 0) - knownSum;
    const average = known.length ? knownSum / known.length : 0;
    let perPart = 0;
    if (announcedRest > 0) perPart = announcedRest / unknownCount;
    //Annonce plus petite que la réalité déjà mesurée : on se fie aux parties connues.
    if (average > 0 && (perPart <= 0 || perPart < average * 0.5)) perPart = average;
    estimate = knownSum + perPart * unknownCount;
  }
  if (!count) estimate = Number(announced) || 0;
  return Math.max(Math.round(estimate), Number(received) || 0);
}

/**
 * Le worker d'extraction réserve 0-89 % à 7z et 90-99 % à la réparation zstd.
 * La fenêtre affiche chaque étape sur 0-100 %.
 */
function extractPhasePercent(rawPercent, extractPhase = 'extract') {
  const raw = Number(rawPercent);
  if (!Number.isFinite(raw)) return null;
  if (extractPhase === 'repair') {
    return Math.max(0, Math.min(100, Math.round(((raw - 90) / 9) * 100)));
  }
  return Math.max(0, Math.min(100, Math.round((raw / 89) * 100)));
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Tous les volumes d'une archive à partir de celui donné à 7z.
 * jeu.part001.rar → jeu.part002.rar … ; jeu.7z.001 → jeu.7z.002 … ;
 * jeu.rar → jeu.r00, jeu.r01 … ; jeu.zip → jeu.z01 … .
 * Avant, seule la première partie était supprimée après extraction : les
 * autres volumes d'un torrent restaient sur le disque.
 */
function archiveVolumeSet(archiveName, siblingNames = []) {
  const name = String(archiveName || '');
  const set = new Set([name]);
  if (!name) return [];
  let pattern = null;
  let m;
  if ((m = /^(.*)\.part0*1\.rar$/i.exec(name))) {
    pattern = new RegExp(`^${escapeRegExp(m[1])}\\.part\\d+\\.rar$`, 'i');
  } else if ((m = /^(.*)\.0*1$/i.exec(name)) && /\.001$/i.test(name)) {
    pattern = new RegExp(`^${escapeRegExp(m[1])}\\.\\d{3,}$`, 'i');
  } else if ((m = /^(.*)\.rar$/i.exec(name))) {
    pattern = new RegExp(`^${escapeRegExp(m[1])}\\.r\\d{2,}$`, 'i');
  } else if ((m = /^(.*)\.zip$/i.exec(name))) {
    pattern = new RegExp(`^${escapeRegExp(m[1])}\\.z\\d{2,}$`, 'i');
  }
  if (pattern) {
    for (const sibling of siblingNames) {
      if (pattern.test(String(sibling || ''))) set.add(String(sibling));
    }
  }
  return [...set];
}

module.exports = {
  sizeLabelToBytes,
  reconcileMultipartTotal,
  extractPhasePercent,
  archiveVolumeSet
};
