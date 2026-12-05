/**
 * AUTO-UPDATE CHECKER
 * 
 * Comprueba si hay nuevas versiones mediante la API de GitHub Releases y solicita al usuario
 * que descargue e instale la actualización.
 * Compatible con Windows (instalador .exe de Inno Setup) y Linux (.AppImage).
 * Utiliza la misma zona de indicadores visuales que el aviso de desconexión, pero en color verde.
 * Se comporta igual que el indicador de desconexión: no tiene botón para descartarlo, persiste al cambiar de página,
 * se oculta al estar desconectado y vuelve a comprobar el estado al recuperar la conexión.
 */

const GITHUB_API_URL = 'https://api.github.com/repos/LightnigFast/Project-Lightning/releases/latest';

//Build personnalisé (mods, émulateurs, multisource) : le feed GitHub d'origine
//propose une version qui remplacerait app.asar et ferait perdre toutes les mods
//et réglages ajoutés. On coupe donc la mise à jour automatique de ce build.
const CUSTOM_BUILD_NO_AUTOUPDATE = true;

// Asset extensions to look for per platform
const ASSET_EXTENSIONS = {
    win32: '.exe',
    linux: ['.AppImage', '.deb', '.rpm']
};

// Track if we already prompted to avoid spamming
let _updatePrompted = false;
let _updateData = null;
let _connectivityListenerAttached = false;

function getUpdateIndicator() {
    return document.getElementById('update-indicator');
}

function getUpdateText() {
    return document.getElementById('update-text');
}

/**
 * Detect the current platform from the browser's user agent.
 * @returns {'win32' | 'linux' | null}
 */
function detectPlatform() {
    const ua = navigator.userAgent.toLowerCase();
    if (ua.includes('win') || ua.includes('windows')) return 'win32';
    if (ua.includes('linux')) return 'linux';
    return null;
}

/**
 * Eliminar la «v» inicial de una cadena de versión, si está presente..
 * @param {string} version 
 * @returns {string}
 */
function cleanVersion(version) {
    return String(version || '').replace(/^v/i, '');
}

/** 
 * Compara semánticamente dos cadenas de versión.
 * Devuelve 1 si v1 > v2, -1 si v1 < v2 y 0 si son iguales.
 * @param {string} v2 
 * @returns {number}
 */
function compareVersions(v1, v2) {
    const parts1 = String(v1 || '').split('.').map(Number);
    const parts2 = String(v2 || '').split('.').map(Number);
    
    const maxLength = Math.max(parts1.length, parts2.length);
    
    for (let i = 0; i < maxLength; i++) {
        const num1 = parts1[i] || 0;
        const num2 = parts2[i] || 0;
        
        if (num1 > num2) return 1;
        if (num1 < num2) return -1;
    }
    
    return 0;
}

/**
 * Muestra la barra indicadora de actualización verde
 * @param {string} newVersion - La nueva versión está disponible
 * @param {string|Array} downloadData - Cadena de URL (Windows) o matriz de {url, name, ext} (Linux, opción múltiple)
 * @param {string} plataforma - 'win32' o 'linux'.
 */
function showUpdateBanner(newVersion, downloadData, plataforma) {
    const indicator = getUpdateIndicator();
    const text = getUpdateText();
    if (!indicator || !text) return;

    const lang = localStorage.getItem('idioma-preferido') || 'es';
    
    if (plataforma === 'linux' && Array.isArray(downloadData) && downloadData.length > 1) {
        // Linux con múltiples opciones: solo banner, el modal se abre al hacer clic
        const messages = {
            es: `¡Nueva versión ${newVersion} disponible! Haz clic para actualizar.`,
            en: `New version ${newVersion} available! Click to update.`,
            fr: `Nouvelle version ${newVersion} disponible ! Cliquez pour mettre à jour.`,
            de: `Neue Version ${newVersion} verfügbar! Klicken Sie zum Aktualisieren.`,
            pt: `Nova versão ${newVersion} disponível! Clique para atualizar.`,
            ru: `Доступна новая версия ${newVersion}! Нажмите, чтобы обновить.`,
            ar: `يتوفر إصدار جديد ${newVersion}! انقر للتحديث.`
        };
        text.textContent = messages[lang] || messages['es'];
        
        _updateData = { 
            options: downloadData, 
            plataforma, 
            version: newVersion,
            multiple: true 
        };
    } else {
        // Opción única (paquete único para Windows o Linux)
        const url = typeof downloadData === 'string' ? downloadData : downloadData[0]?.url;
        const messages = {
            es: `¡Nueva versión ${newVersion} disponible! Haz clic para actualizar.`,
            en: `New version ${newVersion} available! Click to update.`,
            fr: `Nouvelle version ${newVersion} disponible ! Cliquez pour mettre à jour.`,
            de: `Neue Version ${newVersion} verfügbar! Klicken Sie zum Aktualisieren.`,
            pt: `Nova versão ${newVersion} disponível! Clique para atualizar.`,
            ru: `Доступна новая версия ${newVersion}! Нажмите, чтобы обновить.`,
            ar: `يتوفر إصدار جديد ${newVersion}! انقر للتحديث.`
        };
        text.textContent = messages[lang] || messages['es'];
        
        _updateData = { url, plataforma, version: newVersion, multiple: false };
    }
    
    _updatePrompted = true;
    indicator.classList.add('is-visible');
}

