// [rework] Nettoyage des restes de téléchargement (« réparation ») — logique PURE.
// Aucune dépendance Electron ni accès disque : le lanceur (leftover-cleanup-run.js)
// liste les dossiers, lit le contenu des archives avec 7z, puis demande ici
// QUOI supprimer. Testé par leftover-cleanup.test.js.
//
// Contexte : les anciennes versions ne supprimaient que le premier volume RAR
// après extraction (torrents, et d'autres cas). Un GTA VI de 147 Go d'archive
// occupait ainsi 294 Go. Ce module identifie ces volumes oubliés.
//
// Règles (dans le doute, on garde) :
//  - rien n'est supprimé si l'extraction / l'installation n'est pas enregistrée
//    comme terminée (registre de l'app OU bibliothèque : installé, exécutable
//    choisi et présent, pas « installer_pending »), sauf preuve 7z stricte (voir plus bas) ;
//  - jamais un fichier hors du dossier du jeu, jamais la racine d'un lecteur ni
//    un dossier racine de bibliothèque ;
//  - jamais l'exécutable du jeu, un .exe / .dll, une sauvegarde ;
//  - données d'installeur FitGirl / DODI (setup.exe, *.bin, fg-*.bin, MD5\)
//    seulement si l'installeur automatique a installé le jeu AILLEURS et que
//    l'app a enregistré la fin de l'installation ;
//  - volumes reconnus au nom (sans registre) : seulement à côté du contenu
//    extrait (le dossier de l'archive contient l'exécutable du jeu) ET si 7z
//    confirme que les fichiers de l'archive sont bien présents sur le disque
//    (≥ 90 % des octets, tailles identiques) ;
//  - [rework] volumes d'un jeu NON installé et sans registre (repack FitGirl/DODI
//    décompressé mais jamais installé) : seulement si 7z PROUVE que TOUS les
//    fichiers de l'archive sont à côté avec la même taille. Les données de
//    l'installeur (setup.exe, fg-*.bin, MD5\) restent : l'installation n'a pas eu lieu.
'use strict';

const path = require('path');

const IS_WIN = process.platform === 'win32';
const MIN_EXTRACTED_RATIO = 0.9;
//[rework] au-delà, la preuve stricte (tous les fichiers) n'est pas tentée : on garde.
const COMPLETE_LIMIT = 20000;
const RECORD_SLACK_MS = 5 * 60 * 1000;
//Fichiers d'un téléchargement en cours ou en pause (.part, points de reprise).
const IN_PROGRESS_RE = /\.part$|\.part\.(state|seg)\.json$|\.(state|seg)\.json$/i;

function norm(p) {
  if (!p) return '';
  let out = path.resolve(String(p));
  //« C:\Jeux\ » et « C:\Jeux » désignent le même dossier.
  if (out.length > path.parse(out).root.length) out = out.replace(/[\\/]+$/, '');
  return IS_WIN ? out.toLowerCase() : out;
}

