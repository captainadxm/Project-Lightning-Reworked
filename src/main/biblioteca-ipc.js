/**
 * BIBLIOTECA IPC HANDLERS — main process (Electron)
 * Requiere: better-sqlite3
 */

const { ipcMain, app, shell, BrowserWindow, nativeImage, powerMonitor } = require('electron');
const { spawn, exec } = require('child_process');
const path = require('path');
const fs   = require('fs/promises');
const crypto = require('crypto');
const { fetchNexusApi } = require('./nexus-api');
const { ensureAmericasLauncherReady } = require('./americas-launcher');
const { igdbPorId } = require('./media-lookup');

const GTA6_IGDB_ID = 52189;
const GTA6_FALLBACK_HERO = 'https://images.igdb.com/igdb/image/upload/t_original/ar6w51.jpg';
const GTA6_FALLBACK_COVER = 'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/cocv1v.jpg';

function isGta6Game(gameLike) {
    if (!gameLike) return false;
    if (Number(gameLike.igdb_id ?? gameLike.igdbId) === GTA6_IGDB_ID) return true;
    const nombre = String(gameLike.nombre || gameLike.title || '').trim();
    return /\bgrand\s+theft\s+auto\s*(vi|6)\b/i.test(nombre) || /\bgta\s*(vi|6)\b/i.test(nombre);
}
// [design] options de lancement par jeu ; sans option enregistrée, rien ne change.
let opcionesLanzamiento = null; try { opcionesLanzamiento = require('./launch-options'); } catch (e) { console.warn('[biblioteca] options de lancement indisponibles:', e?.message || e); }
// Ajouts manuels au catalogue de téléchargement (jeux récents absents des flux).
const customDownloads = require('./custom-downloads');
const { calcularEstadisticas } = require('./biblioteca-stats');   // [design] statistiques (lecture seule)

let Database;
let databaseLoadError = null;
try { Database = require('better-sqlite3'); } catch (e) {
    databaseLoadError = e;
    Database = null;
    console.warn('[biblioteca] No se pudo cargar better-sqlite3:', e?.message || e);
}

const DB_PATH    = path.join(app.getPath('userData'), 'biblioteca.db');
const MEDIA_ROOT = path.join(app.getPath('userData'), 'media', 'games');
const FUENTES_CACHE_DIR = path.join(app.getPath('userData'), 'biblioteca-fuentes-cache');
const FUENTES_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CUSTOM_CATEGORIES_KEY = 'biblioteca:custom-genres';
const CATEGORY_ASSIGNMENTS_KEY = 'biblioteca:game-category-assignments';
const CUSTOM_CATEGORY_GAME_ORDER_KEY = 'biblioteca:custom-category-game-order';
let bibliotecaDb = null;
let fuentesCacheRefreshTimer = null;
let fuentesCacheRefreshStarted = false;
let fuentesCacheReady = Promise.resolve();
const fuentesRefreshInFlight = new Map();
const fuentesRefreshChecksInFlight = new Map();

const EXT_BY_CONTENT_TYPE = {
    'image/jpeg':    '.jpg',
    'image/jpg':     '.jpg',
    'image/png':     '.png',
    'image/webp':    '.webp',
    'image/gif':     '.gif',
    'image/bmp':     '.bmp',
    'image/svg+xml': '.svg',
};

// ══════════════════════════════════════════════════════════════
// NEXUS IMAGES API  (Cloudflare Worker)
// ══════════════════════════════════════════════════════════════

/**
 * Caché en memoria por sesión.
 * Clave: "appid:12345" | "name:Alan Wake 2"
 * Valor: { hero, cover, logo } | null
 */
const nexusImageCache = new Map();

/**
 * Consulto a mi API y devuelve { hero, cover, logo } o null.
 * Prioriza steam_id si existe, si no usa el nombre del juego.
 */
async function fetchNexusImages(gameLike) {
    if (isGta6Game(gameLike)) {
        try {
            const g = await igdbPorId(GTA6_IGDB_ID);
            if (g) {
                return {
                    hero: g.heroe || GTA6_FALLBACK_HERO,
                    cover: g.portada || GTA6_FALLBACK_COVER,
                    logo: null
                };
            }
        } catch { /*fallback*/ }
        return { hero: GTA6_FALLBACK_HERO, cover: GTA6_FALLBACK_COVER, logo: null };
    }
    const steamId = Number(gameLike?.steam_id);
    const nombre = String(gameLike?.nombre || '').trim();

    if (!steamId && !nombre) return null;

    //1. PRIORIDAD AL NOMBRE (Más preciso para evitar sub-ejecutables de Steam)
    if (nombre) {
        const cacheKeyName = `name:${nombre}`;
        if (nexusImageCache.has(cacheKeyName)) return nexusImageCache.get(cacheKeyName);

        try {
            //USO v=2 PARA ASEGURARNOS DE QUE CLOUDFLARE NOS DA INFO NUEVA
            const res = await fetchNexusApi({ name: nombre, v: 2 });
            if (res.ok) {
                const json = await res.json();
                //SI EL NOMBRE DEVUELVE ALGO, LO TOMO COMO PRIORIDAD ABSOLUTA
                if (json?.success && (json.hero || json.cover || json.logo)) {
                    const result = {
                        hero: json.hero || null,
                        cover: json.cover || null,
                        logo: json.logo || null,
                    };
                    nexusImageCache.set(cacheKeyName, result);
                    return result;
                }
            }
        } catch (err) {
            console.warn(`[biblioteca] Error API Nombre:`, err.message);
        }
    }

    //2. FALLBACK AL STEAM ID (Solo si el nombre no encontró nada)
    if (steamId) {
        const cacheKeyApp = `appid:${steamId}`;
        if (nexusImageCache.has(cacheKeyApp)) return nexusImageCache.get(cacheKeyApp);

        try {
            const res = await fetchNexusApi({ appid: steamId, v: 2 }); 
            if (res.ok) {
                const json = await res.json();
                if (json?.success && (json.hero || json.cover || json.logo)) {
                    const result = {
                        hero: json.hero || null,
                        cover: json.cover || null,
                        logo: json.logo || null,
                    };
                    nexusImageCache.set(cacheKeyApp, result);
                    return result;
                }
            }
        } catch (err) {
            console.warn(`[biblioteca] Error API SteamID:`, err.message);
        }
    }

    //3. EL "BOTÓN AZUL" (Assets oficiales de Steam)
    if (steamId) {
        const result = {
            hero:  `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${steamId}/library_hero.jpg`,
            cover: `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${steamId}/library_600x900_2x.jpg`,
            logo:  `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${steamId}/logo.png`
        };
        nexusImageCache.set(`appid:${steamId}`, result);
        return result;
    }

    return null;
}


