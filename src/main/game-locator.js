// [design] Détection des jeux installés sur la machine, sans intervention de l'utilisateur.
// • Steam  : registre HKCU\Software\Valve\Steam + libraryfolders.vdf + appmanifest_*.acf.
// • Epic   : LauncherInstalled.dat + manifestes .egstore.
// • GOG    : registre GOG Galaxy.
// • Autres : entrées de désinstallation Windows (EA, Ubisoft, Battle.net, standalone).
// Le travail lourd est fait par PowerShell (src/main/ps/scan-games.ps1) en un seul processus,
// ~0,4 s mesuré. Le résultat est mis en cache mémoire pour éviter de relancer le scan.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const nexusDomain = require('./nexus-domain');

const SCRIPT = path.join(__dirname, 'ps', 'scan-games.ps1');
const TTL = 5 * 60 * 1000; // un rescan coûte ~0,4 s : inutile de le refaire à chaque ouverture

let cache = null;          // { momento, datos }
let enCurso = null;
let scriptTemporal = null;

// Dans l'app packagée, le script vit dans app.asar : PowerShell ne sait pas lire ce
// conteneur. On le copie une fois dans le dossier temporaire et on lance cette copie.
function rutaScript() {
    if (!/\.asar[\\/]/i.test(SCRIPT)) return SCRIPT;
    if (scriptTemporal && fs.existsSync(scriptTemporal)) return scriptTemporal;
    try {
        const { app } = require('electron');
        const destino = path.join(app.getPath('temp'), 'project-lightning-scan-games.ps1');
        fs.writeFileSync(destino, fs.readFileSync(SCRIPT));   // Buffer : préserve l'encodage
        scriptTemporal = destino;
        return destino;
    } catch {
        return SCRIPT;
    }
}

// Noms à ignorer : ce ne sont pas des jeux, même quand ils ont un dossier d'installation.
const RUIDO = /^(steamworks common redistributables|steam linux runtime|proton\b|wallpaper engine|steamvr\b|epic online services|easy anti-cheat|battleye|anti-?cheat|visual c\+\+|directx|\.net runtime|microsoft edge|webview2|windows sdk|microsoft visual studio|git|node\.js|python|java|adobe|microsoft 365|microsoft office|autohotkey|cheat engine|cpuz|cpu-z|crystaldiskinfo|gpu-z|hwinfo|7-zip|winrar|notepad\+\+|docker|wsl|obs studio|vc_redist)/i;

const PRIORIDAD = { steam: 0, epic: 1, gog: 2, registre: 3 };

function ejecutarPS() {
    return new Promise((res) => {
        const script = rutaScript();
        if (!fs.existsSync(script)) return res(null);
        execFile(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
            { encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 8 * 1024 * 1024 },
            (err, stdout) => {
                if (err) return res(null);
                try { res(JSON.parse(String(stdout || '{}'))); } catch { res(null); }
            }
        );
    });
}

function normalizarCarpeta(p) {
    if (!p) return null;
    const s = String(p).trim().replace(/[\\/]+$/, '');
    return s ? s : null;
}

