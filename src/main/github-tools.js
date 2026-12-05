'use strict';

// ═══════════════════════════════════════════════════════════════
// MISES À JOUR DES OUTILS PUBLIÉS SUR GITHUB
//
// Les repacks récents (GTA VI « Xbox Recompile », etc.) embarquent un
// launcher dont la mise à jour automatique est volontairement désactivée
// par l'auteur : il faut surveiller GitHub à la main. Ce module le fait.
// Il reste DÉSACTIVÉ par défaut : rien n'est téléchargé sans accord.
// ═══════════════════════════════════════════════════════════════

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { Readable } = require('stream');
let electron = {};
try { electron = require('electron'); } catch { electron = {}; }
const { app, ipcMain } = electron;

const STATE_FILE = 'github-tools.json';
const USER_AGENT = 'Project-Lightning/5.0 (+https://github.com/LightnigFast/Project-Lightning)';

//Outils connus. `repo` est le dépôt GitHub officiel ; `exePattern` sert à
//retrouver l'exécutable déjà installé dans les dossiers de jeux.
const DEFAULT_TOOLS = [
  {
    id: 'americas-launcher',
    name: 'Americas Launcher',
    repo: 'isaac-btw/AmericasLauncher',
    description: 'Launcher des repacks Xbox Series (GTA VI et autres).',
    exePattern: /americas[\s._-]*launcher.*\.exe$/i,
    assetPattern: /\.(zip|7z|exe)$/i
  }
];

function statePath() {
  return path.join(app.getPath('userData'), STATE_FILE);
}

function readState() {
  try {
    const payload = JSON.parse(fs.readFileSync(statePath(), 'utf8'));
    return {
      auto: payload.auto === true,
      tools: payload.tools && typeof payload.tools === 'object' ? payload.tools : {},
      lastCheck: Number(payload.lastCheck) || 0
    };
  } catch {
    return { auto: false, tools: {}, lastCheck: 0 };
  }
}

function writeState(state) {
  const file = statePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state, null, 1), 'utf8');
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function githubHeaders() {
  const headers = {
    'User-Agent': USER_AGENT,
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function githubJson(url) {
  const response = await fetch(url, { headers: githubHeaders() });
  if (!response.ok) throw new Error(`GitHub ${response.status} (${url})`);
  return response.json();
}

function normalizeVersion(value) {
  return String(value || '').trim().replace(/^v/i, '');
}

/** 2.1.5 et 2.1.5.0 sont la même version ; seule une vraie hausse compte. */
function isNewerVersion(latest, installed) {
  const a = normalizeVersion(latest).split('.').map((n) => parseInt(n, 10) || 0);
  const b = normalizeVersion(installed).split('.').map((n) => parseInt(n, 10) || 0);
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const left = a[i] || 0;
    const right = b[i] || 0;
    if (left !== right) return left > right;
  }
  return false;
}

function versionFromName(name) {
  const match = /v?(\d+\.\d+(?:\.\d+)?)/i.exec(String(name || ''));
  return match ? match[1] : '';
}

function readExeVersion(exePath) {
  if (!exePath || !fs.existsSync(exePath)) return '';
  if (process.platform !== 'win32') return '';
  try {
    const out = execFileSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      `(Get-Item -LiteralPath '${String(exePath).replace(/'/g, "''")}').VersionInfo.FileVersion`
    ], { encoding: 'utf8', timeout: 10000, windowsHide: true });
    const value = String(out || '').trim();
    if (value) return normalizeVersion(value);
  } catch { /*ignore*/ }
  return versionFromName(path.basename(exePath));
}

function candidateRoots() {
  const roots = new Set();
  const dataDir = app.getPath('userData');
  const config = readJson(path.join(dataDir, 'config.json'));
  if (config?.instaladorDestino) roots.add(config.instaladorDestino);
  try { roots.add(app.getPath('downloads')); } catch { /*ignore*/ }
  roots.add('C:\\Games');
  roots.add('D:\\Games');
  roots.add('E:\\Games');
  return [...roots].filter((root) => {
    try { return root && fs.existsSync(root); } catch { return false; }
  });
}

/** Cherche l'exécutable d'un outil dans les dossiers de jeux (profondeur bornée). */
function findInstalledExe(tool, preferredDir = '') {
  const direct = preferredDir ? path.join(preferredDir) : '';
  if (direct && fs.existsSync(direct)) {
    const stat = fs.statSync(direct);
    if (stat.isFile() && tool.exePattern.test(direct)) return direct;
    if (stat.isDirectory()) {
      const found = walkForExe(direct, tool.exePattern, 2);
      if (found) return found;
    }
  }
  for (const root of candidateRoots()) {
    const found = walkForExe(root, tool.exePattern, 4);
    if (found) return found;
  }
  return '';
}

