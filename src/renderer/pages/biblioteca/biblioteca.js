/**
 * BIBLIOTECA — Gestión de juegos del usuario
 * BD local con better-sqlite3 via IPC (Electron)
 * Imágenes: IGDB como fuente principal
 */

import { t } from '../../scripts/i18n.js';
// [rework] tailles homogènes et espace disque nécessaire (archive + fichiers extraits)
import { formatSize, sizeLabelToBytes, diskNeed, diskIsShort, downloadSpaceCheck, localSpaceCheck } from '../../scripts/download-phases.js';

// ══════════════════════════════════════════════
// ESTADO
// ══════════════════════════════════════════════
let todosLosJuegos = [];
let juegoActivoIndex = 0;
let heroTransitionTimer = null;
let juegoActualId = null;
const juegosEnEjecucionIds = new Set();
let focoDentroCarrusel = false;
let listenersCarruselInicializados = false;
let juegoMasNuevoId = null;
let mostrarBadgeNuevo = false;
let carouselCurrentGames = [];
let libraryCategoryResizeObserver = null;
let libraryCategoryResizeBound = false;
let isCategoryCreateOpen = false;
let editingCustomCategoryKey = '';
let editingCustomCategoryName = '';
let activeLibraryContextMenuCleanup = null;
let draggedLibraryPreview = null;
let draggedLibraryPreviewOffset = { x: 0, y: 0 };
let draggedLibraryGameId = '';
let libraryDragReorderEnabled = false;
let libraryDragAutoScrollFrame = null;
let libraryDragPointer = { x: 0, y: 0 };
let libraryDragScrollTimestamp = 0;
const NEW_BADGE_STORAGE_KEY = 'biblioteca:new-badge-max-id-seen';
const ADDED_META_STORAGE_KEY = 'biblioteca:added-meta';
const FAVORITE_GENRES_STORAGE_KEY = 'biblioteca:favorite-genres';
const HIDDEN_GENRES_STORAGE_KEY = 'biblioteca:hidden-genres';
const CUSTOM_GENRES_STORAGE_KEY = 'biblioteca:custom-genres';
const CATEGORY_ORDER_STORAGE_KEY = 'biblioteca:category-order';
const GAME_CATEGORY_ASSIGNMENTS_STORAGE_KEY = 'biblioteca:game-category-assignments';
const CUSTOM_CATEGORY_GAME_ORDER_STORAGE_KEY = 'biblioteca:custom-category-game-order';
const CATEGORY_PREFERENCE_KEYS = [
    FAVORITE_GENRES_STORAGE_KEY,
    HIDDEN_GENRES_STORAGE_KEY,
    CUSTOM_GENRES_STORAGE_KEY,
    CATEGORY_ORDER_STORAGE_KEY,
    GAME_CATEGORY_ASSIGNMENTS_STORAGE_KEY,
    CUSTOM_CATEGORY_GAME_ORDER_STORAGE_KEY
];
const DEFAULT_CATEGORY_PREFERENCES = {
    [FAVORITE_GENRES_STORAGE_KEY]: [],
    [HIDDEN_GENRES_STORAGE_KEY]: [],
    [CUSTOM_GENRES_STORAGE_KEY]: [],
    [CATEGORY_ORDER_STORAGE_KEY]: [],
    [GAME_CATEGORY_ASSIGNMENTS_STORAGE_KEY]: {},
    [CUSTOM_CATEGORY_GAME_ORDER_STORAGE_KEY]: {}
};
let categoryPreferencesCache = readLocalCategoryPreferences();
let categoryPreferencesDatabaseReady = false;
let categoryPreferencesLoadPromise = null;
let categoryPreferencesSaveQueue = Promise.resolve();

function readLocalCategoryPreferences() {
    const stored = { ...DEFAULT_CATEGORY_PREFERENCES };
    for (const key of CATEGORY_PREFERENCE_KEYS) {
        try {
            const raw = localStorage.getItem(key);
            if (raw !== null) stored[key] = JSON.parse(raw);
        } catch {
            // Un dato local corrupto no debe impedir leer el resto de preferencias.
        }
    }
    return stored;
}

function persistCategoryPreferences() {
    if (!categoryPreferencesDatabaseReady) return;
    const snapshot = Object.fromEntries(CATEGORY_PREFERENCE_KEYS.map(key => [key, categoryPreferencesCache[key]]));
    categoryPreferencesSaveQueue = categoryPreferencesSaveQueue
        .catch(() => {})
        .then(() => window.api.ejecutarAsync('biblioteca:saveCategoryPreferences', snapshot))
        .catch(error => console.warn('[biblioteca] No se pudieron guardar las preferencias de categorías en BD:', error));
}

function setCategoryPreference(key, value) {
    categoryPreferencesCache[key] = value;
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
        console.warn('[biblioteca] No se pudo actualizar la copia local de preferencias:', error);
    }
    persistCategoryPreferences();
}

async function loadCategoryPreferencesFromDatabase() {
    if (!categoryPreferencesLoadPromise) {
        categoryPreferencesLoadPromise = (async () => {
            try {
                const stored = await window.api.ejecutarAsync('biblioteca:getCategoryPreferences');
                const localBackup = readLocalCategoryPreferences();
                categoryPreferencesCache = stored && typeof stored === 'object' && !Array.isArray(stored)
                    ? { ...DEFAULT_CATEGORY_PREFERENCES, ...stored }
                    : localBackup;

                const hasAssignments = value => value && typeof value === 'object' && !Array.isArray(value) &&
                    Object.values(value).some(categories => Array.isArray(categories) && categories.length > 0);
                const databaseAssignments = categoryPreferencesCache[GAME_CATEGORY_ASSIGNMENTS_STORAGE_KEY];
                const localAssignments = localBackup[GAME_CATEGORY_ASSIGNMENTS_STORAGE_KEY];
                if (stored && !hasAssignments(databaseAssignments) && hasAssignments(localAssignments)) {
                    const databaseNames = Array.isArray(categoryPreferencesCache[CUSTOM_GENRES_STORAGE_KEY])
                        ? categoryPreferencesCache[CUSTOM_GENRES_STORAGE_KEY]
                        : [];
                    const localNames = Array.isArray(localBackup[CUSTOM_GENRES_STORAGE_KEY])
                        ? localBackup[CUSTOM_GENRES_STORAGE_KEY]
                        : [];
                    const categoriesByKey = new Map(
                        [...localNames, ...databaseNames]
                            .map(name => [String(name).trim().toLocaleLowerCase(), String(name).trim()])
                            .filter(([key, name]) => key && name)
                    );
                    const validKeys = new Set(categoriesByKey.keys());
                    categoryPreferencesCache[CUSTOM_GENRES_STORAGE_KEY] = [...categoriesByKey.values()];
                    categoryPreferencesCache[GAME_CATEGORY_ASSIGNMENTS_STORAGE_KEY] = Object.fromEntries(
                        Object.entries(localAssignments).map(([gameId, keys]) => [
                            gameId,
                            [...new Set((Array.isArray(keys) ? keys : [])
                                .map(key => String(key).trim().toLocaleLowerCase())
                                .filter(key => validKeys.has(key)))]
                        ]).filter(([, keys]) => keys.length > 0)
                    );
                    const localOrders = localBackup[CUSTOM_CATEGORY_GAME_ORDER_STORAGE_KEY];
                    if (localOrders && typeof localOrders === 'object' && !Array.isArray(localOrders)) {
                        categoryPreferencesCache[CUSTOM_CATEGORY_GAME_ORDER_STORAGE_KEY] = localOrders;
                    }
                    const localCategoryOrder = localBackup[CATEGORY_ORDER_STORAGE_KEY];
                    if ((!Array.isArray(categoryPreferencesCache[CATEGORY_ORDER_STORAGE_KEY]) ||
                        categoryPreferencesCache[CATEGORY_ORDER_STORAGE_KEY].length === 0) &&
                        Array.isArray(localCategoryOrder)) {
                        categoryPreferencesCache[CATEGORY_ORDER_STORAGE_KEY] = localCategoryOrder;
                    }
                    console.warn('[biblioteca] Recuperando asignaciones de categorías desde localStorage porque SQLite no tenía ninguna.');
                }

                for (const key of CATEGORY_PREFERENCE_KEYS) {
                    try {
                        localStorage.setItem(key, JSON.stringify(categoryPreferencesCache[key]));
                    } catch (error) {
                        console.warn('[biblioteca] No se pudo actualizar la copia local de preferencias:', error);
                    }
                }

                categoryPreferencesDatabaseReady = true;
                // Si no había estado en SQLite, este primer guardado migra localStorage.
                persistCategoryPreferences();
                await categoryPreferencesSaveQueue;
            } catch (error) {
                categoryPreferencesDatabaseReady = false;
                console.warn('[biblioteca] No se pudieron cargar las preferencias desde BD; se conservará localStorage:', error);
            }
        })();
    }
    await categoryPreferencesLoadPromise;
}

function getSeenNewBadgeMaxId() {
    try {
        const raw = Number(localStorage.getItem(NEW_BADGE_STORAGE_KEY));
        return Number.isFinite(raw) ? raw : 0;
    } catch {
        return 0;
    }
}

function overwriteSeenNewBadgeMaxId(value) {
    try {
        if (value === null || value === undefined) {
            localStorage.removeItem(NEW_BADGE_STORAGE_KEY);
            return;
        }

        const next = Number(value);
        if (!Number.isFinite(next)) return;
        localStorage.setItem(NEW_BADGE_STORAGE_KEY, String(Math.max(0, Math.floor(next))));
    } catch {
        // ignore storage errors
    }
}

function getFavoriteGenres() {
    try {
        const stored = categoryPreferencesCache[FAVORITE_GENRES_STORAGE_KEY] ?? [];
        return new Set(Array.isArray(stored) ? stored.map(value => String(value).trim().toLocaleLowerCase()).filter(Boolean) : []);
    } catch {
        return new Set();
    }
}

function saveFavoriteGenres(favorites) {
    try {
        setCategoryPreference(FAVORITE_GENRES_STORAGE_KEY, [...favorites]);
    } catch (error) {
        console.warn('[biblioteca] No se pudieron guardar los géneros favoritos:', error);
    }
}

function getHiddenGenres() {
    try {
        const stored = categoryPreferencesCache[HIDDEN_GENRES_STORAGE_KEY] ?? [];
        return new Set(Array.isArray(stored) ? stored.map(value => String(value).trim().toLocaleLowerCase()).filter(Boolean) : []);
    } catch {
        return new Set();
    }
}

function saveHiddenGenres(hiddenGenres) {
    try {
        setCategoryPreference(HIDDEN_GENRES_STORAGE_KEY, [...hiddenGenres]);
    } catch (error) {
        console.warn('[biblioteca] No se pudieron guardar los géneros ocultos:', error);
    }
}

function getCustomGenres() {
    try {
        const stored = categoryPreferencesCache[CUSTOM_GENRES_STORAGE_KEY] ?? [];
        return Array.isArray(stored) ? stored.map(value => String(value).trim()).filter(Boolean) : [];
    } catch {
        return [];
    }
}

function saveCustomGenres(genres) {
    try {
        setCategoryPreference(CUSTOM_GENRES_STORAGE_KEY, genres);
    } catch (error) {
        console.warn('[biblioteca] No se pudieron guardar las categorías personalizadas:', error);
    }
}

function getGameCategoryAssignments() {
    try {
        const stored = categoryPreferencesCache[GAME_CATEGORY_ASSIGNMENTS_STORAGE_KEY] ?? {};
        if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
        return Object.fromEntries(Object.entries(stored).map(([gameId, categories]) => [
            String(gameId),
            Array.isArray(categories)
                ? [...new Set(categories.map(value => String(value).trim().toLocaleLowerCase()).filter(Boolean))]
                : []
        ]));
    } catch (error) {
        console.warn('[biblioteca] No se pudieron leer las categorías asignadas a juegos:', error);
        return {};
    }
}

function saveGameCategoryAssignments(assignments) {
    try {
        setCategoryPreference(GAME_CATEGORY_ASSIGNMENTS_STORAGE_KEY, assignments);
        return true;
    } catch (error) {
        console.warn('[biblioteca] No se pudieron guardar las categorías asignadas a juegos:', error);
        return false;
    }
}

function addGameToCustomCategory(gameId, categoryKey) {
    const assignments = getGameCategoryAssignments();
    const gameKey = String(gameId);
    const categories = new Set(assignments[gameKey] || []);
    if (categories.has(categoryKey)) return false;
    categories.add(categoryKey);
    assignments[gameKey] = [...categories];
    if (!saveGameCategoryAssignments(assignments)) return false;
    const categoryOrders = getCustomCategoryGameOrders();
    categoryOrders[categoryKey] = [...new Set([...(categoryOrders[categoryKey] || []), gameKey])];
    saveCustomCategoryGameOrders(categoryOrders);
    return true;
}

function getCustomCategoryGameOrders() {
    try {
        const stored = categoryPreferencesCache[CUSTOM_CATEGORY_GAME_ORDER_STORAGE_KEY] ?? {};
        if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
        return Object.fromEntries(Object.entries(stored).map(([categoryKey, gameIds]) => [
            String(categoryKey).trim().toLocaleLowerCase(),
            Array.isArray(gameIds) ? [...new Set(gameIds.map(String))] : []
        ]));
    } catch (error) {
        console.warn('[biblioteca] No se pudo leer el orden de juegos por categoría:', error);
        return {};
    }
}

function saveCustomCategoryGameOrders(orders) {
    try {
        setCategoryPreference(CUSTOM_CATEGORY_GAME_ORDER_STORAGE_KEY, orders);
        return true;
    } catch (error) {
        console.warn('[biblioteca] No se pudo guardar el orden de juegos por categoría:', error);
        return false;
    }
}

function reorderGamesInCustomCategory(categoryKey, visibleGameIds, draggedGameId, targetGameId, insertAfter) {
    if (draggedGameId === targetGameId) return false;
    const orders = getCustomCategoryGameOrders();
    const assignments = getGameCategoryAssignments();
    const fullOrder = [...new Set([
        ...(orders[categoryKey] || []),
        ...todosLosJuegos
            .filter(juego => (assignments[String(juego.id)] || []).includes(categoryKey))
            .map(juego => String(juego.id))
    ])];
    const visibleSet = new Set(visibleGameIds);
    const visibleOrder = fullOrder.filter(gameId => visibleSet.has(gameId));
    if (!visibleOrder.includes(draggedGameId) || !visibleOrder.includes(targetGameId)) return false;

    visibleOrder.splice(visibleOrder.indexOf(draggedGameId), 1);
    const targetIndex = visibleOrder.indexOf(targetGameId);
    visibleOrder.splice(targetIndex + (insertAfter ? 1 : 0), 0, draggedGameId);

    let visibleIndex = 0;
    const reorderedFullOrder = fullOrder.map(gameId =>
        visibleSet.has(gameId) ? visibleOrder[visibleIndex++] : gameId
    );
    if (reorderedFullOrder.every((gameId, index) => gameId === fullOrder[index])) return false;
    orders[categoryKey] = reorderedFullOrder;
    return saveCustomCategoryGameOrders(orders);
}

function getCustomCategoriesForLibrary() {
    const genreKeys = new Set(todosLosJuegos
        .map(juego => String(juego?.genero || '').trim().toLocaleLowerCase())
        .filter(Boolean));
    return getCustomGenres()
        .filter(name => !genreKeys.has(name.toLocaleLowerCase()))
        .map(name => ({ name, key: name.toLocaleLowerCase() }));
}

function getCategoryOrder() {
    try {
        const stored = categoryPreferencesCache[CATEGORY_ORDER_STORAGE_KEY] ?? [];
        return Array.isArray(stored) ? stored.map(value => String(value).trim().toLocaleLowerCase()).filter(Boolean) : [];
    } catch {
        return [];
    }
}

function saveCategoryOrder(order) {
    try {
        setCategoryPreference(CATEGORY_ORDER_STORAGE_KEY, order);
    } catch (error) {
        console.warn('[biblioteca] No se pudo guardar el orden de categorías:', error);
    }
}

function renameCustomCategory(oldKey, newName) {
    const nextKey = newName.toLocaleLowerCase();
    const customGenres = getCustomGenres();
    const categoryIndex = customGenres.findIndex(name => name.toLocaleLowerCase() === oldKey);
    if (categoryIndex < 0) return false;

    customGenres[categoryIndex] = newName;
    saveCustomGenres(customGenres);

    if (oldKey !== nextKey) {
        const assignments = getGameCategoryAssignments();
        Object.keys(assignments).forEach(gameId => {
            assignments[gameId] = [...new Set(assignments[gameId].map(key => key === oldKey ? nextKey : key))];
        });
        saveGameCategoryAssignments(assignments);

        const order = getCategoryOrder().map(key => key === oldKey ? nextKey : key);
        saveCategoryOrder(order);

        const favorites = getFavoriteGenres();
        if (favorites.delete(oldKey)) favorites.add(nextKey);
        saveFavoriteGenres(favorites);

        const hiddenGenres = getHiddenGenres();
        if (hiddenGenres.delete(oldKey)) hiddenGenres.add(nextKey);
        saveHiddenGenres(hiddenGenres);

        const gameOrders = getCustomCategoryGameOrders();
        gameOrders[nextKey] = [...new Set([...(gameOrders[oldKey] || []), ...(gameOrders[nextKey] || [])])];
        delete gameOrders[oldKey];
        saveCustomCategoryGameOrders(gameOrders);

        if (libraryPagingState.genre.toLocaleLowerCase() === oldKey) {
            libraryPagingState.genre = nextKey;
        }
    }
    return true;
}

function setSeenNewBadgeMaxId(value) {
    try {
        if (value === null || value === undefined) return;
        const next = Number(value);
        if (!Number.isFinite(next)) return;
        const current = getSeenNewBadgeMaxId();
        localStorage.setItem(NEW_BADGE_STORAGE_KEY, String(Math.max(current, next)));
    } catch {
        // ignore storage errors
    }
}

function getAddedMeta() {
    try {
        const raw = localStorage.getItem(ADDED_META_STORAGE_KEY);
        if (!raw) return { maxKnownId: 0, activities: {} };
        const parsed = JSON.parse(raw);
        return {
            maxKnownId: Number(parsed?.maxKnownId) || 0,
            activities: parsed?.activities && typeof parsed.activities === 'object' ? parsed.activities : {}
        };
    } catch {
        return { maxKnownId: 0, activities: {} };
    }
}

function setAddedMeta(meta) {
    try {
        localStorage.setItem(ADDED_META_STORAGE_KEY, JSON.stringify(meta || { maxKnownId: 0, activities: {} }));
    } catch {
        // ignore storage errors
    }
}

function getAnkerGamesInstallCommand() {
    return "sh -c '. /etc/os-release; case \"$ID\" in arch|manjaro|endeavouros|cachyos) sudo pacman -S --needed --noconfirm xorg-server-xvfb;; debian|ubuntu|linuxmint|pop) sudo apt-get update && sudo apt-get install -y xvfb python3-venv;; fedora|rhel|centos|rocky) sudo dnf install -y xorg-x11-server-Xvfb;; opensuse*|sles) sudo zypper install -y xorg-x11-server-Xvfb;; alpine) sudo apk add xvfb python3 py3-virtualenv;; *) echo \"Distribución no identificada, intentando continuar...\";; esac && mkdir -p \"$HOME/.local/share/project-lightning\" && python3 -m venv \"$HOME/.local/share/project-lightning/venv\" && \"$HOME/.local/share/project-lightning/venv/bin/python\" -m pip install --upgrade pip playwright playwright-stealth && \"$HOME/.local/share/project-lightning/venv/bin/python\" -m playwright install chromium'";
}

