'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const GITHUB_LATEST_URL = 'https://api.github.com/repos/isaac-btw/AmericasLauncher/releases/latest';
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

function getLocalAppData() {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
}

function getLauncherConfigPath() {
  return path.join(getLocalAppData(), 'AmericasLauncher', 'config.json');
}

function findLauncherExe(rootDir) {
  if (!rootDir || !fs.existsSync(rootDir)) return '';
  const candidates = [
    path.join(rootDir, 'AmericasLauncher.exe'),
    path.join(rootDir, 'Americas Launcher.exe')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  try {
    for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.toLowerCase() !== 'game') {
        const sub = findLauncherExe(path.join(rootDir, entry.name));
        if (sub) return sub;
      }
    }
  } catch { /*ignore*/ }
  return '';
}

function findRepackRoot(startPath) {
  let dir = startPath ? path.resolve(startPath) : '';
  if (!dir) return '';
  try {
    if (fs.existsSync(dir) && fs.statSync(dir).isFile()) dir = path.dirname(dir);
  } catch { /*ignore*/ }
  for (let i = 0; i < 4 && dir; i += 1) {
    if (fs.existsSync(path.join(dir, 'game', 'game_scarlett_master.exe')) || fs.existsSync(path.join(dir, 'game'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return startPath && fs.existsSync(startPath) ? (fs.statSync(startPath).isFile() ? path.dirname(startPath) : startPath) : '';
}

function configureAmericasLauncher(repackRoot, language = 'fr') {
  if (!repackRoot) return false;
  const gameFolder = path.join(repackRoot, 'game');
  if (!fs.existsSync(gameFolder)) return false;
  const gameExe = path.join(gameFolder, 'game_scarlett_master.exe');
  const configPath = getLauncherConfigPath();

  let current = {};
  try {
    if (fs.existsSync(configPath)) {
      current = JSON.parse(fs.readFileSync(configPath, 'utf8')) || {};
    }
  } catch { current = {}; }

  let changed = false;
  if (current.GameFolder !== gameFolder) {
    current.GameFolder = gameFolder;
    changed = true;
  }
  if (fs.existsSync(gameExe) && current.GameExe !== gameExe) {
    current.GameExe = gameExe;
    changed = true;
  }
  if (!current.Language && language) {
    current.Language = language;
    changed = true;
  }
  if (!changed && fs.existsSync(configPath)) return false;

  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(current, null, 2), 'utf8');
  return true;
}

function extractZipToDir(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    let sevenZip = null;
    try { sevenZip = require('7zip-bin').path7za; } catch { /*fallback*/ }
    if (sevenZip && fs.existsSync(sevenZip)) {
      execFile(sevenZip, ['x', zipPath, `-o${destDir}`, '-y'], { windowsHide: true }, (err) => {
        if (err) reject(err);
        else resolve();
      });
      return;
    }
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`],
      { windowsHide: true },
      (err) => (err ? reject(err) : resolve())
    );
  });
}

async function fetchLatestRelease(timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(GITHUB_LATEST_URL, {
      headers: {
        'User-Agent': 'ProjectLightning',
        'Accept': 'application/vnd.github+json'
      },
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
    const data = await res.json();
    const asset = (data.assets || []).find((a) => /\.zip$/i.test(String(a?.name || '')) && /win/i.test(String(a?.name || '')))
      || (data.assets || []).find((a) => /\.zip$/i.test(String(a?.name || '')));
    return {
      tag: String(data.tag_name || '').trim(),
      assetUrl: String(asset?.browser_download_url || '').trim(),
      assetName: String(asset?.name || '').trim()
    };
  } finally {
    clearTimeout(timer);
  }
}

async function updateAmericasLauncherIfNeeded(launcherDir, userDataDir) {
  if (!launcherDir || !fs.existsSync(launcherDir)) return { updated: false };
  const statePath = userDataDir ? path.join(userDataDir, 'americas-launcher-state.json') : null;
  let state = {};
  if (statePath) {
    try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')) || {}; } catch { state = {}; }
  }
  const now = Date.now();
  if (state.lastCheckedAt && (now - state.lastCheckedAt) < CHECK_INTERVAL_MS && state.tag) {
    return { updated: false, tag: state.tag, cached: true };
  }

  const latest = await fetchLatestRelease();
  if (!latest.tag || !latest.assetUrl) return { updated: false };

  if (state.tag === latest.tag) {
    if (statePath) {
      try { fs.writeFileSync(statePath, JSON.stringify({ ...state, lastCheckedAt: now }, null, 2)); } catch { /*ignore*/ }
    }
    return { updated: false, tag: latest.tag };
  }

  const tempZip = path.join(os.tmpdir(), `americas-launcher-${Date.now()}.zip`);
  try {
    const res = await fetch(latest.assetUrl, { headers: { 'User-Agent': 'ProjectLightning' } });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(tempZip, buf);
    await extractZipToDir(tempZip, launcherDir);
    if (statePath) {
      try {
        fs.writeFileSync(statePath, JSON.stringify({ tag: latest.tag, lastCheckedAt: now, updatedAt: now }, null, 2));
      } catch { /*ignore*/ }
    }
    console.log(`[americas-launcher] Mis à jour vers ${latest.tag} dans ${launcherDir}`);
    return { updated: true, tag: latest.tag };
  } finally {
    try { if (fs.existsSync(tempZip)) fs.unlinkSync(tempZip); } catch { /*ignore*/ }
  }
}

async function ensureAmericasLauncherReady({ gameDir = '', exePath = '', userDataDir = '', language = 'fr' } = {}) {
  const repackRoot = findRepackRoot(gameDir || exePath);
  if (!repackRoot) return { ok: false };

  let configured = false;
  try {
    configured = configureAmericasLauncher(repackRoot, language);
  } catch (err) {
    console.warn('[americas-launcher] configuration impossible:', err?.message || err);
  }

  const foundExe = findLauncherExe(repackRoot);
  const launcherDir = foundExe ? path.dirname(foundExe) : repackRoot;
  let updateResult = { updated: false };
  try {
    updateResult = await updateAmericasLauncherIfNeeded(launcherDir, userDataDir);
  } catch (err) {
    console.warn('[americas-launcher] vérification GitHub impossible:', err?.message || err);
  }

  // [rework] optimisation par PC : re-posée après la configuration et une éventuelle mise à jour du lanceur,
  // sans écraser ce que l'utilisateur a changé (optimisation.js).
  try {
    await require('./optimisation').appliquerAmericas({ motif: updateResult.updated ? 'mise à jour du lanceur' : 'préparation du lanceur' });
  } catch (err) {
    console.warn('[americas-launcher] optimisation impossible:', err?.message || err);
  }

  return { ok: true, configured, updated: updateResult.updated, tag: updateResult.tag || null, launcherExe: findLauncherExe(repackRoot) || foundExe };
}

module.exports = {
  ensureAmericasLauncherReady,
  configureAmericasLauncher,
  findRepackRoot,   // [rework]
  updateAmericasLauncherIfNeeded
};
