// Lecteurs de bibliothèques Steam, Epic Games et GOG.
// RÈGLE : lecture seule. Aucune écriture dans les dossiers des stores, aucun réseau,
// aucun compte, aucune clé. Seuls fs.readFile / fs.readdir / fs.stat et « reg query » sont utilisés.
'use strict';

const fsp = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');
const { parseKeyValues, kvGet } = require('./keyvalues');

const CHUNK = 25; // éléments traités avant de rendre la main à la boucle d'événements

const yieldToLoop = () => new Promise((r) => setImmediate(r));

async function exists(p) {
    try { await fsp.access(p); return true; } catch { return false; }
}
async function isDir(p) {
    try { return (await fsp.stat(p)).isDirectory(); } catch { return false; }
}
function toFileUrl(p) {
    return 'file:///' + String(p).replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:');
}

// ─── Registre Windows (lecture via reg.exe, jamais d'écriture) ───────────────────
function regQuery(key, { recursive = false } = {}) {
    return new Promise((resolve) => {
        if (process.platform !== 'win32') return resolve(null);
        const args = ['query', key];
        if (recursive) args.push('/s');
        execFile('reg', args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
            if (err) return resolve(null); // clé absente
            resolve(parseRegOutput(stdout));
        });
    });
}

/** Sortie de « reg query » → { 'HKEY_…\\Clé': { nom: valeur } } */
function parseRegOutput(stdout) {
    const out = {};
    let current = null;
    for (const raw of String(stdout || '').split(/\r?\n/)) {
        if (!raw.trim()) continue;
        if (/^HKEY_/i.test(raw)) { current = raw.trim(); out[current] = out[current] || {}; continue; }
        const m = raw.match(/^\s{2,}(.+?)\s{2,}(REG_\w+)\s{2,}(.*)$/) || raw.match(/^\s{2,}(.+?)\s{2,}(REG_\w+)\s*$/);
        if (m && current) {
            const name = m[1] === '(Default)' || m[1] === '(par défaut)' ? '' : m[1];
            out[current][name] = m[3] !== undefined ? m[3].trim() : '';
        }
    }
    return out;
}

// ─── Processus (store ouvert ou fermé) ───────────────────────────────────────────
function listProcesses() {
    return new Promise((resolve) => {
        if (process.platform !== 'win32') return resolve(new Set());
        execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
            if (err) return resolve(new Set());
            const names = new Set();
            for (const line of stdout.split(/\r?\n/)) {
                const m = line.match(/^"([^"]+)"/);
                if (m) names.add(m[1].toLowerCase());
            }
            resolve(names);
        });
    });
}

// ════════════════════════════════════════════════════════════════════════════════
// STEAM
// ════════════════════════════════════════════════════════════════════════════════
// Outils Steam qui ne sont pas des jeux (runtimes, redistribuables, Proton).
const STEAM_TOOL_IDS = new Set(['228980', '1070560', '1391110', '1628350', '1493710', '2180100',
    '961940', '1054830', '1113280', '1245040', '1420170', '1580130', '1887720', '2348590', '2805730', '3658110']);
const STEAM_TOOL_NAME = /^(proton\b|steam linux runtime|steamworks common redistributables)/i;

async function findSteamRoot() {
    const candidates = [];
    const hkcu = await regQuery('HKCU\\Software\\Valve\\Steam');
    const v1 = hkcu && Object.values(hkcu)[0];
    if (v1?.SteamPath) candidates.push(v1.SteamPath);
    const hklm = await regQuery('HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam');
    const v2 = hklm && Object.values(hklm)[0];
    if (v2?.InstallPath) candidates.push(v2.InstallPath);
    candidates.push('C:\\Program Files (x86)\\Steam');
    for (const c of candidates) {
        const p = path.normalize(c);
        if (await exists(path.join(p, 'steamapps'))) return p;
    }
    return null;
}