/**
 * Ocultar la barra indicadora de actualizaciones
 */
function hideUpdateBanner() {
    const indicator = getUpdateIndicator();
    if (indicator) {
        indicator.classList.remove('is-visible');
    }
    _updatePrompted = false;
    _updateData = null;
}

/**
 * Función principal: comprueba si hay actualizaciones a través de la API de GitHub Releases.
 * Debe llamarse una vez al iniciar la aplicación.
 */
async function comprobarActualizacionProjectLightning() {
    if (CUSTOM_BUILD_NO_AUTOUPDATE) {
        console.log('[AutoUpdate] Build personnalisé : mise à jour automatique désactivée.');
        return;
    }
    // No volver a comprobar si ya se ha solicitado.
    if (_updatePrompted) return;

    // 1. Obtener la versión local del proceso principal
    let localVersion;
    try {
        localVersion = window.appConfig.getVersion();
    } catch (err) {
        console.warn('[AutoUpdate] No se pudo obtener la versión local:', err);
        return;
    }

    if (!localVersion) {
        console.warn('[AutoUpdate] Versión local vacía.');
        return;
    }

    console.log(`[AutoUpdate] Versión local: ${localVersion}`);

    // 2. Detectar plataforma
    const plataforma = detectPlatform();
    if (!plataforma) {
        console.warn('[AutoUpdate] Plataforma no soportada para actualizaciones.');
        return;
    }

    const targetExtension = ASSET_EXTENSIONS[plataforma];
    if (!targetExtension) {
        console.warn(`[AutoUpdate] Sin extensión de asset definida para: ${plataforma}`);
        return;
    }

    // 3. Revisar la ultima release the gitbub
    let response;
    try {
        response = await fetch(GITHUB_API_URL, {
            method: 'GET',
            headers: {
                'Accept': 'application/vnd.github.v3+json',
                'User-Agent': 'Project-Lightning-UpdateChecker/1.0'
            }
        });
    } catch (err) {
        console.warn('[AutoUpdate] Error de red al consultar GitHub:', err.message);
        return;
    }

    if (!response.ok) {
        console.warn(`[AutoUpdate] GitHub API respondió con HTTP ${response.status}`);
        return;
    }

    let data;
    try {
        data = await response.json();
    } catch (err) {
        console.warn('[AutoUpdate] Error al parsear respuesta JSON:', err.message);
        return;
    }

    if (!data || !data.tag_name) {
        console.warn('[AutoUpdate] Respuesta de API inválida: sin tag_name');
        return;
    }

    // 4. Limpiar y comparar versiones
    const remoteVersion = cleanVersion(data.tag_name);
    const localClean = cleanVersion(localVersion);

    console.log(`[AutoUpdate] Versión remota: ${remoteVersion}`);

    const comparison = compareVersions(remoteVersion, localClean);
    
    if (comparison <= 0) {
        console.log('[AutoUpdate] Ya tienes la última versión o una versión superior.');
        return;
    }

    // 5. Encontrar assets que coincidan con la plataforma actual
    const assets = Array.isArray(data.assets) ? data.assets : [];
    
    let matchingAssets = [];
    
    if (plataforma === 'linux') {
        // Para linux, usar solo el asset .AppImage e ignorar deb o rpm
        const appImageAsset = assets.find(asset => {
            if (!asset || !asset.name) return false;
            return asset.name.toLowerCase().endsWith('.appimage');
        });
        
        if (appImageAsset) {
            matchingAssets = [appImageAsset];
        }
    } else {
        // Para Windows, un solo asset
        const matchingAsset = assets.find(asset => {
            if (!asset || !asset.name) return false;
            return asset.name.toLowerCase().endsWith(targetExtension.toLowerCase());
        });
        
        if (matchingAsset) {
            matchingAssets = [matchingAsset];
        }
    }

    if (matchingAssets.length === 0) {
        console.warn(`[AutoUpdate] No se encontraron assets para ${plataforma} en la release`);
        console.log(`[AutoUpdate] Assets disponibles:`, assets.map(a => a.name));
        return;
    }

    console.log(`[AutoUpdate] Actualización disponible: ${localClean} → ${remoteVersion}`);
    console.log(`[AutoUpdate] Asset seleccionado:`, matchingAssets[0].name);

    // 6. Mostrar el banner verde (Linux ahora siempre tendrá una única opción)
    const downloadUrl = matchingAssets[0].browser_download_url;
    showUpdateBanner(remoteVersion, downloadUrl, plataforma);
}

