//Deshabilitar sandbox en Linux para evitar problemas con AppImage.
//La variable de entorno sí se lee a tiempo siempre.
if (process.platform === 'linux') {
  process.env.ELECTRON_DISABLE_SANDBOX = '1';
}

const path = require('path');
const fs = require('fs');
const os = require('os');
const { Readable } = require('stream');
const { Worker } = require('worker_threads');
const https = require('https');
const { createWriteStream } = require('fs');
const { spawn } = require('child_process');

if (process.platform === 'linux') {
  const privateTempDir = path.join(os.homedir(), '.cache', 'project-lightning', 'tmp');
  try {
    fs.mkdirSync(privateTempDir, { recursive: true, mode: 0o700 });
    process.env.TMPDIR = privateTempDir;
    process.env.TMP = privateTempDir;
    process.env.TEMP = privateTempDir;
  } catch (error) {
    console.warn('[Linux] No se pudo preparar el directorio temporal privado:', error.message);
  }
}

const { app, BrowserWindow, ipcMain, dialog, Notification, net, Tray, Menu } = require('electron');
const { shell } = require('electron');

//DESHABILITAR SANDBOX EN LINUX (DESPUÉS DE REQUIRE ELECTRON)
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-gpu-sandbox');
  //Clave para corregir el FATAL de /dev/shm:
  app.commandLine.appendSwitch('disable-dev-shm-usage'); 
}
const { detectDownloadProvider, downloadProviderLabel, resolvePixeldrainDirectLink, HOSTER_REFERER, isBuzzheavierCdnUrl } = require('./download-providers');

//[design] Le CDN Really Fucking Fast / Buzzheavier bride chaque connexion à
//~1 Mo/s en régime de base (mesuré : 24 connexions => 10-14 Mo/s, 192
//connexions réparties sur 8 fichiers => 140-190 Mo/s, aucun refus). Le débit
//dépend donc du nombre total de connexions : on vise ~192 en multi-parties.
const HOSTER_CONNECTION_BUDGET = 192;
const HOSTER_PARALLEL_PARTS = 8;
const HOSTER_SINGLE_FILE_SEGMENTS = 96;
const DEFAULT_SEGMENTS = 16;
//Chromium (session Electron) n'ouvre que 6 sockets par hôte : au-delà, les
//requêtes attendent et expirent.
const SESSION_SEGMENTS = 6;

function maxSegmentsForUrl(url, wanted) {
  if (isSessionOnlyHost(url)) return Math.min(wanted || SESSION_SEGMENTS, SESSION_SEGMENTS);
  let highConcurrency = false;
  try { highConcurrency = isBuzzheavierCdnUrl(url); } catch { /*ignore*/ }
  if (highConcurrency) return wanted || HOSTER_SINGLE_FILE_SEGMENTS;
  return Math.min(wanted || DEFAULT_SEGMENTS, DEFAULT_SEGMENTS);
}
const { downloadSegmented, hasSegmentCheckpoint, clearSegmentCheckpoint } = require('./downloads/managers/segmented-downloader'); // [design] téléchargement segmenté vérifié
const { chooseFastInstallBase } = require('./install-target'); // [design] gros jeu sur HDD -> SSD
const downloadProgress = require('./download-progress'); // [rework] phases, tailles réelles, volumes d'archive
const leftoverCleanup = require('./leftover-cleanup'); // [rework] décisions du nettoyage des restes (pur)
const leftoverCleanupRun = require('./leftover-cleanup-run'); // [rework] registre, 7z, journal nettoyage.log
const readyInstall = require('./ready-install'); // [rework] « Déjà téléchargé — prêt à installer »
const { resolveBuzzheavierDownload } = require('./downloads/managers/buzzheavier-manager');
const { resolveMegadbDownload } = require('./downloads/managers/megadb-manager');
const { resolveRootzDownload } = require('./downloads/managers/rootz-manager');
const { resolveCatboxDownload } = require('./downloads/managers/catbox-manager');
const { resolveAnkerGamesDownload, checkAnkerGamesDependencies } = require('./downloads/managers/ankergames-manager');
const { parseGoFileId, getGoFileDirectLink, checkGoFileContentExists, getGoFileCookieHeader, checkDownloadUrl, getAlternateCdnDownloadLinkIfAvailable } = require('./downloads/managers/gofile-manager');
const { downloadTorrent, destroyTorrentDownload, shutdownTorrentEngine, mergeTorrentCandidates, parseMagnetInfoHash } = require('./downloads/managers/torrent-manager');
const { planConvergedDownload, downloadFromConvergedSources, measureSourceThroughput, probeSourceLength, checkpointPath: convergeCheckpointPath } = require('./downloads/managers/multi-source-manager'); // [design] convergence des sources
const customDownloads = require('./custom-downloads');
const { getEffectiveNetworkStatus } = require('./network-status');
//PARTE PARA IMPORTAR LAS CLASES
const SystemService = require('../services/SystemService');
const { registrarBibliotecaIPC, addFuenteFromNexus, launchGameById, listarJuegosInstalados } = require('./biblioteca-ipc'); // [rework] + listarJuegosInstalados (nettoyage)
const installerAuto = require('./installer-auto');
const { registrarBypassIPC } = require('./bypass-ipc');
const { registrarFixesIPC } = require('./fixes-ipc');
const githubTools = require('./github-tools');
const { registrarLightningToolsIPC } = require('./lightningtools-ipc');
const { registrarEmuladoresIPC } = require('./emulators-ipc'); // [design] émulateurs + jeux rétro + manettes
let registrarImportacionIPC = () => {}; try { ({ registrarImportacionIPC } = require('./store-import-ipc')); } catch (e) { console.error('[importacion] module indisponible:', e); } // [design] import Steam/Epic/GOG, interrupteurs désactivés par défaut
const extract = require('extract-zip');

let mainWindow = null;
let tray = null;
let hidInputWorker = null;
let hidInputWorkerRestartTimer = null;
let hidInputWorkerStopping = false;
let hidControllerStatus = null;
const LIGHTNING_PROTOCOL = 'lightning';
//const NEXUS_ADD_SOURCE_API = 'https://nexus-web.vercel.app/api/get-url';
const NEXUS_ADD_SOURCE_API = 'https://nexus-links-server.vercel.app/api/get-url';
const pendingLightningUrls = [];
let appReady = false;
let rendererReady = false;

//SISTEMA DE I18N PARA EL MAIN PROCESS
let traduccionesMain = {};

function obtenerValorPorRuta(obj, ruta) {
    return ruta.split('.').reduce((o, i) => (o ? o[i] : null), obj);
}

function tMain(ruta) {
    return obtenerValorPorRuta(traduccionesMain, ruta) || ruta;
}

async function cargarIdiomaMain(lang) {
    try {
        const localeCode = String(lang || 'en').split('-')[0];
        const localePath = path.join(__dirname, '..', 'locales', `${localeCode}.json`);
        const data = fs.readFileSync(localePath, 'utf-8');
        traduccionesMain = JSON.parse(data);
        //console.log(`[i18n] Idioma cargado: ${localeCode}`);
    } catch (err) {
        console.error('[i18n] Error al cargar idioma:', err);
        //Fallback a español
        try {
            const localePath = path.join(__dirname, '..', 'locales', 'es.json');
            const data = fs.readFileSync(localePath, 'utf-8');
            traduccionesMain = JSON.parse(data);
        } catch (fallbackErr) {
            console.error('[i18n] Error al cargar fallback:', fallbackErr);
        }
    }
}

//RECONSTRUIR EL MENÚ CONTEXTUAL DEL TRAY CON LAS TRADUCCIONES ACTUALES
function rebuildTrayMenu() {
    if (!tray) return;
    
    const contextMenu = Menu.buildFromTemplate([
      {
        label: tMain('tray.open'),
        click: () => {
          //console.log('[Tray] Click en Abrir App');
          focusMainWindow();
        }
      },
      {
        label: tMain('tray.website'),
        click: () => {
          //console.log('[Tray] Click en Página Web');
          shell.openExternal('https://project-lightning-web.vercel.app/');
        }
      },
      { type: 'separator' },
      {
        label: tMain('tray.exit'),
        click: () => {
          //console.log('[Tray] Click en Salir');
          app.isQuitting = true;
          if (tray) {
            tray.destroy();
          }
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.close();
          }
          app.quit();
        }
      }
    ]);
    
    tray.setContextMenu(contextMenu);
    //console.log(`[Tray] Menú contextual actualizado con idioma: ${Object.keys(traduccionesMain).length > 0 ? 'cargado' : 'default'}`);
}

//FUNCIÓN PARA GUARDAR EL IDIOMA EN EL ARCHIVO CONFIG.JSON PERSISTENTEMENTE
function guardarIdiomaEnConfig(lang) {
    try {
        const configPath = path.join(app.getPath('userData'), 'config.json');
        let config = {};
        try {
            if (fs.existsSync(configPath)) {
                config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
            }
        } catch (e) {
            //ignorar errores de parseo
        }
        config.idioma = String(lang || 'en').split('-')[0];
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
    } catch (err) {
        console.error('[i18n] Error al guardar idioma en config:', err);
    }
}

//IPC HANDLER PARA CAMBIAR EL IDIOMA DESDE EL RENDERER
ipcMain.handle('i18n:change-language', async (_event, lang) => {
    await cargarIdiomaMain(lang);
    rebuildTrayMenu();
    //GUARDAR EL IDIOMA EN CONFIG.JSON PARA QUE PERSISTA ENTRE REINICIOS
    guardarIdiomaEnConfig(lang);
    return true;
});

async function obtenerIdiomaGuardado() {
    try {
        //INTENTAR LEER DESDE ELECTRON-STORE SI ESTÁ DISPONIBLE
        let store;
        try {
            store = require('electron-store');
        } catch (e) {
            //SI NO ESTÁ INSTALADO, USAR UN ARCHIVO JSON SIMPLE
            const configPath = path.join(app.getPath('userData'), 'config.json');
            if (fs.existsSync(configPath)) {
                const data = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
                return data.idioma || 'en';
            }
            return 'en';
        }
        
        //SI ELECTRON-STORE ESTÁ DISPONIBLE
        if (store && store.has('idioma')) {
            return store.get('idioma', 'en');
        }
        
        return 'en';
    } catch (err) {
        console.warn('[i18n] No se pudo obtener el idioma guardado:', err);
        return 'en';
    }
}

if (process.platform === 'win32') {
  app.setAppUserModelId('Project Lightning');
}

function registerLightningProtocolClient() {
  try {
    if (!app.isPackaged) {
      //EN MODO DESARROLLO, EL PROTOCOLO DEBE APUNTAR AL BINARIO DE ELECTRON CON EL DIRECTORIO DE LA APP
      const devEntry = process.argv[1] ? path.resolve(process.argv[1]) : null;
      const extraArgs = devEntry ? [devEntry] : [];
      app.setAsDefaultProtocolClient(LIGHTNING_PROTOCOL, process.execPath, extraArgs);
      return;
    }
    app.setAsDefaultProtocolClient(LIGHTNING_PROTOCOL);
  } catch (err) {
    console.warn('[protocol] No se pudo registrar lightning:', err?.message || err);
  }
}

//REGISTRAR EL PROTOCOLO LIGHTNING:// EN LINUX APPIMAGE
async function registerLightningProtocolLinux() {
  if (process.platform !== 'linux') {
    return;
  }

  try {
    //USAR EL MISMO ARCHIVO .DESKTOP QUE registrarAplicacionLinux()
    //PARA EVITAR DUPLICADOS (project-lightning.desktop vs project-lightning-v2.desktop)
    const desktopFile = path.join(os.homedir(), '.local', 'share', 'applications', 'project-lightning-v2.desktop');

    //LIMPIAR EL ARCHIVO DUPLICADO ANTIGUO SI EXISTE
    const oldDesktopFile = path.join(os.homedir(), '.local', 'share', 'applications', 'project-lightning.desktop');
    if (fs.existsSync(oldDesktopFile)) {
      try { fs.unlinkSync(oldDesktopFile); } catch (e) { /*ignore*/ }
      console.log('[protocol] Archivo duplicado project-lightning.desktop eliminado');
    }

    //DETERMINAR LA RUTA DEL EJECUTABLE:
    //- AppImage: process.env.APPIMAGE (ruta real) o process.execPath (ruta temporal)
    //- Modo desarrollo: process.execPath + directorio de la app como argumento
    let execValue;
    let extraArgs = '%U';
    if (app.isPackaged) {
      execValue = process.env.APPIMAGE || process.execPath;
    } else {
      //EN MODO DESARROLLO, ELECTRON NECESITA EL DIRECTORIO DE LA APP COMO ARGUMENTO
      const devEntry = process.argv[1] ? path.resolve(process.argv[1]) : null;
      execValue = process.execPath;
      extraArgs = devEntry ? `"${devEntry}" %U` : '%U';
    }

    //Verificar si ya está registrado correctamente
    if (fs.existsSync(desktopFile)) {
      const content = fs.readFileSync(desktopFile, 'utf-8');
      const hasMimeType = content.includes('MimeType=x-scheme-handler/lightning');
      const hasLinuxFlags = content.includes('--no-sandbox') && content.includes('--disable-dev-shm-usage');
      const hasCorrectPath = content.includes(`"${execValue}"`) && content.includes(extraArgs === '%U' ? '%U' : `"${process.argv[1] ? path.resolve(process.argv[1]) : ''}"`);
      if (hasMimeType && hasCorrectPath && hasLinuxFlags) {
        console.log('[protocol] Protocolo lightning:// ya registrado correctamente');
        return;
      }
    }

    console.log('[protocol] Registrando protocolo lightning:// en Linux...');

    //Crear el directorio si no existe
    const appsDir = path.join(os.homedir(), '.local', 'share', 'applications');
    fs.mkdirSync(appsDir, { recursive: true });

    //Crear/actualizar el archivo .desktop con la ruta REAL del ejecutable
    const desktopContent = `[Desktop Entry]
Name=Project Lightning
Comment=Project Lightning V5
Exec=env ELECTRON_DISABLE_SANDBOX=1 "${execValue}" --no-sandbox --disable-dev-shm-usage ${extraArgs}
Icon=project-lightning-v2
Type=Application
Categories=Utility;
Terminal=false
StartupNotify=true
StartupWMClass=project-lightning-v2
MimeType=x-scheme-handler/lightning;
`;

    fs.writeFileSync(desktopFile, desktopContent, { mode: 0o644 });
    console.log('[protocol] Archivo .desktop actualizado con MimeType en:', desktopFile);

    //Actualizar la base de datos de aplicaciones
    const { exec } = require('child_process');
    const util = require('util');
    const execAsync = util.promisify(exec);

    try {
      await execAsync('update-desktop-database ~/.local/share/applications/ 2>/dev/null || true');
      console.log('[protocol] Base de datos de aplicaciones actualizada');
    } catch (e) {
      console.warn('[protocol] No se pudo actualizar la base de datos:', e.message);
    }

    //Registrar el protocolo con xdg-mime usando el archivo correcto
    try {
      await execAsync('xdg-mime default project-lightning-v2.desktop x-scheme-handler/lightning 2>/dev/null || true');
      console.log('[protocol] Protocolo registrado con xdg-mime');
    } catch (e) {
      console.warn('[protocol] No se pudo registrar con xdg-mime:', e.message);
    }

    console.log('[protocol] Protocolo lightning:// registrado correctamente');
  } catch (err) {
    console.error('[protocol] Error al registrar protocolo:', err);
  }
}

function queueLightningUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  console.log('[protocol] queueLightningUrl recibida:', url);
  if (!url) return;
  pendingLightningUrls.push(url);
  console.log('[protocol] Cola pendiente:', pendingLightningUrls.length, 'URLs | appReady:', appReady);
  if (appReady) {
    void flushLightningQueue();
  }
}

