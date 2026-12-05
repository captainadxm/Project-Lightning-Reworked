import { cambiarIdioma, t } from '../scripts/i18n.js';
import { gamepadManager } from '../scripts/gamepad.js';
import { controllerLayout } from '../scripts/controllerLayout.js';
import { initNoticias, setMenuPrincipalActive } from '../pages/menuPrincipal/noticias.js';
import { initOfflineManager } from '../scripts/offline.js';
import { initUpdateChecker } from '../scripts/updateChecker.js';
// [rework] phases réelles (téléchargement → vérification → décompression → installation) et tailles homogènes
import {
    PHASE_STEPS, phaseFromStatus, phaseLabelKey, phaseStepIndex, phaseIsIndeterminate,
    etaFromProgress, formatSize, formatSpeed as formatSpeedLocale
} from '../scripts/download-phases.js';

import '../scripts/virtual-keyboard.js';

// Detectar la plataforma para deshabilitar funciones no disponibles
let esLinux = false;

// Función asíncrona para obtener la plataforma desde el main process
async function detectarPlataforma() {
    try {
        const platform = await window.api.ejecutarAsync('app:getPlatform');
        esLinux = platform === 'linux';
        return esLinux;
    } catch {
        // Fallback a navigator.platform
        const plat = (navigator.platform || navigator.userAgent || '').toLowerCase();
        esLinux = plat.includes('linux');
        return esLinux;
    }
}

function syncHeaderControllerHints(brand = controllerLayout.currentBrand || 'xbox') {
    const leftHint = document.querySelector('.cabecera-hint--left .cabecera-hint-btn');
    const rightHint = document.querySelector('.cabecera-hint--right .cabecera-hint-btn');
    if (!leftHint || !rightHint) return;

    const normalized = brand === 'playstation' ? 'playstation' : 'xbox';
    leftHint.setAttribute('data-button', normalized === 'playstation' ? 'L1' : 'lb');
    rightHint.setAttribute('data-button', normalized === 'playstation' ? 'R1' : 'rb');

    window.controllerLayout?._applyToDOM?.();
}

/**
 * CONFIGURACI?N DE BOTONES DE LA VENTANA (ELECTRON)
 */
document.getElementById('close-btn').addEventListener('click', () => window.api.ejecutar('cerrarVentana'));
document.getElementById('min-btn').addEventListener('click', () => window.api.ejecutar('minimizarVentana'));
document.getElementById('max-btn').addEventListener('click', () => window.api.ejecutar('maximizarVentana'));

/**Temps restant volontairement grossier : « 1 h 24 » ne doit pas clignoter au rythme des octets.*/
function formatRemaining(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return '—';
    if (seconds < 60) return t('download.menos_de_un_minuto');
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest === 0 ? `${hours} h` : `${hours} h ${String(rest).padStart(2, '0')}`;
}

function formatElapsed(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    return hours > 0
        ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
        : `${minutes}:${String(seconds).padStart(2, '0')}`;
}

// -------------------------------------------------------------
// Download Manager (Global)
// -------------------------------------------------------------
const dlOverlay = document.getElementById('download-overlay');
const dlClose = document.getElementById('dl-close');
const dlTitle = document.getElementById('dl-title');
const dlStatus = document.getElementById('dl-status');
const dlSize = document.getElementById('dl-size');
const dlPercent = document.getElementById('dl-percent');
const dlDetailsPath = document.getElementById('dl-details-path');
const dlDetailsSize = document.getElementById('dl-details-size');
const dlDetailsState = document.getElementById('dl-details-state');
const dlSpeed = document.getElementById('dl-speed');
const dlProgressLgBar = document.getElementById('dl-progress-lg-bar');
const dlMini = document.getElementById('download-mini');
const dlMiniRing = document.getElementById('dl-mini-ring');
const dlMiniPercent = document.getElementById('dl-mini-percent');
const dlTelemetry = document.getElementById('dl-telemetry');
const dlGridbarRow = document.getElementById('dl-gridbar-row');
const dlNetSpeed = document.getElementById('dl-net-speed');
const dlConnections = document.getElementById('dl-connections');
const dlEta = document.getElementById('dl-eta');
const dlElapsed = document.getElementById('dl-elapsed');
const dlDiskSpeed = document.getElementById('dl-disk-speed');
const dlPause = document.getElementById('dl-pause');
const dlStop = document.getElementById('dl-stop');
const dlQueueList = document.getElementById('dl-queue-list');
const dlQueueCount = document.getElementById('dl-queue-count');
const exeOverlay = document.getElementById('exe-select-overlay');
const exeList = document.getElementById('exe-list');
const exeConfirm = document.getElementById('exe-confirm');
const exeManual = document.getElementById('exe-manual');
const exeClose = document.getElementById('exe-close');
const exeGameName = document.getElementById('exe-game-name');
const installerOverlay = document.getElementById('installer-overlay');
const installerList = document.getElementById('installer-list');
const installerClose = document.getElementById('installer-close');
const installerGameName = document.getElementById('installer-game-name');
const installerRun = document.getElementById('installer-run');
const installerOpenFolder = document.getElementById('installer-open-folder');
const installerLater = document.getElementById('installer-later');
const installerSelectFolder = document.getElementById('installer-select-folder');
const installerStatus = document.getElementById('installer-status');
const installerAutoToggle = document.getElementById('installer-auto');
const installerAutoRow = document.getElementById('installer-auto-row');
const installerDestinoInput = document.getElementById('installer-destino');

const exeState = {
    gameId: null,
    gameName: '',
    installPath: '',
    selectedPath: '',
    candidates: [],
    completed: false
};

const installerState = {
    gameId: null,
    gameName: '',
    installPath: '',
    installerPath: '',
    installers: [],
    auto: false,
    autoPid: null
};

const downloadState = {
    id: null,
    title: '',
    status: '',
    gameId: null,
    gameName: '',
    received: 0,
    total: 0,
    path: '',
    lastTick: 0,
    lastBytes: 0,
    speedBps: 0,
    maxSpeed: 0,
    coverUrl: '',
    speedSamples: new Array(60).fill(0),
    heartbeatTimer: null,
    phase: '',
    extractPercent: null,
    queueCount: 0,
    pendingCount: 0,
    dismissedMini: false,
    uiIsExtracting: false,
    sourceCount: 0,
    // [rework] avancement propre à l'étape en cours (décompression : 0-100 %)
    phasePercent: null,
    extractPhase: 'extract',
    phaseStartedAt: 0,
    phaseStartPercent: 0,
    archiveDeleted: false,
    freedBytes: 0,
    installed: false,
    installStopped: false
};

if (dlPause) {
    dlPause.addEventListener('click', async () => {
        try {
            if (downloadState.phase === 'paused') {
                await window.api?.ejecutarAsync?.('downloads:resume');
            } else {
                await window.api?.ejecutarAsync?.('downloads:pause');
            }
        } catch (err) {
            console.error('No se pudo pausar la descarga:', err);
        }
    });
}

if (dlStop) {
    dlStop.addEventListener('click', async () => {
        try {
            await window.api?.ejecutarAsync?.('downloads:stop');
        } catch (err) {
            console.error('No se pudo detener la descarga:', err);
        }
    });
}

function renderGridbar(percent) {
    if (!dlGridbarRow) return;
    const segs = Array.from(dlGridbarRow.children);
    if (segs.length === 0) return;
    const filled = Math.round((percent / 100) * segs.length);
    segs.forEach((seg, idx) => {
        const isFilled = idx < filled;
        seg.classList.toggle('is-lit', isFilled);
    });
}

function syncExtractionAnimation(isExtracting) {
    if (!dlGridbarRow) return;
    const gridbarContainer = dlGridbarRow.parentElement;
    if (!gridbarContainer) return;

    if (isExtracting) {
        if (downloadState.uiIsExtracting) return;
        Array.from(dlGridbarRow.children || []).forEach(seg => seg.classList.remove('is-lit'));
        dlGridbarRow.classList.add('is-extracting');
        gridbarContainer.classList.add('is-extracting');
        downloadState.uiIsExtracting = true;
        return;
    }

    dlGridbarRow.classList.remove('is-extracting');
    gridbarContainer.classList.remove('is-extracting');
    downloadState.uiIsExtracting = false;
}

function pushSpeedSample(value) {
    downloadState.speedSamples.shift();
    downloadState.speedSamples.push(value);
}

// [rework] une seule écriture des tailles (binaire, 2 décimales, « Go » en français) : en-tête et « Taille » concordent
function uiLang() {
    return document.documentElement.lang || 'fr';
}

function formatBytes(bytes) {
    return formatSize(bytes, uiLang());
}

function formatSpeed(bps) {
    return formatSpeedLocale(bps, uiLang());
}

// [rework] fil d'étapes sous le statut : l'étape en cours est mise en avant
const dlSteps = document.getElementById('dl-steps');
const STEP_LABEL_KEYS = {
    downloading: 'download.etapa_descarga',
    verifying: 'download.etapa_verificacion',
    extracting: 'download.etapa_descompresion',
    installing: 'download.etapa_instalacion',
    done: 'download.etapa_terminado'
};

function renderPhaseSteps() {
    if (!dlSteps) return;
    const phase = downloadState.phase;
    const current = phaseStepIndex(phase);
    const failed = phase === 'error' || phase === 'stopped';
    dlSteps.hidden = current < 0 && !failed;
    if (dlSteps.children.length !== PHASE_STEPS.length) {
        dlSteps.innerHTML = PHASE_STEPS.map((step) => `<li class="dl-step" data-step="${step}"></li>`).join('');
    }
    Array.from(dlSteps.children).forEach((li, idx) => {
        const label = t(STEP_LABEL_KEYS[PHASE_STEPS[idx]]);
        if (li.textContent !== label) li.textContent = label;
        const isCurrent = idx === current && phase !== 'done';
        li.classList.toggle('is-done', current >= 0 && (idx < current || phase === 'done'));
        li.classList.toggle('is-current', isCurrent);
        li.classList.toggle('is-skipped', phase === 'done' && PHASE_STEPS[idx] === 'installing' && !downloadState.installed);
        if (isCurrent) li.setAttribute('aria-current', 'step');
        else li.removeAttribute('aria-current');
    });
}

function resetPhaseExtras() {
    downloadState.phasePercent = null;
    downloadState.extractPhase = 'extract';
    downloadState.phaseStartedAt = 0;
    downloadState.phaseStartPercent = 0;
    downloadState.archiveDeleted = false;
    downloadState.freedBytes = 0;
    downloadState.installed = false;
    downloadState.installStopped = false;
}

/** Libellé de statut de la phase courante (avec les précisions propres à chaque étape). */
function phaseStatusText() {
    const phase = downloadState.phase;
    if (phase === 'downloading') {
        //[design] plusieurs miroirs en parallèle : le débit affiché est la somme des sources.
        return downloadState.sourceCount > 1
            ? `${t('download.descargando')} ×${downloadState.sourceCount}`
            : t('download.descargando');
    }
    if (phase === 'done') {
        let text = downloadState.installed ? t('download.instalado_ok') : t('download.completado');
        if (downloadState.installStopped) text = t('download.instalador_detenu');
        if (downloadState.archiveDeleted) {
            text += ` · ${String(t('download.archivo_eliminado')).replace('{size}', formatBytes(downloadState.freedBytes))}`;
        }
        return text;
    }
    return t(phaseLabelKey(phase, { extractPhase: downloadState.extractPhase }));
}