function showAnkerGamesLinuxWarning(message = '') {
    if (!document || !document.body) return;

    const existing = document.getElementById('ankergames-linux-warning');
    if (existing) {
        existing.remove();
    }

    const modal = document.createElement('div');
    modal.id = 'ankergames-linux-warning';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.style.position = 'fixed';
    modal.style.inset = '0';
    modal.style.zIndex = '20000';
    modal.style.background = 'rgba(0, 0, 0, 0.75)';
    modal.style.backdropFilter = 'blur(4px)';
    modal.style.webkitBackdropFilter = 'blur(4px)';
    modal.style.display = 'flex';
    modal.style.alignItems = 'center';
    modal.style.justifyContent = 'center';
    modal.style.padding = '20px';

    const box = document.createElement('div');
    box.style.width = 'min(720px, 100%)';
    box.style.background = 'rgba(14, 16, 20, 0.97)';
    box.style.border = '1px solid rgba(255, 255, 255, 0.08)';
    box.style.borderRadius = '16px';
    box.style.boxShadow = '0 24px 64px rgba(0, 0, 0, 0.5)';
    box.style.padding = '28px';
    box.style.color = '#edf4ff';
    box.style.borderTop = '1px solid rgba(255, 102, 0, 0.26)';

    const header = document.createElement('div');
    header.style.display = 'flex';
    header.style.alignItems = 'center';
    header.style.gap = '12px';
    header.style.marginBottom = '18px';

    const iconWrap = document.createElement('div');
    iconWrap.style.width = '40px';
    iconWrap.style.height = '40px';
    iconWrap.style.borderRadius = '8px';
    iconWrap.style.background = 'rgba(255, 102, 0, 0.08)';
    iconWrap.style.border = '1px solid rgba(255, 102, 0, 0.16)';
    iconWrap.style.display = 'flex';
    iconWrap.style.alignItems = 'center';
    iconWrap.style.justifyContent = 'center';
    iconWrap.style.color = 'var(--color-principal, #ff6600)';
    iconWrap.style.flexShrink = '0';

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.innerHTML = '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line>';
    iconWrap.appendChild(svg);

    const title = document.createElement('div');
    title.textContent = t('biblioteca.dependencias.titulo');
    title.style.fontFamily = 'Inter, system-ui, sans-serif';
    title.style.fontSize = '1.35rem';
    title.style.fontWeight = '700';
    title.style.letterSpacing = '0.04em';
    title.style.color = '#f2f6ff';
    title.style.lineHeight = '1.3';

    header.appendChild(iconWrap);
    header.appendChild(title);

    const text = document.createElement('p');
    text.textContent = t('biblioteca.dependencias.mensaje');
    text.style.margin = '0 0 18px';
    text.style.fontSize = '0.95rem';
    text.style.lineHeight = '1.6';
    text.style.fontWeight = '300';
    text.style.color = 'rgba(237, 244, 255, 0.78)';

    const codeWrap = document.createElement('div');
    codeWrap.style.background = 'rgba(255,255,255,0.03)';
    codeWrap.style.border = '1px solid rgba(255,255,255,0.08)';
    codeWrap.style.borderRadius = '10px';
    codeWrap.style.padding = '12px';
    codeWrap.style.marginBottom = '18px';
    codeWrap.style.overflowX = 'auto';

    const commandText = document.createElement('pre');
    commandText.textContent = getAnkerGamesInstallCommand();
    commandText.style.margin = '0';
    commandText.style.whiteSpace = 'pre-wrap';
    commandText.style.wordBreak = 'break-word';
    commandText.style.fontFamily = 'Consolas, monospace';
    commandText.style.fontSize = '13px';
    commandText.style.color = '#ffb980';

    const actions = document.createElement('div');
    actions.style.display = 'flex';
    actions.style.gap = '10px';
    actions.style.justifyContent = 'flex-end';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.textContent = t('biblioteca.dependencias.copiar');
    copyBtn.style.background = 'rgba(255, 102, 0, 0.12)';
    copyBtn.style.border = '1px solid rgba(255, 102, 0, 0.3)';
    copyBtn.style.borderRadius = '8px';
    copyBtn.style.color = '#ffb980';
    copyBtn.style.padding = '10px 18px';
    copyBtn.style.cursor = 'pointer';
    copyBtn.style.fontWeight = '600';
    copyBtn.style.transition = 'all 180ms ease';
    copyBtn.addEventListener('mouseenter', () => {
        copyBtn.style.background = 'rgba(255, 102, 0, 0.22)';
    });
    copyBtn.addEventListener('mouseleave', () => {
        copyBtn.style.background = 'rgba(255, 102, 0, 0.12)';
    });
    copyBtn.addEventListener('click', async () => {
        const textToCopy = getAnkerGamesInstallCommand();
        try {
            if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(textToCopy);
            } else {
                const temp = document.createElement('textarea');
                temp.value = textToCopy;
                temp.setAttribute('readonly', '');
                temp.style.position = 'fixed';
                temp.style.left = '-9999px';
                document.body.appendChild(temp);
                temp.select();
                document.execCommand('copy');
                temp.remove();
            }
            copyBtn.textContent = t('biblioteca.dependencias.copiado');
            setTimeout(() => { copyBtn.textContent = t('biblioteca.dependencias.copiar'); }, 1400);
        } catch (error) {
            console.warn('[biblioteca] No se pudo copiar el comando:', error);
            copyBtn.textContent = t('comun.noCopiar');
        }
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = t('biblioteca.dependencias.cerrar');
    closeBtn.style.background = 'rgba(255,255,255,0.04)';
    closeBtn.style.border = '1px solid rgba(255,255,255,0.12)';
    closeBtn.style.borderRadius = '8px';
    closeBtn.style.color = '#edf4ff';
    closeBtn.style.padding = '10px 18px';
    closeBtn.style.cursor = 'pointer';
    closeBtn.style.fontWeight = '500';
    closeBtn.addEventListener('click', () => modal.remove());

    actions.appendChild(closeBtn);
    actions.appendChild(copyBtn);
    codeWrap.appendChild(commandText);
    box.appendChild(header);
    box.appendChild(text);
    box.appendChild(codeWrap);
    box.appendChild(actions);
    modal.appendChild(box);
    document.body.appendChild(modal);
}

function normalizeMediaUrl(url) {
    if (!url) return '';
    const valor = String(url).trim();
    if (!valor) return '';

    if (/^(https?:|file:|data:|blob:)/i.test(valor)) return valor;
    if (/^[a-zA-Z]:[\\/]/.test(valor)) return `file:///${valor.replace(/\\/g, '/')}`;
    if (valor.startsWith('\\\\')) return `file:${valor.replace(/\\/g, '/')}`;
    if (valor.startsWith('/')) return `file://${valor}`;
    return valor;
}

function formatHoras(horas) {
    const valor = Number(horas) || 0;
    if (valor <= 0) return '0h';
    if (valor < 1) {
        const minutos = Math.max(1, Math.round(valor * 60));
        return `${minutos}min`;
    }
    let redondeado = Math.round(valor * 10) / 10;
    if (redondeado === 0) redondeado = 0.1;
    return `${redondeado}h`;
}

function updateLibraryTotalCount(total) {
    const countEl = document.getElementById('library-total-count');
    if (!countEl) return;
    const value = Math.max(0, Number(total) || 0);
    const suffix = t('biblioteca.juegos-label') || 'juegos';
    countEl.textContent = `${value} ${suffix}`;
}

function renderLibraryCategories() {
    const container = document.getElementById('library-categories');
    if (!container) return;
    container.setAttribute('aria-label', t('biblioteca.categorias.titulo') || 'Game categories');

    const list = document.getElementById('library-category-list');
    const overflow = document.getElementById('library-category-overflow');
    const filterButton = document.getElementById('library-category-filter');
    const menu = document.getElementById('library-category-menu');
    const overflowCount = document.getElementById('library-category-overflow-count');
    if (!list || !overflow || !filterButton || !menu || !overflowCount) return;
    filterButton.setAttribute('aria-label', t('biblioteca.categorias.filtro') || 'More categories');
    const menuWasOpen = !menu.hidden;

    const genres = new Map();
    todosLosJuegos.forEach((juego) => {
        const genre = String(juego?.genero || '').trim();
        if (!genre) return;
        const key = genre.toLocaleLowerCase();
        const entry = genres.get(key) || { name: genre, count: 0 };
        entry.count += 1;
        genres.set(key, entry);
    });

    const allCategory = {
        name: t('biblioteca.categorias.todos') || 'All games',
        count: todosLosJuegos.length,
        value: ''
    };
    const sortedGenres = [...genres.values()]
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
        .map(({ name, count }) => ({ name, count, value: name }));
    const assignments = getGameCategoryAssignments();
    const customGenres = getCustomCategoriesForLibrary()
        .map(({ name, key }) => ({
            name,
            count: todosLosJuegos.filter(juego =>
                (assignments[String(juego.id)] || []).includes(key)
            ).length,
            value: name,
            custom: true
        }));
    const availableCategories = [...sortedGenres, ...customGenres];
    const favorites = getFavoriteGenres();
    const hiddenGenres = getHiddenGenres();
    const availableGenreKeys = new Set(availableCategories.map(category => category.value.toLocaleLowerCase()));
    const validFavorites = new Set([...favorites].filter(genre => availableGenreKeys.has(genre)));
    if (validFavorites.size !== favorites.size) saveFavoriteGenres(validFavorites);
    const validHiddenGenres = new Set([...hiddenGenres].filter(genre => availableGenreKeys.has(genre)));
    if (validHiddenGenres.size !== hiddenGenres.size) saveHiddenGenres(validHiddenGenres);

    if (libraryPagingState.genre && !availableGenreKeys.has(libraryPagingState.genre.toLocaleLowerCase())) {
        libraryPagingState.genre = '';
    }

    const savedOrder = getCategoryOrder();
    const savedOrderIndex = new Map(savedOrder.map((key, index) => [key, index]));
    const orderedGenres = [...availableCategories].sort((a, b) => {
        const indexA = savedOrderIndex.get(a.value.toLocaleLowerCase());
        const indexB = savedOrderIndex.get(b.value.toLocaleLowerCase());
        if (indexA === undefined && indexB === undefined) {
            return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
        }
        if (indexA === undefined) return 1;
        if (indexB === undefined) return -1;
        return indexA - indexB;
    });
    const categories = [allCategory, ...orderedGenres];
    const visibleCategories = [
        allCategory,
        ...orderedGenres.filter(category =>
            validFavorites.has(category.value.toLocaleLowerCase()) &&
            !validHiddenGenres.has(category.value.toLocaleLowerCase())
        ),
        ...orderedGenres.filter(category =>
            !validFavorites.has(category.value.toLocaleLowerCase()) &&
            !validHiddenGenres.has(category.value.toLocaleLowerCase())
        )
    ];

    const createCategoryButton = (category) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'library-category focusable';
        const isActive = category.value.toLocaleLowerCase() === libraryPagingState.genre.toLocaleLowerCase();
        button.classList.toggle('active', isActive);
        button.setAttribute('aria-pressed', button.classList.contains('active') ? 'true' : 'false');
        button.dataset.genre = category.value;
        if (category.custom) {
            button.dataset.customCategory = 'true';
            button.addEventListener('dragover', (event) => {
                if (!Array.from(event.dataTransfer?.types || []).includes('application/x-project-lightning-game-id')) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'copy';
                button.classList.add('drag-over');
            });
            button.addEventListener('dragleave', (event) => {
                if (!button.contains(event.relatedTarget)) button.classList.remove('drag-over');
            });
            button.addEventListener('drop', (event) => {
                event.preventDefault();
                event.stopPropagation();
                button.classList.remove('drag-over');
                const gameId = event.dataTransfer?.getData('application/x-project-lightning-game-id');
                if (!gameId) return;
                if (addGameToCustomCategory(gameId, category.value.toLocaleLowerCase())) {
                    renderLibraryCategories();
                    renderGrid(todosLosJuegos, libraryPagingState.query);
                }
            });
        }

        const name = document.createElement('span');
        name.textContent = category.name;
        button.appendChild(name);
        button.title = category.name;

        const count = document.createElement('span');
        count.className = 'library-category-count';
        count.textContent = String(category.count);
        button.appendChild(count);

        button.addEventListener('click', () => {
            libraryPagingState.genre = category.value;
            libraryPagingState.page = 0;
            menu.hidden = true;
            filterButton.setAttribute('aria-expanded', 'false');
            list.querySelectorAll('.library-category').forEach((item) => {
                const active = item.dataset.genre.toLocaleLowerCase() === libraryPagingState.genre.toLocaleLowerCase();
                item.classList.toggle('active', active);
                item.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
            menu.querySelectorAll('.library-category').forEach((item) => {
                const active = item.dataset.genre.toLocaleLowerCase() === libraryPagingState.genre.toLocaleLowerCase();
                item.classList.toggle('active', active);
                item.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
            renderGrid(todosLosJuegos, libraryPagingState.query);
            if (menu.contains(button)) filterButton.focus();
        });

        return button;
    };

    let draggedCategoryKey = '';
    const categoryButtons = visibleCategories.map(category => ({ category, button: createCategoryButton(category) }));
    const menuRows = categories.map((category) => {
        const row = document.createElement('div');
        row.className = 'library-category-menu-row';
        const key = category.value.toLocaleLowerCase();
        row.dataset.genre = key;
        row.dataset.categoryValue = category.value;

        const isAll = category.value === '';
        if (!isAll) {
            const dragHandle = document.createElement('button');
            dragHandle.type = 'button';
            dragHandle.className = 'library-category-drag focusable';
            dragHandle.draggable = true;
            dragHandle.innerHTML = '<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true"><circle cx="5" cy="3" r="1.2"/><circle cx="11" cy="3" r="1.2"/><circle cx="5" cy="8" r="1.2"/><circle cx="11" cy="8" r="1.2"/><circle cx="5" cy="13" r="1.2"/><circle cx="11" cy="13" r="1.2"/></svg>';
            dragHandle.setAttribute('aria-label', t('biblioteca.categorias.mover') || 'Move category');
            dragHandle.title = dragHandle.getAttribute('aria-label');
            dragHandle.addEventListener('dragstart', (event) => {
                event.stopPropagation();
                stopCategoryAutoScroll();
                draggedCategoryKey = key;
                event.dataTransfer?.setData('text/plain', key);
                if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
                row.classList.add('dragging');
            });
            dragHandle.addEventListener('dragend', () => {
                stopCategoryAutoScroll();
                categoryDragPointerY = null;
                draggedCategoryKey = '';
                row.classList.remove('dragging');
                menu.querySelectorAll('.drop-before, .drop-after')
                    .forEach(item => item.classList.remove('drop-before', 'drop-after'));
            });
            dragHandle.addEventListener('keydown', (event) => {
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                event.preventDefault();
                event.stopPropagation();
                const rows = [...menu.querySelectorAll('.library-category-menu-row:not([data-genre=""])')];
                const index = rows.indexOf(row);
                const nextIndex = index + (event.key === 'ArrowUp' ? -1 : 1);
                if (nextIndex < 0 || nextIndex >= rows.length) return;
                const reordered = rows.map(item => item.dataset.genre);
                [reordered[index], reordered[nextIndex]] = [reordered[nextIndex], reordered[index]];
                saveCategoryOrder(reordered);
                renderLibraryCategories();
                menu.hidden = false;
                filterButton.setAttribute('aria-expanded', 'true');
                [...menu.querySelectorAll('.library-category-drag')]
                    .find(handle => handle.dataset.genreKey === key)?.focus();
                if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
            });
            row.appendChild(dragHandle);
            dragHandle.dataset.genreKey = key;
        }

        row.appendChild(createCategoryButton(category));

        const isFavorite = isAll || validFavorites.has(category.value.toLocaleLowerCase());
        const favoriteButton = document.createElement('button');
        favoriteButton.type = 'button';
        favoriteButton.className = 'library-category-star focusable';
        favoriteButton.textContent = isFavorite ? '★' : '☆';
        favoriteButton.setAttribute('aria-pressed', isFavorite ? 'true' : 'false');
        favoriteButton.setAttribute('aria-label', isAll
            ? (t('biblioteca.categorias.todos-favorito') || 'All games is always a favorite')
            : isFavorite
                ? (t('biblioteca.categorias.quitar-favorito') || 'Remove from favorites')
                : (t('biblioteca.categorias.marcar-favorito') || 'Add to favorites'));
        favoriteButton.title = favoriteButton.getAttribute('aria-label');
        favoriteButton.disabled = isAll;
        if (isFavorite) favoriteButton.classList.add('favorite');
        if (isAll) favoriteButton.classList.add('locked');

        if (!isAll) {
            favoriteButton.addEventListener('click', (event) => {
                event.stopPropagation();
                const shouldKeepMenuOpen = !menu.hidden;
                const key = category.value.toLocaleLowerCase();
                if (validFavorites.has(key)) validFavorites.delete(key);
                else validFavorites.add(key);
                saveFavoriteGenres(validFavorites);
                renderLibraryCategories();
                if (shouldKeepMenuOpen) {
                    menu.hidden = false;
                    filterButton.setAttribute('aria-expanded', 'true');
                    const categoryRow = [...menu.children].find((item) =>
                        item.querySelector('.library-category')?.dataset.genre.toLocaleLowerCase() === key
                    );
                    categoryRow?.querySelector('.library-category-star')?.focus();
                }
                if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
            });
        }

        row.appendChild(favoriteButton);

        const isHidden = !isAll && validHiddenGenres.has(key);
        const visibilityButton = document.createElement('button');
        visibilityButton.type = 'button';
        visibilityButton.className = 'library-category-visibility focusable';
        visibilityButton.innerHTML = isHidden
            ? '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3l18 18"/><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.2A10.9 10.9 0 0 1 12 5c5 0 9 5 9 7a9.7 9.7 0 0 1-2.1 3.2M6.2 6.2C3.9 7.7 3 10.1 3 12c0 2 4 7 9 7 1 0 2-.2 2.9-.6"/></svg>'
            : '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>';
        const visibilityLabel = isAll
            ? (t('biblioteca.categorias.todos-visible') || 'All games is always visible')
            : isHidden
                ? (t('biblioteca.categorias.mostrar-categoria') || 'Show category in the bar')
                : (t('biblioteca.categorias.ocultar-categoria') || 'Hide category from the bar');
        visibilityButton.setAttribute('aria-label', visibilityLabel);
        visibilityButton.setAttribute('title', visibilityLabel);
        visibilityButton.setAttribute('aria-pressed', isHidden ? 'true' : 'false');
        visibilityButton.disabled = isAll;
        if (isHidden) visibilityButton.classList.add('hidden');
        if (isAll) visibilityButton.classList.add('locked');

        if (!isAll) {
            visibilityButton.addEventListener('click', (event) => {
                event.stopPropagation();
                const shouldKeepMenuOpen = !menu.hidden;
                if (validHiddenGenres.has(key)) validHiddenGenres.delete(key);
                else validHiddenGenres.add(key);
                saveHiddenGenres(validHiddenGenres);
                renderLibraryCategories();
                if (shouldKeepMenuOpen) {
                    menu.hidden = false;
                    filterButton.setAttribute('aria-expanded', 'true');
                    const categoryRow = [...menu.children].find((item) =>
                        item.querySelector('.library-category')?.dataset.genre.toLocaleLowerCase() === key
                    );
                    categoryRow?.querySelector('.library-category-visibility')?.focus();
                }
                if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
            });
        }

        row.appendChild(visibilityButton);

        if (category.custom) {
            const renameButton = document.createElement('button');
            renameButton.type = 'button';
            renameButton.className = 'library-category-rename focusable';
            renameButton.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z"/></svg>';
            const renameLabel = t('biblioteca.categorias.renombrar') || 'Rename custom category';
            renameButton.setAttribute('aria-label', renameLabel);
            renameButton.title = renameLabel;
            renameButton.addEventListener('click', (event) => {
                event.stopPropagation();
                editingCustomCategoryKey = key;
                editingCustomCategoryName = category.name;
                isCategoryCreateOpen = true;
                createInput.value = category.name;
                createInput.placeholder = t('biblioteca.categorias.renombrar-placeholder') || 'Enter a new category name';
                createInput.setAttribute('aria-label', createInput.placeholder);
                createError.textContent = '';
                saveButton.disabled = false;
                addCategoryButton.hidden = true;
                createForm.hidden = false;
                createInput.focus();
                createInput.select();
                if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
            });
            row.appendChild(renameButton);

            const deleteButton = document.createElement('button');
            deleteButton.type = 'button';
            deleteButton.className = 'library-category-delete focusable';
            deleteButton.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m19 6-1 14H6L5 6"/><path d="M10 11v5m4-5v5"/></svg>';
            const deleteLabel = t('biblioteca.categorias.eliminar') || 'Delete custom category';
            deleteButton.setAttribute('aria-label', deleteLabel);
            deleteButton.title = deleteLabel;
            deleteButton.addEventListener('click', (event) => {
                event.stopPropagation();
                const key = category.value.toLocaleLowerCase();
                saveCustomGenres(getCustomGenres().filter(name => name.toLocaleLowerCase() !== key));
                validFavorites.delete(key);
                validHiddenGenres.delete(key);
                saveCategoryOrder(getCategoryOrder().filter(genre => genre !== key));
                const assignments = getGameCategoryAssignments();
                Object.keys(assignments).forEach(gameId => {
                    assignments[gameId] = assignments[gameId].filter(assignedKey => assignedKey !== key);
                    if (!assignments[gameId].length) delete assignments[gameId];
                });
                saveGameCategoryAssignments(assignments);
                const categoryOrders = getCustomCategoryGameOrders();
                delete categoryOrders[key];
                saveCustomCategoryGameOrders(categoryOrders);
                saveFavoriteGenres(validFavorites);
                saveHiddenGenres(validHiddenGenres);
                if (libraryPagingState.genre.toLocaleLowerCase() === key) {
                    libraryPagingState.genre = '';
                    libraryPagingState.page = 0;
                    renderGrid(todosLosJuegos, libraryPagingState.query);
                }

                const shouldKeepMenuOpen = !menu.hidden;
                renderLibraryCategories();
                if (shouldKeepMenuOpen) {
                    menu.hidden = false;
                    filterButton.setAttribute('aria-expanded', 'true');
                    menu.querySelector('.library-category-add')?.focus();
                }
                if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
            });
            row.appendChild(deleteButton);
        }

        return row;
    });
    menu.replaceChildren(...menuRows);
    let categoryAutoScrollFrame = 0;
    let categoryDragPointerY = null;
    const stopCategoryAutoScroll = () => {
        if (categoryAutoScrollFrame) cancelAnimationFrame(categoryAutoScrollFrame);
        categoryAutoScrollFrame = 0;
    };
    const autoScrollCategoriesAtPointer = () => {
        categoryAutoScrollFrame = 0;
        if (!draggedCategoryKey || categoryDragPointerY === null) return;

        const rect = menu.getBoundingClientRect();
        const edgeSize = 48;
        let direction = 0;
        let proximity = 0;
        if (categoryDragPointerY < rect.top + edgeSize) {
            direction = -1;
            proximity = Math.min(1, (rect.top + edgeSize - categoryDragPointerY) / edgeSize);
        } else if (categoryDragPointerY > rect.bottom - edgeSize) {
            direction = 1;
            proximity = Math.min(1, (categoryDragPointerY - (rect.bottom - edgeSize)) / edgeSize);
        }

        const atTop = menu.scrollTop <= 0;
        const atBottom = menu.scrollTop + menu.clientHeight >= menu.scrollHeight - 1;
        if (!direction || (direction < 0 && atTop) || (direction > 0 && atBottom)) return;

        menu.scrollTop += direction * Math.max(1, Math.ceil(proximity * 4));
        categoryAutoScrollFrame = requestAnimationFrame(autoScrollCategoriesAtPointer);
    };
    const updateCategoryAutoScroll = (pointerY) => {
        categoryDragPointerY = pointerY;
        stopCategoryAutoScroll();
        autoScrollCategoriesAtPointer();
    };
    const getRowsForReordering = () => [...menu.querySelectorAll('.library-category-menu-row:not([data-genre=""])')];
    const clearDropIndicators = () => {
        menu.querySelectorAll('.drop-before, .drop-after')
            .forEach(item => item.classList.remove('drop-before', 'drop-after'));
    };
    const getDropPosition = (clientY, rows) => {
        const remainingRows = rows.filter(item => item.dataset.genre !== draggedCategoryKey);
        const insertBefore = remainingRows.find(item => {
            const rect = item.getBoundingClientRect();
            return clientY < rect.top + rect.height / 2;
        });
        return { remainingRows, insertBefore };
    };

    menu.ondragover = (event) => {
        if (!draggedCategoryKey) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        updateCategoryAutoScroll(event.clientY);
        clearDropIndicators();
        const { remainingRows, insertBefore } = getDropPosition(event.clientY, getRowsForReordering());
        if (insertBefore) {
            insertBefore.classList.add('drop-before');
        } else {
            remainingRows[remainingRows.length - 1]?.classList.add('drop-after');
        }
    };
    menu.ondragleave = (event) => {
        if (!menu.contains(event.relatedTarget)) {
            clearDropIndicators();
            stopCategoryAutoScroll();
            categoryDragPointerY = null;
        }
    };
    menu.ondrop = (event) => {
        if (!draggedCategoryKey) return;
        event.preventDefault();
        event.stopPropagation();
        stopCategoryAutoScroll();
        categoryDragPointerY = null;
        const draggedKey = event.dataTransfer?.getData('text/plain') || draggedCategoryKey;
        const rows = getRowsForReordering();
        if (!rows.some(item => item.dataset.genre === draggedKey)) return;

        const { remainingRows, insertBefore } = getDropPosition(event.clientY, rows);
        const reordered = remainingRows.map(item => item.dataset.genre);
        const insertIndex = insertBefore ? reordered.indexOf(insertBefore.dataset.genre) : reordered.length;
        reordered.splice(insertIndex, 0, draggedKey);
        const currentOrder = rows.map(item => item.dataset.genre);
        if (reordered.every((key, index) => key === currentOrder[index])) return;

        saveCategoryOrder(reordered);
        renderLibraryCategories();
        menu.hidden = false;
        filterButton.setAttribute('aria-expanded', 'true');
        [...menu.querySelectorAll('.library-category-drag')]
            .find(handle => handle.dataset.genreKey === draggedKey)?.focus();
        if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
    };

    const addCategoryButton = document.createElement('button');
    addCategoryButton.type = 'button';
    addCategoryButton.className = 'library-category-add focusable';
    addCategoryButton.innerHTML = `<span class="library-category-add-icon" aria-hidden="true">+</span><span>${t('biblioteca.categorias.anadir') || 'Add category'}</span>`;
    addCategoryButton.hidden = isCategoryCreateOpen;
    addCategoryButton.addEventListener('click', (event) => {
        event.stopPropagation();
        editingCustomCategoryKey = '';
        editingCustomCategoryName = '';
        createInput.value = '';
        saveButton.disabled = true;
        createInput.placeholder = t('biblioteca.categorias.nueva-placeholder') || 'New category name';
        createInput.setAttribute('aria-label', createInput.placeholder);
        createError.textContent = '';
        isCategoryCreateOpen = true;
        addCategoryButton.hidden = true;
        createForm.hidden = false;
        createInput.focus();
        if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
    });

    const createForm = document.createElement('form');
    createForm.className = 'library-category-create';
    createForm.hidden = !isCategoryCreateOpen;
    const createInput = document.createElement('input');
    createInput.type = 'text';
    createInput.className = 'library-category-create-input';
    createInput.value = editingCustomCategoryKey ? editingCustomCategoryName : '';
    createInput.placeholder = editingCustomCategoryKey
        ? (t('biblioteca.categorias.renombrar-placeholder') || 'Enter a new category name')
        : (t('biblioteca.categorias.nueva-placeholder') || 'New category name');
    createInput.setAttribute('aria-label', createInput.placeholder);
    const saveButton = document.createElement('button');
    saveButton.type = 'submit';
    saveButton.className = 'library-category-create-action save focusable';
    saveButton.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>';
    saveButton.disabled = !createInput.value.trim();
    saveButton.setAttribute('aria-label', t('biblioteca.categorias.guardar') || 'Save category');
    saveButton.title = saveButton.getAttribute('aria-label');
    const cancelButton = document.createElement('button');
    cancelButton.type = 'button';
    cancelButton.className = 'library-category-create-action cancel focusable';
    cancelButton.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';
    cancelButton.setAttribute('aria-label', t('biblioteca.categorias.cancelar') || 'Cancel');
    cancelButton.title = cancelButton.getAttribute('aria-label');
    const createError = document.createElement('div');
    createError.className = 'library-category-create-error';
    createError.setAttribute('role', 'status');
    createForm.append(createInput, saveButton, cancelButton, createError);

    createForm.addEventListener('submit', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const name = createInput.value.trim();
        if (!name) {
            saveButton.disabled = true;
            createInput.focus();
            return;
        }

        const normalized = name.toLocaleLowerCase();
        if (availableCategories.some(category =>
            category.value.toLocaleLowerCase() === normalized &&
            category.value.toLocaleLowerCase() !== editingCustomCategoryKey
        )) {
            createError.textContent = t('biblioteca.categorias.duplicada') || 'This category already exists';
            createInput.focus();
            return;
        }

        if (editingCustomCategoryKey) {
            const oldKey = editingCustomCategoryKey;
            if (!renameCustomCategory(oldKey, name)) {
                createError.textContent = t('biblioteca.categorias.error-renombrar') || 'Could not rename this category';
                createInput.focus();
                return;
            }
            editingCustomCategoryKey = '';
            editingCustomCategoryName = '';
            createInput.value = '';
            isCategoryCreateOpen = false;
            renderLibraryCategories();
            menu.hidden = false;
            filterButton.setAttribute('aria-expanded', 'true');
            const renamedRow = [...menu.querySelectorAll('.library-category-menu-row')]
                .find(item => item.dataset.genre === normalized);
            renamedRow?.querySelector('.library-category')?.focus();
            if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
            return;
        }

        saveCustomGenres([...getCustomGenres(), name]);
        createInput.value = '';
        isCategoryCreateOpen = false;
        renderLibraryCategories();
        menu.hidden = false;
        filterButton.setAttribute('aria-expanded', 'true');
        menu.querySelector('.library-category-create-input')?.focus();
        if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
    });

    createInput.addEventListener('input', () => {
        if (editingCustomCategoryKey) editingCustomCategoryName = createInput.value;
        saveButton.disabled = !createInput.value.trim();
        createError.textContent = '';
    });
    cancelButton.addEventListener('click', (event) => {
        event.stopPropagation();
        editingCustomCategoryKey = '';
        editingCustomCategoryName = '';
        createInput.value = '';
        saveButton.disabled = true;
        createInput.placeholder = t('biblioteca.categorias.nueva-placeholder') || 'New category name';
        createInput.setAttribute('aria-label', createInput.placeholder);
        createError.textContent = '';
        isCategoryCreateOpen = false;
        createForm.hidden = true;
        addCategoryButton.hidden = false;
        addCategoryButton.focus();
        if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
    });

    createInput.addEventListener('click', event => event.stopPropagation());
    createForm.addEventListener('click', event => event.stopPropagation());
    menu.appendChild(addCategoryButton);
    menu.appendChild(createForm);

    const measureTray = document.createElement('div');
    measureTray.className = 'library-category-measure';
    categoryButtons.forEach(({ button }) => measureTray.appendChild(button));
    container.appendChild(measureTray);
    const widths = categoryButtons.map(({ button }) => button.getBoundingClientRect().width);
    const availableWidth = container.clientWidth;
    const gap = 7;
    const filterWidth = filterButton.getBoundingClientRect().width || 38;
    const remainingWidth = Math.max(0, availableWidth - filterWidth - gap);
    const visibleIndexes = categoryButtons.length ? [0] : [];
    let usedWidth = widths[0] || 0;
    const addVisibleCategory = (index) => {
        const nextWidth = widths[index] + gap;
        if (usedWidth + nextWidth > remainingWidth) return;
        usedWidth += nextWidth;
        visibleIndexes.push(index);
    };
    const favoriteCount = visibleCategories.slice(1)
        .filter(category => validFavorites.has(category.value.toLocaleLowerCase())).length;
    for (let index = 1; index <= favoriteCount; index += 1) addVisibleCategory(index);
    for (let index = favoriteCount + 1; index < categoryButtons.length; index += 1) addVisibleCategory(index);

    measureTray.remove();
    const visibleIndexSet = new Set(visibleIndexes);
    list.replaceChildren(...visibleIndexes.map(index => categoryButtons[index].button));

    const hiddenCount = categoryButtons.length - visibleIndexes.length;
    overflow.style.display = 'block';
    overflowCount.textContent = hiddenCount ? String(hiddenCount) : '';
    const activeIsHidden = categoryButtons.some(({ category }, index) =>
        !visibleIndexSet.has(index) && category.value.toLocaleLowerCase() === libraryPagingState.genre.toLocaleLowerCase()
    );
    filterButton.classList.toggle('active', activeIsHidden);
    menu.hidden = !menuWasOpen;
    filterButton.setAttribute('aria-expanded', menuWasOpen ? 'true' : 'false');

    if (!libraryCategoryResizeObserver && typeof ResizeObserver !== 'undefined') {
        libraryCategoryResizeObserver = new ResizeObserver(() => {
            if (!document.querySelector('[data-pagina="biblioteca"]')) return;
            renderLibraryCategories();
        });
        libraryCategoryResizeObserver.observe(container);
    }

    if (!libraryCategoryResizeBound) {
        libraryCategoryResizeBound = true;
        filterButton.addEventListener('click', (event) => {
            event.stopPropagation();
            menu.hidden = !menu.hidden;
            filterButton.setAttribute('aria-expanded', menu.hidden ? 'false' : 'true');
            if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
        });
        document.addEventListener('click', (event) => {
            if (event.composedPath().includes(container)) return;
            menu.hidden = true;
            filterButton.setAttribute('aria-expanded', 'false');
        });
        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape' || menu.hidden) return;
            menu.hidden = true;
            filterButton.setAttribute('aria-expanded', 'false');
            filterButton.focus();
        });
    }

    if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
}

// ─────────────────────────────────────────────────────────────
// DESCARGAS (Popup estilo ajustes)
// ─────────────────────────────────────────────────────────────
const descargasState = {
    sources: [],
    matchesMap: new Map(),
    providerConfigMap: new Map(),
    selectedSourceId: 'all',
    multiAll: false,
    juegoNombre: '',
    juegoId: null,
    invalidGofile: new Set(),
    coverUrl: ''
};

const DEFAULT_PROVIDER_CONFIGS = {
    gofile: { label: 'GoFile', cards_visible: true, cards_clickable: true, color: '#4fb0f7' },
    rootz: { label: 'Rootz', cards_visible: true, cards_clickable: true, color: '#ffffff' },
    buzzheavier: { label: 'Buzzheavier', cards_visible: true, cards_clickable: true, color: '#f4ad45' },
    'really fucking fast': { label: 'Really Fucking Fast', cards_visible: true, cards_clickable: true, color: '#e8395e' },
    megadb: { label: 'MegaDB', cards_visible: true, cards_clickable: true, color: '#fc7da7' },
    ankergames: { label: 'AnkerGames', cards_visible: true, cards_clickable: true, color: '#3b82f6' },
    pixeldrain: { label: 'Pixeldrain', cards_visible: true, cards_clickable: true, color: '#38bdf8' },
    torrent: { label: 'Torrent', cards_visible: true, cards_clickable: true, color: '#9ef0b8' }
};
const DOWNLOAD_WARNING_STORAGE_KEY = 'biblioteca-download-warning-dismissed';
let resolveDownloadWarning = null;
let downloadWarningReturnFocus = null;
let downloadWarningPreviousOverflow = '';

function tDesc(key) {
    return t(`biblioteca.descargas.${key}`) || key;
}

function formatTemplate(template, vars = {}) {
    return String(template || '').replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
}

// ══════════════════════════════════════════════
// [design] JUEGOS IMPORTADOS (Steam / Epic / GOG)
// Viven en userData/store-import.json, nunca en biblioteca.db.
// Sin store activado, esta parte no añade nada a la biblioteca.
// ══════════════════════════════════════════════
const STORE_FILTROS = ['all', 'lightning', 'steam', 'epic', 'gog', 'local', 'ocultos'];
let filtroStore = 'all';
// [design] jeux masqués (choix de l'utilisateur, ou appli qui n'est pas un jeu : Wallpaper Engine…)
let juegosOcultos = [];

function esJuegoImportado(juego) {
    return Boolean(juego && juego.origen_store);
}

function escapeHtml(valor) {
    return String(valor ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function monogramaDe(nombre) {
    const palabras = String(nombre || '').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
    if (!palabras.length) return '?';
    const letras = palabras.length === 1 ? palabras[0][0] : palabras[0][0] + palabras[1][0];
    return letras.toUpperCase();
}

function nombreStore(store) {
    return t(`importacion.stores.${store}`);
}

function formatTamano(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '';
    const lang = document.documentElement.lang || 'en';
    const gb = n / 1e9;
    const [valor, unidad] = gb >= 1 ? [gb, 'gigabyte'] : (n >= 1e6 ? [n / 1e6, 'megabyte'] : [n / 1e3, 'kilobyte']);
    try {
        return new Intl.NumberFormat(lang, { style: 'unit', unit: unidad, unitDisplay: 'short', maximumFractionDigits: 1 }).format(valor);
    } catch {
        return `${valor.toFixed(1)} ${{ gigabyte: 'GB', megabyte: 'MB', kilobyte: 'kB' }[unidad]}`;
    }
}

async function cargarJuegosImportados() {
    try {
        const lista = await window.api.ejecutarAsync('importacion:getJuegosBiblioteca', { incluirOcultos: true });
        return Array.isArray(lista) ? lista : [];
    } catch (err) {
        console.warn('[importacion] juegos importados no disponibles:', err);
        return [];
    }
}

function coincideFiltroStore(juego) {
    if (filtroStore === 'all' || filtroStore === 'ocultos') return true;
    if (filtroStore === 'lightning') return !esJuegoImportado(juego);
    return juego?.origen_store === filtroStore;
}

/** Portada de un juego importado: imagen si existe, si no (o si falla) monograma limpio. */
function htmlPortadaImportado(juego, clasesImg = '') {
    const cover = normalizeMediaUrl(juego.cover_url);
    const img = cover
        ? `<img src="${escapeHtml(cover)}" alt="${escapeHtml(juego.nombre)}" class="${clasesImg}" loading="lazy" onerror="this.parentElement.classList.add('has-monogram'); this.remove();">`
        : '';
    return `${img}<div class="lib-card-monogram" aria-hidden="true"><span>${escapeHtml(monogramaDe(juego.nombre))}</span></div>`;
}

function renderFiltrosStore(juegos) {
    const barra = document.getElementById('library-store-filters');
    if (!barra) return;
    const importados = juegos.filter(esJuegoImportado);
    barra.hidden = importados.length === 0 && juegosOcultos.length === 0;
    if (barra.hidden) { filtroStore = 'all'; return; }
    const cuenta = { all: juegos.length, lightning: juegos.length - importados.length, steam: 0, epic: 0, gog: 0, local: 0, ocultos: juegosOcultos.length };
    importados.forEach((j) => { if (cuenta[j.origen_store] !== undefined) cuenta[j.origen_store]++; });
    if (filtroStore !== 'all' && !cuenta[filtroStore]) filtroStore = 'all';
    barra.querySelectorAll('[data-store-filter]').forEach((btn) => {
        const clave = btn.dataset.storeFilter;
        btn.hidden = clave !== 'all' && !cuenta[clave];
        const activo = clave === filtroStore;
        btn.classList.toggle('is-active', activo);
        btn.setAttribute('aria-pressed', activo ? 'true' : 'false');
        const n = btn.querySelector('.lsf-count');
        if (n) n.textContent = String(cuenta[clave] || 0);
        btn.onclick = () => {
            filtroStore = clave;
            libraryPagingState.page = 0;
            renderFiltrosStore(todosLosJuegos);
            renderGrid(todosLosJuegos, libraryPagingState.query);
        };
    });
}

function irAImportacion() {
    if (window.navigateTo) window.navigateTo('../pages/importacion/importacion.html', 'importacion');
}

async function abrirCarpetaImportado(juego) {
    try {
        await window.api.ejecutarAsync('importacion:abrirCarpeta', juego.id);
    } catch (err) {
        console.error('[importacion] no se pudo abrir la carpeta:', err);
    }
}

function configurarBotonJugarImportado(btn, juego, label, icon) {
    const ausente = juego.estado_store !== 'instalado';
    const key = ausente ? 'importacion.estado.absent' : 'biblioteca.jugar';
    if (label) {
        label.setAttribute('data-i18n', key);
        label.textContent = t(key);
    }
    if (icon) {
        const iconConfig = getHeroMainButtonIconConfig('biblioteca.jugar');
        icon.setAttribute('viewBox', '0 0 24 24');
        icon.setAttribute('fill', iconConfig.fill);
        icon.setAttribute('stroke', iconConfig.stroke);
        icon.setAttribute('stroke-width', iconConfig.strokeWidth);
        icon.innerHTML = iconConfig.inner;
        icon.style.display = ausente ? 'none' : '';
    }
    btn.disabled = ausente;
    btn.setAttribute('aria-disabled', ausente ? 'true' : 'false');
    btn.onclick = () => lanzarJuegoImportado(juego);
}

async function lanzarJuegoImportado(juego, iniciarStore = false) {
    const btn = document.getElementById('lib-hero-play-btn');
    const label = btn?.querySelector('span[data-i18n]') || btn?.querySelector('span');
    let r;
    try {
        r = await window.api.ejecutarAsync('importacion:lanzar', { key: juego.id, iniciarStore });
    } catch (err) {
        console.error('[importacion] lanzamiento:', err);
        r = { ok: false, codigo: 'ERROR' };
    }
    if (r?.ok) {
        if (btn && label && String(juegoActualId) === String(juego.id)) {
            label.setAttribute('data-i18n', 'importacion.lanzando');
            label.textContent = t('importacion.lanzando');
            btn.disabled = true;
            setTimeout(() => {
                if (String(juegoActualId) === String(juego.id)) actualizarBotonJugar(juego);
            }, 5000);
        }
        return;
    }
    const tipo = { STORE_CERRADO: 'cerrado', STORE_AUSENTE: 'ausente', JUEGO_AUSENTE: 'juego-ausente', SIN_EJECUTABLE: 'sin-ejecutable' }[r?.codigo] || 'error';
    abrirModalStore(juego, tipo, r?.detalle || '');
}

function abrirModalStore(juego, tipo, detalle = '') {
    const modal = document.getElementById('store-launch-modal');
    if (!modal) return;
    const vars = { store: nombreStore(juego.origen_store), juego: juego.nombre, detalle };
    const set = (id, key) => {
        const el = document.getElementById(id);
        if (el) el.textContent = formatTemplate(t(key), vars);
    };
    modal.dataset.store = juego.origen_store;
    modal.dataset.tipo = tipo;
    const eyebrow = document.getElementById('sl-store');
    if (eyebrow) eyebrow.textContent = vars.store;
    set('sl-title', `importacion.modal.${tipo}-titulo`);
    set('sl-text', tipo === 'error' && detalle ? 'importacion.modal.error-detalle' : `importacion.modal.${tipo}-texto`);
    const confirmar = document.getElementById('sl-confirm');
    const cerrar = document.getElementById('sl-close');
    if (confirmar) {
        confirmar.hidden = tipo !== 'cerrado';
        confirmar.textContent = formatTemplate(t('importacion.modal.cerrado-confirmar'), vars);
        confirmar.onclick = () => {
            cerrarModalStore();
            lanzarJuegoImportado(juego, true);
        };
    }
    if (cerrar) {
        cerrar.textContent = t(tipo === 'cerrado' ? 'importacion.modal.cancelar' : 'importacion.modal.cerrar');
        cerrar.onclick = () => {
            cerrarModalStore();
            if (tipo === 'juego-ausente') initBiblioteca({ selectedGameId: juego.id });
        };
    }
    modal.hidden = false;
    const frame = document.getElementById('main-frame');
    if (frame) frame.style.overflow = 'hidden';
    const destino = (confirmar && !confirmar.hidden) ? confirmar : cerrar;
    setTimeout(() => {
        if (window.gamepadManager) {
            window.gamepadManager.updateNavigableElements();
            window.gamepadManager.setFocus?.(destino);
        }
        destino?.focus();
    }, 30);
}

function cerrarModalStore() {
    const modal = document.getElementById('store-launch-modal');
    if (modal) modal.hidden = true;
    const frame = document.getElementById('main-frame');
    if (frame) frame.style.overflow = 'auto';
    if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
    focusMainLibraryAction();
}

/** Ajustes del héroe para un juego importado (y vuelta a la normalidad para los demás). */
function aplicarHeroImportado(juego) {
    const importado = esJuegoImportado(juego);
    const heroLogo = document.getElementById('lib-hero-logo');
    const titulo = document.getElementById('lib-hero-title-fallback');
    const btnSettings = document.getElementById('lib-hero-settings-btn');
    const section = document.querySelector('.lib-hero-section');
    if (section) {
        if (importado) section.dataset.store = juego.origen_store;
        else delete section.dataset.store;
    }
    if (btnSettings) {
        const key = importado ? 'importacion.opciones.titulo' : 'biblioteca.configurar';
        btnSettings.setAttribute('data-i18n', key);
        btnSettings.title = t(key);
        btnSettings.disabled = false;
    }
    // Sin objeto para un juego lanzado por su store: acceso directo especial y tiempo de juego.
    const btnAcceso = document.getElementById('lib-hero-info-btn');
    const tiempo = document.getElementById('lib-hero-playtime');
    const sepTiempo = tiempo?.previousElementSibling?.classList.contains('lib-hero-meta-sep') ? tiempo.previousElementSibling : null;
    if (btnAcceso) btnAcceso.hidden = importado;
    if (tiempo) tiempo.hidden = importado;
    if (sepTiempo) sepTiempo.hidden = importado;
    // [rework] La visibilité logo/titre est gérée uniquement par activarHero (jeton anti-course) :
    // ne plus réafficher ici un logo sans src ni masquer le titre de secours.
    if (!importado) return;

    const vars = { store: nombreStore(juego.origen_store) };
    const heroDesc = document.getElementById('lib-hero-desc');
    const heroYear = document.getElementById('lib-hero-year');
    const heroGenre = document.getElementById('lib-hero-genre');
    const heroHours = document.getElementById('lib-hero-hours');
    const claveDesc = juego.origen_store === 'local'
        ? (juego.estado_store === 'instalado' ? 'importacion.hero.desc-local' : 'importacion.hero.desc-local-absent')
        : (juego.estado_store === 'instalado' ? 'importacion.hero.desc-instalado' : 'importacion.hero.desc-absent');
    if (heroDesc) heroDesc.textContent = formatTemplate(t(claveDesc), vars);
    if (heroYear) heroYear.textContent = vars.store;
    if (heroGenre) heroGenre.textContent = formatTamano(juego.tamano) || '—';
    if (heroHours) heroHours.textContent = '—';

    // [rework] Logo/titre : géré par activarHero (préchargement + jeton), plus de doublon ici.
    void heroLogo; void titulo;
    // Pas d'image résiduelle du jeu précédent : la cascade d'origine la remplace dès qu'une image charge.
    const heroArt = document.getElementById('lib-hero-art');
    const heroBg = document.getElementById('lib-hero-bg');
    if (heroArt) heroArt.removeAttribute('src');
    if (heroBg) heroBg.style.backgroundImage = 'none';
}

// ─── Options de lancement ───
async function cargarOpcionesNativo(id) {
    const el = document.getElementById('edit-game-args');
    if (!el) return;
    el.value = '';
    try { el.value = await window.api.ejecutarAsync('lanzamiento:get', `lightning:${id}`) || ''; }
    catch (err) { console.warn('[opciones] lectura imposible:', err); }
}

let juegoOpciones = null;
let juegoAjustesActual = null;   // [design] jeu natif ouvert dans ses réglages

async function abrirOpcionesJuego(juego) {
    const modal = document.getElementById('game-options-modal');
    if (!modal) return;
    juegoOpciones = juego;
    const store = juego.origen_store;
    modal.dataset.store = store;
    modal.dataset.key = String(juego.id || ''); // [design] vérification d'intégrité (integrity-panel.js)
    document.getElementById('go-store').textContent = nombreStore(store);
    document.getElementById('go-title').textContent = juego.nombre || '';
    const ayuda = document.getElementById('go-help');
    ayuda.setAttribute('data-i18n', `importacion.opciones.ayuda-${store}`);
    ayuda.textContent = t(`importacion.opciones.ayuda-${store}`);
    const status = document.getElementById('go-status');
    status.textContent = '';
    delete status.dataset.tono;
    const input = document.getElementById('go-args');
    input.value = '';
    try { input.value = await window.api.ejecutarAsync('lanzamiento:get', juego.id) || ''; }
    catch (err) { console.warn('[opciones] lectura imposible:', err); }
    document.getElementById('go-remove').hidden = store !== 'local';
    document.getElementById('go-folder').disabled = juego.estado_store !== 'instalado';
    pintarBotonOcultar(document.getElementById('go-hide'), juego);
    const nota = document.getElementById('go-hide-note');
    if (nota) nota.hidden = !(juego.oculto && juego.oculto_auto);
    modal.hidden = false;
    const frame = document.getElementById('main-frame');
    if (frame) frame.style.overflow = 'hidden';
    setTimeout(() => input.focus(), 30);
}

function cerrarOpcionesJuego() {
    const modal = document.getElementById('game-options-modal');
    if (modal) modal.hidden = true;
    const frame = document.getElementById('main-frame');
    if (frame) frame.style.overflow = 'auto';
    juegoOpciones = null;
    focusMainLibraryAction();
}

async function guardarOpcionesJuego() {
    if (!juegoOpciones) return;
    const status = document.getElementById('go-status');
    try {
        await window.api.ejecutarAsync('lanzamiento:set', { clave: juegoOpciones.id, texto: document.getElementById('go-args').value });
        status.dataset.tono = 'ok';
        status.textContent = t('importacion.opciones.guardado');
        setTimeout(cerrarOpcionesJuego, 600);
    } catch (err) {
        status.dataset.tono = 'error';
        status.textContent = formatTemplate(t('importacion.opciones.error'), { detalle: String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
    }
}

async function quitarJuegoLocal() {
    if (!juegoOpciones || juegoOpciones.origen_store !== 'local') return;
    const key = juegoOpciones.id;
    try { await window.api.ejecutarAsync('importacion:quitarLocal', key); } catch (err) { console.error('[opciones] retrait:', err); }
    cerrarOpcionesJuego();
    await initBiblioteca({ selectedGameId: null });
}

// ─── Masquer / réafficher un jeu ───
function pintarBotonOcultar(btn, juego) {
    if (!btn) return;
    const clave = juego?.oculto ? 'ocultos.mostrar' : 'ocultos.ocultar';
    btn.setAttribute('data-i18n', clave);
    btn.textContent = t(clave);
    btn.setAttribute('aria-pressed', juego?.oculto ? 'true' : 'false');
}

async function alternarOculto(juego, { nativo }) {
    if (!juego) return false;
    try {
        await window.api.ejecutarAsync('importacion:setOculto', { clave: juego.id, nativo, oculto: !juego.oculto });
        return true;
    } catch (err) {
        console.error('[ocultos] changement impossible:', err);
        return false;
    }
}

document.getElementById('go-hide')?.addEventListener('click', async () => {
    const juego = juegoOpciones;
    if (!(await alternarOculto(juego, { nativo: false }))) return;
    cerrarOpcionesJuego();
    await initBiblioteca({ selectedGameId: juego.oculto ? juego.id : null });
});

document.getElementById('edit-game-hide')?.addEventListener('click', async () => {
    const juego = juegoAjustesActual;
    if (!(await alternarOculto(juego, { nativo: true }))) return;
    cerrarModal();
    await initBiblioteca({ selectedGameId: juego.oculto ? juego.id : null });
});

document.getElementById('go-save')?.addEventListener('click', guardarOpcionesJuego);
document.getElementById('go-cancel')?.addEventListener('click', cerrarOpcionesJuego);
document.getElementById('go-folder')?.addEventListener('click', () => { if (juegoOpciones) abrirCarpetaImportado(juegoOpciones); });
document.getElementById('go-remove')?.addEventListener('click', quitarJuegoLocal);
document.getElementById('go-args')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') guardarOpcionesJuego(); if (e.key === 'Escape') cerrarOpcionesJuego(); });

document.getElementById('library-import-btn')?.addEventListener('click', irAImportacion);
document.getElementById('empty-import-btn')?.addEventListener('click', irAImportacion);

function normalizeText(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        // Keep possessives as one token: "darwin's" -> "darwins"
        .replace(/([a-z])['’]s\b/g, '$1s')
        // Join acronyms like "R.E.P.O" -> "repo" to avoid matching single-letter tokens.
        // Important: only join letter acronyms, not numeric versions like "0.2.2".
        .replace(/([a-z])\.(?=[a-z])/g, '$1')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function isHiddenInstallOption(title) {
    const normalized = normalizeText(title);
    return /\b(?:hypervisor\w*|artifact\w*)\b/.test(normalized);
}

function matchesGame(title, name) {
    if (!name) return true;
    const sanitizeTrackerTitle = (value) => String(value || '')
        .replace(/\[[^\]]*]/g, ' ')
        .replace(/\([^)]*\)/g, ' ');

    const normTitle = normalizeText(sanitizeTrackerTitle(title));
    const normName = normalizeText(name);
    if (!normTitle || !normName) return false;

    const sceneTerms = new Set([
        'dodi', 'fitgirl', 'elamigos', 'razor1911', 'codex', 'skidrow', 'rune',
        'repack', 'portable', 'aio'
    ]);
    const editionTerms = new Set([
        'standard', 'deluxe', 'ultimate', 'gold', 'complete', 'goty', 'enhanced',
        'edition', 'definitive', 'remastered', 'bundle', 'pack'
    ]);
    const metadataTerms = new Set([
        'free', 'download', 'build', 'version', 'ver', 'update', 'hotfix', 'patch',
        'multi', 'multiplayer', 'singleplayer', 'zombies', 'from', 'gb', 'mb',
        'dlc', 'dlcs', 'plus', 'for', 'pc',
        'all', 'bonus', 'bonuses', 'digital', 'vram', 'bypass',
        //Plateforme / format de distribution : ce n'est pas le titre du jeu.
        'xbox', 'series', 'recompile', 'launcher', 'americas', 'ps4', 'ps5', 'switch', 'nsw'
    ]);

    const rawTitleTokens = normTitle.split(' ').filter(Boolean);
    const rawQueryTokens = normName.split(' ').filter(Boolean);

    const toSequelNumber = (token) => {
        if (!token) return null;
        // Nunca tratar años (4 dígitos) como secuela
        if (/^\d{4}$/.test(token)) return null;
        if (/^\d+$/.test(token)) {
            const value = Number(token);
            return Number.isFinite(value) && value > 0 && value < 100 ? value : null;
        }
        const glued = token.match(/^[a-z]{2,}(\d{1,2})$/i);
        if (glued?.[1]) {
            const value = Number(glued[1]);
            return Number.isFinite(value) && value > 0 && value < 100 ? value : null;
        }
        const romans = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
        return romans[token] ?? null;
    };

    const isNumericToken = (token) => /^\d+$/.test(String(token || ''));
    const isVersionTokenAt = (tokens, index) => {
        const token = tokens[index];
        const prev = tokens[index - 1];
        const next = tokens[index + 1];
        if (/^v\d+$/i.test(token)) return true;
        if (metadataTerms.has(token)) return true;
        if (/^(multi|dlc)\d+$/i.test(token)) return true;
        if (isNumericToken(token)) {
            if (isNumericToken(prev) || isNumericToken(next)) return true;
            if (/^(v|ver|version|build|update|patch|hotfix)$/i.test(String(prev || ''))) return true;
            if (String(next || '') === 'gb' || String(next || '') === 'mb') return true;
        }
        return false;
    };

    const extractSequel = (tokens) => {
        for (let i = 0; i < tokens.length; i += 1) {
            const sequel = toSequelNumber(tokens[i]);
            if (sequel === null) continue;
            if (isVersionTokenAt(tokens, i)) continue;
            return sequel;
        }
        return null;
    };

    const querySequel = extractSequel(rawQueryTokens);
    const titleSequel = extractSequel(rawTitleTokens);
    // Si el usuario NO especifica secuela (ej. "Modern Warfare"), excluimos
    // títulos que SÍ traen una secuela adicional (Modern Warfare 2, 3, II, etc.)
    // para no mezclar juegos de la saga. Los años de 4 dígitos (2019) no cuentan
    // como secuela, por eso no se bloquean aquí.
    if (querySequel === null && titleSequel !== null) return false;
    // Si ambos especifican secuela, deben coincidir.
    if (querySequel !== null && titleSequel !== null && querySequel !== titleSequel) return false;

    const cleanTokens = (tokens) => tokens.filter((token, idx) => {
        if (!token) return false;
        if (sceneTerms.has(token)) return false;
        if (metadataTerms.has(token)) return false;
        if (/^(multi|dlc)\d+$/i.test(token)) return false;
        if (/^v\d+$/i.test(token)) return false;
        if (isVersionTokenAt(tokens, idx)) return false;
        return true;
    });

    const normalizeTokenAlias = (token) => {
        if (token === 'volume' || token === 'vol' || token === 'vols') return 'vol';
        return token;
    };

    const normalizeComparableTokens = (tokens) => tokens.map((token, idx) => {
        const aliased = normalizeTokenAlias(token);
        if (aliased !== token) return aliased;
        const sequel = toSequelNumber(token);
        if (sequel !== null && !isVersionTokenAt(tokens, idx)) {
            return String(sequel);
        }
        return token;
    });

    const queryTokens = normalizeComparableTokens(cleanTokens(rawQueryTokens));
    const titleTokens = normalizeComparableTokens(cleanTokens(rawTitleTokens));
    if (!queryTokens.length || !titleTokens.length) return false;

    // Requisito indispensable: cada token del buscador debe estar presente en el título.
    const titleSet = new Set(titleTokens);
    const allQueryPresent = queryTokens.every((token) => titleSet.has(token));
    if (!allQueryPresent) return false;

    return true;
}

/**
 * Construye el nombre usado para filtrar descargas.
 * Si el juego de la biblioteca tiene año (anio / year) y el nombre base no lo
 * incluye, lo agregamos para que el filtro sea preciso (ej: "Modern Warfare 2019")
 * y no mezcle con Modern Warfare 2, 3, II, etc.
 */
function construirNombreParaFiltro(juego) {
    if (!juego) return '';
    const nombre = String(juego?.nombre || '').trim();
    if (!nombre) return '';

    const anio = juego.anio ?? juego.year ?? juego.releaseYear;
    if (!anio) return nombre;

    const anioStr = String(anio).trim();
    // Solo añadir el año si no está ya en el nombre
    if (nombre.includes(anioStr)) return nombre;

    return `${nombre} ${anioStr}`;
}

function formatDate(value) {
    if (!value) return tDesc('fecha_desconocida');
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return tDesc('fecha_desconocida');
    return date.toLocaleDateString('es-ES', { year: 'numeric', month: 'short', day: 'numeric' });
}

//Toute la famille Buzzheavier (pages de partage). Really Fucking Fast en fait
//partie : mêmes fichiers, même CDN, interface htmx plus récente.
const BUZZHEAVIER_HOSTS = ['buzzheavier.com', 'bzzhr.co', 'bzzhr.to', 'fuckingfast.net', 'fuckingfast.co'];
//CDN finaux : ces URL sont déjà le fichier, on ne les envoie pas au résolveur.
const BUZZHEAVIER_CDN_HOSTS = ['fafda.to', 'dl.fuckingfast.co', 'ts.fuckingfast.net', 'ts.buzzheavier.com', 'ts.bzzhr.co', 'ts.bzzhr.to', 'xh.ax'];

function hostMatches(host, domains) {
    return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function getProviderLabel(uri) {
    const url = String(uri || '').trim();
    if (!url) return null;
    const lower = url.toLowerCase();
    if (lower.startsWith('magnet:')) return 'torrent';
    if (lower.endsWith('.torrent')) return 'torrent';
    let host = '';
    try {
        host = new URL(url).hostname.toLowerCase();
    } catch {
        return null;
    }

    //Le CDN d'abord : « dl.fuckingfast.co » se termine aussi par le domaine
    //de la page de partage, et il ne faut pas le résoudre deux fois.
    if (hostMatches(host, BUZZHEAVIER_CDN_HOSTS)) return 'direct';
    if (host.includes('gofile.io')) return 'gofile';
    if (host.includes('rootz.so')) return 'rootz';
    //buzzheavier.com était commenté : ses liens tombaient dans « direct » et
    //n'étaient donc jamais résolus (ni proposés à la convergence).
    if (hostMatches(host, BUZZHEAVIER_HOSTS)) return 'buzzheavier';
    if (host.includes('megadb.net')) return 'megadb';
    if (host.includes('megadb.xyz')) return 'megadb';
    if (host.includes('ankergames.net')) return 'ankergames';
    if (host.includes('pixeldrain.com')) return 'pixeldrain';
    if (host.includes('torrent')) return 'torrent';
    //[design] Miroir direct (http/https hors hébergeurs connus) : téléchargeable tel quel.
    if (lower.startsWith('http://') || lower.startsWith('https://')) return 'direct';

    return null;
}

//Really Fucking Fast partage le code et le fournisseur « buzzheavier » : sans
//ce libellé, ses liens s'afficheraient « Buzzheavier » et seraient
//indiscernables d'un vrai Buzzheavier dans la liste des miroirs.
const REALLY_FAST_LABEL_HOSTS = ['fuckingfast.co', 'fuckingfast.net', 'dl.fuckingfast.co', 'ts.fuckingfast.net', 'fafda.to'];

function reallyFastLabel(uri) {
    try {
        const host = new URL(String(uri || '')).hostname.toLowerCase();
        return hostMatches(host, REALLY_FAST_LABEL_HOSTS) ? 'Really Fucking Fast' : '';
    } catch {
        return '';
    }
}

function getProviderKey(providerLabel) {
    return String(providerLabel || '').trim().toLowerCase();
}

function getProviderRuntimeConfig(providerLabel) {
    const key = getProviderKey(providerLabel);
    const config = descargasState.providerConfigMap.get(key) || DEFAULT_PROVIDER_CONFIGS[key] || null;
    const rawColor = String(config?.color || '').trim();
    const validColor = /^(#[0-9a-f]{3,8}|rgb[a]?\(|hsl[a]?\(|var\(--)/i.test(rawColor);
    return {
        visible: typeof config?.cards_visible === 'boolean' ? config.cards_visible : true,
        clickable: typeof config?.cards_clickable === 'boolean' ? config.cards_clickable : true,
        label: String(config?.label || providerLabel || ''),
        color: validColor ? rawColor : ''
    };
}

function getCompatibleProviderEntries(downloads = []) {
    const entries = [];

    downloads.forEach(download => {
        (download.uris || []).forEach(uri => {
            const provider = getProviderLabel(uri);
            if (!provider) return;
            // Utiliser le label effectif (ex: 'Really Fucking Fast') comme clé de config
            // pour que RFF soit configurable indépendamment de Buzzheavier.
            const effectiveLabel = reallyFastLabel(uri) || provider;
            const providerConfig = getProviderRuntimeConfig(effectiveLabel);
            if (!providerConfig.visible) return;
            entries.push({
                download,
                uri,
                provider,
                invalid: provider === 'gofile' ? descargasState.invalidGofile.has(uri) : false,
                clickable: providerConfig.clickable,
                color: providerConfig.color,
                providerLabel: effectiveLabel !== provider ? effectiveLabel : providerConfig.label
            });
        });
    });
    return entries;
}

// ─────────────────────────────────────────────────────────────
// [design] CONVERGENCE DES SOURCES
// Le même fichier peut être publié sur plusieurs sources/hébergeurs. On envoie
// au processus principal tous les miroirs qui décrivent le même fichier (même
// titre, même taille) : il vérifiera leur contenu et les fera télécharger en
// parallèle pour additionner les débits.
// ─────────────────────────────────────────────────────────────
const CONVERGENT_PROVIDERS = new Set(['gofile', 'buzzheavier', 'rootz', 'megadb', 'ankergames', 'pixeldrain', 'direct']);
//Nombre de miroirs qu'on ajoute à la source choisie (1 + 7 = 8 connexions de sources).
const CONVERGENT_EXTRA_LIMIT = 7;
//Magnets retenus par groupe. Plusieurs magnets du même info-hash désignent le
//même contenu et n'ajoutent que des trackers ; un autre info-hash est un autre
//fichier et n'est jamais combiné.
const CONVERGENT_TORRENT_LIMIT = 4;

/** Info-hash d'un magnet, ou '' (fichier .torrent, lien incomplet). */
function torrentInfoHash(url) {
    const match = /xt=urn:btih:([a-z0-9]+)/i.exec(String(url || ''));
    if (!match) return '';
    return match[1].toLowerCase();
}

function normalizarTituloDescarga(value) {
    return String(value || '')
        .toLowerCase()
        .replace(/\.(zip|rar|7z|tar|gz|iso)$/i, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

function collectDownloadGroups(sourcesList) {
    const groups = new Map();

    for (const source of sourcesList) {
        const sourceMatches = descargasState.matchesMap.get(source.id) || [];

        getCompatibleProviderEntries(sourceMatches).forEach(({ download, uri, provider, clickable, providerLabel }) => {
            const providerKey = String(provider || '').toLowerCase();
            //Un torrent ne livre pas les mêmes octets qu'un RAR : il est proposé
            //en priorité (swarm), jamais additionné aux reranges HTTP.
            const isTorrent = providerKey === 'torrent';
            if (!clickable || (!CONVERGENT_PROVIDERS.has(providerKey) && !isTorrent)) return;

            const url = String(uri || '').trim();
            if (!url) return;

            //Même titre + même taille = même fichier, quel que soit l'hébergeur.
            const key = `${normalizarTituloDescarga(download?.title)}|${String(download?.fileSize || '').trim()}`;
            if (!groups.has(key)) {
                groups.set(key, {
                    title: download?.title || '',
                    fileSize: download?.fileSize || '',
                    uploadDate: download?.uploadDate || '',
                    pageUrl: download?.pageUrl || '',
                    installedSize: download?.installedSize || download?.originalSize || '', // [rework]
                    parts: Array.isArray(download?.parts) ? download.parts : [],
                    entries: [],
                    torrent: '',
                    torrents: []
                });
            }

            const group = groups.get(key);
            if (!group.pageUrl && download?.pageUrl) {
                group.pageUrl = download.pageUrl;
            }
            if ((!group.parts || !group.parts.length) && Array.isArray(download?.parts) && download.parts.length) {
                group.parts = download.parts;
            }
            if (isTorrent) {
                if (group.torrents.length >= CONVERGENT_TORRENT_LIMIT) return;
                const hash = torrentInfoHash(url);
                if (hash) {
                    //Uniquement des magnets du même info-hash : le contenu est
                    //prouvé identique, on ne fait qu'ajouter des trackers.
                    if (group.torrents.some((torrent) => torrentInfoHash(torrent) === hash)) return;
                } else if (group.torrents.length > 0) {
                    //Sans info-hash (fichier .torrent), aucune preuve possible :
                    //un seul suffira, l'identité ne peut être comparée.
                    return;
                }
                group.torrents.push(url);
                if (!group.torrent) group.torrent = url;
                return;
            }
            if (group.entries.length >= CONVERGENT_EXTRA_LIMIT + 1) return;
            if (group.entries.some(entry => entry.url === url)) return;
            const cssKey = String(providerLabel || providerKey).toLowerCase() === 'really fucking fast'
                ? 'rff'
                : providerKey;
            group.entries.push({ url, provider: providerKey, cssKey, label: providerLabel || providerKey });
        });
    }

    return [...groups.values()]
        .filter(group => group.entries.length > 0 || group.torrent)
        .sort((a, b) => b.entries.length - a.entries.length);
}

// ─────────────────────────────────────────────────────────────
// [design] MODE MULTI-SOURCE : la case à cocher remplace la liste des
// sources par une seule carte et un bouton « Télécharger » qui prend
// toutes les sources à la fois.
// ─────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────
// [design] LIEN COLLÉ
// RFF, Buzzheavier, GoFile, lien direct ou magnet : on ne dépend pas d'un flux
// qui publierait l'adresse. Le processus principal reconnaît l'hôte et résout
// la page (pont Chromium pour Cloudflare) avant de télécharger.
// ─────────────────────────────────────────────────────────────
const MANUAL_LINK_RE = /^(https?:\/\/|magnet:\?)/i;

function manualLinkTitle(url) {
    try {
        const parsed = new URL(url);
        const base = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
        if (/\.(exe|zip|rar|7z|iso|bin|tar|gz|xz)$/i.test(base)) return base;
        if (/(^|\.)(fuckingfast\.(co|net)|buzzheavier\.com|bzzhr\.(co|to))$/i.test(parsed.hostname)) {
            return `RFF-${base || 'fichier'}`;
        }
    } catch { /*magnet*/ }
    return descargasState.juegoNombre || 'Telechargement';
}

//Page de repack (FitGirl, DODI…) : on la lit pour en extraire le magnet ou les
//liens d'hébergeurs. C'est ce qui permet d'ajouter un jeu publié avant la mise
//à jour des flux distants.
const REPACK_PAGE_RE = /(^|\.)(fitgirl-repacks\.site|dodi-repacks\.site|steamrip\.com|igg-games\.com|rexagames\.com)$/i;

function isRepackPageUrl(value) {
    try { return REPACK_PAGE_RE.test(new URL(value).hostname); } catch { return false; }
}

async function iniciarDescargaManual() {
    const input = document.getElementById('ds-manual-url');
    const status = document.getElementById('ds-manual-status');
    const url = String(input?.value || '').trim();
    if (!MANUAL_LINK_RE.test(url)) {
        if (status) status.textContent = tDesc('lien_invalide');
        input?.focus();
        return;
    }
    if (!window.downloadManager?.startDownload) return;

    //Lien de page : on résout d'abord, puis on télécharge le magnet trouvé.
    if (isRepackPageUrl(url)) {
        if (status) status.textContent = tDesc('conectando');
        try {
            const result = await window.api.ejecutarAsync('descargas:resolverPagina', url);
            if (!result?.ok || !result.entry) {
                if (status) status.textContent = result?.error || tDesc('sin_resultados_compatibles');
                return;
            }
            const entry = result.entry;
            const uris = Array.isArray(entry.uris) ? entry.uris : [];
            const magnets = uris.filter((uri) => /^magnet:/i.test(uri));
            const direct = uris.filter((uri) => !/^magnet:/i.test(uri));
            if (!uris.length) {
                if (status) status.textContent = result.warning || tDesc('sin_resultados_compatibles');
                return;
            }
            if (status) status.textContent = '';
            input.value = '';
            cerrarModalDescargas();
            await window.downloadManager.startDownload({
                sourceUrl: direct[0] || magnets[0],
                sources: direct.slice(1),
                torrentUrl: magnets[0],
                torrentUrls: magnets,
                forceConverge: false,
                title: entry.title || manualLinkTitle(url),
                gameName: descargasState.juegoNombre || entry.title || manualLinkTitle(url),
                gameId: descargasState.juegoId ?? null
            });
            return;
        } catch (error) {
            console.error('Résolution de la page de repack:', error);
            if (status) status.textContent = String(error?.message || error);
            return;
        }
    }

    const title = manualLinkTitle(url);
    if (status) status.textContent = '';
    input.value = '';
    cerrarModalDescargas();
    try {
        await window.downloadManager.startDownload({
            sourceUrl: url,
            sources: [],
            forceConverge: true,
            title,
            gameName: descargasState.juegoNombre || title,
            gameId: descargasState.juegoId ?? null
        });
    } catch (error) {
        console.error('Descarga manual:', error);
    }
}

function renderDescargaMulti(sourcesToRender, resultsMeta, resultsList) {
    const groups = collectDownloadGroups(sourcesToRender);
    const group = groups[0];

    if (!group) {
        resultsList.innerHTML = `<div class="ds-empty">${tDesc('sin_resultados_compatibles')}</div>`;
        if (resultsMeta) resultsMeta.textContent = tDesc('resultados_cero');
        return;
    }

    const partCount = Array.isArray(group.parts) ? group.parts.length : 0;
    const badgeCount = group.entries.length + (group.torrent ? 1 : 0);
    let countLabel;
    if (partCount > 1) {
        countLabel = formatTemplate(tDesc('parts_available'), { count: partCount });
    } else if (group.torrent) {
        countLabel = tDesc('torrent_p2p_single');
    } else if (group.entries.length > 1) {
        countLabel = formatTemplate(tDesc('mirrors_count'), { count: badgeCount });
    } else {
        countLabel = tDesc('single_source_parallel');
    }

    const card = document.createElement('div');
    card.className = 'ds-single';
    card.innerHTML = `
        <div class="ds-single-info">
            <p class="ds-download-title">${group.title || tDesc('descarga_sin_titulo')}</p>
            <div class="ds-download-meta">
                <span>${formatoTallaCatalogo(group.fileSize) || tDesc('tamano_desconocido')}</span>
                <span>${formatDate(group.uploadDate) || tDesc('fecha_desconocida')}</span>
                <span>${countLabel}</span>
            </div>
            ${espacioNecesarioHtml(group.fileSize, group.installedSize)}
            <div class="ds-providers">
                ${partCount > 1 ? `<span class="ds-provider ds-provider--rff ds-parts-chip">${formatTemplate(tDesc('parts_chip'), { count: partCount })}</span>` : ''}
                ${group.torrent ? '<span class="ds-provider ds-provider--torrent">Torrent</span>' : ''}
                ${group.entries.map(entry => `<span class="ds-provider ds-provider--${entry.cssKey || entry.provider}">${entry.label}</span>`).join('')}
            </div>
        </div>
        <button type="button" class="sl-btn sl-btn--primary ds-single-btn focusable">${tDesc('descargar')}</button>
    `;
    resultsList.appendChild(card);

    if (resultsMeta) {
        resultsMeta.textContent = countLabel;
    }

    //Les entrées de catalogue anciennes n'ont pas encore la liste des parties :
    //on la résout à l'ouverture, sans bloquer l'affichage de la carte.
    if (!partCount && group.pageUrl) {
        window.api.ejecutarAsync('descargas:partes', group.pageUrl).then((res) => {
            if (!res?.ok || !Array.isArray(res.parts) || res.parts.length < 2) return;
            group.parts = res.parts;
            const label = formatTemplate(tDesc('parts_available'), { count: res.parts.length });
            const metaSpans = card.querySelectorAll('.ds-download-meta span');
            if (metaSpans[2]) metaSpans[2].textContent = label;
            if (resultsMeta) resultsMeta.textContent = label;
            const chips = card.querySelector('.ds-providers');
            if (chips && !chips.querySelector('.ds-provider--rff')) {
                const chip = document.createElement('span');
                chip.className = 'ds-provider ds-provider--rff ds-parts-chip';
                chip.textContent = formatTemplate(tDesc('parts_chip'), { count: res.parts.length });
                chips.prepend(chip);
            }
        }).catch(() => { /* le torrent reste disponible */ });
    }

    const downloadBtn = card.querySelector('.ds-single-btn');
    downloadBtn.addEventListener('click', async () => {
        if (!window.downloadManager?.startDownload) {
            console.error('Download manager no disponible');
            return;
        }
        try {
            // [rework] pas assez de place : le téléchargement ne démarre pas (choix d'un autre dossier possible)
            if (!(await verificarEspacioAntesDeDescargar({ fileSize: group.fileSize, installedSize: group.installedSize }))) return;
            cerrarModalDescargas();
            await window.downloadManager.startDownload({
                sourceUrl: group.entries[0]?.url || group.torrent || group.parts?.[0]?.url,
                sources: group.entries.slice(1),
                torrentUrl: group.torrent || undefined,
                torrentUrls: group.torrents,
                //Parties directes : plusieurs connexions par partie, bien plus
                //rapide qu'un torrent à faible essaim.
                parts: Array.isArray(group.parts) && group.parts.length ? group.parts : undefined,
                pageUrl: group.pageUrl || undefined,
                fileSize: group.fileSize || undefined,
                //Le moteur mesure les miroirs et choisit lui-même la voilure :
                //forcer la convergence sur une source déjà rapide provoquait des
                //rafales de 429 et un débit en dents de scie.
                forceConverge: false,
                title: group.title || descargasState.juegoNombre,
                coverUrl: descargasState.coverUrl,
                gameId: descargasState.juegoId,
                gameName: descargasState.juegoNombre
            });
        } catch (err) {
            console.error('No se pudo iniciar la descarga multi-fuente:', err);
        }
    });
}

function focusFirstInOverlay(overlay, preferredSelector = null) {
    if (!overlay || !window.gamepadManager) return;
    const pickTarget = () => {
        if (preferredSelector) {
            const preferred = overlay.querySelector(preferredSelector);
            if (preferred) return preferred;
        }
        return overlay.querySelector('button:not([disabled]), .focusable, [data-gamepad-focus], [tabindex]:not([tabindex="-1"]), input, select, textarea');
    };

    const applyFocus = (target) => {
        if (!target) return false;
        target.focus?.({ preventScroll: true });
        // Forzamos sincronía con el manager aunque su lista aún no se haya refrescado.
        window.gamepadManager.focusedElement = target;
        target.classList.add('gamepad-focused');
        return true;
    };

    const tryFocus = () => {
        const directTarget = pickTarget();
        if (applyFocus(directTarget)) return true;

        window.gamepadManager.updateNavigableElements();

        if (preferredSelector) {
            const preferred = overlay.querySelector(preferredSelector);
            if (preferred) {
                window.gamepadManager.setFocus(preferred);
                return true;
            }
        }

        const first = window.gamepadManager.navigableElements?.[0];
        if (first) {
            window.gamepadManager.setFocus(first);
            return true;
        }
        return false;
    };

    // Intento inmediato + intentos diferidos (por animación/render del modal)
    if (tryFocus()) return;
    requestAnimationFrame(() => {
        if (tryFocus()) return;
        requestAnimationFrame(() => {
            if (tryFocus()) return;
            setTimeout(tryFocus, 40);
        });
    });
}

function focusMainLibraryAction() {
    const btn = document.getElementById('lib-hero-play-btn');
    const gamepad = window.gamepadManager;
    if (!btn || !gamepad) return;

    const shouldAutoFocusWithGamepad =
        gamepad.gamepadIndex !== null && gamepad.isCursorVisible;
    if (!shouldAutoFocusWithGamepad) return;

    const applyFocus = () => {
        if (document.activeElement instanceof HTMLElement && document.activeElement !== btn) {
            document.activeElement.blur();
        }
        document.querySelectorAll('#library-grid .library-card.gamepad-focused').forEach(el => el.classList.remove('gamepad-focused'));
        document.querySelectorAll('.gamepad-focused').forEach(el => el.classList.remove('gamepad-focused'));

        btn.focus({ preventScroll: true });
        btn.classList.add('gamepad-focused');

        gamepad.showGamepadCursor(true);
        gamepad.focusedElement = btn;
        gamepad.updateNavigableElements();
    };

    applyFocus();
    requestAnimationFrame(applyFocus);
    setTimeout(applyFocus, 120);
    setTimeout(applyFocus, 260);
}

function closeSettingsModalAndRestoreFocus() {
    cerrarModal();
    focusMainLibraryAction();
}

function renderSelectorFuentes() {
    const selectBtn = document.getElementById('ds-source-select-btn');
    const optionsWrap = document.getElementById('ds-source-options');
    if (!selectBtn || !optionsWrap) return;

    if (!descargasState.sources.length) {
        selectBtn.textContent = tDesc('sin_fuentes');
        selectBtn.disabled = true;
        optionsWrap.innerHTML = '';
        optionsWrap.classList.remove('open');
        return;
    }

    selectBtn.disabled = false;
    const allOption = { id: 'all', nombre: tDesc('todas_fuentes') };
    const options = [allOption, ...descargasState.sources];

    optionsWrap.innerHTML = options.map(source => `
        <div class="ds-select-option focusable" tabindex="0" data-value="${source.id}">
            ${source.nombre || 'Fuente sin nombre'}
        </div>
    `).join('');

    const updateActive = () => {
        const selected = options.find(o => String(o.id) === String(descargasState.selectedSourceId)) || allOption;
        selectBtn.textContent = selected.nombre || tDesc('todas_fuentes');
        optionsWrap.querySelectorAll('.ds-select-option').forEach(opt => {
            opt.classList.toggle('active', String(opt.dataset.value) === String(selected.id));
        });
    };

    updateActive();

    optionsWrap.onclick = (e) => {
        const opt = e.target.closest('.ds-select-option');
        if (!opt) return;
        descargasState.selectedSourceId = opt.dataset.value;
        updateActive();
        optionsWrap.classList.remove('open');
        selectBtn.setAttribute('aria-expanded', 'false');
        renderResultadosDescargas();
    };
}

function renderResultadosDescargas() {
    const resultsMeta = document.getElementById('ds-results-meta');
    const resultsList = document.getElementById('ds-results-list');
    if (!resultsList) return;

    const sourcesToRender = descargasState.selectedSourceId === 'all'
        ? descargasState.sources
        : descargasState.sources.filter(s => String(s.id) === String(descargasState.selectedSourceId));

    if (descargasState.multiAll) {
        resultsList.innerHTML = '';
        renderDescargaMulti(sourcesToRender, resultsMeta, resultsList);
        actualizarEspacioNecesario(); // [rework]
        return;
    }

    let total = 0;
    resultsList.innerHTML = '';

    //[correctif] Un clic simple sur une source garde les miroirs jumeaux en
    //secours : si cette source est morte (403 Cloudflare, lien redirigé), le
    //processus principal essaie les autres au lieu d'afficher une erreur.
    const siblingsByUrl = new Map();
    for (const group of collectDownloadGroups(descargasState.sources)) {
        for (const entry of group.entries) {
            siblingsByUrl.set(entry.url, group.entries.filter(other => other.url !== entry.url));
        }
    }

    if (!sourcesToRender.length) {
        resultsList.innerHTML = `<div class="ds-empty">${tDesc('sin_resultados_fuente')}</div>`;
        if (resultsMeta) resultsMeta.textContent = tDesc('resultados_cero');
        return;
    }

    sourcesToRender.forEach(source => {
        const matches = descargasState.matchesMap.get(source.id) || [];

        const section = document.createElement('div');
        section.className = 'ds-source-results';

        const providerEntries = getCompatibleProviderEntries(matches);

        total += providerEntries.length;

        const sourceHeader = document.createElement('div');
        sourceHeader.className = 'ds-source-header';
        sourceHeader.innerHTML = `
            <span class="ds-source-name">${source.nombre || tDesc('fuente_sin_nombre')}</span>
            <span class="ds-source-count">${providerEntries.length}</span>
        `;
        section.appendChild(sourceHeader);

        if (!providerEntries.length) {
            const empty = document.createElement('div');
            empty.className = 'ds-empty';
            empty.textContent = tDesc('sin_resultados_compatibles');
            section.appendChild(empty);
            resultsList.appendChild(section);
            return;
        }

        providerEntries.forEach(({ download, uri, provider, invalid, clickable, color, providerLabel }) => {
            const card = document.createElement('div');
            const providerKey = String(provider || '').toLowerCase();
            // RFF partage le provider key 'buzzheavier' mais mérite sa propre classe CSS.
            const providerCssKey = String(providerLabel || provider).toLowerCase() === 'really fucking fast'
                ? 'rff'
                : providerKey;
            const isSupportedDownload = providerKey === 'gofile' || providerKey === 'torrent' || providerKey === 'buzzheavier' || providerKey === 'rootz' || providerKey === 'megadb' || providerKey === 'ankergames' || providerKey === 'pixeldrain' || providerKey === 'direct';
            const isDirectDownload = isSupportedDownload && clickable;
            const repackPageUrl = String(download?.pageUrl || '').trim();
            const declaredParts = Array.isArray(download?.parts) ? download.parts : [];
            card.className = `ds-download ${isDirectDownload ? 'ds-download--clickable focusable' : ''}`;
            if (isDirectDownload) {
                card.tabIndex = 0;
            }
            //Mémorisé sur la carte : un clic télécharge les parties RAR directes
            //au lieu du torrent quand la page du repack les publie.
            card.__plParts = declaredParts;
            card.innerHTML = `
                <p class="ds-download-title">${download.title || tDesc('descarga_sin_titulo')}</p>
                <div class="ds-download-meta">
                    <span>${formatoTallaCatalogo(download.fileSize) || tDesc('tamano_desconocido')}</span>
                    <span>${formatDate(download.uploadDate) || tDesc('fecha_desconocida')}</span>
                </div>
                ${espacioNecesarioHtml(download.fileSize, download?.installedSize || download?.originalSize)}
                <div class="ds-providers">
                    <span class="ds-provider ds-provider--${providerCssKey}">${providerLabel || provider}</span>
                    <span class="ds-provider ds-provider--rff ds-parts-chip" hidden></span>
                </div>
            `;

            if (repackPageUrl) {
                const chip = card.querySelector('.ds-parts-chip');
                const showParts = (count) => {
                    if (!chip || !(count > 1)) return;
                    chip.hidden = false;
                    chip.textContent = formatTemplate(tDesc('parts_chip'), { count });
                };
                if (declaredParts.length > 1) {
                    showParts(declaredParts.length);
                } else {
                    //Entrées de catalogue créées avant cette version : la page
                    //est résolue à l'affichage, sans bloquer le rendu.
                    window.api.ejecutarAsync('descargas:partes', repackPageUrl).then((res) => {
                        if (!res?.ok || !Array.isArray(res.parts) || res.parts.length < 2) return;
                        card.__plParts = res.parts;
                        showParts(res.parts.length);
                    }).catch(() => { /* le torrent reste disponible */ });
                }
            }

            if (color) {
                const providerBadge = card.querySelector('.ds-provider');
                if (providerBadge) {
                    providerBadge.style.color = color;
                    providerBadge.style.borderColor = color;
                    //[design] couleur reprise en point par descargas-plus.css
                    providerBadge.style.setProperty('--ds-dot', color);
                }
            }


            if (isDirectDownload) {
                card.addEventListener('click', async () => {
                    if (window.downloadManager?.startDownload) {
                        try {
                            // [rework] contrôle de l'espace disque avant de lancer
                            if (!(await verificarEspacioAntesDeDescargar({ fileSize: download.fileSize, installedSize: download?.installedSize || download?.originalSize }))) return;
                            cerrarModalDescargas();
                            await window.downloadManager.startDownload({
                                sourceUrl: uri,
                                //Le clic simple télécharge depuis la source choisie ;
                                //les miroirs jumeaux restent en secours.
                                sources: (siblingsByUrl.get(uri) || []).map(entry => ({ url: entry.url, provider: entry.provider })),
                                //Une page de repack expose ses parties RAR en HTTP :
                                //plusieurs connexions par partie, bien plus rapide
                                //qu'un torrent à faible essaim.
                                parts: Array.isArray(card.__plParts) && card.__plParts.length ? card.__plParts : undefined,
                                pageUrl: repackPageUrl || undefined,
                                fileSize: download.fileSize || undefined,
                                title: download.title || descargasState.juegoNombre,
                                coverUrl: descargasState.coverUrl,
                                gameId: descargasState.juegoId,
                                gameName: descargasState.juegoNombre
                            });
                        } catch (err) {
                            console.error('No se pudo iniciar la descarga:', err);
                        }
                    } else {
                        console.error('Download manager no disponible');
                    }
                });
            }

            section.appendChild(card);
        });

        resultsList.appendChild(section);
    });

    actualizarEspacioNecesario(); // [rework]

    const fuenteLabel = descargasState.selectedSourceId === 'all'
        ? tDesc('todas_fuentes')
        : sourcesToRender[0]?.nombre || tDesc('fuente_seleccionada');

    if (resultsMeta) {
        resultsMeta.textContent = formatTemplate(tDesc('resultados_meta'), {
            count: total,
            game: descargasState.juegoNombre || tDesc('todos'),
            source: fuenteLabel
        });
    }
}

async function cargarFuentesDescargas(nombreJuego) {
    const sourcesMeta = document.getElementById('ds-sources-meta');
    const resultsMeta = document.getElementById('ds-results-meta');
    const resultsList = document.getElementById('ds-results-list');

    if (!resultsList) return;

    resultsMeta.textContent = tDesc('esperando');
    sourcesMeta.textContent = tDesc('conectando');
    resultsList.innerHTML = '';
    descargasState.invalidGofile.clear();
    descargasState.providerConfigMap = new Map();

    const sources = await window.api.ejecutarAsync('biblioteca:getCachedFuentes').catch((err) => {
        console.error('Error leyendo las fuentes en caché:', err);
        return null;
    });

    if (!Array.isArray(sources)) {
        resultsMeta.textContent = tDesc('sin_datos');
        sourcesMeta.textContent = tDesc('fuentes_cero');
        return;
    }

    // Si no hay fuentes configuradas, mostrar mensaje de ayuda
    if (sources.length === 0) {
        resultsMeta.textContent = tDesc('resultados_cero');
        sourcesMeta.textContent = tDesc('sin_fuentes_configuradas');
        resultsList.innerHTML = `
            <div class="ds-no-sources-help">
                <p class="ds-no-sources-title">${tDesc('sin_fuentes_configuradas')}</p>
                <p class="ds-no-sources-hint">${tDesc('sin_fuentes_configuradas_hint')}</p>
                <div class="ds-no-sources-steps">
                    <p class="ds-no-sources-how">${tDesc('como_anadir_fuentes')}</p>
                    <p class="ds-no-sources-step">${tDesc('paso1')}</p>
                    <p class="ds-no-sources-step">${tDesc('paso2')}</p>
                    <p class="ds-no-sources-step">${tDesc('paso3')}</p>
                </div>
                <button class="ds-no-sources-btn focusable" id="ds-go-to-settings-btn">${tDesc('ir_a_ajustes')}</button>
            </div>
        `;
        
        // Añadir event listener al botón de ir a ajustes
        const settingsBtn = document.getElementById('ds-go-to-settings-btn');
        if (settingsBtn) {
            settingsBtn.addEventListener('click', () => {
                cerrarModalDescargas();
                // Navegar a ajustes > fuentes
                setTimeout(() => {
                    const ajustesNav = document.querySelector('[data-i18n$=".ajustes"]');
                    if (ajustesNav) {
                        ajustesNav.click();
                    } else if (window.navigateTo) {
                        window.navigateTo('../pages/ajustes/ajustes.html', 'ajustes');
                    } else {
                        window.location.href = '../pages/ajustes/ajustes.html';
                    }
                }, 300);
            });
        }
        return;
    }

    const matchesMap = new Map();

    sources.forEach((source) => {
        if (!source.cacheAvailable || !Array.isArray(source.downloads)) {
            console.error('No hay una copia local válida para la fuente:', source.nombre || source.id);
            matchesMap.set(source.id, []);
            return;
        }

        const matches = source.downloads.filter(item =>
            !isHiddenInstallOption(item?.title) && matchesGame(item?.title, nombreJuego)
        );
        matchesMap.set(source.id, matches);
    });
    // [design] Catalogue local (jeux ajoutés à la main) : servi par le processus principal, ajouté comme une source de plus
    try {
        const locales = await window.api.ejecutarAsync('descargas:personalizadas');
        const listaLocal = Array.isArray(locales) ? locales : [];
        const matchesLocales = listaLocal.filter(item => matchesGame(item?.title, nombreJuego));
        if (matchesLocales.length) {
            if (!sources.some(s => s.id === 'custom')) {
                sources.push({ id: 'custom', nexus_id: 'custom', nombre: 'Mes ajouts', active: true, cacheAvailable: true, downloads: listaLocal });
            }
            matchesMap.set('custom', matchesLocales);
        }
    } catch (err) {
        console.warn('[design] catalogue local indisponible:', err?.message || err);
    }

    // Validar enlaces GoFile antes de renderizar (evita parpadeos)
    const allGofileLinks = new Set();
    matchesMap.forEach((downloads) => {
        (downloads || []).forEach(download => {
            (download.uris || []).forEach(uri => {
                if (getProviderLabel(uri) === 'gofile') {
                    allGofileLinks.add(uri);
                }
            });
        });
    });

    if (allGofileLinks.size > 0) {
        resultsMeta.textContent = tDesc('validando');
        const validations = Array.from(allGofileLinks).map(uri =>
            window.api.ejecutarAsync('downloads:validate', { gofileUrl: uri })
                .then(ok => ({ uri, ok }))
                .catch(() => ({ uri, ok: false }))
        );

        const settled = await Promise.all(validations);
        settled.forEach(({ uri, ok }) => {
            if (!ok) descargasState.invalidGofile.add(uri);
        });
    }

    const sortedSources = [...sources].sort((a, b) => {
        const aCount = getCompatibleProviderEntries(matchesMap.get(a.id) || []).length;
        const bCount = getCompatibleProviderEntries(matchesMap.get(b.id) || []).length;
        if (aCount === 0 && bCount > 0) return 1;
        if (bCount === 0 && aCount > 0) return -1;
        return Number(a.id || 0) - Number(b.id || 0);
    });

    descargasState.sources = sortedSources;
    descargasState.matchesMap = matchesMap;
    descargasState.juegoNombre = nombreJuego || '';
    descargasState.selectedSourceId = 'all';

    sourcesMeta.textContent = formatTemplate(tDesc('fuentes_activas'), { count: sources.length });
    renderSelectorFuentes();
    renderResultadosDescargas();

}

async function abrirModalDescargas(juego) {
    const overlay = document.getElementById('downloads-modal');
    if (!overlay) return;

    overlay.classList.add('open');
    const frame = document.getElementById('main-frame');
    if (frame) frame.style.overflow = 'hidden';
    focusFirstInOverlay(overlay, '#ds-close');

    descargasState.multiAll = false;
    const manualInput = document.getElementById('ds-manual-url');
    if (manualInput) manualInput.value = '';
    const manualStatus = document.getElementById('ds-manual-status');
    if (manualStatus) manualStatus.textContent = '';
    const multiToggleEl = document.getElementById('ds-multi-all');
    if (multiToggleEl) multiToggleEl.checked = false;

    const gameNameEl = document.getElementById('ds-game-name');
    if (gameNameEl) gameNameEl.textContent = juego?.nombre || 'Sin juego seleccionado';
    descargasState.juegoId = juego?.id ?? null;

    const coverEl = document.getElementById('ds-cover');
    if (coverEl) {
        const coverUrl = juego?.cover_url ? normalizeMediaUrl(juego.cover_url) : '';
        coverEl.src = coverUrl;
        coverEl.style.display = coverUrl ? 'block' : 'none';
        descargasState.coverUrl = coverUrl;
    } else {
        descargasState.coverUrl = '';
    }

    // [rework] nom du dossier du jeu = celui que downloads:start utilisera (cargarFuentesDescargas le pose aussi)
    descargasState.juegoNombre = construirNombreParaFiltro(juego) || juego?.nombre || '';
    descargasState.juego = juego || null;
    cargarEspacioLibreDescargas(); // [rework] espace libre du disque cible, sans bloquer l'ouverture
    void cargarEstadoLocal(juego); // [rework] déjà téléchargé ? → « prêt à installer »

    const nombreParaFiltro = construirNombreParaFiltro(juego);
    await cargarFuentesDescargas(nombreParaFiltro || juego?.nombre || '');
    focusFirstInOverlay(overlay, '#ds-source-select-btn');
    mostrarAstuceMultiSource(); // [rework] une seule fois
}

// ══════════════════════════════════════════════
// [rework] ESPACE NÉCESSAIRE — l'archive et les fichiers extraits coexistent pendant la décompression
// ══════════════════════════════════════════════
const espacioDescargas = { freeBytes: null, path: '', alreadyBytes: 0, extractedBytes: 0 };

/** « 147.4 GB » du catalogue → « 147,40 Go » (même écriture que la fenêtre de téléchargement). */
function formatoTallaCatalogo(label) {
    const bytes = sizeLabelToBytes(label);
    return bytes > 0 ? formatSize(bytes, document.documentElement.lang || 'fr') : String(label || '');
}

function espacioNecesarioHtml(archiveLabel, installedLabel) {
    const archiveBytes = sizeLabelToBytes(archiveLabel);
    if (!archiveBytes) return '';
    const installedBytes = sizeLabelToBytes(installedLabel);
    return `<p class="ds-space" data-archive-bytes="${archiveBytes}" data-installed-bytes="${installedBytes || 0}"></p>`;
}

function actualizarEspacioNecesario() {
    const lang = document.documentElement.lang || 'fr';
    document.querySelectorAll('#downloads-modal .ds-space[data-archive-bytes]').forEach((el) => {
        // [rework] ce qui est déjà sur le disque pour ce jeu (archives, repack décompressé) est déduit
        const check = downloadSpaceCheck({
            archiveBytes: Number(el.dataset.archiveBytes) || 0,
            installedBytes: Number(el.dataset.installedBytes) || 0,
            alreadyBytes: espacioDescargas.alreadyBytes,
            extractedBytes: espacioDescargas.extractedBytes,
            freeBytes: espacioDescargas.freeBytes
        });
        const { needBytes, estimated } = check;
        if (!needBytes) { el.textContent = ''; return; }
        let text = formatTemplate(tDesc(estimated ? 'espacio_necesario_estimado' : 'espacio_necesario'), {
            size: formatSize(check.requiredBytes, lang)
        });
        const deduit = check.alreadyBytes + check.extractedBytes;
        if (deduit > 0) text += ` · ${formatTemplate(tDesc('espacio_ya_en_disco'), { already: formatSize(deduit, lang) })}`;
        const short = check.short;
        if (short) {
            text += ` — ${formatTemplate(tDesc('espacio_insuficiente'), { free: formatSize(espacioDescargas.freeBytes, lang) })}`;
        }
        el.textContent = text;
        el.classList.toggle('is-short', short);
        el.title = tDesc('espacio_explicacion');
    });
}

async function cargarEspacioLibreDescargas() {
    try {
        const res = await window.api.ejecutarAsync('downloads:diskInfo', { downloadPath: getConfiguredDownloadPath(), gameName: descargasState.juegoNombre || '' });
        espacioDescargas.freeBytes = Number.isFinite(Number(res?.freeBytes)) && res?.freeBytes != null ? Number(res.freeBytes) : null;
        espacioDescargas.path = res?.path || '';
        espacioDescargas.alreadyBytes = Number(res?.alreadyBytes) || 0;
        espacioDescargas.extractedBytes = Number(res?.extractedBytes) || 0;
    } catch {
        espacioDescargas.freeBytes = null;
        espacioDescargas.alreadyBytes = 0;
        espacioDescargas.extractedBytes = 0;
    }
    actualizarEspacioNecesario();
}

// ══════════════════════════════════════════════
// [rework] DÉJÀ TÉLÉCHARGÉ — PRÊT À INSTALLER
// Le dossier du jeu (dossier de téléchargement + nom nettoyé) contient déjà un repack
// décompressé ou des archives complètes : pas de nouveau téléchargement. Détection côté
// processus principal (downloads:localState → ready-install.js, 7z compris).
// ══════════════════════════════════════════════
const estadoLocal = { info: null, juego: null, token: 0 };

function nombresCarpetaJuego(juego) {
    return [...new Set([construirNombreParaFiltro(juego), juego?.nombre].map((n) => String(n || '').trim()).filter(Boolean))];
}

function ocultarEstadoLocal() {
    const overlay = document.getElementById('downloads-modal');
    overlay?.classList.remove('ds-local-mode');
    const panel = document.getElementById('ds-local');
    if (panel) panel.hidden = true;
    window.gamepadManager?.updateNavigableElements?.();
}

async function cargarEstadoLocal(juego) {
    const token = ++estadoLocal.token;
    estadoLocal.info = null;
    estadoLocal.juego = juego || null;
    ocultarEstadoLocal();
    if (!juego || typeof window.api?.ejecutarAsync !== 'function') return;
    const info = await window.api.ejecutarAsync('downloads:localState', {
        downloadPath: getConfiguredDownloadPath(),
        gameNames: nombresCarpetaJuego(juego),
        installPath: juego.install_path || ''
    }).catch(() => null);
    //Fenêtre fermée ou autre jeu ouvert entre-temps : on ignore.
    if (token !== estadoLocal.token || !document.getElementById('downloads-modal')?.classList.contains('open')) return;
    if (!info?.ok || !['pret-a-installer', 'archives-a-extraire'].includes(info.state)) return;
    estadoLocal.info = info;
    mostrarEstadoLocal(info);
}

function mostrarEstadoLocal(info) {
    const overlay = document.getElementById('downloads-modal');
    const panel = document.getElementById('ds-local');
    if (!overlay || !panel) return;
    const lang = document.documentElement.lang || 'fr';
    const listo = info.state === 'pret-a-installer';
    const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    set('ds-local-title', tDesc(listo ? 'local_titulo' : 'local_titulo_extraer'));
    const flavor = info.flavor === 'fitgirl' ? 'FitGirl' : (info.flavor === 'dodi' ? 'DODI' : '');
    set('ds-local-text', listo
        ? formatTemplate(tDesc('local_texto_repack'), { flavor, dir: info.gameDir || '', size: formatSize(info.repackBytes || 0, lang) })
        : formatTemplate(tDesc('local_texto_archives'), { dir: info.gameDir || '', size: formatSize(info.archiveBytes || 0, lang) }));
    set('ds-local-redundant', listo && info.redundantBytes > 0
        ? formatTemplate(tDesc('local_redondants'), { count: info.redundantVolumes || 0, size: formatSize(info.redundantBytes, lang) })
        : '');
    //Espace : seulement la taille installée (ou une estimation) sur le lecteur d'installation.
    const check = localSpaceCheck({
        state: info.state,
        installEstimateBytes: info.installEstimateBytes,
        extractBytes: info.extractBytes,
        redundantBytes: info.redundantBytes,
        freeBytes: listo ? info.installFreeBytes : info.freeBytes,
        sameDrive: info.sameDrive === true
    });
    const spaceEl = document.getElementById('ds-local-space');
    if (spaceEl) {
        let text = '';
        if (check.requiredBytes > 0) {
            const key = listo ? (check.estimated ? 'local_espace_estime' : 'local_espace') : 'local_espace_extraire';
            const freeRaw = listo ? info.installFreeBytes : info.freeBytes;
            text = formatTemplate(tDesc(key), {
                size: formatSize(check.requiredBytes, lang),
                drive: (listo ? info.installDrive : info.drive) || '?',
                free: freeRaw != null ? formatSize(freeRaw, lang) : '?'
            });
            if (listo && info.sameDrive && info.redundantBytes > 0) {
                text += ` ${formatTemplate(tDesc('local_espace_libere'), { freed: formatSize(info.redundantBytes, lang) })}`;
            }
            if (check.short) text += ` — ${formatTemplate(tDesc('local_espace_court'), { missing: formatSize(check.missingBytes, lang) })}`;
        }
        spaceEl.textContent = text;
        spaceEl.classList.toggle('is-short', check.short);
    }
    set('ds-local-install', tDesc(listo ? 'local_installer' : 'local_extraire'));
    set('ds-local-redownload', tDesc('local_retelecharger'));
    panel.hidden = false;
    overlay.classList.add('ds-local-mode');
    const btn = document.getElementById('ds-local-install');
    requestAnimationFrame(() => {
        btn?.focus({ preventScroll: true });
        if (window.gamepadManager) {
            window.gamepadManager.updateNavigableElements();
            if (btn) window.gamepadManager.setFocus?.(btn);
        }
    });
}

document.getElementById('ds-local-redownload')?.addEventListener('click', () => {
    estadoLocal.token += 1;
    ocultarEstadoLocal();
    focusFirstInOverlay(document.getElementById('downloads-modal'), '#ds-source-select-btn');
});

document.getElementById('ds-local-install')?.addEventListener('click', async () => {
    const info = estadoLocal.info;
    const juego = estadoLocal.juego;
    if (!info || !juego || !window.downloadManager?.startLocalInstall) return;
    const coverUrl = descargasState.coverUrl || '';
    cerrarModalDescargas();
    await window.downloadManager.startLocalInstall({
        title: juego.nombre || '',
        coverUrl,
        gameId: juego.id ?? null,
        gameName: descargasState.juegoNombre || juego.nombre || '',
        gameNames: nombresCarpetaJuego(juego),
        installPath: juego.install_path || ''
    });
});

// ══════════════════════════════════════════════
// [rework] CONTRÔLE AVANT LANCEMENT — téléchargement complet + pic d'extraction,
// moins les parties déjà téléchargées (reprise). Pas assez de place : on bloque,
// avec le choix d'un autre dossier (qui devient le dossier des téléchargements).
// ══════════════════════════════════════════════
let espacioFaltaResolver = null;

function mostrarFaltaEspacio(check, drive) {
    const layer = document.getElementById('ds-space-layer');
    if (!layer) return Promise.resolve('cancelar');
    const lang = document.documentElement.lang || 'fr';
    const set = (id, key, vars) => {
        const el = document.getElementById(id);
        if (el) el.textContent = vars ? formatTemplate(tDesc(key), vars) : tDesc(key);
    };
    set('ds-space-title', 'espacio_falta_titulo');
    set('ds-space-text', 'espacio_falta', {
        missing: formatSize(check.missingBytes, lang),
        drive: drive || '?',
        need: formatSize(check.requiredBytes, lang),
        free: formatSize(check.freeBytes, lang)
    });
    const detalle = tDesc('espacio_falta_detalle')
        + (check.alreadyBytes + (check.extractedBytes || 0) > 0 ? ` ${formatTemplate(tDesc('espacio_ya_descargado'), { already: formatSize(check.alreadyBytes + (check.extractedBytes || 0), lang) })}` : '');
    const detalleEl = document.getElementById('ds-space-detail');
    if (detalleEl) detalleEl.textContent = detalle;
    set('ds-space-cancel', 'espacio_cancelar');
    set('ds-space-folder', 'espacio_otra_carpeta');
    layer.hidden = false;
    const folderBtn = document.getElementById('ds-space-folder');
    requestAnimationFrame(() => {
        folderBtn?.focus({ preventScroll: true });
        if (window.gamepadManager) {
            window.gamepadManager.updateNavigableElements();
            if (folderBtn) window.gamepadManager.setFocus?.(folderBtn);
        }
    });
    return new Promise((resolve) => { espacioFaltaResolver = resolve; });
}

function cerrarFaltaEspacio(choice) {
    const layer = document.getElementById('ds-space-layer');
    if (layer) layer.hidden = true;
    const resolve = espacioFaltaResolver;
    espacioFaltaResolver = null;
    window.gamepadManager?.updateNavigableElements?.();
    resolve?.(choice);
}

document.getElementById('ds-space-cancel')?.addEventListener('click', () => cerrarFaltaEspacio('cancelar'));
document.getElementById('ds-space-folder')?.addEventListener('click', () => cerrarFaltaEspacio('carpeta'));
document.getElementById('ds-space-layer')?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) cerrarFaltaEspacio('cancelar');
});
document.addEventListener('keydown', (event) => {
    const layer = document.getElementById('ds-space-layer');
    if (!layer || layer.hidden || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    cerrarFaltaEspacio('cancelar');
}, true);

/** true : on peut lancer ; false : bloqué (pas assez de place et l'utilisateur a annulé). */
async function verificarEspacioAntesDeDescargar({ fileSize, installedSize } = {}) {
    const archiveBytes = sizeLabelToBytes(fileSize);
    if (!archiveBytes || typeof window.api?.ejecutarAsync !== 'function') return true; //taille inconnue : pas de blocage
    for (let tour = 0; tour < 10; tour += 1) {
        const res = await window.api.ejecutarAsync('downloads:diskInfo', {
            downloadPath: getConfiguredDownloadPath(),
            gameName: descargasState.juegoNombre || ''
        }).catch(() => null);
        const check = downloadSpaceCheck({
            archiveBytes,
            installedBytes: sizeLabelToBytes(installedSize),
            alreadyBytes: res?.alreadyBytes || 0,
            extractedBytes: res?.extractedBytes || 0, // [rework] repack déjà décompressé à côté
            freeBytes: res?.freeBytes ?? null
        });
        if (!check.short) {
            if (res && Number.isFinite(Number(res.freeBytes))) {
                espacioDescargas.freeBytes = Number(res.freeBytes);
                espacioDescargas.path = res.path || '';
            }
            return true;
        }
        const choice = await mostrarFaltaEspacio(check, res?.drive || '');
        if (choice !== 'carpeta') return false;
        const carpeta = await window.api.ejecutarAsync('dialog:openDirectory', {
            title: tDesc('espacio_elegir_titulo'),
            defaultPath: getConfiguredDownloadPath() || undefined
        }).catch(() => null);
        if (carpeta && String(carpeta).trim()) {
            try { localStorage.setItem('biblioteca-download-path', String(carpeta).trim()); } catch { /* stockage indisponible */ }
            cargarEspacioLibreDescargas();
        }
    }
    return false;
}

// ══════════════════════════════════════════════
// [rework] ASTUCE MULTI-SOURCE — petite fenêtre de verre, affichée une seule fois
// ══════════════════════════════════════════════
const TIP_MULTISOURCE_KEY = 'rework-tip-multisource-v1';
let astuceRetourFocus = null;

function astuceYaMostrada() {
    try { return localStorage.getItem(TIP_MULTISOURCE_KEY) === '1'; } catch { return true; }
}

function mostrarAstuceMultiSource() {
    const layer = document.getElementById('ds-tip-multisource');
    const overlay = document.getElementById('downloads-modal');
    if (!layer || !overlay?.classList.contains('open') || astuceYaMostrada()) return;
    //Déjà activé par l'utilisateur : rien à conseiller.
    if (document.getElementById('ds-multi-all')?.checked) return;
    try { localStorage.setItem(TIP_MULTISOURCE_KEY, '1'); } catch { /* stockage indisponible */ }
    astuceRetourFocus = document.activeElement;
    //Textes posés ici aussi : la page a pu être traduite avant l'ajout de ces clés.
    const textos = { 'ds-tip-title': 'tip_multi_titulo', 'ds-tip-text': 'tip_multi_texto', 'ds-tip-later': 'tip_multi_luego', 'ds-tip-enable': 'tip_multi_activar' };
    Object.entries(textos).forEach(([id, key]) => {
        const el = document.getElementById(id);
        const value = t(`biblioteca.descargas.${key}`);
        if (el && value && value !== `biblioteca.descargas.${key}`) el.textContent = value;
    });
    layer.hidden = false;
    const enableBtn = document.getElementById('ds-tip-enable');
    requestAnimationFrame(() => {
        enableBtn?.focus({ preventScroll: true });
        if (window.gamepadManager) {
            window.gamepadManager.updateNavigableElements();
            if (enableBtn) window.gamepadManager.setFocus?.(enableBtn);
        }
    });
}

function cerrarAstuceMultiSource({ activar = false } = {}) {
    const layer = document.getElementById('ds-tip-multisource');
    if (!layer || layer.hidden) return;
    layer.hidden = true;
    if (activar) {
        const toggle = document.getElementById('ds-multi-all');
        if (toggle && !toggle.checked) {
            toggle.checked = true;
            toggle.dispatchEvent(new Event('change', { bubbles: true }));
        }
    }
    const back = astuceRetourFocus && document.contains(astuceRetourFocus) ? astuceRetourFocus : document.getElementById('ds-multi-all');
    astuceRetourFocus = null;
    if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
    const target = activar ? (document.querySelector('#downloads-modal .ds-single-btn') || back) : back;
    if (target) {
        target.focus?.({ preventScroll: true });
        window.gamepadManager?.setFocus?.(target);
    }
}

document.getElementById('ds-tip-enable')?.addEventListener('click', () => cerrarAstuceMultiSource({ activar: true }));
document.getElementById('ds-tip-later')?.addEventListener('click', () => cerrarAstuceMultiSource());
document.getElementById('ds-tip-multisource')?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) cerrarAstuceMultiSource();
});
//Échap ferme l'astuce seule (capture : la modale Téléchargements reste ouverte).
document.addEventListener('keydown', (event) => {
    const layer = document.getElementById('ds-tip-multisource');
    if (!layer || layer.hidden) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        cerrarAstuceMultiSource();
        return;
    }
    //Tab reste dans l'astuce (deux boutons).
    if (event.key === 'Tab') {
        const buttons = [document.getElementById('ds-tip-later'), document.getElementById('ds-tip-enable')].filter(Boolean);
        if (!buttons.length) return;
        const idx = buttons.indexOf(document.activeElement);
        const next = event.shiftKey
            ? buttons[(idx <= 0 ? buttons.length : idx) - 1]
            : buttons[(idx + 1) % buttons.length];
        event.preventDefault();
        next.focus();
    }
}, true);

function cerrarModalDescargas() {
    const overlay = document.getElementById('downloads-modal');
    if (!overlay) return;
    const tipLayer = document.getElementById('ds-tip-multisource'); // [rework]
    if (tipLayer) tipLayer.hidden = true;
    estadoLocal.token += 1; // [rework] une détection en retard ne rouvre pas « prêt à installer »
    ocultarEstadoLocal();
    overlay.classList.remove('open');

    const frame = document.getElementById('main-frame');
    if (frame) frame.style.overflow = '';
    if (window.gamepadManager) {
        window.gamepadManager.updateNavigableElements();
    }
    focusMainLibraryAction();
}

function getConfiguredDownloadPath() {
    try {
        return String(localStorage.getItem('biblioteca-download-path') || '').trim();
    } catch (error) {
        console.error('No se pudo leer la ruta de descarga configurada:', error);
        return '';
    }
}

function closeDownloadWarning(confirmed) {
    const overlay = document.getElementById('download-warning-modal');
    if (!overlay?.classList.contains('open')) return;

    const frame = document.getElementById('main-frame');
    if (frame) frame.style.overflow = downloadWarningPreviousOverflow;
    downloadWarningPreviousOverflow = '';

    const dontShowAgain = document.getElementById('download-warning-dont-show');
    if (confirmed && dontShowAgain?.checked) {
        try {
            localStorage.setItem(DOWNLOAD_WARNING_STORAGE_KEY, 'true');
        } catch (error) {
            console.error('No se pudo guardar la preferencia del aviso de descarga:', error);
        }
    }

    overlay.classList.remove('open');
    overlay.setAttribute('aria-hidden', 'true');
    const resolve = resolveDownloadWarning;
    resolveDownloadWarning = null;
    const returnFocus = downloadWarningReturnFocus;
    downloadWarningReturnFocus = null;
    resolve?.(confirmed);
    if (!confirmed) {
        if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
        }
        returnFocus?.blur();
        returnFocus?.classList.remove('gamepad-focused');
        const gamepad = window.gamepadManager;
        if (gamepad?.focusedElement && overlay.contains(gamepad.focusedElement)) {
            gamepad.focusedElement.classList.remove('gamepad-focused');
            gamepad.focusedElement = null;
        }
    }
    window.gamepadManager?.updateNavigableElements?.();
}

function requestDownloadWarning() {
    try {
        if (localStorage.getItem(DOWNLOAD_WARNING_STORAGE_KEY) === 'true') {
            return Promise.resolve(true);
        }
    } catch (error) {
        console.error('No se pudo leer la preferencia del aviso de descarga:', error);
    }

    const overlay = document.getElementById('download-warning-modal');
    const pathEl = document.getElementById('download-warning-path');
    const dontShowAgain = document.getElementById('download-warning-dont-show');
    if (!overlay || !pathEl || !dontShowAgain) {
        console.error('No se pudo mostrar el aviso de seguridad de descarga.');
        return Promise.resolve(false);
    }

    if (resolveDownloadWarning) return Promise.resolve(false);

    dontShowAgain.checked = false;
    downloadWarningReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = document.getElementById('main-frame');
    if (frame) {
        downloadWarningPreviousOverflow = frame.style.overflow;
        frame.style.overflow = 'hidden';
    }
    overlay.classList.add('open');
    overlay.setAttribute('aria-hidden', 'false');
    focusFirstInOverlay(overlay, '#download-warning-continue');
    document.getElementById('download-warning-continue')?.focus({ preventScroll: true });

    const configuredPath = getConfiguredDownloadPath();
    if (configuredPath) {
        pathEl.textContent = configuredPath;
    } else {
        pathEl.textContent = tDesc('ruta_predeterminada_cargando');
        if (typeof window.api?.ejecutarAsync !== 'function') {
            console.error('No se puede consultar la ruta de descarga predeterminada.');
            pathEl.textContent = tDesc('ruta_predeterminada_desconocida');
        } else {
            Promise.resolve()
                .then(() => window.api.ejecutarAsync('app:getDefaultDownloadPath'))
                .then(defaultPath => {
                    if (!overlay.classList.contains('open')) return;
                    pathEl.textContent = String(defaultPath || '').trim() || tDesc('ruta_predeterminada_desconocida');
                })
                .catch(error => {
                    console.error('No se pudo obtener la ruta de descarga predeterminada:', error);
                    if (overlay.classList.contains('open')) {
                        pathEl.textContent = tDesc('ruta_predeterminada_desconocida');
                    }
                });
        }
    }

    return new Promise(resolve => {
        resolveDownloadWarning = resolve;
    });
}

document.getElementById('download-warning-continue')?.addEventListener('click', () => {
    closeDownloadWarning(true);
});
document.getElementById('download-warning-cancel')?.addEventListener('click', () => {
    closeDownloadWarning(false);
});
document.getElementById('download-warning-close')?.addEventListener('click', () => {
    closeDownloadWarning(false);
});
document.getElementById('download-warning-modal')?.addEventListener('click', event => {
    if (event.target === event.currentTarget) closeDownloadWarning(false);
});
document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeDownloadWarning(false);
});

function juegoEstaInstalado(juego) {
    if (!juego) return false;
    if (Number(juego.instalado) === 1) return true;
    const ruta = String(juego.ruta_ejecutable || juego.exe_path || '').trim();
    const installPath = String(juego.install_path || '').trim();
    if (installPath) return true;
    return Boolean(ruta);
}

function juegoPuedeLanzarse(juego) {
    if (!juego) return false;
    const ruta = String(juego.ruta_ejecutable || juego.exe_path || '').trim();
    const installStage = String(juego.install_stage || '').trim();
    return Boolean(ruta) && installStage !== 'installer_pending';
}

function showBibliotecaFeedback(message) {
    if (!message) return;
    window.alert(String(message));
}

function actualizarBotonDetalles(juego) {
    const btn = document.getElementById('lib-hero-info-btn');
    if (!btn) return;

    const puedeLanzarse = juegoPuedeLanzarse(juego) && !esJuegoImportado(juego);
    btn.disabled = !puedeLanzarse;
    btn.setAttribute('aria-disabled', puedeLanzarse ? 'false' : 'true');
    btn.title = puedeLanzarse
        ? t('biblioteca.acceso-directo-si')
        : t('biblioteca.acceso-directo-no');

    btn.onclick = async () => {
        if (!puedeLanzarse) return;

        const juegoId = Number(juego?.id);
        if (!Number.isInteger(juegoId)) return;

        try {
            const result = await window.api.ejecutarAsync('biblioteca:createLauncherShortcut', juegoId);
            const shortcutName = result?.shortcutName || 'el acceso directo';
            //showBibliotecaFeedback(`Acceso directo especial creado: ${shortcutName}`);
        } catch (err) {
            console.error('No se pudo crear el acceso directo especial:', err);
            const message = String(err?.message || err || 'No se pudo crear el acceso directo especial.');
            showBibliotecaFeedback(message);
        }
    };
}

function getHeroMainButtonIconConfig(key) {
    switch (key) {
        case 'biblioteca.instalar':
            return {
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: '2',
                inner: '<path d="M12 3v11"/><polyline points="7 10 12 15 17 10"/><path d="M4 20h16"/>'
            };
        case 'biblioteca.configurar':
            return {
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: '2',
                inner: '<line x1="4" y1="6" x2="20" y2="6"/><circle cx="9" cy="6" r="2"/><line x1="4" y1="12" x2="20" y2="12"/><circle cx="15" cy="12" r="2"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="11" cy="18" r="2"/>'
            };
        case 'biblioteca.completar_instalacion':
            return {
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: '2',
                inner: '<path d="M21 16v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>'
            };
        default:
            return {
                fill: 'currentColor',
                stroke: 'none',
                strokeWidth: '0',
                inner: '<path d="M8 5v14l11-7z"/>'
            };
    }
}

function actualizarBotonJugar(juego) {
    const btn = document.getElementById('lib-hero-play-btn');
    if (!btn) return;

    const icon = btn.querySelector('svg');
    const label = btn.querySelector('span[data-i18n]') || btn.querySelector('span');
    if (esJuegoImportado(juego)) return configurarBotonJugarImportado(btn, juego, label, icon);
    const instalado = juegoEstaInstalado(juego);
    const jugando = juego?.id !== undefined && juegosEnEjecucionIds.has(String(juego.id));
    const ruta = String(juego?.ruta_ejecutable || juego?.exe_path || '').trim();
    const installPath = String(juego?.install_path || '').trim();
    const installStage = String(juego?.install_stage || '').trim();
    const pendienteInstalacion = installStage === 'installer_pending';
    const pendienteConfig = !ruta && !pendienteInstalacion && (Number(juego?.instalado) === 1 || Boolean(installPath));
    const key = jugando
        ? 'biblioteca.jugando'
        : (pendienteInstalacion ? 'biblioteca.completar_instalacion' : (pendienteConfig ? 'biblioteca.configurar' : (instalado ? 'biblioteca.jugar' : 'biblioteca.instalar')));

    if (label) {
        label.setAttribute('data-i18n', key);
        label.textContent = t(key);
    }
    if (icon) {
        const iconConfig = getHeroMainButtonIconConfig(key);
        icon.setAttribute('viewBox', '0 0 24 24');
        icon.setAttribute('fill', iconConfig.fill);
        icon.setAttribute('stroke', iconConfig.stroke);
        icon.setAttribute('stroke-width', iconConfig.strokeWidth);
        icon.innerHTML = iconConfig.inner;
        icon.style.display = '';
    }

    btn.disabled = Boolean(jugando);

    btn.onclick = async () => {
        if (!juego) return;

        if (jugando) return;

        if (instalado) {
            const ruta = String(juego.ruta_ejecutable || juego.exe_path || '').trim();
            if (ruta) {
                juegosEnEjecucionIds.add(String(juego.id));
                actualizarBotonJugar(juego);

                try {
                    await window.api.ejecutarAsync('biblioteca:iniciarSesion', juego.id);
                } catch (err) {
                    console.error('No se pudo iniciar sesión de juego:', err);
                }

                window.api.ejecutarAsync('biblioteca:launchJuego', { rutaEjecutable: ruta, juegoId: juego.id })
                    .catch((err) => {
                        console.error('No se pudo abrir el ejecutable:', err);
                        const message = String(err?.message || err || '');
                        const code = String(err?.code || '');
                        if (code === 'WINE_NOT_INSTALLED' || message.includes('WINE_NOT_INSTALLED')) {
                            alert(t('biblioteca.wine_requis'));
                        }
                        juegosEnEjecucionIds.delete(String(juego.id));
                        if (juegoActualId !== null && String(juegoActualId) === String(juego.id)) {
                            actualizarBotonJugar(juego);
                        }
                    });

                // La sesión queda abierta hasta que el watcher detecte la salida del ejecutable.
                return;
            }

            if (pendienteInstalacion && window.downloadManager?.completeInstallFlow) {
                await window.downloadManager.completeInstallFlow({
                    gameId: juego.id,
                    gameName: juego.nombre || '',
                    installPath
                });
                return;
            }

            abrirModalAjustes(juego);
            return;
        }

        try {
            if (key === 'biblioteca.instalar') {
                const confirmed = await requestDownloadWarning();
                if (!confirmed) return;
            }
            await abrirModalDescargas(juego);
        } catch (err) {
            console.error('No se pudo abrir el popup de descargas:', err);
        }
    };
}


// ══════════════════════════════════════════════
// INIT
// ══════════════════════════════════════════════
async function initBiblioteca(options = {}) {
    const hasExplicitSelectedGameId = Object.prototype.hasOwnProperty.call(options, 'selectedGameId');
    const { selectedGameId = juegoActualId } = options;
    primeraCarga = true;

    // Cargar o migrar el estado antes de renderizar categorías o aceptar cambios.
    await loadCategoryPreferencesFromDatabase();

    try {
        const activeGameIds = await window.api.ejecutarAsync('biblioteca:getJuegosEnEjecucion');
        // Si se abrió desde acceso directo de juego, usar el ID del juego lanzado directamente
        const launchCtx = window.appLaunchContext || {};
        const explicitGameId = launchCtx.launchGameId ? Number(launchCtx.launchGameId) : null;
        juegosEnEjecucionIds.clear();
        if (Array.isArray(activeGameIds)) {
            activeGameIds.forEach(gameId => juegosEnEjecucionIds.add(String(gameId)));
        }
        if (Number.isInteger(explicitGameId)) juegosEnEjecucionIds.add(String(explicitGameId));
    } catch (e) {
        console.warn('No se pudo obtener sesiones activas al iniciar:', e);
    }

    console.log('📚 Iniciando Biblioteca...');

    // 1. RESET TOTAL DE VISIBILIDAD (Independientemente de si hay juegos o no)
    const root = document.querySelector('.biblioteca-root');
    const emptyState = document.getElementById('empty-state');
    const heroSection = document.querySelector('.lib-hero-section');
    const libraryGrid = document.getElementById('library-grid');
    const libraryEmpty = document.getElementById('library-empty');

    if (root) root.style.display = 'block'; 
    if (emptyState) emptyState.style.display = 'none';
    if (libraryEmpty) libraryEmpty.style.display = 'none';
    
    // Mostrar skeletons mientras carga
    mostrarSkeletons();

    try {
        const juegosBD = await cargarJuegosDeDB();

        if (juegosBD && juegosBD.length > 0) {
            updateLibraryTotalCount(juegosBD.length);
            juegoMasNuevoId = juegosBD.filter((g) => !esJuegoImportado(g))
                .sort((a, b) => Number(b.id || 0) - Number(a.id || 0))[0]?.id ?? null;
            const maxGameId = Number(juegoMasNuevoId) || 0;
            let seenNewBadgeMaxId = getSeenNewBadgeMaxId();
            // Si la BD se reseteó/copió y los ids bajaron, el storage puede quedar "por delante"
            // y nunca volver a mostrar NEW. Auto-reparación: clamp al máximo actual.
            if (seenNewBadgeMaxId > maxGameId) {
                overwriteSeenNewBadgeMaxId(maxGameId);
                seenNewBadgeMaxId = maxGameId;
            }
            mostrarBadgeNuevo = Boolean(maxGameId) && maxGameId > seenNewBadgeMaxId;

            const addedMeta = getAddedMeta();
            // Mismo caso que arriba: si el estado local quedó con ids mayores a la BD actual,
            // no se marcan nuevos juegos como "actividad reciente".
            if (Number(addedMeta.maxKnownId) > maxGameId) {
                addedMeta.maxKnownId = maxGameId;
            }
            const currentIds = new Set(juegosBD.map((g) => String(g.id)));
            const activityMap = { ...(addedMeta.activities || {}) };

            // Limpia ids borrados para no ensuciar estado local
            Object.keys(activityMap).forEach((id) => {
                if (!currentIds.has(id)) delete activityMap[id];
            });

            if (addedMeta.maxKnownId === 0) {
                // Primera vez: no reordenamos toda la biblioteca existente.
                addedMeta.maxKnownId = maxGameId;
            } else if (maxGameId > addedMeta.maxKnownId) {
                // Nuevos juegos añadidos desde la última visita.
                // IMPORTANTE: usamos fecha_agregado real de la BD en lugar de Date.now()
                // para que un juego agregado hace días no aparezca como "actividad reciente".
                const fechaMap = new Map(
                    juegosBD.map(g => [String(g.id), Number(g.fecha_agregado) || 0])
                );
                const nuevosIds = juegosBD
                    .map((g) => Number(g.id) || 0)
                    .filter((id) => id > addedMeta.maxKnownId)
                    .sort((a, b) => a - b);
                nuevosIds.forEach((id) => {
                    const fechaAgregado = fechaMap.get(String(id)) || 0;
                    activityMap[String(id)] = fechaAgregado > 0
                        ? fechaAgregado
                        : Date.now();
                });
                addedMeta.maxKnownId = maxGameId;
            }

            addedMeta.activities = activityMap;
            setAddedMeta(addedMeta);

            const getActivity = (game) => {
                const lastPlayed = Number(game?.last_played) || 0;
                const addedAt = Number(activityMap[String(game?.id ?? '')]) || 0;
                return Math.max(lastPlayed, addedAt);
            };

            let ultimosJugados = [...juegosBD]
                .sort((a, b) => {
                    const byActivity = getActivity(b) - getActivity(a);
                    if (byActivity !== 0) return byActivity;
                    // Desempate: juegos añadidos más recientemente primero.
                    return Number(b?.id || 0) - Number(a?.id || 0);
                })
                .slice(0, 20);

            // Si hay NEW, garantizamos que el juego más nuevo esté en el carrusel para que se vea el badge.
            if (mostrarBadgeNuevo && juegoMasNuevoId) {
                const newId = String(juegoMasNuevoId);
                const alreadyInCarousel = ultimosJugados.some((g) => String(g?.id) === newId);
                if (!alreadyInCarousel) {
                    const game = juegosBD.find((g) => String(g?.id) === newId);
                    if (game) {
                        ultimosJugados = [game, ...ultimosJugados].slice(0, 20);
                    }
                }
            }

            // --- 2. PREPARAR DATOS PARA LA BIBLIOTECA (A-Z) ---
            todosLosJuegos = [...juegosBD].sort((a, b) =>
                a.nombre.localeCompare(b.nombre, undefined, { sensitivity: 'base' })
            );
            renderLibraryCategories();

            console.log(`✅ Juegos cargados: ${todosLosJuegos.length}`);


            const initialSelectedGameId =
                (!hasExplicitSelectedGameId && mostrarBadgeNuevo && juegoMasNuevoId)
                    ? juegoMasNuevoId
                    : selectedGameId;

            renderCarousel(ultimosJugados, initialSelectedGameId);
            renderFiltrosStore(todosLosJuegos);
            bpInitOrden();   // [design] tri mémorisé
            renderGrid(todosLosJuegos);
            bpPintarArriba();   // [design] Reprendre + statistiques
            // [design] « JOUER » depuis les mises en avant : on sélectionne le jeu, puis on passe par
            // le vrai bouton Jouer (store fermé, sessions, installation… tout reste identique).
            if (window.__heroJugar) {
                const pedido = window.__heroJugar;
                window.__heroJugar = null;
                const juegoPedido = todosLosJuegos.find((j) => String(j.id) === String(pedido.id));
                if (juegoPedido) {
                    seleccionarJuegoDesdeGrid(juegoPedido);
                    setTimeout(() => document.getElementById('lib-hero-play-btn')?.click(), 700);
                }
            }
            if (mostrarBadgeNuevo && juegoMasNuevoId) {
                setSeenNewBadgeMaxId(juegoMasNuevoId);
            }

        } else {
            updateLibraryTotalCount(0);
            todosLosJuegos = [];
            renderLibraryCategories();
            renderFiltrosStore([]);
            juegoMasNuevoId = null;
            mostrarBadgeNuevo = false;
            console.log('⚠️ Biblioteca vacía. Configurando UI de bienvenida...');
            
            // Ocultamos la estructura de la biblioteca para mostrar el landing vacío
            if (root) root.style.display = 'none';
            if (emptyState) emptyState.style.display = 'flex';

            const ctaBtn = document.getElementById('empty-cta-btn');
            if (ctaBtn) {
                // Usamos onclick para evitar acumular listeners si se llama varias veces
                ctaBtn.onclick = () => {
                    const botonNexus = document.querySelector('.btn-nav[data-i18n$=".nexus"]');
                    if (botonNexus) {
                        botonNexus.click(); // mismo flujo que el menú superior (activo + navegación)
                        return;
                    }

                    if (window.navigateTo) {
                        window.navigateTo('../pages/nexus/nexus.html', 'nexus');
                        return;
                    }

                    window.location.href = '../pages/nexus/nexus.html';
                };
                setTimeout(() => ctaBtn.focus(), 100);
            }
        }
        
    } catch (err) {
        console.error('❌ Error en initBiblioteca:', err);
        mostrarEmpty();
    }

    if (window.controllerLayout) window.controllerLayout._applyToDOM();
    initSearch();
    window.scrollTo(0, 0);

    try {
        const dependencyStatus = await window.api.ejecutarAsync('app:check-ankergames-deps');
        if (dependencyStatus && dependencyStatus.ok === false) {
            console.warn('[biblioteca] AnkerGames no disponible en Linux:', dependencyStatus.detail || dependencyStatus.message);
            showAnkerGamesLinuxWarning(dependencyStatus.message || t('biblioteca.dependencias.mensaje'));
        }
    } catch (error) {
        console.warn('[biblioteca] No se pudo comprobar dependencias de AnkerGames:', error);
    }
}

function limpiarInterfazVacia() {
    const heroBg = document.getElementById('hero-bg');
    const heroLogo = document.getElementById('hero-logo');
    const heroArt = document.getElementById('hero-art');
    const track = document.getElementById('carousel-track');

    if (heroBg) heroBg.style.backgroundImage = 'none';
    if (heroLogo) heroLogo.src = ''; // O un logo por defecto de tu app
    if (heroArt) heroArt.style.opacity = '0';
    if (track) track.innerHTML = '';
    
    // Opcional: Poner textos genéricos
    const fields = ['hero-desc', 'hero-year', 'hero-genre', 'hero-hours'];
    fields.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.textContent = '—';
    });
}




