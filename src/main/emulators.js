// [design] Émulateurs — détection, bibliothèque rétro, manettes.
// • Aucune saisie : dossiers connus de chaque émulateur + registre Windows + menu Démarrer.
// • Les jeux rétro sont trouvés dans les dossiers choisis par l'utilisateur (et quelques
//   emplacements évidents), reconnus par extension, et lancés dans le bon émulateur.
// • Les manettes sont lues par l'API Gamepad du renderer ; le profil choisi est conservé
//   dans config.json et sert aussi à la navigation de l'application.
// Aucune dépendance native : fs + un script PowerShell (scan-emulators.ps1) mis en cache.
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const TTL_DETECT = 5 * 60 * 1000;
const TTL_ROMS = 2 * 60 * 1000;
const MAX_ROM_FILES = 8000;
const MAX_WALK_ENTRIES = 90000;
const WALK_TIME_BUDGET = 7000;
const MAX_DEPTH = 4;

// ─────────────────────────── Systèmes ───────────────────────────
const SISTEMAS = {
    ps1: 'PlayStation', ps2: 'PlayStation 2', ps3: 'PlayStation 3', psp: 'PSP',
    psvita: 'PS Vita', ps4: 'PS4',
    gc: 'GameCube', wii: 'Wii', wiiu: 'Wii U', switch: 'Switch',
    nes: 'NES', snes: 'Super Nintendo', n64: 'Nintendo 64',
    gb: 'Game Boy', gbc: 'Game Boy Color', gba: 'Game Boy Advance',
    nds: 'Nintendo DS', '3ds': 'Nintendo 3DS',
    genesis: 'Mega Drive', sms: 'Master System', gg: 'Game Gear', saturn: 'Saturn', dreamcast: 'Dreamcast',
    xbox: 'Xbox', xbox360: 'Xbox 360',
    arcade: 'Arcade', multi: 'Multi-systèmes'
};