/** libraryfolders.vdf → liste des disques de bibliothèque (ancien et nouveau format). */
function steamLibraryPaths(vdfText, steamRoot) {
    const kv = parseKeyValues(vdfText);
    const lf = kvGet(kv, 'libraryfolders') || kvGet(kv, 'LibraryFolders') || {};
    const paths = [];
    for (const [key, val] of Object.entries(lf)) {
        if (!/^\d+$/.test(key)) continue; // ignore TimeNextStatsReport, contentstatsid…
        const p = typeof val === 'string' ? val : kvGet(val, 'path');
        if (p) paths.push(path.normalize(p));
    }
    if (steamRoot) paths.unshift(path.normalize(steamRoot));
    const seen = new Set();
    return paths.filter((p) => { const k = p.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Cherche library_600x900.jpg (ou sa variante localisée _french, _german…) dans le cache local de Steam. */
async function findSteamImage(cacheDir, appid, fileName) {
    const base = path.join(cacheDir, String(appid));
    const dot = fileName.lastIndexOf('.');
    const re = new RegExp(`^${fileName.slice(0, dot)}(_[a-z]+)?\\${fileName.slice(dot)}$`, 'i');
    const pickIn = async (dir) => {
        let names = [];
        try { names = await fsp.readdir(dir); } catch { return null; }
        const exact = names.find((n) => n.toLowerCase() === fileName.toLowerCase());
        const hit = exact || names.find((n) => re.test(n));
        return hit ? path.join(dir, hit) : null;
    };
    const direct = await pickIn(base);
    if (direct) return direct;
    // Steam récent : sous-dossiers hachés par app.
    try {
        for (const entry of await fsp.readdir(base, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const p = await pickIn(path.join(base, entry.name));
            if (p) return p;
        }
    } catch {}
    return null;
}

async function scanSteam({ steamRoot, onProgress } = {}) {
    const result = { store: 'steam', estado: 'ok', juegos: [], avertissements: [], dossiers: [] };
    const root = steamRoot === undefined ? await findSteamRoot() : steamRoot;
    if (!root || !(await isDir(root))) {
        result.estado = 'introuvable';
        result.detalle = root || null;
        return result;
    }
    result.raiz = root;

    let libs = [root];
    const vdfPath = path.join(root, 'steamapps', 'libraryfolders.vdf');
    try {
        libs = steamLibraryPaths(await fsp.readFile(vdfPath, 'utf8'), root);
    } catch (err) {
        result.avertissements.push({ code: 'vdf_illisible', ruta: vdfPath, mensaje: String(err.message || err) });
    }

    // Collecte des manifestes sur TOUS les disques.
    const manifests = [];
    for (const lib of libs) {
        const steamapps = path.join(lib, 'steamapps');
        if (!(await isDir(steamapps))) {
            result.avertissements.push({ code: 'dossier_absent', ruta: lib });
            result.dossiers.push({ ruta: lib, presente: false, juegos: 0 });
            continue;
        }
        let files = [];
        try { files = (await fsp.readdir(steamapps)).filter((f) => /^appmanifest_\d+\.acf$/i.test(f)); }
        catch (err) { result.avertissements.push({ code: 'dossier_illisible', ruta: steamapps, mensaje: String(err.message || err) }); }
        result.dossiers.push({ ruta: lib, presente: true, juegos: files.length });
        for (const f of files) manifests.push({ lib, file: path.join(steamapps, f) });
    }

    const cacheDir = path.join(root, 'appcache', 'librarycache');
    const total = manifests.length;
    onProgress?.({ store: 'steam', hechos: 0, total });

    for (let i = 0; i < total; i++) {
        const { lib, file } = manifests[i];
        try {
            const kv = parseKeyValues(await fsp.readFile(file, 'utf8'));
            const st = kvGet(kv, 'AppState') || {};
            const appid = String(kvGet(st, 'appid') || '').trim();
            const name = String(kvGet(st, 'name') || '').trim();
            const installdir = String(kvGet(st, 'installdir') || '').trim();
            const flags = Number(kvGet(st, 'StateFlags') || 0);
            if (!appid || !/^\d+$/.test(appid)) throw new Error('appid manquant');
            if (STEAM_TOOL_IDS.has(appid) || STEAM_TOOL_NAME.test(name)) continue;
            if ((flags & 4) === 0) continue; // pas entièrement installé (téléchargement en cours)
            const installPath = installdir ? path.join(lib, 'steamapps', 'common', installdir) : null;
            const presente = installPath ? await isDir(installPath) : false;
            const cover = await findSteamImage(cacheDir, appid, 'library_600x900.jpg');
            const hero = await findSteamImage(cacheDir, appid, 'library_hero.jpg');
            const logo = await findSteamImage(cacheDir, appid, 'logo.png');
            const lastPlayed = Number(kvGet(st, 'LastPlayed') || 0) * 1000;
            result.juegos.push({
                store: 'steam',
                storeId: appid,
                nombre: name || `Steam ${appid}`,
                installPath,
                tamano: Number(kvGet(st, 'SizeOnDisk') || 0) || null,
                presente,
                lastPlayed,
                cover: cover ? toFileUrl(cover) : `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_600x900.jpg`,
                hero: hero ? toFileUrl(hero) : `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_hero.jpg`,
                logo: logo ? toFileUrl(logo) : null
            });
        } catch (err) {
            result.avertissements.push({ code: 'manifeste_illisible', ruta: file, mensaje: String(err.message || err) });
        }
        if ((i + 1) % CHUNK === 0) {
            onProgress?.({ store: 'steam', hechos: i + 1, total });
            await yieldToLoop();
        }
    }
    onProgress?.({ store: 'steam', hechos: total, total });
    return result;
}

// ════════════════════════════════════════════════════════════════════════════════
// EPIC GAMES
// ════════════════════════════════════════════════════════════════════════════════
const EPIC_MANIFESTS = 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests';

async function scanEpic({ manifestsDir = EPIC_MANIFESTS, onProgress } = {}) {
    const result = { store: 'epic', estado: 'ok', juegos: [], avertissements: [], dossiers: [] };
    if (!(await isDir(manifestsDir))) {
        result.estado = 'introuvable';
        result.detalle = manifestsDir;
        return result;
    }
    let files = [];
    try { files = (await fsp.readdir(manifestsDir)).filter((f) => /\.item$/i.test(f)); }
    catch (err) { result.estado = 'erreur'; result.detalle = String(err.message || err); return result; }
    result.dossiers.push({ ruta: manifestsDir, presente: true, juegos: files.length });

    const total = files.length;
    onProgress?.({ store: 'epic', hechos: 0, total });
    for (let i = 0; i < total; i++) {
        const file = path.join(manifestsDir, files[i]);
        try {
            let text = await fsp.readFile(file, 'utf8');
            if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
            const d = JSON.parse(text);
            const appName = String(d.AppName || '').trim();
            if (!appName) throw new Error('AppName manquant');
            if (d.bIsIncompleteInstall) continue;
            // Les DLC ont un MainGameAppName différent de leur AppName.
            if (d.MainGameAppName && d.MainGameAppName !== appName) continue;
            const cats = Array.isArray(d.AppCategories) ? d.AppCategories.map(String) : [];
            if (cats.length && !cats.includes('games')) continue;
            const installPath = d.InstallLocation ? path.normalize(d.InstallLocation) : null;
            const img = Array.isArray(d.KeyImages) ? d.KeyImages : [];
            const pick = (t) => img.find((k) => k && k.Type === t)?.Url || null;
            result.juegos.push({
                store: 'epic',
                storeId: appName,
                nombre: String(d.DisplayName || appName),
                installPath,
                tamano: Number(d.InstallSize || 0) || null,
                presente: installPath ? await isDir(installPath) : false,
                lastPlayed: 0,
                // Les .item ne contiennent normalement pas d'image : monogramme côté interface.
                cover: pick('DieselGameBoxTall'),
                hero: pick('DieselGameBox'),
                logo: pick('DieselGameBoxLogo'),
                // Exécutable déclaré par le manifeste : utilisé seulement si l'utilisateur ajoute des options
                // de lancement (le lien Epic n'accepte pas d'arguments).
                ejecutable: installPath && d.LaunchExecutable ? {
                    ruta: path.join(installPath, d.LaunchExecutable),
                    argumentos: String(d.LaunchCommand || '').trim(),
                    directorio: path.dirname(path.join(installPath, d.LaunchExecutable))
                } : null
            });
        } catch (err) {
            result.avertissements.push({ code: 'manifeste_illisible', ruta: file, mensaje: String(err.message || err) });
        }
        if ((i + 1) % CHUNK === 0) { onProgress?.({ store: 'epic', hechos: i + 1, total }); await yieldToLoop(); }
    }
    onProgress?.({ store: 'epic', hechos: total, total });
    return result;
}

// ════════════════════════════════════════════════════════════════════════════════
// GOG
// ════════════════════════════════════════════════════════════════════════════════
const GOG_KEY = 'HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games';

async function folderSize(dir) {
    let total = 0;
    let count = 0;
    const stack = [dir];
    while (stack.length) {
        const d = stack.pop();
        let entries = [];
        try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { continue; }
        for (const e of entries) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) stack.push(p);
            else if (e.isFile()) { try { total += (await fsp.stat(p)).size; } catch {} }
            if (++count % 200 === 0) await yieldToLoop();
        }
    }
    return total;
}

async function scanGog({ registry, extraDirs = [], onProgress, computeSize = true } = {}) {
    const result = { store: 'gog', estado: 'ok', juegos: [], avertissements: [], dossiers: [] };
    const reg = registry === undefined ? await regQuery(GOG_KEY, { recursive: true }) : registry;

    // Entrées du registre : une sous-clé par jeu.
    const entries = [];
    if (reg) {
        for (const [key, vals] of Object.entries(reg)) {
            const id = key.split('\\').pop();
            if (!/^\d+$/.test(id)) continue;
            entries.push({ id, nombre: vals.gameName || vals.GAMENAME || '', ruta: vals.path || vals.PATH || '' });
        }
    }
    // Dossiers supplémentaires (bibliothèque GOG Galaxy) : on y cherche les goggame-*.info.
    for (const dir of extraDirs) {
        if (!(await isDir(dir))) { result.dossiers.push({ ruta: dir, presente: false, juegos: 0 }); continue; }
        let subs = [];
        try { subs = await fsp.readdir(dir, { withFileTypes: true }); } catch {}
        let n = 0;
        for (const s of subs) if (s.isDirectory()) { entries.push({ id: null, nombre: s.name, ruta: path.join(dir, s.name) }); n++; }
        result.dossiers.push({ ruta: dir, presente: true, juegos: n });
    }
    if (!reg && entries.length === 0) {
        result.estado = 'introuvable';
        result.detalle = GOG_KEY;
        return result;
    }

    const seen = new Set();
    const total = entries.length;
    onProgress?.({ store: 'gog', hechos: 0, total });
    for (let i = 0; i < total; i++) {
        const e = entries[i];
        try {
            const installPath = e.ruta ? path.normalize(e.ruta) : null;
            const presente = installPath ? await isDir(installPath) : false;
            let info = null;
            if (presente) {
                const infos = (await fsp.readdir(installPath)).filter((f) => /^goggame-\d+\.info$/i.test(f));
                const preferred = e.id ? infos.find((f) => f.toLowerCase() === `goggame-${e.id}.info`) : null;
                const chosen = preferred || infos[0];
                if (chosen) {
                    let text = await fsp.readFile(path.join(installPath, chosen), 'utf8');
                    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
                    info = JSON.parse(text);
                }
            }
            const id = String(info?.gameId || e.id || '').trim();
            if (!id) continue; // dossier sans goggame-*.info : pas un jeu GOG
            if (info?.rootGameId && String(info.rootGameId) !== id) continue; // DLC
            if (seen.has(id)) continue;
            seen.add(id);
            const tasks = Array.isArray(info?.playTasks) ? info.playTasks : [];
            const primary = tasks.find((t) => t.isPrimary && t.type === 'FileTask') || tasks.find((t) => t.type === 'FileTask');
            result.juegos.push({
                store: 'gog',
                storeId: id,
                nombre: String(info?.name || e.nombre || `GOG ${id}`),
                installPath,
                tamano: presente && computeSize ? await folderSize(installPath) : null,
                presente,
                lastPlayed: 0,
                cover: null, hero: null, logo: null,
                ejecutable: primary ? {
                    ruta: path.join(installPath, primary.path || ''),
                    argumentos: primary.arguments || '',
                    directorio: path.join(installPath, primary.workingDir || '')
                } : null
            });
        } catch (err) {
            result.avertissements.push({ code: 'info_illisible', ruta: e.ruta, mensaje: String(err.message || err) });
        }
        if ((i + 1) % CHUNK === 0) { onProgress?.({ store: 'gog', hechos: i + 1, total }); await yieldToLoop(); }
    }
    onProgress?.({ store: 'gog', hechos: total, total });
    return result;
}

async function findGogGalaxy() {
    const reg = await regQuery('HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\GalaxyClient\\paths');
    const v = reg && Object.values(reg)[0];
    const client = v?.client ? path.join(v.client, 'GalaxyClient.exe') : 'C:\\Program Files (x86)\\GOG Galaxy\\GalaxyClient.exe';
    return (await exists(client)) ? client : null;
}

module.exports = {
    scanSteam, scanEpic, scanGog,
    steamLibraryPaths, parseRegOutput, regQuery, listProcesses, findSteamRoot, findGogGalaxy,
    EPIC_MANIFESTS, GOG_KEY
};
