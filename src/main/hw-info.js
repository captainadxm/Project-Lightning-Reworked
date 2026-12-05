// [design] Pastille de compatibilité matérielle — canaux IPC « hw:* ».
// Lit le processeur, la mémoire et la carte graphique EN LOCAL (rien n'est envoyé nulle part) et les compare
// aux configurations minimale et recommandée de la fiche Steam (appdetails, public, sans clé).
// La grille de scores GPU/CPU est faite à la main et APPROXIMATIVE (indice relatif : GTX 1060 = 100 pour les GPU,
// Core i5-4460 = 100 pour les CPU). Elle donne un ordre de grandeur, pas une mesure.
// Cache des exigences : userData/hw-compat.json (7 jours).
'use strict';

const { ipcMain, app, net } = require('electron');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const TTL_MS = 7 * 24 * 3600 * 1000;
const FILE = () => path.join(app.getPath('userData'), 'hw-compat.json');

// ───────────────────────── Grille GPU (≈ TimeSpy graphique / 42) ─────────────────────────
// [motif, score] — le premier motif qui correspond gagne, donc les variantes longues (Ti, Super, XT) d'abord.
const GPU = [
    // NVIDIA RTX 50
    [/rtx\s*5090/, 1140], [/rtx\s*5080/, 762], [/rtx\s*5070\s*ti/, 643], [/rtx\s*5070/, 524],
    [/rtx\s*5060\s*ti/, 357], [/rtx\s*5060/, 310], [/rtx\s*5050/, 214],
    // RTX 40
    [/rtx\s*4090/, 857], [/rtx\s*4080\s*super/, 679], [/rtx\s*4080/, 667], [/rtx\s*4070\s*ti\s*super/, 571],
    [/rtx\s*4070\s*ti/, 540], [/rtx\s*4070\s*super/, 488], [/rtx\s*4070/, 424], [/rtx\s*4060\s*ti/, 321],
    [/rtx\s*4060/, 252], [/rtx\s*4050/, 200],
    // RTX 30
    [/rtx\s*3090\s*ti/, 512], [/rtx\s*3090/, 476], [/rtx\s*3080\s*ti/, 464], [/rtx\s*3080/, 417],
    [/rtx\s*3070\s*ti/, 345], [/rtx\s*3070/, 321], [/rtx\s*3060\s*ti/, 279], [/rtx\s*3060/, 210], [/rtx\s*3050/, 148],
    // RTX 20
    [/rtx\s*2080\s*ti/, 326], [/rtx\s*2080\s*super/, 274], [/rtx\s*2080/, 262], [/rtx\s*2070\s*super/, 238],
    [/rtx\s*2070/, 214], [/rtx\s*2060\s*super/, 210], [/rtx\s*2060/, 183],
    // GTX 16
    [/gtx\s*1660\s*(ti|super)/, 145], [/gtx\s*1660/, 128], [/gtx\s*1650\s*super/, 107], [/gtx\s*1650/, 86], [/gtx\s*1630/, 38],
    // GTX 10
    [/(?<!gtx\s)titan\s*xp?\b|titan\s*pascal/, 230], [/gtx\s*1080\s*ti/, 233], [/gtx\s*1080/, 178], [/gtx\s*1070\s*ti/, 160],
    [/gtx\s*1070/, 145], [/gtx\s*1060.{0,6}3\s*gb/, 92], [/gtx\s*1060/, 100], [/gtx\s*1050\s*ti/, 48], [/gtx\s*1050/, 36],
    [/gt\s*1030/, 24],
    // GTX 9 / 7 / 6
    [/gtx\s*titan\s*x/, 140], [/gtx\s*980\s*ti/, 133], [/gtx\s*980/, 102], [/gtx\s*970/, 86], [/gtx\s*960/, 55],
    [/gtx\s*950/, 45], [/gtx\s*780\s*ti/, 70], [/gtx\s*titan/, 62], [/gtx\s*780/, 57], [/gtx\s*770/, 43],
    [/gtx\s*760/, 36], [/gtx\s*750\s*ti/, 29], [/gtx\s*750/, 24], [/gtx\s*690/, 55], [/gtx\s*680/, 40],
    [/gtx\s*670/, 36], [/gtx\s*660\s*ti/, 32], [/gtx\s*660/, 29], [/gtx\s*650\s*ti/, 19], [/gtx\s*650/, 14],
    [/gtx\s*5[6-9]0/, 18], [/gtx\s*4[6-9]0/, 15], [/gts\s*450|gt\s*7[1-4]0|gt\s*6[34]0/, 9],
    // AMD RX 9000 / 7000 / 6000
    [/rx\s*9070\s*xt/, 702], [/rx\s*9070/, 619], [/rx\s*9060\s*xt/, 357],
    [/rx\s*7900\s*xtx/, 714], [/rx\s*7900\s*xt/, 619], [/rx\s*7900\s*gre/, 512], [/rx\s*7800\s*xt/, 464],
    [/rx\s*7700\s*xt/, 405], [/rx\s*7700/, 380], [/rx\s*7600\s*xt/, 262], [/rx\s*7600/, 257],
    [/rx\s*6950\s*xt/, 512], [/rx\s*6900\s*xt/, 476], [/rx\s*6800\s*xt/, 440], [/rx\s*6800/, 369],
    [/rx\s*6750\s*xt/, 305], [/rx\s*6700\s*xt/, 286], [/rx\s*6700/, 260], [/rx\s*6650\s*xt/, 236],
    [/rx\s*6600\s*xt/, 221], [/rx\s*6600/, 190], [/rx\s*6500\s*xt/, 107], [/rx\s*6400/, 86],
    // RX 5000 / Vega / Polaris
    [/rx\s*5700\s*xt/, 219], [/rx\s*5700/, 198], [/rx\s*5600\s*xt/, 174], [/rx\s*5600/, 160], [/rx\s*5500\s*xt/, 114],
    [/rx\s*5500/, 100], [/radeon\s*vii/, 207], [/vega\s*64/, 169], [/vega\s*56/, 152],
    [/rx\s*590/, 107], [/rx\s*580/, 100], [/rx\s*570/, 88], [/rx\s*560/, 38], [/rx\s*550/, 24],
    [/rx\s*480/, 93], [/rx\s*470/, 76], [/rx\s*460/, 38],
    // R9 / R7 / HD
    [/fury\s*x/, 148], [/r9\s*fury|r9\s*nano/, 138], [/r9\s*390x/, 92], [/r9\s*390/, 88], [/r9\s*290x/, 86],
    [/r9\s*290/, 79], [/r9\s*380x/, 66], [/r9\s*380/, 62], [/r9\s*285/, 58], [/r9\s*280x/, 60], [/r9\s*280/, 52],
    [/r9\s*270x/, 43], [/r9\s*270/, 40], [/r7\s*370/, 38], [/r7\s*360|r7\s*260x/, 30], [/r7\s*2[45]0/, 18],
    [/hd\s*7970/, 60], [/hd\s*7950/, 50], [/hd\s*7870/, 40], [/hd\s*7850/, 33], [/hd\s*7790/, 28], [/hd\s*77[0-7]0/, 22],
    [/hd\s*69[0-9]0/, 24], [/hd\s*68[0-9]0/, 18], [/hd\s*58[0-9]0/, 15], [/hd\s*57[0-9]0/, 11], [/hd\s*[4-6]\d{3}/, 7],
    // Intel Arc / intégrés
    [/arc\s*b580/, 345], [/arc\s*b570/, 298], [/arc\s*a770/, 329], [/arc\s*a750/, 298], [/arc\s*a580/, 238],
    [/arc\s*a380/, 102], [/arc\s*a310/, 70], [/arc\s*(140|130)v|arc\s*graphics/, 80],
    [/iris\s*xe/, 36], [/iris\s*(plus|pro)/, 22], [/uhd\s*7[0-9]0/, 17], [/uhd\s*6[0-9]0|uhd\s*graphics/, 12],
    [/hd\s*graphics\s*[56]\d{2}/, 10], [/hd\s*graphics\s*4\d{3}/, 6], [/intel.*hd\s*graphics/, 8],
    // AMD intégrés
    [/radeon\s*890m/, 90], [/radeon\s*880m/, 80], [/radeon\s*780m/, 71], [/radeon\s*760m/, 60], [/radeon\s*680m/, 64],
    [/radeon\s*660m/, 45], [/vega\s*11/, 33], [/vega\s*(8|10)\b/, 29], [/vega\s*[367]\b/, 22],
    [/steam\s*deck|van\s*gogh/, 40], [/radeon.*graphics/, 36]
];