// ══════════════════════════════════════════════
// BASE DE DATOS (IPC con main process)
// ══════════════════════════════════════════════
async function cargarJuegosDeDB() {
    try {
        // Llama al main process de Electron via preload en paralelo
        const [juegos, importados, ocultosNativos] = await Promise.all([
            window.api.ejecutarAsync('biblioteca:getJuegos'),
            cargarJuegosImportados(),
            window.api.ejecutarAsync('importacion:getOcultosNativos').catch(() => [])
        ]);
        const setOcultos = new Set((ocultosNativos || []).map(String));
        const todos = [...(juegos || []).map((j) => (setOcultos.has(String(j.id)) ? { ...j, oculto: true } : j)), ...importados];
        juegosOcultos = todos.filter((j) => j.oculto).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), undefined, { sensitivity: 'base' }));
        return todos.filter((j) => !j.oculto);
    } catch (e) {
        console.warn('IPC no disponible, usando datos de prueba');
        return JUEGOS_PRUEBA;
    }
}

async function agregarJuego(juego) {
    try {
        await window.api.ejecutarAsync('biblioteca:addJuego', juego);
        await initBiblioteca(); // Recargar
    } catch (e) {
        console.error('Error agregando juego:', e);
    }
}

// ══════════════════════════════════════════════
// DATOS DE PRUEBA (mientras no hay BD real)
// Imágenes desde IGDB / Steam CDN
// ══════════════════════════════════════════════
const JUEGOS_PRUEBA = [
    {
        id: 1,
        nombre: 'Resident Evil 4',
        igdb_id: 8435,
        steam_id: 2050650,
        descripcion: 'Leon S. Kennedy es enviado a Europa para rescatar a la hija del presidente de EE.UU. Una experiencia que redefinió el survival horror.',
        genero: 'Survival Horror',
        anio: 2023,
        horas_jugadas: 28,
        last_played: Date.now() - 1000 * 60 * 60 * 2,
        cover_url: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co6bo0.jpg',
        art_url: 'https://cdn.akamai.steamstatic.com/steam/apps/2050650/library_hero.jpg',
    },
    {
        id: 2,
        nombre: 'Cyberpunk 2077',
        igdb_id: 1877,
        steam_id: 1091500,
        descripcion: 'Un RPG de mundo abierto ambientado en la megalópolis de Night City, donde la lucha por la supervivencia y el poder se entremezclan.',
        genero: 'RPG',
        anio: 2020,
        horas_jugadas: 87,
        last_played: Date.now() - 1000 * 60 * 60 * 24,
        cover_url: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co4wxy.jpg',
        art_url: 'https://cdn.akamai.steamstatic.com/steam/apps/1091500/library_hero.jpg',
    },
    {
        id: 3,
        nombre: 'Elden Ring',
        igdb_id: 119133,
        steam_id: 1245620,
        descripcion: 'Sumérgete en las Tierras Intermedias, un vasto mundo de fantasía oscura creado por Hidetaka Miyazaki y George R. R. Martin.',
        genero: 'Action RPG',
        anio: 2022,
        horas_jugadas: 145,
        last_played: Date.now() - 1000 * 60 * 60 * 48,
        cover_url: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co4jni.jpg',
        art_url: 'https://cdn.akamai.steamstatic.com/steam/apps/1245620/library_hero.jpg',
    },
    {
        id: 4,
        nombre: 'God of War',
        igdb_id: 37663,
        steam_id: 1593500,
        descripcion: 'Kratos y su hijo Atreus emprenden un viaje por los Nueve Reinos nórdicos. Una historia épica sobre la paternidad y la redención.',
        genero: 'Action Adventure',
        anio: 2022,
        horas_jugadas: 34,
        last_played: Date.now() - 1000 * 60 * 60 * 72,
        cover_url: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co5w5t.jpg',
        art_url: 'https://cdn.akamai.steamstatic.com/steam/apps/1593500/library_hero.jpg',
    },
    {
        id: 5,
        nombre: 'Baldur\'s Gate 3',
        igdb_id: 119171,
        steam_id: 1086940,
        descripcion: 'Un RPG de rol por turnos que te sumerge en el universo de Dungeons & Dragons con libertad de elección y consecuencias reales.',
        genero: 'RPG',
        anio: 2023,
        horas_jugadas: 210,
        last_played: Date.now() - 1000 * 60 * 60 * 100,
        cover_url: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co6li8.jpg',
        art_url: 'https://cdn.akamai.steamstatic.com/steam/apps/1086940/library_hero.jpg',
    },
    {
        id: 6,
        nombre: 'The Witcher 3',
        igdb_id: 1942,
        steam_id: 292030,
        descripcion: 'Geralt de Rivia rastrea a su hija adoptiva a través de un mundo abierto devastado por la guerra. Uno de los mejores RPGs de la historia.',
        genero: 'RPG',
        anio: 2015,
        horas_jugadas: 320,
        last_played: Date.now() - 1000 * 60 * 60 * 200,
        cover_url: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co1wyy.jpg',
        art_url: 'https://cdn.akamai.steamstatic.com/steam/apps/292030/library_hero.jpg',
    },
    {
        id: 7,
        nombre: 'Dark Souls III',
        igdb_id: 11133,
        steam_id: 374320,
        descripcion: 'La llama se desvanece. En la Era de la Decadencia, los no-muertos emprenden una última peregrinación hacia la Primera Llama.',
        genero: 'Action RPG',
        anio: 2016,
        horas_jugadas: 95,
        last_played: Date.now() - 1000 * 60 * 60 * 300,
        cover_url: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co1vcf.jpg',
        art_url: 'https://cdn.akamai.steamstatic.com/steam/apps/374320/library_hero.jpg',
    },
    {
        id: 8,
        nombre: 'Hollow Knight',
        igdb_id: 36062,
        steam_id: 367520,
        descripcion: 'Explora las entrañas de Hallownest, un vasto reino subterráneo de insectos arruinados y héroes olvidados.',
        genero: 'Metroidvania',
        anio: 2017,
        horas_jugadas: 42,
        last_played: Date.now() - 1000 * 60 * 60 * 500,
        cover_url: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co1rgi.jpg',
        art_url: 'https://cdn.akamai.steamstatic.com/steam/apps/367520/library_hero.jpg',
    },
];





