// [rework] « Déjà téléchargé — prêt à installer » : que contient déjà le dossier d'un jeu ?
// Partie PURE (decideLocalState, testée) + inspection disque (inspectLocalGame : listage
// profondeur 2 et listage 7z des archives). Aucune dépendance Electron.
//
// Cas réel : C:\Project Lightning Games\Grand Theft Auto VI = repack FitGirl déjà
// décompressé (setup.exe, fg-01…06.bin, MD5\) + les 76 volumes RAR d'origine. L'installeur
// n'avait jamais été lancé : l'app proposait de tout retélécharger (294 Go).
//
// États :
//  - 'pret-a-installer'    : repack décompressé (setup.exe + fg-*.bin, ou DODI setup.exe + *.bin),
//                            complet ; les archives éventuelles sont prouvées redondantes par 7z ;
//  - 'archives-a-extraire' : jeu d'archives complet et lisible par 7z, contenu pas (entièrement) extrait ;
//  - 'telechargement-inacheve' : .part / point de reprise présents (reprise normale) ;
//  - 'incomplet'           : archives illisibles / volumes manquants, ou repack troué ;
//  - 'aucun'               : rien d'exploitable.
'use strict';

const path = require('path');
const lc = require('./leftover-cleanup');

//Repack compressé → jeu installé (même ratio que install-target.js : GTA VI 147 → 209 Go).
const INSTALL_RATIO = 1.5;
const IN_PROGRESS_RE = /\.part$|\.part\.(state|seg)\.json$|\.(state|seg)\.json$/i;

function key(p) {
  const out = path.resolve(String(p || ''));
  return process.platform === 'win32' ? out.toLowerCase() : out;
}

/** Numéros des volumes d'un jeu d'archives : contigus depuis 1 (partNN.rar, .7z.NNN, .NNN, .rNN). */
function volumesContiguous(set) {
  const nums = [];
  for (const v of set.volumes) {
    const base = path.basename(v.path);
    let m;
    if ((m = /\.part(\d+)\.rar$/i.exec(base)) || (m = /\.(\d{3,})$/i.exec(base))) nums.push(Number(m[1]));
    else if ((m = /\.r(\d{2,})$/i.exec(base))) nums.push(Number(m[1]) + 2); //jeu.rar = 1, jeu.r00 = 2…
    else if ((m = /\.z(\d{2,})$/i.exec(base))) nums.push(Number(m[1]));    //jeu.z01… + jeu.zip (dernier)
    else if (/\.(rar|7z)$/i.test(base)) nums.push(1);
  }
  if (!nums.length) return Boolean(set.first);
  const zip = set.volumes.some((v) => /\.zip$/i.test(v.path));
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  if (zip) return sorted.every((n, i) => n === i + 1); //z01..zNN (le .zip clôt)
  return sorted[0] === 1 && sorted.every((n, i) => n === i + 1) && sorted.length === nums.length;
}

/** Repacks décompressés : dossier (jeu ou sous-dossier direct) contenant setup.exe + données .bin. */
function findRepacks(entries, gameDir) {
  const root = key(gameDir);
  const dirs = new Map();
  for (const e of entries) {
    if (!e || e.isDir || !e.path) continue;
    const dir = path.dirname(e.path);
    const kd = key(dir);
    const inMd5 = /^md5$/i.test(path.basename(dir)) && (key(path.dirname(dir)) === root || key(path.dirname(path.dirname(dir))) === root);
    const owner = inMd5 ? path.dirname(dir) : dir;
    const ko = key(owner);
    if (ko !== root && key(path.dirname(owner)) !== root) continue;
    if (!dirs.has(ko)) dirs.set(ko, { dir: owner, setup: null, fg: [], bins: [], md5: 0, bytes: 0 });
    const r = dirs.get(ko);
    const base = path.basename(e.path);
    const size = Number(e.size) || 0;
    if (inMd5) { r.md5 += 1; r.bytes += size; continue; }
    if (kd !== ko) continue;
    if (/^setup\.exe$/i.test(base)) { r.setup = e.path; r.bytes += size; }
    else if (/^fg-.*\.bin$/i.test(base)) { r.fg.push({ path: e.path, size }); r.bytes += size; }
    else if (/\.bin$/i.test(base)) { r.bins.push({ path: e.path, size }); r.bytes += size; }
  }
  const out = [];
  for (const r of dirs.values()) {
    if (!r.setup || (!r.fg.length && !r.bins.length)) continue;
    const flavor = r.fg.length ? 'fitgirl' : 'dodi';
    //FitGirl : fg-01.bin … fg-NN.bin sans trou (les fg-optional-*.bin / fg-selective-*.bin sont à part).
    const nums = r.fg.map((b) => /^fg-(\d+)\.bin$/i.exec(path.basename(b.path))).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b);
    const holes = nums.length > 0 && !nums.every((n, i) => n === i + 1);
    const empty = [...r.fg, ...r.bins].some((b) => b.size === 0);
    out.push({ dir: r.dir, setupPath: r.setup, flavor, bins: r.fg.length + r.bins.length, md5Files: r.md5, bytes: r.bytes, complete: !holes && !empty });
  }
  return out;
}