// ─────────────────────── Émulateurs connus ───────────────────────
// dirs : emplacements classiques (installateur, portable, Documents, AppData).
// cfg  : dossier de configuration (sauvegardes, BIOS, manettes).
const EMULADORES = [
    {
        id: 'retroarch', name: 'RetroArch', systems: ['multi', 'nes', 'snes', 'n64', 'gb', 'gbc', 'gba', 'genesis', 'sms', 'gg', 'ps1', 'psp', 'arcade'],
        exe: ['retroarch.exe'], web: 'https://www.retroarch.com/?page=platforms',
        dirs: ['%APPDATA%\\RetroArch', '%LOCALAPPDATA%\\RetroArch', '%USERPROFILE%\\RetroArch-Win64',
            '%USERPROFILE%\\Desktop\\RetroArch-Win64', 'C:\\RetroArch-Win64', 'D:\\RetroArch-Win64',
            '%PROGRAMFILES%\\RetroArch-Win64', '%PROGRAMFILES(X86)%\\RetroArch'],
        cfg: ['%APPDATA%\\RetroArch', '%USERPROFILE%\\RetroArch-Win64']
    },
    {
        id: 'pcsx2', name: 'PCSX2', systems: ['ps2'],
        exe: ['pcsx2-qt.exe', 'pcsx2.exe'], web: 'https://pcsx2.net/downloads/',
        dirs: ['%PROGRAMFILES%\\PCSX2', '%PROGRAMFILES(X86)%\\PCSX2', '%LOCALAPPDATA%\\Programs\\PCSX2',
            '%USERPROFILE%\\Documents\\PCSX2', 'C:\\PCSX2', 'D:\\PCSX2', 'D:\\Emulateurs\\PCSX2'],
        cfg: ['%USERPROFILE%\\Documents\\PCSX2', '%APPDATA%\\PCSX2']
    },
    {
        id: 'rpcs3', name: 'RPCS3', systems: ['ps3'],
        exe: ['rpcs3.exe'], web: 'https://rpcs3.net/download',
        dirs: ['%APPDATA%\\rpcs3', '%PROGRAMFILES%\\RPCS3', '%USERPROFILE%\\Desktop\\rpcs3',
            'C:\\RPCS3', 'D:\\RPCS3', 'D:\\Emulateurs\\RPCS3'],
        cfg: ['%APPDATA%\\rpcs3']
    },
    {
        id: 'dolphin', name: 'Dolphin', systems: ['gc', 'wii'],
        exe: ['dolphin.exe', 'Dolphin.exe'], web: 'https://dolphin-emu.org/download/',
        dirs: ['%APPDATA%\\Dolphin Emulator', '%USERPROFILE%\\Documents\\Dolphin Emulator',
            '%PROGRAMFILES%\\Dolphin', 'C:\\Dolphin', 'D:\\Dolphin', 'D:\\Emulateurs\\Dolphin'],
        cfg: ['%APPDATA%\\Dolphin Emulator', '%USERPROFILE%\\Documents\\Dolphin Emulator']
    },
    {
        id: 'cemu', name: 'Cemu', systems: ['wiiu'],
        exe: ['cemu.exe', 'Cemu.exe'], web: 'https://cemu.info/',
        dirs: ['%APPDATA%\\Cemu', '%USERPROFILE%\\Documents\\Cemu', '%USERPROFILE%\\Desktop\\Cemu',
            'C:\\Cemu', 'D:\\Cemu', 'D:\\Emulateurs\\Cemu'],
        cfg: ['%APPDATA%\\Cemu']
    },
    {
        id: 'ryujinx', name: 'Ryujinx', systems: ['switch'],
        exe: ['ryujinx.exe', 'Ryujinx.exe'], web: 'https://ryujinx.app/',
        dirs: ['%APPDATA%\\Ryujinx', '%USERPROFILE%\\Desktop\\Ryujinx', 'C:\\Ryujinx', 'D:\\Ryujinx',
            'D:\\Emulateurs\\Ryujinx'],
        cfg: ['%APPDATA%\\Ryujinx']
    },
    {
        id: 'yuzu', name: 'yuzu', systems: ['switch'],
        exe: ['yuzu.exe', 'yuzu.exe'], web: 'https://github.com/yuzu-emu/yuzu',
        dirs: ['%APPDATA%\\yuzu', 'C:\\yuzu', 'D:\\yuzu', 'D:\\Emulateurs\\yuzu'],
        cfg: ['%APPDATA%\\yuzu']
    },
    {
        id: 'sudachi', name: 'Sudachi', systems: ['switch'],
        exe: ['sudachi.exe', 'Sudachi.exe'], web: 'https://sudachi.emuplace.app/',
        dirs: ['%APPDATA%\\sudachi', '%APPDATA%\\Sudachi', 'C:\\Sudachi', 'D:\\Sudachi'],
        cfg: ['%APPDATA%\\sudachi', '%APPDATA%\\Sudachi']
    },
    {
        id: 'citra', name: 'Citra', systems: ['3ds'],
        exe: ['citra-qt.exe', 'citra.exe'], web: 'https://citra-emu.org/',
        dirs: ['%APPDATA%\\Citra', 'C:\\Citra', 'D:\\Citra', 'D:\\Emulateurs\\Citra'],
        cfg: ['%APPDATA%\\Citra']
    },
    {
        id: 'azahar', name: 'Azahar', systems: ['3ds'],
        exe: ['azahar.exe', 'Azahar.exe'], web: 'https://azahar-emu.org/',
        dirs: ['%APPDATA%\\Azahar', 'C:\\Azahar', 'D:\\Azahar'],
        cfg: ['%APPDATA%\\Azahar']
    },
    {
        id: 'ppsspp', name: 'PPSSPP', systems: ['psp'],
        exe: ['PPSSPPWindows64.exe', 'PPSSPPWindows.exe'], web: 'https://www.ppsspp.org/download/',
        dirs: ['%APPDATA%\\PPSSPP', '%USERPROFILE%\\Documents\\PPSSPP', '%PROGRAMFILES%\\PPSSPP',
            'C:\\PPSSPP', 'D:\\PPSSPP', 'D:\\Emulateurs\\PPSSPP'],
        cfg: ['%APPDATA%\\PPSSPP', '%USERPROFILE%\\Documents\\PPSSPP']
    },
    {
        id: 'duckstation', name: 'DuckStation', systems: ['ps1'],
        exe: ['duckstation-qt-x64-ReleaseLTCG.exe', 'duckstation-qt.exe', 'duckstation.exe'],
        web: 'https://www.duckstation.org/',
        dirs: ['%APPDATA%\\DuckStation', '%USERPROFILE%\\Documents\\DuckStation',
            '%LOCALAPPDATA%\\Programs\\DuckStation', 'C:\\DuckStation', 'D:\\DuckStation'],
        cfg: ['%APPDATA%\\DuckStation', '%USERPROFILE%\\Documents\\DuckStation']
    },
    {
        id: 'epsxe', name: 'ePSXe', systems: ['ps1'],
        exe: ['epsxe.exe', 'ePSXe.exe'], web: 'https://www.epsxe.com/download.php',
        dirs: ['%PROGRAMFILES%\\ePSXe', '%PROGRAMFILES(X86)%\\ePSXe', 'C:\\ePSXe', 'D:\\ePSXe'],
        cfg: []
    },
    {
        id: 'mgba', name: 'mGBA', systems: ['gba', 'gb', 'gbc'],
        exe: ['mGBA.exe', 'mgba.exe'], web: 'https://mgba.io/downloads.html',
        dirs: ['%APPDATA%\\mGBA', '%LOCALAPPDATA%\\mGBA', '%PROGRAMFILES%\\mGBA', 'C:\\mGBA', 'D:\\mGBA'],
        cfg: ['%APPDATA%\\mGBA']
    },
    {
        id: 'desmume', name: 'DeSmuME', systems: ['nds'],
        exe: ['DeSmuME.exe', 'desmume.exe'], web: 'https://desmume.org/download/',
        dirs: ['%APPDATA%\\DeSmuME', '%PROGRAMFILES%\\DeSmuME', '%PROGRAMFILES(X86)%\\DeSmuME',
            'C:\\DeSmuME', 'D:\\DeSmuME'],
        cfg: ['%APPDATA%\\DeSmuME']
    },
    {
        id: 'melonds', name: 'melonDS', systems: ['nds'],
        exe: ['melonDS.exe', 'melonds.exe'], web: 'https://melonds.kuribo64.net/downloads.php',
        dirs: ['%APPDATA%\\melonDS', '%LOCALAPPDATA%\\melonDS', 'C:\\melonDS', 'D:\\melonDS'],
        cfg: ['%APPDATA%\\melonDS']
    },
    {
        id: 'snes9x', name: 'Snes9x', systems: ['snes'],
        exe: ['snes9x-x64.exe', 'snes9x.exe', 'Snes9x.exe'], web: 'https://www.snes9x.com/downloads.php',
        dirs: ['%PROGRAMFILES%\\Snes9x', '%PROGRAMFILES(X86)%\\Snes9x', 'C:\\Snes9x', 'D:\\Snes9x'],
        cfg: []
    },
    {
        id: 'fceux', name: 'FCEUX', systems: ['nes'],
        exe: ['fceux64.exe', 'fceux.exe', 'FCEUX.exe'], web: 'https://fceux.com/web/download.html',
        dirs: ['%PROGRAMFILES%\\FCEUX', '%PROGRAMFILES(X86)%\\FCEUX', 'C:\\FCEUX', 'D:\\FCEUX'],
        cfg: []
    },
    {
        id: 'project64', name: 'Project64', systems: ['n64'],
        exe: ['Project64.exe', 'project64.exe'], web: 'https://www.pj64-emu.com/',
        dirs: ['%PROGRAMFILES%\\Project64', '%PROGRAMFILES(X86)%\\Project64', 'C:\\Project64', 'D:\\Project64'],
        cfg: ['%APPDATA%\\Project64']
    },
    {
        id: 'mupen64plus', name: 'Mupen64Plus', systems: ['n64'],
        exe: ['mupen64plus-ui-console.exe', 'mupen64plus.exe'], web: 'https://mupen64plus.org/',
        dirs: ['%PROGRAMFILES%\\Mupen64Plus', 'C:\\Mupen64Plus', 'D:\\Mupen64Plus'],
        cfg: []
    },
    {
        id: 'xemu', name: 'xemu', systems: ['xbox'],
        exe: ['xemu.exe', 'xemu.exe'], web: 'https://xemu.app/#download',
        dirs: ['%APPDATA%\\xemu', '%PROGRAMFILES%\\xemu', 'C:\\xemu', 'D:\\xemu'],
        cfg: ['%APPDATA%\\xemu']
    },
    {
        id: 'xenia', name: 'Xenia', systems: ['xbox360'],
        exe: ['xenia.exe', 'xenia_canary.exe', 'Xenia.exe'], web: 'https://xenia.jp/download/',
        dirs: ['%USERPROFILE%\\Documents\\Xenia', '%USERPROFILE%\\Desktop\\Xenia', 'C:\\Xenia', 'D:\\Xenia'],
        cfg: ['%USERPROFILE%\\Documents\\Xenia']
    },
    {
        id: 'vita3k', name: 'Vita3K', systems: ['psvita'],
        exe: ['Vita3K.exe', 'vita3k.exe'], web: 'https://vita3k.org/',
        dirs: ['%APPDATA%\\Vita3K', '%USERPROFILE%\\Desktop\\Vita3K', 'C:\\Vita3K', 'D:\\Vita3K'],
        cfg: ['%APPDATA%\\Vita3K']
    },
    {
        id: 'shadps4', name: 'shadPS4', systems: ['ps4'],
        exe: ['shadps4.exe', 'Shadps4.exe'], web: 'https://shadps4.net/',
        dirs: ['%APPDATA%\\shadPS4', '%USERPROFILE%\\Desktop\\shadps4', 'C:\\shadPS4', 'D:\\shadPS4'],
        cfg: ['%APPDATA%\\shadPS4']
    }
];