/**
 * Inicializa el comprobador de actualizaciones: configura los oyentes de eventos y ejecuta la comprobación
 */
// [design] Mise à jour du design publiée sur GitHub (main/design-updater.js) :
// téléchargée et vérifiée en arrière-plan ; le bandeau vert propose de redémarrer tout de suite,
// sinon elle s'installe d'elle-même à la fermeture de l'app.
function brancherMiseAJourDesign() {
    if (!window.api?.on) return;
    const MSG = {
        fr: (v) => `Mise à jour ${v} prête · cliquer pour redémarrer (sinon installée à la fermeture)`,
        en: (v) => `Update ${v} ready · click to restart (otherwise installed when you close the app)`,
        es: (v) => `Actualización ${v} lista · haz clic para reiniciar (si no, se instala al cerrar)`,
        de: (v) => `Update ${v} bereit · klicken zum Neustarten (sonst beim Schließen installiert)`,
        pt: (v) => `Atualização ${v} pronta · clique para reiniciar (ou será instalada ao fechar)`,
        ru: (v) => `Обновление ${v} готово · нажмите для перезапуска (иначе установится при закрытии)`,
        ar: (v) => `التحديث ${v} جاهز · انقر لإعادة التشغيل (وإلا فسيُثبَّت عند الإغلاق)`
    };
    let enCours = false;
    const montrer = (e) => {
        const indicator = getUpdateIndicator();
        const text = getUpdateText();
        if (!indicator || !text || !(e?.pret && e.estado === 'pret')) return;
        const lang = localStorage.getItem('idioma-preferido') || 'en';
        text.textContent = (MSG[lang] || MSG.en)(e.version);
        text.dataset.design = '1';
        indicator.classList.add('is-visible');
    };
    window.api.on('design-update:estado', montrer);
    window.api.ejecutarAsync('design-update:estado').then(montrer).catch(() => {});
    getUpdateText()?.addEventListener('click', async (ev) => {
        if (getUpdateText()?.dataset.design !== '1' || enCours) return;
        ev.stopImmediatePropagation();
        enCours = true;
        getUpdateText().textContent = '…';
        const r = await window.api.ejecutarAsync('design-update:installer').catch(() => null);
        if (!r?.ok) { enCours = false; montrer(await window.api.ejecutarAsync('design-update:estado').catch(() => null)); }
    }, true);
}