function isDetailsOpen() {
    return dlOverlay && dlOverlay.style.display === 'flex';
}

function hasActiveOrQueue() {
    return ['resolving', 'downloading', 'paused'].includes(downloadState.phase) || downloadState.pendingCount > 0;
}

function shouldShowMini() {
    if (downloadState.dismissedMini && !hasActiveOrQueue()) return false;
    return ['resolving', 'downloading', 'paused', 'verifying', 'extracting', 'installing', 'done', 'error'].includes(downloadState.phase); // [rework] nouvelles phases
}

function openDownloadModal() {
    if (dlOverlay) dlOverlay.style.display = 'flex';
    hideMini();
}

function closeDownloadModal() {
    if (dlOverlay) dlOverlay.style.display = 'none';
    const isComplete = downloadState.phase === 'done';
    const isError = downloadState.phase === 'error';
    if ((isComplete || isError) && downloadState.pendingCount === 0) {
        downloadState.dismissedMini = true;
    }
    if (shouldShowMini()) showMini();
}

function openDetailsModal() {
    openDownloadModal();
}

function showMini() {
    if (!dlMini) return;
    if (isDetailsOpen()) {
        dlMini.style.display = 'none';
        return;
    }
    if (downloadState.dismissedMini && !hasActiveOrQueue()) {
        dlMini.style.display = 'none';
        return;
    }
    dlMini.style.display = 'flex';
    
    // Solo posicionar el hint (la visibilidad la gestiona updateMiniHintVisibility)
    const dlMiniHint = document.getElementById('dl-mini-gamepad-hint');
    if (dlMiniHint) {
        requestAnimationFrame(() => {
            const rect = dlMini.getBoundingClientRect();
            dlMiniHint.style.left = (rect.right + 6) + 'px';
            dlMiniHint.style.top = (rect.top + rect.height / 2 - 10) + 'px';
            dlMiniHint.style.right = 'auto';
        });
    }
}

function hideMini() {
    if (dlMini) dlMini.style.display = 'none';
    const dlMiniHint = document.getElementById('dl-mini-gamepad-hint');
    if (dlMiniHint) dlMiniHint.classList.remove('is-visible');
}

// Nueva función: solo actualiza la visibilidad del mini-círculo,
// sin tocar el modal de descargas (dlOverlay)
function refreshMiniVisibility() {
    if (shouldShowMini()) {
        showMini();
    } else {
        hideMini();
    }
}

if (dlClose) dlClose.addEventListener('click', closeDownloadModal);
if (dlOverlay) dlOverlay.addEventListener('click', (e) => {
    if (e.target === dlOverlay) closeDownloadModal();
});
if (dlMini) dlMini.addEventListener('click', () => {
    openDetailsModal();
    const isComplete = downloadState.phase === 'done';
    if (isComplete && downloadState.pendingCount === 0) {
        downloadState.dismissedMini = true;
        hideMini();
    }
});

function openExeModal(payload) {
    if (!exeOverlay || !exeList) return;
    exeState.gameId = payload?.gameId ?? null;
    exeState.gameName = payload?.gameName || '';
    exeState.installPath = payload?.installPath || '';
    exeState.candidates = Array.isArray(payload?.candidates) ? payload.candidates : [];
    exeState.selectedPath = '';
    exeState.completed = false;

    if (exeGameName) exeGameName.textContent = exeState.gameName || '...';
    exeList.innerHTML = '';

    if (!exeState.candidates.length) {
        const empty = document.createElement('div');
        empty.className = 'exe-empty';
        empty.textContent = t('download.sin_ejecutables');
        exeList.appendChild(empty);
    } else {
        exeState.candidates.forEach((item) => {
            const row = document.createElement('div');
            row.className = 'exe-item focusable';
            row.tabIndex = 0;
            row.dataset.path = item.path;
            row.innerHTML = `
                <div class="exe-item-name">${item.name || '...'}</div>
                <div class="exe-item-path">${item.path || ''}</div>
                <span class="exe-item-type">${item.type || 'app'}</span>
            `;
            row.addEventListener('click', () => {
                exeState.selectedPath = item.path;
                exeList.querySelectorAll('.exe-item').forEach(el => el.classList.remove('is-selected'));
                row.classList.add('is-selected');
                if (exeConfirm) exeConfirm.disabled = false;
            });
            exeList.appendChild(row);
        });
    }

    if (exeConfirm) exeConfirm.disabled = true;
    exeOverlay.style.display = 'flex';
    requestAnimationFrame(() => {
        gamepadManager.updateNavigableElements();
        const firstRow = exeList.querySelector('.exe-item.focusable');
        const fallback = exeManual || exeConfirm || exeClose;
        if (firstRow) {
            gamepadManager.setFocus(firstRow);
        } else if (fallback) {
            gamepadManager.setFocus(fallback);
        }
    });

    if (exeState.gameId && exeState.installPath) {
        window.api?.ejecutarAsync?.('biblioteca:updateJuego', {
            id: exeState.gameId,
            ruta_ejecutable: '',
            install_path: exeState.installPath,
            install_stage: null,
            instalado: 1
        }).catch((err) => {
            console.error('No se pudo guardar ruta de instalaci�n:', err);
        });
    }
}

function closeExeModal() {
    if (exeOverlay) exeOverlay.style.display = 'none';
    if (!exeState.completed && exeState.gameId) {
        window.api?.ejecutarAsync?.('biblioteca:updateJuego', {
            id: exeState.gameId,
            ruta_ejecutable: '',
            install_path: exeState.installPath || '',
            install_stage: null,
            instalado: 1
        }).then(() => {
            document.dispatchEvent(new CustomEvent('downloads:exeSelected', { detail: { gameId: exeState.gameId, manual: true } }));
        }).catch((err) => {
            console.error('No se pudo marcar como instalado al cerrar:', err);
        });
    }
}

async function markInstallerPending() {
    if (!installerState.gameId) return;
    await window.api?.ejecutarAsync?.('biblioteca:updateJuego', {
        id: installerState.gameId,
        ruta_ejecutable: '',
        install_path: installerState.installPath || '',
        install_stage: 'installer_pending',
        instalado: 1
    });
}

function closeInstallerModal() {
    if (installerOverlay) installerOverlay.style.display = 'none';
}

function setInstallerStatus(kind, texto) {
    if (!installerStatus) return;
    if (!texto) {
        installerStatus.style.display = 'none';
        installerStatus.textContent = '';
        installerStatus.classList.remove('is-active', 'is-done');
        return;
    }
    installerStatus.style.display = 'block';
    installerStatus.classList.toggle('is-active', kind === 'active');
    installerStatus.classList.toggle('is-done', kind === 'done');
    installerStatus.textContent = texto;
}

function openInstallerModal(payload) {
    if (!installerOverlay || !installerList) return;
    installerState.gameId = payload?.gameId ?? null;
    installerState.gameName = payload?.gameName || '';
    installerState.installPath = payload?.installPath || '';
    installerState.installers = Array.isArray(payload?.installers) ? payload.installers : [];
    installerState.installerPath = payload?.autoPath || installerState.installers[0]?.path || '';
    installerState.auto = payload?.auto === true;
    installerState.autoPid = payload?.autoPid || null;
    if (installerDestinoInput) {
        installerDestinoInput.value = payload?.destinoBase || '';
        installerDestinoInput.placeholder = payload?.destino || 'D:\\Games';
    }

    if (installerGameName) installerGameName.textContent = installerState.gameName || '...';

    installerList.innerHTML = '';
    if (!installerState.installers.length) {
        const empty = document.createElement('div');
        empty.className = 'exe-empty';
        empty.textContent = t('download.sin_instaladores');
        installerList.appendChild(empty);
    } else {
        installerState.installers.forEach((item, index) => {
            const row = document.createElement('div');
            const seleccionado = (item.path || '') === installerState.installerPath || (index === 0 && !installerState.installerPath);
            row.className = `exe-item installer-item focusable ${seleccionado ? 'is-selected' : ''}`;
            row.tabIndex = 0;
            row.dataset.path = item.path;
            row.innerHTML = `
                <div class="exe-item-name">${item.name || 'setup'}</div>
                <div class="exe-item-path">${item.path || ''}</div>
                <span class="exe-item-type">${item.type || 'installer'}</span>
            `;
            row.addEventListener('click', () => {
                installerState.installerPath = item.path || '';
                installerList.querySelectorAll('.installer-item').forEach(el => el.classList.remove('is-selected'));
                row.classList.add('is-selected');
            });
            installerList.appendChild(row);
        });
    }

    if (installerStatus) {
        if (installerState.auto) {
            installerStatus.style.display = 'block';
            installerStatus.classList.add('is-active');
            installerStatus.classList.remove('is-done');
            installerStatus.textContent = t('download.instalador_en_curso');
        } else {
            installerStatus.style.display = 'none';
            installerStatus.textContent = '';
            installerStatus.classList.remove('is-active', 'is-done');
        }
    }
    if (installerAutoToggle) {
        if (typeof payload?.autoDisponible === 'boolean') {
            installerAutoToggle.checked = payload.autoDisponible;
        } else {
            window.api?.ejecutarAsync?.('instalador:config')
                .then((r) => {
                    if (r && typeof r.auto === 'boolean') installerAutoToggle.checked = r.auto;
                    if (r && r.destinoBase && installerDestinoInput && !installerDestinoInput.value) {
                        installerDestinoInput.value = r.destinoBase;
                    }
                })
                .catch(() => {});
        }
    }
    if (installerRun) installerRun.disabled = installerState.auto;

    markInstallerPending().catch((err) => {
        console.error("Impossible de marquer l'installation comme en attente :", err);
    });

    installerOverlay.style.display = 'flex';
    requestAnimationFrame(() => {
        gamepadManager.updateNavigableElements();
        const firstRow = installerList.querySelector('.installer-item.focusable');
        const fallback = installerRun || installerSelectFolder || installerClose;
        if (firstRow) {
            gamepadManager.setFocus(firstRow);
        } else if (fallback) {
            gamepadManager.setFocus(fallback);
        }
    });
}

// [rework] exécutable détecté sans question ; false => l'ancien parcours (liste / installateur) prend le relais.
// Un dossier qui contient encore un setup (jeu pas encore installé) n'est pas « configuré » ici.
async function configurerAutomatiquement(gameId, folderPath) {
    if (!gameId || !folderPath) return false;
    try {
        const r = await window.api?.ejecutarAsync?.('biblioteca:autoConfigurer', { id: gameId, installPath: folderPath, motif: 'installation' });
        if (!r?.ok || !r.lancement || !r.detection?.lancement) return false;
        document.dispatchEvent(new CustomEvent('downloads:exeSelected', { detail: { gameId } }));
        return true;
    } catch (err) {
        console.warn('[auto-exe] configuration automatique impossible :', err);
        return false;
    }
}