// ══════════════════════════════════════════════
// HERO
// ══════════════════════════════════════════════
let heroTimeout = null;
let primeraCarga = true;
let heroLogoToken = 0; // [rework] invalide les chargements de logo/art d'une sélection précédente

function activarHero(juego, index, options = {}) {
    const { force = false } = options;
    const heroSection = document.querySelector('.lib-hero-section');
    
    if (!juego) {
        if (heroSection) heroSection.style.display = 'none';
        juegoActualId = null;
        return;
    }

    if (juego.id === juegoActualId && !force) return; 
    juegoActualId = juego.id;

    if (heroSection) heroSection.style.display = 'flex';
    juegoActivoIndex = index;

    if (heroTimeout) clearTimeout(heroTimeout);

    const animatedElements = document.querySelectorAll(
        '.lib-hero-logo, .lib-hero-title-fallback, .lib-hero-desc, .lib-hero-art, .lib-hero-meta' // [rework] le titre s'efface aussi pendant la transition
    );

    // FUNCIÓN AUXILIAR: Fuerza a IGDB a dar calidad 1080p
    const optimizarImagenIGDB = (url) => {
        if (!url) return null;
        if (url.includes('images.igdb.com')) {
            // Reemplaza cualquier tamaño (t_thumb, t_cover_big, etc) por t_1080p
            return url.replace(/\/t_[^\/]+/, '/t_1080p');
        }
        return url;
    };

    const aplicarDatos = () => {
        const heroBg    = document.getElementById('lib-hero-bg');
        const heroLogo  = document.getElementById('lib-hero-logo');
        const heroArt   = document.getElementById('lib-hero-art');
        const heroDesc  = document.getElementById('lib-hero-desc');
        const heroYear  = document.getElementById('lib-hero-year');
        const heroGenre = document.getElementById('lib-hero-genre');
        const heroHours = document.getElementById('lib-hero-hours');

        if (heroDesc)  heroDesc.textContent  = juego.descripcion || '—';
        if (heroYear)  heroYear.textContent  = juego.anio || '—';
        if (heroGenre) heroGenre.textContent = juego.genero || '—';
        if (heroHours) heroHours.textContent = formatHoras(juego.horas_jugadas);

        // --- Cascada de Arte en HD ---
        const fuentesArte = [
            normalizeMediaUrl(optimizarImagenIGDB(juego.art_url)),
            juego.steam_id ? `https://cdn.akamai.steamstatic.com/steam/apps/${juego.steam_id}/library_hero.jpg` : null,
            normalizeMediaUrl(optimizarImagenIGDB(juego.screenshot_url)),
            normalizeMediaUrl(optimizarImagenIGDB(juego.artwork_url)),
            normalizeMediaUrl(optimizarImagenIGDB(juego.cover_url))
        ].filter(Boolean);

        let intentoArt = 0;
        const imgTemp = new Image();

        const cargarSiguienteFuente = () => {
            if (intentoArt < fuentesArte.length) {
                imgTemp.src = fuentesArte[intentoArt];
            }
        };

        imgTemp.onload = () => {
            if (juegoActualId !== juego.id) return; // [rework] art tardif d'une sélection précédente
            const urlFinal = fuentesArte[intentoArt];
            if (heroArt) heroArt.src = urlFinal;
            // El fondo también usará la versión HD para que el blur se vea más "orgánico"
            if (heroBg) heroBg.style.backgroundImage = `url('${urlFinal}')`;
        };

        imgTemp.onerror = () => {
            intentoArt++;
            cargarSiguienteFuente();
        };

        cargarSiguienteFuente();

        // --- Gestión de Logo ---
        if (heroLogo) {
            const logoUrl =
                normalizeMediaUrl(juego.logo_url) ||
                (juego.steam_id
                    ? `https://cdn.akamai.steamstatic.com/steam/apps/${juego.steam_id}/logo.png`
                    : normalizeMediaUrl(optimizarImagenIGDB(juego.cover_url)));

            const finalizarTransicion = () => {
                animatedElements.forEach(el => el.classList.remove('hero-is-changing'));
            };
            // [rework] Un seul état visible : logo OU titre du jeu courant, jamais un texte périmé.
            // Le titre reste dans le DOM (lecteurs d'écran) mais masqué visuellement quand le logo s'affiche.
            // Le logo est préchargé hors DOM ; un chargement tardif d'une sélection précédente est ignoré (jeton).
            const tituloFallback = document.getElementById('lib-hero-title-fallback');
            const token = ++heroLogoToken;
            const esActual = () => token === heroLogoToken && juegoActualId === juego.id;
            if (tituloFallback) tituloFallback.textContent = juego.nombre || '';
            const mostrarTituloTexto = () => {
                if (!esActual()) return;
                heroLogo.removeAttribute('src');
                heroLogo.hidden = true;
                heroLogo.alt = '';
                if (tituloFallback) { tituloFallback.textContent = juego.nombre || ''; tituloFallback.hidden = false; tituloFallback.classList.remove('lib-hero-title--sr'); }
                finalizarTransicion();
            };
            const mostrarLogo = (url) => {
                if (!esActual()) return;
                heroLogo.src = url;
                heroLogo.alt = '';
                heroLogo.hidden = false;
                if (tituloFallback) { tituloFallback.hidden = false; tituloFallback.classList.add('lib-hero-title--sr'); }
                finalizarTransicion();
            };
            heroLogo.onload = null; heroLogo.onerror = null;
            const esLogo = juego.logo_url || juego.steam_id;
            if (!esLogo || !logoUrl) {
                mostrarTituloTexto();
            } else {
                // Pendant le chargement : ni ancien logo ni ancien titre.
                heroLogo.hidden = true;
                heroLogo.removeAttribute('src');
                if (tituloFallback) tituloFallback.hidden = true;
                const pre = new Image();
                pre.onload = () => {
                    // [design] Un logo est une image large et détourée ; une jaquette portrait/carrée n'en est pas un.
                    if (pre.naturalWidth && pre.naturalWidth / pre.naturalHeight < 1.25) return mostrarTituloTexto();
                    mostrarLogo(logoUrl);
                };
                pre.onerror = mostrarTituloTexto;
                pre.src = logoUrl;
                // Réseau lent : le titre s'affiche au bout de 4 s plutôt qu'un héros sans nom.
                setTimeout(() => { if (esActual() && heroLogo.hidden && tituloFallback?.hidden) mostrarTituloTexto(); }, 4000);
            }
        }

        heroTimeout = null;


        //CARGAR BOTON DE AJUSTES
        const btnSettings = document.getElementById('lib-hero-settings-btn');
            if (btnSettings) {
                btnSettings.onclick = () => abrirModalAjustes(juego);
            }

        actualizarBotonDetalles(juego);
        actualizarBotonJugar(juego);
        aplicarHeroImportado(juego);
        };

    if (primeraCarga) {
        primeraCarga = false;
        aplicarDatos();
        animatedElements.forEach(el => el.classList.remove('hero-is-changing'));
    } else {
        animatedElements.forEach(el => el.classList.add('hero-is-changing'));
        heroTimeout = setTimeout(aplicarDatos, 300);
    }

    document.querySelectorAll('.carousel-card').forEach((c, i) => {
        c.classList.toggle('active', i === index);
    });
}


