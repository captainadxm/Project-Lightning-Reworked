import { cambiarIdioma, t } from '../../scripts/i18n.js';
import { controllerLayout } from '../../scripts/controllerLayout.js';
import { gamepadManager } from '../../scripts/gamepad.js';
import { initMappingUI } from '../../scripts/gamepad-mapping-ui.js'; // [rework]
import {
  clearIGDBCredentials,
  getStoredIGDBCredentials,
  hasStoredIGDBCredentials,
  saveIGDBCredentials,
  testIGDBCredentials,
  IGDB_DOCS_URL
} from '../../scripts/igdb.js';

function getIGDBCopy() {
  const prefix = 'ajustes.nexus';
  return {
    title: t(`${prefix}.title`),
    subtitle: t(`${prefix}.subtitle`),
    cardTitle: t(`${prefix}.cardTitle`),
    cardHint: t(`${prefix}.cardHint`),
    guideTitle: t(`${prefix}.guideTitle`),
    guideText: t(`${prefix}.guideText`),
    guideLink: t(`${prefix}.guideLink`),
    clientId: t(`${prefix}.clientId`),
    clientSecret: t(`${prefix}.clientSecret`),
    clientIdPlaceholder: t(`${prefix}.clientIdPlaceholder`),
    clientSecretPlaceholder: t(`${prefix}.clientSecretPlaceholder`),
    disconnected: t(`${prefix}.disconnected`),
    connected: t(`${prefix}.connected`),
    warning: t(`${prefix}.warning`),
    verifying: t(`${prefix}.verifying`),
    save: t(`${prefix}.save`),
    clear: t(`${prefix}.clear`),
    okMessage: t(`${prefix}.okMessage`),
    emptyMessage: t(`${prefix}.emptyMessage`),
    missingFields: t(`${prefix}.missingFields`),
    checking: t(`${prefix}.checking`),
    saved: t(`${prefix}.saved`),
    error: t(`${prefix}.error`),
    confirmClear: t(`${prefix}.confirmClear`),
    confirmTitle: t(`${prefix}.confirmTitle`),
    confirmButton: t(`${prefix}.confirmButton`),
    cancelButton: t(`${prefix}.cancelButton`),
    cleared: t(`${prefix}.cleared`)
  };
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function initAjustesPage() {
  const navItems = document.querySelectorAll('.nav-item');
  const sections = document.querySelectorAll('.settings-section');
  const controllerRadios = document.querySelectorAll('input[name="mando"]');
  const controllerOptions = document.querySelectorAll('.icon-option');
  const controllerPreview = document.querySelector('.button-legend');

  if (!navItems.length || !sections.length) {
    console.warn('Ajustes: no se encontraron elementos de navegación o secciones.');
    return;
  }

  const lang = (window.getMainWindowLanguage && window.getMainWindowLanguage()) || localStorage.getItem('idioma-preferido') || 'es';
  await cambiarIdioma(lang).catch(() => {});
  initGithubTools();
  try { initMappingUI(gamepadManager); } catch (e) { console.warn('Ajustes: configuration des touches indisponible', e); } // [rework]

  //DETECTAR PLATAFORMA Y DESHABILITAR LIGHTNINGTOOLS EN LINUX
  (async () => {
    try {
      const platform = await window.api.ejecutarAsync('app:getPlatform');
      if (platform === 'linux') {
        //DESHABILITAR EL BOTÓN DE NAVEGACIÓN DE LIGHTNINGTOOLS EN EL MENÚ LATERAL
        const ltNavItem = document.querySelector('.nav-item[data-target="menu-lightningtools"]');
        if (ltNavItem) {
          ltNavItem.classList.add('nav-item--disabled');
          ltNavItem.style.opacity = '0.4';
          ltNavItem.style.pointerEvents = 'none';
          ltNavItem.style.cursor = 'not-allowed';
          ltNavItem.title = 'LightningTools solo está disponible en Windows';
        }
        
        //DESHABILITAR TODAS LAS CARDS DENTRO DE LA SECCIÓN LIGHTNINGTOOLS
        const ltSection = document.getElementById('menu-lightningtools');
        if (ltSection) {
          ltSection.querySelectorAll('button, input, .btn-action-primary, .btn-action-secondary, .btn-action-danger').forEach(el => {
            el.disabled = true;
            el.style.opacity = '0.4';
            el.style.pointerEvents = 'none';
            el.title = 'LightningTools solo está disponible en Windows';
          });
          //PONER TODA LA SECCIÓN CON OPACIDAD REDUCIDA
          ltSection.style.opacity = '0.6';
        }
      }
    } catch (err) {
      console.warn('No se pudo detectar la plataforma:', err);
    }
  })();

  //NAVEGACIÓN POR CLIC: ALTERNA SECCIONES MOSTRANDO SOLO LA SELECCIONADA
  function activateSection(targetId, clickedItem) {
    navItems.forEach(nav => nav.classList.remove('active'));
    if (clickedItem) clickedItem.classList.add('active');

    sections.forEach(section => section.classList.remove('active'));
    const targetSection = document.getElementById(targetId);
    if (targetSection) targetSection.classList.add('active');

    //ACTUALIZAR ELEMENTOS NAVEGABLES DEL MANDO Y RESTABLECER FOCO
    setTimeout(() => {
      gamepadManager.updateNavigableElements();
      
      //SI HAY UN MANDO CONECTADO, ENFOCAR EL ELEMENTO CLICKEADO DEL MENÚ LATERAL
      if (gamepadManager.gamepadIndex !== null && gamepadManager.navigableElements.length > 0) {
        gamepadManager.showGamepadCursor(true);
        //ENFOCAR EL ELEMENTO DEL MENÚ QUE SE ACABA DE PULSAR
        const targetNavItem = clickedItem || gamepadManager.navigableElements.find(el => el.classList.contains('nav-item'));
        gamepadManager.setFocus(targetNavItem || gamepadManager.navigableElements[0]);
      }
    }, 100);
  }

  navItems.forEach(item => {
    item.addEventListener('click', () => {
      const targetId = item.getAttribute('data-target');
      if (!targetId) return;
      activateSection(targetId, item);
    });
  });

  const firstActive = document.querySelector('.nav-item.active');
  if (firstActive) {
    const t = firstActive.getAttribute('data-target');
    if (t) activateSection(t, firstActive);
  } else if (navItems[0]) {
    const t = navItems[0].getAttribute('data-target');
    if (t) activateSection(t, navItems[0]);
  }

  const nexusSection = document.getElementById('menu-nexus');
  const nexusCard = nexusSection?.querySelector('.card-vertical-layout') || null;
  const nexusInputGroup = nexusSection?.querySelector('.input-group') || null;
  const nexusInputs = nexusSection?.querySelectorAll('.input-field input') || [];
  const nexusClientIdInput = nexusInputs[0] || null;
  const nexusClientSecretInput = nexusInputs[1] || null;
  const nexusStatus = nexusSection?.querySelector('.connection-status') || null;
  const nexusStatusText = nexusStatus?.querySelector('.status-text') || null;
  const nexusStatusDot = nexusStatus?.querySelector('.status-dot') || null;
  const sourcesList = document.getElementById('settings-sources-list');
  const sourcesCount = document.getElementById('sources-count');
  const sourcesState = document.getElementById('sources-state');
  const refreshSourcesBtn = document.getElementById('refresh-sources');
  const openNexusBtn = document.getElementById('open-nexus-web');

  if (nexusClientIdInput && !nexusClientIdInput.id) nexusClientIdInput.id = 'igdb-client-id';
  if (nexusClientSecretInput && !nexusClientSecretInput.id) nexusClientSecretInput.id = 'igdb-client-secret';

  const nexusFeedback = document.createElement('p');
  nexusFeedback.id = 'igdb-connection-feedback';
  nexusFeedback.className = 'connection-feedback';
  nexusFeedback.setAttribute('aria-live', 'polite');
  nexusFeedback.style.minHeight = '18px';
  nexusFeedback.style.fontSize = '12.5px';
  nexusFeedback.style.lineHeight = '1.4';
  nexusFeedback.style.color = 'var(--text-muted)';
  nexusFeedback.style.marginTop = '2px';

  const nexusActionsRow = document.createElement('div');
  nexusActionsRow.className = 'igdb-actions-row';
  nexusActionsRow.style.display = 'flex';
  nexusActionsRow.style.flexWrap = 'wrap';
  nexusActionsRow.style.gap = '10px';

  const nexusSaveBtn = document.createElement('button');
  nexusSaveBtn.id = 'igdb-save-btn';
  nexusSaveBtn.type = 'button';
  nexusSaveBtn.className = 'btn-action-primary';

  const nexusClearBtn = document.createElement('button');
  nexusClearBtn.id = 'igdb-clear-btn';
  nexusClearBtn.type = 'button';
  nexusClearBtn.className = 'btn-action-secondary';

  const nexusGuide = document.createElement('div');
  nexusGuide.className = 'igdb-guide-box';
  nexusGuide.innerHTML = `
    <div class="igdb-guide-title"></div>
    <p class="igdb-guide-text"></p>
    <a class="igdb-doc-link" href="${IGDB_DOCS_URL}" target="_blank" rel="noreferrer"></a>
  `;
  nexusGuide.style.display = 'flex';
  nexusGuide.style.flexDirection = 'column';
  nexusGuide.style.gap = '8px';
  nexusGuide.style.padding = '16px';
  nexusGuide.style.borderRadius = '10px';
  nexusGuide.style.background = 'linear-gradient(180deg, rgba(255, 255, 255, 0.04), rgba(255, 255, 255, 0.015)), rgba(0, 0, 0, 0.18)';
  nexusGuide.style.border = '1px solid rgba(255, 255, 255, 0.06)';

  const guideTitle = nexusGuide.querySelector('.igdb-guide-title');
  const guideText = nexusGuide.querySelector('.igdb-guide-text');
  const guideLink = nexusGuide.querySelector('.igdb-doc-link');

  if (guideTitle) {
    guideTitle.style.fontSize = '12px';
    guideTitle.style.fontWeight = '700';
    guideTitle.style.textTransform = 'uppercase';
    guideTitle.style.letterSpacing = '0.04em';
  }

  if (guideText) {
    guideText.style.fontSize = '12.8px';
    guideText.style.lineHeight = '1.5';
    guideText.style.color = 'var(--text-muted)';
  }

  if (guideLink) {
    guideLink.style.width = 'fit-content';
    guideLink.style.fontSize = '12.5px';
    guideLink.style.fontWeight = '600';
    guideLink.style.color = 'var(--accent)';
    guideLink.style.textDecoration = 'none';
  }

  if (nexusCard && nexusInputGroup && !nexusSection?.querySelector('.igdb-guide-box')) {
    nexusCard.insertBefore(nexusGuide, nexusInputGroup);
  }

  if (nexusStatus && !nexusSection?.querySelector('#igdb-connection-feedback')) {
    nexusStatus.insertAdjacentElement('afterend', nexusFeedback);
    nexusFeedback.insertAdjacentElement('afterend', nexusActionsRow);
  }

  if (!nexusActionsRow.contains(nexusSaveBtn)) nexusActionsRow.appendChild(nexusSaveBtn);
  if (!nexusActionsRow.contains(nexusClearBtn)) nexusActionsRow.appendChild(nexusClearBtn);

  const setNexusMessage = (message = '', kind = 'idle') => {
    if (!nexusFeedback) return;
    nexusFeedback.textContent = message;
    nexusFeedback.dataset.state = kind;
    nexusFeedback.style.color =
      kind === 'success' ? '#10b981' :
      kind === 'error' ? 'var(--danger)' :
      kind === 'loading' ? 'var(--accent)' :
      'var(--text-muted)';
  };

  const setNexusStatus = (kind, text) => {
    if (!nexusStatus) return;
    nexusStatus.classList.remove('connected', 'disconnected', 'warning');
    nexusStatus.classList.add(kind);
    if (nexusStatusText) nexusStatusText.textContent = text;
    if (nexusStatusDot) {
      nexusStatusDot.style.background =
        kind === 'connected' ? '#10b981' :
        kind === 'warning' ? '#f59e0b' :
        'var(--text-dark)';
    }
  };

  const showConfirmDialog = (title, message, confirmText, cancelText, onConfirm) => {
    const existing = document.getElementById('ajustes-confirm-overlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'ajustes-confirm-overlay';
    overlay.style.position = 'fixed';
    overlay.style.inset = '0';
    overlay.style.zIndex = '9999';
    overlay.style.background = 'rgba(0, 0, 0, 0.55)';
    overlay.style.display = 'flex';
    overlay.style.alignItems = 'center';
    overlay.style.justifyContent = 'center';
    overlay.style.padding = '20px';

    overlay.innerHTML = `
      <style>
        #ajustes-confirm-overlay .confirm-dialog {
          background: rgba(10, 10, 10, 0.96);
          border: 1px solid var(--border-separator);
          border-radius: 18px;
          box-shadow: 0 32px 80px rgba(0,0,0,.35);
          max-width: 520px;
          width: 100%;
          padding: 24px;
          color: var(--color-texto-primary);
          backdrop-filter: blur(12px);
        }
        #ajustes-confirm-overlay .confirm-dialog-header {
          display:flex;
          align-items:center;
          gap:12px;
          margin-bottom:18px;
        }
        #ajustes-confirm-overlay .confirm-dialog-avatar {
          width:42px;
          height:42px;
          border-radius:50%;
          background: rgba(var(--color-principal-rgb), .16);
          display:flex;
          align-items:center;
          justify-content:center;
        }
        #ajustes-confirm-overlay .confirm-dialog-title {
          margin:0;
          font-size:1.15rem;
          font-weight:700;
        }
        #ajustes-confirm-overlay .confirm-dialog-body {
          margin:0 0 24px;
          line-height:1.7;
          color: var(--color-texto-muted);
        }
        #ajustes-confirm-overlay .confirm-dialog-actions {
          display:flex;
          justify-content:flex-end;
          gap:10px;
          flex-wrap:wrap;
        }
        #ajustes-confirm-overlay .confirm-dialog-btn {
          min-width:120px;
          padding:12px 18px;
          border-radius:999px;
          font-weight:700;
          transition: transform .15s ease, filter .15s ease, box-shadow .15s ease;
          cursor:pointer;
        }
        #ajustes-confirm-overlay .confirm-dialog-btn:hover {
          transform: translateY(-1px);
          filter: brightness(1.08);
        }
        #ajustes-confirm-overlay .confirm-dialog-cancel {
          border:1px solid rgba(var(--color-principal-rgb),0.18);
          background: rgba(255,255,255,0.04);
          color: var(--color-texto-primary);
        }
        #ajustes-confirm-overlay .confirm-dialog-accept {
          border:0;
          background: linear-gradient(135deg, var(--color-principal), rgba(var(--color-principal-rgb),0.85));
          color: #ffffff !important;
          text-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
          box-shadow: 0 14px 24px rgba(var(--color-principal-rgb), 0.18);
        }
      </style>
      <div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-dialog-title">
        <div class="confirm-dialog-header">
          <div class="confirm-dialog-avatar">
            <span style="font-size:1.2rem;">⚠️</span>
          </div>
          <div>
            <h3 id="confirm-dialog-title" class="confirm-dialog-title">${title}</h3>
          </div>
        </div>
        <p class="confirm-dialog-body">${message}</p>
        <div class="confirm-dialog-actions">
          <button id="ajustes-confirm-cancel" type="button" class="confirm-dialog-btn confirm-dialog-cancel">${cancelText}</button>
          <button id="ajustes-confirm-accept" type="button" class="confirm-dialog-btn confirm-dialog-accept">${confirmText}</button>
        </div>
      </div>
    `;

    const closeDialog = () => {
      overlay.remove();
      document.removeEventListener('keydown', onKeyDown);
    };

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        closeDialog();
      }
    };

    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closeDialog();
    });

    overlay.querySelector('#ajustes-confirm-cancel')?.addEventListener('click', closeDialog);
    overlay.querySelector('#ajustes-confirm-accept')?.addEventListener('click', () => {
      closeDialog();
      onConfirm();
    });

    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKeyDown);
    const acceptBtn = overlay.querySelector('#ajustes-confirm-accept');
    if (acceptBtn) {
      acceptBtn.style.color = '#ffffff';
    }
    overlay.querySelector('#ajustes-confirm-accept')?.focus();
  };

  const refreshNexusCopy = () => {
    const copy = getIGDBCopy();
    const labelNodes = nexusSection?.querySelectorAll('.input-field span') || [];
    const clientIdLabel = labelNodes[0] || null;
    const clientSecretLabel = labelNodes[1] || null;

    if (guideTitle) guideTitle.textContent = copy.guideTitle;
    if (guideText) guideText.textContent = copy.guideText;
    if (guideLink) guideLink.textContent = copy.guideLink;
    if (nexusStatusText) {
      const hasCredentials = hasStoredIGDBCredentials();
      nexusStatusText.textContent = hasCredentials
        ? copy.connected
        : copy.disconnected;
    }
    if (clientIdLabel) clientIdLabel.textContent = copy.clientId;
    if (clientSecretLabel) clientSecretLabel.textContent = copy.clientSecret;
    if (nexusSaveBtn) nexusSaveBtn.textContent = copy.save;
    if (nexusClearBtn) nexusClearBtn.textContent = copy.clear;
    if (nexusClientIdInput) nexusClientIdInput.placeholder = copy.clientIdPlaceholder;
    if (nexusClientSecretInput) nexusClientSecretInput.placeholder = copy.clientSecretPlaceholder;
  };

  const syncNexusFormFromStorage = () => {
    const copy = getIGDBCopy();
    const credentials = getStoredIGDBCredentials();
    if (nexusClientIdInput) nexusClientIdInput.value = credentials?.clientId || '';
    if (nexusClientSecretInput) nexusClientSecretInput.value = credentials?.clientSecret || '';

    if (credentials) {
      setNexusStatus('connected', copy.connected);
      setNexusMessage(copy.okMessage, 'success');
    } else {
      setNexusStatus('disconnected', copy.disconnected);
      setNexusMessage(t('ajustes.nexus.emptyMessage'), 'idle');
    }
  };

  const setNexusBusy = (isBusy) => {
    if (nexusSaveBtn) nexusSaveBtn.disabled = isBusy;
    if (nexusClearBtn) nexusClearBtn.disabled = isBusy;
  };

  const setSourcesStatus = (message = '', kind = 'idle') => {
    if (sourcesState) {
      sourcesState.textContent = message;
      sourcesState.dataset.state = kind;
    }
    if (sourcesCount) {
      sourcesCount.dataset.state = kind;
    }
  };

  //REFRESCAR TEXTOS DINÁMICOS DE LA SECCIÓN GENERAL AL CAMBIAR IDIOMA
  function refreshGeneralDynamicTexts() {
    const generalSection = document.getElementById('menu-general');
    if (!generalSection) return;
    
    const titleEl = generalSection.querySelector('.section-title[data-i18n="ajustes.general.titulo"]');
    const subtitleEl = generalSection.querySelector('.section-subtitle[data-i18n="ajustes.general.subtitulo"]');
    const idiomaLabel = generalSection.querySelector('.setting-label[data-i18n="ajustes.general.idioma"]');
    const iconoLabel = generalSection.querySelector('.setting-label[data-i18n="ajustes.general.iconografia"]');
    const iconoHint = generalSection.querySelector('.setting-hint[data-i18n="ajustes.general.iconografiaHint"]');
    
    if (titleEl) titleEl.textContent = t('ajustes.general.titulo');
    if (subtitleEl) subtitleEl.textContent = t('ajustes.general.subtitulo');
    if (idiomaLabel) idiomaLabel.textContent = t('ajustes.general.idioma');
    if (iconoLabel) iconoLabel.textContent = t('ajustes.general.iconografia');
    if (iconoHint) iconoHint.textContent = t('ajustes.general.iconografiaHint');
  }

  //REFRESCAR TEXTOS DINÁMICOS DE LA SECCIÓN FUENTES AL CAMBIAR IDIOMA
  function refreshFuentesDynamicTexts() {
    const fuentesSection = document.getElementById('menu-fuentes');
    if (!fuentesSection) return;
    
    const titleEl = fuentesSection.querySelector('.section-title[data-i18n="ajustes.fuentes.titulo"]');
    const subtitleEl = fuentesSection.querySelector('.section-subtitle[data-i18n="ajustes.fuentes.subtitulo"]');
    const servidoresLabel = fuentesSection.querySelector('.setting-label[data-i18n="ajustes.fuentes.servidores"]');
    const servidoresHint = fuentesSection.querySelector('.setting-hint[data-i18n="ajustes.fuentes.servidoresHint"]');
    const abrirBtn = document.getElementById('open-nexus-web');
    const actualizarBtn = document.getElementById('refresh-sources');
    
    if (titleEl) titleEl.textContent = t('ajustes.fuentes.titulo');
    if (subtitleEl) subtitleEl.textContent = t('ajustes.fuentes.subtitulo');
    if (servidoresLabel) servidoresLabel.textContent = t('ajustes.fuentes.servidores');
    if (servidoresHint) servidoresHint.textContent = t('ajustes.fuentes.servidoresHint');
    if (abrirBtn) abrirBtn.textContent = t('ajustes.fuentes.abrirNexus');
    if (actualizarBtn) actualizarBtn.textContent = t('ajustes.fuentes.actualizar');
  }

  //REFRESCAR TEXTOS DINÁMICOS DE LA SECCIÓN BIBLIOTECA AL CAMBIAR IDIOMA
  function refreshBibliotecaDynamicTexts() {
    //Re-renderizar las fuentes para que todos los textos usen el nuevo idioma
    loadSettingsSources();
  }

  //REFRESCAR FEEDBACK DE STEAM AL CAMBIAR IDIOMA
  function refreshSteamFeedback() {
    if (currentSteamFeedbackKey && steamPathFeedback) {
      steamPathFeedback.textContent = t(currentSteamFeedbackKey);
    }
  }

  const renderSettingsSources = (sources = []) => {
    if (!sourcesList) return;
    sourcesList.innerHTML = '';

    if (!sources.length) {
      sourcesList.innerHTML = `
      <div class="source-row source-row--local">
        <div class="source-row-meta">
          <span class="source-row-name">${t('ajustes.fuentes.sinFuentes')}</span>
          <span class="source-row-id">${t('ajustes.fuentes.sinFuentesHint')}</span>
          </div>
        </div>
      `;
      if (sourcesCount) sourcesCount.textContent = t('ajustes.fuentes.contadorCero');
      setSourcesStatus(t('ajustes.fuentes.esperando'), 'idle');
      return;
    }

    if (sourcesCount) {
      const singular = t('ajustes.biblioteca.fuente-activa');
      const plural = t('ajustes.biblioteca.fuentes-activas');
      sourcesCount.textContent = `${sources.length} ${sources.length === 1 ? singular : plural} `;
    }
    setSourcesStatus(t('ajustes.fuentes.fuentesCargadas'), 'success');

    sourcesList.innerHTML = sources.map((source) => `
      <div class="source-row source-row--local" data-source-id="${escapeHtml(source.id)}">
        <div class="source-row-meta">
          <span class="source-row-name">${escapeHtml(source.nombre || t('ajustes.fuentes.fuenteSinNombre'))}</span>
        </div>
        <button type="button" class="btn-remove" data-remove-source="${escapeHtml(source.id)}" title="${t('ajustes.fuentes.eliminarFuente')}">✕</button>
      </div>
    `).join('');

    sourcesList.querySelectorAll('[data-remove-source]').forEach((button) => {
      button.addEventListener('click', async () => {
        const sourceId = button.getAttribute('data-remove-source');
        if (!sourceId) return;
        button.disabled = true;
        try {
          await window.api.ejecutarAsync('biblioteca:removeFuente', sourceId);
          await loadSettingsSources();
        } catch (err) {
          console.error('Ajustes: no se pudo eliminar la fuente:', err);
          button.disabled = false;
        }
      });
    });
  };

  const loadSettingsSources = async () => {
    if (!sourcesList) return;
    setSourcesStatus(t('ajustes.fuentes.cargando'), 'loading');
    const sources = await window.api.ejecutarAsync('biblioteca:getFuentes').catch((err) => {
      console.error('Ajustes: no se pudieron leer las fuentes:', err);
      setSourcesStatus(t('ajustes.fuentes.errorCarga'), 'error');
      if (sourcesCount) sourcesCount.textContent = t('ajustes.fuentes.contadorCero');
      return [];
    });
    renderSettingsSources(Array.isArray(sources) ? sources : []);
  };

  const refreshNexusTextsAndState = () => {
    refreshNexusCopy();
    syncNexusFormFromStorage();
    //FORZAR ACTUALIZACIÓN DEL SUBTÍTULO DE NEXUS (DATA-I18N) DESPUÉS DE CAMBIAR IDIOMA
    const nexusSubtitle = nexusSection?.querySelector('.section-subtitle[data-i18n="ajustes.nexus.subtitle"]');
    if (nexusSubtitle) {
      nexusSubtitle.textContent = t('ajustes.nexus.subtitle');
    }
  };

  refreshNexusTextsAndState();
  loadSettingsSources();

  refreshSourcesBtn?.addEventListener('click', () => {
    loadSettingsSources();
  });

  openNexusBtn?.addEventListener('click', async () => {
    try {
      await window.api.ejecutarAsync('app:openExternal', 'https://nexus-links-webpage.vercel.app/');
    } catch (err) {
      console.error('Ajustes: no se pudo abrir Nexus Web:', err);
    }
  });


  //LOGICA PARA EL BOTON DE INSTALAR LIGHTNINGTOOLS
  const installLightningBtn = document.getElementById('install-lightning-btn');
  const steamPathInput = document.getElementById('steam-path-input');
  const steamPathBrowse = document.getElementById('steam-path-browse');
  const steamPathSave = document.getElementById('steam-path-save');
  const steamPathFeedback = document.getElementById('steam-path-feedback');
  const STEAM_PATH_STORAGE_KEY = 'lightningtools-steam-path';
  const MANIFESTS_STORAGE_KEY = 'lightningtools-include-manifests';
  const manifestsToggle = document.getElementById('lightningtools-manifests-toggle');

  if (manifestsToggle) {
    manifestsToggle.checked = localStorage.getItem(MANIFESTS_STORAGE_KEY) !== 'false';
    manifestsToggle.addEventListener('change', () => {
      localStorage.setItem(MANIFESTS_STORAGE_KEY, String(manifestsToggle.checked));
    });
  }

  let steamPathValid = false;
  let currentSteamFeedbackKey = '';

  function saveSteamPath(path) {
    const trimmed = String(path || '').trim();
    if (trimmed) {
      localStorage.setItem(STEAM_PATH_STORAGE_KEY, trimmed);
    } else {
      localStorage.removeItem(STEAM_PATH_STORAGE_KEY);
    }
  }

  function loadSteamPath() {
    return localStorage.getItem(STEAM_PATH_STORAGE_KEY) || '';
  }

  function setSteamFeedback(messageKey, isError = false) {
    if (!steamPathFeedback) return;
    currentSteamFeedbackKey = messageKey;
    steamPathFeedback.textContent = t(messageKey);
    steamPathFeedback.style.color = isError ? 'var(--danger)' : '#10b981';
  }

  function setLightningBtnState(state, label) {
    if (!installLightningBtn) return;
    installLightningBtn.dataset.state = state;
    installLightningBtn.classList.remove('btn-loading', 'btn-installed', 'btn-error');
    installLightningBtn.disabled = false;

    if (state === 'disabled') {
      installLightningBtn.disabled = true;
      installLightningBtn.textContent = label || t('ajustes.lightningtools.instalar');
    } else if (state === 'loading') {
      installLightningBtn.classList.add('btn-loading');
      installLightningBtn.textContent = label || t('ajustes.lightningtools.descargando');
    } else if (state === 'extracting') {
      installLightningBtn.classList.add('btn-loading');
      installLightningBtn.textContent = label || t('ajustes.lightningtools.extrayendo');
    } else if (state === 'installed') {
      installLightningBtn.classList.add('btn-installed');
      installLightningBtn.textContent = label || t('ajustes.lightningtools.instalado');
    } else if (state === 'error') {
      installLightningBtn.classList.add('btn-error');
      installLightningBtn.textContent = label || t('ajustes.lightningtools.error');
    } else {
      //idle - default
      installLightningBtn.textContent = label || t('ajustes.lightningtools.instalar');
    }
  }

  //DESHABILITAR EL BOTÓN DE INSTALACIÓN INICIALMENTE
  setLightningBtnState('disabled', t('ajustes.lightningtools.instalar'));

  //ATENTO A LAS ACTUALIZACIONES DE PROGRESO DEL PROCESO PRINCIPAL
  window.api.on('lightningtools:install-progress', (data) => {
    if (!installLightningBtn) return;
    if (data?.stage === 'closing-steam') {
      setLightningBtnState('loading', t('ajustes.lightningtools.cerrandoSteam'));
    } else if (data?.stage === 'download') {
      const pct = data.percent || 0;
      setLightningBtnState('loading', `${t('ajustes.lightningtools.descargando')} ${pct}%`);
    } else if (data?.stage === 'extract') {
      setLightningBtnState('extracting', t('ajustes.lightningtools.extrayendo'));
    } else if (data?.stage === 'done') {
      setLightningBtnState('installed', t('ajustes.lightningtools.instalado'));
    }
  });

  //GUARDAR CAMBIOS BUTTON: VERIFY PATH HAS STEAM.EXE
  steamPathSave?.addEventListener('click', async () => {
    const path = String(steamPathInput?.value || '').trim();
    if (!path) {
      setSteamFeedback(t('ajustes.lightningtools.sinRuta'), true);
      return;
    }

    setSteamFeedback(t('ajustes.lightningtools.verificando'));
    steamPathSave.disabled = true;

    try {
      const result = await window.api.ejecutarAsync('lightningtools:verifySteamPath', { steamPath: path });
      if (result?.valid) {
        steamPathValid = true;
        saveSteamPath(path);
        setSteamFeedback(t('ajustes.lightningtools.rutaValida'));
        setLightningBtnState('idle', t('ajustes.lightningtools.instalar'));
        //NOTIFICAR A LIGHTNINGTOOLS (MISMA VENTANA) PARA RECARGAR LA BIBLIOTECA
        window.dispatchEvent(new CustomEvent('lightningtools:reloadLibrary'));
      } else {
        steamPathValid = false;
        setSteamFeedback(result?.error || t('ajustes.lightningtools.rutaInvalida'), true);
        setLightningBtnState('disabled', t('ajustes.lightningtools.instalar'));
      }
    } catch (err) {
      steamPathValid = false;
      setSteamFeedback(t('ajustes.lightningtools.errorVerificacion'), true);
      setLightningBtnState('disabled', t('ajustes.lightningtools.instalar'));
    } finally {
      steamPathSave.disabled = false;
    }
  });

  if (steamPathInput) {
    // Load saved path from localStorage and auto-verify if exists
    const savedPath = loadSteamPath();
    if (savedPath) {
      steamPathInput.value = savedPath;
      // Auto-trigger "Guardar cambios" to verify the saved path
      setTimeout(() => {
        steamPathSave?.click();
      }, 200);
    }
  }

  // Browse button to select steam folder
  steamPathBrowse?.addEventListener('click', async () => {
    try {
      const result = await window.api.ejecutarAsync('dialog:openDirectory', {
        title: t('ajustes.lightningtools.seleccionarCarpeta'),
        buttonLabel: t('ajustes.lightningtools.seleccionarCarpetaBtn'),
        defaultPath: 'C:\\Program Files (x86)\\Steam'
      });
      if (result && steamPathInput) {
        steamPathInput.value = result;
        setSteamFeedback(t('ajustes.lightningtools.pulsaGuardar'));
        steamPathValid = false;
        setLightningBtnState('disabled', t('ajustes.lightningtools.instalar'));
      }
    } catch (err) {
      console.error('Error seleccionando carpeta:', err);
    }
  });

  // Botón "Eliminar todos los juegos registrados" - borra archivos de stplug-in y lua
  const clearLightningBtn = document.getElementById('clear-lightning-btn');

  clearLightningBtn?.addEventListener('click', () => {
    const steamPath = String(steamPathInput?.value || '').trim();
    if (!steamPath) {
      clearLightningBtn.textContent = `✗ ${t('ajustes.lightningtools.sinRuta')}`;
      setTimeout(() => {
        clearLightningBtn.textContent = t('ajustes.lightningtools.eliminarTodos');
      }, 2000);
      return;
    }

    showConfirmDialog(
      t('ajustes.lightningtools.confirmarEliminar'),
      t('ajustes.lightningtools.confirmarEliminarMsg'),
      t('ajustes.lightningtools.eliminarTodo'),
      t('comun.cancelar'),
      async () => {
        clearLightningBtn.disabled = true;
        clearLightningBtn.textContent = t('ajustes.lightningtools.eliminando');

        try {
          const result = await window.api.ejecutarAsync('lightningtools:clearPlugins', { steamPath });
          if (result?.ok) {
            clearLightningBtn.textContent = `✓ ${t('ajustes.lightningtools.eliminados')} (${result.deletedCount} ${t('ajustes.lightningtools.archivos')})`;
            setTimeout(() => {
              clearLightningBtn.textContent = t('ajustes.lightningtools.eliminarTodos');
              clearLightningBtn.disabled = false;
            }, 2500);
          } else {
            clearLightningBtn.textContent = `✗ ${t('ajustes.lightningtools.errorEliminar')}`;
            setTimeout(() => {
              clearLightningBtn.textContent = t('ajustes.lightningtools.eliminarTodos');
              clearLightningBtn.disabled = false;
            }, 2500);
          }
        } catch (err) {
          console.error('Error clearing plugins:', err);
          clearLightningBtn.textContent = `✗ ${t('comun.error')}`;
          setTimeout(() => {
            clearLightningBtn.textContent = t('ajustes.lightningtools.eliminarTodos');
            clearLightningBtn.disabled = false;
          }, 2500);
        }
      }
    );
  });

  // Install button click handler
  installLightningBtn?.addEventListener('click', async () => {
    if (!steamPathValid) {
      setLightningBtnState('disabled', t('ajustes.lightningtools.instalar'));
      return;
    }

    const steamPath = String(steamPathInput?.value || '').trim();
    if (!steamPath) {
      setLightningBtnState('disabled', t('ajustes.lightningtools.instalar'));
      return;
    }

    setLightningBtnState('loading', t('ajustes.lightningtools.iniciandoDescarga'));

    try {
      const result = await window.api.ejecutarAsync('lightningtools:downloadAndInstall', { steamPath });
      if (result?.ok) {
        setLightningBtnState('installed', t('ajustes.lightningtools.instalado'));
      } else {
        setLightningBtnState('error', t('ajustes.lightningtools.errorInstalar'));
      }
    } catch (err) {
      console.error('Error installing LightningTools:', err);
      setLightningBtnState('error', t('ajustes.lightningtools.errorReintentar'));
    }
  });

  // [rework] raccourci bureau après installation (lu par main/desktop-shortcut.js dans config.json)
  const desktopShortcutToggle = document.getElementById('desktop-shortcut-toggle');
  if (desktopShortcutToggle && window.api?.ejecutarAsync) {
    window.api.ejecutarAsync('storage:load', 'raccourciBureau', true)
      .then((v) => { desktopShortcutToggle.checked = v !== false; })
      .catch(() => {});
    desktopShortcutToggle.addEventListener('change', () => {
      window.api.ejecutarAsync('storage:save', 'raccourciBureau', desktopShortcutToggle.checked).catch(() => {});
    });
  }

  // [rework] OnlineFix automatique après installation (lu par main/onlinefix-auto.js dans config.json)
  const onlineFixAutoToggle = document.getElementById('onlinefix-auto-toggle');
  if (onlineFixAutoToggle && window.api?.ejecutarAsync) {
    window.api.ejecutarAsync('storage:load', 'onlineFixAuto', true)
      .then((v) => { onlineFixAutoToggle.checked = v !== false; })
      .catch(() => {});
    onlineFixAutoToggle.addEventListener('change', () => {
      window.api.ejecutarAsync('storage:save', 'onlineFixAuto', onlineFixAutoToggle.checked).catch(() => {});
    });
  }

  // ══════════════════════════════════════════════════════════════
  // BIBLIOTECA - RUTA DE DESCARGAS
  // ══════════════════════════════════════════════════════════════
  const downloadPathInput = document.getElementById('download-path-input');
  const downloadPathBrowse = document.getElementById('download-path-browse');
  const downloadPathSave = document.getElementById('download-path-save');
  const downloadPathFeedback = document.getElementById('download-path-feedback');
  const DOWNLOAD_PATH_STORAGE_KEY = 'biblioteca-download-path';

  function getDownloadPath() {
    return localStorage.getItem(DOWNLOAD_PATH_STORAGE_KEY) || '';
  }

  function saveDownloadPath(path) {
    const trimmed = String(path || '').trim();
    if (trimmed) {
      localStorage.setItem(DOWNLOAD_PATH_STORAGE_KEY, trimmed);
    } else {
      localStorage.removeItem(DOWNLOAD_PATH_STORAGE_KEY);
    }
  }

  function setDownloadPathFeedback(message, isError = false) {
    if (!downloadPathFeedback) return;
    downloadPathFeedback.textContent = message;
    downloadPathFeedback.style.color = isError ? 'var(--danger)' : '#10b981';
  }

  function validatePath(path) {
    const trimmed = String(path || '').trim();
    if (!trimmed) return { valid: true, isEmpty: true };
    
    if (trimmed.length < 3) return { valid: false, error: t('ajustes.biblioteca.rutaCorta') };
    
    // Windows: letra + :
    if (/^[A-Za-z]:/.test(trimmed) || trimmed.startsWith('\\\\')) {
      return { valid: true, isEmpty: false };
    }
    
    // Linux/Mac: empieza con /
    if (trimmed.startsWith('/')) {
      return { valid: true, isEmpty: false };
    }
    
    return { valid: false, error: t('ajustes.biblioteca.rutaFormatoInvalido') };
  }

  // Obtener la plataforma y la ruta por defecto para configurar el placeholder
  let platformDefaultPath = 'C:\\Project Lightning Games';
  let currentPlatform = 'win32';
  
  (async () => {
    try {
      currentPlatform = await window.api.ejecutarAsync('app:getPlatform') || 'win32';
      const defaultPath = await window.api.ejecutarAsync('app:getDefaultDownloadPath');
      if (defaultPath) platformDefaultPath = defaultPath;
    } catch (err) {
      // Si falla, mantener valores por defecto
      platformDefaultPath = currentPlatform === 'win32' 
        ? 'C:\\Project Lightning Games' 
        : '~/Downloads/Project Lightning Games';
    }
    
    // Actualizar el placeholder según la plataforma
    if (downloadPathInput) {
      downloadPathInput.placeholder = platformDefaultPath;
    }
  })();

  // Cargar ruta guardada
  if (downloadPathInput) {
    const savedPath = getDownloadPath();
    if (savedPath) {
      downloadPathInput.value = savedPath;
    }
  }

  // Botón examinar - usar defaultPath según plataforma
  downloadPathBrowse?.addEventListener('click', async () => {
    try {
      const defaultDir = currentPlatform === 'win32' ? 'C:\\' : require('os').homedir ? require('os').homedir() : '/home';
      const result = await window.api.ejecutarAsync('dialog:openDirectory', {
        title: t('ajustes.biblioteca.seleccionarCarpeta'),
        buttonLabel: t('ajustes.biblioteca.seleccionarCarpetaBtn'),
        defaultPath: defaultDir
      });
      if (result && downloadPathInput) {
        downloadPathInput.value = result;
        setDownloadPathFeedback(t('ajustes.biblioteca.pulsaGuardar'));
      }
    } catch (err) {
      console.error('Error seleccionando carpeta:', err);
    }
  });

  // Botón guardar
  downloadPathSave?.addEventListener('click', async () => {
    const path = String(downloadPathInput?.value || '').trim();
    const validation = validatePath(path);

    if (!validation.valid) {
      setDownloadPathFeedback(validation.error || t('ajustes.biblioteca.rutaInvalida'), true);
      return;
    }

    if (validation.isEmpty) {
      saveDownloadPath('');
      setDownloadPathFeedback(t('ajustes.biblioteca.rutaVacia'));
      return;
    }

    try {
      setDownloadPathFeedback(t('ajustes.biblioteca.verificando'));
      downloadPathSave.disabled = true;

      const result = await window.api.ejecutarAsync('biblioteca:verifyDownloadPath', { path });
      
      if (result?.valid) {
        saveDownloadPath(path);
        setDownloadPathFeedback(t('ajustes.biblioteca.rutaGuardada'));
      } else {
        const errorKey = String(result?.error || '');
        const errorMessage = errorKey.startsWith('i18n:')
          ? t(errorKey.slice(5))
          : (errorKey || t('ajustes.biblioteca.rutaInvalida'));
        setDownloadPathFeedback(errorMessage, true);
      }
    } catch (err) {
      console.error('Error verificando ruta:', err);
      setDownloadPathFeedback(t('ajustes.biblioteca.errorVerificacion'), true);
    } finally {
      downloadPathSave.disabled = false;
    }
  });

  window.api.on('biblioteca:fuentes-updated', () => {
    loadSettingsSources();
  });

  window.api.on('lightning:source-added', () => {
    loadSettingsSources();
  });

  window.api.on('lightning:source-error', (payload) => {
    setSourcesStatus(payload?.message || t('ajustes.fuentes.errorAlAnadir'), 'error');
  });

  nexusSaveBtn?.addEventListener('click', async () => {
    const copy = getIGDBCopy();
    const clientId = String(nexusClientIdInput?.value || '').trim();
    const clientSecret = String(nexusClientSecretInput?.value || '').trim();

    if (!clientId || !clientSecret) {
      setNexusStatus('warning', copy.warning);
      setNexusMessage(copy.missingFields, 'error');
      return;
    }

    setNexusBusy(true);
    setNexusStatus('warning', copy.verifying);
    setNexusMessage(copy.checking, 'loading');

    try {
      const tokenInfo = await testIGDBCredentials(clientId, clientSecret);
      saveIGDBCredentials(clientId, clientSecret, tokenInfo);
      setNexusStatus('connected', copy.connected);
      setNexusMessage(copy.saved, 'success');
    } catch (error) {
      console.error('Ajustes: no se pudieron verificar las credenciales de IGDB:', error);
      setNexusStatus('disconnected', copy.warning);
      setNexusMessage(error?.message || copy.error, 'error');
    } finally {
      setNexusBusy(false);
    }
  });

  nexusClearBtn?.addEventListener('click', () => {
    const copy = getIGDBCopy();
    showConfirmDialog(copy.confirmTitle, copy.confirmClear, copy.confirmButton, copy.cancelButton, () => {
      clearIGDBCredentials();
      if (nexusClientIdInput) nexusClientIdInput.value = '';
      if (nexusClientSecretInput) nexusClientSecretInput.value = '';
      setNexusStatus('disconnected', copy.disconnected);
      setNexusMessage(copy.cleared, 'idle');
    });
  });

  const brandFromValue = (value) => (value === 'ps' ? 'playstation' : 'xbox');

  const syncControllerSelection = (brand) => {
    const normalized = brand === 'playstation' ? 'playstation' : 'xbox';
    const selectedValue = normalized === 'playstation' ? 'ps' : 'xbox';

    controllerOptions.forEach(option => {
      const isActive = option.dataset.brandOption === normalized;
      option.classList.toggle('active', isActive);
    });

    controllerRadios.forEach(radio => {
      radio.checked = radio.value === selectedValue;
    });

    if (controllerPreview) {
      controllerPreview.dataset.brand = normalized;
    }
  };

  const applyControllerBrand = async (brand) => {
    syncControllerSelection(brand);

    try {
      await controllerLayout.setBrand(brand);
      await controllerLayout.saveBrand(brand);
      localStorage.setItem('controller-brand', brand);
    } catch (err) {
      console.error('Ajustes: no se pudo aplicar la marca del mando:', err);
    }
  };

  const initialBrand = controllerLayout.currentBrand
    || localStorage.getItem('controller-brand')
    || 'xbox';

  syncControllerSelection(initialBrand);
  controllerLayout._applyToDOM?.();
  // [design] l'icône change toute seule quand une manette est branchée : le sélecteur suit
  document.addEventListener('controllerLayoutChanged', (e) => syncControllerSelection(e.detail?.brand));

  controllerRadios.forEach(radio => {
    radio.addEventListener('change', async (e) => {
      if (!e.target.checked) return;
      localStorage.setItem('controller-brand-manual', '1');   // [design] choix manuel : plus d'icônes automatiques
      await applyControllerBrand(brandFromValue(e.target.value));
    });
  });

  const customSelects = document.querySelectorAll('.custom-select');
  const preferredLang = localStorage.getItem('idioma-preferido') || 'es';

  function closeCustomSelects() {
    customSelects.forEach(select => {
      const menu = select.querySelector('.custom-select-menu');
      const toggle = select.querySelector('.custom-select-toggle');
      if (menu) menu.classList.remove('open');
      if (toggle) toggle.setAttribute('aria-expanded', 'false');
    });
  }

  customSelects.forEach(select => {
    const toggle = select.querySelector('.custom-select-toggle');
    const menu = select.querySelector('.custom-select-menu');
    const options = select.querySelectorAll('.custom-select-option');

    if (!toggle || !menu || !options.length) return;

    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      const isOpen = menu.classList.toggle('open');
      toggle.setAttribute('aria-expanded', String(isOpen));
      if (!isOpen) return;
      customSelects.forEach(other => {
        if (other !== select) {
          other.querySelector('.custom-select-menu')?.classList.remove('open');
          other.querySelector('.custom-select-toggle')?.setAttribute('aria-expanded', 'false');
        }
      });
    });

    const syncSelection = (lang) => {
      const currentOption = select.querySelector(`.custom-select-option[data-value="${lang}"]`);
      const label = currentOption?.textContent.trim() || select.querySelector('.custom-select-label')?.textContent?.trim() || '';
      select.setAttribute('data-value', lang);
      const labelNode = select.querySelector('.custom-select-label');
      if (labelNode) labelNode.textContent = label;
      options.forEach(item => {
        const isActive = item === currentOption;
        item.classList.toggle('active', isActive);
        item.setAttribute('aria-selected', isActive ? 'true' : 'false');
      });
    };

    syncSelection(preferredLang);

    options.forEach(option => {
      option.addEventListener('click', async () => {
        const value = option.getAttribute('data-value') || '';
        if (!value) return;

        localStorage.setItem('idioma-preferido', value);
        syncSelection(value);
        await cambiarIdioma(value);
        refreshNexusTextsAndState();
        refreshGeneralDynamicTexts();
        refreshFuentesDynamicTexts();
        refreshBibliotecaDynamicTexts();
        refreshSteamFeedback();

        if (typeof window.aplicarIdiomaMainWindow === 'function') {
          await window.aplicarIdiomaMainWindow(value);
        }

        closeCustomSelects();
      });
    });
  });

  document.addEventListener('click', closeCustomSelects);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeCustomSelects();
  });
}