//══════════════════════════════════════════════════════════════
//HELPERS
//══════════════════════════════════════════════════════════════
function isHttpUrl(value)  { return /^https?:\/\//i.test(value || ''); }
function isFileUrl(value)  { return /^file:\/\//i.test(value || ''); }

function ensureDotExt(ext) {
    if (!ext) return '';
    const clean = ext.toLowerCase().replace(/[^a-z0-9.]/g, '');
    return clean.startsWith('.') ? clean : `.${clean}`;
}

function pickImageExtension(source, contentType) {
    const byType = EXT_BY_CONTENT_TYPE[(contentType || '').toLowerCase()];
    if (byType) return byType;
    const fromSource = ensureDotExt(path.extname((source || '').split('?')[0]));
    if (fromSource) return fromSource;
    return '.jpg';
}

function sourceToFsPath(value) {
    if (!value) return null;
    const raw = String(value).trim();
    if (!raw) return null;

    if (isFileUrl(raw)) {
        try {
            const urlObj = new URL(raw);
            let pathname = decodeURIComponent(urlObj.pathname || '');
            if (/^\/[a-zA-Z]:\//.test(pathname)) pathname = pathname.slice(1);
            return pathname.replace(/\//g, path.sep);
        } catch { return null; }
    }

    if (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith('\\\\') || raw.startsWith('/')) {
        return raw;
    }

    return null;
}

async function pathExists(fsPath) {
    try { await fs.access(fsPath); return true; } catch { return false; }
}

/**
 * Devuelve el valor tal cual si es URL remota.
 * Si es ruta local, la devuelve solo si el archivo existe; si no, null.
 */
async function safeLocal(value) {
    if (!value) return null;
    const fsPath = sourceToFsPath(value);
    if (!fsPath) return value;                         // URL remota → OK
    return (await pathExists(fsPath)) ? value : null;  // local → solo si existe
}

function resolveFolderId(gameLike) {
    const rawId = gameLike?.igdb_id ?? gameLike?.steam_id ?? gameLike?.id;
    if (rawId !== undefined && rawId !== null && String(rawId).trim() !== '') {
        return String(rawId).trim();
    }
    return `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
}

function makeMediaDirForGame(gameLike) {
    return path.join(MEDIA_ROOT, resolveFolderId(gameLike));
}

function uniqueNonEmpty(candidates = []) {
    const seen = new Set();
    return candidates
        .map(c => String(c || '').trim())
        .filter(v => {
            if (!v) return false;
            const k = v.toLowerCase();
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
        });
}

function sanitizeFileName(value, fallback = 'Juego') {
    return String(value || '')
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
        .replace(/\s+/g, ' ')
        .trim() || fallback;
}

function escapePowerShellSingleQuotedString(value) {
    return String(value || '').replace(/'/g, "''");
}

function getLightningLaunchUrl(juegoId, iconPath = '') {
    const params = new URLSearchParams();
    params.set('id', String(juegoId));
    if (iconPath) params.set('icon', String(iconPath));
    return `lightning://launch-game?${params.toString()}`;
}

function getLauncherName(gameName) {
    return sanitizeFileName(gameName);
}

async function createIcoFromImagePath(imagePath, icoPath) {
    const image = nativeImage.createFromPath(imagePath);
    if (image.isEmpty()) return null;

    const png = image.toPNG();
    if (!png || !png.length) return null;

    const size = typeof image.getSize === 'function' ? image.getSize() : { width: 256, height: 256 };
    const width = Math.max(1, Math.min(255, Number(size?.width) || 256));
    const height = Math.max(1, Math.min(255, Number(size?.height) || 256));

    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(1, 4);

    const entry = Buffer.alloc(16);
    entry.writeUInt8(width === 256 ? 0 : width, 0);
    entry.writeUInt8(height === 256 ? 0 : height, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(22, 12);

    await fs.writeFile(icoPath, Buffer.concat([header, entry, png]));
    return icoPath;
}

async function extractExecutableIconPng(exePath, pngPath) {
    const target = String(exePath || '').trim();
    const output = String(pngPath || '').trim();
    if (!target || !output) return null;

    const psScript = `
        $ErrorActionPreference = 'Stop'
        Add-Type -AssemblyName System.Drawing
        $icon = [System.Drawing.Icon]::ExtractAssociatedIcon('${escapePowerShellSingleQuotedString(target)}')
        if (-not $icon) { throw 'No se pudo extraer icono' }
        $bitmap = $icon.ToBitmap()
        $bitmap.Save('${escapePowerShellSingleQuotedString(output)}', [System.Drawing.Imaging.ImageFormat]::Png)
        $bitmap.Dispose()
        $icon.Dispose()
    `;

    await new Promise((resolve, reject) => {
        const ps = spawn('powershell.exe', ['-NoProfile', '-Command', psScript], {
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe']
        });
        let stderr = '';
        ps.stderr.on('data', d => { stderr += String(d); });
        ps.on('close', code => {
            if (code === 0) resolve();
            else reject(new Error(`PowerShell exit ${code}: ${stderr}`));
        });
    });

    return output;
}

async function pickExistingLocalImage(candidates = []) {
    for (const candidate of uniqueNonEmpty(candidates)) {
        const fsPath = sourceToFsPath(candidate);
        if (!fsPath) continue;
        if (await pathExists(fsPath)) return fsPath;
    }
    return null;
}

async function launchGameExecutable({ ruta, rutaSeguimiento = '', juegoId = null }) {
    const target = String(ruta || '').trim();
    if (!target) throw new Error('Ruta de ejecutable invalida');
    const trackingTarget = String(rutaSeguimiento || '').trim();

    const isBat = path.extname(target).toLowerCase() === '.bat';
    const isWindowsBat = process.platform === 'win32' && isBat;
    const spawnOptions = isWindowsBat ? { windowsVerbatimArguments: true } : {};

    const isWindowsExe = /\.exe$/i.test(target);
    const shouldUseWine = process.platform === 'linux' && isWindowsExe;

    let command = target;
    let args = [];
    //El working directory debe ser el directorio del ejecutable
    //para que el juego encuentre sus DLLs, configuraciones y assets relativos.
    let cwd = path.dirname(target);

    if (isWindowsBat) {
        command = process.env.ComSpec || 'cmd.exe';
        args = ['/d', '/s', '/c', `""${target}""`];
    } else if (shouldUseWine) {
        const wineBin = await findWineBinary();
        if (!wineBin) {
            const err = new Error('WINE_NOT_INSTALLED: Necesitas instalar Wine para abrir ejecutables .exe en Linux.');
            err.code = 'WINE_NOT_INSTALLED';
            throw err;
        }
        command = wineBin;
        args = [target];
    }

    // [design] options de lancement saisies par l'utilisateur pour ce jeu (tableau passé à spawn, sans shell).
    if (opcionesLanzamiento && Number.isInteger(juegoId)) {
        try { args = args.concat(opcionesLanzamiento.getArgumentos(opcionesLanzamiento.claveNativo(juegoId))); }
        catch (e) { console.warn('[biblioteca] options de lancement ignorées:', e?.message || e); }
    }

    return new Promise((resolve, reject) => {
        let settled = false;
        let child;
        try {
            const spawnOpts = { detached: false, stdio: 'ignore', ...spawnOptions };
            if (cwd) spawnOpts.cwd = cwd;
            if (shouldUseWine) {
                spawnOpts.env = { ...process.env, WINEDEBUG: process.env.WINEDEBUG || '-all' };
            }
            child = spawn(command, args, spawnOpts);
        }
        catch (err) { reject(err); return; }

        if (Number.isInteger(juegoId)) {
            const active = activeGameSessions.get(juegoId);
            if (active) active.pid = child.pid;
        }

        child.on('error', async (err) => {
            if (settled) return;
            if (process.platform === 'win32' && err?.code === 'EACCES') {
                try {
                    const r = await shell.openPath(target);
                    if (r) { reject(new Error(r)); return; }
                    settled = true;
                    resolve({ code: 0, signal: null, elevated: true });
                } catch (e) { reject(e); }
                return;
            }
            reject(err);
        });
        child.on('close', (code, signal) => {
            if (settled) return;
            settled = true;
            if (Number.isInteger(juegoId)) {
                const active = activeGameSessions.get(juegoId);
                // [rework] lanceur fermé (ou .bat) avec un exe à suivre : c'est le moniteur qui décide, d'après le jeu lui-même
                if (trackingTarget && active?.pid === child.pid) {
                    active.pid = null;
                    active.awaitingProcessUntil = Math.max(Number(active.awaitingProcessUntil) || 0, Date.now() + 30_000);
                } else {
                    void closeTrackedGameSession(juegoId, child.pid).catch((err) => {
                        console.error(`[biblioteca] No se pudo cerrar la sesión del juego ${juegoId}:`, err);
                    });
                }
            }
            resolve({ code, signal });
        });
    });
}

async function launchGameById(juegoId) {
    const db = getBibliotecaDbOrThrow();
    const id = Number(juegoId);
    if (!Number.isInteger(id)) throw new Error(`ID invalido: ${juegoId}`);

    const juego = db.prepare(`SELECT * FROM juegos WHERE id = ? AND activo = 1`).get(id);
    if (!juego) throw new Error(`Juego no encontrado: ${id}`);

    let ruta = String(juego.ruta_ejecutable || juego.exe_path || '').trim();
    if (!ruta) throw new Error('Ruta de ejecutable invalida');
    const rutaSeguimiento = String(juego.ruta_seguimiento || '').trim();

    if (isGta6Game(juego) || /americas\s*launcher/i.test(ruta)) {
        try {
            const al = await ensureAmericasLauncherReady({
                gameDir: juego.install_path || path.dirname(ruta),
                exePath: ruta,
                userDataDir: app.getPath('userData')
            });
            if (al?.launcherExe) ruta = al.launcherExe;
        } catch (e) {
            console.warn('[biblioteca] AmericasLauncher pre-launch:', e?.message || e);
        }
    }

    await iniciarSeguimientoLanzamiento(db, id);   // [rework] lanceur + exe suivi : rien n'est compté avant le jeu
    broadcastToRenderers('juego:iniciado', { juegoId: id, nombre: juego.nombre });

    try {
        return await launchGameExecutable({ ruta, rutaSeguimiento, juegoId: id });
    } catch (err) {
        try {
            const closed = await stopDbSessionForGame(db, id);
            if (closed) {
                broadcastToRenderers('juego:cerrado', { juegoId: id, ...closed });
            }
        } catch {}
        activeGameSessions.delete(id);
        throw err;
    }
}

//══════════════════════════════════════════════════════════════
//STEAM ID  (solo para identificar el juego, no para imágenes)
//══════════════════════════════════════════════════════════════
const steamSearchCache = new Map();

function normalizeTitle(value) {
    return String(value || '')
        .toLowerCase().normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ').trim();
}

function scoreSteamCandidate(query, candidateName) {
    const q = normalizeTitle(query);
    const c = normalizeTitle(candidateName);
    if (!q || !c) return 0;
    if (q === c) return 1000;
    const qT = q.split(' ').filter(Boolean);
    const cT = c.split(' ').filter(Boolean);
    if (!qT.length || !cT.length) return 0;
    let score = 0;
    if (c.startsWith(q)) score += 420;
    if (c.includes(q))   score += 260;
    const qSet = new Set(qT), cSet = new Set(cT);
    let shared = 0;
    qSet.forEach(t => { if (cSet.has(t)) shared++; });
    score += Math.round((shared / qSet.size) * 300);
    score -= Math.min(120, Math.abs(c.length - q.length) * 2);
    if (qT[0] && qT[0] === cT[0]) score += 80;
    return score;
}

function cleanupSteamSearchTerm(name) {
    return String(name || '')
        .replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ')
        .replace(/\bfree download\b/gi, ' ').replace(/\bv?\d+(?:\.\d+)+\b/gi, ' ')
        .replace(/\s+/g, ' ').trim();
}

async function tryResolveSteamIdByName(gameName) {
    const searchTerm = cleanupSteamSearchTerm(gameName);
    const normalized = normalizeTitle(searchTerm);
    if (!normalized) return null;
    if (steamSearchCache.has(normalized)) return steamSearchCache.get(normalized);

    try {
        const res = await fetch(
            `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(searchTerm)}&l=english&cc=us`,
            { headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0 (Project-Lightning)' } }
        );
        if (!res.ok) { steamSearchCache.set(normalized, null); return null; }

        const payload = await res.json().catch(() => null);
        const items   = Array.isArray(payload?.items) ? payload.items : [];
        if (!items.length) { steamSearchCache.set(normalized, null); return null; }

        let best = null, bestScore = -Infinity;
        for (const item of items) {
            const appid = Number(item?.id);
            const name  = String(item?.name || '');
            if (!Number.isInteger(appid) || appid <= 0 || !name) continue;
            const score = scoreSteamCandidate(searchTerm, name);
            if (score > bestScore) { bestScore = score; best = appid; }
        }

        const resolved = bestScore >= 360 ? best : null;
        steamSearchCache.set(normalized, resolved || null);
        return resolved || null;
    } catch {
        steamSearchCache.set(normalized, null);
        return null;
    }
}

async function ensureSteamId(gameLike = {}) {
    const current = Number(gameLike?.steam_id);
    if (Number.isInteger(current) && current > 0) return gameLike;
    const nombre = String(gameLike?.nombre || '').trim();
    if (!nombre) return gameLike;
    const detected = await tryResolveSteamIdByName(nombre);
    return detected ? { ...gameLike, steam_id: detected } : gameLike;
}

//══════════════════════════════════════════════════════════════
//PERSISTENCIA DE MEDIA
//══════════════════════════════════════════════════════════════

/**
 * Descarga/copia una imagen a disco.
 * - Si la fuente es una ruta local inexistente → devuelve null inmediatamente.
 * - Si es HTTP → descarga con 3 reintentos.
 * - Devuelve la ruta local donde quedó guardada, o null si falló.
 */
async function persistMediaAsset(source, mediaDir, baseName) {
    const value = String(source || '').trim();
    if (!value) return null;

    //RUTA LOCAL INEXISTENTE — NO INTENTAR COPIAR
    const fsPath = sourceToFsPath(value);
    if (fsPath && !(await pathExists(fsPath))) return null;

    try {
        await fs.mkdir(mediaDir, { recursive: true });

        const mediaDirAbs = path.resolve(mediaDir);
        const sourceAbs   = fsPath ? path.resolve(fsPath) : null;
        const insideMedia = !!sourceAbs && (
            sourceAbs === mediaDirAbs ||
            sourceAbs.startsWith(`${mediaDirAbs}${path.sep}`)
        );

        //YA ESTÁ DENTRO DE LA CARPETA MEDIA Y EXISTE → NO MOVER
        if (sourceAbs && insideMedia && await pathExists(sourceAbs)) return sourceAbs;

        const uniqueSuffix  = Date.now();
        const keepFileName  = insideMedia && sourceAbs ? path.basename(sourceAbs) : null;
        const existingFiles = await fs.readdir(mediaDir).catch(() => []);

        //LIMPIAR VERSIONES ANTERIORES DEL MISMO ASSET
        await Promise.all(
            existingFiles
                .filter(n => {
                    if (keepFileName && n === keepFileName) return false;
                    return n === baseName ||
                           n.startsWith(`${baseName}-`) ||
                           n.startsWith(`${baseName}.`);
                })
                .map(n => fs.rm(path.join(mediaDir, n), { force: true }))
        );

        //COPIA LOCAL
        if (fsPath) {
            const ext  = pickImageExtension(fsPath);
            const dest = path.join(mediaDir, `${baseName}-${uniqueSuffix}${ext}`);
            await fs.copyFile(fsPath, dest);
            return dest;
        }

        //DESCARGA HTTP CON REINTENTOS
        if (isHttpUrl(value)) {
            let lastErr = null;
            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    const res = await fetch(value);
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    const contentType = res.headers.get('content-type') || '';
                    const ext  = pickImageExtension(value, contentType);
                    const dest = path.join(mediaDir, `${baseName}-${uniqueSuffix}${ext}`);
                    await fs.writeFile(dest, Buffer.from(await res.arrayBuffer()));
                    return dest;
                } catch (err) {
                    lastErr = err;
                    if (attempt < 2) await new Promise(r => setTimeout(r, 600 * (attempt + 1)));
                }
            }
            throw lastErr;
        }
    } catch (err) {
        if (process.env.DEBUG_BIBLIOTECA_MEDIA) {
            console.warn(
                `[biblioteca] No se pudo persistir media "${baseName}" desde "${value}":`,
                err?.message || err
            );
        }
    }

    return null;
}

/**
 * Intenta persistir el primer candidato que funcione.
 * Devuelve { persistedPath, pickedSource }.
 */
async function persistFirstAvailable(candidates, mediaDir, baseName) {
    const list = uniqueNonEmpty(candidates);
    let lastRemote = null;

    for (const source of list) {
        if (isHttpUrl(source)) lastRemote = source;

        const persisted = await persistMediaAsset(source, mediaDir, baseName);
        if (!persisted) continue;

        const fsPath = sourceToFsPath(persisted);
        if (fsPath && await pathExists(fsPath)) {
            return { persistedPath: persisted, pickedSource: source };
        }
    }

    return { persistedPath: null, pickedSource: lastRemote };
}

/**
 * Descarga y persiste las tres imágenes (logo, cover, art/hero) para un juego.
 *
 * Orden de prioridad de fuentes:
 *   1. Lo que ya hay en disco (rutas locales válidas del propio juego)
 *   2. Mi Nexus API  →  garantiza URLs correctas para cualquier juego
 *   3. src_url guardadas en BD (remotas)
 *
 * El header.jpg de Steam nunca se usa como cover (es horizontal).
 */
async function persistGameMedia(gameLike, { keepMissing = false } = {}) {
    const mediaDir = makeMediaDirForGame(gameLike);

    //FILTRAR RUTAS LOCALES MUERTAS PARA QUE NO ENTREN COMO CANDIDATOS
    const [
        safeLogoUrl,  safeCoverUrl,  safeArtUrl,
        safeLogoSrc,  safeCoverSrc,  safeArtSrc,
    ] = await Promise.all([
        safeLocal(gameLike?.logo_url),
        safeLocal(gameLike?.cover_url),
        safeLocal(gameLike?.art_url),
        safeLocal(gameLike?.logo_src_url),
        safeLocal(gameLike?.cover_src_url),
        safeLocal(gameLike?.art_src_url),
    ]);

    //CONSULTAR MI API DE NEXUS
    const nexus = await fetchNexusImages(gameLike);

    //CANDIDATOS POR TIPO  (lo local válido primero, luego Nexus, luego src_url remotas)
    const logoCandidates  = uniqueNonEmpty([safeLogoUrl,  safeLogoSrc,  nexus?.logo,  nexus?.cover]);
    const coverCandidates = uniqueNonEmpty([safeCoverUrl, safeCoverSrc, nexus?.cover]);
    const artCandidates   = uniqueNonEmpty([safeArtUrl,   safeArtSrc,   nexus?.hero,  nexus?.cover]);

    const [logoResult, coverResult, artResult] = await Promise.all([
        persistFirstAvailable(logoCandidates,  mediaDir, 'logo'),
        persistFirstAvailable(coverCandidates, mediaDir, 'cover'),
        persistFirstAvailable(artCandidates,   mediaDir, 'art'),
    ]);

    //src_url: GUARDO LA URL REMOTA DE ORIGEN PARA PODER RE-DESCARGAR EN EL FUTURO
    const resolveSrc = (pickedSource, nexusFallback) => {
        const p = String(pickedSource   || '').trim();
        const n = String(nexusFallback  || '').trim();
        if (isHttpUrl(p)) return p;
        if (isHttpUrl(n)) return n;
        return null;
    };

    return {
        ...gameLike,
        logo_src_url:  resolveSrc(logoResult.pickedSource,  nexus?.logo)  ?? (keepMissing ? undefined : null),
        cover_src_url: resolveSrc(coverResult.pickedSource, nexus?.cover) ?? (keepMissing ? undefined : null),
        art_src_url:   resolveSrc(artResult.pickedSource,   nexus?.hero)  ?? (keepMissing ? undefined : null),
        logo_url:  logoResult.persistedPath  ?? (keepMissing ? undefined : null),
        cover_url: coverResult.persistedPath ?? (keepMissing ? undefined : null),
        art_url:   artResult.persistedPath   ?? (keepMissing ? undefined : null),
    };
}

/**
 * Garantiza que un juego tenga sus tres imágenes en disco.
 * Si faltan, las descarga y actualiza la BD.
 */
async function ensureMediaForGame(db, game) {
    const maybeLocal = async (value) => {
        const fsPath = sourceToFsPath(value);
        if (!fsPath) return false;
        return pathExists(fsPath);
    };

    const [hasLogo, hasCover, hasArt] = await Promise.all([
        maybeLocal(game.logo_url),
        maybeLocal(game.cover_url),
        maybeLocal(game.art_url),
    ]);

    if (hasLogo && hasCover && hasArt) return game;

    //LIMPIAR TODAS LAS RUTAS LOCALES MUERTAS (URL Y SRC_URL) ANTES DE RE-INTENTAR
    const [cleanLogoSrc, cleanCoverSrc, cleanArtSrc] = await Promise.all([
        safeLocal(game.logo_src_url),
        safeLocal(game.cover_src_url),
        safeLocal(game.art_src_url),
    ]);

    const cleanGame = {
        ...game,
        logo_url:      hasLogo  ? game.logo_url  : null,
        cover_url:     hasCover ? game.cover_url : null,
        art_url:       hasArt   ? game.art_url   : null,
        logo_src_url:  cleanLogoSrc,
        cover_src_url: cleanCoverSrc,
        art_src_url:   cleanArtSrc,
    };

   //CONFIO EN EL NOMBRE SI EL STEAM_ID QUE TIENE NO DA RESULTADOS PERFECTOS (o eso espero..)
    const gameWithSteam = cleanGame; //SALTARSE EL ENSURESTEAMID AUTOMÁTICO

    //INVALIDAR CACHÉ DE NEXUS PARA FORZAR RE-CONSULTA SI LAS IMÁGENES FALTAN
    const cacheKey = gameWithSteam.steam_id
        ? `appid:${gameWithSteam.steam_id}`
        : `name:${String(gameWithSteam.nombre || '').trim()}`;
    nexusImageCache.delete(cacheKey);

    const recovered = await persistGameMedia(gameWithSteam, { keepMissing: true });

    //PERSISTIR SIN COALESCE EN LOGO/COVER/ART_URL:
    //SI QUEDÓ NULL, LO GUARDO COMO NULL PARA NO CONSERVAR RUTAS MUERTAS.
    db.prepare(`
        UPDATE juegos SET
            steam_id      = COALESCE(?, steam_id),
            logo_url      = ?,
            cover_url     = ?,
            art_url       = ?,
            logo_src_url  = COALESCE(?, logo_src_url),
            cover_src_url = COALESCE(?, cover_src_url),
            art_src_url   = COALESCE(?, art_src_url)
        WHERE id = ?
    `).run(
        recovered.steam_id      ?? null,
        recovered.logo_url      ?? null,
        recovered.cover_url     ?? null,
        recovered.art_url       ?? null,
        recovered.logo_src_url  ?? null,
        recovered.cover_src_url ?? null,
        recovered.art_src_url   ?? null,
        game.id
    );

    return { ...game, ...recovered };
}

//CONCURRENCIA 2: EVITA SATURAR TU API Y EL CDN REMOTO
async function hydrateGamesWithMedia(db, juegos = [], concurrency = 2) {
    const list = Array.isArray(juegos) ? juegos : [];
    if (!list.length) return [];

    const output = new Array(list.length);
    let cursor = 0;
    const workerCount = Math.max(1, Math.min(concurrency, list.length));

    await Promise.all(
        Array.from({ length: workerCount }, async () => {
            while (true) {
                const index = cursor++;
                if (index >= list.length) return;
                output[index] = await ensureMediaForGame(db, list[index]);
            }
        })
    );

    return output;
}

//══════════════════════════════════════════════════════════════
//MONITOR DE SESIONES DE JUEGO
//══════════════════════════════════════════════════════════════
const activeGameSessions  = new Map();
let   gameMonitorInterval = null;
const GAME_MONITOR_INTERVAL_MS = 7500;

function extractExeName(exePath) {
    if (!exePath) return null;
    return path.basename(String(exePath).trim()).toLowerCase() || null;
}

function isPidAlive(pid) {
    const id = Number(pid);
    if (!Number.isInteger(id) || id <= 0) return false;
    try {
        process.kill(id, 0);
        return true;
    } catch (err) {
        return err?.code === 'EPERM';
    }
}

let cachedWineBinary = null;
async function findWineBinary() {
    if (process.platform !== 'linux') return null;
    if (cachedWineBinary) return cachedWineBinary;

    //NO CACHEO EL "NO ENCONTRADO" PARA QUE, SI EL USUARIO INSTALA WINE CON LA APP ABIERTA,
    //EL SIGUIENTE INTENTO VUELVA A DETECTARLO SIN REINICIAR.
    return await new Promise((resolve) => {
        exec('command -v wine || command -v wine64', { windowsHide: true }, (err, stdout) => {
            if (err || !stdout) { resolve(null); return; }
            const found = String(stdout).split(/\r?\n/).map(s => s.trim()).filter(Boolean)[0] || null;
            if (found) cachedWineBinary = found;
            resolve(found || null);
        });
    });
}

function broadcastToRenderers(canal, payload) {
    BrowserWindow.getAllWindows().forEach(win => {
        if (win && !win.isDestroyed()) win.webContents.send(canal, payload);
    });
}

function getBibliotecaDbOrThrow() {
    if (!bibliotecaDb) throw bibliotecaUnavailableError();
    return bibliotecaDb;
}

function normalizeFuenteUrl(value) {
    const url = String(value || '').trim();
    if (!/^https?:\/\//i.test(url)) return '';
    return url;
}

function normalizeFuenteNombre(value, nexusId, url) {
    const nombre = String(value || '').trim();
    if (nombre) return nombre;
    const idLabel = String(nexusId || '').trim();
    if (idLabel) return `Fuente ${idLabel}`;
    try {
        const host = new URL(url).hostname.replace(/^www\./i, '');
        return host ? `Fuente ${host}` : 'Fuente Nexus';
    } catch {
        return 'Fuente Nexus';
    }
}

function serializeFuenteRow(row) {
    return {
        id: row.id,
        nexus_id: row.nexus_id,
        nombre: row.nombre,
        url: row.url,
        active: Number(row.active) === 1,
        created_at: row.created_at ?? null,
        updated_at: row.updated_at ?? null
    };
}

function getActiveFuentes(db = getBibliotecaDbOrThrow()) {
    return db.prepare(`
        SELECT id, nexus_id, nombre, url, active, created_at, updated_at
        FROM fuentes
        WHERE active = 1
        ORDER BY id ASC
    `).all().map(serializeFuenteRow);
}

function getFuenteCacheUrlHash(source) {
    return crypto.createHash('sha256').update(source.url).digest('hex');
}

function getFuenteCachePath(source) {
    const cacheKey = crypto.createHash('sha256')
        .update(`${source.id}\n${source.url}`)
        .digest('hex');
    return path.join(FUENTES_CACHE_DIR, `${source.id}-${cacheKey}.json`);
}

async function readFuenteCache(source) {
    try {
        const raw = await fs.readFile(getFuenteCachePath(source), 'utf8');
        const cache = JSON.parse(raw);
        if (
            cache?.version !== 2 ||
            cache.sourceUrlHash !== getFuenteCacheUrlHash(source) ||
            !Number.isFinite(cache.fetchedAt) ||
            !Array.isArray(cache.payload?.downloads)
        ) {
            return null;
        }
        return cache;
    } catch (err) {
        if (err?.code !== 'ENOENT') {
            console.warn(`[biblioteca] No se pudo leer la caché de la fuente ${source.id}:`, err?.message || err);
        }
        return null;
    }
}

async function writeFuenteCache(source, payload, fetchedAt = Date.now()) {
    await fs.mkdir(FUENTES_CACHE_DIR, { recursive: true });
    const cachePath = getFuenteCachePath(source);
    const tempPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
    const cache = {
        version: 2,
        sourceUrlHash: getFuenteCacheUrlHash(source),
        fetchedAt,
        payload
    };

    try {
        await fs.writeFile(tempPath, JSON.stringify(cache), 'utf8');
        await fs.rename(tempPath, cachePath);
        return cache;
    } catch (err) {
        try {
            await fs.unlink(tempPath);
        } catch (cleanupErr) {
            if (cleanupErr?.code !== 'ENOENT') {
                console.warn('[biblioteca] No se pudo limpiar un archivo temporal de caché:', cleanupErr?.message || cleanupErr);
            }
        }
        throw err;
    }
}

async function migrateLegacyFuenteCache(sources) {
    let entries;
    try {
        entries = await fs.readdir(FUENTES_CACHE_DIR);
    } catch (err) {
        if (err?.code === 'ENOENT') return;
        throw err;
    }

    const sourcesById = new Map(sources.map((source) => [String(source.id), source]));
    for (const entry of entries) {
        if (!entry.endsWith('.json')) continue;
        const cachePath = path.join(FUENTES_CACHE_DIR, entry);
        let cache;
        try {
            cache = JSON.parse(await fs.readFile(cachePath, 'utf8'));
        } catch (err) {
            console.warn('[biblioteca] No se pudo comprobar un archivo de caché antiguo:', err?.message || err);
            await fs.unlink(cachePath);
            continue;
        }

        if (cache?.version !== 1 || typeof cache.sourceUrl !== 'string') continue;

        const sourceId = entry.slice(0, entry.indexOf('-'));
        const source = sourcesById.get(sourceId);
        if (
            source &&
            source.url === cache.sourceUrl &&
            Number.isFinite(cache.fetchedAt) &&
            Array.isArray(cache.payload?.downloads)
        ) {
            await writeFuenteCache(source, cache.payload, cache.fetchedAt);
        } else {
            await fs.unlink(cachePath);
        }
    }
}

function refreshFuenteCache(source) {
    const cacheKey = `${source.id}:${source.url}`;
    const existingRefresh = fuentesRefreshInFlight.get(cacheKey);
    if (existingRefresh) return existingRefresh;

    const refresh = (async () => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        try {
            const response = await fetch(source.url, { signal: controller.signal });
            if (!response.ok) {
                throw new Error(`La fuente respondió con HTTP ${response.status}`);
            }

            const payload = await response.json();
            if (!Array.isArray(payload?.downloads)) {
                throw new Error('El JSON de la fuente no contiene una lista downloads válida.');
            }

            return await writeFuenteCache(source, payload);
        } finally {
            clearTimeout(timeout);
        }
    })();

    fuentesRefreshInFlight.set(cacheKey, refresh);
    const clearRefresh = () => {
        if (fuentesRefreshInFlight.get(cacheKey) === refresh) {
            fuentesRefreshInFlight.delete(cacheKey);
        }
    };
    refresh.then(clearRefresh, clearRefresh);
    return refresh;
}

function refreshFuenteCacheIfStale(source) {
    const cacheKey = `${source.id}:${source.url}`;
    const existingCheck = fuentesRefreshChecksInFlight.get(cacheKey);
    if (existingCheck) return existingCheck;

    const check = (async () => {
        const cache = await readFuenteCache(source);
        if (cache && Date.now() - cache.fetchedAt < FUENTES_CACHE_TTL_MS) return false;
        await refreshFuenteCache(source);
        return true;
    })();

    fuentesRefreshChecksInFlight.set(cacheKey, check);
    const clearCheck = () => {
        if (fuentesRefreshChecksInFlight.get(cacheKey) === check) {
            fuentesRefreshChecksInFlight.delete(cacheKey);
        }
    };
    check.then(clearCheck, clearCheck);
    return check;
}

async function refreshActiveFuentesCache(db) {
    const sources = getActiveFuentes(db);
    const refreshed = await Promise.all(sources.map(async (source) => {
        try {
            return await refreshFuenteCacheIfStale(source);
        } catch (err) {
            console.warn(`[biblioteca] No se pudo actualizar la fuente ${source.id}:`, err?.message || err);
            return false;
        }
    }));
    if (refreshed.some(Boolean)) {
        broadcastToRenderers('biblioteca:fuentes-cache-updated');
    }
}

function startFuentesCacheAutoRefresh(db) {
    if (fuentesCacheRefreshStarted) return;
    fuentesCacheRefreshStarted = true;

    const refresh = () => {
        void fuentesCacheReady.then(() => refreshActiveFuentesCache(db)).catch((err) => {
            console.error('[biblioteca] Falló la actualización automática de fuentes:', err?.message || err);
        });
    };
    const onResume = () => refresh();

    fuentesCacheReady = migrateLegacyFuenteCache(getActiveFuentes(db));
    refresh();
    fuentesCacheRefreshTimer = setInterval(() => {
        refresh();
    }, FUENTES_CACHE_TTL_MS);

    powerMonitor.on('resume', onResume);

    app.once('will-quit', () => {
        if (fuentesCacheRefreshTimer) {
            clearInterval(fuentesCacheRefreshTimer);
            fuentesCacheRefreshTimer = null;
        }
        powerMonitor.removeListener('resume', onResume);
    });
}

async function getCachedFuentes(db) {
    await fuentesCacheReady;
    const sources = getActiveFuentes(db);
    return Promise.all(sources.map(async (source) => {
        let cache = await readFuenteCache(source);
        if (!cache) {
            const cacheKey = `${source.id}:${source.url}`;
            const pendingRefresh = fuentesRefreshChecksInFlight.get(cacheKey) ||
                fuentesRefreshInFlight.get(cacheKey);
            if (pendingRefresh) {
                try {
                    await pendingRefresh;
                } catch (err) {
                    console.warn(`[biblioteca] La caché inicial de la fuente ${source.id} no está disponible:`, err?.message || err);
                }
                cache = await readFuenteCache(source);
            }
        }
        return {
            id: source.id,
            nexus_id: source.nexus_id,
            nombre: source.nombre,
            downloads: cache?.payload?.downloads || null,
            cacheAvailable: Boolean(cache),
            cacheFetchedAt: cache?.fetchedAt || null
        };
    }));
}

function upsertFuenteFromNexus(payload = {}) {
    const db = getBibliotecaDbOrThrow();
    const nexusId = String(payload?.nexus_id ?? payload?.id ?? '').trim();
    const url = normalizeFuenteUrl(payload?.url);
    const nombre = normalizeFuenteNombre(payload?.nombre ?? payload?.name ?? payload?.label, nexusId, url);

    if (!nexusId) {
        throw new Error('ID de Nexus inválido.');
    }

    if (!url) {
        throw new Error('La fuente recibida no contiene una URL válida.');
    }

    const now = Date.now();
    const existing = db.prepare(`
        SELECT id FROM fuentes WHERE nexus_id = ?
    `).get(nexusId);

    if (existing) {
        db.prepare(`
            UPDATE fuentes
            SET nombre = ?, url = ?, active = 1, updated_at = ?
            WHERE id = ?
        `).run(nombre, url, now, existing.id);
    } else {
        db.prepare(`
            INSERT INTO fuentes (nexus_id, nombre, url, active, created_at, updated_at)
            VALUES (?, ?, ?, 1, ?, ?)
        `).run(nexusId, nombre, url, now, now);
    }

    const fuenteRow = db.prepare(`
        SELECT id, nexus_id, nombre, url, active, created_at, updated_at
        FROM fuentes
        WHERE nexus_id = ?
    `).get(nexusId);

    const result = fuenteRow ? serializeFuenteRow(fuenteRow) : null;
    if (result) {
        void fuentesCacheReady.then(() => refreshFuenteCacheIfStale(result)).catch((err) => {
            console.warn(`[biblioteca] No se pudo cargar la fuente ${result.id}:`, err?.message || err);
        });
    }
    broadcastToRenderers('biblioteca:fuentes-updated', { fuentes: getActiveFuentes(db), fuente: result });
    return result;
}

function deactivateFuenteFromNexus(identifier) {
    const db = getBibliotecaDbOrThrow();
    const raw = String(identifier ?? '').trim();
    if (!raw) return null;

    const now = Date.now();
    const numericId = Number(raw);
    let row = null;

    if (Number.isInteger(numericId)) {
        row = db.prepare(`SELECT id, nexus_id FROM fuentes WHERE id = ?`).get(numericId) || null;
    }
    if (!row) {
        row = db.prepare(`SELECT id, nexus_id FROM fuentes WHERE nexus_id = ?`).get(raw) || null;
    }
    if (!row) return null;

    db.prepare(`
        UPDATE fuentes
        SET active = 0, updated_at = ?
        WHERE id = ?
    `).run(now, row.id);
    void fs.readdir(FUENTES_CACHE_DIR).then((entries) => Promise.all(
        entries
            .filter((name) => name.startsWith(`${row.id}-`) && name.endsWith('.json'))
            .map((name) => fs.unlink(path.join(FUENTES_CACHE_DIR, name)))
    )).catch((err) => {
        if (err?.code !== 'ENOENT') {
            console.warn(`[biblioteca] No se pudo borrar la caché de la fuente ${row.id}:`, err?.message || err);
        }
    });

    const persistedRow = db.prepare(`
        SELECT id, nexus_id, nombre, url, active, created_at, updated_at
        FROM fuentes
        WHERE id = ?
    `).get(row.id);
    const fuente = persistedRow ? serializeFuenteRow(persistedRow) : null;

    broadcastToRenderers('biblioteca:fuentes-updated', { fuentes: getActiveFuentes(db), fuente });
    return fuente;
}

function parseTasklist(output) {
    const procesos = new Set();
    for (const line of output.split(/\r?\n/).map(l => l.trim()).filter(Boolean)) {
        const campos = line.split(/","/).map(s => s.replace(/^"|"$/g, ''));
        if (campos[0]) procesos.add(campos[0].toLowerCase());
    }
    return procesos;
}

function getRunningProcessNames() {
    return new Promise(resolve => {
        if (process.platform === 'win32') {
            exec('tasklist /FO CSV /NH', { windowsHide: true }, (err, stdout) => {
                resolve(err || !stdout ? new Set() : parseTasklist(stdout));
            });
            return;
        }
        exec('ps -eo comm', { windowsHide: true }, (err, stdout) => {
            if (err || !stdout) { resolve(new Set()); return; }
            resolve(new Set(
                stdout.split(/\r?\n/)
                    .map(p => path.basename(p.trim()).toLowerCase())
                    .filter(Boolean)
            ));
        });
    });
}

// [rework] sessions : règles dans session-tracker.js (battement « visto », coupure après veille / arrêt de l'app,
// fermeture d'une session interrompue à son dernier battement au lieu de « maintenant »).
const sesiones = require('./session-tracker');

async function startDbSessionForGame(db, juegoId) {
    return sesiones.abrirSesion(db, juegoId, Date.now());
}

async function stopDbSessionForGame(db, juegoId) {
    const r = sesiones.cerrarSesion(db, juegoId, Date.now());
    if (r?.interrumpida) console.log(`[sessions] jeu ${juegoId} : session interrompue fermée à son dernier battement (${new Date(r.fin).toISOString()}, ${(r.duracion_s / 3600).toFixed(2)} h)`);
    return r;
}

/**
 * [rework] Début de suivi au lancement depuis l'app. Jeu avec « exécutable à suivre » (lanceur → jeu) : aucune heure
 * n'est comptée tant que ce processus n'est pas apparu (le moniteur ouvre la session) ; le jeu est seulement « en cours ».
 */
async function iniciarSeguimientoLanzamiento(db, juegoId) {
    const j = db.prepare(`SELECT ruta_seguimiento FROM juegos WHERE id = ?`).get(juegoId);
    if (String(j?.ruta_seguimiento || '').trim()) {
        const prev = activeGameSessions.get(juegoId);
        activeGameSessions.set(juegoId, {
            sessionId: prev?.sessionId || null, startedAt: Date.now(), pid: prev?.pid || null,
            awaitingProcessUntil: Date.now() + sesiones.ESPERA_LANZADOR_MS
        });
        return prev?.sessionId || 'en-attente';
    }
    const sessionId = await startDbSessionForGame(db, juegoId);
    activeGameSessions.set(juegoId, { sessionId, startedAt: Date.now(), pid: activeGameSessions.get(juegoId)?.pid || null });
    return sessionId;
}

async function closeTrackedGameSession(juegoId, pid) {
    if (!Number.isInteger(juegoId)) return;
    const active = activeGameSessions.get(juegoId);
    if (!active || active.pid !== pid) return;

    activeGameSessions.delete(juegoId);
    const closed = await stopDbSessionForGame(getBibliotecaDbOrThrow(), juegoId);
    if (closed) broadcastToRenderers('juego:cerrado', { juegoId, ...closed });
}

async function scanAndSyncGameSessions(db) {
    try {
        const runningProcs = await getRunningProcessNames();
        const ahora = Date.now();
        const juegos = db.prepare(`
            SELECT id, nombre, ruta_ejecutable, ruta_seguimiento FROM juegos
            WHERE activo = 1 AND ruta_ejecutable IS NOT NULL AND ruta_ejecutable != ''
        `).all();

        // [rework] un jeu avec « exécutable à suivre » ne compte QUE ce processus (le lanceur resté ouvert ne compte pas)
        for (const info of juegos) {
            const juegoId = info.id;
            const exes = sesiones.exesDe(info);
            if (!exes.seguido && !exes.lanzador) continue;
            const active = activeGameSessions.get(juegoId) || null;
            const pidVivo = active?.pid ? isPidAlive(active.pid) : false;
            const esperando = Number(active?.awaitingProcessUntil) > ahora;
            const { jugando, mantener } = sesiones.decidirEstado({ exes, procesos: runningProcs, pidVivo, esperando });
            const abierta = sesiones.sesionAbierta(db, juegoId);

            if (jugando) {
                if (active && exes.seguido) delete active.awaitingProcessUntil;
                // battement ; après une veille / un arrêt de l'app, la session est coupée au dernier battement
                const { sesionId, cortada } = sesiones.latido(db, juegoId, ahora);
                if (cortada) console.log(`[sessions] ${info.nombre} : interruption détectée, ${(cortada.duracion_s / 3600).toFixed(2)} h comptées jusqu'au ${new Date(cortada.fin).toISOString()}`);
                if (!active) {
                    activeGameSessions.set(juegoId, { sessionId: sesionId, startedAt: ahora, exe: exes.seguido || exes.lanzador, pid: null });
                    broadcastToRenderers('juego:iniciado', { juegoId, nombre: info.nombre });
                } else active.sessionId = sesionId;
                continue;
            }
            // pas (ou plus) en train de jouer : la session éventuelle se ferme (au dernier battement si interrompue)
            if (abierta) {
                const closed = await stopDbSessionForGame(db, juegoId);
                if (!mantener) {
                    activeGameSessions.delete(juegoId);
                    broadcastToRenderers('juego:cerrado', { juegoId, ...closed });
                } else if (active) active.sessionId = null;
                continue;
            }
            if (active && !mantener) {
                activeGameSessions.delete(juegoId);
                broadcastToRenderers('juego:cerrado', { juegoId, sesionId: null, duracion_s: 0, horasExtra: 0 });
            }
        }

        // Sessions ouvertes de fiches sans exécutable (ou masquées) : fermées à leur dernier battement.
        const suivis = new Set(juegos.map((j) => j.id));
        const huerfanas = db.prepare(`SELECT DISTINCT juego_id FROM sesiones WHERE fin IS NULL`).all();
        for (const { juego_id } of huerfanas) {
            if (suivis.has(juego_id)) continue;
            const closed = await stopDbSessionForGame(db, juego_id);
            activeGameSessions.delete(juego_id);
            if (closed) broadcastToRenderers('juego:cerrado', { juegoId: juego_id, ...closed });
        }
    } catch (error) {
        console.error('[biblioteca] Error monitoreando sesiones:', error);
    }
}

function startGameMonitor(db) {
    if (gameMonitorInterval) return;
    scanAndSyncGameSessions(db);
    gameMonitorInterval = setInterval(() => scanAndSyncGameSessions(db), GAME_MONITOR_INTERVAL_MS);
}

//══════════════════════════════════════════════════════════════
//BASE DE DATOS
//══════════════════════════════════════════════════════════════
function bibliotecaUnavailableError() {
    const detail = databaseLoadError?.message ? ` Detalle: ${databaseLoadError.message}` : '';
    const err = new Error('Biblioteca deshabilitada: better-sqlite3 no disponible.' + detail);
    err.code = 'BIBLIOTECA_DB_UNAVAILABLE';
    return err;
}

function registerUnavailableHandlers() {
    const channels = [
        'biblioteca:getJuegos', 'biblioteca:buscar', 'biblioteca:getJuegosEnEjecucion',
        'biblioteca:addJuego', 'biblioteca:updateHoras', 'biblioteca:removeJuego',
        'biblioteca:iniciarSesion', 'biblioteca:cerrarSesion', 'biblioteca:launchJuego',
        'biblioteca:updateJuego', 'biblioteca:restoreJuegoMedia', 'biblioteca:deleteJuego',
        'biblioteca:deleteInstallFiles', 'biblioteca:getJuegoPorIGDB',
        'biblioteca:getFuentes', 'biblioteca:getCachedFuentes', 'biblioteca:refreshStaleFuentesCache',
        'biblioteca:addFuente', 'biblioteca:removeFuente',
        'biblioteca:getCategoryPreferences', 'biblioteca:saveCategoryPreferences'
        , 'biblioteca:createLauncherShortcut'
        , 'biblioteca:getEstadisticas'
    ];
    for (const channel of channels) {
        try { ipcMain.removeHandler(channel); } catch {}
        ipcMain.handle(channel, async () => { throw bibliotecaUnavailableError(); });
    }
}

function initDB() {
    if (!Database) return null;
    let db;
    try { db = new Database(DB_PATH); } catch (err) {
        databaseLoadError = databaseLoadError || err;
        console.error('[biblioteca] No se pudo abrir la BD:', err?.message || err);
        return null;
    }

    db.pragma('foreign_keys = ON');
    db.exec(`
        CREATE TABLE IF NOT EXISTS juegos (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            nombre          TEXT    NOT NULL,
            igdb_id         INTEGER,
            steam_id        INTEGER,
            descripcion     TEXT,
            genero          TEXT,
            anio            INTEGER,
            horas_jugadas   REAL    DEFAULT 0,
            last_played     INTEGER DEFAULT 0,
            fecha_agregado  INTEGER DEFAULT (strftime('%s','now') * 1000),
            cover_url       TEXT,
            art_url         TEXT,
            ruta_ejecutable TEXT,
            ruta_seguimiento TEXT,
            install_path    TEXT,
            install_stage   TEXT,
            instalado       INTEGER DEFAULT 0,
            activo          INTEGER DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS idx_last_played ON juegos(last_played DESC);
        CREATE INDEX IF NOT EXISTS idx_nombre      ON juegos(nombre COLLATE NOCASE);
        CREATE TABLE IF NOT EXISTS sesiones (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            juego_id   INTEGER NOT NULL REFERENCES juegos(id) ON DELETE CASCADE,
            inicio     INTEGER NOT NULL,
            fin        INTEGER,
            duracion_s INTEGER
        );
        CREATE TABLE IF NOT EXISTS fuentes (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            nexus_id    TEXT NOT NULL UNIQUE,
            nombre      TEXT NOT NULL,
            url         TEXT NOT NULL,
            active      INTEGER DEFAULT 1,
            created_at  INTEGER DEFAULT (strftime('%s','now') * 1000),
            updated_at  INTEGER DEFAULT (strftime('%s','now') * 1000)
        );
        CREATE TABLE IF NOT EXISTS preferencias_biblioteca (
            clave       TEXT PRIMARY KEY,
            valor_json  TEXT NOT NULL,
            updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000)
        );
        CREATE TABLE IF NOT EXISTS categorias_personalizadas (
            clave       TEXT PRIMARY KEY COLLATE NOCASE,
            nombre      TEXT NOT NULL,
            posicion    INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000)
        );
        CREATE TABLE IF NOT EXISTS juegos_categorias_personalizadas (
            categoria_clave TEXT NOT NULL COLLATE NOCASE REFERENCES categorias_personalizadas(clave) ON DELETE CASCADE,
            juego_id        INTEGER NOT NULL REFERENCES juegos(id) ON DELETE CASCADE,
            posicion        INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (categoria_clave, juego_id)
        );
        CREATE INDEX IF NOT EXISTS idx_juegos_categorias_personalizadas_juego
            ON juegos_categorias_personalizadas(juego_id);
        CREATE INDEX IF NOT EXISTS idx_fuentes_active ON fuentes(active);
    `);

    // Migraciones ligeras
    const cols = db.prepare(`PRAGMA table_info(juegos)`).all().map(c => c.name);
    const addCol = (col, def) => {
        if (!cols.includes(col)) db.prepare(`ALTER TABLE juegos ADD COLUMN ${col} ${def}`).run();
    };
    addCol('logo_url',      'TEXT');
    addCol('logo_src_url',  'TEXT');
    addCol('cover_src_url', 'TEXT');
    addCol('art_src_url',   'TEXT');
    addCol('install_path',  'TEXT');
    addCol('install_stage', 'TEXT');
    addCol('instalado',     'INTEGER DEFAULT 0');
    addCol('ruta_seguimiento', 'TEXT');
    sesiones.asegurarColumnas(db);   // [rework] battement « visto » des sessions

    const fuenteCols = db.prepare(`PRAGMA table_info(fuentes)`).all().map(c => c.name);
    const addFuenteCol = (col, def) => {
        if (!fuenteCols.includes(col)) db.prepare(`ALTER TABLE fuentes ADD COLUMN ${col} ${def}`).run();
    };
    addFuenteCol('nexus_id',   'TEXT');
    addFuenteCol('nombre',     'TEXT');
    addFuenteCol('url',        'TEXT');
    addFuenteCol('active',      'INTEGER DEFAULT 1');
    addFuenteCol('created_at',  'INTEGER');
    addFuenteCol('updated_at',  'INTEGER');
    try {
        db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_fuentes_nexus_id ON fuentes(nexus_id)`);
    } catch (err) {
        console.warn('[biblioteca] No se pudo asegurar el índice de fuentes:', err?.message || err);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_fuentes_active ON fuentes(active)`);

    //Nettoyage GTA 6 : retire l'ancien appid Steam 1546990 (GTA Vice City) qui polluait logo_url et art_url.
    try {
        db.prepare(`
            UPDATE juegos
            SET steam_id = NULL,
                logo_url = NULL,
                logo_src_url = NULL,
                art_url = NULL,
                art_src_url = ?
            WHERE (igdb_id = ? OR LOWER(nombre) LIKE '%grand theft auto vi%')
              AND (steam_id = 1546990 OR logo_src_url LIKE '%1546990%' OR art_src_url LIKE '%1546990%')
        `).run(GTA6_FALLBACK_HERO, GTA6_IGDB_ID);
    } catch (e) {
        console.warn('[biblioteca] Nettoyage visuels GTA 6 ignoré:', e?.message || e);
    }

    return db;
}

//══════════════════════════════════════════════════════════════
//IPC HANDLERS
//══════════════════════════════════════════════════════════════
function registrarBibliotecaIPC() {
    const db = initDB();
    if (!db) { registerUnavailableHandlers(); return; }
    bibliotecaDb = db;

    startGameMonitor(db);

    const persistCategoryPreferencesToDb = db.transaction((preferences) => {
        const categoryNames = Array.isArray(preferences[CUSTOM_CATEGORIES_KEY])
            ? [...new Set(preferences[CUSTOM_CATEGORIES_KEY].map(name => String(name).trim()).filter(Boolean))]
            : [];
        const categories = categoryNames.map((name, position) => ({
            name,
            key: name.toLocaleLowerCase(),
            position
        }));
        const categoryKeys = new Set(categories.map(category => category.key));

        db.prepare('DELETE FROM categorias_personalizadas').run();
        const insertCategory = db.prepare(`
            INSERT INTO categorias_personalizadas (clave, nombre, posicion, updated_at)
            VALUES (?, ?, ?, ?)
        `);
        categories.forEach(({ key, name, position }) => insertCategory.run(key, name, position, Date.now()));

        const assignments = preferences[CATEGORY_ASSIGNMENTS_KEY];
        const idsByCategory = new Map(categories.map(({ key }) => [key, new Set()]));
        const gameExists = db.prepare('SELECT 1 FROM juegos WHERE id = ?');
        if (assignments && typeof assignments === 'object' && !Array.isArray(assignments)) {
            for (const [rawGameId, rawKeys] of Object.entries(assignments)) {
                const gameId = Number(rawGameId);
                if (!Number.isInteger(gameId) || !Array.isArray(rawKeys) || !gameExists.get(gameId)) continue;
                for (const rawKey of rawKeys) {
                    const key = String(rawKey).trim().toLocaleLowerCase();
                    if (categoryKeys.has(key)) idsByCategory.get(key).add(gameId);
                }
            }
        }

        const storedOrders = preferences[CUSTOM_CATEGORY_GAME_ORDER_KEY];
        const insertMembership = db.prepare(`
            INSERT INTO juegos_categorias_personalizadas (categoria_clave, juego_id, posicion)
            VALUES (?, ?, ?)
        `);
        for (const { key } of categories) {
            const assignedIds = idsByCategory.get(key);
            const orderedIds = Array.isArray(storedOrders?.[key])
                ? storedOrders[key].map(Number).filter(id => assignedIds.has(id))
                : [];
            const orderedSet = new Set(orderedIds);
            const completeOrder = [...orderedIds, ...[...assignedIds].filter(id => !orderedSet.has(id))];
            completeOrder.forEach((gameId, position) => insertMembership.run(key, gameId, position));
        }

        db.prepare(`
            INSERT INTO preferencias_biblioteca (clave, valor_json, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(clave) DO UPDATE SET
                valor_json = excluded.valor_json,
                updated_at = excluded.updated_at
        `).run('category-state', JSON.stringify(preferences), Date.now());
    });

    const readCategoryPreferencesFromDb = () => {
        const row = db.prepare(`
            SELECT valor_json FROM preferencias_biblioteca WHERE clave = ?
        `).get('category-state');
        let preferences = null;
        if (row) {
            try {
                preferences = JSON.parse(row.valor_json);
            } catch (error) {
                console.warn('[biblioteca] Preferencias de categorías inválidas en BD:', error?.message || error);
            }
        }

        let categories = db.prepare(`
            SELECT clave, nombre FROM categorias_personalizadas ORDER BY posicion, nombre COLLATE NOCASE
        `).all();
        if (categories.length === 0 && Array.isArray(preferences?.[CUSTOM_CATEGORIES_KEY]) && preferences[CUSTOM_CATEGORIES_KEY].length) {
            // Rehidrata las tablas relacionales si la base ya tenía el estado JSON de una versión anterior.
            persistCategoryPreferencesToDb(preferences);
            categories = db.prepare(`
                SELECT clave, nombre FROM categorias_personalizadas ORDER BY posicion, nombre COLLATE NOCASE
            `).all();
        }

        if (!preferences && categories.length === 0) return null;
        preferences = preferences && typeof preferences === 'object' && !Array.isArray(preferences) ? preferences : {};
        if (categories.length > 0) {
            preferences[CUSTOM_CATEGORIES_KEY] = categories.map(category => category.nombre);
            const assignments = {};
            const gameOrders = Object.fromEntries(categories.map(category => [category.clave, []]));
            const memberships = db.prepare(`
                SELECT categoria_clave, juego_id
                FROM juegos_categorias_personalizadas
                ORDER BY categoria_clave, posicion, juego_id
            `).all();
            for (const membership of memberships) {
                const gameId = String(membership.juego_id);
                const categoryKey = membership.categoria_clave;
                (assignments[gameId] ||= []).push(categoryKey);
                gameOrders[categoryKey]?.push(gameId);
            }
            preferences[CATEGORY_ASSIGNMENTS_KEY] = assignments;
            preferences[CUSTOM_CATEGORY_GAME_ORDER_KEY] = gameOrders;
        }
        return preferences;
    };

    ipcMain.handle('biblioteca:getJuegos', async () => {
        const juegos = db.prepare(`
            SELECT * FROM juegos WHERE activo = 1 ORDER BY last_played DESC
        `).all();
        return hydrateGamesWithMedia(db, juegos);
    });

    ipcMain.handle('biblioteca:getCategoryPreferences', async () => {
        return readCategoryPreferencesFromDb();
    });

    ipcMain.handle('biblioteca:saveCategoryPreferences', async (_event, preferences) => {
        if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) {
            throw new TypeError('Las preferencias de categorías deben ser un objeto.');
        }
        persistCategoryPreferencesToDb(preferences);
        return true;
    });

    ipcMain.handle('biblioteca:buscar', async (_, query) => {
        const juegos = db.prepare(`
            SELECT * FROM juegos WHERE activo = 1 AND nombre LIKE ? ORDER BY last_played DESC
        `).all(`%${query}%`);
        return hydrateGamesWithMedia(db, juegos);
    });

    ipcMain.handle('biblioteca:getJuegosEnEjecucion', async () => {
        // Ordenar por inicio DESC para que la sesión más reciente (ej. juego lanzado desde acceso directo) sea la primera.
        const ids = db.prepare(`SELECT juego_id FROM sesiones WHERE fin IS NULL ORDER BY inicio DESC`).all().map(r => r.juego_id);
        // [rework] + jeux lancés dont l'exe suivi n'a pas encore démarré (lanceur ouvert) : « en cours », sans heures
        for (const id of activeGameSessions.keys()) if (!ids.includes(id)) ids.push(id);
        return ids;
    });

    // [design] Statistiques : heures totales, semaine, par jeu (7 j / 30 j), série de jours. Lecture seule.
    ipcMain.handle('biblioteca:getEstadisticas', async () => calcularEstadisticas(db));

    ipcMain.handle('biblioteca:getFuentes', async () => {
        const fuentes = getActiveFuentes(db).map(({ id, nexus_id, nombre, active, created_at, updated_at }) => ({
            id, nexus_id, nombre, active, created_at, updated_at
        }));
        //[design] Catalogue local fusionné : il apparaît comme une source de plus, donc
        //la recherche et le bouton de téléchargement fonctionnent sans changement.
        try {
            const locales = customDownloads.list();
            if (locales.length) {
                fuentes.push({
                    id: 'custom',
                    nexus_id: 'custom',
                    nombre: 'Mes ajouts',
                    active: true,
                    created_at: null,
                    updated_at: null,
                    count: locales.length
                });
            }
        } catch (error) {
            console.warn('[biblioteca] catalogue local indisponible:', error?.message || error);
        }
        return fuentes;
    });

    ipcMain.handle('biblioteca:getCachedFuentes', async () => {
        return getCachedFuentes(db);
    });

    ipcMain.handle('biblioteca:refreshStaleFuentesCache', async () => {
        await fuentesCacheReady;
        await refreshActiveFuentesCache(db);
        return true;
    });

    ipcMain.handle('descargas:personalizadas', async () => customDownloads.list());

    //Résout les parties HTTP d'une page de repack sans l'ajouter au catalogue :
    //la bibliothèque affiche le nombre de parties et lance le téléchargement
    //multi-connexions au lieu du torrent (bridé par le nombre de pairs).
    ipcMain.handle('descargas:partes', async (_, url) => {
        try {
            const result = await customDownloads.resolveRepackPage(url);
            if (!result.ok) return { ok: false, error: result.error, parts: [] };
            return { ok: true, parts: result.parts || [], entry: result.entry };
        } catch (error) {
            return { ok: false, error: String(error?.message || error), parts: [] };
        }
    });

    ipcMain.handle('descargas:resolverPagina', async (_, url) => {
        try {
            const result = await customDownloads.addByUrl(url);
            if (result.ok) {
                broadcastToRenderers('biblioteca:fuentes-updated', {
                    fuentes: getActiveFuentes(db),
                    fuente: null
                });
            }
            return result;
        } catch (error) {
            return { ok: false, error: String(error?.message || error) };
        }
    });

    ipcMain.handle('descargas:removePersonalizada', async (_, title) => {
        return { ok: true, remaining: customDownloads.remove(title) };
    });

    //Une seule fois par profil : le jeu demandé est présent même si le flux
    //FitGirl n'a pas encore été régénéré.
    try { customDownloads.ensureSeeds(); } catch (error) {
        console.warn('[biblioteca] ajout du jeu récent impossible:', error?.message || error);
    }

    ipcMain.handle('biblioteca:addFuente', async (_, payload) => {
        return upsertFuenteFromNexus(payload);
    });

    ipcMain.handle('biblioteca:removeFuente', async (_, identifier) => {
        return deactivateFuenteFromNexus(identifier);
    });

    ipcMain.handle('biblioteca:addJuego', async (_, juego) => {
        const withSteam = await ensureSteamId(juego || {});
        const data = await persistGameMedia(withSteam);
        return db.prepare(`
            INSERT OR REPLACE INTO juegos
            (nombre, igdb_id, steam_id, descripcion, genero, anio, horas_jugadas, last_played,
             logo_url, cover_url, art_url, logo_src_url, cover_src_url, art_src_url,
             ruta_ejecutable, install_path, install_stage, instalado)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(
            data.nombre         ?? null, data.igdb_id        ?? null,
            data.steam_id       ?? null, data.descripcion    ?? null,
            data.genero         ?? null, data.anio           ?? null,
            data.horas_jugadas  ?? 0,    data.last_played    ?? 0,
            data.logo_url       ?? null, data.cover_url      ?? null,
            data.art_url        ?? null, data.logo_src_url   ?? null,
            data.cover_src_url  ?? null, data.art_src_url    ?? null,
            data.ruta_ejecutable ?? null, data.install_path  ?? null,
            data.install_stage  ?? null, data.instalado      ?? 0
        );
    });

    ipcMain.handle('biblioteca:updateHoras', (_, { id, horas, last_played }) => {
        return db.prepare(`UPDATE juegos SET horas_jugadas = ?, last_played = ? WHERE id = ?`)
            .run(horas, last_played, id);
    });

    ipcMain.handle('biblioteca:removeJuego', (_, id) => {
        return db.prepare(`UPDATE juegos SET activo = 0 WHERE id = ?`).run(id);
    });

    ipcMain.handle('biblioteca:iniciarSesion', async (_, juegoId) => {
        const sessionId = await iniciarSeguimientoLanzamiento(db, Number(juegoId));   // [rework]
        if (sessionId) broadcastToRenderers('juego:iniciado', { juegoId });
        return sessionId;
    });

    ipcMain.handle('biblioteca:cerrarSesion', async (_, { juegoId }) => {
        if (!Number.isInteger(Number(juegoId))) {
            console.warn('[biblioteca] cerrarSesion: juegoId requerido');
            return;
        }
        const stopResult = await stopDbSessionForGame(db, juegoId);
        activeGameSessions.delete(juegoId);
        if (stopResult) broadcastToRenderers('juego:cerrado', { juegoId, ...stopResult });
        return stopResult;
    });

    ipcMain.handle('biblioteca:launchJuego', async (_, payload) => {
        const ruta = typeof payload === 'string'
            ? String(payload).trim()
            : String(payload?.rutaEjecutable || payload?.ruta || '').trim();
        const juegoId = typeof payload === 'object' && payload
            ? Number(payload?.juegoId ?? payload?.id ?? NaN)
            : NaN;
        if (!ruta) throw new Error('Ruta de ejecutable invalida');
        const juego = Number.isInteger(juegoId)
            ? db.prepare(`SELECT ruta_seguimiento FROM juegos WHERE id = ?`).get(juegoId)
            : null;
        return launchGameExecutable({ ruta, rutaSeguimiento: juego?.ruta_seguimiento, juegoId });
    });

    async function createDesktopShortcut(gameName, exePath, installPath) {
        const name = String(gameName || 'Juego').trim();
        const target = String(exePath || '').trim();
        if (!target) return;

        try {
            const desktopDir = app.getPath('desktop');
            const safeName = name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '').trim() || 'Juego';

            if (process.platform === 'win32') {
                const psScript = `
                    $WshShell = New-Object -ComObject WScript.Shell
                    $Shortcut = $WshShell.CreateShortcut("${desktopDir}\\${safeName}.lnk")
                    $Shortcut.TargetPath = "${target.replace(/\\/g, '\\\\')}"
                    $Shortcut.WorkingDirectory = "${(installPath || path.dirname(target)).replace(/\\/g, '\\\\')}"
                    $Shortcut.IconLocation = "${target.replace(/\\/g, '\\\\')},0"
                    $Shortcut.Save()
                `;
                await new Promise((resolve, reject) => {
                    const ps = spawn('powershell.exe', ['-NoProfile', '-Command', psScript], {
                        windowsHide: true,
                        stdio: ['pipe', 'pipe', 'pipe']
                    });
                    let stderr = '';
                    ps.stderr.on('data', d => { stderr += String(d); });
                    ps.on('close', code => {
                        if (code === 0) resolve();
                        else reject(new Error(`PowerShell exit ${code}: ${stderr}`));
                    });
                });
            } else if (process.platform === 'linux') {
                const desktopFile = `[Desktop Entry]
Type=Application
Name=${safeName}
Exec="${target}"
Path="${installPath || path.dirname(target)}"
Icon=application-x-executable
Terminal=false
Categories=Game;
`;
                const shortcutPath = path.join(desktopDir, `${safeName}.desktop`);
                await fs.writeFile(shortcutPath, desktopFile, { mode: 0o755 });
            } else if (process.platform === 'darwin') {
                const osaScript = `
                    tell application "Finder"
                        make new alias file at (path to desktop folder as alias) to POSIX file "${target}" with properties {name:"${safeName}"}
                    end tell
                `;
                await new Promise((resolve, reject) => {
                    const ps = spawn('osascript', ['-e', osaScript], { stdio: ['pipe', 'pipe', 'pipe'] });
                    let stderr = '';
                    ps.stderr.on('data', d => { stderr += String(d); });
                    ps.on('close', code => {
                        if (code === 0) resolve();
                        else reject(new Error(`osascript exit ${code}: ${stderr}`));
                    });
                });
            }
            console.log(`[Shortcut] Acceso directo creado en el escritorio: ${safeName}`);
        } catch (err) {
            console.warn('[Shortcut] No se pudo crear el acceso directo:', err?.message || err);
        }
    }

    async function createLightningLauncherShortcut(juego) {
        const juegoId = Number(juego?.id);
        if (!Number.isInteger(juegoId)) throw new Error(`ID invalido: ${juego?.id}`);

        const gameName = String(juego?.nombre || 'Juego').trim() || 'Juego';
        const ruta = String(juego?.ruta_ejecutable || juego?.exe_path || '').trim();
        if (!ruta) throw new Error('Ruta de ejecutable invalida');

        const desktopDir = app.getPath('desktop');
        const launcherName = getLauncherName(gameName);
        const shortcutsDir = path.join(app.getPath('userData'), 'shortcuts');
        await fs.mkdir(shortcutsDir, { recursive: true });

        let iconPath = null;
        if (process.platform === 'win32') {
            iconPath = path.join(shortcutsDir, `launcher-${juegoId}.png`);
            try {
                await extractExecutableIconPng(ruta, iconPath);
            } catch (err) {
                iconPath = null;
                console.warn('[Shortcut] No se pudo extraer el icono del exe:', err?.message || err);
            }
        }

        const launcherUrl = getLightningLaunchUrl(juegoId, iconPath || '');
        const launchEntry = !app.isPackaged && process.argv[1]
            ? path.resolve(process.argv[1])
            : null;
        const launchArgs = uniqueNonEmpty([
            launchEntry,
            launcherUrl
        ]);

        const iconSource = await pickExistingLocalImage([
            juego.logo_url,
            juego.logo_src_url,
            juego.cover_url,
            juego.cover_src_url,
            juego.art_url,
            juego.art_src_url
        ]);

        let shortcutIconPath = null;
        if (process.platform === 'win32') {
            shortcutIconPath = ruta;
        } else if (iconSource) {
            shortcutIconPath = path.join(shortcutsDir, `launcher-${juegoId}.ico`);
            try {
                await createIcoFromImagePath(iconSource, shortcutIconPath);
            } catch (err) {
                shortcutIconPath = null;
                console.warn('[Shortcut] No se pudo generar el icono del launcher:', err?.message || err);
            }
        }

        if (process.platform === 'win32') {
            const shortcutPath = path.join(desktopDir, `${launcherName}.lnk`);
            const target = escapePowerShellSingleQuotedString(process.execPath);
            const args = escapePowerShellSingleQuotedString(launchArgs.map(arg => `"${String(arg).replace(/"/g, '""')}"`).join(' '));
            const workingDir = escapePowerShellSingleQuotedString(path.dirname(process.execPath));
            const iconLocation = escapePowerShellSingleQuotedString(shortcutIconPath || ruta || process.execPath);
            const shortcutPathEscaped = escapePowerShellSingleQuotedString(shortcutPath);
            const psScript = `
                $WshShell = New-Object -ComObject WScript.Shell
                $Shortcut = $WshShell.CreateShortcut('${shortcutPathEscaped}')
                $Shortcut.TargetPath = '${target}'
                $Shortcut.Arguments = '${args}'
                $Shortcut.WorkingDirectory = '${workingDir}'
                $Shortcut.IconLocation = '${iconLocation},0'
                $Shortcut.Save()
            `;

            await new Promise((resolve, reject) => {
                const ps = spawn('powershell.exe', ['-NoProfile', '-Command', psScript], {
                    windowsHide: true,
                    stdio: ['pipe', 'pipe', 'pipe']
                });
                let stderr = '';
                ps.stderr.on('data', d => { stderr += String(d); });
                ps.on('close', code => {
                    if (code === 0) resolve();
                    else reject(new Error(`PowerShell exit ${code}: ${stderr}`));
                });
            });
        } else if (process.platform === 'linux') {
            const shortcutPath = path.join(desktopDir, `${launcherName}.desktop`);
            const iconValue = iconSource || path.join(__dirname, '..', '..', 'res', 'assets', 'flash.png');
            const desktopFile = `[Desktop Entry]
Type=Application
Name=${launcherName}
Exec="${process.execPath}" ${launchArgs.map(arg => `"${String(arg).replace(/"/g, '\\"')}"`).join(' ')}
Path=${path.dirname(process.execPath)}
Icon=${iconValue}
Terminal=false
Categories=Game;
`;
            await fs.writeFile(shortcutPath, desktopFile, { mode: 0o755 });
        } else if (process.platform === 'darwin') {
            const shortcutPath = path.join(desktopDir, `${launcherName}.command`);
            const commandFile = `#!/bin/sh\n"${process.execPath}" ${launchArgs.map(arg => `"${String(arg).replace(/"/g, '\\"')}"`).join(' ')}\n`;
            await fs.writeFile(shortcutPath, commandFile, { mode: 0o755 });
        }

        return {
            ok: true,
            shortcutName: launcherName,
            shortcutUrl: launcherUrl,
            iconPath: iconPath || shortcutIconPath || null
        };
    }

    ipcMain.handle('biblioteca:updateJuego', async (_, datos) => {
        const juegoId = Number(datos?.id);
        if (!Number.isInteger(juegoId)) throw new Error(`ID invalido: ${datos?.id}`);

        const has = k => Object.prototype.hasOwnProperty.call(datos || {}, k);
        const hasRuta  = has('ruta_ejecutable');
        const hasRutaSeguimiento = has('ruta_seguimiento');
        const hasPath  = has('install_path');
        const hasStage = has('install_stage');
        const hasInst  = has('instalado');

        const juegoActual = db.prepare(`SELECT * FROM juegos WHERE id = ?`).get(juegoId) || {};
        const merged = { ...juegoActual, ...(datos || {}), id: juegoId };
        if (hasRuta)  merged.ruta_ejecutable = String(datos.ruta_ejecutable || '').trim() || null;
        if (hasRutaSeguimiento) merged.ruta_seguimiento = String(datos.ruta_seguimiento || '').trim() || null;
        if (hasPath)  merged.install_path    = String(datos.install_path    || '').trim() || null;
        if (hasStage) merged.install_stage   = String(datos.install_stage   || '').trim() || null;
        if (hasInst)  merged.instalado       = Number(datos.instalado);

        const withSteam = await ensureSteamId(merged);
        const persisted = await persistGameMedia(withSteam, { keepMissing: true });
        const p = persisted;

        const result = db.prepare(`
            UPDATE juegos SET
                nombre          = COALESCE(?, nombre),
                steam_id        = COALESCE(?, steam_id),
                ruta_ejecutable = CASE WHEN ? = 1 THEN ? ELSE ruta_ejecutable END,
                ruta_seguimiento = CASE WHEN ? = 1 THEN ? ELSE ruta_seguimiento END,
                install_path    = CASE WHEN ? = 1 THEN ? ELSE install_path END,
                install_stage   = CASE WHEN ? = 1 THEN ? ELSE install_stage END,
                instalado       = CASE WHEN ? = 1 THEN ? ELSE instalado END,
                logo_url        = COALESCE(?, logo_url),
                art_url         = COALESCE(?, art_url),
                cover_url       = COALESCE(?, cover_url),
                logo_src_url    = COALESCE(?, logo_src_url),
                cover_src_url   = COALESCE(?, cover_src_url),
                art_src_url     = COALESCE(?, art_src_url)
            WHERE id = ?
        `).run(
            p.nombre || null,
            p.steam_id || null,
            hasRuta  ? 1 : 0, p.ruta_ejecutable || null,
            hasRutaSeguimiento ? 1 : 0, p.ruta_seguimiento || null,
            hasPath  ? 1 : 0, p.install_path    || null,
            hasStage ? 1 : 0, p.install_stage   || null,
            hasInst  ? 1 : 0, p.instalado       ?? null,
            p.logo_url    || null, p.art_url     || null, p.cover_url   || null,
            p.logo_src_url || null, p.cover_src_url || null, p.art_src_url || null,
            p.id
        );

        return result;
    });

    ipcMain.handle('biblioteca:createLauncherShortcut', async (_, id) => {
        const juegoId = Number(id);
        if (!Number.isInteger(juegoId)) throw new Error(`ID invalido: ${id}`);

        const juego = db.prepare(`SELECT * FROM juegos WHERE id = ? AND activo = 1`).get(juegoId);
        if (!juego) throw new Error(`Juego no encontrado: ${juegoId}`);
        if (!String(juego.ruta_ejecutable || juego.exe_path || '').trim()) {
            throw new Error('El juego no tiene un ejecutable configurado.');
        }

        return createLightningLauncherShortcut(juego);
    });

    ipcMain.handle('biblioteca:restoreJuegoMedia', async (_, id) => {
        const juegoId = Number(id);
        if (!Number.isInteger(juegoId)) throw new Error(`ID invalido: ${id}`);

        const juego = db.prepare(`SELECT * FROM juegos WHERE id = ?`).get(juegoId);
        if (!juego) return null;

        //BORRAR CARPETA DE MEDIA PARA FORZAR RE-DESCARGA DESDE TU API
        await fs.rm(makeMediaDirForGame(juego), { recursive: true, force: true });

        //INVALIDAR CACHÉ DE NEXUS
        const cacheKey = juego.steam_id
            ? `appid:${juego.steam_id}`
            : `name:${String(juego.nombre || '').trim()}`;
        nexusImageCache.delete(cacheKey);

        const base = {
            ...juego,
            logo_url:      null,
            cover_url:     null,
            art_url:       null,
            //CONSERVAR SOLO SRC_URL REMOTAS (LAS LOCALES YA NO EXISTEN)
            logo_src_url:  isHttpUrl(juego.logo_src_url)  ? juego.logo_src_url  : null,
            cover_src_url: isHttpUrl(juego.cover_src_url) ? juego.cover_src_url : null,
            art_src_url:   isHttpUrl(juego.art_src_url)   ? juego.art_src_url   : null,
        };

        const recovered = await persistGameMedia(base, { keepMissing: true });

        db.prepare(`
            UPDATE juegos SET
                logo_url      = ?, cover_url     = ?, art_url       = ?,
                logo_src_url  = ?, cover_src_url = ?, art_src_url   = ?
            WHERE id = ?
        `).run(
            recovered.logo_url      ?? null,
            recovered.cover_url     ?? null,
            recovered.art_url       ?? null,
            recovered.logo_src_url  ?? null,
            recovered.cover_src_url ?? null,
            recovered.art_src_url   ?? null,
            juegoId
        );

        return db.prepare(`SELECT * FROM juegos WHERE id = ?`).get(juegoId) || null;
    });

    ipcMain.handle('biblioteca:deleteJuego', (_, id) => {
        const juegoId = Number(id);
        if (!Number.isInteger(juegoId)) throw new Error(`ID invalido: ${id}`);
        return db.transaction(idTx => {
            db.prepare(`DELETE FROM sesiones WHERE juego_id = ?`).run(idTx);
            return db.prepare(`DELETE FROM juegos WHERE id = ?`).run(idTx);
        })(juegoId);
    });

    ipcMain.handle('biblioteca:deleteInstallFiles', async (_, id) => {
        const juegoId = Number(id);
        if (!Number.isInteger(juegoId)) throw new Error(`ID invalido: ${id}`);
        const juego = db.prepare(`SELECT install_path FROM juegos WHERE id = ?`).get(juegoId);
        const installPath = String(juego?.install_path || '').trim();
        if (!installPath) return { ok: false, reason: 'no_path' };
        const resolved = path.resolve(installPath);
        if (resolved === path.parse(resolved).root) throw new Error('Ruta de instalación inválida');
        await fs.rm(resolved, { recursive: true, force: true });
        return db.prepare(`
            UPDATE juegos SET ruta_ejecutable=NULL, install_path=NULL, install_stage=NULL, instalado=0
            WHERE id = ?
        `).run(juegoId);
    });

    ipcMain.handle('biblioteca:getJuegoPorIGDB', (_, igdbId) => {
        return db.prepare(`SELECT id FROM juegos WHERE igdb_id = ? AND activo = 1`).get(igdbId) || null;
    });

    ipcMain.handle('biblioteca:verifyDownloadPath', async (_, { path: basePath }) => {
        const targetPath = String(basePath || '').trim();
        if (!targetPath) {
            return { valid: false, error: 'i18n:ajustes.biblioteca.rutaVacia' };
        }

        try {
            //VALIDAR QUE LA RUTA BASE EXISTE Y ES UN DIRECTORIO
            const stats = await fs.stat(targetPath);
            if (!stats.isDirectory()) {
                return { valid: false, error: 'i18n:ajustes.biblioteca.noEsCarpeta' };
            }
            
            //VERIFICAR QUE EL USER TIENE PERMISOS DE ESCRITURA EN LA RUTA BASE
            const testFile = path.join(targetPath, '.pl-test-write');
            try {
                await fs.writeFile(testFile, 'test');
                await fs.unlink(testFile);
            } catch (writeErr) {
                return { valid: false, error: 'i18n:ajustes.biblioteca.sinPermisos' };
            }
            
            //LA RUTA ES VÁLIDA, LA CARPETA "PROJECT LIGHTNING GAMES" SE CREARÁ AUTOMÁTICAMENTE
            return { valid: true };
        } catch (err) {
            return { valid: false, error: 'i18n:ajustes.biblioteca.noExiste' };
        }
    });

    ipcMain.handle('biblioteca:getDownloadPath', async () => {
        //ESTA RUTA SE GUARDA EN LOCALSTORAGE DEL RENDERER, PERO SE PUEDE TENER UN VALOR POR DEFECTO AQUÍ
        return null; //EL RENDERER MANEJA LA LÓGICA DE DEFAULT
    });

    // [rework] configuration automatique (exécutables, Americas Launcher, raccourci bureau)
    ipcMain.handle('biblioteca:autoConfigurer', async (_e, { id, installPath = '', motif = 'manuel', raccourci = false } = {}) =>
        autoConfigurerJuego(id, { installPath, motif: ['installation', 'manuel'].includes(motif) ? motif : 'manuel', raccourci: raccourci === true }));
    setTimeout(() => {
        autoConfigurerJuegosInstalados().catch((e) => console.warn('[auto-exe] passage de démarrage :', e?.message || e));
    }, 6000).unref?.();

    startFuentesCacheAutoRefresh(db);
    console.log('✅ Biblioteca IPC handlers registrados');
}