function walkForExe(dir, pattern, depth, budget = { left: 6000 }) {
  if (depth < 0 || budget.left <= 0) return '';
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return ''; }
  for (const entry of entries) {
    if (budget.left-- <= 0) return '';
    if (entry.name.startsWith('$') || entry.name === 'node_modules' || entry.name === 'Windows') continue;
    const full = path.join(dir, entry.name);
    if (entry.isFile() && pattern.test(entry.name)) return full;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('$') || entry.name === 'node_modules' || entry.name === 'Windows') continue;
    const found = walkForExe(path.join(dir, entry.name), pattern, depth - 1, budget);
    if (found) return found;
  }
  return '';
}

function pickAsset(release, tool) {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const usable = assets.filter((asset) => tool.assetPattern.test(asset.name || ''));
  if (!usable.length) return null;
  //Un zip contient souvent l'exe + ses DLL : priorité au zip.
  const zip = usable.find((asset) => /\.(zip|7z)$/i.test(asset.name));
  return zip || usable[0];
}

function get7zPath() {
  const candidates = [
    path.join(process.resourcesPath || '', 'binaries', 'win', '7z.exe'),
    path.join(__dirname, '..', '..', 'binaries', 'win', '7z.exe'),
    path.join(__dirname, '..', '..', '..', 'resources', 'binaries', 'win', '7z.exe')
  ];
  return candidates.find((candidate) => {
    try { return fs.existsSync(candidate); } catch { return false; }
  }) || '';
}

function extractZip(archivePath, destDir) {
  const sevenZip = get7zPath();
  if (!sevenZip) throw new Error('7z.exe introuvable pour extraire la mise à jour');
  fs.mkdirSync(destDir, { recursive: true });
  execFileSync(sevenZip, ['x', '-y', `-o${destDir}`, archivePath], { windowsHide: true, timeout: 180000 });
}

function findFileRecursive(dir, pattern, depth = 4) {
  if (depth < 0) return '';
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return ''; }
  for (const entry of entries) {
    if (entry.isFile() && pattern.test(entry.name)) return path.join(dir, entry.name);
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findFileRecursive(path.join(dir, entry.name), pattern, depth - 1);
    if (found) return found;
  }
  return '';
}

async function downloadToFile(url, destPath) {
  const response = await fetch(url, {
    headers: { ...githubHeaders(), Accept: 'application/octet-stream' },
    redirect: 'follow'
  });
  if (!response.ok || !response.body) throw new Error(`téléchargement GitHub ${response.status}`);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const out = fs.createWriteStream(destPath);
  await new Promise((resolve, reject) => {
    const readable = Readable.fromWeb(response.body);
    readable.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
    readable.pipe(out);
  });
  return destPath;
}

async function checkTool(tool) {
  const state = readState();
  const saved = state.tools[tool.id] || {};
  const exePath = findInstalledExe(tool, saved.targetDir || '');
  const installedVersion = readExeVersion(exePath) || normalizeVersion(saved.installedVersion || '');
  let release = null;
  let error = '';
  try {
    release = await githubJson(`https://api.github.com/repos/${tool.repo}/releases/latest`);
  } catch (err) {
    error = String(err?.message || err);
  }
  const latestVersion = normalizeVersion(release?.tag_name || '');
  const asset = release ? pickAsset(release, tool) : null;
  return {
    id: tool.id,
    name: tool.name,
    repo: tool.repo,
    description: tool.description,
    exePath,
    installedVersion,
    latestVersion,
    updateAvailable: Boolean(exePath && asset && latestVersion && (!installedVersion || isNewerVersion(latestVersion, installedVersion))),
    assetName: asset?.name || '',
    assetSize: asset?.size || 0,
    releaseUrl: release?.html_url || `https://github.com/${tool.repo}/releases`,
    publishedAt: release?.published_at || '',
    error
  };
}

async function checkAll() {
  const state = readState();
  const tools = DEFAULT_TOOLS.map((tool) => ({ ...tool, ...(state.tools[tool.id] || {}) }));
  const results = [];
  for (const tool of DEFAULT_TOOLS) results.push(await checkTool(tool));
  state.lastCheck = Date.now();
  for (const result of results) {
    if (!state.tools[result.id]) state.tools[result.id] = {};
    state.tools[result.id].latestVersion = result.latestVersion;
    if (result.installedVersion) state.tools[result.id].installedVersion = result.installedVersion;
  }
  writeState(state);
  return results;
}