async function resolveInstalledFolderSelection(folderPath) {
    if (await configurerAutomatiquement(installerState.gameId, folderPath)) { closeInstallerModal(); return; }
    const result = await window.api?.ejecutarAsync?.('downloads:scanInstallFolder', { folderPath });
    const launchers = Array.isArray(result?.launchers) ? result.launchers : [];
    const candidates = Array.isArray(result?.candidates) ? result.candidates : [];

    if (launchers.length === 1) {
        await window.api?.ejecutarAsync?.('biblioteca:updateJuego', {
            id: installerState.gameId,
            ruta_ejecutable: launchers[0].path,
            install_path: result.installPath || folderPath || installerState.installPath || '',
            install_stage: null,
            instalado: 1
        });
        closeInstallerModal();
        document.dispatchEvent(new CustomEvent('downloads:exeSelected', { detail: { gameId: installerState.gameId } }));
        return;
    }

    if (launchers.length > 1) {
        closeInstallerModal();
        openExeModal({
            gameId: installerState.gameId,
            gameName: installerState.gameName,
            installPath: result.installPath || folderPath || installerState.installPath || '',
            candidates: launchers
        });
        return;
    }

    if (!launchers.length && candidates.length > 0) {
        closeInstallerModal();
        openExeModal({
            gameId: installerState.gameId,
            gameName: installerState.gameName,
            installPath: result.installPath || folderPath || installerState.installPath || '',
            candidates
        });
        return;
    }

    await markInstallerPending();
    closeInstallerModal();
    document.dispatchEvent(new CustomEvent('downloads:installerPending', { detail: { gameId: installerState.gameId } }));
}

if (exeClose) exeClose.addEventListener('click', closeExeModal);
if (exeOverlay) exeOverlay.addEventListener('click', (e) => {
    if (e.target === exeOverlay) closeExeModal();
});

if (exeConfirm) exeConfirm.addEventListener('click', async () => {
    if (!exeState.gameId || !exeState.selectedPath) return;
    try {
        exeState.completed = true;
        await window.api?.ejecutarAsync?.('biblioteca:updateJuego', {
            id: exeState.gameId,
            ruta_ejecutable: exeState.selectedPath,
            install_path: exeState.installPath || '',
            install_stage: null,
            instalado: 1
        });
        document.dispatchEvent(new CustomEvent('downloads:exeSelected', { detail: { gameId: exeState.gameId } }));
    } catch (err) {
        console.error('No se pudo guardar ejecutable:', err);
    } finally {
        closeExeModal();
    }
});

if (exeManual) exeManual.addEventListener('click', async () => {
    if (!exeState.gameId) return;
    try {
        exeState.completed = true;
        await window.api?.ejecutarAsync?.('biblioteca:updateJuego', {
            id: exeState.gameId,
            ruta_ejecutable: '',
            install_path: exeState.installPath || '',
            install_stage: null,
            instalado: 1
        });
        document.dispatchEvent(new CustomEvent('downloads:exeSelected', { detail: { gameId: exeState.gameId, manual: true } }));
    } catch (err) {
        console.error('No se pudo marcar como instalado:', err);
    } finally {
        closeExeModal();
    }
});

if (installerClose) installerClose.addEventListener('click', async () => {
    try {
        await markInstallerPending();
        document.dispatchEvent(new CustomEvent('downloads:installerPending', { detail: { gameId: installerState.gameId } }));
    } catch (err) {
        console.error('No se pudo conservar el estado de instalaci�n pendiente:', err);
    } finally {
        closeInstallerModal();
    }
});

if (installerOverlay) installerOverlay.addEventListener('click', async (e) => {
    if (e.target !== installerOverlay) return;
    try {
        await markInstallerPending();
        document.dispatchEvent(new CustomEvent('downloads:installerPending', { detail: { gameId: installerState.gameId } }));
    } catch (err) {
        console.error('No se pudo conservar el estado de instalaci�n pendiente:', err);
    } finally {
        closeInstallerModal();
    }
});

if (installerRun) installerRun.addEventListener('click', async () => {
    if (!installerState.installerPath) return;
    const ruta = installerState.installerPath;
    try {
        const res = await window.api?.ejecutarAsync?.('instalador:iniciar', {
            ruta,
            gameId: installerState.gameId,
            gameName: installerState.gameName,
            installPath: installerState.installPath,
            destinoBase: installerDestinoInput ? installerDestinoInput.value : null
        });
        if (res && res.ok) {
            installerState.autoPid = res.pid || null;
            installerState.auto = res.auto === true;
            if (res.auto && res.elevado) {
                setInstallerStatus('active', t('download.instalador_elevacion'));
            } else {
                setInstallerStatus('active', res.auto ? t('download.instalador_en_curso') : t('download.instalador_lance'));
            }
        } else {
            window.api?.ejecutar?.('abrirEjecutable', ruta);
        }
    } catch {
        window.api?.ejecutar?.('abrirEjecutable', ruta);
    }
});

if (installerDestinoInput) {
    const guardarDestino = () => {
        const valor = installerDestinoInput.value.trim();
        if (!valor) return;
        window.api?.ejecutarAsync?.('instalador:setDestino', valor).catch(() => {});
    };
    installerDestinoInput.addEventListener('change', guardarDestino);
    installerDestinoInput.addEventListener('blur', guardarDestino);
}

if (installerAutoToggle) installerAutoToggle.addEventListener('change', () => {
    const valor = installerAutoToggle.checked;
    window.api?.ejecutarAsync?.('instalador:setAuto', valor).catch(() => {});
    if (!valor) {
        window.api?.ejecutarAsync?.('instalador:detener').catch(() => {});
        if (installerRun) installerRun.disabled = false;
    }
});

if (installerOpenFolder) installerOpenFolder.addEventListener('click', () => {
    if (!installerState.installPath) return;
    window.api?.ejecutar?.('mostrarEnCarpeta', installerState.installPath);
});

if (installerLater) installerLater.addEventListener('click', async () => {
    try {
        await markInstallerPending();
        document.dispatchEvent(new CustomEvent('downloads:installerPending', { detail: { gameId: installerState.gameId } }));
    } catch (err) {
        console.error('No se pudo dejar la instalaci�n pendiente:', err);
    } finally {
        closeInstallerModal();
    }
});

if (installerSelectFolder) installerSelectFolder.addEventListener('click', async () => {
    try {
        const folderPath = await window.api?.ejecutarAsync?.('dialog:openDirectory', installerState.installPath || '');
        if (!folderPath) return;
        await resolveInstalledFolderSelection(folderPath);
    } catch (err) {
        console.error('No se pudo resolver la carpeta instalada:', err);
    }
});

function updateDownloadUI() {
    if (dlTitle) dlTitle.textContent = downloadState.title || '...';
    if (dlStatus) {
        const noticeActive = downloadState.notice && Date.now() < downloadState.notice.until;
        if (downloadState.notice && !noticeActive) downloadState.notice = null;
        dlStatus.textContent = noticeActive
            ? t(downloadState.notice.key)
            : (downloadState.status || '');
    }

    // [rework] le pourcentage, la barre et « temps restant » suivent la phase en cours
    const phase = downloadState.phase;
    const isDownloadPhase = ['resolving', 'downloading', 'paused'].includes(phase);
    const isIndeterminate = phaseIsIndeterminate(phase, downloadState.phasePercent);
    let rawPercent = 0;
    if (phase === 'done') {
        rawPercent = 100;
    } else if (phase === 'extracting') {
        rawPercent = typeof downloadState.phasePercent === 'number' ? downloadState.phasePercent : 0;
    } else if (isDownloadPhase || phase === 'error' || phase === 'stopped') {
        rawPercent = downloadState.total ? Math.min(100, Math.round((downloadState.received / downloadState.total) * 100)) : 0;
    } else if (phase === 'verifying') {
        rawPercent = 100;
    }
    const percent = isIndeterminate ? 0 : ((phase !== 'done' && rawPercent >= 100) ? 99 : rawPercent);

    //En-tête : « reçu / total » pendant le téléchargement, puis la taille réelle de l'archive.
    if (dlSize) {
        const text = isDownloadPhase && downloadState.total > 0
            ? `${formatBytes(downloadState.received)} / ${formatBytes(downloadState.total)}`
            : formatBytes(downloadState.total || downloadState.received);
        if (dlSize.textContent !== text) dlSize.textContent = text;
    }
    if (dlPercent) dlPercent.textContent = `${percent}%`;
    dlOverlay?.classList.toggle('is-extracting', isIndeterminate);
    dlMini?.classList.toggle('is-extracting', isIndeterminate);
    if (dlOverlay) dlOverlay.dataset.phase = phase || '';

    syncExtractionAnimation(isIndeterminate);
    renderPhaseSteps();

    if (dlDetailsPath) dlDetailsPath.textContent = downloadState.path || '...';
    if (dlDetailsSize) dlDetailsSize.textContent = formatBytes(downloadState.total || downloadState.received);

    if (dlProgressLgBar) dlProgressLgBar.style.width = `${percent}%`;

    if (dlMiniRing) {
        const circumference = 2 * Math.PI * 26;
        const offset = circumference - (percent / 100) * circumference;
        dlMiniRing.style.strokeDasharray = `${circumference}`;
        dlMiniRing.style.strokeDashoffset = `${offset}`;
    }
    if (dlMiniPercent) dlMiniPercent.textContent = `${percent}%`;

    if (dlMini) {
        dlMini.classList.toggle('is-complete', percent >= 100);
    }

    if (dlNetSpeed) {
        // [rework] hors téléchargement, le réseau ne travaille plus : pas de débit fantôme
        dlNetSpeed.textContent = isDownloadPhase ? formatSpeed(downloadState.speedBps) : '—';
    }
    if (dlConnections) {
        dlConnections.textContent = downloadState.connections > 0
            ? String(downloadState.connections)
            : '—';
    }
    if (dlEta) {
        // [rework] temps restant DE LA PHASE : octets pour le téléchargement, pourcentage pour la décompression
        let text = '—';
        if (phase === 'downloading' || phase === 'resolving') {
            //Estimation : débit déjà lissé par le moteur, moyenne lissée une seconde fois.
            const remainingBytes = (downloadState.total || 0) - (downloadState.received || 0);
            if (remainingBytes <= 0) {
                //Reçu ≥ total : l'ancienne valeur (« moins d'une minute ») ne veut plus rien dire.
                downloadState.etaSeconds = 0;
            } else if (downloadState.speedBps > 64 * 1024) {
                const raw = remainingBytes / downloadState.speedBps;
                downloadState.etaSeconds = downloadState.etaSeconds > 0
                    ? downloadState.etaSeconds * 0.85 + raw * 0.15
                    : raw;
            }
            //Pas de minuterie ici : la valeur est arrondie à la minute, donc le texte
            //ne change que lorsqu'elle change vraiment.
            if (downloadState.etaSeconds) text = formatRemaining(downloadState.etaSeconds);
        } else if (phase === 'extracting' && typeof downloadState.phasePercent === 'number') {
            const eta = etaFromProgress({
                startPercent: downloadState.phaseStartPercent,
                startedAt: downloadState.phaseStartedAt,
                percent: downloadState.phasePercent
            });
            text = eta > 0 ? formatRemaining(eta) : t('download.calculando');
        } else if (phase === 'installing') {
            text = t('download.duracion_desconocida');
        }
        if (dlEta.textContent !== text) dlEta.textContent = text;
    }
    if (dlElapsed) {
        let elapsedMs = downloadState.elapsedBaseMs || 0;
        if (downloadState.startedAt) {
            elapsedMs += (downloadState.pausedAt || Date.now()) - downloadState.startedAt;
        }
        const text = formatElapsed(elapsedMs);
        if (dlElapsed.textContent !== text) dlElapsed.textContent = text;
    }
    if (dlDiskSpeed) {
        const diskSpeed = isDownloadPhase ? downloadState.speedBps * 0.92 : 0;
        dlDiskSpeed.textContent = isDownloadPhase ? formatSpeed(diskSpeed) : '—';
    }
    if (dlPause) {
        dlPause.disabled = ['done', 'error', 'stopped', 'verifying', 'extracting', 'installing'].includes(downloadState.phase);
        dlPause.textContent = downloadState.phase === 'paused' ? t('download.reanudar') : t('download.pausar');
    }
    if (dlStop) {
        dlStop.disabled = ['done', 'error', 'stopped', 'installing'].includes(downloadState.phase);
    }
    if (dlGridbarRow?.parentElement) {
        dlGridbarRow.parentElement.classList.toggle('is-complete', percent >= 100);
    }
    renderGridbar(percent);
}