// ───────────────────────── Grille CPU (indice jeu, i5-4460 = 100) ─────────────────────────
const CPU_LISTE = [
    [/fx[\s-]*9\d{3}/, 90], [/fx[\s-]*8\d{3}/, 80], [/fx[\s-]*6\d{3}/, 65], [/fx[\s-]*4\d{3}/, 50],
    [/phenom\s*ii\s*x6/, 60], [/phenom\s*ii\s*x4/, 50], [/phenom/, 40], [/athlon\s*ii\s*x4/, 40], [/athlon\s*ii/, 30],
    [/athlon\s*(gold\s*)?3000g/, 75], [/athlon\s*(silver\s*)?2\d{2}ge/, 70], [/athlon\s*64/, 15], [/athlon/, 45],
    [/a10[\s-]*\d{4}/, 55], [/a8[\s-]*\d{4}/, 45], [/a[46][\s-]*\d{4}/, 35],
    [/core\s*2\s*quad|q9[0-9]{3}/, 42], [/q6600|q8[0-9]{3}/, 35], [/core\s*2\s*duo|e8[0-9]{3}/, 30], [/core\s*2\s+(duo|extreme)|\be[4-7][0-9]{3}\b/, 25],
    [/pentium\s*(gold\s*)?g7\d{3}/, 120], [/pentium\s*(gold\s*)?g6\d{3}/, 100], [/pentium\s*(gold\s*)?g5\d{3}/, 90],
    [/pentium\s*g4\d{3}/, 85], [/pentium\s*g3\d{3}/, 60], [/pentium/, 50], [/celeron/, 40],
    [/i7[\s-]*9[2-9]0x?\b/, 65], [/i7[\s-]*8[67]0\b/, 60], [/i5[\s-]*7[56]0\b/, 55], [/i3[\s-]*5[34]0\b/, 35],
    [/xeon\s*e3[\s-]*12\d{2}\s*v[56]/, 140], [/xeon\s*e3[\s-]*12\d{2}\s*v[34]/, 110], [/xeon\s*e3/, 90], [/xeon\s*e5/, 85], [/xeon/, 90]
];
const INTEL_GEN = { 2: 80, 3: 88, 4: 100, 5: 110, 6: 122, 7: 132, 8: 150, 9: 160, 10: 175, 11: 200, 12: 240, 13: 275, 14: 285 };
const INTEL_TIER = { 3: 0.72, 5: 1.0, 7: 1.18, 9: 1.32 };
const RYZEN_GEN = { 1: 120, 2: 130, 3: 165, 4: 165, 5: 220, 7: 270, 8: 275, 9: 310 };
const RYZEN_TIER = { 3: 0.75, 5: 1.0, 7: 1.12, 9: 1.22 };