// [rework] Noms d'exécutable reconnus (versions, forks et anciens noms : pcsx2-qtx64-avx2.exe, DolphinWX.exe,
// xenia_canary.exe, Ryujinx.Ava.exe…). Sert à la recherche disque, à l'historique Windows et au choix manuel.
const EXE_RE = {
    retroarch: /^retroarch\.exe$/i,
    pcsx2: /^pcsx2(?!.*(updater|uninst|setup)).*\.exe$/i,
    rpcs3: /^rpcs3\.exe$/i,
    dolphin: /^dolphin(wx|qt2?)?(-x64)?\.exe$/i,
    cemu: /^cemu\.exe$/i,
    ryujinx: /^ryujinx(\.ava)?\.exe$/i,
    yuzu: /^yuzu\.exe$/i,
    sudachi: /^sudachi\.exe$/i,
    citra: /^citra(-qt)?\.exe$/i,
    azahar: /^azahar(-qt)?\.exe$/i,
    ppsspp: /^ppssppwindows(64)?\.exe$/i,
    duckstation: /^duckstation(-qt)?(?!.*(updater|uninst|setup)).*\.exe$/i,
    epsxe: /^epsxe\.exe$/i,
    mgba: /^mgba\.exe$/i,
    desmume: /^desmume(?!.*(uninst|setup)).*\.exe$/i,
    melonds: /^melonds\.exe$/i,
    snes9x: /^snes9x(-x64)?\.exe$/i,
    fceux: /^fceux(64)?\.exe$/i,
    project64: /^project64\.exe$/i,
    mupen64plus: /^mupen64plus(-ui-console|-qt)?\.exe$/i,
    xemu: /^xemu\.exe$/i,
    xenia: /^xenia(_canary)?\.exe$/i,
    vita3k: /^vita3k\.exe$/i,
    shadps4: /^shadps4(qtlauncher)?\.exe$/i
};
// Paquets Scoop correspondants (%USERPROFILE%\scooppps\<nom>\current).
const SCOOP = {
    retroarch: ['retroarch'], pcsx2: ['pcsx2', 'pcsx2-nightly'], rpcs3: ['rpcs3'], dolphin: ['dolphin', 'dolphin-dev'],
    cemu: ['cemu'], ryujinx: ['ryujinx', 'ryujinx-canary'], citra: ['citra', 'citra-canary'], azahar: ['azahar'],
    ppsspp: ['ppsspp', 'ppsspp-dev'], duckstation: ['duckstation'], mgba: ['mgba'], desmume: ['desmume'],
    melonds: ['melonds'], snes9x: ['snes9x'], fceux: ['fceux'], project64: ['project64', 'project64-dev'],
    xemu: ['xemu'], xenia: ['xenia', 'xenia-canary'], vita3k: ['vita3k'], shadps4: ['shadps4'], yuzu: ['yuzu']
};
for (const def of EMULADORES) {
    def.re = EXE_RE[def.id] || null;
    for (const nom of SCOOP[def.id] || []) def.dirs.push(path.join('%USERPROFILE%', 'scoop', 'apps', nom, 'current'));
    for (const base of ['%USERPROFILE%\\Downloads', '%USERPROFILE%\\Desktop', '%USERPROFILE%\\Documents',
        '%LOCALAPPDATA%\\Programs', '%PROGRAMFILES%', 'C:\\Emulators', 'C:\\Emulateurs', 'D:\\Emulators',
        'D:\\Emulateurs', 'C:\\Games', 'D:\\Games']) def.dirs.push(path.join(base, def.name));
}

/** [rework] Émulateur correspondant à un nom de fichier .exe, ou null. */
function idDeExe(nombre) {
    const base = path.basename(String(nombre || ''));
    for (const def of EMULADORES) if (def.re && def.re.test(base)) return def.id;
    return null;
}

// Émulateur conseillé par système (le premier trouvé gagne).
const PREFERIDO = {
    ps1: ['duckstation', 'epsxe', 'retroarch'],
    ps2: ['pcsx2', 'retroarch'],
    ps3: ['rpcs3'],
    psp: ['ppsspp', 'retroarch'],
    psvita: ['vita3k'],
    ps4: ['shadps4'],
    gc: ['dolphin', 'retroarch'],
    wii: ['dolphin', 'retroarch'],
    wiiu: ['cemu'],
    switch: ['ryujinx', 'yuzu', 'sudachi'],
    nes: ['fceux', 'retroarch', 'mesen'],
    snes: ['snes9x', 'retroarch'],
    n64: ['project64', 'mupen64plus', 'retroarch'],
    gb: ['mgba', 'retroarch'],
    gbc: ['mgba', 'retroarch'],
    gba: ['mgba', 'retroarch'],
    nds: ['melonds', 'desmume'],
    '3ds': ['azahar', 'citra'],
    genesis: ['retroarch'],
    sms: ['retroarch'],
    gg: ['retroarch'],
    saturn: ['retroarch'],
    dreamcast: ['retroarch'],
    xbox: ['xemu'],
    xbox360: ['xenia'],
    arcade: ['retroarch'],
    multi: ['retroarch']
};