function initUpdateChecker() {
    brancherMiseAJourDesign();
    // Configurar el manejador de clics en el texto de actualización para iniciar la descarga
    const updateText = getUpdateText();
    if (updateText) {
        updateText.addEventListener('click', () => {
            if (!_updateData) return;
            
            // Prevenir multiples clics
            if (_updateData.updating) {
                console.log('[AutoUpdate] Actualización en progreso, ignorando clic');
                return;
            }
            
            console.log('[AutoUpdate] Usuario hizo clic para actualizar');
            
            // Marcar como actualizando para preenir multiples clics
            _updateData.updating = true;
            
            // Actualizar la UI para mostrar que se esta actualizando
            const lang = localStorage.getItem('idioma-preferido') || 'es';
            const loadingMessages = {
                es: 'Actualizando...',
                en: 'Updating...',
                fr: 'Mise à jour...',
                de: 'Aktualisiere...',
                pt: 'Atualizando...',
                ru: 'Обновление...',
                ar: 'جارٍ التحديث...'
            };
            updateText.textContent = loadingMessages[lang] || loadingMessages['es'];
            updateText.style.cursor = 'wait';
            
            // Si hay varias opciones (Linux), mostrar el modal de selección
            if (_updateData.multiple && _updateData.options) {
                showUpdateOptionsModal(_updateData.options, _updateData.version);
            } else {
                // Opción única (Windows o Linux con un solo paquete)
                try {
                    window.appConfig.instalarActualizacion({
                        url: _updateData.url,
                        plataforma: _updateData.plataforma
                    });
                } catch (err) {
                    console.error('[AutoUpdate] Error al solicitar la instalación:', err);
                    // Resetear el estado de error
                    _updateData.updating = false;
                    updateText.style.cursor = 'pointer';
                }
            }
        });
    }

    // Escucha los cambios en el estado de la red desde el proceso principal
    if (!_connectivityListenerAttached) {
        _connectivityListenerAttached = true;
        window.api?.on?.('network:status-changed', (payload) => {
            if (payload && typeof payload.online === 'boolean') {
                if (!payload.online) {
                    if (_updatePrompted) {
                        console.log('[AutoUpdate] Sin conexión, ocultando cartel de actualización');
                        hideUpdateBanner();
                    }
                } else {
                    console.log('[AutoUpdate] Conexión restaurada, comprobando actualizaciones...');
                    comprobarActualizacionProjectLightning();
                }
            }
        });
    }

    // Escuchar fallos al lanzar el instalador (el proceso principal NO cierra la app
    // en ese caso), para desbloquear la UI y permitir reintentar.
    window.api?.on?.('update:error', (payload) => {
        console.warn('[AutoUpdate] Error al lanzar el instalador:', payload?.message || '');
        if (_updateData) {
            _updateData.updating = false;
            const updateText = getUpdateText();
            if (updateText) {
                updateText.style.cursor = 'pointer';
                const lang = localStorage.getItem('idioma-preferido') || 'es';
                const messages = {
                    es: `¡Nueva versión ${_updateData.version} disponible! Haz clic para actualizar.`,
                    en: `New version ${_updateData.version} available! Click to update.`,
                    fr: `Nouvelle version ${_updateData.version} disponible ! Cliquez pour mettre à jour.`,
                    de: `Neue Version ${_updateData.version} verfügbar! Klicken Sie zum Aktualisieren.`,
                    pt: `Nova versão ${_updateData.version} disponível! Clique para atualizar.`,
                    ru: `Доступна новая версия ${_updateData.version}! Нажмите, чтобы обновить.`,
                    ar: `يتوفر إصدار جديد ${_updateData.version}! انقر للتحديث.`
                };
                updateText.textContent = messages[lang] || messages['es'];
            }
        }
    });

    // Actualizar el texto al cambiar de idioma (sin borrar los datos)
    document.addEventListener('languageChanged', () => {
        if (_updateData) {
            const snapshot = { ..._updateData };
            hideUpdateBanner();
            showUpdateBanner(
                snapshot.version,
                // Para Linux con múltiples opciones se pasa snapshot.options
                // Para Windows se pasa snapshot.url
                snapshot.multiple ? snapshot.options : snapshot.url,
                snapshot.plataforma
            );
        }
    });

    // Configurar el botón de cancelar en el modal de selección de actualización
    const updateCancelBtn = document.getElementById('update-cancel-btn');
    if (updateCancelBtn) {
        updateCancelBtn.addEventListener('click', () => {
            hideUpdateSelectorModal();
        });
    }

    // Ejecutar el actualizador
    comprobarActualizacionProjectLightning();
}

/**
 * Mostrar ventana modal para seleccionar el paquete de actualización (para Linux con múltiples opciones)
 * Utiliza la ventana modal HTML de index.html con estilo antiestafas
 * @param {Array} options - Array of {url, name, ext}
 * @param {string} version - Version number
 */