const norm = (s) => String(s || '').toLowerCase().replace(/[®™()]/g, ' ').replace(/\s+/g, ' ').trim();

function scoreGPU(nombre) {
    const s = norm(nombre);
    if (!s) return null;
    for (const [re, v] of GPU) {
        if (re.test(s)) {
            const portable = /laptop|mobile|max-?q|\b\d{3,4}m\b/.test(s) && !/radeon\s*\d{3}m/.test(s);
            return Math.round(v * (portable ? 0.8 : 1));
        }
    }
    return null;
}

function scoreCPU(nombre) {
    const s = norm(nombre);
    if (!s) return null;
    // Intel Core Ultra (2xx bureau, 1xx/2xxV portable)
    let m = s.match(/ultra\s*([579])\s*(\d)(\d{2})([a-z]*)/);
    if (m) {
        const base = { 5: 300, 7: 350, 9: 380 }[m[1]];
        const portable = m[2] === '1' || /[uhv]$/.test(m[4]);
        return Math.round(base * (portable ? 0.75 : 1));
    }
    // Intel Core iN-XXXX(X)
    m = s.match(/i([3579])[\s-]*(?:(1[0-4])\d{2,3}|([2-9])\d{3})([a-z]*)/);
    if (m) {
        const base = INTEL_GEN[+(m[2] || m[3])];
        if (base) {
            const suf = m[4] || '';
            let f = INTEL_TIER[m[1]];
            if (/k/.test(suf)) f *= 1.08;
            if (/[uyg]/.test(suf)) f *= 0.6; else if (/h/.test(suf)) f *= 0.85;
            return Math.round(base * f);
        }
    }
    // AMD Ryzen N XYZZ(X/X3D/G/U/H)
    m = s.match(/ryzen\s*([3579])\s*(?:pro\s*)?(\d)(\d{3})\s*([a-z0-9]*)/);
    if (m) {
        const base = RYZEN_GEN[m[2]];
        if (base) {
            const suf = m[4] || '';
            let f = RYZEN_TIER[m[1]];
            if (/x3d/.test(suf)) f *= 1.2; else if (/x/.test(suf)) f *= 1.04;
            if (/u/.test(suf)) f *= 0.6; else if (/h/.test(suf)) f *= 0.85; else if (/g/.test(suf)) f *= 0.92;
            return Math.round(base * f);
        }
    }
    for (const [re, v] of CPU_LISTE) if (re.test(s)) return v;
    return null;
}