// [rework] remise à zéro de la fenêtre de téléchargement (téléchargement OU installation d'un jeu déjà téléchargé)
function reiniciarEstadoDescarga({ title, coverUrl, gameId, gameName } = {}) {
    downloadState.id = null;
    downloadState.title = title || 'Descarga';
    downloadState.status = t('download.preparando');
    downloadState.gameId = gameId ?? null;
    downloadState.gameName = gameName || '';
    downloadState.received = 0;
    downloadState.total = 0;
    downloadState.path = '';
    downloadState.lastTick = Date.now();
    downloadState.lastBytes = 0;
    downloadState.speedBps = 0;
    downloadState.maxSpeed = 0;
    downloadState.coverUrl = coverUrl || '';
    downloadState.phase = 'resolving';
    downloadState.dismissedMini = false;
    downloadState.speedSamples = new Array(60).fill(0);
    downloadState.extractPercent = null;
    downloadState.uiIsExtracting = false;
    downloadState.sourceCount = 0;
    downloadState.connections = 0;
    downloadState.notice = null;
    downloadState.etaSeconds = 0;
    downloadState.startedAt = 0;
    downloadState.elapsedBaseMs = 0;
    downloadState.pausedAt = 0;
    resetPhaseExtras();
    if (dlGridbarRow && dlGridbarRow.children.length === 0) {
        const segCount = 36;
        for (let i = 0; i < segCount; i += 1) {
            const seg = document.createElement('span');
            seg.className = 'dl-grid-seg';
            dlGridbarRow.appendChild(seg);
        }
    }
    if (downloadState.heartbeatTimer) {
        clearInterval(downloadState.heartbeatTimer);
    }
    downloadState.heartbeatTimer = setInterval(() => {
        pushSpeedSample(downloadState.speedBps || 0);
    }, 1000);
}

window.downloadManager = {
    async startDownload({ sourceUrl, gofileUrl, sources, title, coverUrl, gameId, gameName, forceConverge, torrentUrl, torrentUrls, parts, pageUrl, partsTotalBytes, fileSize }) {
        const hasActiveDownload = ['resolving', 'downloading', 'paused', 'verifying', 'extracting'].includes(downloadState.phase); // [rework]
        
        // Si ya hay una descarga activa, enviar al servidor para que la ponga en cola
        // y abrir el modal para que el usuario lo vea, sin tocar el estado de la descarga actual
        if (hasActiveDownload) {
            const downloadPath = localStorage.getItem('biblioteca-download-path') || '';
            await window.api.ejecutarAsync('downloads:start', {
                sourceUrl: sourceUrl || gofileUrl || '',
                sources: Array.isArray(sources) ? sources : [],
                forceConverge: forceConverge === true,
                torrentUrl: torrentUrl || undefined,
                //Magnets identiques (même info-hash) : le processus principal les
                //fusionne, jamais deux contenus différents.
                torrentUrls: Array.isArray(torrentUrls) ? torrentUrls : [],
                //Repack multi-parties : le HTTP direct remplace le torrent bridé.
                parts: Array.isArray(parts) && parts.length ? parts : undefined,
                pageUrl: pageUrl || undefined,
                partsTotalBytes: Number(partsTotalBytes) || undefined,
                fileSize: fileSize || undefined,
                title,
                gameId,
                gameName,
                downloadPath: downloadPath || undefined
            });
            // Abrir el modal para mostrar la cola, sin resetear el estado actual
            openDownloadModal();
            updateDownloadUI();
            return;
        }
        
        reiniciarEstadoDescarga({ title, coverUrl, gameId, gameName });
        // Segment bar removed
        updateDownloadUI();
        openDownloadModal();
        showMini();
        
        // Obtener la ruta de descargas personalizada
        const downloadPath = localStorage.getItem('biblioteca-download-path') || '';
        
        await window.api.ejecutarAsync('downloads:start', {
            sourceUrl: sourceUrl || gofileUrl || '',
            sources: Array.isArray(sources) ? sources : [],
            forceConverge: forceConverge === true,
            torrentUrl: torrentUrl || undefined,
            torrentUrls: Array.isArray(torrentUrls) ? torrentUrls : [],
            parts: Array.isArray(parts) && parts.length ? parts : undefined,
            pageUrl: pageUrl || undefined,
            partsTotalBytes: Number(partsTotalBytes) || undefined,
            fileSize: fileSize || undefined,
            title,
            gameId,
            gameName,
            downloadPath: downloadPath || undefined // Si está vacío, el main usará el default
        });
    },

    // [rework] « Déjà téléchargé — prêt à installer » : pas de téléchargement, mêmes phases
    // (Vérification → Décompression éventuelle → Installation → Terminé) et même installeur auto.
    async startLocalInstall({ title, coverUrl, gameId, gameName, gameNames, installPath } = {}) {
        reiniciarEstadoDescarga({ title, coverUrl, gameId, gameName });
        downloadState.phase = 'verifying';
        downloadState.status = t('download.etapa_verificacion');
        updateDownloadUI();
        openDownloadModal();
        showMini();
        const res = await window.api.ejecutarAsync('downloads:installLocal', {
            gameId,
            gameName,
            title,
            gameNames: Array.isArray(gameNames) ? gameNames : [],
            installPath: installPath || '',
            downloadPath: localStorage.getItem('biblioteca-download-path') || ''
        }).catch((error) => ({ ok: false, error: String(error?.message || error) }));
        if (!res?.ok) {
            downloadState.phase = 'error';
            const cle = `download.local_${String(res?.error || '').toLowerCase()}`;
            const motif = t(cle);
            downloadState.status = `${t('download.error')}: ${(motif && motif !== cle) ? motif : (res?.error || t('download.error_desconocido'))}`;
            updateDownloadUI();
        }
        return res;
    },

    async completeInstallFlow({ gameId, gameName, installPath }) {
        if (!gameId) return;

        try {
            if (!installPath) {
                openInstallerModal({
                    gameId,
                    gameName,
                    installPath: '',
                    installers: []
                });
                return;
            }

            // [rework] détection automatique de l'exécutable (lanceur connu, .bat, plus gros exe) + raccourci bureau
            if (await configurerAutomatiquement(gameId, installPath)) return;

            const result = await window.api?.ejecutarAsync?.('downloads:scanInstallFolder', { folderPath: installPath });
            const launchers = Array.isArray(result?.launchers) ? result.launchers : [];
            const installers = Array.isArray(result?.installers) ? result.installers : [];

            installerState.gameId = gameId;
            installerState.gameName = gameName || '';
            installerState.installPath = result?.installPath || installPath || '';

            if (launchers.length === 1) {
                await window.api?.ejecutarAsync?.('biblioteca:updateJuego', {
                    id: gameId,
                    ruta_ejecutable: launchers[0].path,
                    install_path: installerState.installPath,
                    install_stage: null,
                    instalado: 1
                });
                document.dispatchEvent(new CustomEvent('downloads:exeSelected', { detail: { gameId } }));
                return;
            }

            if (launchers.length > 1) {
                openExeModal({
                    gameId,
                    gameName,
                    installPath: installerState.installPath,
                    candidates: launchers
                });
                return;
            }

            openInstallerModal({
                gameId,
                gameName,
                installPath: installerState.installPath,
                installers
            });
        } catch (err) {
            console.error('No se pudo completar la instalaci�n manual:', err);
        }
    }
};

