'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Lancement automatique des installateurs de repacks (setup.exe) et clics
// automatiques sur « Continuer / Suivant / Installer / Terminer ».
// Le travail réel se fait dans ps/auto-installer.ps1 (UI Automation) : ce
// module ne fait que lancer l'exe, suivre le script et remonter les événements.
// ─────────────────────────────────────────────────────────────────────────────

const path = require('path');
const fs = require('fs');
const os = require('os');
const readline = require('readline');
const { spawn } = require('child_process');

const SCRIPT = path.join(__dirname, 'ps', 'auto-installer.ps1');
let scriptTemporal = null;
let procesoClics = null;
let estado = { activo: false, ruta: null, clics: 0, detalle: '' };

// PowerShell ne lit pas l'intérieur de app.asar : on copie le .ps1 dans %TEMP%.
function rutaScript() {
    if (!/\.asar[\\/]/i.test(SCRIPT)) return SCRIPT;
    if (scriptTemporal && fs.existsSync(scriptTemporal)) return scriptTemporal;
    try {
        const { app } = require('electron');
        const destino = path.join(app.getPath('temp'), 'project-lightning-auto-installer.ps1');
        fs.writeFileSync(destino, fs.readFileSync(SCRIPT)); // Buffer : préserve l'encodage
        scriptTemporal = destino;
        return destino;
    } catch {
        return SCRIPT;
    }
}

function prioridad(candidato) {
    const nombre = path.basename(String(candidato?.path || candidato?.name || '')).toLowerCase();
    if (nombre === 'setup.exe' || nombre === 'setup' || nombre === 'setup.app') return 0;
    if (nombre.startsWith('setup')) return 1;
    if (nombre.includes('install')) return 2;
    if (nombre.includes('sfv') || nombre.includes('verify') || nombre.includes('md5') || nombre.includes('crc')) return 9;
    return 5;
}

// Choisit l'installateur à lancer : setup.exe d'abord, jamais QuickSFV en premier.
function elegirInstalador(instaladores = []) {
    const lista = (Array.isArray(instaladores) ? instaladores : [])
        .filter((c) => c && c.path)
        .slice();
    if (!lista.length) return null;
    lista.sort((a, b) => {
        const d = prioridad(a) - prioridad(b);
        if (d !== 0) return d;
        return String(a.name || path.basename(a.path)).localeCompare(String(b.name || path.basename(b.path)));
    });
    return lista[0];
}

// Dossier de base de la bibliothèque de jeux : disque avec un dossier \Games
// existant, sinon le disque fixe avec le plus d'espace libre, sinon C:\Games.
function destinoBasePorDefecto() {
    if (process.platform !== 'win32') return '';
    const letras = 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('');
    for (const l of letras) {
        const p = `${l}:\\Games`;
        try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
    }
    let mejor = '';
    let libreMax = -1;
    for (const l of letras) {
        try {
            const st = fs.statfsSync(`${l}:\\`);
            const libre = Number(st.bavail) * Number(st.bsize);
            if (Number.isFinite(libre) && libre > libreMax) {
                libreMax = libre;
                mejor = `${l}:\\Games`;
            }
        } catch { /* lecteur absent */ }
    }
    return mejor || 'C:\\Games';
}

function nombreSeguro(nombre) {
    const limpio = String(nombre || '')
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[. ]+$/, '');
    return limpio || 'Game';
}

// Chemin complet : <base>\<nom du jeu>
function destinoParaJuego(base, nombre) {
    const raiz = String(base || '').trim().replace(/[\\/]+$/, '') || destinoBasePorDefecto();
    if (!raiz) return '';
    return path.join(raiz, nombreSeguro(nombre));
}

// Lance l'exe détaché, avec son dossier comme répertoire courant (comme Windows).
// Si Windows refuse (manifeste « administrateur »), on le signale : le cliqueur
// lancera alors setup.exe lui-même depuis un processus élevé.
function lanzar(ruta) {
    return new Promise((resolve, reject) => {
        const target = String(ruta || '').trim();
        if (!target) { reject(new Error('RUTA_INSTALADOR_VACIA')); return; }
        if (!fs.existsSync(target)) { reject(new Error('INSTALADOR_NO_ENCONTRADO')); return; }
        if (process.platform !== 'win32') { resolve({ pid: null, ruta: target }); return; }

        let child;
        try {
            child = spawn(target, [], {
                cwd: path.dirname(target),
                detached: true,
                stdio: 'ignore',
                windowsHide: false
            });
        } catch {
            resolve({ pid: null, ruta: target, needsElevation: true });
            return;
        }

        let resuelto = false;
        const terminar = (valor) => {
            if (resuelto) return;
            resuelto = true;
            resolve(valor);
        };

        child.once('spawn', () => {
            try { child.unref(); } catch { /* ignore */ }
            terminar({ pid: child.pid || null, ruta: target });
        });
        child.once('error', () => {
            terminar({ pid: null, ruta: target, needsElevation: true });
        });
        setTimeout(() => {
            if (resuelto) return;
            try { child.unref(); } catch { /* ignore */ }
            terminar({ pid: child.pid || null, ruta: target });
        }, 1500);
    });
}