// ══════════════════════════════════════════════
// MISES À JOUR DES OUTILS PUBLIÉS SUR GITHUB
// ══════════════════════════════════════════════
function initGithubTools() {
  const listEl = document.getElementById('github-tools-list');
  const autoToggle = document.getElementById('github-tools-auto');
  const checkBtn = document.getElementById('github-tools-check');
  const applyBtn = document.getElementById('github-tools-apply');
  const feedback = document.getElementById('github-tools-feedback');
  if (!listEl) return;

  const setFeedback = (text) => { if (feedback) feedback.textContent = text || ''; };
  const fill = (template, vars) => String(template || '').replace(/\{(\w+)\}/g, (_, key) => vars[key] ?? '');

  const renderRows = (tools = []) => {
    if (!tools.length) {
      listEl.innerHTML = `<div class="source-row source-row--local"><div class="source-row-meta"><span class="source-row-name">${t('ajustes.actualizaciones.aucun')}</span></div></div>`;
      return;
    }
    listEl.innerHTML = tools.map((tool) => {
      const installed = tool.installedVersion
        ? fill(t('ajustes.actualizaciones.installe'), { version: tool.installedVersion })
        : t('ajustes.actualizaciones.absent');
      const latest = tool.latestVersion
        ? fill(t('ajustes.actualizaciones.derniere'), { version: tool.latestVersion })
        : '';
      let state = '';
      if (tool.error) state = fill(t('ajustes.actualizaciones.erreur'), { error: tool.error });
      else if (tool.updateAvailable) state = t('ajustes.actualizaciones.dispo');
      else if (tool.latestVersion) state = t('ajustes.actualizaciones.jour');
      const details = [installed, latest, state].filter(Boolean).map((part) => escapeHtml(part)).join(' · ');
      return `
      <div class="source-row source-row--local">
        <div class="source-row-meta">
          <span class="source-row-name">${escapeHtml(tool.name || tool.id)}</span>
          <span class="source-row-id">${details}</span>
        </div>
      </div>`;
    }).join('');
  };

  const loadState = async () => {
    try {
      const info = await window.api.ejecutarAsync('github-tools:list');
      if (autoToggle) autoToggle.checked = info?.auto === true;
      renderRows(info?.tools || []);
    } catch (error) {
      console.warn('Ajustes: github-tools:list a échoué', error);
    }
  };

  autoToggle?.addEventListener('change', async () => {
    try {
      await window.api.ejecutarAsync('github-tools:setAuto', autoToggle.checked === true);
      setFeedback(autoToggle.checked ? t('ajustes.actualizaciones.autoOn') : t('ajustes.actualizaciones.autoOff'));
    } catch (error) {
      setFeedback(String(error?.message || error));
      autoToggle.checked = !autoToggle.checked;
    }
  });

  checkBtn?.addEventListener('click', async () => {
    if (checkBtn.disabled) return;
    checkBtn.disabled = true;
    setFeedback(t('ajustes.actualizaciones.verification'));
    try {
      const result = await window.api.ejecutarAsync('github-tools:check');
      if (!result?.ok) {
        setFeedback(fill(t('ajustes.actualizaciones.erreur'), { error: result?.error || '' }));
        return;
      }
      renderRows(result.tools || []);
      const pending = (result.tools || []).filter((tool) => tool.updateAvailable).length;
      setFeedback(pending ? fill(t('ajustes.actualizaciones.dispo'), {}) : t('ajustes.actualizaciones.rien'));
    } finally {
      checkBtn.disabled = false;
    }
  });

  applyBtn?.addEventListener('click', async () => {
    if (applyBtn.disabled) return;
    applyBtn.disabled = true;
    try {
      const check = await window.api.ejecutarAsync('github-tools:check');
      const pending = (check?.ok ? check.tools : []).filter((tool) => tool.updateAvailable && tool.exePath);
      if (!pending.length) {
        if (check?.ok) renderRows(check.tools || []);
        setFeedback(t('ajustes.actualizaciones.rien'));
        return;
      }
      let done = 0;
      for (const tool of pending) {
        setFeedback(fill(t('ajustes.actualizaciones.maj'), { name: tool.name }));
        const result = await window.api.ejecutarAsync('github-tools:update', { id: tool.id });
        if (result?.ok) {
          done += 1;
          setFeedback(fill(t('ajustes.actualizaciones.majOk'), { name: tool.name, version: result.installedVersion || result.latestVersion || '' }));
        } else {
          setFeedback(fill(t('ajustes.actualizaciones.erreur'), { error: result?.error || '' }));
        }
      }
      if (done) {
        const info = await window.api.ejecutarAsync('github-tools:check').catch(() => null);
        if (info?.ok) renderRows(info.tools || []);
      }
    } finally {
      applyBtn.disabled = false;
    }
  });

  loadState();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAjustesPage);
} else {
  initAjustesPage();
}