/** Vrai si `child` est STRICTEMENT dans `parent` (jamais égal). */
function isInside(parent, child) {
  const a = norm(parent);
  const b = norm(child);
  if (!a || !b || a === b) return false;
  const rel = path.relative(a, b);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function samePath(a, b) {
  return Boolean(a) && Boolean(b) && norm(a) === norm(b);
}

/**
 * Nom d'un volume d'archive → { key, first } (même `key` = même archive).
 * jeu.part01.rar / jeu.part2.rar, jeu.rar + jeu.r00, jeu.7z, jeu.7z.001,
 * jeu.zip + jeu.z01, jeu.001 / jeu.zip.001. null si ce n'est pas une archive.
 */
function archiveVolumeInfo(fileName) {
  const name = String(fileName || '');
  let m;
  if ((m = /^(.+)\.part(\d+)\.rar$/i.exec(name))) return { key: `${m[1]}|partrar`, first: Number(m[2]) === 1 };
  if ((m = /^(.+)\.7z\.(\d{3,})$/i.exec(name))) return { key: `${m[1]}|7zsplit`, first: Number(m[2]) === 1 };
  if ((m = /^(.+)\.(\d{3,})$/i.exec(name))) return { key: `${m[1]}|split`, first: Number(m[2]) === 1 };
  if ((m = /^(.+)\.r(\d{2,})$/i.exec(name))) return { key: `${m[1]}|rar`, first: false };
  if ((m = /^(.+)\.rar$/i.exec(name))) return { key: `${m[1]}|rar`, first: true };
  if ((m = /^(.+)\.z(\d{2,})$/i.exec(name))) return { key: `${m[1]}|zip`, first: false };
  if ((m = /^(.+)\.zip$/i.exec(name))) return { key: `${m[1]}|zip`, first: true };
  if ((m = /^(.+)\.7z$/i.exec(name))) return { key: `${m[1]}|7z`, first: true };
  return null;
}

/** Fichiers d'un installeur FitGirl / DODI (jamais supprimés sans installation enregistrée ailleurs). */
function isInstallerData(filePath) {
  const base = path.basename(String(filePath || ''));
  if (/^setup(-[\w-]+)?\.(exe|bin)$/i.test(base)) return true;
  if (/^fg-.*\.bin$/i.test(base) || /\.bin$/i.test(base)) return true;
  const parts = String(filePath || '').split(/[\\/]+/);
  return parts.slice(0, -1).some((seg) => /^md5$/i.test(seg));
}

/** Fichiers qu'aucune règle ne supprime jamais. */
function isNeverDeletable(filePath) {
  const base = path.basename(String(filePath || ''));
  if (/\.(dll|sav|save|ini|cfg|json|txt|url|bat|lnk)$/i.test(base)) return true;
  const parts = String(filePath || '').split(/[\\/]+/).slice(0, -1);
  return parts.some((seg) => /^(saves?|savegames?|save ?data|profiles?|userdata)$/i.test(seg));
}

/**
 * Regroupe les volumes d'archive situés directement dans le dossier du jeu ou
 * dans un de ses sous-dossiers directs (là où le téléchargement atterrit : le
 * dossier du jeu, ou le dossier racine d'un torrent). Plus profond, ce sont les
 * fichiers du jeu lui-même (des .zip de données existent) : on n'y touche pas.
 */
function findArchiveSets(entries = [], gameDir) {
  const root = norm(gameDir);
  const groups = new Map();
  for (const entry of entries) {
    if (!entry || entry.isDir || !entry.path) continue;
    const dir = path.dirname(entry.path);
    const depthOk = norm(dir) === root || norm(path.dirname(dir)) === root;
    if (!depthOk || !isInside(gameDir, entry.path)) continue;
    const info = archiveVolumeInfo(path.basename(entry.path));
    if (!info) continue;
    const id = `${norm(dir)}|${info.key.toLowerCase()}`;
    if (!groups.has(id)) groups.set(id, { dir, key: info.key, first: null, volumes: [], totalBytes: 0 });
    const group = groups.get(id);
    group.volumes.push({ path: entry.path, size: Number(entry.size) || 0 });
    group.totalBytes += Number(entry.size) || 0;
    if (info.first && !group.first) group.first = entry.path;
  }
  //« jeu.001 » seul n'est un volume que s'il y a une suite ou un premier .001.
  return [...groups.values()].filter((g) => g.first || g.volumes.length > 1);
}

/**
 * Compare le listage 7z d'une archive avec ce qui est réellement sur le disque.
 * listing : [{ name (relatif), size, isDir }] ; onDisk(relName) → taille ou null.
 * Les plus gros fichiers suffisent (ils portent l'essentiel des octets).
 */
function verifyExtracted(listing, onDisk, { sample = 500, completeLimit = COMPLETE_LIMIT } = {}) {
  const all = (Array.isArray(listing) ? listing : [])
    .filter((e) => e && !e.isDir && e.name && Number(e.size) >= 0);
  const files = [...all]
    .sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0))
    .slice(0, sample);
  const seen = new Map();
  const sizeOf = (name) => { if (!seen.has(name)) seen.set(name, onDisk(name)); return seen.get(name); };
  let listedBytes = 0;
  let matchedBytes = 0;
  let matchedFiles = 0;
  for (const file of files) {
    const size = Number(file.size) || 0;
    listedBytes += size;
    const actual = sizeOf(file.name);
    if (actual != null && Number(actual) === size) {
      matchedBytes += size;
      matchedFiles += 1;
    }
  }
  const ratio = listedBytes > 0 ? matchedBytes / listedBytes : (files.length && matchedFiles === files.length ? 1 : 0);
  // [rework] preuve stricte : CHAQUE fichier listé par 7z est sur le disque avec la même taille.
  // Seule cette preuve autorise la suppression des volumes d'un jeu NON installé.
  let complete = all.length > 0 && all.length <= completeLimit;
  let totalBytes = 0;
  for (const file of all) {
    totalBytes += Number(file.size) || 0;
    if (!complete) continue;
    const actual = sizeOf(file.name);
    if (actual == null || Number(actual) !== (Number(file.size) || 0)) complete = false;
  }
  return { listedFiles: files.length, matchedFiles, listedBytes, matchedBytes, ratio, ok: files.length > 0 && matchedFiles > 0 && ratio >= MIN_EXTRACTED_RATIO, complete, totalFiles: all.length, totalBytes };
}