function texto(linea) {
    return String(linea || '').replace(/\r/g, '').trim();
}

function crearEmitir(onEvento) {
    return (ev) => {
        if (ev.tipo === 'clic') estado.clics = ev.clics || estado.clics + 1;
        if (ev.tipo === 'fin') { estado.activo = false; estado.detalle = ev.razon || ''; }
        if (typeof onEvento === 'function') {
            try { onEvento(ev); } catch { /* ignore */ }
        }
    };
}

// Traduit une ligne du script PowerShell en événement pour l'interface.
function procesarLinea(l, emitir) {
    if (!l) return;
    const [tipo, ...resto] = l.split('|');
    if (tipo === 'CLICK') {
        emitir({ tipo: 'clic', ventana: resto[0] || '', boton: resto[1] || '', clics: estado.clics + 1 });
    } else if (tipo === 'KEY') {
        emitir({ tipo: 'touche', ventana: resto[0] || '', clics: estado.clics });
    } else if (tipo === 'FILL') {
        emitir({ tipo: 'dossier', ventana: resto[0] || '', ruta: resto[1] || '', clics: estado.clics });
    } else if (tipo === 'RAM') {
        emitir({ tipo: 'ram', gb: Number(resto[0]) || 0, limite: String(resto[1] || '').includes('True'), clics: estado.clics });
    } else if (tipo === 'DESTINO') {
        emitir({ tipo: 'destino', ruta: resto[0] || '', clics: estado.clics });
    } else if (tipo === 'DONE') {
        emitir({ tipo: 'fin', ok: true, segundos: Number(resto[0]) || 0, clics: Number(resto[1]) || estado.clics, razon: '' });
    } else if (tipo === 'STOP') {
        emitir({ tipo: 'fin', ok: false, razon: resto[0] || '', clics: estado.clics });
    } else if (tipo === 'WARN') {
        emitir({ tipo: 'aviso', mensaje: resto.join('|') });
    }
}

/**
 * Démarre le cliqueur sur l'installateur lancé.
 * onEvento reçoit : { tipo: 'clic'|'touche'|'fin'|'aviso'|'elevacion', ... }
 * elevado : le cliqueur tourne en administrateur (UAC) et lance lui-même
 *           l'installateur, ce qui permet de cliquer dans ses fenêtres élevées.
 */
function iniciarClics({ pid, ruta, padrePid = 0, timeoutSegundos = 3600, destino = '', ejecutar = '', elevado = false, onEvento = null } = {}) {
    if (process.platform !== 'win32') return null;
    detener();

    const script = rutaScript();
    if (!script || !fs.existsSync(script)) {
        if (typeof onEvento === 'function') onEvento({ tipo: 'aviso', mensaje: 'script introuvable' });
        return null;
    }

    if (elevado) {
        return iniciarClicsElevado({ script, ruta, ejecutar, padrePid, timeoutSegundos, destino, onEvento });
    }

    const args = [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy', 'Bypass',
        '-File', script,
        '-InstaladorPid', String(pid || 0),
        '-RutaInstalador', String(ruta || ''),
        '-TimeoutSegundos', String(timeoutSegundos),
        '-PadrePid', String(padrePid || 0),
        '-DestinoInstalacion', String(destino || '')
    ];

    let child;
    try {
        child = spawn('powershell.exe', args, {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe']
        });
    } catch (err) {
        if (typeof onEvento === 'function') onEvento({ tipo: 'aviso', mensaje: String(err && err.message || err) });
        return null;
    }

    procesoClics = child;
    estado = { activo: true, ruta: String(ruta || ''), clics: 0, detalle: '' };
    const emitir = crearEmitir(onEvento);

    readline.createInterface({ input: child.stdout }).on('line', (linea) => {
        procesarLinea(texto(linea), emitir);
    });

    readline.createInterface({ input: child.stderr }).on('line', (linea) => {
        const l = texto(linea);
        if (l) emitir({ tipo: 'aviso', mensaje: l });
    });

    child.on('error', (err) => emitir({ tipo: 'aviso', mensaje: String(err && err.message || err) }));
    child.on('close', () => {
        if (procesoClics === child) procesoClics = null;
        if (estado.activo) emitir({ tipo: 'fin', ok: true, razon: 'script termine', clics: estado.clics });
    });

    return child;
}