// Extension → système quand elle ne prête pas à confusion.
const EXT_SISTEMA = {
    '.nes': 'nes', '.unf': 'nes', '.fds': 'nes',
    '.sfc': 'snes', '.smc': 'snes', '.swc': 'snes', '.fig': 'snes',
    '.n64': 'n64', '.z64': 'n64', '.v64': 'n64', '.ndd': 'n64',
    '.gb': 'gb', '.gbc': 'gbc', '.gba': 'gba', '.sgb': 'gb',
    '.nds': 'nds', '.dsi': 'nds', '.3ds': '3ds', '.cia': '3ds', '.cci': '3ds', '.cxi': '3ds',
    '.nsp': 'switch', '.xci': 'switch', '.nca': 'switch', '.nsz': 'switch', '.xcz': 'switch',
    '.wbfs': 'wii', '.wad': 'wii', '.rvz': 'gc', '.gcm': 'gc', '.dol': 'gc',
    '.wua': 'wiiu', '.wud': 'wiiu', '.wux': 'wiiu', '.rpx': 'wiiu',
    '.cso': 'psp', '.pbp': 'psp',
    '.vpk': 'psvita',
    '.pkg': 'ps3',
    '.xbe': 'xbox', '.xiso': 'xbox',
    '.gdi': 'dreamcast', '.cdi': 'dreamcast',
    '.32x': 'genesis', '.md': 'genesis', '.gen': 'genesis', '.smd': 'genesis',
    '.sms': 'sms', '.gg': 'gg',
    '.pce': 'multi', '.vb': 'multi', '.ws': 'multi', '.wsc': 'multi', '.ngc': 'multi',
    '.zip': null, '.7z': null, '.rar': null
};

// Fichiers d'index d'une image disque : minuscules mais ce sont bien des jeux.
const DESCRIPTORES = new Set(['.cue', '.gdi', '.m3u']);

// Dossiers qu'on ne parcourt jamais.
const SKIP_DIRS = new Set([
    'node_modules', '.git', '$recycle.bin', 'system volume information', 'windows', 'windows.old',
    'program files', 'program files (x86)', 'programdata', 'appdata', 'steamapps', 'common',
    'recycle bin', 'temp', 'tmp', '.cache', 'cache', 'shadercache', 'compatdata'
]);

// ─────────────────────────── Utilitaires ───────────────────────────
let cacheDetect = null;      // { momento, data }
let cacheMeta = null;        // { momento, items }
let cacheRoms = null;        // { momento, firma, data }
let scriptTemporal = null;

function appDir() {
    try { return require('electron').app.getPath('userData'); } catch { return path.join(os.tmpdir(), 'project-lightning'); }
}
function docsDir() {
    try { return require('electron').app.getPath('documents'); } catch { return path.join(os.homedir(), 'Documents'); }
}

