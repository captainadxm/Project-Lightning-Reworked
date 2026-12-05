/**
 * OFFLINE MODE MANAGER
 * 
 * Monitoriza la conectividad de red a través del proceso principal (IPC) y desactiva
 * los botones de navegación que solo funcionan con conexión cuando el usuario está sin conexión.
 * Muestra un indicador visual debajo del encabezado.
 */

import { t } from './i18n.js';

const OFFLINE_BUTTONS = ['nexus', 'instant-gaming', 'lightningtools', 'bypass', 'online-fix'];

let isOffline = false;

function getOfflineIndicator() {
    return document.getElementById('offline-indicator');
}

function getOfflineIcon() {
    return document.getElementById('offline-icon');
}

function getOfflineText() {
    return document.getElementById('offline-text');
}

function updateOfflineUI(offline) {
    isOffline = offline;
    const indicator = getOfflineIndicator();
    const icon = getOfflineIcon();
    const text = getOfflineText();

    if (!indicator) return;

    // Mostrar u ocultar el indicador de modo sin conexión
    indicator.classList.toggle('is-offline', offline);

    // Animacion del icono de update
    if (icon) {
        icon.classList.toggle('is-offline', offline);
    }

    // Message hors ligne : la langue active vient du fichier de traduction.
    if (text) text.textContent = t('offline.sinConexion');

    // Habilitar deshabilitar botones
    document.querySelectorAll('.btn-nav').forEach(boton => {
        const i18nKey = boton.getAttribute('data-i18n');
        const nombrePagina = i18nKey?.split('.')[1];

        if (offline && OFFLINE_BUTTONS.includes(nombrePagina)) {
            boton.classList.add('btn-nav--offline');
            boton.disabled = true;
            boton.title = t('offline.requiereConexion');
        } else {
            boton.classList.remove('btn-nav--offline');
            boton.disabled = false;
            boton.title = '';
        }
    });

    // Disparar un evento para que las páginas puedan reaccionar
    document.dispatchEvent(new CustomEvent('offlineStateChanged', {
        detail: { isOffline: offline }
    }));
}

async function checkConnectivity() {
    try {
        const online = await window.api?.ejecutarAsync?.('network:check');
        if (typeof online === 'boolean' && online !== !isOffline) {
            updateOfflineUI(!online);
        }
    } catch (err) {
        console.warn('[Offline] Error checking connectivity:', err);
    }
}

function updateOfflineText() {
    const text = getOfflineText();
    if (!text || !isOffline) return;
    text.textContent = t('offline.sinConexion');
}

function initOfflineManager() {
    // Verificación inicial mediante IPC
    checkConnectivity();

    // Detecta cambios de idioma para actualizar el texto sin conexión
    document.addEventListener('languageChanged', () => {
        updateOfflineText();
        // Actualiza también los títulos de los botones
        document.querySelectorAll('.btn-nav--offline').forEach(boton => {
            boton.title = t('offline.requiereConexion');
        });
    });

    //Escuchar los cambios de estado de la red desde el proceso principal
    window.api?.on?.('network:status-changed', (payload) => {
        if (payload && typeof payload.online === 'boolean') {
            console.log(`[Offline] Network status changed: ${payload.online ? 'online' : 'offline'}`);
            updateOfflineUI(!payload.online);
            if (payload.online) {
                window.api?.ejecutarAsync?.('biblioteca:refreshStaleFuentesCache').catch(err => {
                    console.warn('[Offline] No se pudo actualizar la caché de fuentes:', err);
                });
            }
        }
    });

    //Escucha también los eventos de conexión/desconexión del navegador como alternativa
    window.addEventListener('online', () => {
        console.log('[Offline] Browser online event');
        checkConnectivity();
    });

    window.addEventListener('offline', () => {
        console.log('[Offline] Browser offline event');
        updateOfflineUI(true);
    });

    //Iniciar la monitorización desde el proceso principal
    window.api?.ejecutarAsync?.('network:start-monitoring').catch(err => {
        console.warn('[Offline] Could not start network monitoring:', err);
    });

    //Verificación periódica como medida de respaldo
    setInterval(checkConnectivity, 15000);
}

//Exportar para su uso en otros módulos
window.offlineManager = {
    init: initOfflineManager,
    isOffline: () => isOffline,
    updateUI: updateOfflineUI,
    check: checkConnectivity
};

export { initOfflineManager, isOffline };