// Exigences formulées sans modèle (« Quad core 2.5 GHz », « 2 GB VRAM ») : estimation grossière.
function cpuGenerico(s) {
    s = norm(s);
    let v = null;
    if (/(octa|8)[\s-]*core/.test(s)) v = 140; else if (/(hexa|six|6)[\s-]*core/.test(s)) v = 110;
    else if (/(quad|4)[\s-]*core/.test(s)) v = 70; else if (/(dual|2)[\s-]*core/.test(s)) v = 40;
    const ghz = s.match(/(\d(?:[.,]\d+)?)\s*ghz/);
    if (v == null && ghz) v = Math.round(parseFloat(ghz[1].replace(',', '.')) * 22);
    return v;
}
function gpuGenerico(s) {
    s = norm(s);
    const m = s.match(/(\d+(?:[.,]\d+)?)\s*(gb|go|mb|mo)\b/);
    if (!m) return null;
    let gb = parseFloat(m[1].replace(',', '.'));
    if (/m/.test(m[2])) gb /= 1024;
    const t = [[16, 380], [12, 260], [10, 220], [8, 170], [6, 110], [4, 90], [3, 75], [2, 45], [1, 25], [0.5, 12]];
    for (const [g, v] of t) if (gb >= g) return v;
    return 8;
}

// Une ligne d'exigence propose souvent des alternatives (« GTX 970 / RX 290 », « … or … »).
function scoreAlternativas(texto, fn, generico) {
    const partes = String(texto || '').split(/\s*(?:\/|\bor\b|\bou\b|\||;|,(?=\s*(?:amd|intel|nvidia|radeon|geforce|ryzen|core)))\s*/i);
    const vals = partes.map(fn).filter((v) => v != null);
    if (vals.length) return { score: Math.round(vals.reduce((a, b) => a + b, 0) / vals.length), aproximado: false };
    const g = generico(texto);
    return g != null ? { score: g, aproximado: true } : null;
}

// ───────────────────────── Matériel local ─────────────────────────
let hwCache = null;

function ps(cmd) {
    return new Promise((res) => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 8000 },
            (err, out) => res(err ? '' : String(out || '')));
    });
}