function expandir(p) {
    if (!p) return '';
    return String(p)
        .replace(/%APPDATA%/gi, process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'))
        .replace(/%LOCALAPPDATA%/gi, process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'))
        .replace(/%USERPROFILE%/gi, process.env.USERPROFILE || os.homedir())
        .replace(/%PROGRAMFILES\(X86\)%/gi, process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)')
        .replace(/%PROGRAMFILES%/gi, process.env.ProgramFiles || 'C:\\Program Files')
        .replace(/%DOCUMENTS%/gi, docsDir())
        .replace(/%WINDIR%/gi, process.env.WINDIR || 'C:\\Windows')
        .replace(/\//g, '\\');
}

function existe(p) {
    try { return fs.existsSync(p); } catch { return false; }
}

function esCarpeta(p) {
    try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function clave(p) {
    return String(p || '').replace(/[\\/]+$/, '').toLowerCase().replace(/\//g, '\\');
}

// Cherche l'exécutable dans un dossier et ses sous-dossiers usuels (profondeur 2).
function buscarExe(carpeta, nombres, profundidad = 2, re = null) {
    if (!carpeta || !esCarpeta(carpeta)) return null;
    if (re) {   // [rework] noms variables (versions, forks) : on teste chaque .exe du dossier
        try {
            const f = fs.readdirSync(carpeta, { withFileTypes: true }).find((d) => d.isFile() && re.test(d.name));
            if (f) return path.join(carpeta, f.name);
        } catch { /* ignore */ }
    }
    const subdirectorios = ['', 'bin', 'Bin', 'binaries', 'Binaries', 'x64', 'x64\\Release', 'windows-x64',
        'windows\\x64', 'Release', 'App', 'app', 'Program', 'program'];
    for (const sub of subdirectorios) {
        const dir = sub ? path.join(carpeta, sub) : carpeta;
        for (const nombre of nombres) {
            const p = path.join(dir, nombre);
            if (existe(p)) {
                try { if (fs.statSync(p).isFile()) return p; } catch { /* ignore */ }
            }
        }
    }
    if (profundidad <= 0) return null;
    let hijos = [];
    try { hijos = fs.readdirSync(carpeta, { withFileTypes: true }); } catch { return null; }
    for (const hijo of hijos.slice(0, 80)) {
        if (!hijo.isDirectory()) continue;
        const nombre = hijo.name.toLowerCase();
        if (SKIP_DIRS.has(nombre)) continue;
        const encontrado = buscarExe(path.join(carpeta, hijo.name), nombres, profundidad - 1, re);
        if (encontrado) return encontrado;
    }
    return null;
}

function rutaScript() {
    const origen = path.join(__dirname, 'ps', 'scan-emulators.ps1');
    if (!/\.asar[\\/]/i.test(origen)) return origen;
    if (scriptTemporal && existe(scriptTemporal)) return scriptTemporal;
    try {
        const destino = path.join(os.tmpdir(), 'project-lightning-scan-emulators.ps1');
        fs.writeFileSync(destino, fs.readFileSync(origen));
        scriptTemporal = destino;
        return destino;
    } catch {
        return origen;
    }
}

// ─────────────────────────── Détection ───────────────────────────
function leerMetaPowerShell(forzar = false) {
    if (!forzar && cacheMeta && Date.now() - cacheMeta.momento < TTL_DETECT) return Promise.resolve(cacheMeta.items);
    return new Promise((resolve) => {
        const script = rutaScript();
        if (!existe(script)) return resolve([]);
        execFile(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
            { encoding: 'utf8', windowsHide: true, timeout: 25000, maxBuffer: 4 * 1024 * 1024 },
            (err, stdout) => {
                if (err) { return resolve([]); }
                try {
                    const data = JSON.parse(String(stdout || '{}'));
                    const items = Array.isArray(data.items) ? data.items : [];
                    cacheMeta = { momento: Date.now(), items };
                    resolve(items);
                } catch {
                    resolve([]);
                }
            }
        );
    });
}

// [rework] Historique d'exécution de Windows : chaque .exe lancé au moins une fois (même portable, dans
// Téléchargements ou sur une clé) y figure. Lu avec reg.exe : fonctionne même si PowerShell est bloqué.
const CLES_HISTORIQUE = [
    'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell\\MuiCache',
    'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Compatibility Assistant\\Store',
    'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers',
    'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers'
];

/** Chemins .exe cités comme noms de valeurs dans une sortie « reg query ». */
function exesDeRegQuery(texto = '') {
    const out = new Set();
    for (const linea of String(texto).split(/\r?\n/)) {
        const m = /^\s{2,}(.+?)\s{2,}REG_\w+/.exec(linea);
        if (!m) continue;
        const ruta = /^([a-z]:\\.+?\.exe)(?=$|\.[A-Za-z]+$)/i.exec(m[1].trim());
        if (ruta) out.add(ruta[1]);
    }
    return [...out];
}

let cacheHistorial = null;
function leerHistorialWindows() {
    if (process.platform !== 'win32') return Promise.resolve([]);
    if (cacheHistorial && Date.now() - cacheHistorial.t < 30000) return Promise.resolve(cacheHistorial.v);
    return Promise.all(CLES_HISTORIQUE.map((cle) => new Promise((resolve) => {
        execFile('reg.exe', ['query', cle], { windowsHide: true, timeout: 8000, maxBuffer: 16 * 1024 * 1024, encoding: 'latin1' },
            (err, out) => resolve(err ? [] : exesDeRegQuery(out)));
    }))).then((listes) => {
        const v = [...new Set(listes.flat())].filter((p) => idDeExe(p) && existe(p));
        cacheHistorial = { t: Date.now(), v };
        return v;
    });
}

/** Exécutables choisis à la main (« J'ai déjà cet émulateur »). */
function exesManuels() {
    const m = leerConfig().emuladoresExes;
    return m && typeof m === 'object' ? m : {};
}

function guardarExeManual(id, exe) {
    const m = { ...exesManuels() };
    if (exe) m[id] = exe; else delete m[id];
    guardarConfig('emuladoresExes', m);
    cacheDetect = null;
    return m;
}

// Recherche disque : dossiers de l'utilisateur et racines des disques, profondeur limitée, budget de temps.
let cacheDisco = null;
async function buscarEnDisco(ids, { forzar = false, budget = 4000 } = {}) {
    const voulus = new Set(ids);
    if (!forzar && cacheDisco && Date.now() - cacheDisco.t < 30 * 60 * 1000) {
        return Object.fromEntries(Object.entries(cacheDisco.v).filter(([id, exe]) => voulus.has(id) && existe(exe)));
    }
    const h = os.homedir();
    const racines = [
        [path.join(h, 'Desktop'), 3], [path.join(h, 'Downloads'), 4], [path.join(h, 'Documents'), 3],
        [path.join(h, 'OneDrive', 'Desktop'), 3], [path.join(h, 'OneDrive', 'Documents'), 3], [h, 2],
        [expandir('%LOCALAPPDATA%\\Programs'), 2], [expandir('%PROGRAMFILES%'), 2], [expandir('%PROGRAMFILES(X86)%'), 2],
        [expandir('%LOCALAPPDATA%\\Microsoft\\WinGet\\Packages'), 3]
    ];
    for (const l of 'CDEFGH') {
        const r = `${l}:\\`;
        if (existe(r)) racines.push([r, 3]);
    }
    const ignorer = new Set([...SKIP_DIRS, 'users', 'perflogs', '$windows.~bt', '$windows.~ws', 'msocache', 'onedrivetemp',
        'microsoft', 'google', 'mozilla', 'nvidia corporation', 'amd', 'intel', 'windowsapps', 'packages', 'drivers',
        'node_modules', 'site-packages', '.vscode', '.nuget', 'android', 'jetbrains', 'epic games', 'ea games', 'ubisoft']);
    const trouve = {};
    const fin = Date.now() + budget;
    let entrees = 0;
    const vus = new Set();
    const marcher = async (dir, prof) => {
        if (Date.now() > fin || entrees > 60000 || Object.keys(trouve).length >= voulus.size) return;
        const k = clave(dir);
        if (vus.has(k)) return;
        vus.add(k);
        let items;
        try { items = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
        entrees += items.length;
        for (const it of items) {
            if (!it.isFile() || !/\.exe$/i.test(it.name)) continue;
            const id = idDeExe(it.name);
            if (id && voulus.has(id) && !trouve[id] && !/\.pl-backup-/i.test(dir)) trouve[id] = path.join(dir, it.name);
        }
        if (prof <= 0) return;
        for (const it of items) {
            if (!it.isDirectory() || it.name.startsWith('.') || ignorer.has(it.name.toLowerCase())) continue;
            await marcher(path.join(dir, it.name), prof - 1);
        }
    };
    for (const [r, p] of racines) await marcher(r, p);
    cacheDisco = { t: Date.now(), v: { ...(cacheDisco?.v || {}), ...trouve } };
    return trouve;
}

function idDeNombre(nombre) {
    const t = String(nombre || '').toLowerCase();
    const mapa = [
        ['retroarch', 'retroarch'], ['pcsx2', 'pcsx2'], ['rpcs3', 'rpcs3'], ['dolphin', 'dolphin'],
        ['cemu', 'cemu'], ['ryujinx', 'ryujinx'], ['sudachi', 'sudachi'], ['yuzu', 'yuzu'],
        ['azahar', 'azahar'], ['citra', 'citra'], ['ppsspp', 'ppsspp'], ['duckstation', 'duckstation'],
        ['epsxe', 'epsxe'], ['mgba', 'mgba'], ['desmume', 'desmume'], ['melonds', 'melonds'],
        ['snes9x', 'snes9x'], ['fceux', 'fceux'], ['project64', 'project64'], ['project 64', 'project64'],
        ['mupen', 'mupen64plus'], ['xemu', 'xemu'], ['xenia', 'xenia'], ['vita3k', 'vita3k'],
        ['shadps4', 'shadps4']
    ];
    for (const [aguja, id] of mapa) if (t.includes(aguja)) return id;
    return null;
}

function carpetaConfig(def) {
    // Une installation portable garde sa configuration à côté de l'exécutable.
    const candidatos = (def.cfg || []).map(expandir).filter(existe);
    if (candidatos.length) return candidatos[0];
    return null;
}

// Dossiers de jeux déclarés dans la configuration d'un émulateur (lecture tolérante :
// chaque émulateur a son format, on ne lit que les clés qui désignent un dossier).
function carpetasDesdeConfig(emu) {
    const salida = [];
    const cfg = emu?.configDir;
    if (!cfg || !esCarpeta(cfg)) return salida;

    const leer = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
    const add = (p) => {
        if (!p) return;
        const limpio = String(p).replace(/^["']|["']$/g, '').replace(/^~/, os.homedir()).trim();
        if (limpio && esCarpeta(limpio)) salida.push(limpio);
    };

    if (emu.id === 'retroarch') {
        const txt = leer(path.join(cfg, 'config', 'retroarch.cfg')) || leer(path.join(cfg, 'retroarch.cfg'));
        const m = txt.match(/^\s*rgui_browser_directory\s*=\s*"([^"]+)"/m);
        if (m) add(m[1]);
    }

    if (emu.id === 'dolphin') {
        const txt = leer(path.join(cfg, 'Config', 'Dolphin.ini')) || leer(path.join(cfg, 'Dolphin.ini'));
        for (const m of txt.matchAll(/^\s*ISOPath\d*\s*=\s*(.+)$/gm)) add(m[1]);
    }

    if (emu.id === 'ryujinx') {
        const txt = leer(path.join(cfg, 'Config.json')) || leer(path.join(cfg, 'config.json'));
        const m = txt.match(/"game_dirs"\s*:\s*\[([\s\S]*?)\]/);
        if (m) for (const s of m[1].matchAll(/"((?:[^"\\]|\\.)+)"/g)) add(s[1].replace(/\\\\/g, '\\'));
    }

    if (emu.id === 'pcsx2') {
        const txt = leer(path.join(cfg, 'inis', 'PCSX2.ini')) || leer(path.join(cfg, 'PCSX2.ini'));
        for (const m of txt.matchAll(/^\s*(?:RecentIso|IsoPath|IsoFile)\d*\s*=\s*(.+)$/gmi)) {
            const v = m[1].trim();
            if (/\.(iso|chd|bin|cue|gz)$/i.test(v)) add(path.dirname(v));
        }
    }

    if (emu.id === 'ppsspp') {
        add(path.join(cfg, 'memstick', 'PSP', 'GAME'));
    }

    if (emu.id === 'duckstation') {
        const txt = leer(path.join(cfg, 'settings.ini'));
        for (const m of txt.matchAll(/^\s*(?:SearchDirectory|RecursiveSearchDirectory)\s*=\s*(.+)$/gmi)) add(m[1]);
    }

    return [...new Set(salida.map((p) => p.replace(/[\\/]+$/, '')))];
}

// Dossiers trouvés dans les configs des émulateurs déjà détectés.
function rutasDetectadas() {
    if (!cacheDetect) return [];
    const out = [];
    for (const e of cacheDetect.data.emuladores) {
        if (!e.found && !e.configDir) continue;
        out.push(...carpetasDesdeConfig(e));
    }
    return [...new Set(out)];
}

async function detectarEmuladores({ forzar = false } = {}) {
    if (!forzar && cacheDetect && Date.now() - cacheDetect.momento < TTL_DETECT) return cacheDetect.data;

    // [rework] Sources, de la plus sûre à la plus large : choix manuel de l'utilisateur, registre de
    // désinstallation et raccourcis (PowerShell), historique d'exécution Windows (reg.exe, sans PowerShell),
    // dossiers connus (+ Scoop), puis recherche disque bornée pour ceux qui manquent encore.
    const [meta, historial] = await Promise.all([leerMetaPowerShell(forzar), leerHistorialWindows()]);
    const RANG = { manuel: 0, registre: 1, 'menu-demarrer': 2, bureau: 2, historique: 3, dossier: 4, recherche: 5 };
    const porId = new Map();
    const proponer = (id, item) => {
        if (!id) return;
        let exe = item?.exe && existe(item.exe) ? item.exe : null;
        if (!exe) return;
        const def = EMULADORES.find((d) => d.id === id);
        if (def?.re && !def.re.test(path.basename(exe))) {
            exe = buscarExe(path.dirname(exe), def.exe, 1, def.re);   // ex. icône d'un désinstallateur
            if (!exe) return;
        }
        const previo = porId.get(id);
        if (!previo || (RANG[item.source] ?? 9) < (RANG[previo.source] ?? 9)) {
            porId.set(id, { exe, dir: path.dirname(exe), version: item.version || '', source: item.source || 'windows' });
        }
    };
    for (const [id, exe] of Object.entries(exesManuels())) proponer(id, { exe, source: 'manuel' });
    for (const exe of historial) proponer(idDeExe(exe), { exe, source: 'historique' });
    for (const item of meta) {
        const id = idDeNombre(item?.name) || idDeNombre(item?.exe);
        if (!id) continue;
        const exe = item?.exe && existe(item.exe) ? item.exe : null;
        if (!exe) continue;
        const previo = porId.get(id);
        if (previo?.source === 'manuel') continue;
        if (!previo || (RANG[item.source] ?? 9) < (RANG[previo.source] ?? 9)) {
            porId.set(id, {
                exe,
                dir: item.dir || path.dirname(exe),
                version: item.version || '',
                source: item.source || 'windows'
            });
        }
    }

    const emuladores = EMULADORES.map((def) => {
        let encontrado = porId.get(def.id) || null;
        let exe = encontrado?.exe || null;

        if (!exe) {
            for (const carpeta of def.dirs.map(expandir)) {
                if (!esCarpeta(carpeta)) continue;
                const hallado = buscarExe(carpeta, def.exe, 2, def.re);
                if (hallado) { exe = hallado; encontrado = { exe: hallado, dir: path.dirname(hallado), version: '', source: 'dossier' }; break; }
            }
        }

        const cfg = carpetaConfig(def);
        const base = {
            id: def.id,
            name: def.name,
            systems: def.systems,
            web: def.web,
            found: !!exe,
            exe: exe || null,
            dir: exe ? (encontrado?.dir || path.dirname(exe)) : null,
            configDir: cfg,
            version: encontrado?.version || '',
            source: encontrado?.source || null
        };
        return base;
    });

    // [rework] Recherche disque bornée (≈ 4 s) pour les émulateurs encore introuvables, en priorité
    // ceux dont un dossier de configuration existe (ils ont donc été utilisés sur ce PC).
    const manquants = emuladores.filter((e) => !e.found);
    if (manquants.length) {
        const trouves = await buscarEnDisco(manquants.map((e) => e.id), { forzar });
        for (const e of manquants) {
            const exe = trouves[e.id];
            if (!exe) continue;
            Object.assign(e, { found: true, exe, dir: path.dirname(exe), source: 'recherche' });
        }
    }
    for (const e of emuladores) {
        e.manuel = e.source === 'manuel';
        e.portable = e.found && e.source !== 'registre' && !/\\(program files( \(x86\))?|windowsapps)\\/i.test((e.dir || '') + '\\');
    }

    // Un émulateur détecté mais dont le dossier de configuration est ailleurs
    // (portable) : le dossier de l'exécutable fait foi.
    for (const e of emuladores) {
        if (e.found && !e.configDir && esCarpeta(e.dir)) {
            const portable = path.join(e.dir, 'portable.txt');
            const cfgLocal = path.join(e.dir, 'config');
            if (existe(portable) || esCarpeta(cfgLocal)) e.configDir = e.dir;
        }
    }

    const data = {
        emuladores,
        resumen: {
            total: emuladores.length,
            instalados: emuladores.filter((e) => e.found).length,
            sistemas: [...new Set(emuladores.filter((e) => e.found).flatMap((e) => e.systems))]
        },
        scannedAt: new Date().toISOString()
    };
    cacheDetect = { momento: Date.now(), data };
    return data;
}

// ─────────────────────────── Configuration ───────────────────────────
const CONFIG_PATH = () => path.join(appDir(), 'config.json');

function leerConfig() {
    try {
        const p = CONFIG_PATH();
        if (!existe(p)) return {};
        return JSON.parse(fs.readFileSync(p, 'utf8')) || {};
    } catch { return {}; }
}

function guardarConfig(clave, valor) {
    try {
        const p = CONFIG_PATH();
        let cfg = {};
        try { if (existe(p)) cfg = JSON.parse(fs.readFileSync(p, 'utf8')) || {}; } catch { cfg = {}; }
        cfg[clave] = valor;
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, JSON.stringify(cfg, null, 2), 'utf8');
        return true;
    } catch { return false; }
}

function rutasPorDefecto() {
    const base = [
        path.join(docsDir(), 'Roms'), path.join(docsDir(), 'ROMs'),
        path.join(os.homedir(), 'Downloads', 'Roms'), path.join(os.homedir(), 'Desktop', 'Roms'),
        'C:\\Roms', 'D:\\Roms', 'E:\\Roms', 'D:\\Games\\Roms', 'D:\\Jeux\\Roms'
    ];
    const todas = [...base, ...rutasDetectadas()];
    return [...new Set(todas.map((p) => p.replace(/[\\/]+$/, '')))].filter(esCarpeta);
}

function leerAjustes() {
    const cfg = leerConfig();
    // Une liste enregistrée (même vide) est un choix de l'utilisateur : on ne la remplace pas.
    const tieneClave = Array.isArray(cfg.emuladoresRutas);
    const rutas = tieneClave ? cfg.emuladoresRutas.filter(Boolean) : [];
    return {
        rutas: tieneClave ? rutas : rutasPorDefecto(),
        rutasPersonalizadas: tieneClave,
        scanAuto: cfg.emuladoresScanAuto !== false,
        ocultos: Array.isArray(cfg.emuladoresOcultos) ? cfg.emuladoresOcultos : [],
        mando: cfg.emuladoresMando || null,
        majAuto: cfg.emuladoresMajAuto !== false   // [rework] activé par défaut (portables gérés par l'application uniquement)
    };
}

function setAjustes(patch = {}) {
    if (Array.isArray(patch.rutas)) guardarConfig('emuladoresRutas', patch.rutas.map((r) => String(r).replace(/[\\/]+$/, '')).filter(Boolean));
    if (typeof patch.scanAuto === 'boolean') guardarConfig('emuladoresScanAuto', patch.scanAuto);
    if (Array.isArray(patch.ocultos)) guardarConfig('emuladoresOcultos', patch.ocultos);
    if (typeof patch.majAuto === 'boolean') guardarConfig('emuladoresMajAuto', patch.majAuto);   // [rework]
    return leerAjustes();
}

// ─────────────────────────── Bibliothèque rétro ───────────────────────────
function sistemaPorRuta(ruta, ext) {
    const directo = EXT_SISTEMA[ext];
    if (directo) return directo;
    const t = String(ruta).toLowerCase().replace(/\\/g, '/');
    const pistas = [
        [/(^|\/)(ps2|playstation ?2|pcsx2)(\/|$)/, 'ps2'],
        [/(^|\/)(ps3|playstation ?3|rpcs3)(\/|$)/, 'ps3'],
        [/(^|\/)(ps4|playstation ?4|shadps4)(\/|$)/, 'ps4'],
        [/(^|\/)(psp|ppsspp)(\/|$)/, 'psp'],
        [/(^|\/)(vita|psvita|vita3k)(\/|$)/, 'psvita'],
        [/(^|\/)(ps1|psx|playstation|duckstation|epsxe)(\/|$)/, 'ps1'],
        [/(^|\/)(gamecube|game ?cube|\bgc\b|dolphin)(\/|$)/, 'gc'],
        [/(^|\/)(wii ?u|wiiu|cemu)(\/|$)/, 'wiiu'],
        [/(^|\/)(wii)(\/|$)/, 'wii'],
        [/(^|\/)(switch|ryujinx|yuzu|sudachi)(\/|$)/, 'switch'],
        [/(^|\/)(3ds|citra|azahar)(\/|$)/, '3ds'],
        [/(^|\/)(nds|ds|melonds|desmume)(\/|$)/, 'nds'],
        [/(^|\/)(gba|game ?boy ?advance)(\/|$)/, 'gba'],
        [/(^|\/)(gbc|game ?boy ?color)(\/|$)/, 'gbc'],
        [/(^|\/)(gb|game ?boy)(\/|$)/, 'gb'],
        [/(^|\/)(snes|super ?nintendo|snes9x)(\/|$)/, 'snes'],
        [/(^|\/)(nes|fceux)(\/|$)/, 'nes'],
        [/(^|\/)(n64|nintendo ?64|project64|mupen)(\/|$)/, 'n64'],
        [/(^|\/)(xbox ?360|xenia)(\/|$)/, 'xbox360'],
        [/(^|\/)(xbox|xemu)(\/|$)/, 'xbox'],
        [/(^|\/)(dreamcast|gdi|saturn)(\/|$)/, 'dreamcast'],
        [/(^|\/)(mega ?drive|genesis)(\/|$)/, 'genesis'],
        [/(^|\/)(arcade|mame|fbneo)(\/|$)/, 'arcade']
    ];
    for (const [regex, sistema] of pistas) if (regex.test(t)) return sistema;
    if (ext === '.cue' || ext === '.m3u') return 'ps1';
    if (ext === '.gdi') return 'dreamcast';
    if (ext === '.iso' || ext === '.bin' || ext === '.chd' || ext === '.img') return 'ps2';
    return 'multi';
}

function esRom(ruta, ext) {
    const conocido = ext in EXT_SISTEMA;
    const disco = ['.iso', '.bin', '.cue', '.chd', '.img', '.mdf', '.nrg', '.gdi', '.m3u'].includes(ext);
    if (!conocido && !disco) return false;
    if (conocido && EXT_SISTEMA[ext] === null) return false;
    try {
        const st = fs.statSync(ruta);
        if (!st.isFile()) return false;
        return st.size >= (DESCRIPTORES.has(ext) ? 8 : 16 * 1024);
    } catch { return false; }
}

function recorrer(rutaBase, salida, estado) {
    if (estado.truncado) return;
    if (Date.now() - estado.inicio > WALK_TIME_BUDGET) { estado.truncado = true; return; }
    let hijos;
    try { hijos = fs.readdirSync(rutaBase, { withFileTypes: true }); } catch { return; }
    // Un .cue/.gdi/.m3u décrit ses pistes .bin : on garde l'index, pas les pistes.
    const conDescriptor = hijos.some((h) => h.isFile() && DESCRIPTORES.has(path.extname(h.name).toLowerCase()));
    for (const hijo of hijos) {
        if (estado.truncado) return;
        if (hijo.name.startsWith('.')) continue;
        const p = path.join(rutaBase, hijo.name);
        if (hijo.isDirectory()) {
            const nombre = hijo.name.toLowerCase();
            if (SKIP_DIRS.has(nombre)) continue;
            if (estado.profundidad >= MAX_DEPTH) continue;
            estado.profundidad++;
            recorrer(p, salida, estado);
            estado.profundidad--;
            continue;
        }
        if (!hijo.isFile()) continue;
        estado.entradas++;
        if (estado.entradas > MAX_WALK_ENTRIES) { estado.truncado = true; return; }
        const ext = path.extname(hijo.name).toLowerCase();
        if (!esRom(p, ext)) continue;
        // Un .bin accompagné d'un index .cue/.gdi/.m3u est une piste, pas le jeu.
        if (ext === '.bin' && conDescriptor) continue;
        let size = 0;
        try { size = fs.statSync(p).size; } catch { continue; }
        salida.push({ path: p, name: path.basename(p, path.extname(p)), ext, size });
        if (salida.length >= MAX_ROM_FILES) { estado.truncado = true; return; }
    }
}

function firmaRutas(rutas) {
    return rutas.map((r) => clave(r)).sort().join('|');
}

async function listarRoms({ forzar = false } = {}) {
    const detectado = await detectarEmuladores();
    const ajustes = leerAjustes();
    const firma = firmaRutas(ajustes.rutas);
    if (!forzar && cacheRoms && Date.now() - cacheRoms.momento < TTL_ROMS && cacheRoms.firma === firma) {
        return cacheRoms.data;
    }

    const disponibles = new Set(detectado.emuladores.filter((e) => e.found).map((e) => e.id));
    const porSistema = {};
    for (const e of detectado.emuladores) {
        if (!e.found) continue;
        for (const s of e.systems) (porSistema[s] ||= []).push(e.id);
    }
    const emuladorDe = (sistema) => (PREFERIDO[sistema] || []).find((id) => disponibles.has(id)) || null;

    const crudos = [];
    const estado = { entradas: 0, inicio: Date.now(), profundidad: 0, truncado: false };
    for (const raiz of ajustes.rutas) {
        if (!esCarpeta(raiz)) continue;
        estado.profundidad = 0;
        recorrer(raiz, crudos, estado);
        if (crudos.length >= MAX_ROM_FILES) break;
    }

    const vistos = new Set();
    const juegos = [];
    for (const rom of crudos) {
        const k = clave(rom.path);
        if (vistos.has(k)) continue;
        vistos.add(k);
        const sistema = sistemaPorRuta(rom.path, rom.ext);
        juegos.push({
            id: k,
            name: rom.name,
            path: rom.path,
            ext: rom.ext,
            size: rom.size,
            system: sistema,
            systemLabel: SISTEMAS[sistema] || sistema,
            emulator: emuladorDe(sistema)
        });
    }
    juegos.sort((a, b) => (a.systemLabel === b.systemLabel ? a.name.localeCompare(b.name) : a.systemLabel.localeCompare(b.systemLabel)));

    const conteo = {};
    for (const j of juegos) conteo[j.system] = (conteo[j.system] || 0) + 1;

    const data = {
        juegos,
        total: juegos.length,
        sistemas: Object.entries(conteo)
            .map(([id, n]) => ({ id, label: SISTEMAS[id] || id, count: n }))
            .sort((a, b) => b.count - a.count),
        truncado: estado.truncado,
        rutas: ajustes.rutas,
        scannedAt: new Date().toISOString()
    };
    cacheRoms = { momento: Date.now(), firma, data };
    return data;
}

// ─────────────────────────── Actions ───────────────────────────
async function lanzar({ emuladorId = null, romPath = null } = {}) {
    let id = emuladorId;
    if (!id && romPath) {
        const ext = path.extname(romPath).toLowerCase();
        const sistema = sistemaPorRuta(romPath, ext);
        const detectado = await detectarEmuladores();
        const disponibles = new Set(detectado.emuladores.filter((e) => e.found).map((e) => e.id));
        id = (PREFERIDO[sistema] || []).find((e) => disponibles.has(e)) || null;
        if (!id) {
            return { ok: false, error: `Aucun émulateur installé pour ${SISTEMAS[sistema] || sistema}.`, sistema };
        }
    }
    if (!id) return { ok: false, error: 'Aucun émulateur sélectionné.' };

    const detectado = await detectarEmuladores();
    const emu = detectado.emuladores.find((e) => e.id === id);
    if (!emu || !emu.found || !emu.exe) return { ok: false, error: 'Cet émulateur n’est pas installé.' };

    try {
        const args = [];
        if (romPath) {
            if (!existe(romPath)) return { ok: false, error: 'Le fichier du jeu est introuvable.' };
            args.push(romPath);
        }
        const hijo = spawn(emu.exe, args, {
            cwd: emu.dir || path.dirname(emu.exe),
            detached: true,
            stdio: 'ignore',
            windowsHide: false
        });
        hijo.unref();
        return { ok: true, emulator: emu.name, exe: emu.exe };
    } catch (err) {
        return { ok: false, error: err.message };
    }
}

function guardarMando(perfil) {
    const limpio = {
        id: String(perfil?.id || ''),
        label: String(perfil?.label || ''),
        mapping: String(perfil?.mapping || 'standard'),
        buttons: Number(perfil?.buttons) || 0,
        axes: Number(perfil?.axes) || 0,
        savedAt: new Date().toISOString()
    };
    const ok = guardarConfig('emuladoresMando', limpio);
    return { ok, perfil: limpio };
}

module.exports = {
    guardarExeManual,
    idDeExe,
    SISTEMAS,
    EMULADORES,
    PREFERIDO,
    detectarEmuladores,
    listarRoms,
    leerAjustes,
    setAjustes,
    rutasPorDefecto,
    lanzar,
    guardarMando,
    // exportés pour les tests
    _internals: { expandir, buscarExe, sistemaPorRuta, esRom, idDeNombre, carpetasDesdeConfig, exesDeRegQuery, idDeExe }
};