// ══════════════════════════════════════════════
// CARRUSEL
// ══════════════════════════════════════════════
function renderCarousel(juegos, selectedGameId = null) {
    const track = document.getElementById('carousel-track');
    const count = document.getElementById('carousel-count');
    if (!track) return;

    carouselCurrentGames = Array.isArray(juegos) ? juegos : [];

    // Si no hay juegos, limpiamos y salimos
    if (!juegos || juegos.length === 0) {
        track.innerHTML = '';
        if (count) count.textContent = '0 juegos';
        updateCarouselArrows();
        return;
    }

    if (count) {
        const label = t('biblioteca.juegos-label') || 'juegos';
        count.textContent = `${juegos.length} ${label}`;
    }

    track.innerHTML = juegos.map((juego, i) => esJuegoImportado(juego) ? `
        <div class="carousel-card focusable is-imported${juego.estado_store !== 'instalado' ? ' is-absent' : ''}${juego.cover_url ? '' : ' has-monogram'}" tabindex="0" data-index="${i}" data-id="${escapeHtml(juego.id)}" data-store="${escapeHtml(juego.origen_store)}">
            ${htmlPortadaImportado(juego)}
            <div class="card-playtime">${escapeHtml(nombreStore(juego.origen_store))}</div>
        </div>
    ` : `
        <div class="carousel-card focusable${juego.cover_url ? '' : ' has-monogram'}" tabindex="0" data-index="${i}" data-id="${juego.id}">
            ${mostrarBadgeNuevo && juego.id === juegoMasNuevoId ? '<span class="lib-card-new-badge">NEW</span>' : ''}
            ${bpPortada(juego)}
            <div class="card-playtime">${formatHoras(juego.horas_jugadas)}</div>
        </div>
    `).join('');

    bpPrepararPortadas(track);   // [design] jaquettes de secours
    track.onscroll = () => updateCarouselArrows();

    track.querySelectorAll('.carousel-card').forEach((card, i) => {
        card.addEventListener('click', () => activarHero(juegos[i], i));
        card.addEventListener('focus', () => {
            if (!focoDentroCarrusel) {
                scrollVentanaArriba();
                focoDentroCarrusel = true;
            }
            activarHero(juegos[i], i);
            centrarCardEnCarrusel(track, card);
        });
    });

    // Selección inicial del hero (preservando juego si existe en la lista actual)
    let heroIndex = 0;
    let heroGame = juegos[0];

    if (selectedGameId !== null && selectedGameId !== undefined) {
        const idx = juegos.findIndex(j => String(j.id) === String(selectedGameId));
        if (idx >= 0) {
            heroIndex = idx;
            heroGame = juegos[idx];
        } else {
            const fallback = Array.isArray(todosLosJuegos)
                ? todosLosJuegos.find(j => String(j?.id) === String(selectedGameId))
                : null;
            if (fallback) {
                heroIndex = -1;
                heroGame = fallback;
            }
        }
    }

    activarHero(heroGame, heroIndex, { force: true });
    if (heroIndex >= 0) {
        const selectedCard = track.querySelectorAll('.carousel-card')[heroIndex];
        if (selectedCard) centrarCardEnCarrusel(track, selectedCard);
    }
    updateCarouselArrows();
}

