/* ═══════════════════════════════════════════════════════════════
   ONLINE FIX · JS (VERSIÓN FINAL CORREGIDA)
   ═══════════════════════════════════════════════════════════════ */
import { cambiarIdioma, t } from '../../scripts/i18n.js';

(function () {
  'use strict';

  const pageRoot =
    document.querySelector('[data-pagina="online-fix"]') ||
    document.getElementById('main-frame') ||
    document;

  const byId = (id) => {
    if (!id) return null;
    try {
      const escaped = (globalThis.CSS && typeof CSS.escape === 'function') ? CSS.escape(id) : id.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
      return pageRoot.querySelector(`#${escaped}`) || document.getElementById(id);
    } catch (_) {
      return document.getElementById(id);
    }
  };

  function showToast({ type = 'info', title = t('online-fix.toast.info_title'), message = '' } = {}) {
    const stack = byId('ofToasts');
    if (!stack) return;

    const toast = document.createElement('div');
    toast.className = `of-toast ${type === 'error' ? 'is-error' : type === 'success' ? 'is-success' : ''}`;
    toast.innerHTML = `
      <div class="of-toast-bar" aria-hidden="true"></div>
      <div>
        <div class="of-toast-title"></div>
        <div class="of-toast-msg"></div>
      </div>
      <button class="of-toast-close" type="button" aria-label="${t('online-fix.toast.close')}">&times;</button>
    `;

    toast.querySelector('.of-toast-title').textContent = String(title || '');
    toast.querySelector('.of-toast-msg').textContent = String(message || '');

    const close = () => {
      toast.remove();
    };
    toast.querySelector('.of-toast-close').addEventListener('click', close);

    stack.appendChild(toast);
    setTimeout(() => { try { close(); } catch (_) {} }, type === 'error' ? 7000 : 4500);
  }

  let globalErrorToastsInstalled = false;
  function installGlobalErrorToasts() {
    if (globalErrorToastsInstalled) return;
    globalErrorToastsInstalled = true;

    window.addEventListener('unhandledrejection', (e) => {
      try {
        const reason = e?.reason;
        const msg = String(reason?.message || reason || t('online-fix.errors.unhandled_rejection'));
        showToast({ type: 'error', title: t('online-fix.toast.error_title'), message: msg });
        e.preventDefault?.();
      } catch (_) {}
    });

    window.addEventListener('error', (e) => {
      try {
        const msg = String(e?.error?.message || e?.message || t('online-fix.errors.unexpected_error'));
        showToast({ type: 'error', title: t('online-fix.toast.error_title'), message: msg });
        e.preventDefault?.();
      } catch (_) {}
    });
  }

  const JSON_URL = 'https://nexus-links-alpha.vercel.app/onlinefix-fixes.json';
  const grid = byId('gameGrid');
  const searchInput = byId('searchInput');
  const totalCountLabel = byId('totalCount');
  const sortButtons = pageRoot.querySelectorAll('.sort-btn');
  
  let allGames = [];
  let filteredGames = [];
  let currentPage = 1;
  let currentSearchTerm = '';
  let currentSortMode = 'recent';
  const gamesPerPage = 28;

  // Configuración de rutas para 7zip
  const SEVENZIP_PATH = `C:\\Users\\Jesus\\Documents\\GitHub\\Project-Lightning-V2\\binaries\\win\\7z.exe`;
  const ZIP_PASSWORD = "online-fix.me";

  async function init() {
    try {
      installGlobalErrorToasts();
      await cambiarIdioma((window.getMainWindowLanguage && window.getMainWindowLanguage()) || localStorage.getItem('idioma-preferido') || 'en').catch(() => {});

       // Limpiar el grid de tarjetas de ejemplo
      if (grid) {
        grid.innerHTML = '';
      }

      const response = await fetch(JSON_URL);
      const data = await response.json();
      allGames = data.downloads || [];
      filteredGames = [...allGames];
      renderGrid();
    } catch (err) {
      console.error("Error cargando juegos:", err);
      showToast({
        type: 'error',
        title: t('online-fix.toast.error_title'),
        message: t('online-fix.errors.load_failed')
      });
    }
  }

  function isValidSteamPath(pathStr) {
    if (!pathStr) return false;
    const normalizedPath = pathStr.toLowerCase().replace(/\\/g, '/');
    const target = 'steamapps/common';
    if (!normalizedPath.includes(target)) return false;
    const commonIndex = normalizedPath.lastIndexOf(target);
    return normalizedPath.substring(commonIndex + target.length).length > 1;
  }

  function applySort(games) {
    if (currentSortMode === 'az') {
      return [...games].sort((a, b) =>
        a.title.localeCompare(b.title, 'es', { sensitivity: 'base' })
      );
    }
    return games;
  }

  function updateFilteredGames() {
    filteredGames = applySort(
      allGames.filter((g) => g.title.toLowerCase().includes(currentSearchTerm))
    );
    currentPage = 1;
  }

  function setSortMode(mode) {
    if (!mode || mode === currentSortMode) return;
    currentSortMode = mode;
    sortButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.sort === mode);
    });
    updateFilteredGames();
    renderGrid();
  }

  function showDefenderModal() {
    return new Promise((resolve) => {
      const modal = byId('onlineFixDefenderModal');
      
      if (!modal) {
        resolve(true); // Si no existe el modal, continuar de todas formas
        return;
      }

      modal.classList.add('is-visible');

      const yesBtn = byId('onlineFixModalYes');
      const noBtn = byId('onlineFixModalNo');

      const cleanup = () => {
        modal.classList.remove('is-visible');
        if (yesBtn) yesBtn.removeEventListener('click', onYes);
        if (noBtn) noBtn.removeEventListener('click', onNo);
      };

      const onYes = () => {
        cleanup();
        resolve(true);
      };

      const onNo = () => {
        cleanup();
        showToast({
          type: 'error',
          title: t('online-fix.defender-modal.toast.title'),
          message: t('online-fix.defender-modal.toast.message')
        });
        resolve(false);
      };

      if (yesBtn) yesBtn.addEventListener('click', onYes);
      if (noBtn) noBtn.addEventListener('click', onNo);
    });
  }

  async function ejecutarDescarga(game, btn) {
    if (!window.api?.ejecutarAsync) {
      showToast({
        type: 'error',
        title: t('online-fix.toast.error_title'),
        message: t('online-fix.errors.ipc_unavailable')
      });
      return;
    }
    const originalText = btn.innerHTML;

    try {
      // Mostrar modal de advertencia de Windows Defender INMEDIATAMENTE después de hacer clic
      const userConfirmed = await showDefenderModal();
      
      if (!userConfirmed) {
        return; // El usuario seleccionó "No", no continuar
      }

      // Si el usuario confirmó, proceder con la selección de carpeta
      const destinationDir = await window.api.ejecutarAsync('dialog:openDirectory', {
        title: `Instalar ${game.title} en...`
      });

      if (!destinationDir) return;

      if (!isValidSteamPath(destinationDir)) {
        showToast({
          type: 'error',
          title: t('online-fix.toast.error_title'),
          message: t('online-fix.errors.invalid_folder_message')
        });
        return;
      }

      btn.disabled = true;
      btn.classList.add('is-loading');
      btn.innerHTML = `<span class="btn-text">${t('online-fix.inicio.descarga.descargando')}</span>`;

      // 1. Descarga (envía TODAS las URIs para que el main pruebe con fallback si una falla)
      const res = await window.api.ejecutarAsync('onlinefix:download', {
        uri: game.uris?.[0],
        uris: game.uris,
        destinationDir: destinationDir,
        gameTitle: game.title
      });

      if (!res?.ok) throw new Error(res?.message || t('comun.error'));

      // 2. La descarga, extracción y limpieza ya se realizan en el proceso principal
      btn.classList.remove('is-loading');
      btn.classList.add('is-success');
      btn.innerHTML = `<span class="btn-text">${t('online-fix.inicio.descarga.completado')}</span>`;

      showToast({
        type: 'success',
        title: t('online-fix.toast.success_title'),
        message: t('online-fix.toast.success_message')
      });

      setTimeout(() => {
        btn.disabled = false;
        btn.classList.remove('is-success');
        btn.innerHTML = originalText;
      }, 5000);

    } catch (err) {
      console.error(err);
      btn.disabled = false;
      btn.classList.remove('is-loading');
      btn.innerHTML = originalText;
      showToast({
        type: 'error',
        title: t('online-fix.toast.error_title'),
        message: String(err?.message || t('online-fix.errors.download_failed'))
      });
    }
  }

  function renderGrid() {
    if (!grid) return;
    grid.innerHTML = '';
    
    const start = (currentPage - 1) * gamesPerPage;
    const end = start + gamesPerPage;
    const pageGames = filteredGames.slice(start, end);

    pageGames.forEach((game, index) => {
      const imageUrl = game['header-image'] || '';
      const card = document.createElement('article');
      card.className = 'card';
      
      // CRITICO: La variable --d permite la animación secuencial en el CSS
      card.style.setProperty('--d', index); 

      card.innerHTML = `
        <div class="card-img" style="background-image: url('${imageUrl}')">
          <div class="card-overlay"></div>
          <div class="card-content">
            <div class="card-info">
              <h3 class="card-title">${game.title}</h3>
              <span class="card-sub">ONLINE FIX</span>
            </div>
            <button class="card-action">Descargar</button>
          </div>
        </div>
      `;

      const btn = card.querySelector('.card-action');
      if (btn) btn.innerHTML = `<span class="btn-text">${t('online-fix.inicio.descarga.aplicar')}</span>`;
      btn.onclick = () => ejecutarDescarga(game, btn);
      grid.appendChild(card);
    });

    if (totalCountLabel) totalCountLabel.innerText = `${filteredGames.length} ${t('online-fix.inicio.juegos')}`;
    renderPagination();
  }

  // --- Paginación y Buscador ---

  searchInput?.addEventListener('input', (e) => {
    currentSearchTerm = e.target.value.toLowerCase();
    updateFilteredGames();
    renderGrid();
  });

  sortButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      setSortMode(btn.dataset.sort);
    });
  });

  function renderPagination() {
    const pagNums = byId('pagNums');
    const prevBtn = byId('prevBtn');
    const nextBtn = byId('nextBtn');
    const totalPages = Math.ceil(filteredGames.length / gamesPerPage);
    
    if (!pagNums) return;
    pagNums.innerHTML = '';

    // Fix: Asegurar que los botones existen antes de asignar
    if (prevBtn) prevBtn.disabled = (currentPage === 1);
    if (nextBtn) nextBtn.disabled = (currentPage === totalPages || totalPages === 0);

    let startPage = Math.max(1, currentPage - 2);
    let endPage = Math.min(totalPages, startPage + 4);
    if (endPage - startPage < 4) startPage = Math.max(1, endPage - 4);

    for (let i = startPage; i <= endPage; i++) {
      if (i < 1) continue;
      const btn = document.createElement('button');
      btn.className = `pag-n ${i === currentPage ? 'active' : ''}`;
      btn.innerText = i;
      btn.onclick = () => { 
        currentPage = i; 
        renderGrid(); 
        window.scrollTo(0, 0); 
      };
      pagNums.appendChild(btn);
    }
  }

  // Asignación de eventos para botones prev/next
  const prevBtn = byId('prevBtn');
  const nextBtn = byId('nextBtn');

  if (prevBtn) prevBtn.onclick = () => {
    if (currentPage > 1) {
      currentPage--;
      renderGrid();
      window.scrollTo(0, 0);
    }
  };

  if (nextBtn) nextBtn.onclick = () => {
    const totalPages = Math.ceil(filteredGames.length / gamesPerPage);
    if (currentPage < totalPages) {
      currentPage++;
      renderGrid();
      window.scrollTo(0, 0);
    }
  };

  init();
})();