function showUpdateOptionsModal(options, version) {
    const modal = document.getElementById('update-selector-overlay');
    if (!modal) {
        console.error('[AutoUpdate] Modal de selección no encontrado');
        return;
    }
    
    const lang = localStorage.getItem('idioma-preferido') || 'es';
    
    // Actualiza el texto del título de la cabecera (conservando la clase .as-label existente)
    const labelEl = modal.querySelector('.as-label');
    if (labelEl) {
        const labelText = {
            es: 'ACTUALIZACIÓN DISPONIBLE',
            en: 'UPDATE AVAILABLE',
            fr: 'MISE À JOUR DISPONIBLE',
            de: 'UPDATE VERFÜGBAR',
            pt: 'ATUALIZAÇÃO DISPONÍVEL',
            ru: 'ДОСТУПНО ОБНОВЛЕНИЕ',
            ar: 'يتوفر تحديث'
        }[lang] || 'UPDATE AVAILABLE';
        labelEl.textContent = labelText;
    }
    
    // Actualiza el texto del subtítulo (conservando la clase .as-title existente)
    const titleEl = modal.querySelector('.as-title');
    if (titleEl) {
        const subtitle = {
            es: `Se ha detectado que estás en Linux. Selecciona el paquete que deseas instalar:`,
            en: `You're on Linux. Select the package you want to install:`,
            fr: `Linux a été détecté. Sélectionnez le package que vous souhaitez installer :`,
            de: `Linux wurde erkannt. Wählen Sie das Paket aus, das Sie installieren möchten:`,
            pt: `Linux foi detectado. Selecione o pacote que deseja instalar:`,
            ru: `Обнаружена система Linux. Выберите пакет для установки:`,
            ar: `تم اكتشاف نظام Linux. اختر الحزمة التي تريد تثبيتها:`
        }[lang] || `You're on Linux. Select the package you want to install:`;
        titleEl.textContent = subtitle;
    }
    
    // Actualiza la información de la versión
    const versionInfo = document.getElementById('update-version-info');
    if (versionInfo) {
        const versionText = {
            es: `Versión ${version} disponible`,
            en: `Version ${version} available`,
            fr: `Version ${version} disponible`,
            de: `Version ${version} verfügbar`,
            pt: `Versão ${version} disponível`,
            ru: `Доступна версия ${version}`,
            ar: `الإصدار ${version} متاح`
        }[lang] || `Version ${version} available`;
        versionInfo.textContent = versionText;
    }
    
    // Borrar y rellenar la lista de paquetes
    const packagesList = document.getElementById('update-packages-list');
    if (packagesList) {
        packagesList.innerHTML = '';
        
        options.forEach(option => {
            const ext = option.ext.toUpperCase();
            const button = document.createElement('button');
            button.className = 'as-btn as-btn--primary';
            button.style.width = '100%';
            button.style.marginBottom = '8px';
            
            const packageLabels = {
                es: `Paquete ${ext}`,
                en: `${ext} package`,
                fr: `Package ${ext}`,
                de: `${ext}-Paket`,
                pt: `Pacote ${ext}`,
                ru: `Пакет ${ext}`,
                ar: `حزمة ${ext}`
            };
            const label = packageLabels[lang] || packageLabels.en;
            
            button.textContent = label;
            button.dataset.url = option.url;
            button.dataset.ext = option.ext;
            
            button.addEventListener('click', () => {
                console.log(`[AutoUpdate] Usuario seleccionó: ${option.name}`);
                hideUpdateSelectorModal();
                
                // Deshabilitar todos los botones del modal
                const allButtons = packagesList.querySelectorAll('button');
                allButtons.forEach(btn => {
                    btn.disabled = true;
                    btn.style.opacity = '0.5';
                    btn.style.cursor = 'not-allowed';
                });
                
                try {
                    window.appConfig.instalarActualizacion({
                        url: option.url,
                        plataforma: 'linux',
                        ext: option.ext
                    });
                } catch (err) {
                    console.error('[AutoUpdate] Error al solicitar la instalación:', err);
                    // Volver a habilitar los botones en caso de error
                    allButtons.forEach(btn => {
                        btn.disabled = false;
                        btn.style.opacity = '1';
                        btn.style.cursor = 'pointer';
                    });
                }
            });
            
            button.addEventListener('mouseenter', () => {
                button.style.background = 'var(--color-principal, #ff6600)';
                button.style.color = '#fff';
            });
            
            button.addEventListener('mouseleave', () => {
                button.style.background = '#fff';
                button.style.color = '#0a0a0f';
            });
            
            packagesList.appendChild(button);
        });
    }
    
    // Mostrar modal
    modal.style.display = 'flex';
}

/**
 * Ocultar el modal del selector de actualizaciones
 */
function hideUpdateSelectorModal() {
    const modal = document.getElementById('update-selector-overlay');
    if (modal) {
        modal.style.display = 'none';
    }
}

// Esportar para usar en main-window.js
export { comprobarActualizacionProjectLightning, initUpdateChecker };