async function installTool(toolId, { targetDir = '' } = {}) {
  const tool = DEFAULT_TOOLS.find((entry) => entry.id === toolId);
  if (!tool) throw new Error(`Outil inconnu : ${toolId}`);
  const state = readState();
  const saved = state.tools[tool.id] || {};
  const exePath = findInstalledExe(tool, targetDir || saved.targetDir || '');
  if (!exePath) throw new Error(`${tool.name} n'est pas installé : lancez d'abord le jeu / le repack.`);

  const release = await githubJson(`https://api.github.com/repos/${tool.repo}/releases/latest`);
  const asset = pickAsset(release, tool);
  if (!asset) throw new Error(`Aucun fichier téléchargeable dans la dernière release de ${tool.repo}`);

  const workDir = path.join(os.tmpdir(), 'pl-tools', tool.id, String(Date.now()));
  fs.mkdirSync(workDir, { recursive: true });
  const archivePath = path.join(workDir, asset.name);
  await downloadToFile(asset.browser_download_url, archivePath);

  const targetFolder = path.dirname(exePath);
  let sourceFolder = workDir;
  if (/\.(zip|7z)$/i.test(asset.name)) {
    const extractDir = path.join(workDir, 'extract');
    extractZip(archivePath, extractDir);
    sourceFolder = extractDir;
  }

  const newExe = findFileRecursive(sourceFolder, tool.exePattern, 4)
    || findFileRecursive(sourceFolder, /\.exe$/i, 4);
  if (!newExe) throw new Error('La mise à jour ne contient aucun exécutable');

  //Sauvegarde de l'ancien exécutable avant remplacement.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${exePath}.bak-tool-${stamp}`;
  fs.copyFileSync(exePath, backupPath);

  //Un launcher récent embarque des données à côté de l'exécutable
  //(Data\runners.json…) : on recopie l'arborescence extraite, avec sauvegarde
  //des fichiers remplacés, pour que la mise à jour soit complète.
  const sourceRoot = path.dirname(newExe);
  const copied = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const from = path.join(dir, entry.name);
      const to = path.join(targetFolder, path.relative(sourceRoot, from));
      if (entry.isDirectory()) {
        fs.mkdirSync(to, { recursive: true });
        walk(from);
        continue;
      }
      if (!entry.isFile()) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      if (fs.existsSync(to)) {
        try { fs.copyFileSync(to, `${to}.bak-tool-${stamp}`); } catch { /*ignore*/ }
      }
      fs.copyFileSync(from, to);
      copied.push(path.relative(targetFolder, to));
    }
  };
  walk(sourceRoot);

  const installedVersion = readExeVersion(path.join(targetFolder, path.basename(newExe)))
    || normalizeVersion(release.tag_name);
  state.tools[tool.id] = {
    ...saved,
    targetDir: targetFolder,
    installedVersion,
    latestVersion: normalizeVersion(release.tag_name),
    updatedAt: Date.now()
  };
  state.lastCheck = Date.now();
  writeState(state);

  try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /*ignore*/ }
  return {
    ok: true,
    id: tool.id,
    installedVersion,
    latestVersion: normalizeVersion(release.tag_name),
    targetDir: targetFolder,
    exePath: path.join(targetFolder, path.basename(newExe)),
    backupPath,
    copied
  };
}

async function autoUpdate() {
  const state = readState();
  if (!state.auto) return { skipped: true, reason: 'auto désactivé', results: [] };
  const results = await checkAll();
  const applied = [];
  for (const result of results) {
    if (!result.updateAvailable || !result.exePath) continue;
    try {
      applied.push(await installTool(result.id));
    } catch (error) {
      applied.push({ ok: false, id: result.id, error: String(error?.message || error) });
    }
  }
  return { skipped: false, results, applied };
}

function setAuto(enabled) {
  const state = readState();
  state.auto = enabled === true;
  writeState(state);
  return { ok: true, auto: state.auto };
}

function registerIpc() {
  ipcMain.handle('github-tools:list', async () => {
    const state = readState();
    return {
      auto: state.auto,
      lastCheck: state.lastCheck,
      tools: DEFAULT_TOOLS.map((tool) => ({
        id: tool.id,
        name: tool.name,
        repo: tool.repo,
        description: tool.description,
        installedVersion: state.tools[tool.id]?.installedVersion || '',
        latestVersion: state.tools[tool.id]?.latestVersion || '',
        targetDir: state.tools[tool.id]?.targetDir || ''
      }))
    };
  });

  ipcMain.handle('github-tools:check', async () => {
    try { return { ok: true, tools: await checkAll() }; }
    catch (error) { return { ok: false, error: String(error?.message || error), tools: [] }; }
  });

  ipcMain.handle('github-tools:update', async (_, payload = {}) => {
    try { return await installTool(payload.id, payload); }
    catch (error) { return { ok: false, error: String(error?.message || error) }; }
  });

  ipcMain.handle('github-tools:setAuto', async (_, enabled) => setAuto(enabled));

  ipcMain.handle('github-tools:autoUpdate', async () => {
    try { return { ok: true, ...(await autoUpdate()) }; }
    catch (error) { return { ok: false, error: String(error?.message || error) }; }
  });
}

module.exports = {
  DEFAULT_TOOLS,
  registerIpc,
  checkAll,
  checkTool,
  installTool,
  autoUpdate,
  setAuto,
  readState,
  writeState,
  normalizeVersion,
  isNewerVersion,
  findInstalledExe
};
