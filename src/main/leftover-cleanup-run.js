// [rework] Nettoyage des restes de téléchargement — exécution (disque, 7z, journal).
// Les décisions viennent de leftover-cleanup.js (pur, testé). Ce module n'importe pas
// Electron : il sert aussi à la simulation en ligne de commande (dryRun: true).
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const decide = require('./leftover-cleanup');

const RECORDS_FILE = 'telechargements-termines.json';
const LOG_FILE = 'nettoyage.log';
const FLAG_FILE = 'nettoyage-apres-maj.flag';
const MAX_RECORDS = 200;

// ── Registre des téléchargements terminés (fichier de l'app, jamais touché par le setup) ──
function readRecords(userDataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(userDataDir, RECORDS_FILE), 'utf8'));
    return { version: 1, derniereVersion: raw?.derniereVersion || '', records: Array.isArray(raw?.records) ? raw.records : [] };
  } catch {
    return { version: 1, derniereVersion: '', records: [] };
  }
}

function writeRecords(userDataDir, data) {
  const file = path.join(userDataDir, RECORDS_FILE);
  const tmp = `${file}.tmp`;
  const records = (data.records || []).slice(-MAX_RECORDS);
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, derniereVersion: data.derniereVersion || '', records }, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** Ajoute ou complète l'enregistrement d'un téléchargement (clé : id du téléchargement). */
function upsertRecord(userDataDir, record) {
  if (!record || record.id == null) return null;
  const data = readRecords(userDataDir);
  const idx = data.records.findIndex((r) => r && r.id === record.id);
  const merged = { ...(idx >= 0 ? data.records[idx] : {}), ...record, updatedAt: new Date().toISOString() };
  if (idx >= 0) data.records[idx] = merged; else data.records.push(merged);
  writeRecords(userDataDir, data);
  return merged;
}

// ── Disque ──
async function listGameDir(gameDir, maxDepth = 2) {
  const entries = [];
  async function walk(dir, depth) {
    let items = [];
    try { items = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isSymbolicLink()) continue; //jamais suivre un lien
      if (item.isDirectory()) {
        entries.push({ path: full, size: 0, isDir: true });
        if (depth < maxDepth) await walk(full, depth + 1);
      } else if (item.isFile()) {
        const st = await fs.promises.stat(full).catch(() => null);
        if (st) entries.push({ path: full, size: st.size, mtimeMs: st.mtimeMs, isDir: false });
      }
    }
  }
  await walk(gameDir, 0);
  return entries;
}

function resolveSevenZip({ resourcesPath = process.resourcesPath || '', srcDir = path.join(__dirname, '..') } = {}) {
  const bin = process.platform === 'win32' ? '7z.exe' : '7zz';
  const dir = process.platform === 'win32' ? 'win' : (process.platform === 'darwin' ? 'mac' : 'linux');
  for (const candidate of [path.join(resourcesPath, 'binaries', dir, bin), path.join(srcDir, '..', 'binaries', dir, bin)]) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  try {
    const p = require('7zip-bin').path7za.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
    if (fs.existsSync(p)) return p;
  } catch { /*absent*/ }
  return null;
}

/** Liste le contenu d'une archive (en-têtes seulement, rapide). null si illisible / chiffrée. */
function listArchive(sevenZip, archivePath, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    if (!sevenZip) { resolve(null); return; }
    //Mot de passe factice : une archive à en-têtes chiffrés échoue au lieu d'attendre une saisie.
    const args = ['l', '-slt', '-ba', '-sccUTF-8', '-pPL-NETTOYAGE-SANS-MDP', archivePath];
    let proc;
    try { proc = spawn(sevenZip, args, { windowsHide: true }); } catch { resolve(null); return; }
    const entries = [];
    let current = null;
    let buffer = '';
    //Le bloc qui décrit l'archive elle-même (« Type = Rar5 ») n'est pas une entrée.
    const flush = () => { if (current && current.name && !current.isArchive && current.name !== archivePath) entries.push(current); current = null; };
    const onLine = (line) => {
      if (line.startsWith('Path = ')) { flush(); current = { name: line.slice(7), size: 0, isDir: false }; return; }
      if (!current) return;
      if (line === 'Folder = +' || /^Attributes = D/.test(line)) current.isDir = true;
      else if (line.startsWith('Type = ')) current.isArchive = true;
      else if (line.startsWith('Size = ')) current.size = parseInt(line.slice(7), 10) || 0;
    };
    const timer = setTimeout(() => { try { proc.kill(); } catch { /*ignore*/ } }, timeoutMs);
    proc.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) { onLine(buffer.slice(0, i).replace(/\r$/, '')); buffer = buffer.slice(i + 1); }
    });
    proc.stderr.on('data', () => {});
    proc.on('error', () => { clearTimeout(timer); resolve(null); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (buffer) onLine(buffer.replace(/\r$/, ''));
      flush();
      resolve(code === 0 && entries.length ? entries : null);
    });
  });
}

/** Taille sur disque d'une entrée d'archive (relative au dossier d'extraction), jamais hors de ce dossier. */
function onDiskIn(dir) {
  return (relName) => {
    const rel = String(relName || '').replace(/^[\\/]+/, '');
    if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]+/).includes('..')) return null;
    try {
      const st = fs.statSync(path.join(dir, rel));
      return st.isFile() ? st.size : null;
    } catch { return null; }
  };
}

