// [rework] Mises à jour des émulateurs depuis leurs releases GitHub OFFICIELLES.
// • Vérification : dernière release (API GitHub, cache 6 h) comparée à la version installée
//   (marqueur de l'application, sinon version du fichier .exe, sinon date du fichier).
// • Application (installations portables seulement) : téléchargement depuis github.com, extraction
//   dans un dossier temporaire, sauvegarde des fichiers remplacés (<dossier>.pl-backup-<date>), copie
//   sans jamais toucher aux configurations, sauvegardes, BIOS, firmwares ni jeux ; restauration si échec.
// • Les installations par installateur (Program Files / registre) : seulement « Mise à jour disponible ».
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const UA = 'ProjectLightning-Emulateurs';
const TTL_RELEASE = 6 * 3600 * 1000;
const MARQUEUR = '.project-lightning-emu.json';

// Dépôt officiel + asset Windows x64 portable. Dolphin (pas de binaires GitHub), RetroArch, Ryujinx
// (dépôt hors GitHub), yuzu/Citra (abandonnés) ne sont pas mis à jour automatiquement.
const DEPOTS = {
    pcsx2: { repo: 'PCSX2/pcsx2', asset: /windows-x64-Qt\.7z$/i },
    rpcs3: { repo: 'RPCS3/rpcs3-binaries-win', asset: /_win64(_msvc)?\.7z$/i },
    cemu: { repo: 'cemu-project/Cemu', asset: /windows-x64\.zip$/i },
    duckstation: { repo: 'stenzek/duckstation', asset: /^duckstation-windows-x64-release\.zip$/i },
    ppsspp: { repo: 'hrydgard/ppsspp', asset: /Windows-x64\.zip$/i },
    shadps4: { repo: 'shadps4-emu/shadPS4', asset: /win64.*\.zip$/i },
    azahar: { repo: 'azahar-emu/azahar', asset: /^azahar-windows-msvc-[\d.]+\.zip$/i },
    melonds: { repo: 'melonDS-emu/melonDS', asset: /windows-x86_64\.zip$/i },
    xemu: { repo: 'xemu-project/xemu', asset: /^xemu-win-x86_64-release\.zip$/i },
    xenia: { repo: 'xenia-canary/xenia-canary-releases', asset: /windows.*\.zip$/i },
    mgba: { repo: 'mgba-emu/mgba', asset: /win64\.7z$/i },
    vita3k: { repo: 'Vita3K/Vita3K', asset: /^windows-latest\.zip$/i }
};

// Jamais écrasés (premier segment du chemin relatif, insensible à la casse).
const PROTEGES = new Set([
    'user', 'users', 'config', 'configs', 'inis', 'memcards', 'sstates', 'savestates', 'saves', 'save', 'bios',
    'cache', 'shaders', 'shadercache', 'logs', 'dev_hdd0', 'dev_hdd1', 'dev_flash', 'dev_flash2', 'dev_flash3',
    'dev_usb000', 'dev_bdvd', 'games', 'roms', 'keys', 'nand', 'sdmc', 'load', 'dump', 'screenshots', 'textures',
    'covers', 'gamesettings', 'cheats', 'patches', 'mlc01', 'controllerprofiles', 'portable', 'portable.txt',
    'memstick', 'firmware', 'snaps', 'videos', 'content', 'hdd', 'eeprom.bin', 'xbox_hdd.qcow2', 'ux0', 'data'
]);
const EXT_CONFIG = /\.(ini|cfg|json|toml|xml|ya?ml|conf|txt|sav|srm|mcd|ps2|state|db|sqlite)$/i;

// ─────────────────────────── Logique pure ───────────────────────────
/** Segments numériques d'une version (« v2.8.2 », « 0.0.44-20690 », « 2127.1 ») ; null si aucun. */
function segments(v) {
    const m = String(v || '').match(/\d+(?:[.-]\d+)*/);
    if (!m) return null;
    return m[0].split(/[.-]/).map(Number);
}