/**
 * Décide quoi supprimer dans le dossier d'UN jeu.
 * @param {object} o
 * @param {string} o.gameDir         dossier propre au jeu (bibliothèque ou registre)
 * @param {Array}  o.entries         [{ path, size, isDir }] listage du dossier (profondeur ≤ 2)
 * @param {object} [o.game]          ligne bibliothèque { instalado, install_stage, ruta_ejecutable, exeExists }
 * @param {object} [o.record]        registre de l'app { gameDir, extracted, archives[], installer{ setupPath, destino, finished } }
 * @param {object} [o.verifications] { [cheminPremierVolume]: résultat de verifyExtracted }
 * @param {string[]} [o.forbiddenDirs] racines de bibliothèque (jamais nettoyées en tant que « jeu »)
 * @returns {{ deletions: Array<{path,size,reason}>, kept: Array<{path,size,reason}>, freedBytes: number, status: string, needsListing: string[] }}
 */
function planLeftoverCleanup({ gameDir, entries = [], game = null, record = null, verifications = {}, forbiddenDirs = [] } = {}) {
  const result = { deletions: [], kept: [], freedBytes: 0, status: 'rien', needsListing: [] };
  if (!gameDir) { result.status = 'dossier-inconnu'; return result; }
  const resolved = path.resolve(String(gameDir));
  if (norm(resolved) === norm(path.parse(resolved).root)) {
    result.status = 'racine-lecteur';
    return result;
  }
  if (forbiddenDirs.some((d) => samePath(d, resolved))) { result.status = 'racine-bibliotheque'; return result; }
  //Un téléchargement inachevé (fichier temporaire ou point de reprise) : on ne touche à rien.
  if (entries.some((e) => e && !e.isDir && IN_PROGRESS_RE.test(path.basename(String(e.path || ''))))) {
    result.status = 'telechargement-inacheve';
    return result;
  }

  const files = new Map();
  for (const e of entries) {
    if (e && !e.isDir && e.path) files.set(norm(e.path), { path: e.path, size: Number(e.size) || 0, mtimeMs: Number(e.mtimeMs) || 0 });
  }
  //Registre : seulement les fichiers déjà là au moment de l'extraction (un nouveau
  //téléchargement du même jeu, au même nom, n'est jamais pris pour un reste).
  const recordTime = Date.parse(record?.at || '') || 0;
  const exe = String(game?.ruta_ejecutable || '').trim();
  const exeOk = Boolean(exe) && game?.exeExists === true;
  const libraryComplete = Boolean(game) && Number(game.instalado) === 1
    && game.install_stage !== 'installer_pending' && exeOk && isInside(resolved, exe);
  const recordComplete = Boolean(record) && record.extracted === true && samePath(record.gameDir, resolved);

  const chosen = new Map();
  const kept = new Map();
  const keep = (p, size, reason) => { const k = norm(p); if (!chosen.has(k) && !kept.has(k)) kept.set(k, { path: p, size: Number(size) || 0, reason }); };
  const take = (p, reason, { allowInstaller = false } = {}) => {
    const k = norm(p);
    const file = files.get(k);
    if (!file) return; //absent du disque : rien à faire
    if (!isInside(resolved, file.path)) { keep(file.path, file.size, 'hors-du-dossier'); return; }
    if (exe && samePath(exe, file.path)) { keep(file.path, file.size, 'executable-du-jeu'); return; }
    if (isNeverDeletable(file.path)) { keep(file.path, file.size, 'protege'); return; }
    if (isInstallerData(file.path) && !allowInstaller) { keep(file.path, file.size, 'installeur'); return; }
    if (/\.exe$/i.test(file.path) && !(allowInstaller && /^setup(-[\w-]+)?\.exe$/i.test(path.basename(file.path)))) {
      keep(file.path, file.size, 'executable'); return;
    }
    kept.delete(k);
    if (!chosen.has(k)) chosen.set(k, { path: file.path, size: file.size, reason });
  };

  // A. Registre de l'app : volumes exactement listés lors d'une extraction vérifiée.
  if (recordComplete && Array.isArray(record.archives)) {
    for (const p of record.archives) {
      if (!isInside(resolved, p)) { keep(p, 0, 'hors-du-dossier'); continue; }
      const file = files.get(norm(p));
      if (file && (!recordTime || !file.mtimeMs || file.mtimeMs > recordTime + RECORD_SLACK_MS)) {
        keep(file.path, file.size, 'plus-recent-que-le-registre');
        continue;
      }
      take(p, 'registre');
    }
  }

  // B. Repack installé AILLEURS par l'installeur automatique, fin enregistrée.
  const inst = record?.installer;
  if (inst && inst.finished === true && inst.setupPath && inst.destino && samePath(record.gameDir, resolved)) {
    const repackDir = path.dirname(String(inst.setupPath));
    const elsewhere = !samePath(repackDir, inst.destino) && !isInside(repackDir, inst.destino) && !isInside(inst.destino, repackDir);
    const installedOk = exeOk && isInside(inst.destino, exe);
    const instTime = Date.parse(inst.at || '') || 0;
    if ((samePath(repackDir, resolved) || isInside(resolved, repackDir)) && elsewhere && installedOk) {
      for (const file of files.values()) {
        //Repack retéléchargé après l'installation : ce n'est pas un reste.
        if (!instTime || !file.mtimeMs || file.mtimeMs > instTime + RECORD_SLACK_MS) {
          if (samePath(path.dirname(file.path), repackDir) || isInside(repackDir, file.path)) keep(file.path, file.size, 'plus-recent-que-le-registre');
          continue;
        }
        const dir = path.dirname(file.path);
        const direct = samePath(dir, repackDir);
        const inMd5 = isInside(repackDir, file.path) && /^md5$/i.test(path.basename(dir)) && samePath(path.dirname(dir), repackDir);
        if (direct && (isInstallerData(file.path) || archiveVolumeInfo(path.basename(file.path)))) take(file.path, 'installe-ailleurs', { allowInstaller: true });
        else if (inMd5) take(file.path, 'installe-ailleurs', { allowInstaller: true });
      }
    } else {
      for (const file of files.values()) if (isInstallerData(file.path)) keep(file.path, file.size, 'installation-non-confirmee');
    }
  } else {
    for (const file of files.values()) if (isInstallerData(file.path) && !chosen.has(norm(file.path))) keep(file.path, file.size, 'installeur');
  }

  // C. Volumes reconnus au nom, à côté du contenu extrait, confirmés par 7z.
  const sets = findArchiveSets(entries, resolved);
  for (const set of sets) {
    const volumes = set.volumes;
    // [rework] jeu installé + exécutable à côté : preuve 7z « ≥ 90 % » (règle d'origine).
    // Sinon (jeu non installé, repack jamais lancé, aucun registre) : preuve 7z STRICTE.
    const installedHere = (libraryComplete || recordComplete) && exeOk && isInside(set.dir, exe);
    if (!set.first) {
      for (const v of volumes) keep(v.path, v.size, 'premier-volume-absent');
      continue;
    }
    const check = verifications[set.first] || verifications[norm(set.first)];
    if (!check) {
      result.needsListing.push(set.first);
      for (const v of volumes) keep(v.path, v.size, 'a-verifier');
      continue;
    }
    if (installedHere ? !check.ok : check.complete !== true) {
      const why = installedHere ? 'contenu-non-confirme'
        : (!libraryComplete && !recordComplete ? 'extraction-non-confirmee' : 'contenu-extrait-absent');
      for (const v of volumes) keep(v.path, v.size, why);
      continue;
    }
    for (const v of volumes) take(v.path, installedHere ? 'volume-extrait' : 'volume-extrait-prouve-7z');
  }

  if (!libraryComplete && !recordComplete && !chosen.size && !result.needsListing.length) {
    result.status = 'extraction-non-confirmee';
  }
  result.deletions = [...chosen.values()];
  result.kept = [...kept.values()];
  result.freedBytes = result.deletions.reduce((s, d) => s + d.size, 0);
  if (result.deletions.length) result.status = 'a-nettoyer';
  else if (result.status === 'rien' && result.needsListing.length) result.status = 'a-verifier';
  return result;
}

/** Volumes d'archive (nom seul) : pour l'espace déjà téléchargé lors d'une reprise. */
function isDownloadLeftoverName(fileName) {
  const name = String(fileName || '');
  return Boolean(archiveVolumeInfo(name)) || /\.part$/i.test(name) || /^fg-.*\.bin$/i.test(name);
}

module.exports = {
  archiveVolumeInfo,
  findArchiveSets,
  verifyExtracted,
  planLeftoverCleanup,
  isInstallerData,
  isNeverDeletable,
  isInside,
  isDownloadLeftoverName,
  MIN_EXTRACTED_RATIO
};