async function leerGPUs() {
    const nombres = new Set();
    if (process.platform === 'win32') {
        const out = await ps('Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name }');
        out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((n) => nombres.add(n));
    }
    if (!nombres.size) {
        try {
            const info = await app.getGPUInfo('complete');
            for (const d of info?.gpuDevice || []) if (d.deviceString) nombres.add(d.deviceString);
        } catch {}
    }
    return [...nombres].filter((n) => !/microsoft basic|remote display|virtual|parsec|meta virtual/i.test(n));
}

async function hwInfo() {
    if (hwCache) return hwCache;
    const cpu = (os.cpus()[0]?.model || '').replace(/\s+/g, ' ').trim();
    // Windows réserve un peu de mémoire : 31,2 Go visibles = barrettes de 32 Go.
    const ramGB = Math.max(1, Math.round(os.totalmem() / 1024 ** 3 / 2) * 2);
    const gpus = await leerGPUs();
    // « AMD Radeon(TM) Graphics » sur un Ryzen 7000/9000 de bureau sans G = 2 unités de calcul, très faible.
    const igpuMinimo = /ryzen\s*[3579]\s*[79]\d{3}(?!\s*[a-z]*g)/i.test(cpu);
    const puntuar = (g) => (igpuMinimo && /^amd radeon graphics$/.test(norm(g).replace(/\s*\btm\b\s*/g, ' ').trim()) ? 10 : scoreGPU(g));
    // La carte la plus puissante (portable : la dédiée plutôt que l'intégrée).
    let gpu = gpus[0] || '', gpuScore = null;
    for (const g of gpus) { const v = puntuar(g); if (v != null && (gpuScore == null || v > gpuScore)) { gpuScore = v; gpu = g; } }
    const cpuScore = scoreCPU(cpu);
    hwCache = { cpu, cpuScore, cpuNucleos: os.cpus().length, gpu, gpus, gpuScore, ramGB };
    return hwCache;
}