// ══════════════════════════════════════════════════════════════
// [rework] CONFIGURATION AUTOMATIQUE D'UN JEU INSTALLÉ
// Détecte l'exécutable à lancer et celui à suivre (exe-detect.js), met à jour la fiche sans jamais remplacer un exe
// choisi à la main qui existe encore, prépare Americas Launcher (+ optimisation par PC) et crée le raccourci bureau.
// Les choix automatiques sont notés dans userData/exe-auto.json (pour savoir ce qui vient de l'app).
// ══════════════════════════════════════════════════════════════
const exeDetect = require('./exe-detect');
const FICHIER_EXE_AUTO = () => path.join(app.getPath('userData'), 'exe-auto.json');
function lireExeAuto() { try { return JSON.parse(require('fs').readFileSync(FICHIER_EXE_AUTO(), 'utf8')) || {}; } catch { return {}; } }
function sauverExeAuto(d) { try { require('fs').writeFileSync(FICHIER_EXE_AUTO(), JSON.stringify(d, null, 2), 'utf8'); } catch { /*ignore*/ } }

/**
 * @param {number} juegoId
 * @param {{ installPath?: string, motif?: 'installation'|'demarrage'|'manuel', raccourci?: boolean }} o
 */
async function autoConfigurerJuego(juegoId, { installPath = '', motif = 'manuel', raccourci = false } = {}) {
    const db = bibliotecaDb;
    const id = Number(juegoId);
    if (!db || !Number.isInteger(id)) return { ok: false, raison: 'db' };
    const juego = db.prepare('SELECT * FROM juegos WHERE id = ? AND activo = 1').get(id);
    if (!juego) return { ok: false, raison: 'introuvable' };
    const fsSync = require('fs');
    const estDossier = (p) => { try { return Boolean(p) && fsSync.statSync(p).isDirectory(); } catch { return false; } };
    let racine = [installPath, juego.install_path].map((p) => String(p || '').trim()).find(estDossier) || '';
    if (!racine && juego.ruta_ejecutable) {
        const d = path.dirname(String(juego.ruta_ejecutable));
        if (estDossier(d)) racine = d;
    }
    if (!racine) return { ok: false, raison: 'dossier-absent' };

    const detection = exeDetect.detecterExecutables(racine);
    // Repack pas encore installé (setup.exe à la racine) : le parcours de l'installateur garde la main.
    if (motif === 'installation' && detection.raison === 'plus-gros'
        && exeDetect.listerExecutables(racine, 1).some((x) => /^(setup|install)[^\\/]*\.exe$/i.test(x.nom))) {
        return { ok: false, raison: 'installateur-present', detection };
    }
    const registre = lireExeAuto();
    const dernier = registre[id] || {};
    const changements = exeDetect.planifierMiseAJour(juego, detection, dernier);
    const champs = [];
    const valeurs = [];
    if (changements.ruta_ejecutable) { champs.push('ruta_ejecutable = ?'); valeurs.push(changements.ruta_ejecutable); }
    if (changements.ruta_seguimiento) { champs.push('ruta_seguimiento = ?'); valeurs.push(changements.ruta_seguimiento); }
    const exeChange = champs.length > 0;
    const aUnExe = Boolean(changements.ruta_ejecutable || String(juego.ruta_ejecutable || '').trim());
    if (motif === 'installation' && aUnExe) {
        // installation terminée : la fiche passe « installée » avec son dossier
        if (String(juego.install_path || '').trim() !== racine) { champs.push('install_path = ?'); valeurs.push(racine); }
        champs.push('instalado = 1', 'install_stage = NULL');
    } else if (exeChange && !String(juego.install_path || '').trim()) { champs.push('install_path = ?'); valeurs.push(racine); }
    if (champs.length) db.prepare(`UPDATE juegos SET ${champs.join(', ')} WHERE id = ?`).run(...valeurs, id);
    if (exeChange) {
        registre[id] = {
            lancement: changements.ruta_ejecutable || dernier.lancement || '',
            suivi: changements.ruta_seguimiento || dernier.suivi || '',
            le: new Date().toISOString(),
            raison: detection.raison
        };
        sauverExeAuto(registre);
        console.log(`[auto-exe] ${juego.nombre} (${motif}) :`, changements);
        broadcastToRenderers('biblioteca:juegoActualizado', { juegoId: id });
    }
    const lancement = changements.ruta_ejecutable || String(juego.ruta_ejecutable || '').trim();

    // Americas Launcher : configuration (config.json du lanceur) + optimisation par PC. La mise à jour du lanceur
    // depuis GitHub (qui écrit dans le dossier du jeu) reste réservée à l'installation et au lancement du jeu.
    let americas = null;
    if (/americas\s*launcher\.exe$/i.test(lancement) || isGta6Game(juego)) {
        try {
            if (motif === 'installation') {
                americas = await ensureAmericasLauncherReady({ gameDir: racine, exePath: lancement, userDataDir: app.getPath('userData') });
            } else {
                const al = require('./americas-launcher');
                try { al.configureAmericasLauncher(al.findRepackRoot(lancement || racine)); } catch { /*ignore*/ }
                americas = await require('./optimisation').appliquerAmericas({ motif: motif === 'demarrage' ? 'démarrage' : 'manuel' });
            }
        } catch (e) { console.warn('[auto-exe] Americas Launcher :', e?.message || e); }
    }

    let raccourciRes = null;
    if ((motif === 'installation' || raccourci) && lancement) {
        try {
            raccourciRes = require('./desktop-shortcut').creerRaccourciBureau({ nombre: juego.nombre, ruta: lancement, dossier: racine });
            console.log(`[raccourci] ${juego.nombre} :`, raccourciRes);
        } catch (e) { raccourciRes = { ok: false, raison: String(e?.message || e) }; }
    }
    // [rework] OnlineFix du jeu, s'il existe (correspondance stricte AppID / titre), appliqué en arrière-plan
    // — réglage Paramètres › Bibliothèque « Appliquer l'OnlineFix automatiquement » (activé par défaut).
    if (motif === 'installation' && aUnExe) {
        try {
            require('./onlinefix-auto').trasInstalacion({ juego: { ...juego }, racine, exe: lancement })
                .catch((e) => console.warn('[onlinefix-auto]', juego.nombre, e?.message || e));
        } catch (e) { console.warn('[onlinefix-auto] module indisponible :', e?.message || e); }
    }
    return { ok: true, lancement, detection, changements, americas, raccourci: raccourciRes };
}