function extractLightningUrlFromArgs(args = []) {
  console.log('[protocol] Buscando lightning:// en args:', JSON.stringify(args));
  const found = args.find(arg => /^lightning:\/\//i.test(String(arg || '').trim())) || null;
  if (found) console.log('[protocol] URL lightning encontrada en args:', found);
  return found;
}

function parseLightningUrl(rawUrl) {
  if (!rawUrl) return null;
  
  //1. LIMPIEZA EXTREMA: ELIMINAMOS COMILLAS, ESPACIOS Y CARACTERES NO IMPRIMIBLES
  let cleanUrl = String(rawUrl).trim().replace(/["']/g, '');
  
  //2. SI EL SISTEMA AÑADE ALGO EXTRAÑO AL FINAL, INTENTO CAPTURAR SOLO LA PARTE DEL PROTOCOLO
  //BUSCO EL FINAL DE LA CADENA LEGÍTIMA
  const match = cleanUrl.match(/(lightning:\/\/[^\s"'<>\\]+)/i);
  if (match) cleanUrl = match[1];

  console.log("[DEBUG] URL limpia para procesar:", cleanUrl);

  try {
    const parsed = new URL(cleanUrl);
    
    //VALIDO PROTOCOLO Y ACTION
    if (parsed.protocol !== 'lightning:') return null;
    
    const action = `${parsed.hostname || ''}${parsed.pathname || ''}`
      .replace(/^\/+/, '') //Quita barras al principio
      .replace(/\/+$/, '') //Quita barras al final
      .toLowerCase();
    return {
      action,
      searchParams: parsed.searchParams
    };
  } catch (e) {
    console.error("[DEBUG] Error en parser URL:", e.message);
    return null;
  }
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function processLightningUrl(rawUrl) {
  console.log('[protocol] processLightningUrl llamada con:', rawUrl);
  const parsed = parseLightningUrl(rawUrl);
  if (!parsed) {
    console.log('[protocol] parseLightningUrl devolvió null');
    throw new Error('Enlace lightning inválido.');
  }
  console.log('[protocol] Acción detectada:', parsed.action);

  if (parsed.action === 'add-source') {
    const sourceId = parsed.searchParams.get('id');
    console.log('[protocol] Añadiendo source con ID:', sourceId);
    if (!sourceId || !/^[a-zA-Z0-9_-]+$/.test(sourceId)) {
      throw new Error('Enlace lightning inválido.');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    try {
      console.log('[protocol] Consultando Nexus API:', `${NEXUS_ADD_SOURCE_API}?id=${encodeURIComponent(sourceId)}`);
      const response = await fetch(`${NEXUS_ADD_SOURCE_API}?id=${encodeURIComponent(sourceId)}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json'
        },
        signal: controller.signal
      });
      console.log('[protocol] Respuesta de Nexus API:', response.status);

      if (!response.ok) {
        throw new Error(`Nexus respondió con HTTP ${response.status}`);
      }

      const payload = await response.json().catch(() => null);
      console.log('[protocol] Payload de Nexus:', JSON.stringify(payload));
      const sourceUrl = String(payload?.url || payload?.data?.url || payload?.sourceUrl || '').trim();
      console.log('[protocol] URL de source obtenida:', sourceUrl);
      if (!sourceUrl) {
        throw new Error('Nexus no devolvió una URL válida.');
      }

      const fuente = addFuenteFromNexus({
        nexus_id: sourceId,
        nombre: payload?.nombre || payload?.name || payload?.label || payload?.data?.nombre || '',
        url: sourceUrl
      });
      console.log('[protocol] Fuente añadida a BD:', JSON.stringify(fuente));

      if (mainWindow && !mainWindow.isDestroyed()) {
        console.log('[protocol] Enviando lightning:source-added al renderer');
        mainWindow.webContents.send('lightning:source-added', fuente);
      } else {
        console.log('[protocol] mainWindow no disponible, no se pudo enviar evento');
      }
      return fuente;
    } catch (err) {
      const message = err?.name === 'AbortError'
        ? 'No se pudo conectar con Nexus a tiempo.'
        : (err?.message || 'No se pudo añadir la fuente.');
      console.log('[protocol] ERROR al añadir source:', message);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('lightning:source-error', {
          message,
          url: rawUrl
        });
      }
      throw new Error(message);
    } finally {
      clearTimeout(timeout);
    }
  }

  if (parsed.action === 'launch-game') {
    const rawId = parsed.searchParams.get('id') || parsed.searchParams.get('gameId');
    const gameId = Number(rawId);
    if (!Number.isInteger(gameId)) {
      throw new Error('Enlace lightning inválido.');
    }
    return launchGameById(gameId);
  }

  throw new Error(`Acción lightning no soportada: ${parsed.action || 'desconocida'}`);
}

async function flushLightningQueue() {
  //ESPERAR A QUE EL RENDERER ESTÉ LISTO PARA NO PERDER EVENTOS
  //(IMPORTANTE EN LINUX CUANDO LA APP SE LANZA DESDE CERO CON UN ENLACE LIGHTNING://)
  const maxWaitMs = 15000;
  const startWait = Date.now();
  while (!rendererReady && Date.now() - startWait < maxWaitMs) {
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  while (pendingLightningUrls.length > 0) {
    const rawUrl = pendingLightningUrls.shift();
    if (!rawUrl) continue;
    try {
      await processLightningUrl(rawUrl);
    } catch (err) {
      console.error('[protocol] Error procesando enlace lightning:', err?.message || err);
    }
  }
  focusMainWindow();
}

registerLightningProtocolClient();

const protocolUrlFromArgs = extractLightningUrlFromArgs(process.argv);
if (protocolUrlFromArgs) {
  queueLightningUrl(protocolUrlFromArgs);
}

function get7zFullPath() {
  let bin, dir;
  if (process.platform === 'win32') { bin = '7z.exe'; dir = 'win'; }
  else if (process.platform === 'darwin') { bin = '7zz'; dir = 'mac'; }
  else { bin = '7zz'; dir = 'linux'; }

  const prod = path.join(process.resourcesPath, 'binaries', dir, bin);
  if (fs.existsSync(prod)) return prod;

  const dev = path.join(__dirname, '..', '..', 'binaries', dir, bin);
  if (fs.existsSync(dev)) return dev;

  return null; 
}

function run7zExtraction(archivePath, destDir, password = null) {
  return new Promise((resolve, reject) => {
    const bin = get7zFullPath();
    if (!bin) return reject(new Error("No se encontró el binario de 7-Zip."));

    //-bb0: no listar cada archivo. La salida se guarda solo al final (64 KB):
    //acumular la lista completa de un juego de 200 000 archivos costaba
    //memoria y tiempo sin aportar nada.
    const args = ['x', archivePath, `-o${destDir}`, '-y', '-aoa', '-mmt=on', '-bb0', '-bso1', '-bse1'];
    if (password) args.splice(2, 0, `-p${password}`);
    console.log(`[7z] Ejecutando: ${path.basename(bin)} ${args.join(' ')}`);
    const proc = spawn(bin, args, { windowsHide: true });

    let tail = '';
    const append = (chunk) => {
      tail += chunk.toString('utf8');
      if (tail.length > 128 * 1024) tail = tail.slice(-64 * 1024);
    };
    proc.stdout?.on('data', append);
    proc.stderr?.on('data', append);

    proc.on('error', (err) => reject(new Error(`Error al iniciar 7z: ${err.message}`)));
    proc.on('close', (code) => {
      console.log(`[7z] Salida ${code} para ${path.basename(archivePath)}`);
      if (code !== 0 && code !== 1) console.error(`[7z] ${tail.trim()}`);
      if (code === 0 || code === 1) resolve();
      else reject(new Error(`7z falló con código ${code}`));
    });
  });
}

async function downloadWithProgress(url, outPath, webContents, customHeaders = {}) {
  return new Promise((resolve) => {
    const options = {
      headers: { 'User-Agent': 'request', ...customHeaders },
      timeout: 14400000 
    };

    const request = https.get(url, options, (res) => {
      if (res.statusCode === 302 || res.statusCode === 301) {
        return downloadWithProgress(res.headers.location, outPath, webContents, customHeaders).then(resolve);
      }

      if (res.statusCode !== 200) return resolve({ ok: false, size: 0 });

      const totalSize = parseInt(res.headers['content-length'], 10) || 0;
      let currentFileDownloaded = 0;
      const fileStream = createWriteStream(outPath);

      res.on('data', (chunk) => {
        currentFileDownloaded += chunk.length;
        if (webContents && !webContents.isDestroyed() && totalSize > 0) {
          const percent = Math.round((currentFileDownloaded / totalSize) * 100);
          webContents.send('fix:download-progress', Math.min(percent, 99));
        }
      });

      res.pipe(fileStream);
      fileStream.on('finish', () => resolve({ ok: true, size: currentFileDownloaded }));
      fileStream.on('error', () => resolve({ ok: false, size: 0 }));
    });

    request.on('error', () => resolve({ ok: false, size: 0 }));
  });
}

if (!app.isPackaged) {
  try {
    const electronBin = process.platform === 'win32' ? 'electron.cmd' : 'electron';
    const reloadPath = path.join(__dirname, '../../');
    const reloadElectronPath = path.join(__dirname, '../../node_modules', '.bin', electronBin);
    if (fs.existsSync(reloadPath) && fs.existsSync(reloadElectronPath)) {
      const electronReload = require('electron-reload');
      const reloadInstance = electronReload(reloadPath, {
        electron: reloadElectronPath,
        hardResetMethod: 'exit'
      });
      if (reloadInstance && typeof reloadInstance?.on === 'function') {
        reloadInstance.on('error', (err) => {
          console.warn('[dev] electron-reload warning:', err?.message || err);
        });
      }
    }
  } catch (err) {
    console.warn('[dev] electron-reload no disponible:', err?.message || err);
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
console.log('[protocol] gotSingleInstanceLock:', gotSingleInstanceLock);
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    console.log('[protocol] second-instance recibido, commandLine:', JSON.stringify(commandLine));
    const lightningUrl = extractLightningUrlFromArgs(commandLine);
    if (lightningUrl) queueLightningUrl(lightningUrl);
    try { require('./mods-manager').recibirArgs(commandLine); } catch (e) { console.warn('[mods] lien nxm ignoré:', e?.message || e); } // [design] liens nxm:// (interrupteur dans Réglages)
    
    //SI EL SEGUNDO LANZAMIENTO VIENE DE UN ACCESO DIRECTO DE JUEGO, NAVEGAR A BIBLIOTECA
    const fromGameShortcut = commandLine.some((arg) => /^lightning:\/\/launch-game/i.test(String(arg || '').trim()));
    if (fromGameShortcut && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('navigate-to-biblioteca');
    }
    
    focusMainWindow();
  });

  app.on('open-url', (event, url) => {
    console.log('[protocol] open-url recibido:', url);
    event.preventDefault();
    queueLightningUrl(url);
  });
}

ipcMain.on('fs-exists-sync', (event, p) => { 
  try {
    event.returnValue = (typeof p === 'string' && p.length > 0) ? fs.existsSync(p) : false;
  } catch {
    event.returnValue = false;
  }
});
ipcMain.on('fs-mkdir-sync', (event, p, opts) => { try { fs.mkdirSync(p, opts); event.returnValue = true; } catch (err) { event.returnValue = false; } });
ipcMain.on('fs-readdir-sync', (event, p) => { try { event.returnValue = fs.readdirSync(p); } catch (err) { event.returnValue = []; } });
ipcMain.on('fs-readfile-sync', (event, p, enc) => { try { event.returnValue = fs.readFileSync(p, enc); } catch (err) { event.returnValue = null; } });
ipcMain.on('fs-stat-sync', (event, p) => { try { event.returnValue = fs.statSync(p); } catch (err) { event.returnValue = null; } });

ipcMain.on('path-join', (event, ...parts) => { event.returnValue = path.join(...parts); });
ipcMain.on('path-parse', (event, p) => { event.returnValue = path.parse(p); });
ipcMain.on('path-basename', (event, p) => { event.returnValue = path.basename(p); });
ipcMain.on('path-extname', (event, p) => { event.returnValue = path.extname(p); });
//─────────────────────────────────────────────────────────────
//Auto-Update System (GitHub Releases)
//─────────────────────────────────────────────────────────────
ipcMain.on('get-app-version', (event) => {
    event.returnValue = app.getVersion();
});

ipcMain.on('descargar-e-instalar', (_event, data) => {
    try {
        const { url, plataforma, ext } = data || {};
        if (!url || !plataforma) {
            console.error('[AutoUpdate] Faltan datos: url o plataforma');
            return;
        }

        const tempDir = app.getPath('temp');
        let fileName;
        try {
            fileName = path.basename(new URL(url).pathname) || 'update';
        } catch (urlErr) {
            //PARA LINUX, USAR LA EXTENSIÓN PROPORCIONADA O APPIMAGE POR DEFECTO
            if (plataforma === 'linux') {
                const linuxExt = ext || 'AppImage';
                fileName = `update.${linuxExt}`;
            } else {
                fileName = 'update.' + (plataforma === 'win32' ? 'exe' : 'AppImage');
            }
        }
        const destPath = path.join(tempDir, fileName);

        console.log(`[AutoUpdate] Descargando actualización desde: ${url}`);
        console.log(`[AutoUpdate] Destino: ${destPath}`);
        console.log(`[AutoUpdate] Plataforma: ${plataforma}`);
        if (ext) {
            console.log(`[AutoUpdate] Tipo de paquete: ${ext}`);
        }

        const downloadAndInstall = (downloadUrl) => {
            let fileStream;
            try {
                fileStream = createWriteStream(destPath);
            } catch (streamErr) {
                console.error('[AutoUpdate] Error al crear stream:', streamErr.message);
                return;
            }

            const req = https.get(downloadUrl, (res) => {
                try {
                    if (res.statusCode === 301 || res.statusCode === 302) {
                        try { fileStream.close(); } catch (_e) { /* ignore */ }
                        try { fs.unlinkSync(destPath); } catch (_e) { /* ignore */ }
                        const redirectUrl = res.headers.location;
                        if (redirectUrl) {
                            return downloadAndInstall(redirectUrl);
                        }
                        return;
                    }

                    if (res.statusCode !== 200) {
                        try { fileStream.close(); } catch (_e) { /* ignore */ }
                        try { fs.unlinkSync(destPath); } catch (_e) { /* ignore */ }
                        console.error(`[AutoUpdate] Error HTTP ${res.statusCode} al descargar`);
                        return;
                    }

                    res.pipe(fileStream);

                    fileStream.on('finish', () => {
                        try {
                            fileStream.close();
                        } catch (_e) { /*ignore*/ }
                        console.log(`[AutoUpdate] Descarga completada: ${destPath}`);

                        //PEQUEÑA PAUSA PARA ASEGURAR QUE EL STREAM SE HA CERRADO DEL TODO
                        setTimeout(() => {
                            try {
                                if (plataforma === 'win32') {
                                    //Ejecutar instalador Inno Setup visible.
                                    //IMPORTANTE: usamos spawn con detached:true en lugar de exec("start ...").
                                    //En Windows, los procesos lanzados con child_process desde Electron
                                    //pertenecen al Job Object de Chromium; cuando la app se cierra
                                    //(app.quit), ese Job Object puede matar al instalador antes de que
                                    //llegue a abrirse (comportamiento intermitente según el PC).
                                    //Con detached:true el instalador sale del Job Object y sobrevive
                                    //al cierre de la app.
                                    const { spawn } = require('child_process');
                                    const installerProcess = spawn(destPath, ['/SUPPRESSMSGBOXES', '/CLOSEAPPLICATIONS'], {
                                        detached: true,
                                        stdio: 'ignore',
                                        windowsHide: false
                                    });
                                    let installerLanzado = false;
                                    installerProcess.once('spawn', () => {
                                        installerLanzado = true;
                                        console.log('[AutoUpdate] Instalador lanzado con ventana visible, cerrando app...');
                                    });
                                    installerProcess.once('error', (err) => {
                                        console.error('[AutoUpdate] Error al lanzar el instalador:', err.message);
                                    });
                                    //Desvincular el proceso hijo para que no mantenga vivo el event loop
                                    installerProcess.unref();
                                    //CERRAR LA APP DESPUÉS DE UN BREVE DELAY PARA QUE EL INSTALADOR ARRANQUE.
                                    //Solo se cierra si el proceso se ha lanzado de verdad; si el spawn falla,
                                    //se mantiene la app abierta para que el usuario pueda reintentar.
                                    setTimeout(() => {
                                        if (installerLanzado) {
                                            app.isQuitting = true;
                                            app.quit();
                                        } else {
                                            console.warn('[AutoUpdate] El instalador no llegó a lanzarse. Se mantiene la app abierta.');
                                            //Avisar al renderer para que desbloquee la UI de actualización
                                            try {
                                                sendToAll('update:error', { message: 'No se pudo lanzar el instalador' });
                                            } catch (sendErr) {
                                                //ignore
                                            }
                                        }
                                    }, 2000);
                                } else if (plataforma === 'linux') {
                                    //PARA LINUX, MANEJAR DIFERENTES TIPOS DE PAQUETES
                                    const packageExt = ext || path.extname(destPath).replace('.', '').toLowerCase();
                                    
                                    if (packageExt === 'appimage') {
                                        //APPIMAGE: DAR PERMISOS Y EJECUTAR DIRECTAMENTE
                                        try {
                                            fs.chmodSync(destPath, 0o755);
                                            console.log('[AutoUpdate] Permisos de ejecución otorgados al AppImage');
                                        } catch (chmodErr) {
                                            console.error('[AutoUpdate] Error al dar permisos:', chmodErr);
                                            return;
                                        }

                                        //INTENTAR MOVER EL APPIMAGE A DESCARGAS (SIN COPIAR)
                                        const downloadsDir = path.join(os.homedir(), 'Downloads');
                                        const finalAppImagePath = path.join(downloadsDir, path.basename(destPath));
                                        
                                        try {
                                            //SI YA EXISTE EN DESCARGAS, ELIMINARLO
                                            if (fs.existsSync(finalAppImagePath)) {
                                                fs.unlinkSync(finalAppImagePath);
                                            }
                                            //MOVER EL ARCHIVO DE /TMP A DESCARGAS (ES MÁS RÁPIDO Y EVITA ETXTBSY)
                                            fs.renameSync(destPath, finalAppImagePath);
                                            fs.chmodSync(finalAppImagePath, 0o755);
                                            console.log('[AutoUpdate] AppImage movido a:', finalAppImagePath);
                                            
                                            //RELANZAR EL NUEVO APPIMAGE DESDE DESCARGAS CON SANDBOX DESHABILITADO
                                            const newProcess = spawn(finalAppImagePath, [], {
                                                detached: true,
                                                stdio: 'ignore',
                                                env: {
                                                    ...process.env,
                                                    ELECTRON_DISABLE_SANDBOX: '1'
                                                }
                                            });
                                            newProcess.unref();
                                            console.log('[AutoUpdate] Nueva AppImage lanzada desde:', finalAppImagePath);
                                            setImmediate(() => {
                                                app.isQuitting = true;
                                                app.quit();
                                            });
                                        } catch (moveErr) {
                                            console.warn('[AutoUpdate] No se pudo mover a Descargas, ejecutando desde /tmp:', moveErr.message);
                                            //FALLBACK: EJECUTAR DESDE /TMP CON SANDBOX DESHABILITADO
                                            const newProcess = spawn(destPath, [], {
                                                detached: true,
                                                stdio: 'ignore',
                                                env: {
                                                    ...process.env,
                                                    ELECTRON_DISABLE_SANDBOX: '1'
                                                }
                                            });
                                            newProcess.unref();
                                            console.log('[AutoUpdate] Ejecutando AppImage desde /tmp');
                                            setImmediate(() => {
                                                app.isQuitting = true;
                                                app.quit();
                                            });
                                        }
                                    } else if (packageExt === 'deb' || packageExt === 'rpm') {
                                        //PARA .deb Y .rpm, ABRIR CON EL GESTOR DE PAQUETES DEL SISTEMA
                                        console.log('[AutoUpdate] Abriendo paquete con el gestor de aplicaciones del sistema...');
                                        
                                        //EN LINUX, ARBO EL ARCHIVO .deb/.rpm CON xdg-open
                                        //QUE LO ABRIRÁ CON App Center/Gnome Software/KDE Discover
                                        //DEPENCIANDO DEL ENTORNO DE ESCRITORIO
                                        shell.openPath(destPath).then((error) => {
                                            if (error) {
                                                console.error(`[AutoUpdate] Error al abrir paquete ${packageExt}:`, error);
                                            } else {
                                                console.log(`[AutoUpdate] Paquete ${packageExt} abierto con el gestor de aplicaciones`);
                                            }
                                        });
                                        
                                        //CERRAR LA APP DESPUÉS DE UN BREVE DELAY
                                        setTimeout(() => {
                                            app.isQuitting = true;
                                            app.quit();
                                        }, 1500);
                                    } else {
                                        //TIPO DESCONOCIDO, ABRIR CON EL GESTOR DE ARCHIVOS
                                        console.warn(`[AutoUpdate] Tipo de paquete desconocido: ${packageExt}`);
                                        shell.openPath(destPath);
                                        setImmediate(() => {
                                            app.isQuitting = true;
                                            app.quit();
                                        });
                                    }
                                } else {
                                    console.warn(`[AutoUpdate] Plataforma no soportada: ${plataforma}`);
                                }
                            } catch (execErr) {
                                console.error('[AutoUpdate] Error al ejecutar actualización:', execErr.message);
                            }
                        }, 500);
                    });

                    fileStream.on('error', (err) => {
                        try { fileStream.close(); } catch (_e) { /*ignore*/ }
                        try { fs.unlinkSync(destPath); } catch (_e) { /*ignore*/ }
                        console.error('[AutoUpdate] Error escribiendo archivo:', err.message);
                    });
                } catch (resErr) {
                    console.error('[AutoUpdate] Error en respuesta HTTP:', resErr.message);
                }
            });

            req.on('error', (err) => {
                try { fs.unlinkSync(destPath); } catch (_e) { /*ignore*/ }
                console.error('[AutoUpdate] Error en la descarga:', err.message);
            });

            req.setTimeout(300000, () => {
                req.destroy();
                try { fs.unlinkSync(destPath); } catch (_e) { /*ignore*/ }
                console.error('[AutoUpdate] Timeout en la descarga');
            });
        };

        downloadAndInstall(url);
    } catch (err) {
        console.error('[AutoUpdate] Error general en el manejador:', err.message);
    }
});

//─────────────────────────────────────────────────────────────
//Network connectivity check (for offline mode)
//─────────────────────────────────────────────────────────────
let lastOnlineStatus = true;
let onlineCheckInterval = null;

async function checkNetworkConnectivity() {
    try {
        const online = await getEffectiveNetworkStatus();

        if (online !== lastOnlineStatus) {
            lastOnlineStatus = online;
            sendToAll('network:status-changed', { online });
        }

        return online;
    } catch {
        if (lastOnlineStatus !== true) {
            lastOnlineStatus = true;
            sendToAll('network:status-changed', { online: true });
        }
        return true;
    }
}

ipcMain.handle('network:check', async () => {
    return checkNetworkConnectivity();
});

ipcMain.handle('network:start-monitoring', () => {
    if (onlineCheckInterval) {
        clearInterval(onlineCheckInterval);
    }
    //REVISAR INMEDIATAMENTE
    checkNetworkConnectivity();
    //DESPUES, CADA 10 SEGUNDOS
    onlineCheckInterval = setInterval(checkNetworkConnectivity, 10000);
    return true;
});

ipcMain.handle('network:stop-monitoring', () => {
    if (onlineCheckInterval) {
        clearInterval(onlineCheckInterval);
        onlineCheckInterval = null;
    }
    return true;
});

ipcMain.handle('app:getDefaultDownloadPath', async () => {
  return getDefaultDownloadBase();
});

// [rework] Espace libre du disque de téléchargement (« Espace nécessaire » avant de lancer).
ipcMain.handle('downloads:diskInfo', async (_event, payload = {}) => {
  const wanted = String(payload?.downloadPath || '').trim() || getDefaultDownloadBase();
  //Le dossier n'existe pas encore : on remonte jusqu'au premier parent existant (la racine du lecteur au pire).
  let probe = path.resolve(wanted);
  for (let i = 0; i < 32 && !fs.existsSync(probe); i += 1) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  // [rework] lecteur cible (« C: ») et parties déjà téléchargées dans le dossier du jeu (reprise)
  const drive = process.platform === 'win32' ? path.parse(path.resolve(wanted)).root.replace(/[\\/]+$/, '') : path.parse(path.resolve(wanted)).root;
  let alreadyBytes = 0;
  let extractedBytes = 0; // [rework] repack déjà décompressé à côté (setup.exe, fg-*.bin, MD5\)
  const gameName = String(payload?.gameName || '').trim();
  if (gameName) {
    try {
      const gameDir = path.join(wanted, safeGameFolderName(gameName));
      const entries = await leftoverCleanupRun.listGameDir(gameDir, 2);
      const repacks = readyInstall.findRepacks(entries, gameDir);
      const dansRepack = new Set(repacks.map((r) => path.resolve(r.dir).toLowerCase()));
      extractedBytes = repacks.reduce((s, r) => s + r.bytes, 0);
      const profondeurUn = (p) => path.resolve(path.dirname(path.dirname(p))).toLowerCase() === path.resolve(gameDir).toLowerCase()
        || path.resolve(path.dirname(p)).toLowerCase() === path.resolve(gameDir).toLowerCase();
      for (const e of entries) {
        if (e.isDir || !profondeurUn(e.path) || !leftoverCleanup.isDownloadLeftoverName(path.basename(e.path))) continue;
        //fg-*.bin d'un repack décompressé : déjà compté dans extractedBytes.
        if (/^fg-.*\.bin$/i.test(path.basename(e.path)) && dansRepack.has(path.resolve(path.dirname(e.path)).toLowerCase())) continue;
        alreadyBytes += e.size;
      }
    } catch { /*dossier absent : rien de téléchargé*/ }
  }
  try {
    const st = await fs.promises.statfs(probe);
    const freeBytes = Number(st.bavail) * Number(st.bsize);
    return { ok: true, path: wanted, drive, alreadyBytes, extractedBytes, freeBytes: Number.isFinite(freeBytes) ? freeBytes : null };
  } catch (error) {
    return { ok: false, path: wanted, drive, alreadyBytes, extractedBytes, freeBytes: null, error: String(error?.message || error) };
  }
});

ipcMain.handle('app:getPlatform', async () => {
  return process.platform;
});

ipcMain.handle('app:openExternal', async (_event, url) => {
  const target = String(url || '').trim();
  if (!/^https?:\/\//i.test(target)) {
    throw new Error('URL inválida');
  }
  await shell.openExternal(target);
  return true;
});

//EL RENDERER NOTIFICA AL MAIN PROCESS CUANDO ESTÁ LISTO PARA RECIBIR EVENTOS
ipcMain.handle('renderer:ready', () => {
  rendererReady = true;
  return true;
});

function createWindow() {
  //DETECTAR SI SE LANZÓ CON UN ENLACE LIGHTNING://LAUNCH-GAME
  const lightningArg = extractLightningUrlFromArgs(process.argv);
  const parsedLaunchUrl = lightningArg ? parseLightningUrl(lightningArg) : null;
  const gameShortcut = parsedLaunchUrl?.action === 'launch-game' ? parsedLaunchUrl : null;
  const fromGameShortcut = Boolean(gameShortcut);
  const launchGameId = gameShortcut
    ? gameShortcut.searchParams.get('id') || gameShortcut.searchParams.get('gameId') || null
    : null;

  //DETERMINAR LA RUTA DEL ICONO SEGÚN SI ESTÁ EMPAQUETADO O EN DESARROLLO
  let iconPath;
  if (app.isPackaged) {
    //EN LA APPIMAGE, INTENTAR OBTENER EL ICONO DE LA APLICACIÓN
    try {
      const appIcon = app.getFileIcon();
      if (!appIcon.isEmpty()) {
        //GUARDAR EL ICONO TEMPORALMENTE PARA USARLO EN LA VENTANA
        const tempIconPath = path.join(os.tmpdir(), 'project-lightning-icon.png');
        fs.writeFileSync(tempIconPath, appIcon.toPNG());
        iconPath = tempIconPath;
      } else {
        //USAR .ICO EN WINDOWS, .PNG EN LINUX
        iconPath = path.join(__dirname, '..', '..', 'src', 'res', 'assets', 
          process.platform === 'win32' ? 'icon.ico' : 'flash.png');
      }
    } catch (err) {
      iconPath = path.join(__dirname, '..', '..', 'src', 'res', 'assets', 
        process.platform === 'win32' ? 'icon.ico' : 'flash.png');
    }
  } else {
    iconPath = path.join(__dirname, '..', '..', 'src', 'res', 'assets', 
      process.platform === 'win32' ? 'icon.ico' : 'flash.png');
  }

  //CAMBIO 'const win' POR 'mainwindow' PARA QUE COINCIDA CON LO DE ABAJO
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 1280,
    minHeight: 720,
    titleBarStyle: 'hidden', 
    icon: iconPath,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
      webSecurity: false,
      additionalArguments: [`--from-game-shortcut=${fromGameShortcut}`, `--launch-game-id=${launchGameId ?? ""}`]
    }
  });

  //AHORA 'mainwindow' YA EXISTE Y NO DARÁ ERROR
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.includes('instant-gaming.com')) {
      shell.openExternal(url); 
      return { action: 'deny' }; 
    }
    return { action: 'allow' };
  });

  //DESHABILITAR DEVTOOLS EN PRODUCCIÓN
  if (app.isPackaged) {
    //DESHABILITAR DEVTOOLS COMPLETAMENTE
    mainWindow.webContents.on('devtools-opened', () => {
      mainWindow.webContents.closeDevTools();
    });
    
    //PREVENIR ATAJOS DE TECLADO PARA DEVTOOL
    mainWindow.webContents.on('before-input-event', (event, input) => {
      //F12
      if (input.key === 'F12') {
        event.preventDefault();
        return;
      }
      //Ctrl+Shift+I (Windows/Linux)
      if (input.control && input.shift && input.key.toLowerCase() === 'i') {
        event.preventDefault();
        return;
      }
      //Ctrl+Shift+C (Windows/Linux)
      if (input.control && input.shift && input.key.toLowerCase() === 'c') {
        event.preventDefault();
        return;
      }
      //Cmd+Option+I (macOS)
      if (input.meta && input.alt && input.key.toLowerCase() === 'i') {
        event.preventDefault();
        return;
      }
    });
    
    //DESHABILITAR MENÚ CONTEXTUAL EN EL RENDERERS
    mainWindow.webContents.on('context-menu', (event, params) => {
      event.preventDefault();
    });
  }

  const rutaFinal = path.join(__dirname, '../renderer/window/index.html');
  console.log("Intentando abrir:", rutaFinal);
  mainWindow.loadFile(rutaFinal);
  mainWindow.webContents.on('did-finish-load', () => {
    if (hidControllerStatus && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('mando-nativo-status', hidControllerStatus);
    }
  });

  //INTERCEPTAR EL CIERRE DE LA VENTANA PARA MINIMIZAR A LA BANDEJA DEL SISTEMA
  mainWindow.on('close', (event) => {
    //En Linux y macOS, el botón X debe cerrar completamente la app
    //porque no hay sistema de bandeja de iconos en el escritorio estándar.
    //En Windows, se minimiza a la bandeja del sistema.
    const minimizeToTray = process.platform === 'win32';
    
    if (!app.isQuitting && minimizeToTray && mainWindow && !mainWindow.isDestroyed()) {
      event.preventDefault();
      mainWindow.hide();
      
      /*OCULTAR EL CARTEL DE NOTIFICACION POR ORDEN DE LOS USUARIOS
      if (Notification.isSupported()) {
        try {
          const iconPath = path.join(__dirname, '..', '..', 'src', 'res', 'assets', 'icon.ico');
          const icon = require('electron').nativeImage.createFromPath(iconPath);
          const notification = new Notification({
            title: 'Project Lightning',
            body: tMain('tray.app-running'),
            icon: icon.isEmpty() ? undefined : icon,
            silent: true,
            appUserModelId: 'Project Lightning'
          });
          notification.show();
        } catch (notifErr) {
          console.warn('No se pudo mostrar la notificación:', notifErr);
        }
      }
      */
      return;
    }
    
    //EN LINUX/MACOS, CERRAR COMPLETAMENTE:
    //SI NO SE HA MARCADO APP.ISQUITTING (POR EJEMPLO, DESDE EL MENÚ DEL TRAY),
    //MARCARLO AHORA PARA QUE LA APP SE CIERRE REALMENTE.
    if (!app.isQuitting) {
      app.isQuitting = true;
    }
  });
}

function createTray() {
  try {
    //USAR .ICO EN WINDOWS PARA MEJOR CALIDAD EN ICONOS PEQUEÑOS, .PNG EN LINUX
    let iconPath = path.join(__dirname, '..', '..', 'src', 'res', 'assets', 
      process.platform === 'win32' ? 'icon.ico' : 'flash.png');
    //console.log('[Tray] Intentando crear tray con icono:', iconPath);
    
    //VERIFICAR QUE EL ARCHIVO EXISTE
    if (!fs.existsSync(iconPath)) {
      console.error('[Tray] ERROR: El archivo de icono no existe:', iconPath);
      return;
    }
    
    //console.log('[Tray] Archivo de icono encontrado, creando Tray...');
    tray = new Tray(iconPath);
    //console.log('[Tray] Tray creado exitosamente');
    
    //USAR TRADUCCIONES PARA EL MENÚ CONTEXTUAL
    const contextMenu = Menu.buildFromTemplate([
      {
        label: tMain('tray.open'),
        click: () => {
          //console.log('[Tray] Click en Abrir App');
          focusMainWindow();
        }
      },
      {
        label: tMain('tray.website'),
        click: () => {
          //console.log('[Tray] Click en Página Web');
          shell.openExternal('https://project-lightning-web.vercel.app/');
        }
      },
      { type: 'separator' },
      {
        label: tMain('tray.exit'),
        click: () => {
          //console.log('[Tray] Click en Salir');
          app.isQuitting = true;
          if (tray) {
            tray.destroy();
          }
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.close();
          }
          app.quit();
        }
      }
    ]);
    
    tray.setToolTip('Project Lightning Reworked');
    tray.setContextMenu(contextMenu);
    //console.log('[Tray] Menú contextual configurado con traducciones');
    
    //AL HACER CLIC EN EL ICONO DEL TRAY, MOSTRAR/OCULTAR LA VENTANA
    tray.on('click', () => {
      //console.log('[Tray] Click en icono del tray');
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isVisible()) {
          mainWindow.hide();
        } else {
          focusMainWindow();
        }
      }
    });
    
    //ESCUCHAR EVENTO DE ERROR DEL TRAY
    tray.on('error', (err) => {
      console.error('[Tray] Error en el tray:', err);
    });
    
    //console.log('[Tray] Icono de bandeja del sistema creado correctamente');
    //console.log('[Tray] IMPORTANTE: Si no ves el icono, revisa la bandeja del sistema (iconos ocultos)');
  } catch (err) {
    //console.error('[Tray] Error al crear el tray:', err);
  }
}

const AllServices = require('../services/index');


const DOWNLOAD_DIR_NAME = 'Project Lightning Games';

/**
 * Devuelve la ruta base por defecto para las descargas, según la plataforma.
 * Windows: C:\Project Lightning Games
 * Linux:   ~/Downloads/Project Lightning Games
 * macOS:   ~/Downloads/Project Lightning Games
 */
function getDefaultDownloadBase() {
  if (process.platform === 'win32') {
    return `C:\\${DOWNLOAD_DIR_NAME}`;
  }
  //Linux / macOS
  let baseDir = null;
  try { baseDir = app.getPath('downloads'); } catch { /*ignore*/ }
  try { baseDir = baseDir || app.getPath('home'); } catch { /*ignore*/ }
  baseDir = baseDir || process.cwd();
  return path.join(baseDir, DOWNLOAD_DIR_NAME);
}

function getDownloadDir(gameName) {
  const safeName = safeGameFolderName(gameName);
  const baseDir = getDefaultDownloadBase();
  return safeName
    ? path.join(baseDir, safeName)
    : baseDir;
}
let activeDownload = null;
const downloadQueue = [];
const completedDownloads = [];
const validationCache = new Map();
let lastAbortReason = null;

const MAX_CANDIDATES = 60;
const MAX_SCAN_DEPTH = 4;
const INSTALLER_KEYWORDS = [
  'setup',
  'uninstall',
  'redist',
  'vcredist',
  'directx',
  'dx',
  'dotnet',
  'netfx',
  'vc',
  'prereq',
  'prerequisite',
  'verify',
  'quicksfv',
  'md5',
  'crc',
  'sfv',
  'fciv'
];
const SKIP_DIR_KEYWORDS = [
  '_commonredist',
  'commonredist',
  'redist',
  'directx',
  'dotnet',
  'vcredist',
  'vc',
  'prereq',
  'prerequisite',
  'docs'
];

function getLaunchExtensions() {
  if (process.platform === 'win32') {
    return ['.exe', '.bat'];
  }
  if (process.platform === 'darwin') {
    return ['.app'];
  }
  //LINUX: ADEMÁS DE NATIVOS, SOPORTA JUEGOS WINDOWS SI EL USUARIO USA WINE
  return ['.appimage', '.sh', '.bin', '.run', '.deb', '.exe'];
}

async function isExecutableFile(filePath) {
  try {
    await fs.promises.access(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function collectLaunchCandidates(rootDir) {
  const results = [];
  const exts = getLaunchExtensions();

  const isInstallerName = (value) => {
    const lower = String(value || '').toLowerCase();
    return INSTALLER_KEYWORDS.some(k => lower.includes(k));
  };

  async function walk(dir, depth) {
    if (depth > MAX_SCAN_DEPTH || results.length >= MAX_CANDIDATES) return;
    let entries = [];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (results.length >= MAX_CANDIDATES) break;
      const name = entry.name;
      if (!name || name.startsWith('.')) continue;
      if (name === '__MACOSX') continue;
      if (SKIP_DIR_KEYWORDS.some(k => name.toLowerCase().includes(k))) continue;
      const fullPath = path.join(dir, name);

      if (entry.isDirectory()) {
        const lower = name.toLowerCase();
        if (process.platform === 'darwin' && lower.endsWith('.app')) {
          if (!isInstallerName(name)) {
            results.push({ path: fullPath, name, type: 'app', isInstaller: false });
          } else {
            results.push({ path: fullPath, name, type: 'app', isInstaller: true });
          }
          continue;
        }
        await walk(fullPath, depth + 1);
        continue;
      }

      if (entry.isFile()) {
        const ext = path.extname(name).toLowerCase();
        if (exts.includes(ext)) {
          results.push({ path: fullPath, name, type: ext.replace('.', ''), isInstaller: isInstallerName(name) });
          continue;
        }
        if (process.platform !== 'win32' && ext === '') {
          if (await isExecutableFile(fullPath)) {
            results.push({ path: fullPath, name, type: 'bin', isInstaller: isInstallerName(name) });
          }
        }
      }
    }
  }

  await walk(rootDir, 0);
  return results;
}

function splitLaunchCandidates(candidates = []) {
  const installers = [];
  const launchers = [];

  const getInstallerPriority = (candidate) => {
    const lower = String(candidate?.name || '').toLowerCase();
    if (lower === 'setup.exe' || lower === 'setup.app' || lower === 'setup') return 0;
    if (lower.includes('setup')) return 1;
    if (lower.includes('install')) return 2;
    if (lower.includes('verify')) return 10;
    return 5;
  };

  for (const candidate of candidates) {
    if (!candidate) continue;
    if (candidate.isInstaller) installers.push(candidate);
    else launchers.push(candidate);
  }

  installers.sort((a, b) => {
    const diff = getInstallerPriority(a) - getInstallerPriority(b);
    if (diff !== 0) return diff;
    return String(a?.name || '').localeCompare(String(b?.name || ''));
  });

  return { installers, launchers };
}

// ─────────────────────────────────────────────────────────────
// Installateur automatique : lance setup.exe puis clique « Continuer »
// ─────────────────────────────────────────────────────────────
function autoInstaladorActivo() {
  if (process.platform !== 'win32') return false;
  try {
    return leerDeConfig('instaladorAuto', true) !== false;
  } catch {
    return true;
  }
}

function destinoBaseConfig() {
  try {
    const guardado = leerDeConfig('instaladorDestino', '');
    if (guardado && String(guardado).trim()) return String(guardado).trim();
  } catch {
    // ignore
  }
  return installerAuto.destinoBasePorDefecto();
}

function arrancarClicsAuto(lanzado, meta = {}) {
  if (!lanzado) return null;
  if (!lanzado.pid && !lanzado.needsElevation) return null;
  const elevado = lanzado.needsElevation === true;
  return installerAuto.iniciarClics({
    pid: lanzado.pid || 0,
    ruta: lanzado.ruta,
    padrePid: process.pid,
    timeoutSegundos: 6 * 3600, // [design] un gros repack (GTA VI) installe en 1 à 2,5 h
    destino: meta.destino || '',
    elevado,
    ejecutar: elevado ? lanzado.ruta : '',
    onEvento: (ev) => {
      const base = { gameId: meta.gameId ?? null, installPath: meta.installPath || '', destino: meta.destino || '' };
      if (ev.tipo === 'clic') {
        sendToAll('instalador:estado', { ...base, estado: 'clic', clics: ev.clics, detalle: ev.boton || '', ventana: ev.ventana || '' });
      } else if (ev.tipo === 'touche') {
        sendToAll('instalador:estado', { ...base, estado: 'touche', clics: ev.clics, detalle: '', ventana: ev.ventana || '' });
      } else if (ev.tipo === 'dossier') {
        sendToAll('instalador:estado', { ...base, estado: 'dossier', clics: ev.clics, detalle: ev.ruta || '', ventana: ev.ventana || '' });
      } else if (ev.tipo === 'ram') {
        sendToAll('instalador:estado', { ...base, estado: 'ram', clics: ev.clics, detalle: String(ev.gb || ''), limite: ev.limite === true, ventana: '' });
      } else if (ev.tipo === 'elevacion') {
        sendToAll('instalador:estado', { ...base, estado: 'elevacion', clics: 0, detalle: '', ventana: '' });
      } else if (ev.tipo === 'fin') {
        if (ev.ok && (meta.destino || meta.installPath)) {
          try {
            const { ensureAmericasLauncherReady } = require('./americas-launcher');
            ensureAmericasLauncherReady({
              gameDir: meta.destino || meta.installPath,
              userDataDir: app.getPath('userData')
            }).catch(() => undefined);
          } catch { /*ignore*/ }
          // [rework] exécutables détectés, fiche mise à jour, raccourci bureau
          if (meta.gameId != null && meta.destino) {
            try {
              require('./biblioteca-ipc').autoConfigurerJuego(meta.gameId, { installPath: meta.destino, motif: 'installation' })
                .then((r) => console.log('[auto-exe] fin d\'installation :', r?.lancement || r?.raison))
                .catch((e) => console.warn('[auto-exe] fin d\'installation :', e?.message || e));
            } catch { /*ignore*/ }
          }
        }
        // [rework] registre : fin de l'installation automatique (le nettoyage ne touche au repack
        // qu'après une installation réussie AILLEURS que dans son dossier).
        if (meta.downloadId != null && meta.setupPath) {
          try {
            leftoverCleanupRun.upsertRecord(app.getPath('userData'), {
              id: meta.downloadId,
              installer: { setupPath: meta.setupPath, destino: meta.destino || '', finished: ev.ok === true, at: new Date().toISOString() }
            });
          } catch (error) { console.warn('[nettoyage] registre non mis à jour :', error?.message || error); }
        }
        // [rework] la ligne de file passe de « Installation » à « Terminé » ; la fenêtre aussi,
        // sauf si un autre téléchargement l'occupe déjà.
        if (meta.downloadId != null) {
          const entry = completedDownloads.find((d) => d.id === meta.downloadId);
          if (entry && entry.status === 'installing') entry.status = 'done';
          if (!activeDownload) {
            sendToAll('downloads:progress', { id: meta.downloadId, status: 'done', installed: ev.ok === true, installStopped: ev.ok !== true });
          }
          sendQueueUpdate();
        }
        sendToAll('instalador:estado', {
          ...base,
          estado: ev.ok ? 'fin' : 'detenido',
          clics: ev.clics || 0,
          detalle: ev.ok ? String(ev.segundos || '') : (ev.razon || ''),
          ventana: ''
        });
      }
    }
  });
}

async function scanInstallFolder(folderPath) {
  const root = String(folderPath || '').trim();
  if (!root) throw new Error('Ruta de instalación inválida');

  const stat = await fs.promises.stat(root);
  if (!stat.isDirectory()) {
    throw new Error('La ruta seleccionada no es una carpeta');
  }

  const candidates = await collectLaunchCandidates(root);
  const { installers, launchers } = splitLaunchCandidates(candidates);
  return { installPath: root, candidates, installers, launchers };
}

function runExtractWorker(archivePath, destDir, ext, { password = null, onProgress = null } = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'extract-worker.js'), {
      workerData: { archivePath, destDir, ext, password }
    });
    let settled = false;
    worker.on('message', (msg) => {
      if (msg && (msg.type === 'progress' || msg.type === 'phase')) {
        try { onProgress?.(msg); } catch { /* la UI no debe romper la extracción */ }
        return;
      }
      settled = true;
      resolve(msg);
    });
    worker.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    worker.on('exit', (code) => {
      if (!settled && code !== 0) {
        reject(new Error(`extract-worker exit ${code}`));
      }
    });
  });
}

function normalizeKey(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isOnlineFixRepairDirName(name) {
  return normalizeKey(name).includes('fixrepair');
}

async function readDirEntries(dir) {
  try {
    return await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function resolveSingleTopFolder(rootDir) {
  const entries = await readDirEntries(rootDir);
  const visible = entries.filter(e => e?.name && !e.name.startsWith('.'));
  const dirs = visible.filter(e => e.isDirectory());
  const files = visible.filter(e => e.isFile());
  if (dirs.length === 1 && files.length === 0) {
    return path.join(rootDir, dirs[0].name);
  }
  return rootDir;
}

async function findFixRepairDir(rootDir) {
  const entries = await readDirEntries(rootDir);
  const match = entries.find(e => e.isDirectory() && isOnlineFixRepairDirName(e.name));
  return match ? path.join(rootDir, match.name) : null;
}

async function listArchiveFilesInDir(dir) {
  const entries = await readDirEntries(dir);
  return entries
    .filter(e => e.isFile() && /\.(rar|7z|zip|001)$/i.test(e.name || ''))
    .map(e => path.join(dir, e.name));
}

async function pickPreferredArchiveFile(paths) {
  const list = Array.isArray(paths) ? paths.filter(Boolean) : [];
  if (list.length === 0) return null;

  const base = (p) => path.basename(p);
  const part1 = list.filter(p => /\.part0*1\.rar$/i.test(base(p)));
  const split001 = list.filter(p => /\.(7z|zip)\.001$/i.test(base(p)) || /\.001$/i.test(base(p)));
  const candidates = part1.length ? part1 : (split001.length ? split001 : list);

  const withSizes = await Promise.all(candidates.map(async (p) => {
    try {
      const stat = await fs.promises.stat(p);
      return { path: p, size: stat?.isFile() ? stat.size : 0 };
    } catch {
      return { path: p, size: 0 };
    }
  }));

  withSizes.sort((a, b) => (b.size - a.size));
  return withSizes[0]?.path || candidates[0] || null;
}

async function listArchivesNearby(rootDir) {
  const root = String(rootDir || '').trim();
  if (!root) return [];
  const direct = await listArchiveFilesInDir(root);
  if (direct.length > 0) return direct;

  //ALGUNOS TORRENTS CONTIENEN ARCHIVOS ANIDADOS A UN NIVEL DE PROFUNDIDAD DE CARPETA
  const entries = await readDirEntries(root);
  const subdirs = entries
    .filter(e => e.isDirectory() && e?.name && !e.name.startsWith('.'))
    .filter(e => !isOnlineFixRepairDirName(e.name))
    .slice(0, 6);

  const nested = [];
  for (const dirent of subdirs) {
    const sub = path.join(root, dirent.name);
    const files = await listArchiveFilesInDir(sub);
    nested.push(...files);
    if (nested.length >= 12) break;
  }
  return nested;
}

async function copyDirContents(srcDir, destDir) {
  await fs.promises.mkdir(destDir, { recursive: true });
  const entries = await readDirEntries(srcDir);

  for (const entry of entries) {
    if (!entry?.name) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (typeof fs.promises.cp === 'function') {
      await fs.promises.cp(srcPath, destPath, { recursive: true, force: true });
      continue;
    }

    if (entry.isDirectory()) {
      await copyDirContents(srcPath, destPath);
      continue;
    }
    if (entry.isFile()) {
      await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
      await fs.promises.copyFile(srcPath, destPath);
    }
  }
}

async function dirHasFiles(dir) {
  try {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile()) return true;
      if (entry.isDirectory()) {
        const has = await dirHasFiles(path.join(dir, entry.name));
        if (has) return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

function getAnySender() {
  const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed());
  return win?.webContents;
}

//[correctif pause] Une fois en pause/arrêt, les progrès tardifs (sockets qui se
//ferment, minuteurs) ne doivent pas repasser l'interface en « téléchargement ».
function isStaleDownloadProgress(channel, payload) {
  if (channel !== 'downloads:progress' || !payload) return false;
  const item = activeDownload;
  if (!item || item.id !== payload.id || !item.abortReason) return false;
  return !payload.status || payload.status === 'downloading' || payload.status === 'resolving' || payload.status === 'searching';
}

//[correctif pause] Erreur d'annulation si une pause/un arrêt est demandé.
function itemAbortError(item) {
  const error = new Error(item?.abortReason || 'aborted');
  error.name = 'AbortError';
  return error;
}
function throwIfItemAborted(item) {
  if (item?.abortReason || item?.controller?.signal?.aborted) throw itemAbortError(item);
}
//Attente interrompue par la pause : une résolution lente (navigateur headless,
//page de repack) ne retient plus le téléchargement en vie.
function raceItemAbort(item, promise, signal = item?.controller?.signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    Promise.resolve(promise).catch(() => undefined);
    return Promise.reject(itemAbortError(item));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(itemAbortError(item));
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then((value) => {
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    }, (error) => {
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
  });
}

function sendToAll(channel, payload) {
  if (isStaleDownloadProgress(channel, payload)) return;
  BrowserWindow.getAllWindows().forEach(win => {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  });
}

function sendQueueUpdate() {
  const items = [];
  if (activeDownload) {
    items.push({
      id: activeDownload.id,
      title: activeDownload.title,
      //[correctif pause] un statut réécrit en retard ne masque pas la pause
      status: activeDownload.abortReason === 'paused' ? 'paused' : (activeDownload.status || 'downloading'),
      received: activeDownload.received || 0,
      total: activeDownload.total || 0
    });
  }
  else if (installationLocale) items.push({ id: installationLocale.id, title: installationLocale.title, status: installationLocale.status || 'verifying', received: 0, total: 0 }); // [rework]
  downloadQueue.forEach(item => items.push({ ...item }));
  completedDownloads.forEach(item => items.push({ ...item }));
  sendToAll('downloads:queue', { items });
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function safeFileName(name) {
  return String(name || 'download')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180) || 'download';
}

function safeGameFolderName(name) {
  // Windows elimina puntos y espacios al final de cada componente de ruta.
  // Quitarlos aquí mantiene coherentes la carpeta de descarga y la extracción.
  const value = String(name || '').trim();
  if (!value) return '';
  return safeFileName(value).replace(/[. ]+$/g, '') || 'download';
}

function parseFileNameFromDisposition(headerValue) {
  if (!headerValue) return null;
  const match = /filename\\*?=(?:UTF-8'')?\"?([^\";]+)\"?/i.exec(headerValue);
  return match ? decodeURIComponent(match[1]) : null;
}

function getExtensionFromUrl(url) {
  try {
    const u = new URL(url);
    const base = path.basename(u.pathname);
    const ext = path.extname(base);
    return ext || '';
  } catch (_err) {
    return '';
  }
}

function getExtensionFromContentType(contentType) {
  if (!contentType) return '';
  const type = String(contentType).split(';')[0].trim().toLowerCase();
  const map = {
    'application/zip': '.zip',
    'application/x-zip-compressed': '.zip',
    'application/x-rar-compressed': '.rar',
    'application/vnd.rar': '.rar',
    'application/x-7z-compressed': '.7z',
    'application/gzip': '.gz',
    'application/x-tar': '.tar',
    'application/octet-stream': '',
    'application/x-iso9660-image': '.iso'
  };
  return map[type] || '';
}

function parseContentRange(headerValue) {
  if (!headerValue) return null;
  const match = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(headerValue);
  if (!match) return null;
  return {
    start: Number(match[1]),
    end: Number(match[2]),
    total: match[3] === '*' ? 0 : Number(match[3])
  };
}

async function inferArchiveExtension(filePath) {
  try {
    const fd = await fs.promises.open(filePath, 'r');
    const header = Buffer.alloc(8);
    await fd.read(header, 0, 8, 0);
    await fd.close();

    if (header[0] === 0x50 && header[1] === 0x4b) {
      return '.zip';
    }

    if (
      header[0] === 0x52 &&
      header[1] === 0x61 &&
      header[2] === 0x72 &&
      header[3] === 0x21 &&
      header[4] === 0x1a &&
      header[5] === 0x07 &&
      (header[6] === 0x00 || header[6] === 0x01)
    ) {
      return '.rar';
    }

    if (
      header[0] === 0x37 &&
      header[1] === 0x7a &&
      header[2] === 0xbc &&
      header[3] === 0xaf &&
      header[4] === 0x27 &&
      header[5] === 0x1c
    ) {
      return '.7z';
    }
  } catch {
    return '';
  }

  return '';
}

// ═══════════════════════════════════════════════════════════════
// [design] CONVERGENCE DES SOURCES
// Un même fichier est souvent publié sur plusieurs sources/hébergeurs.
// On résout chaque lien vers son fichier direct, on vérifie que tous servent
// bien le même fichier (taille + empreintes d'échantillons), puis on télécharge
// des tranches en parallèle depuis chacun d'eux : les débits s'additionnent
// (×3, ×4…) au lieu d'être bridés par une seule connexion.
// ═══════════════════════════════════════════════════════════════
const CONVERGED_SOURCE_LIMIT = 8;
const CONVERGED_RESOLVE_BUDGET_MS = 35000;

/**
 * [design] Lien HTTP direct (miroir officiel, CDN, LAN…). Un http(s) qui n'est
 * ni un lien GoFile ni un hébergeur connu est téléchargé tel quel, sans
 * résolution de fournisseur. Permet aussi de tester la convergence sur des
 * miroirs légitimes (jeux libres).
 */
function resolveProviderForUrl(url) {
  const value = String(url || '').trim();
  const detected = detectDownloadProvider(value);
  if (detected === 'gofile' && /^https?:\/\//i.test(value) && !parseGoFileId(value)) return 'direct';
  return detected;
}

/**
 * Vérifie qu'une URL « directe » sert bien un fichier.
 * Un hébergeur peut répondre 200 avec une page HTML (Cloudflare, page de
 * téléchargement, redirection vers l'accueil du site) : sans ce contrôle, le
 * fichier enregistré faisait quelques kilo-octets et l'extraction échouait.
 */
async function probeDirectFile(url, requestHeaders = {}, { timeoutMs = 12000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  //Une sonde sur un hôte derrière Cloudflare doit passer par la session
  //Electron : `fetch` de Node y reçoit un 403 qui ferait rejeter un bon lien.
  const sessionOnly = isSessionOnlyHost(url);
  const probeHeaders = {
    ...requestHeaders,
    Range: 'bytes=0-0',
    'Accept-Encoding': 'identity'
  };
  if (sessionOnly) {
    for (const key of Object.keys(probeHeaders)) {
      if (key.toLowerCase() === 'referer') delete probeHeaders[key];
    }
    probeHeaders.Referer = HOSTER_REFERER;
  }
  const performProbeFetch = sessionOnly ? sessionFetch : (target, options) => fetch(target, options);
  try {
    const response = await performProbeFetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: probeHeaders
    });
    try { await response.body?.cancel?.(); } catch { /*ignore*/ }
    if (!response.ok && response.status !== 206) {
      return { ok: false, reason: `HTTP ${response.status}` };
    }
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    const disposition = String(response.headers.get('content-disposition') || '').toLowerCase();
    const finalUrl = response.url || url;
    let finalHost = '';
    let originHost = '';
    try { finalHost = new URL(finalUrl).hostname.toLowerCase(); } catch { /*ignore*/ }
    try { originHost = new URL(url).hostname.toLowerCase(); } catch { /*ignore*/ }
    //Une redirection vers le site du catalogue (steamrip.com…) est un lien mort.
    if (/(^|\.)steamrip\.com$/i.test(finalHost) && finalHost !== originHost) {
      return { ok: false, reason: `lien mort (redirige vers ${finalHost})` };
    }
    const looksLikePage = /text\/html|application\/xhtml|application\/json|text\/plain|text\/xml/i.test(contentType);
    if (looksLikePage && !disposition.includes('attachment')) {
      return {
        ok: false,
        reason: finalHost && finalHost !== originHost
          ? `redirige vers une page (${finalHost})`
          : 'page web au lieu d\'un fichier'
      };
    }
    const filename = parseFileNameFromDisposition(response.headers.get('content-disposition')) || '';
    return { ok: true, filename, finalUrl, contentType };
  } catch (error) {
    return {
      ok: false,
      reason: error?.name === 'AbortError' ? 'délai dépassé' : (error?.message || 'injoignable')
    };
  } finally {
    clearTimeout(timer);
  }
}

async function resolveDownloadSourceLink(provider, url) {
  //Libellé par miroir : les liens Really Fucking Fast sont nommés comme tels
  //(même famille Buzzheavier, autre hôte, autre budget de connexions).
  let label = downloadProviderLabel(provider, url);

  if (provider === 'direct') {
    try { label = new URL(url).host; } catch { /*ignore*/ }
    const probe = await probeDirectFile(url, {});
    if (!probe.ok) throw new Error(`lien direct inutilisable (${probe.reason})`);
    return { directLink: url, requestHeaders: {}, filename: probe.filename || '', provider, label };
  }

  if (provider === 'pixeldrain') {
    const resolved = resolvePixeldrainDirectLink(url);
    return {
      directLink: resolved.directLink,
      requestHeaders: resolved.requestHeaders || {},
      filename: resolved.filename || '',
      provider,
      label
    };
  }

  if (provider === 'buzzheavier') {
    const resolved = await resolveBuzzheavierDownload(url);
    return {
      directLink: resolved.directLink,
      requestHeaders: resolved.requestHeaders || {},
      filename: resolved.filename || '',
      provider,
      label
    };
  }

  if (provider === 'megadb') {
    const resolved = await resolveMegadbDownload(url);
    return {
      directLink: resolved.directLink,
      requestHeaders: resolved.requestHeaders || {},
      filename: resolved.filename || '',
      provider,
      label
    };
  }

  if (provider === 'rootz') {
    const resolved = await resolveRootzDownload(url);
    return {
      directLink: resolved.directLink,
      requestHeaders: resolved.requestHeaders || {},
      filename: resolved.filename || '',
      provider,
      label
    };
  }

  if (provider === 'ankergames') {
    const resolved = await resolveAnkerGamesDownload(url);
    return {
      directLink: resolved.directLink,
      requestHeaders: resolved.requestHeaders || {},
      filename: resolved.filename || '',
      provider,
      label
    };
  }

  //GOFILE (PROVEEDOR POR DEFECTO)
  const contentId = parseGoFileId(url);
  if (!contentId) throw new Error('GoFile URL inválida');
  const alternateCdnLink = await getAlternateCdnDownloadLinkIfAvailable(contentId).catch(() => null);
  const directLink = alternateCdnLink || await getGoFileDirectLink(contentId);
  if (!directLink) throw new Error('No se encontró el enlace directo de GoFile');

  return {
    directLink,
    requestHeaders: alternateCdnLink ? {} : getGoFileCookieHeader(),
    filename: '',
    provider: 'gofile',
    label: 'GoFile'
  };
}

/**
 * Tente un téléchargement convergent (plusieurs miroirs en parallèle).
 * Retourne le chemin final, ou null quand un téléchargement simple doit prendre
 * le relais (moins de deux miroirs exploitables, contenu différent, échec…).
 */
//Au-delà de ce débit sur une seule connexion, la ligne est déjà bien occupée :
//multiplier les connexions n'apporte presque rien et peut déclencher des 429.
const CONVERGENCE_SATURATION_BPS = 64 * 1024 * 1024;
//Un fichier volumineux servi par un seul lien profite quand même de plusieurs
//connexions : c'est l'hébergeur qui bride chaque flux, pas la ligne.
const SINGLE_SOURCE_AUTO_MIN_SIZE = 96 * 1024 * 1024;
//Mesure de débit avant le téléchargement : assez d'octets pour dépasser le
//démarrage TCP, assez court pour ne pas retarder l'utilisateur.
const PREFLIGHT_BYTES = 4 * 1024 * 1024;
const PREFLIGHT_TIMEOUT_MS = 4000;
const PREFLIGHT_MIN_SIZE = 256 * 1024 * 1024;
const CONVERGED_TARGET_BPS = 200 * 1024 * 1024; // [design] débit visé (ligne 2,5 Gb/s)
const PREFLIGHT_REFERENCE_BPS = 4 * 1024 * 1024; // débit attendu d'une connexion moyenne

async function downloadFromConvergedMirrors(item, downloadDir) {
  const extraSources = Array.isArray(item.sources) ? item.sources : [];
  if (item.provider === 'torrent') return null;
  //Reprise : le .part et son point de contrôle (plages déjà écrites + leur
  //SHA-256) sont conservés sur pause ; downloadFromConvergedSources ne
  //redemandera que les plages manquantes.

  const candidates = [];
  const seen = new Set();
  if (!(item.convergeFailures instanceof Set)) item.convergeFailures = new Set();
  if (!(item.convergeErrors instanceof Map)) item.convergeErrors = new Map();
  const addCandidate = (url, provider) => {
    const value = String(url || '').trim();
    if (!value || seen.has(value)) return;
    const detected = provider && provider !== 'gofile' ? provider : resolveProviderForUrl(value);
    if (detected === 'torrent') return;
    seen.add(value);
    candidates.push({ url: value, provider: detected });
  };

  addCandidate(item.sourceUrl, item.provider);
  for (const source of extraSources) {
    if (candidates.length >= CONVERGED_SOURCE_LIMIT) break;
    addCandidate(source?.url, source?.provider);
  }
  if (candidates.length === 0) return null;

  console.log(`[converge] ${candidates.length} sources candidates : ${candidates.map(c => c.provider).join(', ')}`);

  const resolved = [];
  const resolveTasks = candidates.map((candidate, index) => resolveDownloadSourceLink(candidate.provider, candidate.url)
    .then((source) => { resolved[index] = source; })
    .catch((error) => {
      //Visible dans converge-debug.log : sans ça, un hébergeur qui échoue à la
      //résolution disparaît silencieusement et on ne sait pas pourquoi.
      item.convergeFailures?.add(candidate.url);
      item.convergeErrors?.set(candidate.url, String(error?.message || error));
      const message = `[converge] source ${candidate.provider} indisponible : ${error?.message || error}`;
      console.warn(message);
      try {
        const { app } = require('electron');
        fs.appendFileSync(require('path').join(app.getPath('userData'), 'converge-debug.log'),
          `${new Date().toISOString()} ${message}
`);
      } catch { /*ignore*/ }
    }));

  //Budget : on ne bloque pas le démarrage si un hébergeur lent (navigateur/script) ne répond pas.
  await raceItemAbort(item, Promise.race([
    Promise.all(resolveTasks),
    new Promise((resolve) => setTimeout(resolve, CONVERGED_RESOLVE_BUDGET_MS))
  ]));
  throwIfItemAborted(item);

  const ready = resolved.filter(Boolean);
  if (ready.length === 0) {
    console.log('[converge] aucune source exploitable : téléchargement simple');
    return null;
  }

  //Source unique : on ne décide plus « simple » par principe. Un gros fichier
  //servi par un hôte qui bride chaque connexion (20 Mo/s) doit ouvrir plusieurs
  //flux, exactement comme un fichier multi-miroirs. On ne garde le flux simple
  //que si la mesure prouve que la connexion est déjà rapide.
  let autoSingle = false;
  let singleBps = 0;
  if (ready.length === 1 && !item.forceConverge) {
    const length = await probeSourceLength(ready[0], { timeoutMs: 8000 }).catch(() => 0);
    if (!length || length < SINGLE_SOURCE_AUTO_MIN_SIZE) return null;
    singleBps = await measureSourceThroughput(ready[0], {
      bytes: 8 * 1024 * 1024,
      timeoutMs: 6000
    }).catch(() => 0);
    if (singleBps >= CONVERGENCE_SATURATION_BPS) {
      console.log(`[converge] source unique à ${(singleBps / 1048576).toFixed(0)} Mo/s : ` +
        `déjà rapide, téléchargement simple`);
      return null;
    }
    autoSingle = true;
    console.log(`[converge] source unique à ${(singleBps / 1048576).toFixed(0)} Mo/s : ` +
      `ouverture de plusieurs connexions sur le même lien`);
  }

  throwIfItemAborted(item);
  const duplicateSingle = item.forceConverge === true || autoSingle;
  const plan = await raceItemAbort(item, planConvergedDownload({ entries: ready, duplicateSingle }));
  if (!plan) {
    console.log('[converge] aucune source compatible : téléchargement simple');
    return null;
  }

  //Garde-fou multi-miroirs : si la source principale sature déjà la ligne,
  //ouvrir d'autres connexions ajoute du surcoût sans gain.
  if (!item.forceConverge && plan.sources.length > 1) {
    try {
      const primary = plan.sources[0];
      const primaryBps = await measureSourceThroughput(primary, { bytes: 16 * 1024 * 1024, timeoutMs: 6000 });
      if (primaryBps >= CONVERGENCE_SATURATION_BPS) {
        console.log(`[converge] source principale à ${(primaryBps / 1048576).toFixed(0)} Mo/s : ` +
          `ligne saturée, téléchargement simple`);
        return null;
      }
      console.log(`[converge] source principale à ${(primaryBps / 1048576).toFixed(0)} Mo/s : ` +
        `convergence utile (seuil ${Math.round(CONVERGENCE_SATURATION_BPS / 1048576)} Mo/s)`);
    } catch (error) {
      console.warn('[converge] mesure de la source principale impossible :', error?.message || error);
    }
  }

  //Mesure chaque miroir avant de lancer : le nombre de connexions initial est
  //proportionnel au débit observé. Un miroir à 200 Mo/s démarre large, un
  //miroir à 15 Mo/s ne gaspille pas 40 sockets (et évite la rafale de 429).
  let initialTargets = [];
  if (plan.sources.length === 1 && autoSingle) {
    //[design] Hôte qui bride chaque connexion (AnkerGames : 0,6 Mo/s) : on ouvre
    //d'emblée assez de connexions pour viser ~200 Mo/s, au lieu de démarrer à 32
    //et de passer 10 s à ~20 Mo/s. Les 429 éventuels réduisent ensuite (AIMD).
    initialTargets = [singleBps > 0
      ? Math.max(16, Math.min(192, Math.round(CONVERGED_TARGET_BPS / singleBps)))
      : 64];
  } else if (plan.totalLength >= PREFLIGHT_MIN_SIZE && plan.sources.length > 1) {
    const speeds = await Promise.all(plan.sources.map((source) => (
      measureSourceThroughput(source, { bytes: PREFLIGHT_BYTES, timeoutMs: PREFLIGHT_TIMEOUT_MS })
        .catch(() => 0)
    )));
    initialTargets = speeds.map((bps) => (
      bps > 0 ? Math.max(4, Math.min(128, Math.round(bps / PREFLIGHT_REFERENCE_BPS))) : 0
    ));
    console.log(`[converge] débits mesurés : ${plan.sources.map((source, index) => (
      `${source.label || source.provider}=${(speeds[index] / 1048576).toFixed(0)} Mo/s`
    )).join(' · ')}`);
  }

  throwIfItemAborted(item);
  const extFromUrl = getExtensionFromUrl(plan.sources[0].directLink);
  const extFromType = getExtensionFromContentType(plan.contentType);
  const fallbackExt = extFromUrl || extFromType;
  let fileName = safeFileName(plan.filename || '');
  if (!fileName) {
    const base = safeFileName(item.title || `download-${item.id}`);
    fileName = fallbackExt && !base.toLowerCase().endsWith(fallbackExt) ? `${base}${fallbackExt}` : base;
  } else if (!path.extname(fileName) && fallbackExt) {
    fileName = `${fileName}${fallbackExt}`;
  }
  fileName = safeFileName(fileName);

  ensureDir(downloadDir);
  let destPath = path.join(downloadDir, fileName);
  const tempPath = `${destPath}.part`;
  //[correctif pause] reprise : le .part et son point de contrôle sont gardés,
  //sinon chaque reprise repartait de zéro.
  if (fs.existsSync(tempPath) && !fs.existsSync(convergeCheckpointPath(tempPath))) {
    try { fs.unlinkSync(tempPath); } catch { /*ignore*/ }
  }

  item.received = 0;
  item.total = plan.totalLength;
  item.status = 'downloading';
  if (activeDownload) {
    activeDownload.downloadDir = downloadDir;
    activeDownload.path = destPath;
    activeDownload.total = plan.totalLength;
    activeDownload.received = 0;
    activeDownload.status = 'downloading';
  }

  const sourceCount = plan.sources.length;
  console.log(`[converge] ${sourceCount} miroirs combinés (${plan.sources.map(s => s.label || s.provider).join(' + ')}) — ${plan.totalLength} octets`);
  sendToAll('downloads:progress', {
    id: item.id,
    status: 'downloading',
    received: 0,
    total: plan.totalLength,
    path: destPath,
    speedBps: 0,
    connections: 0,
    sourceCount
  });

  try {
    await downloadFromConvergedSources({
      sources: plan.sources,
      totalLength: plan.totalLength,
      tempPath,
      fingerprint: plan.fingerprint || '',
      downloadId: item.id,
      signal: item.controller?.signal,
      //Mode multi-source forcé : une seule URL exploitable doit quand même
      //ouvrir plusieurs connexions (c'est l'hébergeur qui bride, pas le fichier).
      allowSingle: item.forceConverge === true || autoSingle,
      initialTargets,
      shouldAbort: () => {
        if (item.abortReason) return item.abortReason;
        return item.controller?.signal?.aborted ? 'aborted' : '';
      },
      onProgress: ({ received, speedBps, connections }) => {
        item.received = received;
        if (activeDownload) activeDownload.received = received;
        sendToAll('downloads:progress', {
          id: item.id,
          status: 'downloading',
          received,
          total: plan.totalLength,
          path: destPath,
          speedBps,
          connections: connections || 0,
          sourceCount
        });
      }
    });
  } catch (error) {
    //Pause/arrêt : le .part et son point de contrôle restent en place, la
    //reprise ne redemandera que les plages manquantes.
    if (item.abortReason || error?.name === 'AbortError') throw error;
    //[correctif 99 %] Un échec avec des octets acquis (lien signé expiré, dernières
    //tranches bloquées) ne doit JAMAIS effacer le .part : le point de contrôle est
    //sauvegardé, on redemande un lien neuf et on ne reprend que les plages manquantes.
    const acquired = Number(item.received) || 0;
    if (acquired > 64 * 1024 * 1024 && fs.existsSync(convergeCheckpointPath(tempPath))) {
      item.convergeResumeAttempts = (item.convergeResumeAttempts || 0) + 1;
      logDownloadDebug(`[converge] échec à ${acquired}/${plan.totalLength} o (${error?.message || error}) — ` +
        `reprise ${item.convergeResumeAttempts} avec un lien neuf, .part conservé`);
      //Boucle : la résolution du lien neuf peut elle-même échouer (navigateur, Cloudflare).
      while (item.convergeResumeAttempts <= 6) {
        await raceItemAbort(item, new Promise((r) => setTimeout(r, Math.min(3000 * item.convergeResumeAttempts, 15000))));
        throwIfItemAborted(item);
        item.convergeFailures?.clear();
        item.convergeErrors?.clear();
        item.forceConverge = true;   // reprise : pas de bascule en téléchargement simple
        item.received = acquired;
        const again = await downloadFromConvergedMirrors(item, downloadDir);
        if (again) return again;
        item.convergeResumeAttempts += 1;
        logDownloadDebug(`[converge] lien neuf indisponible, nouvel essai ${item.convergeResumeAttempts}`);
      }
      //Toujours rien : on s'arrête en gardant l'acquis (Reprendre repart d'ici).
      const keep = new Error(`Téléchargement interrompu à ${(acquired / plan.totalLength * 100).toFixed(1)} % ` +
        `(${error?.message || error}). Le fichier partiel est conservé : clique sur Reprendre.`);
      keep.keepPartial = true;
      throw keep;
    }
    //Échec réel sans acquis : on efface tout, sinon le téléchargement simple reprendrait un
    //.part à trous en l'ajoutant à la suite (fichier corrompu).
    try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch { /*ignore*/ }
    try { if (fs.existsSync(`${tempPath}.state.json`)) fs.unlinkSync(`${tempPath}.state.json`); } catch { /*ignore*/ }
    item.received = 0;
    if (activeDownload) activeDownload.received = 0;
    console.warn('[converge] échec, repli sur le téléchargement simple :', error?.message || error);
    return null;
  }

  if (!path.extname(destPath)) {
    const inferredExt = await inferArchiveExtension(tempPath);
    if (inferredExt) {
      destPath = `${destPath}${inferredExt}`;
      if (activeDownload) activeDownload.path = destPath;
    }
  }

  fs.renameSync(tempPath, destPath);
  item.received = plan.totalLength;
  if (activeDownload) {
    activeDownload.path = destPath;
    activeDownload.received = plan.totalLength;
  }
  return destPath;
}

//Hôtes derrière le défi Cloudflare : le téléchargement passe par la session
//Electron (`sessionFetch`), pas par `fetch` de Node.
const { isSessionOnlyHost, sessionFetch } = require('./downloads/session-fetch');

function logDownloadDebug(message) {
  try {
    const line = `${new Date().toISOString()} ${message}\n`;
    fs.appendFileSync(path.join(app.getPath('userData'), 'download-debug.log'), line);
  } catch { /*ignore*/ }
}

async function downloadFile({
  directUrl,
  title,
  sender,
  downloadId,
  controller,
  resumeFrom = 0,
  useGoFileAuth = false,
  requestHeaders = {},
  preferredFileName = "",
  gameName = '',
  downloadDir: customDownloadDir = null,
  progressOffset = 0,
  progressTotal = 0,
  maxSegments = null,
  onPartProgress = null,
  suppressActiveMutation = false,
  refreshUrl = null
}) {
  maxSegments = maxSegmentsForUrl(directUrl, maxSegments);
  //Une archive multi-parties se télécharge partie par partie : la progression
  //affichée doit rester globale, sinon elle repart de zéro à chaque fichier.
  const progressBase = Math.max(0, Number(progressOffset) || 0);
  const progressGrandTotal = Math.max(0, Number(progressTotal) || 0);
  const emitProgress = (payload) => {
    if (typeof onPartProgress === 'function') {
      onPartProgress(payload);
      return;
    }
    let next = payload;
    if (progressBase > 0 || progressGrandTotal > 0) {
      next = {
        ...payload,
        received: (Number(payload.received) || 0) + progressBase,
        total: progressGrandTotal || payload.total
      };
      if (activeDownload && !suppressActiveMutation) {
        activeDownload.received = next.received;
        activeDownload.total = next.total;
      }
    }
    sendToAll('downloads:progress', next);
  };
  const headers = { ...requestHeaders };
  //Sans cela, `fetch` annonce la taille compressée alors que le corps est
  //décompressé : les contrôles de taille et les plages deviendraient faux.
  if (!headers['Accept-Encoding'] && !headers['accept-encoding']) headers['Accept-Encoding'] = 'identity';
  const fetchRetryDelayMs = 2000;
  const maxFetchAttempts = 10; // Aumentado para reconexiones automáticas
  const getAbortError = () => {
    const reason = controller?.signal?.reason;
    if (reason instanceof Error) return reason;
    const error = new Error('Download aborted');
    error.name = 'AbortError';
    return error;
  };
  const waitForRetry = (delayMs) => new Promise((resolve, reject) => {
    const signal = controller?.signal;
    if (!signal) {
      setTimeout(resolve, delayMs);
      return;
    }

    const cleanup = () => signal.removeEventListener('abort', onAbort);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(getAbortError());
    };

    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  const sessionOnly = isSessionOnlyHost(directUrl);
  //Chromium refuse (`ERR_BLOCKED_BY_CLIENT`) un `Referer` pointant vers la page
  //de partage quand la requête part vers le CDN : seul le référent du catalogue
  //passe. `fetch` de Node, lui, acceptait les deux.
  if (sessionOnly) {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'referer') delete headers[key];
    }
    headers['Referer'] = HOSTER_REFERER;
  }
  const performFetch = sessionOnly ? sessionFetch : (target, options) => fetch(target, options);

  const fetchDownloadResponse = async (fetchHeaders, attempt = 1) => {
    let lastResponse = null;

    for (let currentAttempt = 1; currentAttempt <= maxFetchAttempts; currentAttempt += 1) {
      if (controller?.signal?.aborted) {
        throw getAbortError();
      }

      try {
        const response = await performFetch(directUrl, { headers: fetchHeaders, signal: controller?.signal });
        lastResponse = response;

        if (response.ok && response.body) {
          return response;
        }

        // No reintentar en errores HTTP definitivos
        const shouldRetry = response.status === 204 || response.status === 502 || response.status === 503 || response.status === 504;
        if (!shouldRetry || currentAttempt >= maxFetchAttempts) {
          return response;
        }

        await waitForRetry(fetchRetryDelayMs * currentAttempt);
      } catch (err) {
        if (controller?.signal?.aborted || err?.name === 'AbortError') {
          throw err;
        }

        // Si es un error de conexión y tenemos intentos restantes, reintentar
        const isConnectionError = err?.message?.includes('terminated') || 
                                   err?.message?.includes('ECONNRESET') || 
                                   err?.message?.includes('ETIMEDOUT');
        
        if (isConnectionError && currentAttempt < maxFetchAttempts) {
          console.warn(`[download] Error de conexión en fetch (intento ${currentAttempt}/${maxFetchAttempts}):`, err?.message);
          await waitForRetry(fetchRetryDelayMs * currentAttempt);
          continue;
        }
        
        throw err;
      }
    }

    return lastResponse;
  };

  if (useGoFileAuth) {
    Object.assign(headers, getGoFileCookieHeader());
  }
  if (resumeFrom > 0) {
    headers.Range = `bytes=${resumeFrom}-`;
  }

  let res = await fetchDownloadResponse(headers);
  if (!res.ok || !res.body) {
    throw new Error(`Download failed (${res.status})`);
  }

  const contentRange = parseContentRange(res.headers.get('content-range'));
  const contentLength = Number(res.headers.get('content-length')) || 0;
  
  // Si estamos reanudando y el servidor no soporta Range, empezar de nuevo
  if (resumeFrom > 0 && !contentRange) {
    resumeFrom = 0;
    const retryHeaders = { ...headers };
    delete retryHeaders.Range;
    res = await fetchDownloadResponse(retryHeaders);
    if (!res.ok || !res.body) {
      throw new Error(`Download failed after resume reset (${res.status})`);
    }
  }

  const totalLength = contentRange?.total || (resumeFrom + contentLength);
  const contentDisposition = res.headers.get('content-disposition');
  const contentType = res.headers.get('content-type');
  let fileName = safeFileName(preferredFileName || '') || parseFileNameFromDisposition(contentDisposition);
  const urlExt = getExtensionFromUrl(directUrl);
  const typeExt = getExtensionFromContentType(contentType);
  const fallbackExt = urlExt || typeExt;
  if (!fileName) {
    const base = safeFileName(title || `download-${downloadId}`);
    fileName = fallbackExt && !base.toLowerCase().endsWith(fallbackExt) ? `${base}${fallbackExt}` : base;
  } else if (!path.extname(fileName) && fallbackExt) {
    fileName = `${fileName}${fallbackExt}`;
  }
  fileName = safeFileName(fileName);

  //USAR LA RUTA PERSONALIZADA SI SE PROPORCIONA, SINO USAR LA FUNCIÓN POR DEFECTO
  const downloadDir = customDownloadDir || getDownloadDir(gameName || title);
  let destPath = path.join(downloadDir, fileName);
  const tempPath = `${destPath}.part`;
  if (activeDownload && !suppressActiveMutation) {
    activeDownload.downloadDir = downloadDir;
    activeDownload.path = destPath;
  }
  const downloadItem = activeDownload?.id === downloadId ? activeDownload : null;
  if (downloadItem) {
    downloadItem.downloadTempPath = tempPath;
  }
  const trackDownloadStream = (stream, property) => {
    if (!downloadItem) return;
    downloadItem[property] = stream;
    stream.once('close', () => {
      if (downloadItem[property] === stream) {
        downloadItem[property] = null;
      }
    });
  };
  const writeChunk = (stream, chunk) => new Promise((resolve, reject) => {
    let settled = false;
    const onError = (error) => {
      if (settled) return;
      settled = true;
      stream.removeListener('error', onError);
      reject(error);
    };
    stream.once('error', onError);
    stream.write(chunk, (error) => {
      if (settled) return;
      settled = true;
      stream.removeListener('error', onError);
      if (error) reject(error);
      else resolve();
    });
  });
  const finishWriteStream = (stream) => new Promise((resolve, reject) => {
    let settled = false;
    const onError = (error) => {
      if (settled) return;
      settled = true;
      stream.removeListener('error', onError);
      reject(error);
    };
    stream.once('error', onError);
    stream.end(() => {
      if (settled) return;
      settled = true;
      stream.removeListener('error', onError);
      resolve();
    });
  });

  ensureDir(downloadDir);
  //[correctif pause] Un .part segmenté est troué : l'allonger à la suite depuis
  //`resumeFrom` (somme des plages) le corromprait. Sa reprise passe par le point
  //de contrôle des segments ; un .part d'une autre taille repart de zéro.
  const segResume = hasSegmentCheckpoint(tempPath, totalLength);
  if (resumeFrom > 0) {
    const onDisk = fs.existsSync(tempPath) ? fs.statSync(tempPath).size : -1;
    if (segResume || onDisk !== resumeFrom) {
      resumeFrom = 0;
      try { await res.body?.cancel?.(); } catch { /*ignore*/ }
      const freshHeaders = { ...headers };
      delete freshHeaders.Range;
      res = await fetchDownloadResponse(freshHeaders);
      if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
    }
  }
  if (resumeFrom === 0 && fs.existsSync(tempPath) && !segResume) {
    try { fs.unlinkSync(tempPath); } catch { /*ignore*/ }
  }

  let received = resumeFrom;
  if (activeDownload && !suppressActiveMutation) {
    activeDownload.total = totalLength;
    activeDownload.status = 'downloading';
  }
  emitProgress({ id: downloadId, status: 'downloading', received, total: totalLength, path: destPath, speedBps: 0 });
  if (!suppressActiveMutation) sendQueueUpdate();

  const acceptRanges = String(res.headers.get('accept-ranges') || '').toLowerCase();
  //Un fichier volumineux profite de plusieurs connexions parallèles, y compris
  //sur les hôtes protégés par Cloudflare (via la session Electron).
  //downloadSegmented sonde `Range: bytes=0-0` et retombe sans risque sur le
  //flux simple si le serveur refuse les plages.
  const SEGMENT_MIN_BYTES = 8 * 1024 * 1024;
  const canSegment = resumeFrom === 0
    && totalLength >= SEGMENT_MIN_BYTES
    && acceptRanges !== 'none'
    && !(controller?.signal?.aborted);
  if (segResume && !canSegment) {
    //Pause pendant la connexion : on garde le .part troué pour la reprise.
    if (controller?.signal?.aborted || activeDownload?.abortReason) throw getAbortError();
    clearSegmentCheckpoint(tempPath);
  }
  logDownloadDebug(`[downloadFile] url=${directUrl.slice(0, 80)} sessionOnly=${sessionOnly} total=${totalLength} acceptRanges=${acceptRanges || 'none-header'} canSegment=${canSegment} maxSegments=${maxSegments}`);

  if (canSegment) {
    try {
      if (res.body?.cancel) {
        try { await res.body.cancel(); } catch { /*ignore*/ }
      }
      const segmentedOnce = () => downloadSegmented({
        directUrl,
        headers: (() => { const h = { ...headers }; delete h.Range; return h; })(),
        totalLength,
        tempPath,
        signal: controller?.signal,
        shouldAbort: () => (activeDownload?.abortReason || ''),
        useSession: sessionOnly,
        minSize: SEGMENT_MIN_BYTES,
        maxSegments,
        refreshUrl,
        resume: true, //[correctif pause] reprend les plages du point de contrôle
        onProgress: ({ received: got, speedBps, connections }) => {
          received = got;
          if (activeDownload && !suppressActiveMutation) activeDownload.received = got;
          emitProgress({
            id: downloadId,
            status: 'downloading',
            received: got,
            total: totalLength,
            path: destPath,
            speedBps,
            connections
          });
        }
      });
      //Un échec passager (réseau, jeton expiré) ne doit pas faire retomber sur
      //UNE seule connexion (~1 Mo/s sur ce CDN) : on relance le multi-connexions.
      //Seul un serveur qui refuse vraiment les plages passe en flux simple.
      const STRUCTURAL_FAILURE = /plages non supportées|taille différente|trop petit|plage incohérente/;
      let segmented = await segmentedOnce();
      for (let retry = 1; !segmented.ok && retry <= 2 && !STRUCTURAL_FAILURE.test(segmented.reason || ''); retry += 1) {
        logDownloadDebug(`[downloadSegmented] retry ${retry}: ${segmented.reason}`);
        if (controller?.signal?.aborted || activeDownload?.abortReason) break;
        await new Promise((resolve) => setTimeout(resolve, 1500 * retry));
        segmented = await segmentedOnce();
      }
      if (segmented.ok) {
        logDownloadDebug(`[downloadSegmented] ok segments=${segmented.segments} received=${segmented.received} elapsedMs=${segmented.elapsedMs}`);
        received = segmented.received;
        if (activeDownload && !suppressActiveMutation) activeDownload.received = received;
      } else {
        throw new Error(`segmentation refusée (${segmented.reason})`);
      }
    } catch (_segErr) {
      //Pause/arrêt : on ne repart pas en flux simple, on laisse la main.
      if (controller?.signal?.aborted || activeDownload?.abortReason || _segErr?.name === 'AbortError') {
        throw _segErr;
      }
      clearSegmentCheckpoint(tempPath);
      logDownloadDebug(`[downloadSegmented] fallback single-stream: ${_segErr?.message || _segErr}`);
      console.warn('[download] téléchargement segmenté impossible :', _segErr?.message || _segErr);
      const fallbackHeaders = { ...headers };
      delete fallbackHeaders.Range;
      res = await fetchDownloadResponse(fallbackHeaders);
      if (!res.ok || !res.body) {
        throw new Error(`Download failed (${res.status})`);
      }

      const fileStream = fs.createWriteStream(tempPath, { flags: 'w' });
      const readable = Readable.fromWeb(res.body);
      trackDownloadStream(fileStream, 'downloadWriteStream');
      trackDownloadStream(readable, 'downloadReadable');
      let lastProgressTime = Date.now();
      let lastProgressBytes = 0;

      try {
        for await (const chunk of readable) {
          if (controller?.signal?.aborted || activeDownload?.abortReason) {
            throw new Error(activeDownload?.abortReason || 'aborted');
          }
          received += chunk.length;
          await writeChunk(fileStream, chunk);
          if (activeDownload && !suppressActiveMutation) activeDownload.received = received;
          const now = Date.now();
          if ((now - lastProgressTime) >= 500) {
            const elapsed = (now - lastProgressTime) / 1000;
            const delta = received - lastProgressBytes;
            const speedBps = elapsed > 0 ? delta / elapsed : 0;
            lastProgressTime = now;
            lastProgressBytes = received;
            emitProgress({ id: downloadId, status: 'downloading', received, total: totalLength, path: destPath, speedBps, connections: 1 });
          }
        }
      } finally {
        await finishWriteStream(fileStream);
      }
    }
  } else {
    // Usar archivo temporal existente si estamos reanudando
    const fileStream = fs.createWriteStream(tempPath, { flags: resumeFrom > 0 ? 'a' : 'w' });
    const readable = Readable.fromWeb(res.body);
    trackDownloadStream(fileStream, 'downloadWriteStream');
    trackDownloadStream(readable, 'downloadReadable');
    let lastProgressTime = Date.now();
    let lastProgressBytes = received;
    let connectionErrorCount = 0;
    const maxConnectionErrors = 10;

    try {
      for await (const chunk of readable) {
        if (controller?.signal?.aborted || activeDownload?.abortReason) {
          throw new Error(activeDownload?.abortReason || 'aborted');
        }
        received += chunk.length;
        await writeChunk(fileStream, chunk);
        if (activeDownload && !suppressActiveMutation) activeDownload.received = received;
        const now = Date.now();
        if ((now - lastProgressTime) >= 500) {
          const elapsed = (now - lastProgressTime) / 1000;
          const delta = received - lastProgressBytes;
          const speedBps = elapsed > 0 ? delta / elapsed : 0;
          lastProgressTime = now;
          lastProgressBytes = received;
          emitProgress({ id: downloadId, status: 'downloading', received, total: totalLength, path: destPath, speedBps, connections: 1 });
        }
      }
    } catch (err) {
      if (
        controller?.signal?.aborted ||
        (activeDownload?.id === downloadId && activeDownload.abortReason)
      ) {
        if (!readable.destroyed) {
          readable.destroy();
        }
        if (!fileStream.destroyed && !fileStream.writableEnded) {
          await finishWriteStream(fileStream);
        }
        throw err;
      }

      // Si es un error de conexión, intentar reanudar la descarga
      const isConnectionError = err?.message?.includes('terminated') || 
                                 err?.message?.includes('ECONNRESET') || 
                                 err?.message?.includes('ETIMEDOUT') ||
                                 err?.code === 'UND_ERR_SOCKET';
      
      if (isConnectionError && received > 0 && received < totalLength && connectionErrorCount < maxConnectionErrors) {
        console.warn(`[download] Conexión perdida en ${received} bytes, reanudando... (intento ${connectionErrorCount + 1}/${maxConnectionErrors})`);
        connectionErrorCount++;
        
        try {
          await finishWriteStream(fileStream);
        } catch {
          // Ignorar errores de cierre
        }
        
        // Verificar que el archivo temporal tiene el tamaño esperado (sin cargarlo en memoria)
        const tempStats = await fs.promises.stat(tempPath).catch(() => null);
        const actualReceived = tempStats?.size || received;
        
        if (actualReceived !== received) {
          console.warn(`[download] Ajustando posición de reanudación: ${actualReceived} bytes (esperados: ${received})`);
        }
        
        // Llamar recursivamente para reanudar desde donde se quedó
        const resumedPath = await downloadFile({
          directUrl,
          title,
          sender,
          downloadId,
          controller,
          resumeFrom: actualReceived,
          useGoFileAuth,
          requestHeaders,
          preferredFileName,
          gameName,
          downloadDir: customDownloadDir,
          maxSegments,
          onPartProgress,
          suppressActiveMutation
        });
        
        return resumedPath;
      }
      
      try {
        await finishWriteStream(fileStream);
      } catch {
        //IGNORAR ERRORES DE CIERRE DE FLUJO EN CASO DE ABORTO
      }
      throw err;
    }

    if (
      controller?.signal?.aborted ||
      (activeDownload?.id === downloadId && activeDownload.abortReason)
    ) {
      if (!fileStream.destroyed && !fileStream.writableEnded) {
        await finishWriteStream(fileStream);
      }
      const error = new Error(activeDownload?.abortReason || 'Download aborted');
      error.name = 'AbortError';
      throw error;
    }

    await finishWriteStream(fileStream);

    // NUEVO: el stream terminó sin error, pero eso no garantiza que llegaran todos los bytes
    if (totalLength > 0 && received < totalLength) {
      console.warn(`[download] Stream terminado en ${received}/${totalLength} bytes sin error explícito, reanudando...`);

      const tempStats = await fs.promises.stat(tempPath).catch(() => null);
      const actualReceived = tempStats?.size ?? received;

      return downloadFile({
        directUrl,
        title,
        sender,
        downloadId,
        controller,
        resumeFrom: actualReceived,
        useGoFileAuth,
        requestHeaders,
        preferredFileName,
        gameName,
        downloadDir: customDownloadDir,
        maxSegments,
        onPartProgress,
        suppressActiveMutation
      });
    }
  }

  if (
    controller?.signal?.aborted ||
    (activeDownload?.id === downloadId && activeDownload.abortReason)
  ) {
    const error = new Error('Download aborted');
    error.name = 'AbortError';
    throw error;
  }

  //[design] Dernière barrière avant la publication du fichier : sa taille sur disque
  //doit être exactement celle annoncée par le serveur. Un flux tronqué ou une
  //écriture partielle ne doit jamais devenir un fichier « terminé ».
  if (totalLength > 0) {
    const finalStat = await fs.promises.stat(tempPath).catch(() => null);
    const size = finalStat?.size ?? -1;
    if (size !== totalLength) {
      throw new Error(`Fichier incomplet : ${size}/${totalLength} octets`);
    }
  }

  const archiveExtensions = new Set(['.zip', '.rar', '.7z', '.001']);
  if (!archiveExtensions.has(path.extname(destPath).toLowerCase())) {
    const inferredExt = await inferArchiveExtension(tempPath);
    if (inferredExt) {
      // Algunos hosters usan un identificador aleatorio como extensión
      // (p. ej. "download.a8K..."). Priorizar la firma real del archivo.
      destPath = `${destPath.replace(/\.[^./\\]+$/, '')}${inferredExt}`;
      if (activeDownload && !suppressActiveMutation) {
        activeDownload.path = destPath;
      }
    }
  }

  fs.renameSync(tempPath, destPath);
  if (downloadItem) {
    downloadItem.downloadTempPath = null;
  }
  return destPath;
}

async function extractArchive(archivePath, sender, downloadId, { password = null, deleteArchive = true, allowNoLaunchers = false } = {}) {

  const ext = path.extname(archivePath).toLowerCase();
  if (!['.zip', '.rar', '.7z', '.001'].includes(ext)) return null;

  try {
    const stat = await fs.promises.stat(archivePath);
    if (!stat.isFile() || stat.size === 0) return null;
  } catch {
    return null;
  }

  const gameDir = path.dirname(archivePath);
  
  //EXTRAER DIRECTAMENTE EN LA CARPETA DEL JUEGO (DONDE ESTÁ EL ZIP)
  //SIN CARPETAS TEMPORALES, SIN VERIFICACIONES, SIN COPIAS
  await fs.promises.mkdir(gameDir, { recursive: true });

  // [rework] phase « Décompression » visible aussi dans la file (ligne « Actuel »)
  if (activeDownload && activeDownload.id === downloadId) {
    activeDownload.status = 'extracting';
    sendQueueUpdate();
  }
  sendToAll('downloads:progress', { id: downloadId, status: 'extracting', path: archivePath, phasePercent: 0, extractPhase: 'extract' });

  //La extracción de un juego de 80 GB tarda minutos: se reenvía el avance
  //real de 7z para que la barra no parezca congelada.
  let lastExtractEvent = 0;
  let lastExtractPhase = 'extract';
  const onExtractProgress = (msg) => {
    const now = Date.now();
    if (msg.type === 'progress' && now - lastExtractEvent < 400) return;
    lastExtractEvent = now;
    if (msg.phase) lastExtractPhase = msg.phase;
    sendToAll('downloads:progress', {
      id: downloadId,
      status: 'extracting',
      path: archivePath,
      extractPercent: typeof msg.percent === 'number' ? msg.percent : undefined,
      extractPhase: lastExtractPhase,
      // [rework] 0-100 % propre à l'étape (le worker réserve 0-89 % à 7z, 90-99 % à la réparation)
      phasePercent: typeof msg.percent === 'number'
        ? downloadProgress.extractPhasePercent(msg.percent, lastExtractPhase)
        : (msg.type === 'phase' ? 0 : undefined)
    });
  };

  try {
    const result = await runExtractWorker(archivePath, gameDir, ext, { password, onProgress: onExtractProgress });
    if (!result?.ok) {
      throw new Error(result?.error || 'No se pudo extraer');
    }
    if (!result?.hasFiles) {
      throw new Error('La extracción no produjo archivos');
    }
  } catch (err) {
    throw err;
  }

  // Verificar que se extrajo correctamente
  const verification = await scanInstallFolder(gameDir).catch(() => null);
  if (!allowNoLaunchers && (!verification || (verification.launchers.length === 0 && verification.installers.length === 0))) {
    throw new Error('La extracción terminó pero no se encontraron ejecutables ni instaladores detectables');
  }

  if (deleteArchive) {
    // [rework] extraction vérifiée : on supprime TOUS les volumes (part002.rar…, .002…),
    // pas seulement le premier — les autres restaient sur le disque (torrents multi-volumes).
    await deleteArchiveVolumes(archivePath, downloadId);
  }
  return gameDir;
}

// [rework] Octets libérés par la suppression des archives, par téléchargement (affichés à la fin).
const archiveCleanupByDownload = new Map();
// [rework] Volumes d'archive extraits avec succès, par téléchargement (registre telechargements-termines.json).
const extractedArchivesByDownload = new Map();

function noteExtractedArchives(downloadId, paths = []) {
  if (downloadId == null) return;
  const set = extractedArchivesByDownload.get(downloadId) || new Set();
  for (const p of paths) if (p) set.add(String(p));
  extractedArchivesByDownload.set(downloadId, set);
}

// [rework] Registre des téléchargements terminés : ce qui a été téléchargé, où, et si
// l'extraction a été vérifiée. C'est la source préférée du nettoyage des restes.
function enregistrerTelechargementTermine(item, { dest, finalPath }) {
  try {
    const archives = [...(extractedArchivesByDownload.get(item.id) || [])];
    extractedArchivesByDownload.delete(item.id);
    leftoverCleanupRun.upsertRecord(app.getPath('userData'), {
      id: item.id,
      gameId: item.gameId ?? null,
      gameName: item.gameName || item.title || '',
      gameDir: item.downloadDir || item.path || '',
      extractDir: finalPath || '',
      extracted: archives.length > 0 || Boolean(finalPath && finalPath !== dest), // extraction vérifiée (volumes notés) ou dossier extrait distinct
      archives,
      at: new Date().toISOString()
    });
  } catch (error) {
    console.warn('[nettoyage] registre non écrit :', error?.message || error);
  }
}

// ══════════════════════════════════════════════════════════════
// [rework] RÉPARATION : volumes d'archive oubliés après extraction
// Au démarrage (20 s, en arrière-plan) et juste après une mise à jour (drapeau posé par
// le setup, ou version du design changée). Jamais pendant un téléchargement, une
// extraction ou une installation. Décisions : leftover-cleanup.js ; journal :
// %APPDATA%\project-lightning-data\nettoyage.log.
// ══════════════════════════════════════════════════════════════
const NETTOYAGE_DELAI_MS = 20 * 1000;
const NETTOYAGE_DELAI_APRES_MAJ_MS = 8 * 1000;
const NETTOYAGE_REESSAI_MS = 10 * 60 * 1000;
let nettoyageEnCours = false;

function nettoyageOccupe() {
  return Boolean(activeDownload)
    || Boolean(installationLocale) // [rework] décompression / lancement « prêt à installer »
    || downloadQueue.length > 0
    || completedDownloads.some((d) => d && d.status === 'installing');
}

function versionDesign() {
  try { return String(require('../design-version.json').version || ''); } catch { return ''; }
}

function programmerNettoyageRestes() {
  let raison = '';
  let delai = NETTOYAGE_DELAI_MS;
  try {
    const userData = app.getPath('userData');
    const drapeau = leftoverCleanupRun.consumeUpdateFlag(userData);
    const data = leftoverCleanupRun.readRecords(userData);
    const version = versionDesign();
    if (drapeau || (version && data.derniereVersion && data.derniereVersion !== version)) {
      raison = 'après mise à jour';
      delai = NETTOYAGE_DELAI_APRES_MAJ_MS;
    }
    if (version && data.derniereVersion !== version) {
      leftoverCleanupRun.writeRecords(userData, { ...data, derniereVersion: version });
    }
  } catch (error) {
    console.warn('[nettoyage] préparation :', error?.message || error);
  }
  const timer = setTimeout(() => { void lancerNettoyageRestes(raison || 'démarrage'); }, delai);
  timer.unref?.();
}

function cibleNettoyage() {
  const userData = app.getPath('userData');
  const { records } = leftoverCleanupRun.readRecords(userData);
  let juegos = [];
  try { juegos = listarJuegosInstalados() || []; } catch (error) { console.warn('[nettoyage] bibliothèque illisible :', error?.message || error); }
  const parId = new Map(juegos.map((j) => [String(j.id), j]));
  const cle = (p) => path.resolve(String(p)).toLowerCase();
  const cibles = new Map();
  //Le registre de l'app d'abord (le plus récent gagne pour un même dossier).
  for (const r of [...records].reverse()) {
    if (!r?.gameDir || cibles.has(cle(r.gameDir))) continue;
    const game = r.gameId != null ? parId.get(String(r.gameId)) || null : null;
    cibles.set(cle(r.gameDir), { name: game?.nombre || r.gameName || path.basename(r.gameDir), gameDir: r.gameDir, game, record: r });
  }
  //Puis les jeux installés de la bibliothèque (anciennes versions : aucun registre).
  for (const j of juegos) {
    if (!j?.install_path) continue;
    const k = cle(j.install_path);
    if (cibles.has(k)) { if (!cibles.get(k).game) cibles.get(k).game = j; continue; }
    cibles.set(k, { name: j.nombre || path.basename(j.install_path), gameDir: j.install_path, game: j, record: null });
  }
  // [rework] Puis chaque dossier de jeu du dossier de téléchargement de l'app (C:\Project Lightning
  // Games), même sans registre ni installation (repack décompressé jamais installé) : seuls des
  // volumes PROUVÉS extraits par 7z peuvent y être supprimés (leftover-cleanup.js, preuve stricte).
  // Un dossier personnalisé (peut-être « Téléchargements » de l'utilisateur) n'est pas parcouru.
  const basesTelechargement = new Set([getDefaultDownloadBase()].filter(Boolean).map((p) => path.resolve(p)));
  for (const base of basesTelechargement) {
    let dossiers = [];
    try { dossiers = fs.readdirSync(base, { withFileTypes: true }); } catch { continue; }
    for (const ent of dossiers) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
      const dir = path.join(base, ent.name);
      if (!cibles.has(cle(dir))) cibles.set(cle(dir), { name: ent.name, gameDir: dir, game: null, record: null });
    }
  }
  //Racines de bibliothèque : jamais traitées comme le dossier d'UN jeu.
  const racines = new Set([getDefaultDownloadBase(), destinoBaseConfig()].filter(Boolean).map((p) => path.resolve(p)));
  for (const c of cibles.values()) racines.add(path.dirname(path.resolve(c.gameDir)));
  return { cibles: [...cibles.values()], racines: [...racines] };
}

async function lancerNettoyageRestes(raison = '') {
  if (nettoyageEnCours) return null;
  if (nettoyageOccupe()) {
    const t = setTimeout(() => { void lancerNettoyageRestes(raison); }, NETTOYAGE_REESSAI_MS);
    t.unref?.();
    return null;
  }
  nettoyageEnCours = true;
  try {
    const { cibles, racines } = cibleNettoyage();
    if (!cibles.length) return null;
    const report = await leftoverCleanupRun.runCleanup({
      targets: cibles,
      userDataDir: app.getPath('userData'),
      sevenZip: leftoverCleanupRun.resolveSevenZip(),
      forbiddenDirs: racines,
      isBusy: nettoyageOccupe,
      reason: raison
    });
    const liberes = report.games.filter((g) => g.freedBytes > 0)
      .map((g) => ({ name: g.name, freedBytes: g.freedBytes, files: g.deleted.length }));
    if (liberes.length) {
      console.log(`[nettoyage] ${report.totalBytes} o libérés (${raison})`);
      envoyerResultatNettoyage({ games: liberes, totalBytes: report.totalBytes, reason: raison });
    }
    if (report.aborted) {
      const t = setTimeout(() => { void lancerNettoyageRestes(raison); }, NETTOYAGE_REESSAI_MS);
      t.unref?.();
    }
    return report;
  } catch (error) {
    console.warn('[nettoyage] échec :', error?.message || error);
    return null;
  } finally {
    nettoyageEnCours = false;
  }
}

//La fenêtre peut ne pas être prête (démarrage dans la barre d'état) : quelques essais.
function envoyerResultatNettoyage(payload, essai = 0) {
  if (!rendererReady && essai < 24) {
    const t = setTimeout(() => envoyerResultatNettoyage(payload, essai + 1), 5000);
    t.unref?.();
    return;
  }
  sendToAll('nettoyage:resultat', payload);
}

function noteArchiveCleanup(downloadId, freedBytes, files = 1) {
  if (downloadId == null) return;
  const current = archiveCleanupByDownload.get(downloadId) || { freedBytes: 0, files: 0 };
  current.freedBytes += Math.max(0, Number(freedBytes) || 0);
  current.files += files;
  archiveCleanupByDownload.set(downloadId, current);
}

async function deleteArchiveVolumes(archivePath, downloadId) {
  const dir = path.dirname(archivePath);
  let siblings = [];
  try { siblings = await fs.promises.readdir(dir); } catch { /*ignore*/ }
  const names = downloadProgress.archiveVolumeSet(path.basename(archivePath), siblings);
  noteExtractedArchives(downloadId, names.map((name) => path.join(dir, name))); // [rework] registre : si un volume résiste (fichier verrouillé), le nettoyage le reprendra
  for (const name of names) {
    const full = path.join(dir, name);
    try {
      const st = await fs.promises.stat(full);
      if (!st.isFile()) continue;
      await fs.promises.unlink(full);
      noteArchiveCleanup(downloadId, st.size);
    } catch (error) {
      if (error?.code !== 'ENOENT') console.warn('[extract] archive non supprimée :', full, error?.message || error);
    }
  }
}

async function maybeProcessOnlineFixTorrent(downloadDir, sender, item) {
  let root = String(downloadDir || '').trim();
  if (!root) return null;

  let stat;
  try {
    stat = await fs.promises.stat(root);
  } catch {
    return null;
  }
  if (!stat.isDirectory()) return null;

  //SI EL TORRENT CREÓ UNA ÚNICA CARPETA DE NIVEL SUPERIOR, TRABAJA DENTRO DE ELLA
  root = await resolveSingleTopFolder(root);

  const fixRepairDir = await findFixRepairDir(root);
  if (!fixRepairDir) return null;

  const ONLINE_FIX_PASSWORD = 'online-fix.me';
  let gameRoot = null;
  const rootArchives = await listArchivesNearby(root);
  const mainArchive = await pickPreferredArchiveFile(rootArchives);
  if (mainArchive) {
    const extractedGame = await extractArchive(mainArchive, sender, item.id, {
      password: ONLINE_FIX_PASSWORD,
      deleteArchive: false,
      allowNoLaunchers: true
    });
    if (!extractedGame) return null;
    gameRoot = await resolveSingleTopFolder(extractedGame);

    // Algunos torrents de Online-Fix empaquetan el juego en un segundo RAR
    // dentro del archivo principal. Extraerlo también con la contraseña OF.
    const nestedArchives = (await listArchivesNearby(gameRoot))
      .filter(candidate => path.resolve(candidate) !== path.resolve(mainArchive));
    const nestedArchive = await pickPreferredArchiveFile(nestedArchives);
    if (nestedArchive) {
      const nestedExtraction = await extractArchive(nestedArchive, sender, item.id, {
        password: ONLINE_FIX_PASSWORD,
        deleteArchive: true
      });
      if (nestedExtraction) gameRoot = await resolveSingleTopFolder(nestedExtraction);
    }
  } else {
    const entries = await readDirEntries(root);
    const candidates = entries
      .filter(e => e.isDirectory() && e?.name && !e.name.startsWith('.'))
      .filter(e => !isOnlineFixRepairDirName(e.name));
    if (candidates.length !== 1) return null;
    gameRoot = path.join(root, candidates[0].name);
  }

  const fixArchives = await listArchivesNearby(fixRepairDir);
  const fixArchive = await pickPreferredArchiveFile(fixArchives);
  if (!fixArchive) {
    return gameRoot;
  }

  const extractedFix = await extractArchive(fixArchive, sender, item.id, {
    password: ONLINE_FIX_PASSWORD,
    deleteArchive: false,
    allowNoLaunchers: true
  });
  if (!extractedFix) return gameRoot;

  const fixRoot = await resolveSingleTopFolder(extractedFix);
  await copyDirContents(fixRoot, gameRoot);

  return gameRoot;
}

async function maybeExtractTorrentArchive(downloadDir, sender, item) {
  let root = String(downloadDir || '').trim();
  if (!root) return null;

  let stat;
  try {
    stat = await fs.promises.stat(root);
  } catch {
    return null;
  }
  if (!stat.isDirectory()) return null;

  root = await resolveSingleTopFolder(root);
  const archives = await listArchivesNearby(root);

  const archive = await pickPreferredArchiveFile(archives);
  if (!archive) return null;

  const extracted = await extractArchive(archive, sender, item.id, {
    deleteArchive: true
  });
  return extracted || null;
}

//Suivi du swarm : sans pair on n'attend pas indéfiniment, et un torrent
//nettement plus lent qu'une source HTTP ne mérite pas de bloquer la file.
const TORRENT_PAIR_GRACE_MS = 30000;      // aucun octet reçu → abandon après 30 s (était 45 s)
const TORRENT_SLOW_CHECK_MS = 20000;      // premier bilan de vitesse à 20 s (était 30 s)
const TORRENT_SLOW_RATIO = 0.5;           // en dessous de 50 % d'une connexion HTTP : trop lent
const TORRENT_SLOW_FLOOR_BPS = 1024 * 1024;   // mais on tolère mieux que 1 Mo/s
const TORRENT_FAST_ENOUGH_BPS = 8 * 1024 * 1024; // au-delà, on ne compare plus

function listDirEntries(dir) {
  try { return new Set(fs.readdirSync(dir)); } catch { return new Set(); }
}

/** Supprime ce que le torrent abandonné a pu laisser dans le dossier de téléchargement. */
async function removeTorrentResidue(dir, before) {
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch { return; }
  for (const name of entries) {
    if (before.has(name)) continue;
    try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }); } catch { /*ignore*/ }
  }
}

/**
 * [design] Tente le torrent avant les sources HTTP (mode multi-source).
 * - des octets arrivent → on continue en P2P ;
 * - aucun pair après 45 s, ou swarm < 50 % d'une connexion HTTP après 30 s
 *   → on supprime les fichiers partiels et on enchaîne sur la convergence HTTP ;
 * - pause/arrêt demandé par l'utilisateur → on remonte l'annulation.
 */
async function tryTorrentFirst(item, downloadDir) {
  if (!item.torrentUrl) return null;

  let abandoned = false;
  let bailReady = false;
  let resolveBail = null;
  const bail = new Promise((resolve) => { resolveBail = resolve; });
  const bailTimer = setInterval(() => {
    //bailReady n'est vrai qu'une fois le ménage terminé : le HTTP ne doit pas
    //démarrer avant, sinon la purge supprimerait son fichier .part.
    if (bailReady || item.abortReason) {
      clearInterval(bailTimer);
      resolveBail(null);
    }
  }, 250);

  const dirBefore = listDirEntries(downloadDir);
  const startedAt = Date.now();
  let torrentBytes = 0;
  let peerCount = 0;

  //Tant qu'aucun octet n'est arrivé, on informe régulièrement la fenêtre : sans
  //pair, WebTorrent n'émet aucun événement et l'écran resterait muet.
  const searchingTimer = setInterval(() => {
    if (abandoned || item.abortReason || torrentBytes > 0) return;
    peerCount = item.torrentInstance?.numPeers || item.torrentPeers || 0;
    sendToAll('downloads:progress', {
      id: item.id,
      title: item.title,
      status: 'searching',
      received: 0,
      peers: peerCount,
      connections: peerCount
    });
  }, 2000);

  const torrentPromise = downloadTorrent({
    torrentUrl: item.torrentUrl,
    title: item.title,
    downloadId: item.id,
    item,
    downloadDir,
    safeFileName,
    onProgress: (payload) => {
      //Après abandon, le client détruit peut encore émettre une erreur : elle ne
      //concerne plus ce téléchargement, qui continue en HTTP.
      if (abandoned) return;
      if ((payload?.received || 0) > torrentBytes) torrentBytes = payload.received;
      peerCount = item.torrentInstance?.numPeers || item.torrentPeers || 0;
      //Tant qu'aucun octet n'est arrivé, on est en recherche de pairs : la
      //fenêtre doit le dire au lieu d'afficher 0 octet sans explication.
      const searching = payload?.status === 'downloading' && torrentBytes === 0;
      sendToAll('downloads:progress', {
        ...payload,
        title: item.title,
        status: searching ? 'searching' : payload?.status,
        peers: peerCount,
        //Les pairs du swarm sont les connexions réelles du torrent.
        connections: peerCount
      });
    },
    onQueueTick: sendQueueUpdate
  });
  torrentPromise.catch(() => undefined);

  const abandon = async (reason) => {
    if (abandoned || item.abortReason) return;
    abandoned = true;
    console.warn(`[torrent] ${reason} : repli sur les sources HTTP`);
    //destroyStore: true supprime les données déjà téléchargées par le torrent.
    await destroyTorrentDownload(item, { destroyStore: true }).catch(() => undefined);
    await removeTorrentResidue(downloadDir, dirBefore);
    item.received = 0;
    sendToAll('downloads:progress', {
      id: item.id,
      status: 'resolving',
      received: 0,
      //La fenêtre traduit ce code et l'affiche quelques secondes.
      notice: 'torrent-fallback'
    });
    //Ménage terminé : on autorise enfin le passage aux sources HTTP.
    bailReady = true;
  };

  //Un torrent peut désigner une AUTRE édition du jeu (120 Go contre 65 Go) :
  //on compare la taille du torrent à celle des miroirs HTTP avant d'y passer
  //du temps. Sans cette vérification, on téléchargeait une version différente
  //puis on l'installait à la place du jeu demandé.
  const torrentSizeGuard = (async () => {
    let expected = 0;
    try {
      const primary = await resolveDownloadSourceLink(item.provider, item.sourceUrl);
      expected = await probeSourceLength(primary);
    } catch (error) {
      console.warn('[torrent] taille HTTP inconnue :', error?.message || error);
    }
    if (!expected || abandoned || item.abortReason) return;
    let torrentLength = 0;
    for (let i = 0; i < 40 && !abandoned && !item.abortReason; i += 1) {
      torrentLength = item.torrentInstance?.length || item.total || 0;   // moteur natif 5.1.0 : item.total
      if (torrentLength > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!torrentLength || abandoned || item.abortReason) return;
    if (torrentLength !== expected) {
      const asGb = (value) => `${(value / 1073741824).toFixed(2)} Go`;
      await abandon(`torrent d'une autre édition (${asGb(torrentLength)} côté torrent, ${asGb(expected)} en HTTP)`);
    }
  })();
  torrentSizeGuard.catch(() => undefined);

  const noPeerTimer = setTimeout(() => {
    if (abandoned || item.abortReason || torrentBytes > 0) return;
    abandon(`aucun pair après ${Math.round(TORRENT_PAIR_GRACE_MS / 1000)} s`);
  }, TORRENT_PAIR_GRACE_MS);

  const slowTimer = setTimeout(async () => {
    if (abandoned || item.abortReason) return;
    const elapsed = Math.max(1, (Date.now() - startedAt) / 1000);
    const torrentBps = torrentBytes / elapsed;
    if (torrentBps >= TORRENT_FAST_ENOUGH_BPS) return;
    let httpBps = 0;
    try {
      const primary = await resolveDownloadSourceLink(item.provider, item.sourceUrl);
      httpBps = await measureSourceThroughput(primary, { bytes: 8 * 1024 * 1024, timeoutMs: 6000 });
    } catch (error) {
      console.warn('[torrent] comparaison HTTP impossible :', error?.message || error);
    }
    if (abandoned || item.abortReason) return;
    const threshold = Math.max(TORRENT_SLOW_FLOOR_BPS, httpBps * TORRENT_SLOW_RATIO);
    if (torrentBps < threshold) {
      await abandon(`swarm trop lent (${(torrentBps / 1048576).toFixed(1)} Mo/s contre ${(httpBps / 1048576).toFixed(1)} Mo/s en HTTP)`);
    }
  }, TORRENT_SLOW_CHECK_MS);

  try {
    const dest = await Promise.race([torrentPromise, bail]);
    clearInterval(bailTimer);
    if (item.abortReason) {
      item.torrentFirstPaused = item.abortReason === 'paused' && !abandoned;
      throw new Error(item.abortReason);
    }
    item.torrentFirstPaused = false;
    if (!dest) return null;
    item.usedTorrent = true;
    return dest;
  } catch (error) {
    clearInterval(bailTimer);
    if (item.abortReason) {
      item.torrentFirstPaused = item.abortReason === 'paused' && !abandoned;
      throw error;
    }
    item.torrentFirstPaused = false;
    await abandon('torrent interrompu');
    return null;
  } finally {
    clearTimeout(noPeerTimer);
    clearTimeout(slowTimer);
    clearInterval(bailTimer);
    clearInterval(searchingTimer);
  }
}

//Ordre d'essai : les hébergeurs qui répondent d'abord, les hôtes morts
//(Buzzheavier/Fileditch redirigent maintenant vers l'accueil du catalogue) en
//dernier. Toutes les entrées d'un groupe désignent le même fichier.
const DOWNLOAD_SOURCE_PRIORITY = {
  megadb: 0,
  gofile: 1,
  pixeldrain: 2,
  rootz: 3,
  ankergames: 4,
  direct: 5,
  buzzheavier: 6
};

function orderDownloadCandidates(candidates) {
  return candidates
    .map((candidate, index) => ({ ...candidate, index }))
    .sort((a, b) => {
      const pa = DOWNLOAD_SOURCE_PRIORITY[a.provider] ?? 9;
      const pb = DOWNLOAD_SOURCE_PRIORITY[b.provider] ?? 9;
      return pa === pb ? a.index - b.index : pa - pb;
    });
}

//Une résolution ne doit jamais bloquer la file : un hôte mort qui fait tourner
//un navigateur headless pendant une minute retarderait tous les miroirs.
const SOURCE_RESOLVE_TIMEOUT_MS = {
  megadb: 75000,
  buzzheavier: 20000
};
const DEFAULT_RESOLVE_TIMEOUT_MS = 15000;

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} : délai dépassé (${Math.round(ms / 1000)} s)`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Résout UNE source puis télécharge le fichier.
 * Lève une erreur explicite quand la source est morte : l'appelant essaie alors
 * le miroir suivant au lieu d'abandonner tout le téléchargement.
 */
async function downloadFromSourceCandidate(item, candidate, downloadDir, sender) {
  const provider = candidate.provider || resolveProviderForUrl(candidate.url);
  const url = candidate.url;
  const budgetMs = SOURCE_RESOLVE_TIMEOUT_MS[provider] || DEFAULT_RESOLVE_TIMEOUT_MS;
  throwIfItemAborted(item);
  //[correctif pause] la résolution (navigateur headless, jusqu'à 75 s) cède à la pause
  const resolved = await raceItemAbort(item, (async () => {
  let resolved;

  if (provider === 'direct') {
    const probe = await probeDirectFile(url, {});
    if (!probe.ok) throw new Error(`lien direct inutilisable (${probe.reason})`);
    resolved = { directLink: url, requestHeaders: {}, filename: probe.filename || '' };
  } else if (provider === 'pixeldrain') {
    resolved = resolvePixeldrainDirectLink(url);
  } else if (provider === 'buzzheavier') {
    resolved = await withTimeout(resolveBuzzheavierDownload(url), budgetMs, 'Buzzheavier');
  } else if (provider === 'megadb') {
    resolved = await withTimeout((async () => {
      try {
        return await resolveMegadbDownload(url);
      } catch (firstError) {
        //Le scraper Playwright rate parfois la capture du lien : une seconde
        //passe suffit, et seulement dans ce cas précis.
        if (!/No se pudo capturar/i.test(String(firstError?.message || ''))) throw firstError;
        return resolveMegadbDownload(url);
      }
    })(), budgetMs, 'MegaDB');
  } else if (provider === 'rootz') {
    resolved = await withTimeout(resolveRootzDownload(url), budgetMs, 'Rootz');
  } else if (provider === 'ankergames') {
    resolved = await withTimeout(resolveAnkerGamesDownload(url), budgetMs, 'AnkerGames');
  } else if (provider === 'gofile') {
    const contentId = parseGoFileId(url);
    if (!contentId) throw new Error('GoFile URL inválida');
    resolved = await withTimeout((async () => {
      const alternateCdnLink = await getAlternateCdnDownloadLinkIfAvailable(contentId).catch(() => null);
      const directLink = alternateCdnLink || await getGoFileDirectLink(contentId);
      if (!directLink) throw new Error('No se encontró el enlace directo de GoFile');
      return { directLink, requestHeaders: {}, filename: '', useGoFileAuth: !alternateCdnLink };
    })(), budgetMs, 'GoFile');
  } else {
    throw new Error(`fournisseur non pris en charge (${provider})`);
  }
  return resolved;
  })());
  throwIfItemAborted(item);

  return downloadFile({
    directUrl: resolved.directLink,
    title: item.title,
    sender,
    downloadId: item.id,
    controller: item.controller,
    resumeFrom: candidate.url === item.sourceUrl ? (item.received || 0) : 0,
    useGoFileAuth: Boolean(resolved.useGoFileAuth),
    requestHeaders: resolved.requestHeaders || {},
    preferredFileName: resolved.filename || '',
    gameName: item.gameName || item.title,
    downloadDir
  });
}

/** « 147.4 GB » → octets, pour une barre de progression globale. */
// [rework] implémentation unique et testée (download-progress.js), mêmes unités binaires que la fenêtre
function sizeLabelToBytes(label) {
  return downloadProgress.sizeLabelToBytes(label);
}

/**
 * Télécharge une archive multi-parties (part01.rar, part02.rar…) publiée en
 * liens directs. Chaque partie est un gros fichier : `downloadFile` ouvre
 * plusieurs connexions dessus, et la progression reste globale.
 * Retourne le chemin de la première partie (7z retrouve les suivantes).
 */
async function downloadMultipart(item, downloadDir, sender) {
  const parts = (Array.isArray(item.parts) ? item.parts : []).filter((part) => part?.url);
  if (!parts.length) return null;

  const grandTotal = Number(item.partsTotalBytes) || sizeLabelToBytes(item.fileSize);
  const partConcurrency = Math.min(HOSTER_PARALLEL_PARTS, parts.length);
  //Budget global réparti : 8 parties x 24 connexions ; moins de parties => plus
  //de connexions chacune (plafond 64). maxSegmentsForUrl ramène à 16 / 6 les
  //hébergeurs qui ne supportent pas ce volume.
  const segmentsPerPart = Math.max(16, Math.min(64, Math.floor(HOSTER_CONNECTION_BUDGET / partConcurrency)));

  item.partPaths = [];
  item.downloadDir = downloadDir;
  item.path = downloadDir;
  if (grandTotal > 0) item.total = grandTotal;

  const batchController = new AbortController();
  const onParentAbort = () => batchController.abort();
  if (item.controller?.signal) {
    if (item.controller.signal.aborted) batchController.abort();
    else item.controller.signal.addEventListener('abort', onParentAbort, { once: true });
  }

  const partReceived = new Array(parts.length).fill(0);
  // [rework] taille réelle de chaque partie (Content-Length) : le total affiché n'est plus l'annonce du catalogue
  const partTotals = new Array(parts.length).fill(0);
  const realTotal = () => downloadProgress.reconcileMultipartTotal({
    announced: grandTotal,
    partTotals,
    partCount: parts.length,
    received: partReceived.reduce((sum, n) => sum + n, 0)
  });
  const partConnections = new Array(parts.length).fill(0);
  const completedPaths = new Array(parts.length).fill(null);
  const resolvedPromises = new Array(parts.length).fill(null);
  let completedParts = 0;
  let nextIndex = 0;
  let lastEmit = 0;
  const speedWindow = [];

  const checkAborted = () => {
    if (item.abortReason || item.controller?.signal?.aborted || batchController.signal.aborted) {
      const err = new Error(item.abortReason || 'aborted');
      err.name = 'AbortError';
      throw err;
    }
  };

  const emitMultipartProgress = (force = false) => {
    if (item.abortReason || item.controller?.signal?.aborted) return;
    const now = Date.now();
    if (!force && (now - lastEmit) < 400) return;
    lastEmit = now;

    const totalReceived = partReceived.reduce((sum, n) => sum + n, 0);
    const totalConnections = partConnections.reduce((sum, n) => sum + n, 0);

    speedWindow.push({ t: now, bytes: totalReceived });
    while (speedWindow.length > 2 && (now - speedWindow[0].t) > 2500) speedWindow.shift();
    const oldest = speedWindow[0];
    const span = (now - oldest.t) / 1000;
    const speedBps = span > 0 ? Math.max(0, (totalReceived - oldest.bytes) / span) : 0;

    item.received = totalReceived;
    const reconciledTotal = realTotal();
    if (reconciledTotal > 0) item.total = reconciledTotal;

    sendToAll('downloads:progress', {
      id: item.id,
      status: 'downloading',
      received: totalReceived,
      total: item.total || 0,
      path: downloadDir,
      speedBps,
      connections: totalConnections,
      multipartPart: Math.min(parts.length, completedParts + 1),
      multipartParts: parts.length
    });
  };

  let resolveChain = Promise.resolve();
  const resolveSerialized = (fn) => {
    const next = resolveChain.then(fn, fn);
    resolveChain = next.catch(() => undefined);
    return next;
  };

  const resolvePart = (index) => {
    if (resolvedPromises[index]) return resolvedPromises[index];
    const part = parts[index];
    const provider = resolveProviderForUrl(part.url);
    if (provider === 'torrent') {
      return Promise.reject(new Error('partie HTTP invalide (magnet)'));
    }
    const budgetMs = SOURCE_RESOLVE_TIMEOUT_MS[provider] || DEFAULT_RESOLVE_TIMEOUT_MS;
    resolvedPromises[index] = resolveSerialized(async () => {
      let lastError = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        checkAborted();
        try {
          //[correctif pause] une résolution (jusqu'à 30 s) ne retarde plus la pause
          const res = await raceItemAbort(item, withTimeout(
            resolveDownloadSourceLink(provider, part.url),
            Math.max(budgetMs, 30000),
            `partie ${index + 1}`
          ), batchController.signal);
          logDownloadDebug(`[multipart] resolvePart(${index + 1}) ok: ${String(res?.directLink || '').slice(0, 80)}`);
          return res;
        } catch (error) {
          lastError = error;
          if (item.abortReason || item.controller?.signal?.aborted || batchController.signal.aborted) throw error;
          logDownloadDebug(`[multipart] resolvePart(${index + 1}) attempt ${attempt} fail: ${error?.message || error}`);
          console.warn(`[multipart] partie ${index + 1}, tentative ${attempt}/3 :`, error?.message || error);
          await raceItemAbort(item, new Promise((resolve) => setTimeout(resolve, 1500 * attempt)), batchController.signal);
        }
      }
      throw lastError || new Error(`partie ${index + 1} introuvable`);
    });
    //Évite une UnhandledPromiseRejection si un pré-chargement échoue avant qu'un worker ne le consomme.
    resolvedPromises[index].catch(() => undefined);
    return resolvedPromises[index];
  };

  const runPart = async (index) => {
    checkAborted();
    const part = parts[index];
    console.log(`[multipart] partie ${index + 1}/${parts.length} : ${part.url.slice(0, 100)}`);
    const resolved = await resolvePart(index);
    checkAborted();

    //Pré-résout les parties suivantes à l'avance pour enchaîner sans temps mort.
    for (let offsetAhead = 0; offsetAhead < 3; offsetAhead += 1) {
      const aheadIndex = index + partConcurrency + offsetAhead;
      if (aheadIndex < parts.length && !batchController.signal.aborted) {
        resolvePart(aheadIndex);
      }
    }

    const partName = safeFileName(part.filename || resolved.filename || `part${String(index + 1).padStart(2, '0')}.rar`);
    const existingPath = path.join(downloadDir, partName);
    const existingStat = await fs.promises.stat(existingPath).catch(() => null);
    let partSize = 0;
    if (existingStat?.isFile() && existingStat.size > 0) {
      partSize = await raceItemAbort(item, probeSourceLength(resolved.directLink, { timeoutMs: 10000 }).catch(() => 0), batchController.signal);
      //Reprise : une partie déjà complète n'est pas retéléchargée.
      if (!partSize || existingStat.size === partSize) {
        console.log(`[multipart] partie ${index + 1} déjà présente (${existingStat.size} o)`);
        partReceived[index] = existingStat.size;
        partTotals[index] = existingStat.size;
        partConnections[index] = 0;
        completedPaths[index] = existingPath;
        item.partPaths.push(existingPath);
        completedParts += 1;
        emitMultipartProgress(true);
        return;
      }
    }

    let dest = null;
    let lastError = null;
    let current = resolved;
    //Jeton CDN expiré en cours de route : nouveau lien, sans perdre l'écrit.
    const refreshPartUrl = async () => {
      checkAborted();
      resolvedPromises[index] = null;
      const fresh = await resolvePart(index);
      logDownloadDebug(`[multipart] partie ${index + 1} : lien renouvelé`);
      return fresh?.directLink || null;
    };
    for (let attempt = 1; attempt <= 3 && !dest; attempt += 1) {
      checkAborted();
      if (attempt > 1) {
        //Un nouvel essai repart d'un lien frais : l'ancien a peut-être expiré.
        try {
          resolvedPromises[index] = null;
          current = await resolvePart(index);
        } catch (resolveErr) {
          lastError = resolveErr;
          continue;
        }
      }
      try {
        dest = await downloadFile({
          directUrl: current.directLink,
          title: partName,
          sender,
          downloadId: item.id,
          controller: batchController,
          useGoFileAuth: Boolean(current.useGoFileAuth),
          requestHeaders: current.requestHeaders || {},
          preferredFileName: partName,
          gameName: item.gameName || item.title,
          downloadDir,
          maxSegments: segmentsPerPart,
          refreshUrl: refreshPartUrl,
          suppressActiveMutation: true,
          onPartProgress: (payload) => {
            if (typeof payload?.received === 'number') {
              partReceived[index] = payload.received;
            }
            if (typeof payload?.total === 'number' && payload.total > 0) {
              partTotals[index] = payload.total;
            }
            if (typeof payload?.connections === 'number') {
              partConnections[index] = payload.connections;
            }
            emitMultipartProgress();
          }
        });
      } catch (error) {
        lastError = error;
        partConnections[index] = 0;
        if (item.abortReason || item.controller?.signal?.aborted || batchController.signal.aborted || error?.name === 'AbortError') {
          throw error;
        }
        partReceived[index] = 0;
        logDownloadDebug(`[multipart] partie ${index + 1}, téléchargement ${attempt}/3 échoué : ${error?.message || error}`);
        console.warn(`[multipart] partie ${index + 1}, téléchargement ${attempt}/3 :`, error?.message || error);
        await raceItemAbort(item, new Promise((resolve) => setTimeout(resolve, 2000 * attempt)), batchController.signal);
      }
    }
    if (!dest) throw lastError || new Error(`partie ${index + 1} incomplète`);

    const actual = partSize || (await fs.promises.stat(dest).catch(() => null))?.size || partReceived[index] || 0;
    partReceived[index] = actual;
    if (actual > 0) partTotals[index] = actual;
    partConnections[index] = 0;
    completedPaths[index] = dest;
    item.partPaths.push(dest);
    completedParts += 1;
    emitMultipartProgress(true);
  };

  sendToAll('downloads:progress', {
    id: item.id,
    status: 'downloading',
    received: 0,
    total: grandTotal || 0,
    path: downloadDir,
    connections: 0,
    multipartPart: 1,
    multipartParts: parts.length
  });

  try {
    //[correctif pause] on attend que TOUTES les parties aient rendu la main
    //(sockets fermées, points de contrôle écrits) : une reprise trop rapide
    //rouvrait sinon un .part encore utilisé par l'ancien téléchargement.
    let firstError = null;
    const workers = Array.from({ length: partConcurrency }, async () => {
      try {
        while (true) {
          checkAborted();
          const index = nextIndex;
          nextIndex += 1;
          if (index >= parts.length) return;
          await runPart(index);
        }
      } catch (error) {
        if (!firstError) firstError = error;
        batchController.abort();
      }
    });
    await Promise.all(workers);
    if (firstError) throw firstError;
  } catch (error) {
    batchController.abort();
    throw error;
  } finally {
    if (item.controller?.signal) {
      item.controller.signal.removeEventListener('abort', onParentAbort);
    }
  }

  const orderedPaths = completedPaths.filter(Boolean);
  item.partPaths = orderedPaths;
  // [rework] toutes les parties sont là : le total devient la somme exacte des fichiers
  const doneBytes = partReceived.reduce((sum, n) => sum + n, 0);
  if (doneBytes > 0) {
    item.partsTotalBytes = doneBytes;
    item.total = doneBytes;
    item.received = doneBytes;
  }
  return orderedPaths[0] || null;
}

function startDownloadItem(item, sender) {
  if (!item.__debutRework) item.__debutRework = Date.now();   // [rework] « Arrêter » ne supprime que ce qui a été créé depuis
  const runPromise = runDownloadItem(item, sender);
  item.runPromise = runPromise;
  return runPromise;
}

async function runDownloadItem(item, sender) {
  activeDownload = item;
  lastAbortReason = item.abortReason || null;
  item.convergeFailures = new Set();
  item.convergeErrors = new Map();
  activeDownload.status = 'resolving';
  sendToAll('downloads:progress', { id: item.id, status: 'resolving' });
  sendQueueUpdate();
  logDownloadDebug(`[start] id=${item.id} title=${item.title} provider=${item.provider} parts=${item.parts?.length || 0} pageUrl=${item.pageUrl || ''} sourceUrl=${String(item.sourceUrl || '').slice(0, 80)}`);

  try {
    let dest = null;
    const downloadDir = item.downloadDir || item.path || getDownloadDir(item.gameName || item.title);

    //[design] Une page de repack expose ses parties directes (part01.rar…) :
    //le HTTP multi-connexions sature la ligne, là où un torrent de 147 Go
    //dépend du nombre de pairs et peut plafonner à quelques Mo/s. On résout les
    //parties à la volée pour les entrées de catalogue créées avant cette version.
    if ((!Array.isArray(item.parts) || !item.parts.length) && !item.pageUrl) {
      try {
        const itemHash = parseMagnetInfoHash(item.sourceUrl) || parseMagnetInfoHash(item.torrentUrl);
        const normTitle = String(item.title || '').toLowerCase().replace(/\s+/g, ' ').trim();
        const customMatch = (customDownloads.list() || []).find((entry) => {
          if (!entry?.pageUrl && !(Array.isArray(entry?.parts) && entry.parts.length)) return false;
          if (itemHash && Array.isArray(entry.uris) && entry.uris.some((u) => parseMagnetInfoHash(u) === itemHash)) {
            return true;
          }
          const entryTitle = String(entry.title || '').toLowerCase().replace(/\s+/g, ' ').trim();
          return normTitle && entryTitle && entryTitle === normTitle;
        });
        if (customMatch) {
          if (Array.isArray(customMatch.parts) && customMatch.parts.length) {
            item.parts = customMatch.parts;
          }
          if (customMatch.pageUrl) {
            item.pageUrl = customMatch.pageUrl;
          }
          logDownloadDebug(`[start] matched customDownloads entry: pageUrl=${item.pageUrl || ''} parts=${item.parts?.length || 0}`);
        }
      } catch { /*ignore*/ }
    }

    if (!Array.isArray(item.parts) || !item.parts.length) {
      if (item.pageUrl) {
        try {
          const resolvedPage = await raceItemAbort(item, customDownloads.resolveRepackPage(item.pageUrl));
          if (resolvedPage.ok && Array.isArray(resolvedPage.parts) && resolvedPage.parts.length) {
            item.parts = resolvedPage.parts;
            item.partsTotalBytes = item.partsTotalBytes
              || sizeLabelToBytes(resolvedPage.entry?.fileSize || item.fileSize);
            console.log(`[multipart] ${item.parts.length} parties HTTP résolues depuis ${item.pageUrl}`);
            logDownloadDebug(`[start] resolveRepackPage ok: ${item.parts.length} parts`);
          } else {
            logDownloadDebug(`[start] resolveRepackPage empty/fail: ok=${resolvedPage?.ok} parts=${resolvedPage?.parts?.length || 0}`);
          }
        } catch (error) {
          //[correctif pause] pause pendant « résolution des liens » : on s'arrête là
          if (item.abortReason || error?.name === 'AbortError') throw error;
          logDownloadDebug(`[start] resolveRepackPage error: ${error?.message || error}`);
          console.warn('[multipart] résolution de la page impossible :', error?.message || error);
        }
      }
    }

    throwIfItemAborted(item);
    if (item.parts?.length) {
      try {
        dest = await downloadMultipart(item, downloadDir, sender);
        if (dest) item.usedMultipart = true;
      } catch (error) {
        if (item.abortReason || item.controller?.signal?.aborted || error?.name === 'AbortError') throw error;
        //Des parties déjà téléchargées rendraient l'extraction du torrent
        //ambiguë : on s'arrête avec l'erreur réelle plutôt que de mélanger.
        if (item.partPaths?.length) throw error;
        logDownloadDebug(`[start] downloadMultipart failed, fallback: ${error?.message || error}`);
        console.warn('[multipart] échec, repli sur le torrent/HTTP :', error?.message || error);
        item.parts = null;
      }
    }

    //[design] Les sources fournies par la bibliothèque peuvent collaborer sur un seul fichier.
    if (!dest && item.provider !== 'torrent') {
      //Priorité au swarm dès qu'un torrent est publié pour ce jeu : un essaim
      //sature la ligne mieux que des hébergeurs bridés par connexion. Sans pair
      //(ou trop lent), on abandonne et on repasse sur les sources HTTP — voir
      //tryTorrentFirst, qui vérifie d'abord que le torrent a la même taille.
      //Une reprise (des octets déjà reçus) ne remet pas le torrent en concurrence :
      //le P2P repartirait de zéro et le fichier HTTP est déjà bien avancé.
      //[correctif pause] un torrent mis en pause reprend en torrent.
      if (item.torrentUrl && (!((item.received || 0) > 0) || item.torrentFirstPaused)) {
        dest = await tryTorrentFirst(item, downloadDir);
      }
      if (!dest) {
        dest = await downloadFromConvergedMirrors(item, downloadDir);
      }
    }

    if (!dest && item.provider === 'torrent') {
      logDownloadDebug(`[start] starting downloadTorrent`);
      dest = await downloadTorrent({
        torrentUrl: item.sourceUrl,
        title: item.title,
        downloadId: item.id,
        item,
        downloadDir: downloadDir,
        safeFileName,
        onProgress: (payload) => sendToAll('downloads:progress', {
          ...payload,
          connections: typeof payload?.connections === 'number' ? payload.connections : payload?.peers
        }),
        onQueueTick: sendQueueUpdate
      });
    } else if (!dest) {
      //[correctif] Aucun miroir ne doit condamner le téléchargement : on essaie
      //chaque source du groupe (la source cliquée puis ses jumeaux), dans
      //l'ordre des hébergeurs qui répondent. Une source morte (403 Cloudflare,
      //lien redirigé vers l'accueil du catalogue, page HTML) est sautée.
      const candidates = [];
      const seenSources = new Set();
      const pushCandidate = (url, provider) => {
        const value = String(url || '').trim();
        if (!value || seenSources.has(value)) return;
        seenSources.add(value);
        const detected = provider || resolveProviderForUrl(value);
        if (detected === 'torrent') return;
        candidates.push({ url: value, provider: detected });
      };
      pushCandidate(item.sourceUrl, item.provider);
      for (const source of item.sources || []) {
        pushCandidate(source?.url, source?.provider);
      }

      const failures = [];
      const loopDeadline = Date.now() + 75000;
      for (const candidate of orderDownloadCandidates(candidates)) {
        if (Date.now() > loopDeadline) {
          failures.push('délai global dépassé');
          break;
        }
        //Un Buzzheavier déjà tombé pendant la convergence vient de consommer son
        //budget : inutile de relancer un navigateur pour le même lien.
        if (candidate.provider === 'buzzheavier' && item.convergeFailures?.has(candidate.url)) {
          const previous = String(item.convergeErrors?.get(candidate.url) || 'échec de résolution').replace(/\s+/g, ' ').slice(0, 120);
          failures.push(`${downloadProviderLabel(candidate.provider, candidate.url)}: ${previous}`);
          console.log('[downloads] Buzzheavier déjà échoué en convergence : miroir ignoré');
          continue;
        }
        if (item.abortReason || item.controller?.signal?.aborted) {
          throw new Error(item.abortReason || 'aborted');
        }
        try {
          console.log(`[downloads] essai ${candidate.provider} : ${candidate.url.slice(0, 110)}`);
          dest = await downloadFromSourceCandidate(item, candidate, downloadDir, sender);
          if (dest) {
            if (candidate.url !== item.sourceUrl) {
              console.log(`[downloads] source de secours retenue : ${candidate.provider} (${candidate.url.slice(0, 90)})`);
              item.sourceUrl = candidate.url;
              item.provider = candidate.provider;
            }
            break;
          }
        } catch (sourceError) {
          if (item.abortReason || item.controller?.signal?.aborted || sourceError?.name === 'AbortError') {
            throw sourceError;
          }
          const detail = String(sourceError?.message || sourceError).replace(/\s+/g, ' ').slice(0, 160);
          failures.push(`${downloadProviderLabel(candidate.provider, candidate.url)}: ${detail}`);
          console.warn(`[downloads] source ${candidate.provider} indisponible : ${detail}`);
          item.received = 0;
          if (activeDownload) activeDownload.received = 0;
          //La source suivante repart de zéro : on ne mélange pas les octets.
          //[correctif 99 %] sauf un .part de convergence avec point de contrôle : c'est de l'acquis.
          try {
            for (const entry of fs.readdirSync(downloadDir)) {
              const full = path.join(downloadDir, entry);
              if (entry.endsWith('.part') && !fs.existsSync(convergeCheckpointPath(full))) fs.unlinkSync(full);
            }
          } catch { /*ignore*/ }
        }
      }
      if (!dest) {
        throw new Error(`Aucune source n'a pu télécharger le fichier — ${failures.join(' | ') || 'aucune source fournie'}`);
      }
    }

    let finalPath = dest;
    // [rework] phase « Vérification » : toutes les parties attendues sont présentes et
    // pèsent bien ce que le serveur a annoncé (sinon 7z échouerait au bout d'une heure).
    item.status = 'verifying';
    sendToAll('downloads:progress', { id: item.id, status: 'verifying', received: item.received || 0, total: item.total || 0 });
    sendQueueUpdate();
    if (item.usedMultipart && Array.isArray(item.partPaths)) {
      let onDisk = 0;
      for (const partPath of item.partPaths) {
        const st = await fs.promises.stat(partPath).catch(() => null);
        if (!st?.isFile() || st.size === 0) throw new Error(`Partie manquante après téléchargement : ${path.basename(partPath)}`);
        onDisk += st.size;
      }
      if (onDisk > 0) {
        item.total = onDisk;
        item.received = onDisk;
      }
    }
    try {
      if (!item.usedMultipart && (item.provider === 'torrent' || item.usedTorrent)) {
        const processed = await maybeProcessOnlineFixTorrent(dest, sender, item);
        if (processed) {
          finalPath = processed;
        } else {
          const torrentExtracted = await maybeExtractTorrentArchive(dest, sender, item);
          if (torrentExtracted) finalPath = torrentExtracted;
        }
      } else {
        const extracted = await extractArchive(dest, sender, item.id);
        if (extracted) finalPath = extracted;
      }
    } catch (extractErr) {
      sendToAll('downloads:progress', {
        id: item.id,
        status: 'extract-failed',
        error: extractErr?.message || String(extractErr)
      });
      throw extractErr;
    }
    //Les parties ont servi à l'extraction : on libère les 147 Go de RAR.
    //[rework] seulement si l'extraction a vraiment eu lieu (finalPath = dossier extrait) :
    //une archive non reconnue est conservée.
    if (item.usedMultipart && Array.isArray(item.partPaths) && finalPath !== dest) {
      noteExtractedArchives(item.id, item.partPaths); // [rework]
      for (const partPath of item.partPaths) {
        try {
          if (fs.existsSync(partPath)) {
            const size = fs.statSync(partPath).size;
            fs.unlinkSync(partPath);
            noteArchiveCleanup(item.id, size);
          }
        } catch { /*ignore*/ }
      }
    }
    const doneReceived = activeDownload?.received ?? item.received ?? 0;
    const doneTotal = activeDownload?.total ?? item.total ?? doneReceived;
    // [rework] la fenêtre dit si les archives ont été supprimées et combien d'espace a été rendu
    const cleanup = archiveCleanupByDownload.get(item.id) || null;
    archiveCleanupByDownload.delete(item.id);
    enregistrerTelechargementTermine(item, { dest, finalPath }); // [rework] registre pour la réparation des restes
    item.status = 'done';
    sendToAll('downloads:progress', {
      id: item.id,
      status: 'done',
      received: doneReceived,
      total: doneTotal,
      path: finalPath,
      speedBps: 0,
      archiveDeleted: Boolean(cleanup && cleanup.files > 0),
      freedBytes: cleanup ? cleanup.freedBytes : 0,
      extracted: finalPath !== dest
    });
    
    //NOTIFICACIÓN DE WINDOWS CUANDO SE COMPLETA LA DESCARGA + EXTRACCIÓN
    const gameName = item.gameName || item.title || 'Juego';
    if (process.platform === 'win32' && Notification.isSupported()) {
      try {
        const iconPath = path.join(__dirname, '..', 'res', 'assets', 'flash.png');
        const icon = require('electron').nativeImage.createFromPath(iconPath);
        const notification = new Notification({
          title: 'Descarga completada',
          body: `"${gameName}" se ha descargado y extraído correctamente.`,
          icon: icon.isEmpty() ? undefined : icon,
          silent: true,
          appUserModelId: 'Project Lightning'
        });
        notification.on('click', () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.show();
            mainWindow.focus();
          }
        });
        notification.show();
      } catch (notifErr) {
        console.warn('No se pudo mostrar la notificación:', notifErr);
      }
    }
    
    try {
      await suiteApresExtraction(item, finalPath, { doneReceived, doneTotal }); // [rework] partagé avec « prêt à installer »
    } catch {
      //IGNORAR LOS FALLOS DE ESCANEO DE CANDIDATOS
    }
    completedDownloads.unshift({ id: item.id, title: item.title, status: item.installing ? 'installing' : 'done' });
    if (completedDownloads.length > 5) completedDownloads.pop();
    activeDownload = null;
    sendQueueUpdate();
    startNextDownload(sender);
    return { id: item.id, path: finalPath };
  } catch (err) {
    const reason = item.abortReason || (activeDownload?.id === item.id ? activeDownload.abortReason : null) || lastAbortReason;
    if (reason === 'stopped') {
      completedDownloads.unshift({ id: item.id, title: item.title, status: 'stopped' });
      if (completedDownloads.length > 5) completedDownloads.pop();
      activeDownload = null;
      sendToAll('downloads:progress', { id: item.id, status: 'stopped' });
      sendQueueUpdate();
      startNextDownload(sender);
      return { id: item.id, status: 'stopped' };
    }
    //[correctif 99 %] échec avec acquis conservé : on le présente comme une pause (Reprendre repart du .part).
    if (reason === 'paused' || err?.name === 'AbortError' || err?.keepPartial) {
      if (err?.keepPartial) {
        logDownloadDebug(`[start] ${err.message}`);
        item.abortReason = 'paused';   // « Reprendre » (downloads:resume) exige cet état
        item.convergeResumeAttempts = 0;
        item.controller = new AbortController();
      }
      if (activeDownload) {
        activeDownload.status = 'paused';
      }
      sendToAll('downloads:progress', { id: item.id, status: 'paused' });
      sendQueueUpdate();
      return { id: item.id, status: 'paused' };
    }
    completedDownloads.unshift({ id: item.id, title: item.title, status: 'error' });
    if (completedDownloads.length > 5) completedDownloads.pop();
    activeDownload = null;
    sendToAll('downloads:progress', { id: item.id, status: 'error', error: err.message || String(err) });
    sendQueueUpdate();
    startNextDownload(sender);
    throw err;
  }
}

// [rework] Après extraction (téléchargement normal OU dossier « prêt à installer ») :
// un exécutable → bibliothèque, plusieurs → choix, un installeur FitGirl/DODI → lancement
// automatique + phase « Installation ». (Extrait tel quel de la fin de startDownloadItem.)
async function suiteApresExtraction(item, finalPath, { doneReceived = 0, doneTotal = 0 } = {}) {
  const stat = await fs.promises.stat(finalPath);
  if (!stat.isDirectory() || !item.gameId) return { kind: 'aucun' };
  const scan = await scanInstallFolder(finalPath);
  if (scan.launchers.length === 1) {
    sendToAll('downloads:exeAuto', {
      gameId: item.gameId,
      path: scan.launchers[0].path,
      installPath: finalPath
    });
    return { kind: 'exe' };
  }
  if (scan.launchers.length > 1) {
    sendToAll('downloads:exeCandidates', {
      gameId: item.gameId,
      gameName: item.gameName || item.title || '',
      installPath: finalPath,
      candidates: scan.launchers
    });
    return { kind: 'choix' };
  }
  if (!scan.installers.length) return { kind: 'aucun' };
  const gameName = item.gameName || item.title || '';
  const elegido = installerAuto.elegirInstalador(scan.installers);
  let baseDestino = destinoBaseConfig();
  //[design] Gros repack + dossier sur disque dur : SSD s'il a la place.
  try {
    const rapide = await chooseFastInstallBase(baseDestino, elegido?.path || scan.installers[0]?.path || '');
    logDownloadDebug(`[installer] destination ${rapide.base} (${rapide.reason})`);
    baseDestino = rapide.base;
  } catch { /*on garde la configuration*/ }
  const destinoJuego = installerAuto.destinoParaJuego(baseDestino, gameName);
  let auto = false;
  let autoPid = null;
  if (elegido && autoInstaladorActivo()) {
    try {
      const lanzado = await installerAuto.lanzar(elegido.path);
      if (lanzado && (lanzado.pid || lanzado.needsElevation)) {
        auto = true;
        autoPid = lanzado.pid || null;
        arrancarClicsAuto(lanzado, {
          gameId: item.gameId,
          installPath: finalPath,
          destino: destinoJuego,
          setupPath: elegido.path, // [rework] registre : repack installé ailleurs
          downloadId: item.id // [rework] fin d'installation → phase « Terminé »
        });
      }
    } catch (err) {
      console.warn('[Instalador] No se pudo lanzar setup.exe:', err && err.message || err);
    }
  }
  // [rework] phase « Installation » : le setup tourne, durée inconnue (indéterminé assumé)
  if (auto) {
    item.status = 'installing';
    item.installing = true;
    sendToAll('downloads:progress', { id: item.id, status: 'installing', received: doneReceived, total: doneTotal, path: finalPath, speedBps: 0 });
  }
  sendToAll('downloads:installerRequired', {
    gameId: item.gameId,
    gameName,
    installPath: finalPath,
    installers: scan.installers,
    auto,
    autoPid,
    autoPath: auto ? elegido.path : null,
    autoDisponible: autoInstaladorActivo(),
    destinoBase: baseDestino,
    destino: destinoJuego
  });
  return { kind: 'installeur', auto };
}

// ══════════════════════════════════════════════════════════════
// [rework] DÉJÀ TÉLÉCHARGÉ — PRÊT À INSTALLER
// Le dossier du jeu (dossier de téléchargement + nom nettoyé, comme downloads:start)
// contient déjà un repack décompressé (setup.exe + fg-*.bin / DODI) ou des archives
// complètes : on ne retélécharge pas. Détection : ready-install.js (testée).
// ══════════════════════════════════════════════════════════════
let installationLocale = null; // { id, title, status } pendant la décompression / le lancement

function dossiersCandidatsJeu({ downloadPath = '', gameNames = [], installPath = '' } = {}) {
  const base = String(downloadPath || '').trim() || getDefaultDownloadBase();
  const out = [];
  const vus = new Set();
  const add = (p) => {
    if (!p) return;
    const k = path.resolve(String(p)).toLowerCase();
    if (vus.has(k)) return;
    vus.add(k);
    out.push(path.resolve(String(p)));
  };
  for (const name of (Array.isArray(gameNames) ? gameNames : [gameNames])) {
    const safe = safeGameFolderName(name);
    if (safe) add(path.join(base, safe));
  }
  if (String(installPath || '').trim()) add(String(installPath).trim());
  return out;
}

/** Lecteur (« C: ») et espace libre d'un dossier, même s'il n'existe pas encore. */
async function infoLecteur(wanted) {
  let probe = path.resolve(String(wanted || '') || getDefaultDownloadBase());
  for (let i = 0; i < 32 && !fs.existsSync(probe); i += 1) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  const root = path.parse(path.resolve(String(wanted || probe))).root;
  const drive = process.platform === 'win32' ? root.replace(/[\\/]+$/, '') : root;
  try {
    const st = await fs.promises.statfs(probe);
    const freeBytes = Number(st.bavail) * Number(st.bsize);
    return { drive, freeBytes: Number.isFinite(freeBytes) ? freeBytes : null };
  } catch {
    return { drive, freeBytes: null };
  }
}

async function detecterJeuLocal(payload = {}) {
  const sevenZip = leftoverCleanupRun.resolveSevenZip();
  for (const dir of dossiersCandidatsJeu(payload)) {
    let st = null;
    try { st = await fs.promises.stat(dir); } catch { /*absent*/ }
    if (!st?.isDirectory()) continue;
    const res = await readyInstall.inspectLocalGame({ gameDir: dir, sevenZip });
    delete res.verifications;
    if (res.state !== 'aucun') return res;
  }
  return { state: 'aucun' };
}

ipcMain.handle('downloads:localState', async (_event, payload = {}) => {
  try {
    const res = await detecterJeuLocal(payload);
    if (res.state === 'aucun') return { ok: true, state: 'aucun' };
    const disk = await infoLecteur(res.gameDir);
    let installBase = destinoBaseConfig();
    if (res.setupPath) {
      try { installBase = (await chooseFastInstallBase(installBase, res.setupPath)).base; } catch { /*configuration*/ }
    }
    const inst = await infoLecteur(installBase);
    const sameDrive = String(disk.drive).toLowerCase() === String(inst.drive).toLowerCase();
    return { ok: true, ...res, drive: disk.drive, freeBytes: disk.freeBytes, installBase, installDrive: inst.drive, installFreeBytes: inst.freeBytes, sameDrive, busy: Boolean(activeDownload || installationLocale) };
  } catch (error) {
    return { ok: false, state: 'aucun', error: String(error?.message || error) };
  }
});

async function executerInstallationLocale(item, found, sender) {
  const userData = app.getPath('userData');
  let finalPath = found.gameDir;
  try {
    sendToAll('downloads:progress', { id: item.id, title: item.title, status: 'verifying', path: found.gameDir, received: 0, total: 0, speedBps: 0 });
    if (found.state === 'archives-a-extraire' && !found.alreadyExtracted) {
      item.status = 'extracting';
      sendQueueUpdate();
      //Même extraction qu'après un téléchargement (phases, vérification, suppression des volumes).
      const out = await extractArchive(found.firstArchive, sender, item.id, { deleteArchive: true });
      if (!out) throw new Error('Décompression impossible');
      finalPath = out;
    }
    item.status = 'verifying';
    sendQueueUpdate();
    // Point 4 : volumes prouvés redondants supprimés AVANT l'installeur (journal nettoyage.log).
    const { racines } = cibleNettoyage();
    const report = await leftoverCleanupRun.runCleanup({
      targets: [{ name: item.gameName || path.basename(found.gameDir), gameDir: found.gameDir, game: null, record: null }],
      userDataDir: userData,
      sevenZip: leftoverCleanupRun.resolveSevenZip(),
      forbiddenDirs: racines.filter((r) => path.resolve(r).toLowerCase() !== path.resolve(found.gameDir).toLowerCase()),
      reason: 'avant installation'
    });
    const extraites = archiveCleanupByDownload.get(item.id) || null;
    archiveCleanupByDownload.delete(item.id);
    const freedBytes = report.totalBytes + (extraites ? extraites.freedBytes : 0);
    enregistrerTelechargementTermine(item, { dest: found.gameDir, finalPath });
    item.status = 'done';
    sendToAll('downloads:progress', {
      id: item.id, status: 'done', received: 0, total: 0, path: finalPath, speedBps: 0,
      archiveDeleted: freedBytes > 0, freedBytes, extracted: finalPath !== found.gameDir || found.state === 'archives-a-extraire'
    });
    if (report.totalBytes > 0) {
      envoyerResultatNettoyage({ games: [{ name: item.gameName, freedBytes: report.totalBytes, files: report.games.reduce((s, g) => s + g.deleted.length, 0) }], totalBytes: report.totalBytes, reason: 'avant installation' });
    }
    await suiteApresExtraction(item, finalPath, { doneReceived: 0, doneTotal: 0 });
    completedDownloads.unshift({ id: item.id, title: item.title, status: item.installing ? 'installing' : 'done' });
  } catch (error) {
    console.warn('[pret-a-installer] échec :', error?.message || error);
    sendToAll('downloads:progress', { id: item.id, status: 'error', error: String(error?.message || error) });
    completedDownloads.unshift({ id: item.id, title: item.title, status: 'error' });
  } finally {
    if (completedDownloads.length > 5) completedDownloads.pop();
    installationLocale = null;
    sendQueueUpdate();
    startNextDownload(sender || getAnySender());
  }
}

ipcMain.handle('downloads:installLocal', async (event, { gameId = null, gameName = '', title = '', downloadPath = '', gameNames = [], installPath = '' } = {}) => {
  if (installationLocale) return { ok: false, error: 'DEJA_EN_COURS' };
  if (activeDownload || completedDownloads.some((d) => d && d.status === 'installing')) return { ok: false, error: 'OCCUPE' };
  //Le chemin n'est jamais pris tel quel du renderer : on redétecte.
  const found = await detecterJeuLocal({ downloadPath, gameNames: [gameName, ...(Array.isArray(gameNames) ? gameNames : [])], installPath });
  if (!['pret-a-installer', 'archives-a-extraire'].includes(found.state)) return { ok: false, error: 'RIEN_A_INSTALLER', state: found.state };
  const item = { id: `local-${Date.now()}`, title: title || gameName || path.basename(found.gameDir), gameId, gameName: gameName || title, downloadDir: found.gameDir, status: 'verifying', local: true };
  installationLocale = item;
  sendQueueUpdate();
  void executerInstallationLocale(item, found, event.sender || getAnySender());
  return { ok: true, id: item.id, state: found.state, gameDir: found.gameDir };
});

function startNextDownload(sender) {
  if (activeDownload || installationLocale || downloadQueue.length === 0) return;
  const next = downloadQueue.shift();
  if (!next) return;
  startDownloadItem(next, sender);
}

ipcMain.handle('app:check-ankergames-deps', async () => {
  return checkAnkerGamesDependencies();
});

ipcMain.handle('downloads:start', async (event, { gofileUrl, sourceUrl: sourceUrlParam, sources: extraSources, title, gameId, gameName, downloadPath, forceConverge, torrentUrl, torrentUrls, parts, pageUrl, partsTotalBytes, fileSize }) => {
  const usableParts = (Array.isArray(parts) ? parts : [])
    .map((part) => ({ url: String(part?.url || part || '').trim(), filename: String(part?.filename || '').trim() }))
    .filter((part) => /^https?:\/\//i.test(part.url));
  let sourceUrl = String(sourceUrlParam || gofileUrl || '').trim();
  //Une page peut ne publier que des parties directes (aucun magnet).
  if (!sourceUrl && usableParts.length) sourceUrl = usableParts[0].url;
  if (!sourceUrl) throw new Error('URL de descarga inválida');
  const provider = resolveProviderForUrl(sourceUrl);

  //[design] Torrent du même jeu : proposé en priorité par le mode multi-source.
  //Plusieurs magnets peuvent désigner le même contenu : mergeTorrentCandidates
  //ne les fusionne que si leur info-hash est identique (preuve d'identité) et
  //écarte tout torrent différent au lieu de mélanger deux éditions.
  const torrentCandidates = [String(torrentUrl || '').trim()];
  if (Array.isArray(torrentUrls)) {
    for (const candidate of torrentUrls) torrentCandidates.push(String(candidate || '').trim());
  }
  const usableTorrents = torrentCandidates.filter((candidate) => (
    /^magnet:\?/i.test(candidate) || /\.torrent(\?|#|$)/i.test(candidate)
  ));
  const torrentSelection = mergeTorrentCandidates(usableTorrents);
  for (const rejected of torrentSelection.rejected) {
    console.warn(`[torrent] écarté (${rejected.reason}) : ${String(rejected.url).slice(0, 90)}`);
  }
  if (torrentSelection.merged > 1) {
    console.log(`[torrent] ${torrentSelection.merged} magnets identiques fusionnés (info-hash ${torrentSelection.infoHash.slice(0, 12)}…)`);
  }
  const torrentSource = torrentSelection.url;

  //[design] Sources jumelles : même fichier publié sur d'autres sources/hébergeurs.
  const convergedSources = [];
  if (Array.isArray(extraSources)) {
    const seenSources = new Set([sourceUrl]);
    for (const entry of extraSources) {
      const url = String(typeof entry === 'string' ? entry : entry?.url || '').trim();
      if (!url || seenSources.has(url)) continue;
      seenSources.add(url);
      const entryProvider = resolveProviderForUrl(url);
      if (entryProvider === 'torrent') continue;
      convergedSources.push({ url, provider: entryProvider });
      if (convergedSources.length >= CONVERGED_SOURCE_LIMIT) break;
    }
  }
  const downloadId = `dl-${Date.now()}`;
  
  //Determinar la ruta de descarga final
  //Si hay ruta personalizada, se usa tal cual (es la ruta completa donde descargar)
  //Si no hay ruta personalizada, usar la ruta por defecto según la plataforma
  let basePath = downloadPath?.trim() || '';
  if (!basePath) {
    basePath = getDefaultDownloadBase();
  }
  
  //Crear el nombre de la carpeta del juego (sanitizado)
  //Priorizar gameName (nombre del juego) sobre title (nombre del archivo)
  const gameFolderName = safeGameFolderName(gameName || title || `game-${downloadId}`);
  const finalDownloadPath = path.join(basePath, gameFolderName);
  
  //ASEGURAR QUE LA CARPETA DEL JUEGO EXISTE
  try {
    await fs.promises.mkdir(finalDownloadPath, { recursive: true });
  } catch (err) {
    console.error('[downloads] No se pudo crear carpeta de descargas:', err?.message || err);
    //SI FALLA, INTENTAR CON LA RUTA POR DEFECTO SEGÚN PLATAFORMA
    const defaultBase = getDefaultDownloadBase();
    const fallbackPath = path.join(defaultBase, gameFolderName);
    try {
      await fs.promises.mkdir(fallbackPath, { recursive: true });
    } catch (fallbackErr) {
      console.error('[downloads] No se pudo crear carpeta de descargas por defecto:', fallbackErr?.message || fallbackErr);
    }
  }
  
  const item = {
    id: downloadId,
    controller: new AbortController(),
    abortReason: null,
    path: finalDownloadPath, //RUTA DE LA CARPETA BASE DE LA DESCARGA
    downloadDir: finalDownloadPath, //CARPETA DONDE SE GUARDARÁN LOS ARCHIVOS/ARCHIVO TEMPORAL
    sourceUrl,
    provider,
    sources: convergedSources,
    parts: usableParts,
    pageUrl: String(pageUrl || '').trim(),
    partsTotalBytes: Number(partsTotalBytes) || 0,
    fileSize: String(fileSize || '').trim(),
    //Le bouton multi-source demande explicitement toutes les sources :
    //on ne court-circuite pas la convergence par la mesure de saturation.
    forceConverge: forceConverge === true,
    torrentUrl: torrentSource,
    usedTorrent: false,
    title,
    gameId: gameId ?? null,
    gameName: gameName || '',
    received: 0,
    total: 0,
    status: 'queued'
  };

  if (activeDownload || installationLocale) { // [rework] installation locale en cours : file d'attente
    downloadQueue.push(item);
    sendQueueUpdate();
    return { id: downloadId, status: 'queued' };
  }

  const sender = event.sender || getAnySender();
  return startDownloadItem(item, sender);
});

//[design] Un téléchargement « torrent » qui a basculé sur les sources HTTP (multi-parties) n'est plus un torrent.
function isActiveTorrentItem(item) {
  return Boolean(item && (
    item.torrentInstance
    || item.torrentClient
    //[correctif pause] moteur natif : torrent lancé par tryTorrentFirst (mode multi-source)
    || item.torrentStarted
    || typeof item.torrentReject === 'function'
    || (item.provider === 'torrent' && !item.usedMultipart && !(Array.isArray(item.parts) && item.parts.length > 0))
  ));
}

ipcMain.handle('downloads:pause', async () => {
  if (!activeDownload) return false;
  const item = activeDownload;
  item.abortReason = 'paused';
  lastAbortReason = 'paused';
  item.status = 'paused';

  //[correctif pause] toujours couper le contrôleur : les attentes de la phase
  //« résolution » et le HTTP d'un torrent en repli s'arrêtent aussi.
  item.controller?.abort();
  item.downloadReadable?.destroy();
  if (isActiveTorrentItem(item)) {
    //Moteur natif occupé : la pause ne doit pas bloquer l'interface.
    await Promise.race([
      destroyTorrentDownload(item, { destroyStore: false }).catch((error) => {
        console.warn('[torrent] pause :', error?.message || error);
      }),
      new Promise((resolve) => setTimeout(resolve, 2000))
    ]);
  }

  if (activeDownload === item && item.abortReason === 'paused') {
    sendToAll('downloads:progress', { id: item.id, status: 'paused' });
  }
  sendQueueUpdate();
  return true;
});

ipcMain.handle('downloads:resume', async (event) => {
  if (
    !activeDownload ||
    activeDownload.abortReason !== 'paused' ||
    activeDownload.resumePromise
  ) return false;

  const item = activeDownload;
  const previousRun = item.runPromise;
  const resumePromise = Promise.resolve().then(async () => {
    //[correctif pause] toujours attendre la fin de l'exécution précédente (torrent
    //compris) : sinon deux exécutions tournaient en parallèle après une pause
    //pendant la résolution des liens.
    if (previousRun) await previousRun.catch(() => undefined);
    if (activeDownload !== item || item.abortReason !== 'paused') return false;

    item.abortReason = null;
    lastAbortReason = null;
    if (!item.controller || item.controller.signal.aborted) {
      item.controller = new AbortController();
    }
    item.status = 'resolving';
    const sender = event.sender || getAnySender();
    item.resumePromise = null;
    return startDownloadItem(item, sender);
  });
  item.resumePromise = resumePromise;

  try {
    return await resumePromise;
  } finally {
    if (item.resumePromise === resumePromise) {
      item.resumePromise = null;
    }
  }
});

ipcMain.handle('downloads:stop', async (event) => {
  if (!activeDownload) return false;
  const item = activeDownload;
  const wasPaused = item.abortReason === 'paused';
  item.abortReason = 'stopped';
  lastAbortReason = 'stopped';
  item.status = 'stopped';
  const pathToDelete = item.path;
  const tempPath = item.downloadTempPath || (pathToDelete ? `${pathToDelete}.part` : null);
  const isTorrent = isActiveTorrentItem(item);
  const waitForStreamClose = (stream) => {
    if (!stream || stream.closed) return Promise.resolve();
    return new Promise((resolve) => stream.once('close', resolve));
  };
  const streamClosePromises = [
    waitForStreamClose(item.downloadReadable),
    waitForStreamClose(item.downloadWriteStream)
  ];

  item.controller?.abort();
  item.downloadReadable?.destroy();
  if (isTorrent) {
    await destroyTorrentDownload(item, { destroyStore: false }).catch(() => undefined);
  }

  sendToAll('downloads:progress', { id: item.id, status: 'stopped' });

  const cleanupStoppedFiles = async () => {
    await Promise.all(streamClosePromises);
    //[design] téléchargement multi-parties : ses morceaux .part et leur état sont aussi supprimés
    if (item.downloadDir && (item.usedMultipart || item.parts?.length)) {
      try {
        for (const entry of fs.readdirSync(item.downloadDir)) {
          if (entry.endsWith('.part') || entry.endsWith('.part.state.json') || entry.endsWith('.part.seg.json')) {
            try { fs.unlinkSync(path.join(item.downloadDir, entry)); } catch { /*ignore*/ }
          }
        }
      } catch { /*ignore*/ }
    }
    if (tempPath) {
      try { fs.unlinkSync(`${tempPath}.state.json`); } catch { /*ignore*/ }
      clearSegmentCheckpoint(tempPath);
    }
    for (const filePath of [tempPath, pathToDelete]) {
      if (!filePath) continue;
      try {
        // [rework] Un dossier n'est plus effacé en entier : il peut contenir un jeu déjà téléchargé ou installé
        // (« Retélécharger quand même », torrent dans le dossier du jeu). Seuls les fichiers créés par ce
        // téléchargement partent ; le dossier n'est retiré que s'il finit vide.
        const st = await fs.promises.stat(filePath).catch(() => null);
        if (st?.isDirectory()) {
          const debut = Number(item.__debutRework) || 0;
          const vider = async (dir) => {
            for (const ent of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
              const p = path.join(dir, ent.name);
              if (ent.isDirectory()) { await vider(p); await fs.promises.rmdir(p).catch(() => {}); continue; }
              const s = await fs.promises.stat(p).catch(() => null);
              if (s && debut && s.birthtimeMs >= debut - 2000) await fs.promises.unlink(p).catch(() => {});
            }
          };
          await vider(filePath);
          await fs.promises.rmdir(filePath).catch(() => {});   // seulement s'il est vide
          continue;
        }
        await fs.promises.rm(filePath, { recursive: true, force: true });
      } catch (error) {
        console.warn(`[downloads] No se pudo limpiar el archivo detenido ${filePath}:`, error);
      }
    }
  };

  if (isTorrent || wasPaused) {
    // Los torrents y las descargas ya pausadas no tienen una ejecución activa que procese el stop.
    void cleanupStoppedFiles();
    completedDownloads.unshift({ id: item.id, title: item.title, status: 'stopped' });
    if (completedDownloads.length > 5) completedDownloads.pop();
    activeDownload = null;
    sendQueueUpdate();
    startNextDownload(event.sender || getAnySender());
  } else if (item.runPromise) {
    void item.runPromise
      .catch(() => {})
      .then(cleanupStoppedFiles);
  } else {
    void cleanupStoppedFiles();
  }
  //Para el resto de proveedores (gofile/buzzheavier/rootz), el controller.abort()
  //de arriba ya hace que el fetch lance un AbortError, que el catch de
  //startDownloadItem captura y registra como 'stopped' una única vez

  return true;
});
ipcMain.handle('downloads:scanInstallFolder', async (_event, { folderPath }) => {
  return scanInstallFolder(folderPath);
});

// ── Installateur : config, lancement manuel, arrêt des clics automatiques ──
ipcMain.handle('instalador:config', () => ({
  auto: autoInstaladorActivo(),
  destinoBase: destinoBaseConfig(),
  destinoPorDefecto: installerAuto.destinoBasePorDefecto(),
  estado: installerAuto.estadoActual()
}));

ipcMain.handle('instalador:setAuto', (_event, valor) => {
  guardarEnConfig('instaladorAuto', valor !== false);
  return { auto: valor !== false };
});

ipcMain.handle('instalador:setDestino', (_event, base) => {
  const limpio = String(base || '').trim();
  guardarEnConfig('instaladorDestino', limpio);
  return { destinoBase: limpio || installerAuto.destinoBasePorDefecto() };
});

ipcMain.handle('instalador:iniciar', async (_event, { ruta, gameId = null, gameName = '', installPath = '', destinoBase = null } = {}) => {
  const target = String(ruta || '').trim();
  if (!target) return { ok: false, error: 'RUTA_VACIA' };
  try {
    let base = destinoBase === null ? destinoBaseConfig() : String(destinoBase || '').trim();
    //[design] Seulement quand on suit la configuration : un dossier choisi à la main est respecté.
    if (destinoBase === null) {
      try {
        const rapide = await chooseFastInstallBase(base, target);
        logDownloadDebug(`[installer] destination ${rapide.base} (${rapide.reason})`);
        base = rapide.base;
      } catch { /*on garde la configuration*/ }
    }
    const destino = installerAuto.destinoParaJuego(base, gameName);
    const lanzado = await installerAuto.lanzar(target);
    let auto = false;
    if (lanzado && (lanzado.pid || lanzado.needsElevation) && autoInstaladorActivo()) {
      auto = !!arrancarClicsAuto(lanzado, { gameId, installPath, destino });
    }
    return { ok: true, pid: lanzado && lanzado.pid, elevado: lanzado?.needsElevation === true, auto, ruta: target, destino };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});

ipcMain.handle('instalador:detener', () => ({ ok: installerAuto.detener() }));

ipcMain.handle('downloads:validate', async (_event, { gofileUrl }) => {
  const url = String(gofileUrl || '');
  if (!url) return false;
  if (validationCache.has(url)) return validationCache.get(url);

  const contentId = parseGoFileId(url);
  if (!contentId) {
    validationCache.set(url, false);
    return false;
  }

  let valid = false;

  try {
    // 1. PRIMERO PROBAR CDN ALTERNATIVO (RESPUESTA RÁPIDA)
    const altCdn = await getAlternateCdnDownloadLinkIfAvailable(contentId);
    if (altCdn) {
      valid = true;
    } else {
      // 2. SI NO, RESOLVER EL ENLACE DIRECTO REAL
      const directLink = await getGoFileDirectLink(contentId);
      valid = Boolean(directLink);
    }
  } catch (err) {
    // FALLBACK: COMPROBAR SI EL CONTENIDO EXISTE CON EL MÉTODO ANTERIOR
    try {
      valid = await checkGoFileContentExists(contentId);
    } catch {
      valid = false;
    }
  }

  validationCache.set(url, valid);
  return valid;
});

ipcMain.on('accion-sistema', (event, nombreFuncion, ...params) => {
  const fn = AllServices[nombreFuncion];
  if (typeof fn === 'function') {
    try {
      fn(...params);
    } catch (err) {
      console.error(`Error ejecutando servicio ${nombreFuncion}:`, err);
    }
  } else {
    console.warn(`Servicio no encontrado: ${nombreFuncion}`);
  }
});

// [rework] téléchargement + extraction d'un OnlineFix, réutilisé par l'application automatique après installation
// (main/onlinefix-auto.js). sender : webContents pour la progression (facultatif).
async function descargarOnlineFix({ uri, uris, destinationDir, gameTitle } = {}, sender = null) {
  console.log(`[Main] Iniciando proceso de descarga para: ${gameTitle}`);
  
  //SOPORTAR TANTO "uri" INDIVIDUAL COMO "uris" (ARRAY CON FALLBACK)
  const candidateUris = Array.isArray(uris) && uris.length > 0
    ? uris.filter(Boolean)
    : (uri ? [uri] : []);

  if (candidateUris.length === 0) {
    return { ok: false, message: 'No se proporcionó ninguna URL de descarga.' };
  }

  const errors = [];

  for (let i = 0; i < candidateUris.length; i += 1) {
    const currentUri = candidateUris[i];
    console.log(`[Main] Intentando con enlace ${i + 1}/${candidateUris.length}: ${currentUri}`);

    try {
      const provider = detectDownloadProvider(currentUri);
      let downloadInfo = null;
      let useGoFileAuth = false;

      //1. RESOLVER EL LINK (ROOTZ, BUZZHEAVIER, GOFILE, ETC)
      if (provider === 'rootz') {
        downloadInfo = await resolveRootzDownload(currentUri);
      } else if (provider === 'catbox') {
        downloadInfo = await resolveCatboxDownload(currentUri);
      } else if (provider === 'buzzheavier') {
        downloadInfo = await resolveBuzzheavierDownload(currentUri);
      } else if (provider === 'megadb') {
        downloadInfo = await resolveMegadbDownload(currentUri);
      } else if (provider === 'ankergames') {
        downloadInfo = await resolveAnkerGamesDownload(currentUri);
      } else {
        //CASO GOFILE (DEFAULT): RESOLVER EL ENLACE DIRECTO REAL COMO EN LA BIBLIOTECA
        const contentId = parseGoFileId(currentUri);
        if (!contentId) throw new Error('GoFile URL inválida');

        // INTENTAR PRIMERO CON EL CDN ALTERNATIVO (MÁS RÁPIDO Y SIN LIMITACIONES)
        const alternateCdnLink = await getAlternateCdnDownloadLinkIfAvailable(contentId).catch(() => null);
        const directLink = alternateCdnLink || await getGoFileDirectLink(contentId);
        if (!directLink) throw new Error('No se encontró el enlace directo de GoFile');
        downloadInfo = { directLink, filename: `${gameTitle}.zip` };
        useGoFileAuth = !alternateCdnLink;
      }

      if (!downloadInfo || !downloadInfo.directLink) {
        throw new Error(`No se pudo obtener el enlace directo de: ${currentUri}`);
      }

      const finalUrl = downloadInfo.directLink;
      console.log(`[Main] Link listo para descargar: ${finalUrl}`);

      //2. DESCARGAR EL ARCHIVO COMPLETAMENTE
      const zipPath = path.join(destinationDir, downloadInfo.filename || `${gameTitle}.zip`);
      console.log(`[Main] Descargando en: ${zipPath}`);

      //INCLUIR COOKIES DE AUTENTICACIÓN DE GOFILE SI ES NECESARIO (COMO EN LA BIBLIOTECA)
      const downloadHeaders = useGoFileAuth ? getGoFileCookieHeader() : {};
      const dl = await downloadWithProgress(finalUrl, zipPath, sender, downloadHeaders);
      if (!dl.ok) {
        throw new Error('Error al descargar el archivo.');
      }

      console.log('[Main] Descarga completada, extrayendo...');

      //3. EXTRAER CON 7ZIP Y CONTRASEÑA
      await run7zExtraction(zipPath, destinationDir, 'online-fix.me');

      console.log('[Main] Extracción completada, limpiando...');

      //4. BORRAR EL ARCHIVO ZIP
      await fs.promises.unlink(zipPath);

      //ENVIAR PROGRESO 100%
      if (sender && !sender.isDestroyed()) {
        sender.send('fix:download-progress', 100);
      }

      console.log('[Main] Proceso completado con éxito');
      return { ok: true, message: 'Descarga y extracción completadas.' };

    } catch (err) {
      const errMsg = err?.message || String(err || 'Error desconocido');
      console.error(`[Main] Error con el enlace ${i + 1} (${currentUri}):`, errMsg);
      errors.push(`Enlace ${i + 1} (${currentUri}): ${errMsg}`);

      //LIMPIAR EL ZIP PARCIAL SI EXISTE ANTES DE PROBAR EL SIGUIENTE ENLACE
      const partialZip = path.join(destinationDir, `${gameTitle}.zip`);
      try {
        if (fs.existsSync(partialZip)) await fs.promises.unlink(partialZip);
      } catch { /*ignore*/ }

      //SI HAY MÁS ENLACES, CONTINUAR CON EL SIGUIENTE
      if (i < candidateUris.length - 1) {
        console.log(`[Main] Probando siguiente enlace (${i + 2}/${candidateUris.length})...`);
        continue;
      }
    }
  }

  //TODOS LOS ENLACES FALLARON
  return { ok: false, message: `Todos los enlaces fallaron:\n${errors.join('\n')}` };
}
ipcMain.handle('onlinefix:download', async (event, payload) => descargarOnlineFix(payload || {}, event.sender));
try { require('./onlinefix-auto').configurar({ descargar: (p) => descargarOnlineFix(p, null) }); require('./onlinefix-auto').registrarIPC(); } catch (e) { console.warn('[onlinefix-auto] indisponible :', e?.message || e); }


ipcMain.handle('dialog:openFile', async (_event, opts = null) => {
    const options = { properties: ['openFile'] };
    // [rework] « Parcourir » s'ouvre dans le dossier du jeu (chemin actuel, puis dossier d'installation),
    // sinon dans le dossier de téléchargement configuré, sinon C:\Project Lightning Games — plus dans Documents.
    try {
        const o = opts && typeof opts === 'object' ? opts : {};
        const dossierDe = (p) => {
            const s = String(p || '').trim();
            if (!s) return '';
            try { const st = fs.statSync(s); return st.isDirectory() ? s : path.dirname(s); } catch { /*absent*/ }
            const d = path.dirname(s);
            try { return fs.statSync(d).isDirectory() ? d : ''; } catch { return ''; }
        };
        const candidats = [o.actuel, o.installPath, o.telechargements, getDefaultDownloadBase()];
        const defaultPath = candidats.map(dossierDe).find(Boolean);
        // chemin Windows propre (barres inverses) : sinon l'explorateur ignore le dossier et ouvre Documents
        if (defaultPath) options.defaultPath = path.resolve(defaultPath);
    } catch { /*ignore*/ }
    if (process.platform === 'win32') {
        options.filters = [{ name: 'Executables', extensions: ['exe', 'bat'] }];
    } else if (process.platform === 'darwin') {
        options.filters = [{ name: 'Apps', extensions: ['app'] }];
    } else {
        //EN LINUX MUCHOS EJECUTABLES NO TIENEN EXTENSIÓN; NO FILTRO
        options.filters = undefined;
    }
    const result = await dialog.showOpenDialog(options);
    return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('dialog:openDirectory', async (_event, optionsOrPath = null) => {
    //1. DETECTAMOS SI ME PASAN UN OBJETO (OPTIONS) O SOLO UN STRING (PATH)
    let title = 'Select Folder';
    let buttonLabel = 'Select Folder';
    let defaultPath = undefined;

    if (typeof optionsOrPath === 'object' && optionsOrPath !== null) {
        //ES EL OBJETO QUE SE ENVIA DESDE BYPASS-DETAIL.JS
        title = optionsOrPath.title || title;
        buttonLabel = optionsOrPath.buttonLabel || buttonLabel;
        defaultPath = optionsOrPath.defaultPath || undefined;
    } else if (typeof optionsOrPath === 'string') {
        //ES UN PATH SIMPLE (COMPATIBILIDAD CON CÓDIGO ANTIGUO)
        defaultPath = optionsOrPath.trim() || undefined;
    }

    const result = await dialog.showOpenDialog({
        title: title,
        buttonLabel: buttonLabel,
        defaultPath: defaultPath,
        properties: ['openDirectory']
    });

    return result.canceled ? null : result.filePaths[0];
});
ipcMain.handle('dialog:openImage', async () => {
    const result = await dialog.showOpenDialog({
        properties: ['openFile'],
        filters: [{ name: 'ImÃ¡genes', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }]
    });
    return result.canceled ? null : result.filePaths[0];
});



const LIGHTNING_TOOLS_ZIP_URL = 'https://www.dropbox.com/scl/fo/kd6qy4kca8qgx679o2g18/AJD_YjPCPRyLsMUCKZTkcfE?rlkey=tkdu1ytkp23ml7ibbkzrcekm8&st=kq2z32bt&dl=1';

function downloadFilePromise(url, destPath, webContents) {
  return new Promise((resolve, reject) => {
    const options = {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      },
      timeout: 300000
    };

    const doRequest = (targetUrl) => {
      https.get(targetUrl, options, (res) => {
        //SEGUIR REDIRECCIONES MANUALMENTE (MISMO PATRÓN QUE DOWNLOADWITHPROGRESS)
        if (res.statusCode === 302 || res.statusCode === 301) {
          const redirectUrl = res.headers.location;
          if (!redirectUrl) return reject(new Error('Redirección sin location'));
          return doRequest(redirectUrl);
        }

        if (res.statusCode !== 200) {
          return reject(new Error(`HTTP ${res.statusCode} ${res.statusMessage}`));
        }

        const totalSize = parseInt(res.headers['content-length'], 10) || 0;
        let downloaded = 0;
        const fileStream = fs.createWriteStream(destPath);

        res.on('data', (chunk) => {
          downloaded += chunk.length;
          if (webContents && !webContents.isDestroyed() && totalSize > 0) {
            const percent = Math.round((downloaded / totalSize) * 100);
            webContents.send('lightningtools:install-progress', {
              stage: 'download',
              percent: Math.min(percent, 99)
            });
          }
        });

        res.pipe(fileStream);
        fileStream.on('finish', () => {
          if (downloaded === 0) return reject(new Error('Archivo descargado vacío'));
          resolve(downloaded);
        });
        fileStream.on('error', reject);
      }).on('error', reject);
    };

    doRequest(url);
  });
}

async function downloadLightningToolsZip(steamPath, webContents) {
  const pluginFolder = path.join(steamPath, 'config', 'stplug-in');
  const depotCacheFolder = path.join(steamPath, 'config', 'depotcache');
  await fs.promises.mkdir(pluginFolder, { recursive: true });
  await fs.promises.mkdir(depotCacheFolder, { recursive: true });

  const tmpDir = path.join(os.tmpdir(), `lightningtools-install-${Date.now()}`);
  await fs.promises.mkdir(tmpDir, { recursive: true });
  const zipPath = path.join(tmpDir, 'LightningTools.zip');

  // CERRAR STEAM SI ESTÁ ABIERTO
  if (webContents && !webContents.isDestroyed()) {
    webContents.send('lightningtools:install-progress', { stage: 'closing-steam', percent: 0 });
  }

  try {
    await closeSteamIfRunning();
  } catch (err) {
    console.warn('[LightningTools] No se pudo cerrar Steam:', err);
  }

  async function listFilesRecursive(dir) {
    const files = [];

    async function walk(currentDir) {
      const entries = await fs.promises.readdir(currentDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const fullPath = path.join(currentDir, entry.name);
        if (entry.isDirectory()) {
          await walk(fullPath);
        } else if (entry.isFile()) {
          files.push(fullPath);
        }
      }
    }

    await walk(dir);
    return files;
  }

  async function removeFileIfExists(filePath) {
    await fs.promises.rm(filePath, { force: true }).catch(() => {});
  }

  try {
    // LIMPIEZA PREVIA DE ARCHIVOS CONFLICTIVOS EN LA RAÍZ DE STEAM
    await removeFileIfExists(path.join(steamPath, 'steam.cfg'));
    await removeFileIfExists(path.join(steamPath, 'hid.dll'));

    // 1. DESCARGAR EL ZIP
    if (webContents && !webContents.isDestroyed()) {
      webContents.send('lightningtools:install-progress', { stage: 'download', percent: 0 });
    }

    await downloadFilePromise(LIGHTNING_TOOLS_ZIP_URL, zipPath, webContents);

    // 2. EXTRAER PRIMER NIVEL CON 7ZIP
    if (webContents && !webContents.isDestroyed()) {
      webContents.send('lightningtools:install-progress', { stage: 'extract', percent: 30 });
    }

    const subFolder1 = path.join(tmpDir, 'nivel1');
    await fs.promises.mkdir(subFolder1, { recursive: true });
    await run7zExtraction(zipPath, subFolder1);

    // 3. BUSCAR SEGUNDO ZIP
    const innerZips = await listFilesRecursive(subFolder1).then(files => 
      files.filter(f => f.toLowerCase().endsWith('.zip'))
    );
    
    if (innerZips.length === 0) {
      throw new Error('No se encontró el ZIP interno en el primer nivel');
    }

    // 4. EXTRAER SEGUNDO NIVEL Y COPIAR TODO EL CONTENIDO
    if (webContents && !webContents.isDestroyed()) {
      webContents.send('lightningtools:install-progress', { stage: 'extract', percent: 60 });
    }

    const innerZipPath = innerZips[0];
    
    // EXTRAER EL ZIP INTERNO A UNA CARPETA TEMPORAL
    const innerExtractDir = path.join(tmpDir, 'inner');
    await fs.promises.mkdir(innerExtractDir, { recursive: true });
    await run7zExtraction(innerZipPath, innerExtractDir);

    // COPIAR TODOS LOS ARCHIVOS DEL ZIP INTERNO A LA CARPETA DE STEAM
    const innerFiles = await listFilesRecursive(innerExtractDir);
    let copiedCount = 0;
    
    for (const filePath of innerFiles) {
      // Obtener la ruta relativa para conservar subcarpetas si las hay dentro del ZIP
      const relativePath = path.relative(innerExtractDir, filePath);
      const destPath = path.join(steamPath, relativePath);

      // Asegurar que la carpeta de destino exista
      await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
      await fs.promises.copyFile(filePath, destPath);
      copiedCount++;
    }

    // 5. COPIAR CONTENIDO DE STPLUG-IN A LUA
    if (webContents && !webContents.isDestroyed()) {
      webContents.send('lightningtools:install-progress', { stage: 'extract', percent: 80 });
    }

    const luaFolder = path.join(steamPath, 'config', 'lua');
    await fs.promises.mkdir(luaFolder, { recursive: true });

    if (pluginFolder && await fs.promises.stat(pluginFolder).then(() => true).catch(() => false)) {
      const stpluginFiles = await listFilesRecursive(pluginFolder);
      for (const filePath of stpluginFiles) {
        const fileName = path.basename(filePath);
        const destFile = path.join(luaFolder, fileName);
        try {
          await fs.promises.unlink(destFile);
        } catch (e) {}
        await fs.promises.copyFile(filePath, destFile);
      }
    }

    // LIMPIEZA
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});

    if (webContents && !webContents.isDestroyed()) {
      webContents.send('lightningtools:install-progress', { stage: 'done', percent: 100, copiedCount });
    }

    return { ok: true, copiedCount };
  } catch (err) {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}


ipcMain.handle('lightningtools:verifySteamPath', async (_event, { steamPath }) => {
  const p = String(steamPath || '').trim();
  if (!p) return { valid: false, error: tMain('ajustes.lightningtools.rutaVacia') };

  const steamExePath = path.join(p, 'steam.exe');
  try {
    const exists = fs.existsSync(steamExePath);
    if (!exists) {
      return { valid: false, error: tMain('ajustes.lightningtools.steamNoInstalado') };
    }
    return { valid: true };
  } catch {
    return { valid: false, error: tMain('ajustes.lightningtools.errorVerificacion') };
  }
});

ipcMain.handle('lightningtools:clearPlugins', async (_event, { steamPath }) => {
  const p = String(steamPath || '').trim();
  if (!p) throw new Error('Ruta de Steam vacía');

  const folders = [
    path.join(p, 'config', 'stplug-in'),
    path.join(p, 'config', 'lua')
  ];
  let deletedCount = 0;

  try {
    for (const folder of folders) {
      const files = await fs.promises.readdir(folder).catch((err) => {
        if (err?.code === 'ENOENT') return [];
        throw err;
      });

      for (const fileName of files) {
        const fullPath = path.join(folder, fileName);
        try {
          const stat = await fs.promises.stat(fullPath);
          if (stat.isFile()) {
            await fs.promises.unlink(fullPath);
            deletedCount++;
          }
        } catch { /*saltar archivos problematicoss*/ }
      }
    }
    return { ok: true, deletedCount };
  } catch (err) {
    //CARPETA NO EXISTA O NO ES ACCESIBLE
    return { ok: false, error: err.message || 'No se pudo limpiar la carpeta' };
  }
});

ipcMain.handle('lightningtools:downloadAndInstall', async (event, { steamPath }) => {
  const path = String(steamPath || '').trim();
  if (!path) throw new Error('Ruta de Steam vacía');
  return downloadLightningToolsZip(path, event.sender);
});

//─────────────────────────────────────────────────────────────
//Sistema de persistencia de localStorage via config.json
//─────────────────────────────────────────────────────────────
function guardarEnConfig(clave, valor) {
    try {
        const configPath = path.join(app.getPath('userData'), 'config.json');
        let config = {};
        try {
            if (fs.existsSync(configPath)) {
                config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
            }
        } catch (e) {
            //ignore
        }
        config[clave] = valor;
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
        return true;
    } catch (err) {
        console.error('[Config] Error al guardar', clave, err);
        return false;
    }
}

function leerDeConfig(clave, valorPorDefecto = null) {
    try {
        const configPath = path.join(app.getPath('userData'), 'config.json');
        if (fs.existsSync(configPath)) {
            const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
            return config[clave] !== undefined ? config[clave] : valorPorDefecto;
        }
        return valorPorDefecto;
    } catch (err) {
        console.error('[Config] Error al leer', clave, err);
        return valorPorDefecto;
    }
}

//IPC PARA GUARDAR CUALQUIER VALOR EN CONFIG.JSON (persistencia segura)
ipcMain.handle('storage:save', async (_event, clave, valor) => {
    return guardarEnConfig(clave, valor);
});

//IPC PARA LEER CUALQUIER VALOR DE config.json
ipcMain.handle('storage:load', async (_event, clave, valorPorDefecto) => {
    return leerDeConfig(clave, valorPorDefecto);
});

//─────────────────────────────────────────────────────────────
//Forzar flush de localStorage antes de cerrar la app
//─────────────────────────────────────────────────────────────
function flushAllRendererStorage() {
    //FORZAR FLUSH DE LA SESIÓN POR DEFECTO PARA QUE LOCALSTORAGE SE GUARDE EN DISCO
    try {
        const defaultSession = require('electron').session.defaultSession;
        if (defaultSession && typeof defaultSession.flushStorage === 'function') {
            defaultSession.flushStorage();
        }
    } catch (err) {
        console.warn('[Storage] Error al hacer flush de la sesión:', err);
    }
    
    //TAMBIÉN INTENTAR FLUSH EN TODAS LAS VENTANAS ABIERTAS
    BrowserWindow.getAllWindows().forEach(win => {
        if (!win.isDestroyed() && win.webContents) {
            try {
                //EJECUTAR JAVASCRIPT EN EL RENDERER PARA FORZAR QUE LOCALSTORAGE SE SINCRONICe
                win.webContents.executeJavaScript(`
                    try {
                        // Forzar escritura a disco accediendo a una propiedad de localStorage
                        const _k = '__flush_' + Date.now();
                        localStorage.setItem(_k, '1');
                        localStorage.removeItem(_k);
                    } catch(e) {}
                `).catch(() => {});
                
                //FLUSH DE LA SESIÓN DE ESTA VENTANA
                if (win.webContents.session && typeof win.webContents.session.flushStorage === 'function') {
                    win.webContents.session.flushStorage();
                }
            } catch (err) {
                //ignore
            }
        }
    });
}

let torrentEngineShutdownStarted = false;
let allowQuitAfterTorrentEngineShutdown = false;
app.on('before-quit', (event) => {
    if (allowQuitAfterTorrentEngineShutdown) return;
    event.preventDefault();
    if (torrentEngineShutdownStarted) return;
    torrentEngineShutdownStarted = true;
    void shutdownTorrentEngine()
      .catch((error) => console.warn('[Torrent] No se pudo cerrar limpiamente el motor nativo:', error?.message || error))
      .finally(() => {
        allowQuitAfterTorrentEngineShutdown = true;
        app.quit();
      });
});

app.on('before-quit', (event) => {
    console.log('[Storage] before-quit: forzando flush de localStorage...');
    flushAllRendererStorage();
    stopLightningInputWorker();
});

app.on('will-quit', (event) => {
    console.log('[Storage] will-quit: forzando flush de localStorage...');
    flushAllRendererStorage();
});

//TAMBIÉN HACER FLUSH CUANDO SE OCULTA LA VENTANA (MINIMIZAR A BANDEJA)
app.on('browser-window-blur', (_event, win) => {
    if (!win.isDestroyed() && win.webContents) {
        try {
            if (win.webContents.session && typeof win.webContents.session.flushStorage === 'function') {
                win.webContents.session.flushStorage();
            }
        } catch (err) {
            //ignore
        }
    }
});

//Capturar señales del sistema para Windows
//En Windows, Ctrl+C en cmd no envía SIGINT al proceso Node.js,
//pero SIGBREAK (Ctrl+Break) sí funciona. También capturo
//el evento para ser lo más robustos posible.
function handleProcessSignal(signal) {
    console.log(`[Storage] Señal ${signal} recibida, guardando datos...`);
    //En lugar de intentar flush asíncrono (que no funciona en señales),
    //confio en que los datos importantes ya se guardaron vía IPC
    //durante la ejecución normal de la app.
}

try {
    process.on('SIGINT', () => handleProcessSignal('SIGINT'));
    process.on('SIGTERM', () => handleProcessSignal('SIGTERM'));
    process.on('SIGBREAK', () => handleProcessSignal('SIGBREAK'));
} catch (e) {
    //ALGUNAS SEÑALES PUEDEN NO SER SOPORTADAS EN CIERTAS PLATAFORMAS
}

app.whenReady().then(async () => {
    process.env.DEBUG_BIBLIOTECA_MEDIA = '1';
    registrarBibliotecaIPC();
    registrarBypassIPC();
    registrarFixesIPC();
    try { githubTools.registerIpc(); } catch (e) { console.error('[github-tools] enregistrement IPC impossible:', e); }
    registrarLightningToolsIPC();
    try { registrarEmuladoresIPC(); } catch (e) { console.error('[emuladores] enregistrement IPC impossible:', e); }
    try { registrarImportacionIPC(); } catch (e) { console.error('[importacion] enregistrement IPC impossible:', e); }
    try { require('./reco-store').registrarRecoIPC(); } catch (e) { console.error('[reco] enregistrement IPC impossible:', e); } // [design] recommandations
    try { require('./design-updater').registrarDesignUpdater(); } catch (e) { console.error('[design-update] enregistrement impossible:', e); } // [design] mises à jour GitHub
    try { require('./optimisation').registrarOptimisationIPC(ipcMain); } catch (e) { console.error('[optimisation] enregistrement impossible:', e); } // [rework] optimisation par PC
    
    //CARGAR IDIOMA PARA LAS NOTIFICACIONES DEL SISTEMA
    try {
        //INTENTAR OBTENER EL IDIOMA GUARDADO EN CONFIGURACIÓN
        const idiomaGuardado = await obtenerIdiomaGuardado();
        await cargarIdiomaMain(idiomaGuardado);
    } catch (err) {
        console.warn('[i18n] No se pudo cargar el idioma guardado, usando español por defecto:', err);
        await cargarIdiomaMain('en');
    }
    
    //REGISTRAR LA APLICACIÓN EN LINUX (CREAR .DESKTOP Y COPIAR ICONO)
    if (process.platform === 'linux') {
        await registrarAplicacionLinux();
        //REGISTRAR EL PROTOCOLO LIGHTNING:// EN LINUX
        await registerLightningProtocolLinux();
    }
    
    appReady = true;
    createWindow();
    //CREAR EL TRAY DESPUÉS DE CARGAR EL IDIOMA
    createTray();
    void flushLightningQueue();
    programmerNettoyageRestes(); // [rework] réparation : volumes d'archive oubliés par les anciennes versions
});

//CERRAR TODO CUANDO LAS VENTANAS SE CIERREN MENOS EN MAC
app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});


//FUNCIÓN PARA CERRAR STEAM SI ESTÁ ABIERTO
async function closeSteamIfRunning() {
  try {
    //EN WINDOWS, USAR TASKKILL PARA CERRAR STEAM
    if (process.platform === 'win32') {
      const { exec } = require('child_process');
      
      //VERIFICAR SI STEAM ESTÁ CORRIENDO
      const checkSteam = await new Promise((resolve) => {
        exec('tasklist /FI "IMAGENAME eq steam.exe" /NH', (error, stdout) => {
          if (error) {
            resolve(false);
            return;
          }
          const isRunning = stdout.toLowerCase().includes('steam.exe');
          resolve(isRunning);
        });
      });

      if (!checkSteam) {
        console.log('[LightningTools] Steam no está abierto, continuando...');
        return;
      }

      console.log('[LightningTools] Cerrando Steam...');
      
      //CERRAR STEAM DE FORMA SEGURA
      await new Promise((resolve, reject) => {
        exec('taskkill /F /IM steam.exe', (error) => {
          if (error) {
            //SI YA SE CERRÓ O NO EXISTE, NO ES UN ERROR
            if (error.code === 128 || error.message.includes('not found')) {
              console.log('[LightningTools] Steam ya estaba cerrado');
              resolve();
              return;
            }
            reject(error);
            return;
          }
          console.log('[LightningTools] Steam cerrado exitosamente');
          resolve();
        });
      });

      //ESPERAR UN MOMENTO PARA QUE SE CIERRE COMPLETAMENTE
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  } catch (err) {
    console.warn('[LightningTools] Error al cerrar Steam:', err);
    //NO LANZAR ERROR, CONTINUAR CON LA INSTALACIÓN
  }
}

//─────────────────────────────────────────────────────────────
//Registro de aplicación en Linux (.desktop e iconos)
//─────────────────────────────────────────────────────────────
function registrarAplicacionLinux() {
    //SOLO EJECUTAR SI ESTAMOS EN LINUX
    if (process.platform !== 'linux') return;

    try {
        console.log('[Linux] Iniciando registro de aplicación...');
        const homeDir = os.homedir();
        const iconDir = path.join(homeDir, '.local', 'share', 'icons', 'hicolor', '256x256', 'apps');
        const desktopDir = path.join(homeDir, '.local', 'share', 'applications');

        const iconPath = path.join(iconDir, 'project-lightning-v2.png');
        const desktopPath = path.join(desktopDir, 'project-lightning-v2.desktop');

        //1. ASEGURAR QUE LOS DIRECTORIOS EXISTEN
        fs.mkdirSync(iconDir, { recursive: true });
        fs.mkdirSync(desktopDir, { recursive: true });
        console.log('[Linux] Directorios creados/verificados');

        //2. COPIAR EL ICONO AL SISTEMA DEL USUARIO SI NO EXISTE
        const sourceIcon = path.join(__dirname, '..', '..', 'src', 'res', 'assets', 'flash.png');
        if (fs.existsSync(sourceIcon) && !fs.existsSync(iconPath)) {
            fs.copyFileSync(sourceIcon, iconPath);
            console.log('[Linux] Icono copiado a:', iconPath);
        } else if (!fs.existsSync(sourceIcon)) {
            console.warn('[Linux] Icono origen no encontrado:', sourceIcon);
        } else {
            console.log('[Linux] Icono ya existe en:', iconPath);
        }

        //3. CREAR O ACTUALIZAR EL ARCHIVO .DESKTOP PARA EL MENÚ DE APLICACIONES
        //DETERMINAR LA RUTA DEL EJECUTABLE SEGÚN EL MODO:
        //- AppImage: process.env.APPIMAGE (ruta real) o process.execPath (ruta temporal)
        //- Modo desarrollo: process.execPath + directorio de la app como argumento
        let execValue;
        let extraArgs = '%U';
        if (app.isPackaged) {
          execValue = process.env.APPIMAGE || process.execPath;
        } else {
          const devEntry = process.argv[1] ? path.resolve(process.argv[1]) : null;
          execValue = process.execPath;
          extraArgs = devEntry ? `"${devEntry}" %U` : '%U';
        }
        //INCLUIR EL MimeType DEL PROTOCOLO LIGHTNING:// AQUÍ MISMO PARA EVITAR DUPLICADOS
        //Y GARANTIZAR QUE SIEMPRE QUEDE REGISTRADO AUNQUE registerLightningProtocolLinux() RETORNE TEMPRANO
        //USAR ENV PARA ESTABLECER LA VARIABLE DE ENTORNO (MÁS COMPATIBLE CON .DESKTOP)
        const desktopContent = `[Desktop Entry]
Name=Project Lightning
Comment=Project Lightning V5
Exec=env ELECTRON_DISABLE_SANDBOX=1 "${execValue}" --no-sandbox --disable-dev-shm-usage ${extraArgs}
Icon=project-lightning-v2
Type=Application
Categories=Utility;
Terminal=false
StartupNotify=true
StartupWMClass=project-lightning-v2
MimeType=x-scheme-handler/lightning;
`;
        fs.writeFileSync(desktopPath, desktopContent, 'utf-8');
        console.log('[Linux] Archivo .desktop creado en:', desktopPath);

        //4. ACTUALIZAR LA BASE DE DATOS DE APLICACIONES
        try {
            const { exec } = require('child_process');
            exec('update-desktop-database ~/.local/share/applications/', (error) => {
                if (error) {
                    console.warn('[Linux] No se pudo actualizar desktop database:', error);
                } else {
                    console.log('[Linux] Desktop database actualizada');
                }
            });
        } catch (err) {
            console.warn('[Linux] Error al actualizar desktop database:', err);
        }

        console.log('[Linux] Registro de aplicación completado');
    } catch (err) {
        console.error('[Linux] Error al registrar aplicación:', err);
    }
}

function publishHidControllerStatus(status) {
    hidControllerStatus = status;
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
    mainWindow.webContents.send('mando-nativo-status', status);
}

// [design] Décodage complet des rapports HID Sony, pour la manette vue en direct (Steam Input la cache à Chromium).
// DualShock 4 : USB rapport 0x01 (sticks octets 1-4, boutons 5-7), Bluetooth 0x11 (décalé de 2).
// DualSense : USB 0x01 (sticks 1-4, gâchettes 5-6, boutons 8-10), Bluetooth 0x31 (décalé de 1) ;
// le rapport Bluetooth « simple » 0x01 de 10 octets reprend la disposition DualShock 4.
// Boutons renvoyés dans l'ordre « standard » du navigateur : 0 croix, 1 rond, 2 carré, 3 triangle,
// 4 L1, 5 R1, 6 L2, 7 R2, 8 share/create, 9 options, 10 L3, 11 R3, 12-15 croix directionnelle, 16 PS.
const DUALSENSE_IDS = new Set([0x0CE6, 0x0DF2]);
function decodeSonyReport(data, productId) {
    const id = data[0];
    let o, layout;
    if (DUALSENSE_IDS.has(productId) && !(id === 0x01 && data.length <= 10)) {
        if (id === 0x01) o = 1; else if (id === 0x31) o = 2; else return null;
        layout = 'ds5';
    } else {
        if (id === 0x01) o = 1; else if (id === 0x11) o = 3; else return null;
        layout = 'ds4';
    }
    if (data.length < o + (layout === 'ds5' ? 10 : 7)) return null;
    const lx = data[o], ly = data[o + 1], rx = data[o + 2], ry = data[o + 3];
    const b0 = layout === 'ds5' ? data[o + 7] : data[o + 4];     // croix directionnelle + symboles
    const b1 = layout === 'ds5' ? data[o + 8] : data[o + 5];     // L1 R1 L2 R2 share options L3 R3
    const b2 = layout === 'ds5' ? data[o + 9] : data[o + 6];     // PS, pavé tactile
    const l2 = layout === 'ds5' ? data[o + 4] : (data[o + 7] ?? ((b1 & 0x04) ? 255 : 0));
    const r2 = layout === 'ds5' ? data[o + 5] : (data[o + 8] ?? ((b1 & 0x08) ? 255 : 0));
    const hat = b0 & 0x0F;   // 0 haut, 1 haut-droite … 7 haut-gauche, 8 relâchée
    const bit = (v, m) => (v & m) !== 0;
    const pressed = [
        bit(b0, 0x20), bit(b0, 0x40), bit(b0, 0x10), bit(b0, 0x80),
        bit(b1, 0x01), bit(b1, 0x02), bit(b1, 0x04), bit(b1, 0x08),
        bit(b1, 0x10), bit(b1, 0x20), bit(b1, 0x40), bit(b1, 0x80),
        hat === 7 || hat === 0 || hat === 1,
        hat === 3 || hat === 4 || hat === 5,
        hat === 5 || hat === 6 || hat === 7,
        hat === 1 || hat === 2 || hat === 3,
        bit(b2, 0x01)
    ];
    const values = pressed.map((p) => (p ? 1 : 0));
    values[6] = (l2 || 0) / 255; values[7] = (r2 || 0) / 255;
    const axe = (v) => Math.max(-1, Math.min(1, (v - 128) / 127));
    return { axes: [axe(lx), axe(ly), axe(rx), axe(ry)], pressed, values };
}

function handleHidControllerInput(data, productId) {
    if (!Array.isArray(data) || data.length < 6) return;
    try {
        if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
        const r = decodeSonyReport(data, productId);
        if (!r) return;
        const p = r.pressed;
        mainWindow.webContents.send('mando-nativo-input', {
            axes: r.axes,
            standard: { pressed: p, values: r.values },
            // champs d'origine, gardés pour compatibilité
            buttons: { equis: p[0], circulo: p[1], cuadrado: p[2], triangulo: p[3] },
            dpad: { dpadUp: p[12], dpadDown: p[13], dpadLeft: p[14], dpadRight: p[15] }
        });
    } catch (error) {
        console.warn('[Steam Input] No se pudo enviar el estado del mando:', error.message);
    }
}

function startLightningInputWorker() {
    if (hidInputWorker || hidInputWorkerStopping) return;
    try {
        const worker = new Worker(path.join(__dirname, 'hid-input-worker.js'));
        hidInputWorker = worker;
        worker.on('message', message => {
            if (message?.type === 'connected') {
                console.log(`🎮 [Steam Input] Dispositivo interceptado: ${message.name}`);
                publishHidControllerStatus({ conectado: true, name: message.name });
            } else if (message?.type === 'disconnected') {
                if (message.message) console.warn('[Steam Input] Mando desconectado:', message.message);
                publishHidControllerStatus({ conectado: false });
            } else if (message?.type === 'input') {
                handleHidControllerInput(message.data, message.productId);
            } else if (message?.type === 'warning') {
                console.warn('[Steam Input]', message.message);
            }
        });
        worker.on('error', error => {
            console.error('[Steam Input] Falló el worker HID:', error);
        });
        worker.on('exit', code => {
            if (hidInputWorker !== worker) return;
            hidInputWorker = null;
            publishHidControllerStatus({ conectado: false });
            if (hidInputWorkerStopping || app.isQuitting) return;
            console.error(`[Steam Input] El worker HID terminó inesperadamente (código ${code}); se reintentará.`);
            hidInputWorkerRestartTimer = setTimeout(() => {
                hidInputWorkerRestartTimer = null;
                startLightningInputWorker();
            }, 3000);
        });
    } catch (error) {
        console.error('[Steam Input] No se pudo iniciar el worker HID:', error);
    }
}

function stopLightningInputWorker() {
    hidInputWorkerStopping = true;
    if (hidInputWorkerRestartTimer) {
        clearTimeout(hidInputWorkerRestartTimer);
        hidInputWorkerRestartTimer = null;
    }
    if (hidInputWorker) {
        const worker = hidInputWorker;
        hidInputWorker = null;
        worker.postMessage({ type: 'stop' });
        void worker.terminate();
    }
}

app.whenReady().then(() => {
    setTimeout(startLightningInputWorker, 2000);
});