// ───────────────────────── Exigences Steam ─────────────────────────
let cache = null;
function cargar() {
    if (cache) return cache;
    try { cache = JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch { cache = {}; }
    cache.req = cache.req || {};
    return cache;
}
function guardar() {
    try { fs.writeFileSync(FILE() + '.tmp', JSON.stringify(cache), 'utf8'); fs.renameSync(FILE() + '.tmp', FILE()); } catch {}
}

function texto(html) {
    return String(html || '')
        .replace(/<br\s*\/?>|<\/li>|<\/p>/gi, '\n').replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&reg;|&trade;/g, '').replace(/&#\d+;/g, ' ')
        .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

function campo(lineas, etiquetas) {
    for (const l of lineas) {
        const m = l.match(new RegExp('^(?:' + etiquetas + ')\\s*[:：]\\s*(.+)$', 'i'));
        if (m) return m[1];
    }
    return null;
}

function analizar(html) {
    const l = texto(html);
    if (!l.length) return null;
    const cpu = campo(l, 'processor|processeur|cpu|procesador');
    const gpu = campo(l, 'graphics|video card|graphics card|carte graphique|gpu|video|gráficos');
    const mem = campo(l, 'memory|mémoire|ram|memoria');
    let ramGB = null;
    const mm = String(mem || '').match(/(\d+(?:[.,]\d+)?)\s*(gb|go|mb|mo)/i);
    if (mm) { ramGB = parseFloat(mm[1].replace(',', '.')); if (/m/i.test(mm[2])) ramGB /= 1024; }
    const c = cpu ? scoreAlternativas(cpu, scoreCPU, cpuGenerico) : null;
    const g = gpu ? scoreAlternativas(gpu, scoreGPU, gpuGenerico) : null;
    if (!c && !g && ramGB == null) return null;
    return { cpu, gpu, ramGB, cpuScore: c?.score ?? null, gpuScore: g?.score ?? null, aproximado: !!(c?.aproximado || g?.aproximado) };
}

function getJSON(url) {
    return new Promise((res, rej) => {
        const req = net.request({ url, method: 'GET' });
        let buf = '';
        const t = setTimeout(() => { try { req.abort(); } catch {} rej(new Error('timeout')); }, 10000);
        req.on('response', (r) => {
            r.on('data', (d) => { buf += d; });
            r.on('end', () => { clearTimeout(t); try { res(JSON.parse(buf)); } catch (e) { rej(e); } });
        });
        req.on('error', (e) => { clearTimeout(t); rej(e); });
        req.end();
    });
}

async function exigencias(appid) {
    appid = String(appid || '').replace(/\D/g, '');
    if (!appid) return null;
    const c = cargar();
    const e = c.req[appid];
    if (e && Date.now() - e.t < TTL_MS) return e.d;
    try {
        const j = await getJSON(`https://store.steampowered.com/api/appdetails?appids=${appid}&l=english&cc=us`);
        const pc = j?.[appid]?.data?.pc_requirements;
        const d = pc && !Array.isArray(pc) ? { min: analizar(pc.minimum), rec: analizar(pc.recommended) } : { min: null, rec: null };
        c.req[appid] = { t: Date.now(), d };
        guardar();
        return d;
    } catch {
        return e?.d ?? null;   // hors ligne : ancien résultat s'il existe
    }
}

// ───────────────────────── Verdict ─────────────────────────
// Ratio global = le maillon faible (le GPU pèse plein, le CPU un peu moins car il limite moins souvent).
function ratio(hw, req) {
    if (!req) return null;
    const r = [];
    if (hw.gpuScore != null && req.gpuScore) r.push(hw.gpuScore / req.gpuScore);
    if (hw.cpuScore != null && req.cpuScore) r.push(Math.pow(hw.cpuScore / req.cpuScore, 0.75));
    return r.length ? Math.min(...r) : null;
}

async function compat(appid) {
    const [hw, req] = await Promise.all([hwInfo(), exigencias(appid)]);
    const base = { hw: { cpu: hw.cpu, gpu: hw.gpu, ramGB: hw.ramGB }, req, aproximado: true };
    if (!req || (!req.min && !req.rec)) return { ...base, nivel: 'desconocido', texto: null };
    const min = req.min || null;
    let rec = req.rec || null;
    // Pas de config recommandée : on l'estime à ~1,8 × la minimale.
    if (!rec && min) rec = { ...min, gpuScore: min.gpuScore && Math.round(min.gpuScore * 1.8), cpuScore: min.cpuScore && Math.round(min.cpuScore * 1.4), ramGB: min.ramGB };
    const rRec = ratio(hw, rec);
    const rMin = ratio(hw, min) ?? (rRec != null ? rRec * 1.8 : null);
    if (rRec == null && rMin == null) return { ...base, nivel: 'desconocido', texto: null };

    let nivel, texto;
    if (rRec != null && rRec >= 1) {
        nivel = 'verde';
        texto = rRec >= 3 ? '4K • 60 FPS • High' : rRec >= 1.8 ? '1440p • 60 FPS • High' : '1080p • 60 FPS • High';
    } else if (rMin != null && rMin >= 1) {
        nivel = 'amarillo';
        texto = rMin >= 1.5 ? '1080p • 60 FPS • Medium' : '1080p • 30 FPS • Low';
    } else {
        nivel = 'rojo';
        texto = rMin != null && rMin >= 0.7 ? '720p • 30 FPS • Low' : null;
    }
    // La mémoire plafonne le verdict.
    if (min?.ramGB && hw.ramGB + 0.5 < min.ramGB) { nivel = 'rojo'; }
    else if (rec?.ramGB && hw.ramGB + 0.5 < rec.ramGB && nivel === 'verde') { nivel = 'amarillo'; texto = '1080p • 60 FPS • Medium'; }

    const desconocidos = hw.gpuScore == null || hw.cpuScore == null;
    return { ...base, nivel, texto, ratioRec: rRec, ratioMin: rMin, aproximado: true, materialIncompleto: desconocidos };
}

function registrarHwIPC() {
    ipcMain.handle('hw:info', async () => hwInfo());
    ipcMain.handle('hw:compat', async (_e, { appid } = {}) => {
        try { return await compat(appid); } catch (e) { return { nivel: 'desconocido', texto: null, error: String(e?.message || e) }; }
    });
}

module.exports = { registrarHwIPC, hwInfo, compat, scoreGPU, scoreCPU, analizar };