window.api.on?.('downloads:progress', (payload) => {
    if (!payload) return;
    downloadState.id = payload.id || downloadState.id;
    // Solo actualizar el título si viene explícitamente en el payload
    if (typeof payload.title === 'string' && payload.title.trim() !== '') {
        downloadState.title = payload.title;
    }
    downloadState.received = payload.received ?? downloadState.received;
    downloadState.total = payload.total ?? downloadState.total;
    downloadState.path = payload.path ?? downloadState.path;
    if (typeof payload.sourceCount === 'number') {
        downloadState.sourceCount = payload.sourceCount;
    }
    if (typeof payload.connections === 'number') {
        downloadState.connections = payload.connections;
    }

    //Chronomètre : démarre à la mise en route, se fige pendant une pause.
    if (!downloadState.startedAt && (payload.status === 'downloading' || payload.status === 'searching')) {
        downloadState.startedAt = Date.now();
    }
    if (payload.status === 'paused' && downloadState.startedAt && !downloadState.pausedAt) {
        downloadState.pausedAt = Date.now();
        downloadState.elapsedBaseMs = (downloadState.elapsedBaseMs || 0) + (downloadState.pausedAt - downloadState.startedAt);
    } else if (payload.status === 'downloading' && downloadState.pausedAt) {
        downloadState.startedAt = Date.now() - (downloadState.pausedAt - downloadState.startedAt);
        downloadState.pausedAt = 0;
    }

    const now = Date.now();
    const elapsed = (now - (downloadState.lastTick || now)) / 1000;
    const delta = downloadState.received - (downloadState.lastBytes || 0);
    if (typeof payload.speedBps === 'number') {
        //Lissage : un débit instantané oscille de 0 à la valeur crête et devient illisible.
        const reported = Math.max(0, payload.speedBps);
        downloadState.speedBps = downloadState.speedBps > 0
            ? (downloadState.speedBps * 0.6 + reported * 0.4)
            : reported;
        downloadState.lastTick = now;
        downloadState.lastBytes = downloadState.received;
        downloadState.maxSpeed = Math.max(downloadState.maxSpeed, downloadState.speedBps, 1);
    } else if (elapsed > 0.2) {
        downloadState.speedBps = Math.max(0, delta / elapsed);
        downloadState.lastTick = now;
        downloadState.lastBytes = downloadState.received;
        downloadState.maxSpeed = Math.max(downloadState.maxSpeed, downloadState.speedBps, 1);
    }

    // [rework] un nouvel identifiant = un nouveau téléchargement : on oublie la fin du précédent
    if (payload.id && payload.id !== downloadState.lastPhaseId) {
        downloadState.lastPhaseId = payload.id;
        resetPhaseExtras();
    }
    const previousPhase = downloadState.phase;
    if (payload.status === 'resolving') {
        downloadState.phase = 'resolving';
        downloadState.dismissedMini = false;
        downloadState.status = t('download.resolviendo');
    }
    if (payload.status === 'downloading') {
        downloadState.phase = 'downloading';
        downloadState.dismissedMini = false;
        downloadState.status = phaseStatusText();
    }
    if (payload.status === 'verifying') {
        downloadState.phase = 'verifying';
        downloadState.dismissedMini = false;
        downloadState.speedBps = 0;
        downloadState.status = phaseStatusText();
    }
    if (payload.status === 'installing') {
        downloadState.phase = 'installing';
        downloadState.dismissedMini = false;
        downloadState.speedBps = 0;
        downloadState.status = phaseStatusText();
    }
    if (payload.status === 'searching') {
        //Phase P2P sans pair : on l'explique au lieu de laisser « 0 octet ».
        downloadState.phase = 'downloading';
        downloadState.dismissedMini = false;
        const peers = Number.isFinite(payload.peers) ? payload.peers : 0;
        downloadState.status = `${t('download.buscando_pares')} · ${peers} ${t('download.pairs')}`;
    }
    if (payload.notice === 'torrent-fallback') {
        downloadState.notice = { key: 'download.torrent_repli', until: Date.now() + 9000 };
    }
    if (payload.status === 'paused') {
        downloadState.phase = 'paused';
        downloadState.dismissedMini = false;
        downloadState.status = t('download.pausado');
    }
    if (payload.status === 'extracting') {
        const subPhase = payload.extractPhase === 'repair' ? 'repair' : 'extract';
        //Début de l'étape (ou passage à la réparation) : nouvelle base pour le temps restant.
        if (previousPhase !== 'extracting' || subPhase !== downloadState.extractPhase) {
            downloadState.phaseStartedAt = Date.now();
            downloadState.phaseStartPercent = typeof payload.phasePercent === 'number' ? payload.phasePercent : 0;
        }
        downloadState.phase = 'extracting';
        downloadState.extractPhase = subPhase;
        downloadState.speedBps = 0;
        downloadState.extractPercent = typeof payload.extractPercent === 'number'
            ? Math.max(0, Math.min(100, payload.extractPercent))
            : downloadState.extractPercent;
        if (typeof payload.phasePercent === 'number') {
            downloadState.phasePercent = Math.max(0, Math.min(100, payload.phasePercent));
        }
        downloadState.status = phaseStatusText();
    }
    if (payload.status === 'extract-failed') {
        downloadState.extractPercent = null;
        const base = t('download.extraccion_fallida');
        downloadState.status = payload.error ? `${base}: ${payload.error}` : base;
    }
    if (payload.status === 'stopped') {
        downloadState.phase = 'stopped';
        downloadState.status = t('download.detenido');
        downloadState.received = 0;
        downloadState.total = 0;
        downloadState.speedBps = 0;
        downloadState.sourceCount = 0;
        downloadState.connections = 0;
        downloadState.etaSeconds = 0;
        downloadState.startedAt = 0;
        downloadState.elapsedBaseMs = 0;
        downloadState.pausedAt = 0;
        if (dlEta) dlEta.textContent = '—';
        if (dlElapsed) dlElapsed.textContent = '0:00';
        if (dlPercent) dlPercent.textContent = '0%';
        renderGridbar(0);
        refreshMiniVisibility();
    }
    if (payload.status === 'done') {
        downloadState.phase = 'done';
        downloadState.extractPercent = null;
        downloadState.phasePercent = null;
        if (payload.archiveDeleted) {
            downloadState.archiveDeleted = true;
            downloadState.freedBytes = Number(payload.freedBytes) || 0;
        }
        if (payload.installed) downloadState.installed = true;
        if (payload.installStopped) downloadState.installStopped = true;
        downloadState.status = phaseStatusText();
    }
    if (payload.status === 'error') {
        downloadState.phase = 'error';
        downloadState.extractPercent = null;
        const base = t('download.error');
        downloadState.status = `${base}: ${payload.error || t('download.error_desconocido')}`;
    }

    updateDownloadUI();

    if (payload.status === 'done' || payload.status === 'error') {
        showMini();
    }
    if (payload.status === 'done' || payload.status === 'error') {
        if (downloadState.heartbeatTimer) {
            clearInterval(downloadState.heartbeatTimer);
            downloadState.heartbeatTimer = null;
        }
        // No extra cleanup needed
    }
});

// [rework] statuts « en cours » côté file, phases de traitement comprises
const QUEUE_ACTIVE_STATUSES = ['downloading', 'resolving', 'paused', 'verifying', 'extracting'];
const QUEUE_STATUS_KEYS = {
    queued: 'download.en_cola',
    downloading: 'download.etapa_descarga',
    resolving: 'download.en_progreso',
    paused: 'download.pausado',
    verifying: 'download.etapa_verificacion',
    extracting: 'download.etapa_descompresion',
    installing: 'download.etapa_instalacion',
    done: 'download.completado',
    stopped: 'download.detenido',
    error: 'download.error'
};

window.api.on?.('downloads:queue', (payload) => {
    const items = payload?.items || [];
    const pendingCount = items.filter(item => (
        item.status === 'queued' || QUEUE_ACTIVE_STATUSES.includes(item.status)
    )).length;
    downloadState.queueCount = items.length;
    downloadState.pendingCount = pendingCount;
    if (pendingCount > 0) {
        downloadState.dismissedMini = false;
    }
    if (dlQueueCount) dlQueueCount.textContent = String(items.length);
    if (!dlQueueList) return;
    
    // Actualizar el título si hay una descarga activa diferente
    const activeItem = items.find(item => QUEUE_ACTIVE_STATUSES.includes(item.status));
    if (activeItem && activeItem.title && activeItem.title !== downloadState.title) {
        downloadState.title = activeItem.title;
        downloadState.status = t(phaseLabelKey(phaseFromStatus(activeItem.status, downloadState.phase)));
        updateDownloadUI();
    }

    const nextQueued = items.find(item => item.status === 'queued');
    const active = items.find(item => QUEUE_ACTIVE_STATUSES.includes(item.status));

    dlQueueList.innerHTML = items.map(item => {
        const badges = [];
        if (active && item.id === active.id) {
            badges.push(`<span class="dl-queue-badge is-active">${t('download.actual')}</span>`);
        } else if (nextQueued && item.id === nextQueued.id) {
            badges.push(`<span class="dl-queue-badge is-next">${t('download.siguiente')}</span>`);
        } else if (item.status === 'done') {
            badges.push(`<span class="dl-queue-badge is-complete">${t('download.completado')}</span>`);
        }

        // [rework] la ligne « Actuel » affiche la phase (Téléchargement, Décompression…) au lieu de « En cours »
        const statusKey = QUEUE_STATUS_KEYS[item.status] || 'download.en_cola';

        return `
            <div class="dl-queue-item">
                <span class="dl-queue-name">${item.title || '...'}</span>
                <div class="dl-queue-badges">
                    ${badges.join('')}
                    <span class="dl-queue-status">${t(statusKey)}</span>
                </div>
            </div>
        `;
    }).join('');
});

window.api.on?.('downloads:exeCandidates', (payload) => {
    if (!payload?.gameId) return;
    openExeModal(payload);
});

window.api.on?.('downloads:installerRequired', (payload) => {
    if (!payload?.gameId) return;
    openInstallerModal(payload);
});

window.api.on?.('instalador:estado', (payload) => {
    if (!payload) return;
    const modalAbierto = !!installerOverlay && installerOverlay.style.display === 'flex';
    // Une fin d'installation doit toujours être traitée : le jeu s'ajoute tout seul
    // même si la fenêtre a été fermée pendant l'installation.
    if (!modalAbierto && payload.estado !== 'fin') return;
    if (payload.gameId && installerState.gameId && payload.gameId !== installerState.gameId) return;

    if (payload.estado === 'clic' || payload.estado === 'touche') {
        const boton = payload.estado === 'touche' ? 'Entrée' : (payload.detalle || '');
        setInstallerStatus(
            'active',
            String(t('download.instalador_clic'))
                .replace('{n}', String(payload.clics || 0))
                .replace('{b}', boton)
        );
    } else if (payload.estado === 'fin') {
        installerState.auto = false;
        if (installerRun) installerRun.disabled = false;
        setInstallerStatus('done', t('download.instalador_termine'));
        const destinoFinal = String(payload.destino || '').trim();
        if (destinoFinal && installerState.gameId) {
            // Installation terminée sans personne : on enregistre le jeu tout seul
            // si le dossier contient bien un exécutable.
            resolveInstalledFolderSelection(destinoFinal).catch(() => {});
        }
    } else if (payload.estado === 'dossier') {
        setInstallerStatus(
            'active',
            String(t('download.instalador_dossier')).replace('{d}', payload.detalle || '')
        );
    } else if (payload.estado === 'ram') {
        setInstallerStatus(
            'active',
            String(t(payload.limite ? 'download.instalador_ram_limite' : 'download.instalador_ram'))
                .replace('{g}', payload.detalle || '?')
                .replace('{b}', payload.detalle || '?')
        );
    } else if (payload.estado === 'elevacion') {
        setInstallerStatus('active', t('download.instalador_elevacion'));
    } else if (payload.estado === 'detenido') {
        installerState.auto = false;
        if (installerRun) installerRun.disabled = false;
        setInstallerStatus('active', t('download.instalador_detenu'));
    }
});

window.api.on?.('downloads:exeAuto', async (payload) => {
    const gameId = payload?.gameId;
    const path = payload?.path;
    const installPath = payload?.installPath || '';
    if (!gameId || !path) return;
    try {
        await window.api?.ejecutarAsync?.('biblioteca:updateJuego', {
            id: gameId,
            ruta_ejecutable: path,
            install_path: installPath,
            install_stage: null,
            instalado: 1
        });
        document.dispatchEvent(new CustomEvent('downloads:exeSelected', { detail: { gameId } }));
    } catch (err) {
        console.error('No se pudo guardar ejecutable autom�tico:', err);
    }
});

