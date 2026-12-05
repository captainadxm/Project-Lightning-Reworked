'use strict';

// ═══════════════════════════════════════════════════════════════
// DESTINATION D'INSTALLATION RAPIDE  ([design], module ajouté)
//
// Un repack lourd (GTA VI : 208 Go) passe 1 à 2,5 h à décompresser et écrire.
// Sur un disque dur mécanique (~100 Mo/s, pire en lecture/écriture mêlées),
// l'écriture seule ajoute 35-45 min au minimum. Règle : si le dossier
// configuré est sur un HDD et qu'un SSD a la place (avec une réserve), un GROS
// jeu s'installe sur le SSD, dans le même chemin relatif (D:\Games -> C:\Games).
// Les petits jeux restent où l'utilisateur l'a choisi. Un dossier passé
// explicitement par l'interface n'est jamais remplacé.
// ═══════════════════════════════════════════════════════════════

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const BIG_GAME_BYTES = 20 * 1024 ** 3;        // en dessous : on ne déplace rien
const INSTALL_RATIO = 1.5;                     // repack compressé -> jeu installé (GTA VI : 147 -> 209 Go)
const SSD_RESERVE_BYTES = 50 * 1024 ** 3;      // le SSD système garde au moins 50 Go libres
const CACHE_MS = 5 * 60 * 1000;

let cache = { at: 0, drives: null };

/** { 'C': { ssd: true, free: n }, 'D': { ssd: false, free: n } } */
function readDrives() {
  if (cache.drives && Date.now() - cache.at < CACHE_MS) return Promise.resolve(cache.drives);
  const script = [
    '$out = @()',
    'foreach ($p in Get-Partition | Where-Object DriveLetter) {',
    '  $d = Get-PhysicalDisk | Where-Object { [string]$_.DeviceId -eq [string]$p.DiskNumber } | Select-Object -First 1',
    '  $v = Get-Volume -DriveLetter $p.DriveLetter -ErrorAction SilentlyContinue',
    '  $out += [pscustomobject]@{ letter = [string]$p.DriveLetter; media = [string]$d.MediaType; bus = [string]$d.BusType; free = [double]$v.SizeRemaining }',
    '}',
    '$out | ConvertTo-Json -Compress'
  ].join('\n');
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20000 }, (err, stdout) => {
      const drives = {};
      if (!err) {
        try {
          let list = JSON.parse(String(stdout || '').trim() || '[]');
          if (!Array.isArray(list)) list = [list];
          for (const entry of list) {
            const letter = String(entry.letter || '').toUpperCase();
            if (!letter) continue;
            drives[letter] = {
              ssd: /ssd/i.test(entry.media) || /nvme/i.test(entry.bus),
              hdd: /hdd/i.test(entry.media),
              free: Number(entry.free) || 0
            };
          }
        } catch { /*ignore*/ }
      }
      cache = { at: Date.now(), drives };
      resolve(drives);
    });
  });
}

async function folderSize(dir, depth = 0) {
  if (depth > 4) return 0;
  let total = 0;
  let entries = [];
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile()) {
      try { total += (await fs.promises.stat(full)).size; } catch { /*ignore*/ }
    } else if (entry.isDirectory()) {
      total += await folderSize(full, depth + 1);
    }
  }
  return total;
}

/**
 * @param {string} base dossier configuré (ex. D:\Games)
 * @param {string} installerPath setup.exe (son dossier contient les .bin du repack)
 * @returns {Promise<{base:string, changed:boolean, reason:string}>}
 */
async function chooseFastInstallBase(base, installerPath) {
  const keep = (reason) => ({ base, changed: false, reason });
  if (process.platform !== 'win32' || !base) return keep('non Windows / aucun dossier');
  const baseLetter = /^([a-z]):/i.exec(base)?.[1]?.toUpperCase();
  if (!baseLetter) return keep('chemin sans lettre de lecteur');

  const repackBytes = installerPath ? await folderSize(path.dirname(installerPath)) : 0;
  const needed = repackBytes * INSTALL_RATIO;
  if (needed < BIG_GAME_BYTES) return keep(`petit jeu (${(needed / 1024 ** 3).toFixed(1)} Go estimés)`);

  const drives = await readDrives();
  const current = drives[baseLetter];
  if (!current || current.ssd || !current.hdd) return keep(`${baseLetter}: déjà rapide ou type inconnu`);

  const candidates = Object.entries(drives)
    .filter(([letter, info]) => letter !== baseLetter && info.ssd && info.free - needed >= SSD_RESERVE_BYTES)
    .sort((a, b) => b[1].free - a[1].free);
  if (!candidates.length) {
    return keep(`aucun SSD avec ${(needed / 1024 ** 3).toFixed(0)} Go + 50 Go de réserve`);
  }
  const [letter] = candidates[0];
  const relative = base.replace(/^[a-z]:[\\/]*/i, '') || 'Games';
  const next = `${letter}:\\${relative}`;
  return {
    base: next,
    changed: true,
    reason: `${baseLetter}: est un disque dur ; ${letter}: (SSD) a la place pour ${(needed / 1024 ** 3).toFixed(0)} Go`
  };
}

module.exports = { chooseFastInstallBase, readDrives };