/** Plan de nettoyage d'un jeu, avec vérification 7z des volumes reconnus au nom. */
async function planGame({ gameDir, game = null, record = null, sevenZip = null, forbiddenDirs = [] }) {
  const entries = await listGameDir(gameDir);
  const g = game ? { ...game, exeExists: Boolean(game.ruta_ejecutable) && fs.existsSync(String(game.ruta_ejecutable)) } : null;
  let plan = decide.planLeftoverCleanup({ gameDir, entries, game: g, record, forbiddenDirs });
  if (plan.needsListing.length) {
    const verifications = {};
    for (const first of plan.needsListing) {
      const listing = await listArchive(sevenZip, first);
      verifications[first] = listing
        ? decide.verifyExtracted(listing, onDiskIn(path.dirname(first)))
        : { ok: false, listedFiles: 0, matchedFiles: 0, listedBytes: 0, matchedBytes: 0, ratio: 0 };
    }
    plan = decide.planLeftoverCleanup({ gameDir, entries, game: g, record, forbiddenDirs, verifications });
    plan.verifications = verifications;
  }
  return plan;
}

function appendLog(userDataDir, line) {
  try {
    const f = path.join(userDataDir, LOG_FILE);
    try { if (fs.statSync(f).size > 2 * 1024 * 1024) fs.renameSync(f, `${f}.old`); } catch { /*absent*/ }
    fs.appendFileSync(f, `${new Date().toISOString()} ${line}\n`, 'utf8');
  } catch { /*ignore*/ }
}

/**
 * Nettoie les jeux donnés. targets : [{ name, gameDir, game, record }].
 * isBusy() est rappelé avant chaque suppression : un téléchargement qui démarre arrête tout.
 */
async function runCleanup({ targets = [], userDataDir, sevenZip = null, forbiddenDirs = [], dryRun = false, isBusy = () => false, reason = '' } = {}) {
  const report = { games: [], totalBytes: 0, aborted: false, dryRun };
  const seen = new Set();
  for (const target of targets) {
    if (!target?.gameDir) continue;
    const key = path.resolve(target.gameDir).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (isBusy()) { report.aborted = true; break; }
    let st = null;
    try { st = fs.statSync(target.gameDir); } catch { /*absent*/ }
    if (!st?.isDirectory()) continue;
    const plan = await planGame({ ...target, sevenZip, forbiddenDirs });
    const done = { name: target.name || path.basename(target.gameDir), gameDir: target.gameDir, freedBytes: 0, deleted: [], kept: plan.kept, planned: plan.deletions, status: plan.status, verifications: plan.verifications || null };
    if (!dryRun) {
      for (const d of plan.deletions) {
        if (isBusy()) { report.aborted = true; break; }
        try {
          const now = fs.lstatSync(d.path);
          //Le fichier a changé depuis la décision : on garde.
          if (!now.isFile() || now.isSymbolicLink() || now.size !== d.size) continue;
          fs.unlinkSync(d.path);
          done.freedBytes += d.size;
          done.deleted.push(d);
          appendLog(userDataDir, `SUPPRIME ${d.size} o  ${d.path}  [${d.reason}] (${done.name})`);
        } catch (error) {
          if (error?.code !== 'ENOENT') appendLog(userDataDir, `ECHEC ${d.path} : ${error?.message || error}`);
        }
      }
      if (done.deleted.length) {
        appendLog(userDataDir, `BILAN ${done.name} : ${done.deleted.length} fichier(s), ${done.freedBytes} o libérés${reason ? ` (${reason})` : ''}`);
      }
    } else {
      done.freedBytes = plan.freedBytes;
    }
    report.totalBytes += done.freedBytes;
    report.games.push(done);
    if (report.aborted) break;
  }
  // [rework] bilan toujours écrit (même sans rien supprimer) : permet de vérifier chez un ami que l'analyse a tourné
  if (!dryRun && userDataDir) {
    const detail = report.games.map((g) => `${g.name}=${g.status || '?'}${g.deleted.length ? `/${g.deleted.length} suppr.` : ''}${g.kept?.length ? `/${g.kept.length} gardé(s)` : ''}`).join(', ');
    appendLog(userDataDir, `ANALYSE ${reason || 'démarrage'} : ${report.games.length} jeu(x), ${report.totalBytes} o libérés${report.aborted ? ' (interrompue : app occupée)' : ''}${detail ? ' — ' + detail : ''}`);
  }
  return report;
}

/** Drapeau posé par le setup après une mise à jour : lu puis supprimé. */
function consumeUpdateFlag(userDataDir) {
  const f = path.join(userDataDir, FLAG_FILE);
  try {
    if (!fs.existsSync(f)) return false;
    fs.unlinkSync(f);
    return true;
  } catch { return false; }
}

module.exports = {
  RECORDS_FILE,
  LOG_FILE,
  FLAG_FILE,
  readRecords,
  writeRecords,
  upsertRecord,
  listGameDir,
  resolveSevenZip,
  listArchive,
  onDiskIn,
  planGame,
  runCleanup,
  consumeUpdateFlag
};