// [rework] Réparation des restes de téléchargement (main.js) : petit toast de verre,
// seulement si de la place a été rendue. « Nettoyage : 147,40 Go libérés dans Grand Theft Auto VI »
function mostrarToastNettoyage(payload) {
    const games = (Array.isArray(payload?.games) ? payload.games : []).filter((g) => Number(g?.freedBytes) > 0);
    if (!games.length) return;
    const lang = document.documentElement.lang || localStorage.getItem('idioma-preferido') || 'fr';
    const total = Number(payload?.totalBytes) || games.reduce((s, g) => s + Number(g.freedBytes || 0), 0);
    const size = formatSize(total, lang);
    const text = games.length === 1
        ? String(t('download.nettoyage_libere')).replace('{size}', size).replace('{game}', games[0].name || '')
        : String(t('download.nettoyage_libere_varios')).replace('{size}', size).replace('{count}', String(games.length));
    document.querySelector('.pl-toast-nettoyage')?.remove();
    const toast = document.createElement('div');
    toast.className = 'pl-toast-nettoyage';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    const titre = document.createElement('strong');
    titre.textContent = text;
    const detail = document.createElement('span');
    detail.textContent = t('download.nettoyage_detalle');
    toast.append(titre, detail);
    toast.addEventListener('click', () => toast.remove());
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('is-visible'));
    setTimeout(() => {
        toast.classList.remove('is-visible');
        setTimeout(() => toast.remove(), 400);
    }, 9000);
}
window.api.on?.('nettoyage:resultat', mostrarToastNettoyage);
// [rework] OnlineFix appliqué automatiquement après une installation : même petit toast de verre.
function mostrarToastOnlineFix(p) {
    if (!p || p.fase === 'inicio') return;
    const text = String(t(p.fase === 'fin' ? 'download.onlinefix_auto_ok' : 'download.onlinefix_auto_error')).replace('{game}', p.nombre || '').replace('{fix}', p.fix || '');
    document.querySelector('.pl-toast-nettoyage')?.remove();
    const toast = document.createElement('div');
    toast.className = 'pl-toast-nettoyage';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    const titre = document.createElement('strong');
    titre.textContent = text;
    const detail = document.createElement('span');
    detail.textContent = p.fase === 'fin' ? t('download.onlinefix_auto_detalle') : String(p.mensaje || '').slice(0, 160);
    toast.append(titre, detail);
    toast.addEventListener('click', () => toast.remove());
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('is-visible'));
    setTimeout(() => { toast.classList.remove('is-visible'); setTimeout(() => toast.remove(), 400); }, 9000);
}
window.api.on?.('onlinefix:auto', mostrarToastOnlineFix);
// Bargraph doesn't need resize hooks

/**
 * CACHE DE P?GINAS CARGADAS
 */
const paginasCache = new Map();
let paginaActual = null;
let navegacionActual = 0; //contador de version para cancelar navegaciones antiguas
let idiomaActual = localStorage.getItem('idioma-preferido') || 'en';

function getMainWindowLanguage() {
    return localStorage.getItem('idioma-preferido') || idiomaActual || 'en';
}

async function aplicarIdiomaMainWindow(lang) {
    idiomaActual = lang || 'en';
    await cambiarIdioma(idiomaActual);
    document.dispatchEvent(new CustomEvent('languageChanged', { detail: { lang: idiomaActual } }));
    
    // Guardar en localStorage (fallback)
    try {
        localStorage.setItem('idioma-preferido', idiomaActual);
    } catch (e) {}
    
    // Notificar al proceso principal para que actualice el tray, notificaciones
    // y guarde el idioma en config.json (persistencia segura en disco)
    try {
        await window.api.ejecutarAsync('i18n:change-language', idiomaActual);
    } catch (err) {
        console.warn('[i18n] No se pudo notificar al main process del cambio de idioma:', err);
    }
    
    // También guardar directamente via IPC storage:save como respaldo adicional
    try {
        await window.api.ejecutarAsync('storage:save', 'idioma', idiomaActual);
    } catch (err) {
        console.warn('[i18n] No se pudo guardar idioma via storage:save:', err);
    }
}

//PAGINAS QUE JAMAS SE GUARDARON EN CACHE
const paginasSinCache = ['game-detail'];

/**
 * GESTI?N VISUAL DE NAVEGACI?N (BOTONES ACTIVOS)
 */
function marcarBotonActivo(paginaSolicitada) {
    document.querySelectorAll('.btn-nav').forEach(boton => {
        const i18nKey = boton.getAttribute('data-i18n');
        const nombrePagina = i18nKey?.split('.')[1];
        
        if (nombrePagina === paginaSolicitada) {
            boton.classList.add('active');
        } else {
            boton.classList.remove('active');
        }
    });
}

/**
 * GESTI?N VISUAL DE BACKGROUND
 */
const TEMAS_PAGINAS = {
    'biblioteca': {
        '--bg-hsla-1': 'hsla(220, 15%, 10%, 1)', // Azul pizarra muy oscuro
        '--bg-hsla-3': 'hsla(230, 20%, 5%, 1)'   // Casi negro azulado
    },
    'instant-gaming': {
        '--bg-hsla-1': 'rgb(36, 36, 36)',
        '--bg-hsla-3': 'rgb(26, 26, 26)'
    },
    'lightningtools': {
        '--bg-hsla-1': 'rgb(36, 28, 51)',
        '--bg-hsla-3': 'rgb(22, 17, 31)'
    },
    'bypass-detail': {
        '--bg-hsla-1': 'hsla(220, 15%, 10%, 1)',
        '--bg-hsla-3': 'hsla(230, 20%, 5%, 1)'
    },
    'online-fix': {
        '--bg-hsla-1': 'rgb(21, 29, 49)',
        '--bg-hsla-3': 'rgb(17, 21, 36)'
    },
    'mods': {
        '--bg-hsla-1': 'hsla(220, 16%, 9%, 1)',
        '--bg-hsla-3': 'hsla(230, 22%, 4%, 1)'
    },
    'emuladores': {
        '--bg-hsla-1': 'hsla(215, 18%, 9%, 1)',
        '--bg-hsla-3': 'hsla(232, 24%, 4%, 1)'
    },
    'default': {
        '--bg-hsla-1': 'hsla(25, 100%, 16%, 1)', // Tu naranja original
        '--bg-hsla-3': 'hsla(20, 80%, 10%, 1)'
    }
};

function aplicarTemaPagina(nombrePagina) {
    const tema = TEMAS_PAGINAS[nombrePagina] || TEMAS_PAGINAS['default'];
        
    // Aplicamos cada variable definida en el tema
    Object.entries(tema).forEach(([variable, valor]) => {
        document.documentElement.style.setProperty(variable, valor);
    });

    // Si es el tema default, limpiamos para que use el CSS puro.
    if (tema === TEMAS_PAGINAS['default']) {
        document.documentElement.style.removeProperty('--bg-hsla-1');
        document.documentElement.style.removeProperty('--bg-hsla-3');
    }
}




/**
 * FUNCIONALIDAD PRINCIPAL DE NAVEGACION CON CACHE
 */
// [design] Construction d'une page hors écran (HTML, scripts, CSS, traduction), sans l'afficher.
// Ses scripts démarrent tout de suite : leurs chargements (IPC, réseau) avancent avant le premier clic.
const precargas = new Map();   // nombrePagina → Promise<paginaDiv|null>
async function construirPagina(url, nombrePagina, esCancelada = () => false) {
    const frame = document.getElementById('main-frame');
    // Restes d'une navigation annulée : jamais deux conteneurs pour la même page (IDs en double).
    frame.querySelectorAll(`.page-container[data-pagina="${nombrePagina}"]`).forEach((el) => el.remove());

    const html = window.__plPrefetch?.get(url) || await (await fetch(url)).text();
    if (esCancelada()) return null;
    const urlAbsoluta = new URL(url, window.location.href).href;

    const tempDiv = document.createElement('div');
    tempDiv.innerHTML = html;
    const contentRoot = tempDiv.querySelector('body') || tempDiv;
    contentRoot.querySelectorAll('link[rel="stylesheet"]').forEach(l => l.remove());

    const paginaDiv = document.createElement('div');
    paginaDiv.className = 'page-container';
    paginaDiv.dataset.pagina = nombrePagina;
    paginaDiv.innerHTML = contentRoot.innerHTML;
    paginaDiv.style.display = 'none';
    frame.appendChild(paginaDiv);

    await ejecutarScriptsDePagina(html, urlAbsoluta, paginaDiv, nombrePagina);
    if (esCancelada()) { paginaDiv.remove(); return null; }

    const lang = localStorage.getItem('idioma-preferido') || 'en';
    await aplicarIdiomaMainWindow(lang);
    if (esCancelada()) { paginaDiv.remove(); return null; }

    if (!paginasSinCache.includes(nombrePagina)) paginasCache.set(nombrePagina, paginaDiv);
    return paginaDiv;
}

// Préchargement des onglets principaux, un par un, quand l'app est au repos.
function precargarPaginas(lista) {
    const idle = window.requestIdleCallback || ((f) => setTimeout(f, 200));
    const suivante = () => {
        const nombre = lista.shift();
        if (!nombre) return;
        if (paginasCache.has(nombre) || precargas.has(nombre) || nombre === paginaActual) { idle(suivante, { timeout: 2000 }); return; }
        const url = `../pages/${nombre}/${nombre}.html`;
        const p = construirPagina(url, nombre).catch((e) => { console.warn('Préchargement', nombre, e); return null; });
        precargas.set(nombre, p);
        p.finally(() => {
            precargas.delete(nombre);
            // la feuille de la page préchargée reste désactivée tant que la page n'est pas affichée
            if (paginaActual) activarEstilosDePagina(paginaActual);
            idle(suivante, { timeout: 2000 });
        });
    };
    idle(suivante, { timeout: 3000 });
}