/**
 * @param {object} o
 * @param {string} o.gameDir
 * @param {Array}  o.entries        listage du dossier (profondeur ≤ 2) [{ path, size, isDir }]
 * @param {object} [o.verifications] { [premierVolume]: verifyExtracted(...) | null (7z n'a pas pu lister) }
 */
function decideLocalState({ gameDir, entries = [], verifications = {} } = {}) {
  const res = {
    state: 'aucun', gameDir: gameDir || '', flavor: '', setupPath: '', repackDir: '', firstArchive: '',
    archiveBytes: 0, repackBytes: 0, redundantBytes: 0, redundantVolumes: 0, extractBytes: 0, onDiskBytes: 0,
    installEstimateBytes: 0, needsListing: [], reason: ''
  };
  if (!gameDir) { res.reason = 'dossier-inconnu'; return res; }
  const files = entries.filter((e) => e && !e.isDir && e.path);
  if (files.some((e) => IN_PROGRESS_RE.test(path.basename(String(e.path))))) {
    res.state = 'telechargement-inacheve';
    res.reason = 'fichiers .part / reprise';
    return res;
  }
  const sets = lc.findArchiveSets(entries, gameDir);
  const repacks = findRepacks(entries, gameDir);
  res.archiveBytes = sets.reduce((s, x) => s + x.totalBytes, 0);
  const repack = repacks.sort((a, b) => b.bytes - a.bytes)[0] || null;
  if (repack) {
    res.flavor = repack.flavor;
    res.setupPath = repack.setupPath;
    res.repackDir = repack.dir;
    res.repackBytes = repack.bytes;
  }
  res.onDiskBytes = res.archiveBytes + res.repackBytes;

  //Chaque jeu d'archives : complet (volumes contigus, premier présent) et lu par 7z ?
  const verdicts = [];
  for (const set of sets) {
    if (!set.first || !volumesContiguous(set)) { verdicts.push({ set, state: 'troue' }); continue; }
    const k = Object.prototype.hasOwnProperty.call(verifications, set.first) ? set.first : null;
    if (k === null) { res.needsListing.push(set.first); verdicts.push({ set, state: 'a-lister' }); continue; }
    const check = verifications[k];
    if (!check) verdicts.push({ set, state: 'illisible' });
    else verdicts.push({ set, state: check.complete === true ? 'extrait' : 'a-extraire', check });
  }
  if (res.needsListing.length) { res.state = 'a-verifier'; return res; }

  if (repack) {
    if (!repack.complete) { res.state = 'incomplet'; res.reason = 'repack troué (fg-NN.bin manquant ou vide)'; return res; }
    const pending = verdicts.filter((v) => v.state !== 'extrait');
    if (!pending.length) {
      res.state = 'pret-a-installer';
      res.redundantBytes = verdicts.reduce((s, v) => s + v.set.totalBytes, 0);
      res.redundantVolumes = verdicts.reduce((s, v) => s + v.set.volumes.length, 0);
      res.installEstimateBytes = Math.round(Math.max(0, res.repackBytes) * INSTALL_RATIO);
      return res;
    }
    //Repack présent mais une archive à côté n'est pas entièrement extraite : on re-décompresse.
    const readable = pending.filter((v) => v.state === 'a-extraire');
    if (readable.length === pending.length) {
      res.state = 'archives-a-extraire';
      res.firstArchive = readable[0].set.first;
      res.extractBytes = readable.reduce((s, v) => s + (v.check.totalBytes || 0), 0);
      res.reason = 'repack partiellement extrait';
      return res;
    }
    res.state = 'incomplet';
    res.reason = 'archives incomplètes à côté du repack';
    return res;
  }

  if (verdicts.length) {
    if (verdicts.every((v) => v.state === 'a-extraire' || v.state === 'extrait')) {
      res.state = 'archives-a-extraire';
      const main = verdicts.slice().sort((a, b) => b.set.totalBytes - a.set.totalBytes)[0];
      res.firstArchive = main.set.first;
      res.extractBytes = verdicts.reduce((s, v) => s + (v.state === 'a-extraire' ? (v.check.totalBytes || 0) : 0), 0);
      res.alreadyExtracted = verdicts.every((v) => v.state === 'extrait');
      return res;
    }
    res.state = 'incomplet';
    res.reason = verdicts.some((v) => v.state === 'troue') ? 'volumes manquants' : 'archive illisible';
    return res;
  }
  return res;
}

// L'espace nécessaire (taille installée seulement) : localSpaceCheck dans renderer/scripts/download-phases.js.

/** Inspection disque d'un dossier de jeu (listage + 7z). */
async function inspectLocalGame({ gameDir, sevenZip = null, run = require('./leftover-cleanup-run') } = {}) {
  const entries = await run.listGameDir(gameDir, 2);
  let res = decideLocalState({ gameDir, entries });
  if (res.state !== 'a-verifier') return res;
  const verifications = {};
  for (const first of res.needsListing) {
    const listing = await run.listArchive(sevenZip, first);
    verifications[first] = listing ? lc.verifyExtracted(listing, run.onDiskIn(path.dirname(first))) : null;
  }
  res = decideLocalState({ gameDir, entries, verifications });
  res.verifications = verifications;
  return res;
}

module.exports = { decideLocalState, findRepacks, volumesContiguous, inspectLocalGame, INSTALL_RATIO };