function scrollCarousel(direction) {
    const track = document.getElementById('carousel-track');
    if (!track) return;

    const scrollAmount = Math.max(320, Math.floor(track.clientWidth * 0.75));
    track.scrollBy({
        left: direction * scrollAmount,
        behavior: 'smooth'
    });

    setTimeout(updateCarouselArrows, 120);
    setTimeout(updateCarouselArrows, 420);
}

function updateCarouselArrows() {
    const track = document.getElementById('carousel-track');
    const prev = document.getElementById('carousel-prev');
    const next = document.getElementById('carousel-next');
    if (!track || !prev || !next) return;

    const maxScroll = track.scrollWidth - track.clientWidth;
    if (maxScroll <= 10) {
        prev.style.display = 'none';
        next.style.display = 'none';
        return;
    }

    prev.style.display = track.scrollLeft > 10 ? 'flex' : 'none';
    next.style.display = track.scrollLeft >= maxScroll - 10 ? 'none' : 'flex';
}

function centrarCardEnCarrusel(track, card) {
    if (!track || !card) return;
    const targetLeft = card.offsetLeft - (track.clientWidth / 2) + (card.clientWidth / 2);
    track.scrollTo({
        left: Math.max(0, targetLeft),
        behavior: 'smooth'
    });
}

function scrollVentanaArriba() {
    const mainFrame = document.getElementById('main-frame');
    if (mainFrame) {
        mainFrame.scrollTo({ top: 0, behavior: 'smooth' });
        return;
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function seleccionarJuegoDesdeGrid(juego) {
    if (!juego) return;

    scrollVentanaArriba();

    const idx = Array.isArray(carouselCurrentGames)
        ? carouselCurrentGames.findIndex(j => String(j?.id) === String(juego.id))
        : -1;

    if (idx >= 0) {
        activarHero(carouselCurrentGames[idx], idx, { force: true });
        const track = document.getElementById('carousel-track');
        const card = track?.querySelectorAll?.('.carousel-card')?.[idx] || null;
        if (track && card) {
            centrarCardEnCarrusel(track, card);
        }
        focusMainLibraryAction();
        setTimeout(() => focusMainLibraryAction(), 180);
        setTimeout(() => focusMainLibraryAction(), 360);
        return;
    }

    activarHero(juego, -1, { force: true });
    focusMainLibraryAction();
    setTimeout(() => focusMainLibraryAction(), 180);
    setTimeout(() => focusMainLibraryAction(), 360);
}

function initListenersCarrusel() {
    if (listenersCarruselInicializados) return;
    listenersCarruselInicializados = true;

    // Cuando el foco sale del carrusel, permitimos que al volver
    // se dispare de nuevo el scroll hacia arriba.
    document.addEventListener('focusin', (e) => {
        if (!e.target.closest('.carousel-card')) {
            focoDentroCarrusel = false;
        }
    }, true);
}

window.scrollCarousel = scrollCarousel;




// ══════════════════════════════════════════════
// [design] BIBLIOTHÈQUE+ : reprendre, statistiques, tri, cartes enrichies, jaquettes de secours
// ══════════════════════════════════════════════
const BP_ORDEN_KEY = 'biblioteca:orden';
const BP_ORDENES = ['recent', 'tiempo', 'az', 'agregado', 'instalados'];
const BP_OSCURAS_KEY = 'biblioteca:portadas-oscuras';
const BP_JOUR_MS = 24 * 60 * 60 * 1000;
// textes anglais de secours (langues sans clés biblioteca.plus)
const BP_EN = {
    continuar: 'Continue', descubrir: 'Up next', ultima: 'Last played {hace}', total: '{duracion} total',
    agregado: 'Added {hace}', jamais: 'Never played', detalles: 'Details', instalado: 'Installed', no_instalado: 'Not installed', nuevo: 'New',
    stats: { aria: 'Library statistics', total: 'Play time', juegos: 'Games', instalados: 'Installed', top: 'Most played', semana: 'This week', racha: 'Streak', racha_valor: '{n} d' },
    orden: { titulo: 'Sort', recent: 'Recent', tiempo: 'Play time', az: 'A–Z', agregado: 'Recently added', instalados: 'Installed first' },
    vacio: {
        busqueda: 'No results for “{q}”', filtro: 'No games in this filter', titulo: 'No games to show',
        sub_busqueda: 'Check the spelling, or look for this game in the catalog.', sub_filtro: 'Try another genre or store.',
        sub: 'Add or import games to fill your library.', limpiar: 'Clear search', reiniciar: 'Reset filters',
        catalogo: 'Browse the catalog', importar: 'Import games'
    }
};
let bpEstadisticas = null;
let bpOrden = (() => {
    try { const v = localStorage.getItem(BP_ORDEN_KEY); return BP_ORDENES.includes(v) ? v : 'recent'; } catch { return 'recent'; }
})();

function tp(sub, vars = {}) {
    const clave = `biblioteca.plus.${sub}`;
    const v = t(clave);
    const texto = (typeof v === 'string' && v !== clave) ? v : obtenerRuta(BP_EN, sub);
    return formatTemplate(texto ?? sub, vars);
}
function obtenerRuta(obj, ruta) { return String(ruta).split('.').reduce((o, k) => (o ? o[k] : undefined), obj); }
function bpLang() { return document.documentElement.lang || 'en'; }

// « 14 h », « 1,5 h », « 35 min », « Jamais lancé »
function bpDuracion(horas, { vacio = true } = {}) {
    const h = Number(horas) || 0;
    if (h <= 0) return vacio ? tp('jamais') : '0 h';
    if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
    const nf = new Intl.NumberFormat(bpLang(), { maximumFractionDigits: h < 10 ? 1 : 0 });
    return `${nf.format(h)} h`;
}
// ms (ou s pour d'anciennes lignes) → ms
function bpMs(v) { const n = Number(v) || 0; return n > 0 && n < 1e12 ? n * 1000 : n; }
// « il y a 2 j », « hier », « il y a 3 h »
function bpHace(ms) {
    const diff = bpMs(ms) - Date.now();
    let rtf;
    try { rtf = new Intl.RelativeTimeFormat(bpLang(), { numeric: 'auto', style: 'short' }); } catch { return ''; }
    const abs = Math.abs(diff);
    if (abs < 60 * 60 * 1000) return rtf.format(Math.round(diff / 60000), 'minute');
    if (abs < BP_JOUR_MS) return rtf.format(Math.round(diff / 3600000), 'hour');
    if (abs < 30 * BP_JOUR_MS) return rtf.format(Math.round(diff / BP_JOUR_MS), 'day');
    if (abs < 365 * BP_JOUR_MS) return rtf.format(Math.round(diff / (30 * BP_JOUR_MS)), 'month');
    return rtf.format(Math.round(diff / (365 * BP_JOUR_MS)), 'year');
}
// teinte stable dérivée du nom
function bpTeinte(nombre) {
    let h = 0;
    for (const c of String(nombre || '')) h = (h * 31 + c.codePointAt(0)) >>> 0;
    return h % 360;
}
// URL sûre dans un style inline url('…')
// (encodeURIComponent laisse passer ' ( ) : encodage manuel)
function bpPctUrl(url) { return String(url).replace(/["'()\\\n\r]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`); }
function bpCssUrl(url) { return escapeHtml(bpPctUrl(url)); }
function bpArte(juego) {
    const igdbHd = (u) => (u && u.includes('images.igdb.com') ? u.replace(/\/t_[^/]+/, '/t_1080p') : u);
    return normalizeMediaUrl(igdbHd(juego?.art_url || juego?.artwork_url || juego?.screenshot_url || ''));
}
function bpInstalado(juego) {
    return esJuegoImportado(juego) ? juego.estado_store === 'instalado' : juegoEstaInstalado(juego);
}
function bpEsNuevo(juego) {
    if (esJuegoImportado(juego) || Number(juego?.last_played) > 0 || Number(juego?.horas_jugadas) > 0) return false;
    const agregado = bpMs(juego?.fecha_agregado);
    return agregado > 0 && Date.now() - agregado < 7 * BP_JOUR_MS;
}

// ── Tri ──
function bpOrdenar(juegos) {
    const nombre = (a, b) => String(a.nombre || '').localeCompare(String(b.nombre || ''), undefined, { sensitivity: 'base' });
    const reciente = (j) => bpMs(j.last_played);
    const agregado = (j) => bpMs(j.fecha_agregado) || 0;
    const cmp = {
        recent: (a, b) => (reciente(b) - reciente(a)) || (agregado(b) - agregado(a)) || nombre(a, b),
        tiempo: (a, b) => ((Number(b.horas_jugadas) || 0) - (Number(a.horas_jugadas) || 0)) || nombre(a, b),
        az: nombre,
        agregado: (a, b) => (agregado(b) - agregado(a)) || ((Number(b.id) || 0) - (Number(a.id) || 0)) || nombre(a, b),
        instalados: (a, b) => (Number(bpInstalado(b)) - Number(bpInstalado(a))) || (reciente(b) - reciente(a)) || nombre(a, b)
    }[bpOrden] || nombre;
    return [...juegos].sort(cmp);
}

function bpInitOrden() {
    const grupo = document.getElementById('bp-sort');
    if (!grupo) return;
    grupo.querySelectorAll('[data-bp-orden]').forEach((btn) => {
        const activo = btn.dataset.bpOrden === bpOrden;
        btn.setAttribute('aria-checked', activo ? 'true' : 'false');
        btn.classList.toggle('active', activo);
        btn.onclick = () => {
            if (bpOrden === btn.dataset.bpOrden) return;
            bpOrden = btn.dataset.bpOrden;
            try { localStorage.setItem(BP_ORDEN_KEY, bpOrden); } catch {}
            libraryPagingState.page = 0;
            bpInitOrden();
            renderGrid(todosLosJuegos, libraryPagingState.query);
        };
    });
}

// ── Jaquettes : secours généré + détection des jaquettes « logo sur noir » ──
function bpPortada(juego) {
    const cover = normalizeMediaUrl(juego.cover_url);
    const arte = bpArte(juego);
    const nombre = escapeHtml(juego.nombre);
    return `<span class="bp-backdrop" aria-hidden="true" style="--bp-hue:${bpTeinte(juego.nombre)}${arte ? `;--bp-art:url('${bpCssUrl(arte)}')` : ''}"></span>
            ${cover ? `<img src="${escapeHtml(cover)}" alt="${nombre}" draggable="false" loading="lazy" data-bp-cover>` : ''}
            <div class="lib-card-monogram bp-ph" aria-hidden="true" style="--bp-hue:${bpTeinte(juego.nombre)}">
                ${arte ? `<span class="bp-ph-art" style="background-image:url('${bpCssUrl(arte)}')"></span>` : ''}
                <span class="bp-ph-title">${nombre}</span>
            </div>`;
}

function bpLeerOscuras() {
    try { return JSON.parse(localStorage.getItem(BP_OSCURAS_KEY) || '{}') || {}; } catch { return {}; }
}
const bpOscuras = bpLeerOscuras();
const bpColaAnalisis = [];
let bpAnalisisEnCurso = 0;
function bpGuardarOscura(url, valor) {
    bpOscuras[url] = valor;
    const claves = Object.keys(bpOscuras);
    if (claves.length > 500) claves.slice(0, claves.length - 500).forEach((k) => delete bpOscuras[k]);
    try { localStorage.setItem(BP_OSCURAS_KEY, JSON.stringify(bpOscuras)); } catch {}
}
// Échantillonne l'image sur un petit canvas (requête CORS à part) ; sans CORS : on abandonne en silence.
function bpMedirOscura(url) {
    return new Promise((resolve) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.decoding = 'async';
        im.onload = () => {
            try {
                const w = 12, h = 18;
                const cv = document.createElement('canvas');
                cv.width = w; cv.height = h;
                const ctx = cv.getContext('2d', { willReadFrequently: true });
                ctx.drawImage(im, 0, 0, w, h);
                const d = ctx.getImageData(0, 0, w, h).data;
                let negros = 0;
                for (let i = 0; i < d.length; i += 4) if (Math.max(d[i], d[i + 1], d[i + 2]) < 26) negros++;
                resolve(negros / (w * h) >= 0.6);
            } catch { resolve(null); }   // canvas « teinté » : pas d'en-tête CORS
        };
        im.onerror = () => resolve(null);
        im.src = url;
    });
}
function bpSiguienteAnalisis() {
    while (bpAnalisisEnCurso < 3 && bpColaAnalisis.length) {
        const { url, aplicar } = bpColaAnalisis.shift();
        bpAnalisisEnCurso++;
        bpMedirOscura(url).then((oscura) => {
            if (oscura !== null) bpGuardarOscura(url, oscura ? 1 : 0);
            if (oscura) aplicar();
        }).finally(() => { bpAnalisisEnCurso--; bpSiguienteAnalisis(); });
    }
}
// Branche secours + analyse sur les jaquettes d'un conteneur (grille ou carrousel)
function bpPrepararPortadas(contenedor) {
    contenedor?.querySelectorAll('img[data-bp-cover]').forEach((img) => {
        const card = img.closest('.library-card, .carousel-card');
        if (!card) return;
        const fallo = () => { card.classList.add('has-monogram'); img.remove(); };
        const cargada = () => {
            if (!img.naturalWidth) return fallo();
            const url = img.currentSrc || img.src;
            if (!/^https?:/i.test(url)) return;   // fichiers locaux : rien à échantillonner sans CORS
            const aplicar = () => card.classList.add('bp-dark');
            if (url in bpOscuras) { if (bpOscuras[url]) aplicar(); return; }
            bpColaAnalisis.push({ url, aplicar });
            (window.requestIdleCallback || ((f) => setTimeout(f, 120)))(bpSiguienteAnalisis);
        };
        if (img.complete) { img.naturalWidth ? cargada() : fallo(); }
        else {
            img.addEventListener('load', cargada, { once: true });
            img.addEventListener('error', fallo, { once: true });
        }
    });
}

// ── Carte de grille : méta, superposition Jouer / Détails, pastille Nouveau ──
function bpEtiquetaJugar(juego) {
    if (juegosEnEjecucionIds.has(String(juego.id))) return t('biblioteca.jugando');
    return bpInstalado(juego) || esJuegoImportado(juego) ? t('biblioteca.jugar') : t('biblioteca.instalar');
}
function bpTarjetaExtras(juego) {
    const nombre = escapeHtml(juego.nombre);
    // en cours, ou jeu importé absent du PC : le bouton du héros serait inactif aussi
    const enCurso = juegosEnEjecucionIds.has(String(juego.id)) || (esJuegoImportado(juego) && juego.estado_store !== 'instalado');
    return `${bpEsNuevo(juego) ? `<span class="bp-new">${escapeHtml(tp('nuevo'))}</span>` : ''}
            <div class="bp-capa">
                <button type="button" class="bp-btn bp-btn--primary bp-btn--sm focusable" tabindex="0" data-gamepad-focus data-bp-accion="jugar"${enCurso ? ' disabled' : ''}
                        aria-label="${escapeHtml(bpEtiquetaJugar(juego))} — ${nombre}">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                    <span>${escapeHtml(bpEtiquetaJugar(juego))}</span>
                </button>
                <button type="button" class="bp-btn bp-btn--sm focusable" tabindex="0" data-gamepad-focus data-bp-accion="detalles"
                        aria-label="${escapeHtml(tp('detalles'))} — ${nombre}">${escapeHtml(tp('detalles'))}</button>
            </div>`;
}
function bpTarjetaMeta(juego) {
    const importado = esJuegoImportado(juego);
    const horas = Number(juego.horas_jugadas) || 0;
    const tiempo = importado && horas <= 0 ? '' : `<span class="bp-meta-time${horas > 0 ? '' : ' is-never'}">${escapeHtml(bpDuracion(horas))}</span>`;
    const inst = bpInstalado(juego);
    return `<div class="bp-meta">${tiempo}${tiempo ? '<span class="bp-meta-sep" aria-hidden="true">·</span>' : ''}<span class="bp-meta-inst ${inst ? 'is-on' : 'is-off'}"><i class="bp-dot" aria-hidden="true"></i>${escapeHtml(inst ? tp('instalado') : tp('no_instalado'))}</span></div>`;
}

// Lancer : le jeu passe dans le héros puis on clique le vrai bouton Jouer (même chemin que le héros).
async function bpJugar(juego) {
    if (!juego) return;
    const idx = Array.isArray(carouselCurrentGames) ? carouselCurrentGames.findIndex((j) => String(j?.id) === String(juego.id)) : -1;
    activarHero(idx >= 0 ? carouselCurrentGames[idx] : juego, idx, { force: true });
    // attendre que le héros ait appliqué ce jeu (transition de 300 ms)
    for (let i = 0; i < 60 && heroTimeout; i++) await new Promise((r) => setTimeout(r, 20));
    if (String(juegoActualId) !== String(juego.id)) return;
    document.getElementById('lib-hero-play-btn')?.click();
}
function bpDetalles(juego) {
    if (juego) seleccionarJuegoDesdeGrid(juego);
}
function bpBindTarjeta(card, juego) {
    card.querySelectorAll('[data-bp-accion]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (btn.dataset.bpAccion === 'jugar') bpJugar(juego);
            else bpDetalles(juego);
        });
        btn.addEventListener('dragstart', (e) => e.preventDefault());
    });
}

// ── Reprendre + statistiques ──
function bpElegirContinuar(juegos) {
    if (!juegos.length) return null;
    const max = (fn) => juegos.reduce((best, j) => (fn(j) > fn(best) ? j : best), juegos[0]);
    const reciente = max((j) => bpMs(j.last_played));
    if (bpMs(reciente.last_played) > 0) return reciente;
    const jugado = max((j) => Number(j.horas_jugadas) || 0);
    if ((Number(jugado.horas_jugadas) || 0) > 0) return jugado;
    return max((j) => bpMs(j.fecha_agregado) || Number(j.id) || 0);
}

function bpPintarContinuar() {
    const el = document.getElementById('bp-continue');
    if (!el) return;
    const juego = bpElegirContinuar(todosLosJuegos);
    if (!juego) { el.hidden = true; el.innerHTML = ''; return; }
    const jugadoAlgunaVez = bpMs(juego.last_played) > 0 || Number(juego.horas_jugadas) > 0;
    const partes = [];
    if (bpMs(juego.last_played) > 0) partes.push(tp('ultima', { hace: bpHace(juego.last_played) }));
    else if (!jugadoAlgunaVez) partes.push(tp('jamais'));
    if (Number(juego.horas_jugadas) > 0) partes.push(tp('total', { duracion: bpDuracion(juego.horas_jugadas) }));
    else if (bpMs(juego.fecha_agregado) > 0) partes.push(tp('agregado', { hace: bpHace(juego.fecha_agregado) }));
    const enCurso = juegosEnEjecucionIds.has(String(juego.id));
    const fuentes = [
        bpArte(juego),
        juego.steam_id ? `https://cdn.akamai.steamstatic.com/steam/apps/${juego.steam_id}/library_hero.jpg` : '',
        normalizeMediaUrl(juego.cover_url)
    ].filter(Boolean);

    el.dataset.id = String(juego.id);
    el.style.setProperty('--bp-hue', String(bpTeinte(juego.nombre)));
    el.innerHTML = `
        <div class="bp-continue-bg" aria-hidden="true"></div>
        <div class="bp-continue-art" aria-hidden="true"><img alt="" draggable="false"></div>
        <div class="bp-continue-body">
            <p class="bp-eyebrow">${escapeHtml(jugadoAlgunaVez ? tp('continuar') : tp('descubrir'))}</p>
            <h3 class="bp-continue-title" id="bp-continue-title">${escapeHtml(juego.nombre)}</h3>
            <p class="bp-continue-meta">${escapeHtml(partes.join(' · '))}</p>
            <div class="bp-continue-actions">
                <button type="button" class="bp-btn bp-btn--primary focusable" tabindex="0" data-gamepad-focus data-bp-accion="jugar"${enCurso ? ' disabled' : ''}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                    <span>${escapeHtml(bpEtiquetaJugar(juego))}</span>
                </button>
                <button type="button" class="bp-btn focusable" tabindex="0" data-gamepad-focus data-bp-accion="detalles">${escapeHtml(tp('detalles'))}</button>
            </div>
        </div>`;
    el.hidden = false;
    bpBindTarjeta(el, juego);

    // première image qui se charge : nette à droite, floutée derrière ; sinon dégradé par teinte
    const img = el.querySelector('.bp-continue-art img');
    const bg = el.querySelector('.bp-continue-bg');
    let i = 0;
    const essayer = () => {
        if (i >= fuentes.length) { el.classList.add('is-sin-arte'); img.removeAttribute('src'); return; }
        img.src = fuentes[i++];
    };
    img.onload = () => {
        if (el.dataset.id !== String(juego.id)) return;
        el.classList.add('has-arte');
        if (bg) bg.style.backgroundImage = `url('${bpPctUrl(img.currentSrc || img.src)}')`;
    };
    img.onerror = essayer;
    essayer();
}

function bpPintarEstadisticas() {
    const cont = document.getElementById('bp-stats');
    if (!cont) return;
    cont.setAttribute('aria-label', tp('stats.aria'));
    const juegos = todosLosJuegos;
    const st = bpEstadisticas;
    const totalHoras = st ? Number(st.totalHoras) || 0 : juegos.reduce((a, j) => a + (Number(j.horas_jugadas) || 0), 0);
    const instalados = juegos.filter(bpInstalado).length;
    const top = juegos.reduce((b, j) => ((Number(j.horas_jugadas) || 0) > (Number(b?.horas_jugadas) || 0) ? j : b), null);
    const pill = (clave, valor, extra = '') => `
        <div class="bp-stat${extra}" role="listitem">
            <span class="bp-stat-value">${escapeHtml(valor)}</span>
            <span class="bp-stat-label">${escapeHtml(tp(`stats.${clave}`))}</span>
        </div>`;
    const piezas = [
        pill('total', bpDuracion(totalHoras, { vacio: false })),
        pill('juegos', new Intl.NumberFormat(bpLang()).format(juegos.length)),
        pill('instalados', new Intl.NumberFormat(bpLang()).format(instalados))
    ];
    if (st) piezas.push(pill('semana', bpDuracion(st.horasSemana, { vacio: false })));
    if (st && Number(st.rachaDias) >= 2) piezas.push(pill('racha', tp('stats.racha_valor', { n: st.rachaDias })));
    if (top && Number(top.horas_jugadas) > 0) {
        piezas.push(`
        <div class="bp-stat bp-stat--top" role="listitem">
            <button type="button" class="bp-stat-btn focusable" tabindex="0" data-gamepad-focus data-id="${escapeHtml(top.id)}">
                <span class="bp-stat-value">${escapeHtml(top.nombre)}</span>
                <span class="bp-stat-label">${escapeHtml(tp('stats.top'))} · ${escapeHtml(bpDuracion(top.horas_jugadas))}</span>
            </button>
        </div>`);
    }
    cont.innerHTML = piezas.join('');
    cont.querySelector('.bp-stat-btn')?.addEventListener('click', () => bpDetalles(top));
}

async function bpPintarArriba() {
    const top = document.getElementById('bp-top');
    if (!top) return;
    top.hidden = !todosLosJuegos.length;
    if (!todosLosJuegos.length) return;
    bpPintarContinuar();
    bpPintarEstadisticas();
    window.gamepadManager?.updateNavigableElements?.();
    try {
        bpEstadisticas = await window.api.ejecutarAsync('biblioteca:getEstadisticas');
    } catch (err) {
        bpEstadisticas = null;   // BD indisponible : on garde les chiffres calculés depuis la liste
        console.warn('[biblioteca] statistiques indisponibles:', err?.message || err);
        return;
    }
    bpPintarEstadisticas();
    window.gamepadManager?.updateNavigableElements?.();
}

// ── États vides en verre, avec une action utile ──
function bpPintarVacio(query = '') {
    const empty = document.getElementById('library-empty');
    if (!empty) return;
    const q = String(query || '').trim();
    const filtrado = Boolean(libraryPagingState.genre) || filtroStore !== 'all';
    const titulo = q ? tp('vacio.busqueda', { q }) : (filtrado ? tp('vacio.filtro') : tp('vacio.titulo'));
    const sub = q ? tp('vacio.sub_busqueda') : (filtrado ? tp('vacio.sub_filtro') : tp('vacio.sub'));
    const boton = (accion, texto, primario = false) =>
        `<button type="button" class="bp-btn${primario ? ' bp-btn--primary' : ''} focusable" tabindex="0" data-gamepad-focus data-bp-vacio="${accion}">${escapeHtml(texto)}</button>`;
    const acciones = [];
    if (q) acciones.push(boton('limpiar', tp('vacio.limpiar'), true));
    if (filtrado) acciones.push(boton('reiniciar', tp('vacio.reiniciar'), !q));
    if (q) acciones.push(boton('catalogo', tp('vacio.catalogo')));
    if (!q && !filtrado) acciones.push(boton('importar', tp('vacio.importar'), true));
    empty.classList.add('bp-empty');
    empty.innerHTML = `
        <div class="bp-empty-icon" aria-hidden="true">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2"/></svg>
        </div>
        <p class="bp-empty-title">${escapeHtml(titulo)}</p>
        <p class="bp-empty-sub">${escapeHtml(sub)}</p>
        <div class="bp-empty-actions">${acciones.join('')}</div>`;
    empty.querySelectorAll('[data-bp-vacio]').forEach((btn) => {
        btn.onclick = () => {
            const accion = btn.dataset.bpVacio;
            const input = document.getElementById('library-search');
            if (accion === 'limpiar' || accion === 'reiniciar') {
                if (input) input.value = '';
                const clear = document.getElementById('search-clear');
                if (clear) clear.style.display = 'none';
                if (accion === 'reiniciar') {
                    libraryPagingState.genre = '';
                    filtroStore = 'all';
                    renderLibraryCategories();
                    renderFiltrosStore(todosLosJuegos);
                }
                libraryPagingState.page = 0;
                renderGrid(todosLosJuegos, '');
                input?.focus();
            } else if (accion === 'catalogo') {
                const nav = document.querySelector('.btn-nav[data-i18n$=".nexus"]');
                if (nav) nav.click();
                else window.navigateTo?.('../pages/nexus/nexus.html', 'nexus');
            } else if (accion === 'importar') {
                irAImportacion();
            }
        };
    });
    window.gamepadManager?.updateNavigableElements?.();
}

// ══════════════════════════════════════════════
// GRID DE BIBLIOTECA
// ══════════════════════════════════════════════
const LIBRARY_PAGE_ROWS = 4;
const libraryPagingState = {
    page: 0,
    query: '',
    genre: '',
    pageSize: 0,
    totalPages: 1,
    filteredCount: 0,
    resizeBound: false,
    paginationBound: false
};

function ensureLibraryPaginationElements() {
    const grid = document.getElementById('library-grid');
    if (!grid) return null;

    let wrap = document.getElementById('library-pagination');
    if (!wrap) {
        wrap = document.createElement('div');
        wrap.className = 'library-pagination';
        wrap.id = 'library-pagination';
        wrap.innerHTML = `
            <button type="button" class="lib-page-btn focusable" id="library-page-prev" tabindex="0" aria-label="${t('biblioteca.pagina-anterior')}">&lsaquo;</button>
            <div class="lib-page-meta" id="library-page-meta">1/1</div>
            <button type="button" class="lib-page-btn focusable" id="library-page-next" tabindex="0" aria-label="${t('biblioteca.pagina-siguiente')}">&rsaquo;</button>
        `;
        grid.insertAdjacentElement('afterend', wrap);
    }

    if (!libraryPagingState.paginationBound) {
        libraryPagingState.paginationBound = true;
        const prev = wrap.querySelector('#library-page-prev');
        const next = wrap.querySelector('#library-page-next');

        prev?.addEventListener('click', () => {
            if (libraryPagingState.page <= 0) return;
            libraryPagingState.page -= 1;
            renderGrid(todosLosJuegos, libraryPagingState.query);
        });

        next?.addEventListener('click', () => {
            if (libraryPagingState.page >= libraryPagingState.totalPages - 1) return;
            libraryPagingState.page += 1;
            renderGrid(todosLosJuegos, libraryPagingState.query);
        });
    }

    return wrap;
}

function getLibraryGridColumnsCount(grid) {
    if (!grid) return 1;
    const template = window.getComputedStyle(grid).gridTemplateColumns || '';
    if (!template || template === 'none') return 1;
    const parts = template.split(' ').filter(Boolean);
    return Math.max(1, parts.length);
}

function getLibraryPageSize() {
    const grid = document.getElementById('library-grid');
    const cols = getLibraryGridColumnsCount(grid);
    return Math.max(1, cols * LIBRARY_PAGE_ROWS);
}

function showLibraryGameContextMenu(juego, clientX, clientY) {
    activeLibraryContextMenuCleanup?.();

    const menu = document.createElement('div');
    menu.className = 'library-game-context-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', t('biblioteca.categorias.menu-juego') || 'Game categories');
    menu.addEventListener('contextmenu', event => event.preventDefault());

    const assignedKeys = new Set(getGameCategoryAssignments()[String(juego.id)] || []);
    const customCategories = getCustomCategoriesForLibrary();
    const assignmentError = document.createElement('div');
    assignmentError.className = 'library-game-context-error';
    assignmentError.setAttribute('role', 'status');
    assignmentError.hidden = true;

    const createSubmenuItem = (label, categories, mode, emptyLabel) => {
        const wrapper = document.createElement('div');
        wrapper.className = 'library-game-context-item';

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'library-game-context-trigger focusable';
        trigger.setAttribute('role', 'menuitem');
        trigger.setAttribute('aria-haspopup', 'menu');
        trigger.setAttribute('aria-expanded', 'false');
        const text = document.createElement('span');
        text.textContent = label;
        const arrow = document.createElement('span');
        arrow.className = 'library-game-context-arrow';
        arrow.setAttribute('aria-hidden', 'true');
        arrow.textContent = '›';
        trigger.append(text, arrow);

        const submenu = document.createElement('div');
        submenu.className = 'library-game-context-submenu';
        submenu.setAttribute('role', 'menu');
        submenu.hidden = true;
        const setSubmenuOpen = (open) => {
            submenu.hidden = !open;
            trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
        };
        wrapper.addEventListener('mouseenter', () => setSubmenuOpen(true));
        wrapper.addEventListener('mouseleave', () => setSubmenuOpen(false));
        trigger.addEventListener('click', (event) => {
            event.stopPropagation();
            setSubmenuOpen(true);
        });

        if (!categories.length) {
            const empty = document.createElement('div');
            empty.className = 'library-game-context-empty';
            empty.textContent = emptyLabel;
            submenu.appendChild(empty);
        } else {
            categories.forEach(({ name, key }) => {
                const categoryButton = document.createElement('button');
                categoryButton.type = 'button';
                categoryButton.className = 'library-game-context-category focusable';
                categoryButton.setAttribute('role', 'menuitem');
                categoryButton.textContent = name;
                categoryButton.title = name;
                categoryButton.addEventListener('click', (event) => {
                    event.stopPropagation();
                    const assignments = getGameCategoryAssignments();
                    const gameKey = String(juego.id);
                    const gameCategories = new Set(assignments[gameKey] || []);
                    if (mode === 'add') gameCategories.add(key);
                    else gameCategories.delete(key);
                    if (gameCategories.size) assignments[gameKey] = [...gameCategories];
                    else delete assignments[gameKey];
                    if (!saveGameCategoryAssignments(assignments)) {
                        assignmentError.textContent = t('biblioteca.categorias.error-guardar-asignacion') || 'Could not save this category assignment';
                        assignmentError.hidden = false;
                        return;
                    }
                    const categoryOrders = getCustomCategoryGameOrders();
                    const categoryOrder = categoryOrders[key] || [];
                    categoryOrders[key] = mode === 'add'
                        ? [...new Set([...categoryOrder, gameKey])]
                        : categoryOrder.filter(assignedGameId => assignedGameId !== gameKey);
                    saveCustomCategoryGameOrders(categoryOrders);

                    cleanup();
                    renderLibraryCategories();
                    renderGrid(todosLosJuegos, libraryPagingState.query);
                });
                submenu.appendChild(categoryButton);
            });
        }

        wrapper.append(trigger, submenu);
        menu.appendChild(wrapper);
    };

    createSubmenuItem(
        t('biblioteca.categorias.anadir-juego') || 'Add to category',
        customCategories.filter(category => !assignedKeys.has(category.key)),
        'add',
        t('biblioteca.categorias.sin-categorias') || 'Create a custom category first'
    );
    createSubmenuItem(
        t('biblioteca.categorias.quitar-juego') || 'Remove from category',
        customCategories.filter(category => assignedKeys.has(category.key)),
        'remove',
        t('biblioteca.categorias.sin-categorias-asignadas') || 'This game has no custom categories'
    );
    menu.appendChild(assignmentError);

    document.body.appendChild(menu);
    const menuRect = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(clientX, window.innerWidth - menuRect.width - 8));
    const top = Math.max(8, Math.min(clientY, window.innerHeight - menuRect.height - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    if (clientX + menuRect.width + 220 > window.innerWidth - 8) menu.classList.add('opens-left');

    const handleOutsidePointer = (event) => {
        if (!menu.contains(event.target)) cleanup();
    };
    const handleKeyDown = (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            cleanup();
        }
    };
    const handleWheel = (event) => {
        if (!menu.contains(event.target)) event.preventDefault();
    };
    const cleanup = () => {
        menu.remove();
        document.removeEventListener('pointerdown', handleOutsidePointer, true);
        document.removeEventListener('keydown', handleKeyDown, true);
        document.removeEventListener('wheel', handleWheel, true);
        if (activeLibraryContextMenuCleanup === cleanup) activeLibraryContextMenuCleanup = null;
        if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
    };
    activeLibraryContextMenuCleanup = cleanup;
    document.addEventListener('pointerdown', handleOutsidePointer, true);
    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('wheel', handleWheel, { capture: true, passive: false });
    if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
    menu.querySelector('.library-game-context-trigger')?.focus();
}