async function navigateTo(url, nombrePagina, context = null) {
    // [design] Navigation réécrite : aucune attente forcée, bascule en un seul rendu,
    // apparition courte de la seule page (la barre reste vivante ; pas de transform sur le conteneur,
    // qui casserait les modales fixed).
    const miNavegacion = ++navegacionActual;
    const frame = document.getElementById('main-frame');
    window.__pageNavigationContext = context;
    const esCancelada = () => miNavegacion !== navegacionActual;
    // [5.1.0] Barre et titre qui s'adaptent au défilement de la Bibliothèque
    const cabecera = document.querySelector('.cabecera');
    const titlebar = document.getElementById('titlebar');
    const syncBibliotecaChrome = () => {
        const scrolled = frame.classList.contains('biblioteca-page-active') && frame.scrollTop > 8;
        cabecera?.classList.toggle('biblioteca-scrolled', scrolled);
        titlebar?.classList.toggle('biblioteca-scrolled', scrolled);
    };
    if (cabecera && !frame.dataset.bibliotecaScrollListener) {
        frame.addEventListener('scroll', syncBibliotecaChrome, { passive: true });
        frame.dataset.bibliotecaScrollListener = 'true';
    }

    // Re-clic sur l'onglet déjà affiché : on remonte simplement en haut.
    if (nombrePagina === paginaActual && !context && paginasCache.has(nombrePagina)) {
        frame.scrollTo({ top: 0, behavior: 'smooth' });
        return;
    }

    try {
        let paginaDiv = paginasCache.get(nombrePagina) || null;

        // 1. Première visite : préparer la page hors écran AVANT de quitter l'actuelle.
        //    Si un préchargement de cette page est en cours, on le réutilise (jamais deux constructions).
        if (!paginaDiv && precargas.has(nombrePagina)) {
            paginaDiv = await precargas.get(nombrePagina);
            if (esCancelada()) return;
        }
        if (!paginaDiv) {
            paginaDiv = await construirPagina(url, nombrePagina, esCancelada);
            if (!paginaDiv) return;
        }

        // 2. Bascule : un seul rendu (ancienne page cachée, nouvelle affichée, styles et fond appliqués).
        const anterior = paginaActual;
        const swap = () => {
            if (anterior && anterior !== nombrePagina) {
                const prevDiv = frame.querySelector(`.page-container[data-pagina="${anterior}"]`);
                if (prevDiv) {
                    if (paginasSinCache.includes(anterior)) { prevDiv.remove(); paginasCache.delete(anterior); }
                    else prevDiv.style.display = 'none';
                }
            }
            // Pages sans cache restées d'une navigation précédente
            frame.querySelectorAll('.page-container').forEach((el) => {
                if (el !== paginaDiv && el.style.display !== 'none') el.style.display = 'none';
            });
            // aplicarTemaPagina : teintes par page ignorées par le fond homogène (colors.css) ; ne plus les poser
            // évite un recalcul de style de tout le document à chaque bascule.
            activarEstilosDePagina(nombrePagina);
            paginaDiv.style.opacity = '';
            paginaDiv.style.transform = '';
            paginaDiv.style.transition = '';
            paginaDiv.style.display = 'block';
            frame.style.overflow = nombrePagina === 'menuPrincipal' ? 'hidden' : 'auto';
            frame.scrollTop = 0;
            document.documentElement.dataset.plPage = nombrePagina;
            paginaActual = nombrePagina;
            frame.classList.toggle('biblioteca-page-active', nombrePagina === 'biblioteca');   // [5.1.0]
            syncBibliotecaChrome();
        };

        const reduit = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        // [design] Transition d'onglet : View Transitions (l'ancienne page est une capture, la nouvelle
        // est déjà rendue : jamais d'image vide). Elle glisse dans le sens de l'onglet choisi ;
        // la barre et le titre restent fixes (view-transition-name dans liquid.css).
        const ordre = (p) => [...document.querySelectorAll('.btn-nav')].findIndex((b) => (b.getAttribute('data-i18n') || '').endsWith(`.${p}`));
        if (!reduit && !window.__plVtEnCours && anterior && anterior !== nombrePagina && typeof document.startViewTransition === 'function' && !document.hidden) {
            const a = ordre(anterior), b = ordre(nombrePagina);
            document.documentElement.dataset.plNavDir = a >= 0 && b >= 0 && b < a ? 'back' : 'forward';
            try {
                const vt = document.startViewTransition(swap);
                window.__plVtEnCours = true;   // onglets enchaînés (R1/RB) : pas de transitions superposées
                await vt.updateCallbackDone;
                vt.finished.finally(() => { window.__plVtEnCours = false; delete document.documentElement.dataset.plNavDir; });
            } catch { if (paginaActual !== nombrePagina) swap(); }
        } else {
            swap();
        }
        // Bascule instantanée, comme une barre d'onglets iOS : c'est la goutte de sélection qui porte le mouvement
        // (un fondu depuis l'opacité 0 affichait une image vide le temps du premier rendu).
        if (esCancelada()) return;

        gamepadManager.onPageChanged({ skipInitialFocus: nombrePagina === 'biblioteca' });
        document.dispatchEvent(new CustomEvent('pageReady', { detail: { pagina: nombrePagina, context } }));
    } catch (error) {
        console.error("Error al navegar:", error);
    }
}

/**
 * Activa solo los stylesheets asociados a una página (desactiva el resto).
 * Evita que el CSS de una pantalla afecte a otras cuando se navega con cache.
 */
function activarEstilosDePagina(nombrePagina) {
    const pageLinks = Array.from(document.head.querySelectorAll('link[rel="stylesheet"][data-pagina-style]'));
    for (const link of pageLinks) {
        const raw = link.dataset.paginaStyle || '';
        const pages = raw.split(',').map(p => p.trim()).filter(Boolean);
        const off = !pages.includes(nombrePagina);
        // [design] Jamais `link.disabled` : il décharge la feuille, et la réactiver la recharge de façon
        // asynchrone → une image sans style (modales et textes bruts) à chaque changement d'onglet.
        // On coupe la feuille déjà analysée (CSSStyleSheet.disabled) : bascule synchrone, rien à recharger.
        if (link.disabled) link.disabled = false;
        if (link.sheet) link.sheet.disabled = off;
        else link.dataset.plOff = off ? '1' : '';   // pas encore chargée : appliqué à son chargement
    }
}
// Feuilles de page qui finissent de charger : elles prennent l'état voulu dès leur arrivée.
document.addEventListener('load', (e) => {
    const l = e.target;
    if (l?.tagName === 'LINK' && l.dataset?.paginaStyle !== undefined && l.sheet) {
        if (l.dataset.plOff === '1') l.sheet.disabled = true;
        delete l.dataset.plOff;
    }
}, true);

/**
 * EJECUTAR SCRIPTS DE UNA P?GINA
 */
async function ejecutarScriptsDePagina(html, url, contenedor, nombrePagina) {
    try {
        const temp = document.createElement('div');
        temp.innerHTML = html;
        const scripts = Array.from(temp.querySelectorAll('script'));
        const stylesheets = Array.from(temp.querySelectorAll('link[rel="stylesheet"][href]'));
        const loadPromises = [];

        let baseForScripts;
        try {
            baseForScripts = new URL(url, window.location.href).href;
        } catch (err) {
            baseForScripts = window.location.href;
        }

        // Cargar CSS referenciado por la página (cuando el HTML se inyecta por innerHTML,
        // los <link> dentro del fragmento no siempre aplican correctamente).
        for (const l of stylesheets) {
            const href = l.getAttribute('href');
            if (!href) continue;

            let resolvedHref;
            try {
                resolvedHref = new URL(href, baseForScripts).href;
            } catch (err) {
                console.error('No se pudo resolver stylesheet href:', href);
                continue;
            }

            const existing = document.querySelector(`link[rel="stylesheet"][href="${resolvedHref}"]`);
            if (existing) {
                // Si existía de una navegación previa, aseguramos que quede asociado a la página
                // (para poder habilitar/deshabilitar correctamente).
                if (nombrePagina) {
                    const raw = existing.dataset.paginaStyle || '';
                    const pages = raw.split(',').map(p => p.trim()).filter(Boolean);
                    if (!pages.includes(nombrePagina)) {
                        pages.push(nombrePagina);
                        existing.dataset.paginaStyle = pages.join(',');
                    }
                }
                continue;
            }

            const linkEl = document.createElement('link');
            linkEl.rel = 'stylesheet';
            linkEl.href = resolvedHref;
            if (nombrePagina) linkEl.dataset.paginaStyle = nombrePagina;
            // [design] On attend que la feuille soit chargée avant d'afficher la page (pas de flash sans style).
            // Les règles globales des CSS de page sont confinées à leur conteneur (tools/scope-page-css.py) :
            // la feuille active pendant son chargement ne déborde plus sur la page encore affichée.
            loadPromises.push(new Promise((res) => {
                linkEl.addEventListener('load', res, { once: true });
                linkEl.addEventListener('error', res, { once: true });
                setTimeout(res, 2000);
            }));
            document.head.appendChild(linkEl);
        }

        for (const s of scripts) {
            if (s.src) {
                let resolved;
                try {
                    resolved = new URL(s.getAttribute('src'), baseForScripts).href;
                } catch (err) {
                    console.error('No se pudo resolver script src:', s.getAttribute('src'));
                    continue;
                }

                if (document.querySelector(`script[src="${resolved}"]`)) {
                    console.log(`?? Script ya cargado: ${resolved}`);
                    continue;
                }

                const scriptEl = document.createElement('script');
                if (s.type) scriptEl.type = s.type;
                scriptEl.src = resolved;

                const p = new Promise((res) => {
                    scriptEl.onload = () => res();
                    scriptEl.onerror = (e) => { 
                        console.error('Error cargando script:', resolved, e); 
                        res(); 
                    };
                });

                loadPromises.push(p);
                document.body.appendChild(scriptEl);
            } else {
                const inline = document.createElement('script');
                if (s.type) inline.type = s.type;
                inline.text = s.textContent;
                contenedor.appendChild(inline);
            }
        }

        if (loadPromises.length) await Promise.all(loadPromises);

        // Tras cargar los estilos, activamos los de la página actual.
        if (nombrePagina) activarEstilosDePagina(paginaActual || nombrePagina);   // [design] la page affichée garde ses styles jusqu'à la bascule
    } catch (err) {
        console.error('Error ejecutando scripts inyectados:', err);
    }
}

/**
 * FUNCI?N PARA LIMPIAR CACHE
 */
function limpiarCache(nombrePagina) {
    if (paginasCache.has(nombrePagina)) {
        const paginaDiv = paginasCache.get(nombrePagina);
        paginaDiv.remove();
        paginasCache.delete(nombrePagina);
        console.log(`??? Cache de ${nombrePagina} eliminada`);
    }
}

/**
 * FUNCI?N PARA LIMPIAR TODA LA CACHE
 */
function limpiarTodaCache() {
    paginasCache.forEach((paginaDiv, nombre) => {
        if (nombre !== paginaActual) {
            paginaDiv.remove();
        }
    });
    paginasCache.clear();
    if (paginaActual) {
        const paginaActualDiv = document.querySelector(`[data-pagina="${paginaActual}"]`);
        if (paginaActualDiv) {
            paginasCache.set(paginaActual, paginaActualDiv);
        }
    }
    console.log('??? Cache limpiada (excepto pagina actual)');
}

/**
 * ASIGNACI?N DIN?MICA DE EVENTOS A LOS BOTONES NAV
 */
document.querySelectorAll('.btn-nav').forEach(boton => {
    boton.addEventListener('click', () => {
        const i18nKey = boton.getAttribute('data-i18n'); 
        const pagina = i18nKey.split('.')[1]; 

        marcarBotonActivo(pagina);
        navigateTo(`../pages/${pagina}/${pagina}.html`, pagina);
    });
});

/**
 * INICIALIZACION DE LA APP
 */