function claveCarpeta(p) {
    return p ? p.toLowerCase().replace(/\//g, '\\') : null;
}

// Vrai si le dossier ressemble à un jeu : au moins un .exe à la racine ou dans un sous-dossier banal.
function pareceJuego(carpeta) {
    const sub = ['', 'Binaries', 'Bin', 'bin', 'bin64', 'Game', 'x64', 'Win64'];
    for (const s of sub) {
        const d = s ? path.join(carpeta, s) : carpeta;
        try {
            const hasta = s ? 200 : 400;
            const ents = fs.readdirSync(d, { withFileTypes: true });
            if (ents.slice(0, hasta).some((e) => e.isFile() && /\.exe$/i.test(e.name))) return true;
        } catch {}
    }
    return false;
}

function extraerExe(carpeta) {
    for (const s of ['', 'Binaries', 'Win64', 'bin', 'bin64', 'x64', 'Game']) {
        const d = s ? path.join(carpeta, s) : carpeta;
        try {
            const exes = fs.readdirSync(d).filter((n) => /\.exe$/i.test(n) && !/unins|setup|crash|launcher_?helper|vcredist|dxsetup|redist/i.test(n));
            if (exes.length) {
                // Le plus gros exécutable est presque toujours le jeu lui-même.
                let mejor = null, tam = -1;
                for (const n of exes) {
                    try {
                        const st = fs.statSync(path.join(d, n));
                        if (st.size > tam) { tam = st.size; mejor = n; }
                    } catch {}
                }
                if (mejor) return path.join(d, mejor);
            }
        } catch {}
    }
    return null;
}

function anadir(out, visto, { nombre, carpeta, fuente, appId, appName, id }) {
    const dir = normalizarCarpeta(carpeta);
    if (!dir || !nombre) return;
    const k = claveCarpeta(dir);
    if (!k || visto.has(k)) return;
    if (RUIDO.test(String(nombre).trim())) return;
    let existe = false;
    try { existe = fs.statSync(dir).isDirectory(); } catch {}
    if (!existe) return;
    visto.set(k, true);
    out.push({
        nombre: String(nombre).trim(),
        carpeta: dir,
        fuente,
        appId: appId ? String(appId) : null,
        appName: appName ? String(appName) : null,
        id: id ? String(id) : null
    });
}

// Fusionne les sources en gardant la plus fiable pour un même dossier.
function fusionar(datos) {
    const porCarpeta = new Map();
    const add = (item) => {
        const k = claveCarpeta(item.carpeta);
        if (!k) return;
        const prev = porCarpeta.get(k);
        if (!prev || PRIORIDAD[item.fuente] < PRIORIDAD[prev.fuente]) porCarpeta.set(k, item);
    };

    const visto = new Map();
    const tmp = [];
    for (const g of datos.steam || []) add({ nombre: g.nombre, carpeta: g.carpeta, fuente: 'steam', appId: g.appId });
    for (const g of datos.epic || []) add({ nombre: g.nombre, carpeta: g.carpeta, fuente: 'epic', appName: g.appName });
    for (const g of datos.gog || []) add({ nombre: g.nombre, carpeta: g.carpeta, fuente: 'gog', id: g.id });

    // Les autres sources ne servent qu'à compléter : on ignore ce qui est déjà couvert.
    const yaCubierto = new Set([...porCarpeta.values()].map((i) => claveCarpeta(i.carpeta)));
    for (const g of datos.otros || []) {
        if (yaCubierto.has(claveCarpeta(normalizarCarpeta(g.carpeta)))) continue;
        add({ nombre: g.nombre, carpeta: g.carpeta, fuente: 'registre' });
    }

    for (const item of porCarpeta.values()) anadir(tmp, visto, item);
    return tmp;
}

async function escanear({ forzar = false } = {}) {
    if (!forzar && cache && Date.now() - cache.momento < TTL) return cache.datos;
    if (enCurso) return enCurso;
    enCurso = (async () => {
        const raw = await ejecutarPS();
        const datos = fusionar(raw || {});
        // On ne garde que les dossiers qui contiennent réellement un exécutable.
        const limpios = datos.filter((g) => pareceJuego(g.carpeta) && !esSoftware(g));
        for (const g of limpios) g.exe = extraerExe(g.carpeta);
        cache = { momento: Date.now(), datos: limpios };
        return limpios;
    })().finally(() => { enCurso = null; });
    return enCurso;
}

// Les entrées du registre installées dans Program Files sont presque toujours des logiciels
// (navigateurs, codecs, outils). On ne les garde que si le titre correspond à un jeu connu.
const PROGRAM_FILES = [process.env['ProgramFiles'], process.env['ProgramFiles(x86)']]
    .filter(Boolean).map((p) => p.toLowerCase().replace(/[\\/]+$/, '') + '\\');

// Même logique pour les applications installées par utilisateur (Discord, Spotify, Ollama…).
const USUARIO = [process.env['LOCALAPPDATA'], process.env['APPDATA']]
    .filter(Boolean).map((p) => p.toLowerCase().replace(/[\\/]+$/, '') + '\\');

function enAlguna(dir, carpetas) {
    const d = String(dir || '').toLowerCase();
    return carpetas.some((p) => d.startsWith(p));
}

function esJuegoConocido(nombre) {
    return !!nexusDomain.conocido(nombre);
}

function esSoftware(g) {
    if (g.fuente !== 'registre') return false;
    const dentro = enAlguna(g.carpeta, PROGRAM_FILES) || enAlguna(g.carpeta, USUARIO);
    if (!dentro) return false;
    return !esJuegoConocido(g.nombre);
}

// Retrouve la fiche de détection correspondant à un dossier (ou à un exécutable).
function buscarPorCarpeta(lista, carpeta) {
    const k = claveCarpeta(normalizarCarpeta(carpeta));
    if (!k) return null;
    return (lista || []).find((g) => claveCarpeta(g.carpeta) === k)
        || (lista || []).find((g) => k.startsWith(claveCarpeta(g.carpeta) + '\\'))
        || null;
}

module.exports = { escanear, buscarPorCarpeta, pareceJuego, extraerExe, fusionar, RUIDO };