// Au démarrage : les jeux installés dont l'exécutable manque ou est faux (ou dont le suivi manque pour un lanceur connu).
async function autoConfigurerJuegosInstalados() {
    if (!bibliotecaDb) return [];
    const juegos = bibliotecaDb.prepare(
        `SELECT id FROM juegos WHERE activo = 1 AND instalado = 1 AND COALESCE(install_stage, '') <> 'installer_pending'
           AND ((install_path IS NOT NULL AND TRIM(install_path) <> '') OR (ruta_ejecutable IS NOT NULL AND TRIM(ruta_ejecutable) <> ''))`
    ).all();
    const out = [];
    for (const { id } of juegos) {
        try { out.push({ id, ...(await autoConfigurerJuego(id, { motif: 'demarrage' })) }); } catch (e) { out.push({ id, ok: false, raison: String(e?.message || e) }); }
    }
    return out;
}

// [rework] Lecture seule pour le nettoyage des restes de téléchargement (main.js).
function listarJuegosInstalados() {
    if (!bibliotecaDb) return [];
    return bibliotecaDb.prepare(
        `SELECT id, nombre, install_path, install_stage, instalado, ruta_ejecutable
           FROM juegos WHERE activo = 1 AND instalado = 1 AND install_path IS NOT NULL AND TRIM(install_path) <> ''`
    ).all();
}

module.exports = {
    listarJuegosInstalados,
    autoConfigurerJuego,   // [rework]
    registrarBibliotecaIPC,
    addFuenteFromNexus: upsertFuenteFromNexus,
    getActiveFuentes,
    launchGameById
};