window.onload = async () => {
    // Primero intentar cargar el idioma desde config.json via IPC (más persistente que localStorage)
    let lang = 'en';
    try {
        const idiomaGuardado = await window.api.ejecutarAsync('storage:load', 'idioma', '');
        if (idiomaGuardado) {
            lang = idiomaGuardado;
            // Sincronizar también en localStorage por si acaso
            localStorage.setItem('idioma-preferido', lang);
        } else {
            lang = localStorage.getItem('idioma-preferido') || 'en';
        }
    } catch (e) {
        lang = localStorage.getItem('idioma-preferido') || 'en';
    }
    await aplicarIdiomaMainWindow(lang);

    await controllerLayout.init();
    syncHeaderControllerHints(controllerLayout.currentBrand);

    // Detectar plataforma y deshabilitar LightningTools en Linux
    await detectarPlataforma();
    
    // En Linux, deshabilitar el botón de LightningTools en la barra de navegación
    if (esLinux) {
        const ltBtn = document.querySelector('.btn-nav[data-i18n="main-window.lightningtools"]');
        if (ltBtn) {
            ltBtn.classList.add('btn-nav--disabled');
            ltBtn.title = 'LightningTools solo está disponible en Windows';
            // Bloquear el clic
            ltBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
            }, true);
        }
    }

    const paginaInicialPorDefecto = 'menuPrincipal';
    const paginaInicial = window.appLaunchContext?.fromGameShortcut
        ? 'biblioteca'
        : paginaInicialPorDefecto;
    marcarBotonActivo(paginaInicial);
    await navigateTo(`../pages/${paginaInicial}/${paginaInicial}.html`, paginaInicial);
    // [design] Onglets prêts avant le premier clic (données chargées en arrière-plan)
    setTimeout(() => precargarPaginas(['nexus', 'biblioteca', 'mods', 'emuladores', 'instant-gaming', 'lightningtools', 'ajustes', 'menuPrincipal']), 1500);

    console.log('?? Gamepad Manager iniciado');

    initAntiScamOverlay();
    initOfflineManager();
    initNoticias();
    initUpdateChecker();

    // Mostrar versión de la app en el footer
    const versionEl = document.getElementById('app-version');
    if (versionEl) {
        try {
            const version = window.appConfig?.getVersion?.() || '5.0.0';
            versionEl.textContent = `- v${version}`;
        } catch (e) {
            versionEl.textContent = '- v5.0.0';
        }
    }
};

// ══════════════════════════════════════════════
// ANTI-SCAM OVERLAY (Cartel Anti-Estafa)
// ══════════════════════════════════════════════
function normalizeVersionParts(version) {
    return String(version || '')
        .trim()
        .replace(/^v/i, '')
        .split('.')
        .map((part) => Number.parseInt(part, 10) || 0);
}

function sameAppVersion(left, right) {
    const leftParts = normalizeVersionParts(left);
    const rightParts = normalizeVersionParts(right);
    const length = Math.max(leftParts.length, rightParts.length);
    for (let index = 0; index < length; index++) {
        if ((leftParts[index] || 0) !== (rightParts[index] || 0)) return false;
    }
    return true;
}

async function initAntiScamOverlay() {
    const ANTI_SCAM_KEY = 'antiscam-showed-v';
    const currentVersion = window.appConfig?.getVersion?.() || '5.0.0';
    let showedVersion = '';
    try {
        showedVersion = localStorage.getItem(ANTI_SCAM_KEY) || '';
    } catch (error) {
        console.warn('[AntiScam] No se pudo leer localStorage:', error?.message || error);
    }
    try {
        const savedVersion = await window.api?.ejecutarAsync?.('storage:load', ANTI_SCAM_KEY, '');
        if (savedVersion) showedVersion = savedVersion;
    } catch (error) {
        console.warn('[AntiScam] No se pudo leer config.json:', error?.message || error);
    }
    
    // Determinar si debe mostrarse:
    const isFirstRun = !showedVersion;
    const isUpdate = showedVersion && !sameAppVersion(showedVersion, currentVersion);
    const shouldShow = isFirstRun || isUpdate;
    
    if (!shouldShow) return;
    
    const overlay = document.getElementById('antiscam-overlay');
    const closeBtn = document.getElementById('antiscam-close-btn');
    const discordBtn = document.getElementById('antiscam-discord-btn');
    
    if (!overlay || !closeBtn) return;
    
    // Mostrar overlay
    overlay.style.display = 'flex';
    
    // Timer obligatorio: 8 segundos
    const COUNTDOWN_SECONDS = 8;
    let remaining = COUNTDOWN_SECONDS;
    
    // Actualizar texto del botón con el contador
    const updateButtonText = () => {
        const key = idiomaActual === 'es' ? 'antiscam.botonCerrar' : 'antiscam.botonCerrar';
        const template = t(key);
        closeBtn.textContent = template.replace('{count}', remaining);
    };
    
    // Deshabilitar botón de cerrar inicialmente
    closeBtn.disabled = true;
    updateButtonText();
    
    // Contador regresivo
    const countdownInterval = setInterval(() => {
        remaining--;
        if (remaining <= 0) {
            clearInterval(countdownInterval);
            closeBtn.disabled = false;
            const key = idiomaActual === 'es' ? 'antiscam.botonCerrar' : 'antiscam.botonCerrar';
            closeBtn.textContent = t(key).replace('{count}', 0);
        } else {
            updateButtonText();
        }
    }, 1000);
    
    // Botón de Discord
    if (discordBtn) {
        discordBtn.addEventListener('click', () => {
            try {
                window.api.ejecutar('abrirLink', 'https://discord.gg/JBB2pTNTqK');
            } catch (err) {
                console.error('No se pudo abrir Discord:', err);
            }
        });
    }
    
    // Cerrar y marcar como visto
    const dismissOverlay = () => {
        if (closeBtn.disabled) return; // No cerrar si el timer no ha terminado
        clearInterval(countdownInterval);
        try {
            localStorage.setItem(ANTI_SCAM_KEY, currentVersion);
        } catch (e) {
            console.error('No se pudo guardar antiscam en localStorage:', e);
        }
        // Guardar también en config.json (persistencia segura en disco)
        try {
            window.api.ejecutarAsync('storage:save', ANTI_SCAM_KEY, currentVersion).catch(() => {});
        } catch (e) {}
        overlay.style.display = 'none';
    };
    
    closeBtn.addEventListener('click', dismissOverlay);
    
    // También permitir cerrar con Escape una vez terminado el timer
    const onKeyDown = (e) => {
        if (e.key === 'Escape' && !closeBtn.disabled) {
            dismissOverlay();
        }
    };
    document.addEventListener('keydown', onKeyDown);
    
    // Guardar automáticamente cuando se termine el timer (por si cierran la app sin hacer clic)
    const checkOnUnload = () => {
        if (overlay.style.display !== 'none' && !closeBtn.disabled) {
            // El timer terminó pero no han hecho clic, guardar de todas formas
            try {
                localStorage.setItem(ANTI_SCAM_KEY, currentVersion);
            } catch (e) {
                // ignore
            }
        }
    };
    
    window.addEventListener('beforeunload', checkOnUnload);
    
    // Limpiar listener cuando se cierre el overlay
    const cleanup = () => {
        document.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('beforeunload', checkOnUnload);
    };
    
    closeBtn.addEventListener('click', cleanup, { once: true });
    
    // También marcar como visto al cambiar de idioma para mantener sincronizado
    document.addEventListener('languageChanged', () => {
        if (overlay.style.display !== 'none') {
            updateButtonText();
        }
    });
}

// Escuchar evento del proceso principal para navegar a biblioteca (second-instance)
window.api?.on('navigate-to-biblioteca', () => {
    const pagina = 'biblioteca';
    marcarBotonActivo(pagina);
    navigateTo(`../pages/${pagina}/${pagina}.html`, pagina);
});

//EXPORTACIONES GLOBALES
window.navigateTo = navigateTo;
window.limpiarCache = limpiarCache;
window.limpiarTodaCache = limpiarTodaCache;
window.controllerLayout = controllerLayout
window.getMainWindowLanguage = getMainWindowLanguage
window.aplicarIdiomaMainWindow = aplicarIdiomaMainWindow
window.syncHeaderControllerHints = syncHeaderControllerHints

document.addEventListener('controllerLayoutChanged', (event) => {
    syncHeaderControllerHints(event.detail?.brand);
});

//Delegated listener para botones externos
window._lastExternalOpen = window._lastExternalOpen || { url: null, ts: 0 };
document.addEventListener('click', function (e) {
    const joinBtn = e.target.closest('.join-btn');
    if (!joinBtn) return;

    try { e.stopImmediatePropagation(); } catch (err) { /* ignore */ }

    const url = joinBtn.getAttribute('data-url') || 'https://discord.gg/JBB2pTNTqK';
    const now = Date.now();

    if (window._lastExternalOpen.url === url && (now - window._lastExternalOpen.ts) < 1500) {
        return;
    }

    window._lastExternalOpen.url = url;
    window._lastExternalOpen.ts = now;

    try {
        window.api.ejecutar('abrirLink', url);
    } catch (err) {
        console.error('No se pudo ejecutar abrirLink:', err);
    }
}, true);

// Sincronizar hint del mini círculo con el estado del gamepad (igual que las demás leyendas)
const dlMiniHint = document.getElementById('dl-mini-gamepad-hint');
if (dlMiniHint) {
    const updateMiniHintVisibility = () => {
        if (!dlMini || dlMini.style.display === 'none') {
            dlMiniHint.classList.remove('is-visible');
            return;
        }
        // Buscar gamepad-active en cualquier elemento (body o html)
        const isGamepadActive = document.body.classList.contains('gamepad-active') 
                             || document.documentElement.classList.contains('gamepad-active');
        dlMiniHint.classList.toggle('is-visible', isGamepadActive);
        if (isGamepadActive) {
            requestAnimationFrame(() => {
                const rect = dlMini.getBoundingClientRect();
                dlMiniHint.style.left = (rect.right + 6) + 'px';
                dlMiniHint.style.top = (rect.top + rect.height / 2 - 10) + 'px';
                dlMiniHint.style.right = 'auto';
            });
        }
    };

    // Verificar periódicamente mientras el mini esté visible (fallback robusto)
    let miniHintInterval = setInterval(() => {
        if (dlMini.style.display !== 'none') {
            updateMiniHintVisibility();
        }
    }, 300);

    // Actualizar en eventos de gamepad y ratón
    window.addEventListener('gamepadconnected', updateMiniHintVisibility);
    window.addEventListener('gamepaddisconnected', updateMiniHintVisibility);
    document.addEventListener('mousemove', updateMiniHintVisibility);
    document.addEventListener('click', updateMiniHintVisibility);
    document.addEventListener('wheel', updateMiniHintVisibility);
}


document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
        e.preventDefault();
    }
});

//NOTIFICAR AL MAIN PROCESS QUE EL RENDERER ESTÁ LISTO PARA RECIBIR EVENTOS
//(IMPORTANTE PARA EL PROTOCOLO LIGHTNING:// EN LINUX CUANDO LA APP SE LANZA DESDE CERO)
window.api.ejecutarAsync('renderer:ready').catch(() => {});

//MANEJAR GLOBALMENTE EL EVENTO DE FUENTE AÑADIDA DESDE LIGHTNING NEXUS
//(IMPORTANTE: CUANDO LA APP SE LANZA DESDE CERO CON UN ENLACE LIGHTNING://ADD-SOURCE,
//LA PÁGINA DE AJUSTES NO ESTÁ CARGADA, ASÍ QUE ESTE MANEJADOR GLOBAL NAVEGA A ELLA)
window.api.on?.('lightning:source-added', () => {
    const pagina = 'ajustes';
    marcarBotonActivo(pagina);
    navigateTo(`../pages/${pagina}/${pagina}.html`, pagina);
});

//MANEJAR GLOBALMENTE EL ERROR DE FUENTE DESDE LIGHTNING NEXUS
window.api.on?.('lightning:source-error', (payload) => {
    console.error('[Lightning] Error al añadir fuente:', payload?.message || 'Error desconocido');
    const pagina = 'ajustes';
    marcarBotonActivo(pagina);
    navigateTo(`../pages/${pagina}/${pagina}.html`, pagina);
});