// Mode UAC : un PowerShell élevé exécute le script avec -EjecutarInstalador.
// Comme un processus élevé ne peut pas écrire dans nos pipes, le script écrit
// ses événements dans un fichier journal qu'on lit en continu.
function iniciarClicsElevado({ script, ruta, ejecutar, padrePid, timeoutSegundos, destino, onEvento }) {
    const base = path.join(os.tmpdir(), 'pl-installer-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36));
    const logPath = base + '.log';
    const pidPath = base + '.pid';
    const wrapper = base + '.ps1';

    try { fs.writeFileSync(logPath, '', 'utf8'); } catch { return null; }

    const q = (s) => String(s || '').replace(/'/g, "''");
    const listaArgs = [
        "'-NoProfile'", "'-NonInteractive'", "'-ExecutionPolicy'", "'Bypass'",
        "'-File'", "'" + q(script) + "'",
        "'-InstaladorPid'", "'0'",
        "'-RutaInstalador'", "'" + q(ruta) + "'",
        "'-EjecutarInstalador'", "'" + q(ejecutar || ruta) + "'",
        "'-LogRuta'", "'" + q(logPath) + "'",
        "'-PidRuta'", "'" + q(pidPath) + "'",
        "'-TimeoutSegundos'", "'" + (Number(timeoutSegundos) || 3600) + "'",
        "'-PadrePid'", "'" + (Number(padrePid) || 0) + "'",
        "'-DestinoInstalacion'", "'" + q(destino) + "'"
    ].join(',');

    const contenido = [
        "$ErrorActionPreference = 'SilentlyContinue'",
        'try {',
        "  Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -ArgumentList @(" + listaArgs + ') | Out-Null',
        '} catch { }'
    ].join('\r\n');

    try { fs.writeFileSync(wrapper, contenido, 'utf8'); } catch { return null; }

    const emitir = crearEmitir(onEvento);
    estado = { activo: true, ruta: String(ruta || ''), clics: 0, detalle: '' };
    emitir({ tipo: 'elevacion' });

    let child = null;
    try {
        child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', wrapper], {
            windowsHide: true,
            stdio: 'ignore'
        });
    } catch { /* UAC refusé : le journal restera vide */ }
    if (child) child.on('error', () => {});

    let offset = 0;
    const leer = () => {
        let st;
        try { st = fs.statSync(logPath); } catch { return; }
        if (st.size <= offset) return;
        try {
            const fd = fs.openSync(logPath, 'r');
            const buf = Buffer.alloc(st.size - offset);
            fs.readSync(fd, buf, 0, buf.length, offset);
            fs.closeSync(fd);
            offset = st.size;
            buf.toString('utf8').split(/\r?\n/).forEach((l) => procesarLinea(texto(l), emitir));
        } catch { /* ignore */ }
        if (!estado.activo) limpiar();
    };

    const limpiar = () => {
        try { clearInterval(timer); } catch { /* ignore */ }
        setTimeout(() => {
            try { fs.rmSync(wrapper, { force: true }); } catch { /* ignore */ }
            try { fs.rmSync(logPath, { force: true }); } catch { /* ignore */ }
            try { fs.rmSync(pidPath, { force: true }); } catch { /* ignore */ }
        }, 5000);
    };

    const timer = setInterval(leer, 500);
    procesoClics = { pid: 0, pidPath, logPath, wrapper, timer, elevado: true };

    if (child) {
        child.on('close', () => {
            // Le lanceur UAC se termine tout de suite : le vrai script continue.
            setTimeout(() => {
                if (estado.activo) {
                    try {
                        if (fs.statSync(logPath).size === 0) {
                            emitir({ tipo: 'fin', ok: false, razon: 'uac refuse', clics: 0 });
                        }
                    } catch { /* ignore */ }
                }
                if (!estado.activo) limpiar();
            }, 4000);
        });
    }

    return procesoClics;
}

function detener() {
    if (!procesoClics) return false;
    const pc = procesoClics;
    try {
        if (pc.timer) clearInterval(pc.timer);
        let pid = pc.pid;
        if (!pid && pc.pidPath) {
            try { pid = parseInt(fs.readFileSync(pc.pidPath, 'utf8').trim(), 10); } catch { /* ignore */ }
        }
        if (process.platform === 'win32' && pid) {
            spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        } else if (typeof pc.kill === 'function') {
            pc.kill();
        }
    } catch { /* ignore */ }
    procesoClics = null;
    estado = { activo: false, ruta: null, clics: 0, detalle: 'arrete' };
    return true;
}

function estadoActual() {
    return { ...estado };
}

module.exports = {
    rutaScript,
    elegirInstalador,
    prioridad,
    lanzar,
    iniciarClics,
    detener,
    estadoActual,
    destinoBasePorDefecto,
    destinoParaJuego,
    nombreSeguro
};