/** -1 / 0 / 1 ; null si une version n'est pas numérique. */
function comparerVersions(a, b) {
    const A = segments(a), B = segments(b);
    if (!A || !B) return null;
    for (let i = 0; i < Math.max(A.length, B.length); i++) {
        const x = A[i] || 0, y = B[i] || 0;
        if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
}

/** Version publiée : tag si numérique (« v.0.21.0 », « 2127.1 »), sinon nom de l'asset (« rpcs3-v0.0.44-20690… »). */
function versionDeRelease(release, asset) {
    const tag = String(release?.tag_name || '');
    if (/^v?\.?\d+(\.\d+)+/i.test(tag) || /^\d+(\.\d+)*$/.test(tag)) return tag.replace(/^v\.?/i, '');
    const m = String(asset?.name || '').match(/v?(\d+\.\d+(?:\.\d+)*(?:-\d+)?)/);
    return m ? m[1] : null;
}

function choisirAsset(release, regex) {
    return (release?.assets || []).find((a) => regex.test(a.name) && /^https:\/\/github\.com\//i.test(a.browser_download_url || '')) || null;
}

/**
 * État de mise à jour.
 * @param {{ version?: string, marqueur?: object, mtime?: number }} installe
 * @param {{ version?: string, publie?: string, assetMaj?: string, tag?: string }} distante
 * @returns {{ disponible: boolean, certitude: 'marqueur'|'version'|'date'|'inconnue' }}
 */
function etatMaj(installe = {}, distante = {}) {
    if (installe.marqueur) {
        const m = installe.marqueur;
        const meme = (m.tag && m.tag === distante.tag && (!distante.assetMaj || m.assetMaj === distante.assetMaj));
        return { disponible: !meme, certitude: 'marqueur' };
    }
    const c = comparerVersions(installe.version, distante.version);
    if (c !== null && segments(installe.version).length > 1) return { disponible: c < 0, certitude: 'version' };
    const pub = Date.parse(distante.assetMaj || distante.publie || '');
    if (installe.mtime && pub) return { disponible: pub - installe.mtime > 3 * 24 * 3600 * 1000, certitude: 'date' };
    return { disponible: false, certitude: 'inconnue' };
}

/** Un fichier de la nouvelle version peut-il être copié vers ce chemin relatif ? */
function copiable(relatif, existeDeja) {
    const parts = String(relatif).split(/[\\/]+/).filter(Boolean);
    if (!parts.length || parts.some((p) => p === '..')) return false;
    if (PROTEGES.has(parts[0].toLowerCase())) return false;
    if (existeDeja && EXT_CONFIG.test(parts[parts.length - 1])) return false;   // config existante : on garde celle de l'utilisateur
    return true;
}

/** Installation « portable » (dossier de l'utilisateur), donc mise à jour par copie possible. */
function estPortable(emu) {
    if (!emu?.dir || emu.source === 'registre') return false;
    return !/\\(program files( \(x86\))?|windowsapps)\\/i.test(emu.dir + '\\');
}

// ─────────────────────────── Réseau ───────────────────────────
const cacheReleases = new Map();
async function derniereRelease(id) {
    const d = DEPOTS[id];
    if (!d) return null;
    const c = cacheReleases.get(id);
    if (c && Date.now() - c.t < TTL_RELEASE) return c.v;
    const r = await fetch(`https://api.github.com/repos/${d.repo}/releases/latest`, { headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
    const rel = await r.json();
    const asset = choisirAsset(rel, d.asset);
    const v = asset ? {
        tag: rel.tag_name, version: versionDeRelease(rel, asset), publie: rel.published_at, page: rel.html_url,
        assetMaj: asset.updated_at, asset: { name: asset.name, url: asset.browser_download_url, size: asset.size, digest: asset.digest || null },
        sha256: (rel.assets || []).find((a) => a.name === asset.name + '.sha256')?.browser_download_url || null
    } : null;
    cacheReleases.set(id, { t: Date.now(), v });
    return v;
}

function lireMarqueur(dir) {
    try { return JSON.parse(fs.readFileSync(path.join(dir, MARQUEUR), 'utf8')); } catch { return null; }
}

function versionsFichiers(exes) {
    return new Promise((resolve) => {
        if (!exes.length) return resolve({});
        const liste = exes.map((e) => `'${e.replace(/'/g, "''")}'`).join(',');
        const cmd = `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $r=@{}; foreach($p in @(${liste})){ try { $v=(Get-Item -LiteralPath $p).VersionInfo; $r[$p]= if($v.ProductVersion){$v.ProductVersion}else{$v.FileVersion} } catch {} }; $r | ConvertTo-Json -Compress`;
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 15000, encoding: 'utf8' }, (err, out) => {
            if (err) return resolve({});
            try { resolve(JSON.parse(out || '{}') || {}); } catch { resolve({}); }
        });
    });
}

/** État des mises à jour pour les émulateurs détectés (ceux qui ont un dépôt GitHub connu). */
async function verifier(emuladores = []) {
    const cibles = emuladores.filter((e) => e.found && e.exe && DEPOTS[e.id]);
    const versions = await versionsFichiers(cibles.map((e) => e.exe));
    const out = {};
    await Promise.all(cibles.map(async (e) => {
        try {
            const dist = await derniereRelease(e.id);
            if (!dist) return;
            let mtime = 0;
            try { mtime = fs.statSync(e.exe).mtimeMs; } catch { /*ignore*/ }
            const marqueur = lireMarqueur(e.dir);
            const installe = { version: e.version && segments(e.version)?.length > 1 ? e.version : versions[e.exe], marqueur, mtime };
            const etat = etatMaj(installe, dist);
            out[e.id] = {
                ...etat, actuelle: marqueur?.version || installe.version || null, derniere: dist.version || dist.tag,
                page: dist.page, portable: estPortable(e), geree: !!marqueur
            };
        } catch (err) {
            out[e.id] = { disponible: false, certitude: 'inconnue', erreur: err.message };
        }
    }));
    return out;
}

// ─────────────────────────── Application ───────────────────────────
function chemin7z() {
    try {
        const p = require('7zip-bin').path7za.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
        if (fs.existsSync(p)) return p;
    } catch { /*ignore*/ }
    return null;
}

function executer(cmd, args, opts = {}) {
    return new Promise((resolve, reject) => execFile(cmd, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024, ...opts }, (err, out) => (err ? reject(err) : resolve(String(out || '')))));
}

async function enCours(exe) {
    try {
        const out = await executer('tasklist.exe', ['/FI', `IMAGENAME eq ${path.basename(exe)}`, '/NH', '/FO', 'CSV']);
        return out.toLowerCase().includes(`"${path.basename(exe).toLowerCase()}"`);
    } catch { return false; }
}

async function telechargerAsset(url, dest, tailleAttendue) {
    if (!/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//i.test(url)) throw new Error('Source non officielle refusée.');
    const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
    if (!r.ok) throw new Error(`Téléchargement : HTTP ${r.status}`);
    if (!/^https:\/\/([a-z0-9-]+\.)*(github\.com|githubusercontent\.com)\//i.test(r.url)) throw new Error('Redirection inattendue.');
    const buf = Buffer.from(await r.arrayBuffer());
    if (tailleAttendue && buf.length !== tailleAttendue) throw new Error('Taille du fichier incorrecte.');
    await fsp.writeFile(dest, buf);
    return crypto.createHash('sha256').update(buf).digest('hex');
}

async function lister(dir, base = dir, out = []) {
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) await lister(p, base, out);
        else if (e.isFile()) out.push(path.relative(base, p));
    }
    return out;
}

/** Racine réelle de l'archive : descend dans un dossier unique jusqu'à trouver l'exécutable. */
async function racineArchive(dir, exeNom) {
    let cur = dir;
    for (let i = 0; i < 4; i++) {
        const items = await fsp.readdir(cur, { withFileTypes: true });
        if (items.some((e) => e.isFile() && e.name.toLowerCase() === exeNom.toLowerCase())) return cur;
        const dossiers = items.filter((e) => e.isDirectory());
        if (dossiers.length !== 1 || items.some((e) => e.isFile() && /\.exe$/i.test(e.name))) break;
        cur = path.join(cur, dossiers[0].name);
    }
    // l'exe peut avoir changé de nom (ex. pcsx2-qtx64-avx2 → pcsx2-qt) : on accepte tout dossier contenant un .exe
    const items = await fsp.readdir(cur, { withFileTypes: true });
    return items.some((e) => e.isFile() && /\.exe$/i.test(e.name)) ? cur : null;
}

/** Met à jour une installation portable. `emu` = entrée de detectarEmuladores. */
async function appliquer(emu, { journal = () => {} } = {}) {
    if (!emu?.found || !emu.exe || !DEPOTS[emu.id]) throw new Error('Mise à jour automatique non prise en charge pour cet émulateur.');
    if (!estPortable(emu)) throw new Error('Installation par installateur : utilisez la page officielle.');
    if (await enCours(emu.exe)) throw new Error(`Fermez ${emu.name} avant la mise à jour.`);
    const dist = await derniereRelease(emu.id);
    if (!dist?.asset) throw new Error('Aucune version Windows trouvée.');
    const sz = chemin7z();
    if (!sz && !/\.zip$/i.test(dist.asset.name)) throw new Error('Extracteur 7-Zip indisponible.');

    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), `pl-emu-${emu.id}-`));
    const archive = path.join(tmp, dist.asset.name);
    const staging = path.join(tmp, 'x');
    const horodatage = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const sauvegarde = `${emu.dir.replace(/[\\/]+$/, '')}.pl-backup-${horodatage}`;
    const copies = [];
    try {
        journal('telechargement');
        const sha = await telechargerAsset(dist.asset.url, archive, dist.asset.size);
        const attendu = String(dist.asset.digest || '').replace(/^sha256:/i, '');
        if (attendu && attendu.toLowerCase() !== sha) throw new Error('Empreinte SHA-256 invalide.');
        journal('extraction');
        await fsp.mkdir(staging, { recursive: true });
        if (sz) await executer(sz, ['x', archive, `-o${staging}`, '-y'], { timeout: 10 * 60 * 1000 });
        else await executer('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${staging.replace(/'/g, "''")}' -Force`], { timeout: 10 * 60 * 1000 });
        const racine = await racineArchive(staging, path.basename(emu.exe));
        if (!racine) throw new Error('Archive inattendue : exécutable introuvable.');

        journal('copie');
        const fichiers = await lister(racine);
        for (const rel of fichiers) {
            const cible = path.join(emu.dir, rel);
            const existe = fs.existsSync(cible);
            if (!copiable(rel, existe)) continue;
            if (existe) {
                const bk = path.join(sauvegarde, rel);
                await fsp.mkdir(path.dirname(bk), { recursive: true });
                await fsp.copyFile(cible, bk);
            }
            await fsp.mkdir(path.dirname(cible), { recursive: true });
            await fsp.copyFile(path.join(racine, rel), cible);
            copies.push({ rel, existait: existe });
        }
        await fsp.writeFile(path.join(emu.dir, MARQUEUR), JSON.stringify({
            id: emu.id, repo: DEPOTS[emu.id].repo, tag: dist.tag, version: dist.version, assetMaj: dist.assetMaj,
            asset: dist.asset.name, sha256: sha, sauvegarde, majLe: new Date().toISOString()
        }, null, 2));
        await nettoyerSauvegardes(emu.dir, 2);
        return { ok: true, version: dist.version || dist.tag, fichiers: copies.length, sauvegarde };
    } catch (err) {
        // Restauration : on remet les fichiers sauvegardés et on retire ceux qui n'existaient pas.
        for (const c of copies.reverse()) {
            const cible = path.join(emu.dir, c.rel);
            try {
                if (c.existait) await fsp.copyFile(path.join(sauvegarde, c.rel), cible);
                else await fsp.unlink(cible);
            } catch { /* on continue la restauration */ }
        }
        throw err;
    } finally {
        fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
}

async function nettoyerSauvegardes(dir, garder) {
    const parent = path.dirname(dir), base = path.basename(dir).toLowerCase() + '.pl-backup-';
    try {
        const l = (await fsp.readdir(parent)).filter((n) => n.toLowerCase().startsWith(base)).sort();
        for (const n of l.slice(0, Math.max(0, l.length - garder))) await fsp.rm(path.join(parent, n), { recursive: true, force: true });
    } catch { /*ignore*/ }
}

module.exports = {
    DEPOTS, MARQUEUR,
    segments, comparerVersions, versionDeRelease, choisirAsset, etatMaj, copiable, estPortable,
    derniereRelease, verifier, appliquer, lireMarqueur
};