function updateLibraryPaginationUI() {
    const wrap = document.getElementById('library-pagination');
    if (!wrap) return;

    const prev = wrap.querySelector('#library-page-prev');
    const next = wrap.querySelector('#library-page-next');
    const meta = wrap.querySelector('#library-page-meta');

    const total = libraryPagingState.filteredCount || 0;
    const totalPages = libraryPagingState.totalPages || 1;
    const page = libraryPagingState.page || 0;
    const pageSize = libraryPagingState.pageSize || 1;

    if (total <= 0 || totalPages <= 1) {
        wrap.style.display = 'none';
        return;
    }

    wrap.style.display = 'flex';
    if (prev) prev.disabled = page <= 0;
    if (next) next.disabled = page >= totalPages - 1;

    const from = Math.min(total, page * pageSize + 1);
    const to = Math.min(total, (page + 1) * pageSize);
    if (meta) meta.textContent = t('biblioteca.pagina-meta').replace('{page}', page + 1).replace('{totalPages}', totalPages).replace('{from}', from).replace('{to}', to).replace('{total}', total);
}

function bindLibraryResizeHandler() {
    if (libraryPagingState.resizeBound) return;
    libraryPagingState.resizeBound = true;

    let timer = null;
    window.addEventListener('resize', () => {
        if (!document.querySelector('[data-pagina=\"biblioteca\"]')) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
            renderGrid(todosLosJuegos, libraryPagingState.query);
        }, 120);
    });
}

function renderGrid(juegos, query = '') {
    activeLibraryContextMenuCleanup?.();
    const grid  = document.getElementById('library-grid');
    const empty = document.getElementById('library-empty');
    if (!grid) return;

    ensureLibraryPaginationElements();
    bindLibraryResizeHandler();

    const q = String(query || '').trim();
    if (q !== libraryPagingState.query) {
        libraryPagingState.page = 0;
        libraryPagingState.query = q;
    }

    if (filtroStore === 'ocultos') juegos = juegosOcultos;   // [design] vue des jeux masqués
    const genre = libraryPagingState.genre.toLocaleLowerCase();
    const assignments = genre ? getGameCategoryAssignments() : {};
    // [design] « gta 6 » trouve « Grand Theft Auto VI »
    const qNorm = q.toLowerCase().replace(/\bgta\b/g, 'grand theft auto').replace(/\b6\b/g, 'vi');
    let filtrados = juegos.filter((juego) => {
        const name = String(juego.nombre || '').toLocaleLowerCase();
        const matchesQuery = !q || name.includes(q.toLocaleLowerCase()) || name.includes(qNorm);
        const matchesGenre = !genre ||
            String(juego.genero || '').trim().toLocaleLowerCase() === genre ||
            (assignments[String(juego.id)] || []).includes(genre);
        return matchesQuery && matchesGenre && coincideFiltroStore(juego);   // [design] filtre par boutique
    });
    const isCustomCategory = getCustomCategoriesForLibrary().some(category => category.key === genre);
    if (isCustomCategory) {
        const categoryOrder = getCustomCategoryGameOrders()[genre] || [];
        const orderIndex = new Map(categoryOrder.map((gameId, index) => [gameId, index]));
        filtrados = [...filtrados].sort((a, b) => {
            const indexA = orderIndex.get(String(a.id));
            const indexB = orderIndex.get(String(b.id));
            if (indexA === undefined && indexB === undefined) return 0;
            if (indexA === undefined) return 1;
            if (indexB === undefined) return -1;
            return indexA - indexB;
        });
    }
    if (!isCustomCategory) filtrados = bpOrdenar(filtrados);   // [design] tri choisi ; les catégories perso gardent leur ordre manuel
    updateLibraryTotalCount(filtrados.length);

    if (filtrados.length === 0) {
        grid.innerHTML = '';
        bpPintarVacio(q);   // [design] état vide en verre + action utile
        if (empty) empty.style.display = 'flex';
        libraryPagingState.filteredCount = 0;
        libraryPagingState.totalPages = 1;
        libraryPagingState.pageSize = getLibraryPageSize();
        updateLibraryPaginationUI();
        return;
    }

    if (empty) empty.style.display = 'none';

    const pageSize = getLibraryPageSize();
    libraryPagingState.pageSize = pageSize;
    libraryPagingState.filteredCount = filtrados.length;
    libraryPagingState.totalPages = Math.max(1, Math.ceil(filtrados.length / pageSize));
    if (libraryPagingState.page >= libraryPagingState.totalPages) {
        libraryPagingState.page = Math.max(0, libraryPagingState.totalPages - 1);
    }

    const startIndex = libraryPagingState.page * pageSize;
    const pageItems = filtrados.slice(startIndex, startIndex + pageSize);

    grid.innerHTML = pageItems.map((juego, i) => esJuegoImportado(juego) ? `
        <div class="library-card focusable is-imported${juego.estado_store !== 'instalado' ? ' is-absent' : ''}${juego.cover_url ? '' : ' has-monogram'}" tabindex="0"
             data-id="${escapeHtml(juego.id)}" data-store="${escapeHtml(juego.origen_store)}"
             style="animation-delay: ${Math.min(i * 0.03, 0.5)}s">
            ${bpPortada(juego)}
            <span class="lib-card-store" data-store="${escapeHtml(juego.origen_store)}">${escapeHtml(nombreStore(juego.origen_store))}</span>
            ${juego.estado_store !== 'instalado' ? `<span class="lib-card-absent">${escapeHtml(t('importacion.estado.absent'))}</span>` : ''}
            ${bpTarjetaExtras(juego)}
            <div class="lib-card-name">${escapeHtml(juego.nombre)}</div>
            ${bpTarjetaMeta(juego)}
        </div>
    ` : `
        <div class="library-card focusable${juego.cover_url ? '' : ' has-monogram'}" tabindex="0"
             data-id="${escapeHtml(juego.id)}"
             style="animation-delay: ${Math.min(i * 0.03, 0.5)}s">
            ${bpPortada(juego)}
            ${bpTarjetaExtras(juego)}
            <div class="lib-card-name">${escapeHtml(juego.nombre)}</div>
            ${bpTarjetaMeta(juego)}
        </div>
    `).join('');

    // Eventos
    grid.querySelectorAll('.library-card').forEach((card, i) => {
        bpBindTarjeta(card, pageItems[i]);   // [design] boutons Jouer / Détails de la carte
        card.draggable = true;
        card.addEventListener('dragstart', (event) => {
            event.stopPropagation();
            if (!event.dataTransfer) return;
            draggedLibraryGameId = String(pageItems[i].id);
            libraryDragReorderEnabled = isCustomCategory;
            event.dataTransfer.setData('application/x-project-lightning-game-id', draggedLibraryGameId);
            event.dataTransfer.effectAllowed = 'copyMove';
            card.classList.add('dragging-to-category');
            const preview = card.cloneNode(true);
            preview.className = 'library-drag-preview';
            preview.removeAttribute('tabindex');
            preview.setAttribute('aria-hidden', 'true');
            document.body.appendChild(preview);
            draggedLibraryPreview = preview;
            const cardRect = card.getBoundingClientRect();
            const previewRect = preview.getBoundingClientRect();
            const grabX = Math.max(0, Math.min(1, (event.clientX - cardRect.left) / cardRect.width));
            const grabY = Math.max(0, Math.min(1, (event.clientY - cardRect.top) / cardRect.height));
            draggedLibraryPreviewOffset = {
                x: previewRect.width * grabX,
                y: previewRect.height * grabY
            };
            preview.style.setProperty('--drag-origin-x', `${draggedLibraryPreviewOffset.x}px`);
            preview.style.setProperty('--drag-origin-y', `${draggedLibraryPreviewOffset.y}px`);
            positionLibraryDragPreview(event);
            const transparentImage = document.createElement('canvas');
            transparentImage.width = 1;
            transparentImage.height = 1;
            event.dataTransfer.setDragImage(transparentImage, 0, 0);
            libraryDragPointer = { x: event.clientX, y: event.clientY };
            libraryDragScrollTimestamp = 0;
            document.addEventListener('dragover', positionLibraryDragPreview, true);
            libraryDragAutoScrollFrame = requestAnimationFrame(autoScrollLibraryDuringDrag);
        });
        card.addEventListener('dragend', () => {
            card.classList.remove('dragging-to-category');
            draggedLibraryPreview?.remove();
            draggedLibraryPreview = null;
            draggedLibraryGameId = '';
            libraryDragReorderEnabled = false;
            document.removeEventListener('dragover', positionLibraryDragPreview, true);
            if (libraryDragAutoScrollFrame !== null) {
                cancelAnimationFrame(libraryDragAutoScrollFrame);
                libraryDragAutoScrollFrame = null;
            }
            document.querySelectorAll('.library-category.drag-over')
                .forEach(category => category.classList.remove('drag-over'));
            grid.querySelectorAll('.library-card.drop-before, .library-card.drop-after')
                .forEach(target => target.classList.remove('drop-before', 'drop-after'));
        });
        if (isCustomCategory) {
            card.addEventListener('dragover', (event) => {
                if (!Array.from(event.dataTransfer?.types || []).includes('application/x-project-lightning-game-id')) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
            });
            card.addEventListener('drop', (event) => {
                event.preventDefault();
                event.stopPropagation();
                const rect = card.getBoundingClientRect();
                const relativeX = (event.clientX - rect.left) / rect.width;
                const insertAfter = relativeX >= 0.8;
                if (relativeX > 0.2 && relativeX < 0.8) return;
                const draggedGameId = event.dataTransfer?.getData('application/x-project-lightning-game-id');
                if (!draggedGameId) return;
                const visibleGameIds = pageItems.map(game => String(game.id));
                if (reorderGamesInCustomCategory(
                    genre,
                    visibleGameIds,
                    draggedGameId,
                    String(pageItems[i].id),
                    insertAfter
                )) {
                    renderGrid(todosLosJuegos, libraryPagingState.query);
                }
            });
        }
        card.addEventListener('click', () => {
            seleccionarJuegoDesdeGrid(pageItems[i]);
            setTimeout(() => focusMainLibraryAction(), 80);
        });
        card.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            event.stopPropagation();
            showLibraryGameContextMenu(pageItems[i], event.clientX, event.clientY);
        });
    });

    bpPrepararPortadas(grid);   // [design] jaquette absente, cassée ou « logo sur noir »
    updateLibraryPaginationUI();

    // Actualizar gamepad
    if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
}

function positionLibraryDragPreview(event) {
    if (!draggedLibraryPreview) return;
    libraryDragPointer = { x: event.clientX, y: event.clientY };
    draggedLibraryPreview.style.left = `${event.clientX - draggedLibraryPreviewOffset.x}px`;
    draggedLibraryPreview.style.top = `${event.clientY - draggedLibraryPreviewOffset.y}px`;
    const target = event.target instanceof Element ? event.target : null;
    const targetCard = target?.closest('.library-card');
    const targetCategory = target?.closest('.library-category[data-custom-category="true"]');
    draggedLibraryPreview.classList.toggle('dragging-over-category', Boolean(targetCategory));
    draggedLibraryPreview.classList.remove('dragging-over-game');

    const overAnotherGame = libraryDragReorderEnabled &&
        targetCard &&
        targetCard.dataset.id !== draggedLibraryGameId;

    document.querySelectorAll('.library-card.drop-before, .library-card.drop-after')
        .forEach(card => card.classList.remove('drop-before', 'drop-after'));
    if (!overAnotherGame || !targetCard) return;
    const rect = targetCard.getBoundingClientRect();
    const relativeX = (event.clientX - rect.left) / rect.width;
    const insertBefore = relativeX <= 0.2;
    const insertAfter = relativeX >= 0.8;
    draggedLibraryPreview.classList.toggle('dragging-over-game', insertBefore || insertAfter);
    if (insertBefore) targetCard.classList.add('drop-before');
    else if (insertAfter) targetCard.classList.add('drop-after');
}

function autoScrollLibraryDuringDrag(timestamp) {
    if (!draggedLibraryPreview) {
        libraryDragAutoScrollFrame = null;
        return;
    }

    const scrollContainer = document.getElementById('main-frame') || document.scrollingElement;
    if (!scrollContainer) {
        libraryDragAutoScrollFrame = requestAnimationFrame(autoScrollLibraryDuringDrag);
        return;
    }

    const rect = scrollContainer.getBoundingClientRect();
    const edgeSize = Math.min(110, rect.height * 0.18);
    let direction = 0;
    let intensity = 0;
    if (libraryDragPointer.y < rect.top + edgeSize) {
        direction = -1;
        intensity = Math.min(1, (rect.top + edgeSize - libraryDragPointer.y) / edgeSize);
    } else if (libraryDragPointer.y > rect.bottom - edgeSize) {
        direction = 1;
        intensity = Math.min(1, (libraryDragPointer.y - (rect.bottom - edgeSize)) / edgeSize);
    }

    if (direction && libraryDragScrollTimestamp) {
        const elapsedSeconds = Math.min((timestamp - libraryDragScrollTimestamp) / 1000, 0.05);
        scrollContainer.scrollTop += direction * intensity * 850 * elapsedSeconds;
    }
    libraryDragScrollTimestamp = timestamp;
    libraryDragAutoScrollFrame = requestAnimationFrame(autoScrollLibraryDuringDrag);
}

// ══════════════════════════════════════════════
// BUSCADOR
// ══════════════════════════════════════════════
function initSearch() {
    const input = document.getElementById('library-search');
    const clear = document.getElementById('search-clear');
    if (!input) return;

    let debounce;
    input.oninput = () => {
        clearTimeout(debounce);
        const q = input.value.trim();
        clear.style.display = q ? 'block' : 'none';
        debounce = setTimeout(() => renderGrid(todosLosJuegos, q), 200);
    };

    clear.onclick = () => {
        input.value = '';
        clear.style.display = 'none';
        renderGrid(todosLosJuegos);
        input.focus();
    };
}



// ══════════════════════════════════════════════
// MODAL DE AJUSTES — lógica de UI
// Mismo API público: abrirModalAjustes, guardarAjustes, confirmarBorrado, seleccionarArchivo
// ══════════════════════════════════════════════

// ── Tabs ──
document.querySelectorAll('.gsm-tab').forEach(tab => {
    tab.addEventListener('click', () => {
        const target = tab.dataset.tab;

        document.querySelectorAll('.gsm-tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.gsm-tab-content').forEach(c => c.classList.remove('active'));

        tab.classList.add('active');
        document.querySelector(`.gsm-tab-content[data-content="${target}"]`).classList.add('active');
    });
});

function activarMediaTab(mediaTab) {
    document.querySelectorAll('.gsm-media-subtab').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.mediaTab === mediaTab);
    });

    document.querySelectorAll('.gsm-media-panel').forEach(panel => {
        panel.classList.toggle('active', panel.dataset.mediaPanel === mediaTab);
    });
}

document.querySelectorAll('.gsm-media-subtab').forEach(btn => {
    btn.addEventListener('click', () => activarMediaTab(btn.dataset.mediaTab));
});

// ── Cerrar ──
function cerrarModal() {
    const overlay = document.getElementById('game-settings-modal');

    overlay.classList.remove('open');

    // Restaurar scroll
    const frame = document.getElementById('main-frame');
    if (frame) frame.style.overflow = '';

    overlay.classList.remove('open');
    // Resetear a tab general
    document.querySelectorAll('.gsm-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.gsm-tab-content').forEach(c => c.classList.remove('active'));
    document.querySelector('.gsm-tab[data-tab="general"]').classList.add('active');
    document.querySelector('.gsm-tab-content[data-content="general"]').classList.add('active');
    if (window.gamepadManager) {
        window.gamepadManager.updateNavigableElements();
    }
    focusMainLibraryAction();
}

document.getElementById('gsm-close').onclick   = closeSettingsModalAndRestoreFocus;
document.getElementById('gsm-cancel').onclick  = closeSettingsModalAndRestoreFocus;

// Cerrar al hacer clic en el fondo
document.getElementById('game-settings-modal').addEventListener('click', e => {
    if (e.target === e.currentTarget) closeSettingsModalAndRestoreFocus();
});

// ── Descargas modal ──
const dsClose = document.getElementById('ds-close');
if (dsClose) dsClose.onclick = cerrarModalDescargas;

const dsModal = document.getElementById('downloads-modal');
if (dsModal) {
    dsModal.addEventListener('click', e => {
        if (e.target === e.currentTarget) cerrarModalDescargas();
    });
}

const dsMultiAllCheck = document.getElementById('ds-multi-all');
if (dsMultiAllCheck) {
    dsMultiAllCheck.addEventListener('change', () => {
        descargasState.multiAll = dsMultiAllCheck.checked;
        renderResultadosDescargas();
    });
}

const dsManualStart = document.getElementById('ds-manual-start');
if (dsManualStart) dsManualStart.addEventListener('click', () => { iniciarDescargaManual(); });

const dsManualUrl = document.getElementById('ds-manual-url');
if (dsManualUrl) {
    dsManualUrl.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            iniciarDescargaManual();
        }
    });

    // Indicateur de provider en temps réel : badge qui apparaît à la frappe
    const dsManualHint     = document.getElementById('ds-manual-hint');
    const dsManualBadge    = document.getElementById('ds-manual-provider-badge');
    const dsManualHintText = document.getElementById('ds-manual-hint-text');

    // Map fournisseur → {label, cssKey, hint}
    const PROVIDER_HINTS = {
        'really fucking fast': { label: 'Really Fucking Fast', cssKey: 'rff',         hint: 'Résolution via pont Buzzheavier · connexions multiples' },
        'buzzheavier':         { label: 'Buzzheavier',         cssKey: 'buzzheavier',  hint: 'Résolution via pont Buzzheavier · connexions multiples' },
        'gofile':              { label: 'GoFile',              cssKey: 'gofile',        hint: 'Résolution GoFile · connexions multiples' },
        'rootz':               { label: 'Rootz',               cssKey: 'rootz',         hint: 'Résolution Rootz' },
        'megadb':              { label: 'MegaDB',              cssKey: 'megadb',        hint: 'Résolution MegaDB' },
        'ankergames':          { label: 'AnkerGames',          cssKey: 'ankergames',    hint: 'Résolution AnkerGames' },
        'torrent':             { label: 'Torrent',             cssKey: 'torrent',       hint: 'BitTorrent (swarm) · HTTP en fallback' },
        'direct':              { label: 'Lien direct',         cssKey: 'none',          hint: 'Téléchargement direct · connexions multiples' },
    };

    function updateManualHint(value) {
        const url = String(value || '').trim();
        if (!url || !MANUAL_LINK_RE.test(url)) {
            if (dsManualHint) dsManualHint.style.display = 'none';
            return;
        }
        // Détecter provider + label RFF
        const rawProvider = getProviderLabel(url);
        if (!rawProvider) { if (dsManualHint) dsManualHint.style.display = 'none'; return; }
        const rffLabel = reallyFastLabel(url);
        const effectiveKey = rffLabel ? 'really fucking fast' : rawProvider;
        const info = PROVIDER_HINTS[effectiveKey] || { label: rawProvider, cssKey: rawProvider, hint: '' };

        if (dsManualBadge) {
            dsManualBadge.className = `ds-provider ds-provider--${info.cssKey}`;
            dsManualBadge.textContent = info.label;
        }
        if (dsManualHintText) dsManualHintText.textContent = info.hint;
        if (dsManualHint) dsManualHint.style.display = '';
    }

    dsManualUrl.addEventListener('input', (e) => updateManualHint(e.target.value));
    dsManualUrl.addEventListener('paste', (e) => {
        // paste déclenche input avec un léger délai sur certains navigateurs
        setTimeout(() => updateManualHint(dsManualUrl.value), 0);
    });
}

const dsSelectBtn = document.getElementById('ds-source-select-btn');
const dsSelectOptions = document.getElementById('ds-source-options');
if (dsSelectBtn && dsSelectOptions) {
    dsSelectBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = dsSelectOptions.classList.toggle('open');
        dsSelectBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });

    dsSelectOptions.addEventListener('click', (e) => {
        e.stopPropagation();
    });

    document.addEventListener('click', (e) => {
        if (!e.target.closest('#ds-source-select-wrap')) {
            dsSelectOptions.classList.remove('open');
            dsSelectBtn.setAttribute('aria-expanded', 'false');
        }
    });
}

// ── Abrir modal ──
function abrirModalAjustes(juego) {
    // [design] un juego importado no tiene ficha editable en la BD: hoja de opciones (lanzamiento, carpeta).
    if (esJuegoImportado(juego)) { abrirOpcionesJuego(juego); return; }
    cargarOpcionesNativo(juego.id);
    juegoAjustesActual = juego;
    pintarBotonOcultar(document.getElementById('edit-game-hide'), juego);
    activarMediaTab('logo');
    // Siempre abrir en la pestaña General
    document.querySelectorAll('.gsm-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.gsm-tab-content').forEach(c => c.classList.remove('active'));
    document.querySelector('.gsm-tab[data-tab="general"]')?.classList.add('active');
    document.querySelector('.gsm-tab-content[data-content="general"]')?.classList.add('active');

    // Bloquear scroll del contenedor
    const frame = document.getElementById('main-frame');
    if (frame) frame.style.overflow = 'hidden';
    
    const overlay = document.getElementById('game-settings-modal');

    // Rellenar datos
    document.getElementById('edit-game-id').value       = juego.id;
    document.getElementById('edit-game-name').value     = juego.nombre   || '';
    document.getElementById('edit-game-path').value     = juego.exe_path || juego.ruta_ejecutable || '';
    document.getElementById('edit-game-tracking-path').value = juego.ruta_seguimiento || '';
    document.getElementById('edit-game-logo').value     = juego.logo_url || '';
    document.getElementById('edit-game-art').value      = juego.art_url  || '';
    document.getElementById('edit-game-cover').value    = juego.cover_url|| '';
    document.getElementById('gsm-game-title').textContent = juego.nombre || '—';

    // Portada en header
    const cover = document.getElementById('gsm-cover');
    if (juego.cover_url) {
        cover.src = normalizeMediaUrl(juego.cover_url);
        cover.style.display = 'block';
    } else {
        cover.style.display = 'none';
    }

    // Fondo borroso del header
    const bg = document.getElementById('gsm-header-bg');
    if (bg) bg.style.backgroundImage = `url('${normalizeMediaUrl(juego.art_url || juego.cover_url || '')}')`;

    overlay.classList.add('open');
    const forceGeneralTabFocus = () => {
        const generalTab = overlay.querySelector('.gsm-tab[data-tab="general"]');
        if (window.gamepadManager && generalTab) {
            window.gamepadManager.showGamepadCursor(true);
            if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
            }
            document.querySelectorAll('.gamepad-focused').forEach(el => el.classList.remove('gamepad-focused'));
            window.gamepadManager.focusedElement = null;
            window.gamepadManager.updateNavigableElements();
            window.gamepadManager.setFocus(generalTab);
            return;
        }
        focusFirstInOverlay(overlay, '.gsm-tab[data-tab="general"]');
    };

    // El click del botón puede recuperar foco al terminar el frame.
    // Reforzamos el foco del modal en varios ticks.
    forceGeneralTabFocus();
    requestAnimationFrame(forceGeneralTabFocus);
    setTimeout(forceGeneralTabFocus, 0);
    setTimeout(forceGeneralTabFocus, 40);
    
    cargarPreviewMedia(juego);
    pintarOptimisation(juego);   // [rework]
}

// [rework] « Optimisé pour ton PC : … » (jeux lancés par Americas Launcher) + interrupteur d'auto-optimisation
function resumeOptimisation(e) {
    const p = e?.profil || {};
    const morceaux = [];
    morceaux.push(t(`biblioteca.ajustes.optim.classe.${p.classe || 'moyen'}`));
    if (p.gpu) morceaux.push(`${p.integre ? t('biblioteca.ajustes.optim.igpu') + ' ' : ''}${p.gpu.replace(/\s*\((TM|R)\)/gi, '')}${p.vramGB ? ` (${p.vramGB} Go)` : ''}`);
    if (p.ramGB) morceaux.push(`${p.ramGB} Go RAM`);
    const r = e?.reglages || {};
    if (r.console === 'series-s') morceaux.push(t('biblioteca.ajustes.optim.seriesS'));
    else if (r.console === 'series-x') morceaux.push(t('biblioteca.ajustes.optim.seriesX'));
    if (r.gpu === 'amd' || r.gpu === 'nvidia') morceaux.push(t('biblioteca.ajustes.optim.recommandes').replace('{gpu}', r.gpu === 'amd' ? 'AMD' : 'NVIDIA'));
    return morceaux.filter(Boolean).join(' · ');
}

async function pintarOptimisation(juego) {
    const champ = document.getElementById('gsm-optim-field');
    const ligne = document.getElementById('gsm-optim-line');
    const bascule = document.getElementById('gsm-optim-toggle');
    if (!champ || !ligne || !bascule) return;
    const ruta = String(juego?.ruta_ejecutable || juego?.exe_path || '');
    const americas = /americas\s*launcher\.exe$/i.test(ruta) || /\bgrand\s+theft\s+auto\s*(vi|6)\b|\bgta\s*(vi|6)\b/i.test(String(juego?.nombre || ''));
    champ.hidden = true;
    if (!americas) return;
    let e = null;
    try { e = await window.api.ejecutarAsync('optimisation:estado'); } catch { return; }
    if (!e || String(juegoAjustesActual?.id) !== String(juego.id)) return;
    bascule.checked = e.actif !== false;
    ligne.textContent = e.actif !== false
        ? t('biblioteca.ajustes.optim.linea').replace('{resume}', resumeOptimisation(e))
        : t('biblioteca.ajustes.optim.desactivee');
    champ.hidden = false;
    bascule.onchange = async () => {
        bascule.disabled = true;
        try { await window.api.ejecutarAsync('optimisation:activer', bascule.checked); } catch { /*ignore*/ }
        bascule.disabled = false;
        pintarOptimisation(juego);
    };
}

// [rework] fiche modifiée par la configuration automatique (exécutable détecté) : on recharge si la modale est fermée
window.api.on('biblioteca:juegoActualizado', async () => {
    if (!document.querySelector('[data-pagina="biblioteca"]')) return;
    if (document.getElementById('game-settings-modal')?.classList.contains('open')) return;
    try { await initBiblioteca({ selectedGameId: juegoActualId }); } catch { /*ignore*/ }
});

async function restaurarMediaOriginal() {
    const id = Number(document.getElementById('edit-game-id').value);
    if (!Number.isInteger(id)) return;

    const btn = document.querySelector('.gsm-btn-reset-media');
    const originalText = btn?.textContent || 'Restaurar imágenes originales';

    if (btn) {
        btn.disabled = true;
        btn.textContent = 'Restaurando...';
    }

    try {
        const juegoActualizado = await window.api.ejecutarAsync('biblioteca:restoreJuegoMedia', id);
        if (!juegoActualizado) throw new Error(`No se pudo restaurar la media para id=${id}`);

        document.getElementById('edit-game-logo').value = juegoActualizado.logo_url || '';
        document.getElementById('edit-game-cover').value = juegoActualizado.cover_url || '';
        document.getElementById('edit-game-art').value = juegoActualizado.art_url || '';

        cargarPreviewMedia(juegoActualizado);

        const cover = document.getElementById('gsm-cover');
        if (cover) {
            if (juegoActualizado.cover_url) {
                cover.src = normalizeMediaUrl(juegoActualizado.cover_url);
                cover.style.display = 'block';
            } else {
                cover.style.display = 'none';
            }
        }

        const bg = document.getElementById('gsm-header-bg');
        if (bg) bg.style.backgroundImage = `url('${normalizeMediaUrl(juegoActualizado.art_url || juegoActualizado.cover_url || '')}')`;

        // Refresca la vista preservando el juego actual seleccionado
        await initBiblioteca({ selectedGameId: id });
    } catch (e) {
        console.error('Error restaurando multimedia original:', e);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = originalText;
        }
    }
}

function cargarPreviewMedia(juego) {
    [
        { inputId: 'edit-game-logo',  previewId: 'gsm-preview-logo',  placeholderId: 'gsm-placeholder-logo',  url: juego.logo_url  },
        { inputId: 'edit-game-cover', previewId: 'gsm-preview-cover', placeholderId: 'gsm-placeholder-cover', url: juego.cover_url },
        { inputId: 'edit-game-art',   previewId: 'gsm-preview-art',   placeholderId: 'gsm-placeholder-art',   url: juego.art_url   },
    ].forEach(({ inputId, previewId, placeholderId, url }) => {
        document.getElementById(inputId).value = url || '';
        const preview = document.getElementById(previewId);
        const placeholder = document.getElementById(placeholderId);
        if (url) {
            preview.src = normalizeMediaUrl(url);
            preview.style.display = 'block';
            placeholder.style.display = 'none';
        } else {
            preview.style.display = 'none';
            placeholder.style.display = 'flex';
        }
    });
}

// ── Guardar ──
async function guardarAjustes() {
    const id = document.getElementById('edit-game-id').value;
    const rutaEjecutable = String(document.getElementById('edit-game-path').value || '').trim();
    const rutaSeguimiento = String(document.getElementById('edit-game-tracking-path').value || '').trim();
    const instalado = rutaEjecutable ? 1 : 0;
    const nuevosDatos = {
        nombre:           document.getElementById('edit-game-name').value,
        ruta_ejecutable:  rutaEjecutable,
        ruta_seguimiento: rutaSeguimiento,
        install_stage:    null,
        instalado,
        logo_url:         document.getElementById('edit-game-logo').value,
        art_url:          document.getElementById('edit-game-art').value,
        cover_url:        document.getElementById('edit-game-cover').value,
    };

    const btn = document.querySelector('.gsm-btn-save');
    const originalHTML = btn.innerHTML;
    btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg> Guardando...';
    btn.disabled = true;

    try {
        // [design] options de lancement : launch-options.json, jamais biblioteca.db
        const argsEl = document.getElementById('edit-game-args');
        if (argsEl) await window.api.ejecutarAsync('lanzamiento:set', { clave: `lightning:${id}`, texto: argsEl.value });
        await window.api.ejecutarAsync('biblioteca:updateJuego', { id, ...nuevosDatos });
        btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> Guardado';
        setTimeout(async () => {
            cerrarModal();
            await initBiblioteca();
            btn.innerHTML = originalHTML;
            btn.disabled = false;
        }, 700);
    } catch (e) {
        btn.innerHTML = '✕ Error';
        btn.style.background = '#ff6b6b';
        btn.style.color = '#fff';
        setTimeout(() => {
            btn.innerHTML = originalHTML;
            btn.style.background = '';
            btn.style.color = '';
            btn.disabled = false;
        }, 2000);
    }
}



// ── Borrar ──
async function confirmarBorrado() {
    const id     = Number(document.getElementById('edit-game-id').value);
    const nombre = document.getElementById('edit-game-name').value;

    // Confirmación in-modal (evita el confirm() nativo feo)
    const btn = document.querySelector('.gsm-btn-delete');

    if (!btn.dataset.confirming) {
        btn.dataset.confirming = '1';
        
        // Obtenemos los textos traducidos
        const textoConfirmar = t('biblioteca.ajustes.zona-peligrosa.confirmar'); 
        // ^ En el JSON: "Confirmar: borrar"
        
        btn.textContent = `⚠ ${textoConfirmar} "${nombre}"`;
        btn.style.background = 'rgba(255,80,80,0.2)';

        setTimeout(() => {
            btn.dataset.confirming = '';
            
            // Volvemos al estado original con el icono y el texto traducido
            const textoEliminar = t('biblioteca.ajustes.zona-peligrosa.eliminar');
            
            btn.innerHTML = `
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
                </svg> 
                ${textoEliminar}`;
                
            btn.style.background = '';
        }, 3000);
        return;
    }
    try {
        if (!Number.isInteger(id)) throw new Error(`ID invalido para borrar: ${id}`);

        const resultado = await window.api.ejecutarAsync('biblioteca:deleteJuego', id);
        if (!resultado?.changes) {
            throw new Error(`No se elimino ningun registro para id=${id}`);
        }

        cerrarModal();
        await initBiblioteca();
    } catch (e) {
        console.error('Error al borrar juego:', e);
    }
}

// ── Borrar archivos descargados (mantener juego) ──
async function confirmarBorradoArchivos() {
    const id = Number(document.getElementById('edit-game-id').value);
    const nombre = document.getElementById('edit-game-name').value;
    const btn = document.querySelector('.gsm-btn-delete-secondary');

    if (!btn.dataset.confirming) {
        btn.dataset.confirming = '1';
        const textoConfirmar = t('biblioteca.ajustes.zona-peligrosa.confirmar-archivos');
        btn.textContent = `⚠ ${textoConfirmar} "${nombre}"`;
        btn.style.background = 'rgba(255,186,73,0.2)';

        setTimeout(() => {
            btn.dataset.confirming = '';
            const textoEliminar = t('biblioteca.ajustes.zona-peligrosa.eliminar-archivos');
            btn.innerHTML = `
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M3 7h18"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12"/>
                </svg>
                ${textoEliminar}`;
            btn.style.background = '';
        }, 3000);
        return;
    }

    try {
        if (!Number.isInteger(id)) throw new Error(`ID invalido para borrar archivos: ${id}`);
        const resultado = await window.api.ejecutarAsync('biblioteca:deleteInstallFiles', id);
        if (resultado?.ok === false && resultado?.reason === 'no_path') {
            btn.textContent = t('biblioteca.ajustes.zona-peligrosa.sin-archivos');
            setTimeout(() => {
                const textoEliminar = t('biblioteca.ajustes.zona-peligrosa.eliminar-archivos');
                btn.innerHTML = `
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M3 7h18"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12"/>
                    </svg>
                    ${textoEliminar}`;
            }, 2000);
            return;
        }

        cerrarModal();
        await initBiblioteca({ selectedGameId: id });
    } catch (e) {
        console.error('Error al borrar archivos descargados:', e);
    }
}

// ── Seleccionar exe ──
// [rework] le sélecteur s'ouvre dans le dossier du jeu (sinon le dossier de téléchargement), plus dans Documents
function optionsSelecteurExe(actuel) {
    return {
        actuel: actuel || '',
        installPath: juegoAjustesActual?.install_path || '',
        telechargements: localStorage.getItem('biblioteca-download-path') || ''
    };
}

async function seleccionarArchivo() {
    try {
        const path = await window.api.ejecutarAsync('dialog:openFile', optionsSelecteurExe(document.getElementById('edit-game-path')?.value));
        if (path) document.getElementById('edit-game-path').value = path;
    } catch (e) {
        console.error('Error abriendo selector:', e);
    }
}

async function seleccionarExeSeguimiento() {
    try {
        const path = await window.api.ejecutarAsync('dialog:openFile', optionsSelecteurExe(
            document.getElementById('edit-game-tracking-path')?.value || document.getElementById('edit-game-path')?.value));
        if (path) document.getElementById('edit-game-tracking-path').value = path;
    } catch (e) {
        console.error('Error abriendo selector del ejecutable de seguimiento:', e);
    }
}


async function seleccionarImagen(inputId, previewId) {
    try {
        const path = await window.api.ejecutarAsync('dialog:openImage'); // necesitas este handler
        if (!path) return;

        document.getElementById(inputId).value = path;

        const preview = document.getElementById(previewId);
        const placeholderId = previewId.replace('gsm-preview-', 'gsm-placeholder-');

        preview.src = normalizeMediaUrl(path);
        preview.style.display = 'block';
        document.getElementById(placeholderId).style.display = 'none';
    } catch (e) {
        console.error('Error seleccionando imagen:', e);
    }
}







// ══════════════════════════════════════════════
// SKELETONS
// ══════════════════════════════════════════════
function mostrarSkeletons() {
    const grid = document.getElementById('library-grid');
    if (grid) {
        const count = Math.max(12, getLibraryPageSize());
        grid.innerHTML = Array(count).fill('<div class="skeleton"></div>').join('');
    }
    const pagination = document.getElementById('library-pagination');
    if (pagination) pagination.style.display = 'none';
}

function mostrarEmpty() {
    const empty = document.getElementById('library-empty');
    const grid  = document.getElementById('library-grid');
    if (grid)  grid.innerHTML = '';
    bpPintarVacio('');
    if (empty) empty.style.display = 'flex';
    const pagination = document.getElementById('library-pagination');
    if (pagination) pagination.style.display = 'none';
}

// ══════════════════════════════════════════════
// ARRANCAR
// ══════════════════════════════════════════════
document.addEventListener('pageReady', (e) => {
    if (e.detail?.pagina === 'biblioteca') {
        initListenersCarrusel();
        initBiblioteca();
    }
});

document.addEventListener('downloads:exeSelected', async (e) => {
    if (!document.querySelector('[data-pagina=\"biblioteca\"]')) return;
    const gameId = e.detail?.gameId;
    await initBiblioteca({ selectedGameId: gameId });
    if (e.detail?.manual && gameId) {
        try {
            const juego = await window.api.ejecutarAsync('biblioteca:getJuegos');
            const encontrado = Array.isArray(juego) ? juego.find(j => String(j.id) === String(gameId)) : null;
            if (encontrado) abrirModalAjustes(encontrado);
        } catch (err) {
            console.error('No se pudo abrir ajustes tras seleccionar manual:', err);
        }
    }
});

document.addEventListener('downloads:installerPending', async (e) => {
    if (!document.querySelector('[data-pagina=\"biblioteca\"]')) return;
    const gameId = e.detail?.gameId;
    await initBiblioteca({ selectedGameId: gameId });
});

window.api.on('juego:iniciado', (data) => {
    const gameId = Number(data?.juegoId);
    if (!Number.isInteger(gameId)) return;

    juegosEnEjecucionIds.add(String(gameId));
    bpPintarContinuar();   // [design] « En cours » sur Reprendre

    const selectedGame = todosLosJuegos.find(j => String(j.id) === String(juegoActualId));
    if (selectedGame) {
        actualizarBotonJugar(selectedGame);
    }
});

window.api.on('juego:cerrado', async (data) => {
    const gameId = Number(data?.juegoId);
    if (!Number.isInteger(gameId)) return;

    juegosEnEjecucionIds.delete(String(gameId));
    const selectedGame = todosLosJuegos.find(j => String(j.id) === String(juegoActualId));
    if (selectedGame) {
        actualizarBotonJugar(selectedGame);
    }

    await initBiblioteca({ selectedGameId: juegoActualId });
});

window.api.on('biblioteca:fuentes-updated', async () => {
    if (document.getElementById('downloads-modal')?.classList.contains('open')) {
        await cargarFuentesDescargas(descargasState.juegoNombre || '');
    }
});

window.api.on('biblioteca:fuentes-cache-updated', async () => {
    if (document.getElementById('downloads-modal')?.classList.contains('open')) {
        await cargarFuentesDescargas(descargasState.juegoNombre || '');
    }
});

window.seleccionarImagen = seleccionarImagen;
window.seleccionarArchivo = seleccionarArchivo;
window.seleccionarExeSeguimiento = seleccionarExeSeguimiento;
window.guardarAjustes = guardarAjustes;
window.confirmarBorrado = confirmarBorrado;
window.confirmarBorradoArchivos = confirmarBorradoArchivos;
window.abrirModalAjustes = abrirModalAjustes;
window.abrirModalDescargas = abrirModalDescargas;
window.restaurarMediaOriginal = restaurarMediaOriginal;
