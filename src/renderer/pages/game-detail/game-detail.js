import { obtenerValorPorRuta, t } from '../../scripts/i18n.js';
import { queryIGDB } from '../../scripts/igdb.js';
import { fetchNexusApi } from '../../scripts/nexus-api.js';
import { initNoteJeu } from '../../scripts/reco.js';   // [design] note « Ta note » (recommandations)

let screenshotsData = [];
let lightboxIndex = 0;
let steamAppId = null;
let detalleRequestToken = 0;

function escapeJsSingleQuotedString(value) {
    return String(value)
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'");
}

function setBackdropLayerImage(backdrop, layer, imageUrl) {
    if (!backdrop) return;
    const propName = '--final-bg-image';
    const safeUrl = imageUrl
        ? `url("${String(imageUrl).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}")`
        : 'none';
    backdrop.style.setProperty(propName, safeUrl);
}

function resetBackdropLayers(backdrop) {
    if (!backdrop) return;
    backdrop.classList.remove('final-loaded');
    backdrop.style.removeProperty('--final-bg-image');
}

// ==================== CONFIG & UTILS ====================
// ==================== CONFIG & UTILS ====================\
async function consultaIGDBProxy(endpoint, query) {
    // CORRECCIÃ“N: Recuperamos el ID del juego actual para que la clave de cachÃ© sea ÃšNICA
    const gameIdActual = sessionStorage.getItem('detalle-game-id') || 'global';
    
    // Al meter ${gameIdActual}, cada juego tendrÃ¡ su propio espacio en localStorage
    const cacheKey = `igdb_cache_${gameIdActual}_${endpoint}_${query.replace(/\s+/g, '')}`;
    const cachedData = localStorage.getItem(cacheKey);
    
    if (cachedData) {
        const { data, timestamp } = JSON.parse(cachedData);
        const expiracion = 1000 * 60 * 60; // 1 hora de cachÃ©
        if (Date.now() - timestamp < expiracion) {
            console.log(`ðŸ“¦ Usando datos de cachÃ© local para el juego ID: ${gameIdActual}`);
            return data;
        }
    }

    try {
        const response = await fetchNexusApi({ type: 'igdb', endpoint }, {
            method: 'POST',
            headers: { 'Accept': 'application/json' },
            body: query
        });
        if (!response.ok) {
            console.error(`Error en el Proxy de Cloudflare (${response.status}):`, await response.text());
            return null;
        }

        const result = await response.json();

        // Guardamos en la cachÃ© usando la nueva clave Ãºnica por juego
        if (result) {
            localStorage.setItem(cacheKey, JSON.stringify({
                data: result,
                timestamp: Date.now()
            }));
        }

        return result;
    } catch (error) {
        console.error("Error en la peticiÃ³n proxy de game-detail:", error);
        return null;
    }
}

const consultaIGDB = (endpoint, query) => queryIGDB(endpoint, query);

//Iconos SVG de Plataformas
const ICONS = {
    pc: `<svg viewBox="0 0 24 24"><path d="M8,2h8a2,2,0,0,1,2,2V20a2,2,0,0,1-2,2H8a2,2,0,0,1-2-2V4A2,2,0,0,1,8,2M8,4V6h8V4H8m8,4H8v2h8V8m0,10H14v2h2Z"/></svg>`,
    ps: `<svg viewBox="0 0 30 30"><path d="M3.262 24.248c-2.374-0.681-2.767-2.084-1.69-2.899 0.776-0.51 1.668-0.954 2.612-1.288l0.087-0.027 7.017-2.516v2.89l-5.030 1.839c-0.881 0.339-1.031 0.79-0.299 1.032 0.365 0.093 0.783 0.147 1.214 0.147 0.615 0 1.204-0.109 1.749-0.308l-0.035 0.011 2.422-0.882v2.592c-0.15 0.037-0.32 0.055-0.487 0.091-0.775 0.136-1.667 0.214-2.577 0.214-1.778 0-3.486-0.298-5.078-0.846l0.11 0.033zM18.049 24.544l7.868-2.843c0.893-0.322 1.032-0.781 0.307-1.022-0.363-0.089-0.779-0.14-1.208-0.14-0.622 0-1.22 0.108-1.774 0.305l0.037-0.011-5.255 1.874v-2.983l0.3-0.106c1.050-0.349 2.284-0.62 3.557-0.761l0.083-0.008c0.468-0.050 1.010-0.078 1.559-0.078 1.877 0 3.677 0.331 5.343 0.939l-0.108-0.035c2.309 0.751 2.549 1.839 1.969 2.589-0.559 0.557-1.235 0.998-1.988 1.282l-0.039 0.013-10.677 3.883v-2.869zM12.231 4.248v21.927l4.892 1.576v-18.39c0-0.862 0.38-1.438 0.992-1.238 0.795 0.225 0.95 1.017 0.95 1.881v7.342c3.050 1.491 5.451-0.003 5.451-3.939 0-4.045-1.407-5.842-5.546-7.282-1.785-0.648-4.040-1.294-6.347-1.805l-0.389-0.072z"></path></svg>`,
    xbox: `<svg viewBox="0 0 34 34"><path d="M16 5.425c-1.888-1.125-4.106-1.922-6.473-2.249l-0.092-0.010c-0.070-0.005-0.152-0.008-0.234-0.008-0.613 0-1.188 0.16-1.687 0.441l0.017-0.009c2.357-1.634 5.277-2.61 8.426-2.61 0.008 0 0.016 0 0.024 0h0.019c0.005 0 0.011 0 0.018 0 3.157 0 6.086 0.976 8.501 2.642l-0.050-0.033c-0.478-0.272-1.051-0.433-1.662-0.433-0.085 0-0.169 0.003-0.252 0.009l0.011-0.001c-2.459 0.336-4.677 1.13-6.648 2.297l0.082-0.045zM5.554 5.268c-0.041 0.014-0.077 0.032-0.11 0.054l0.002-0.001c-2.758 2.723-4.466 6.504-4.466 10.684 0 3.584 1.256 6.875 3.353 9.457l-0.022-0.028c-1.754-3.261 4.48-12.455 7.61-16.159-3.53-3.521-5.277-4.062-6.015-4.062-0.010-0-0.021-0.001-0.032-0.001-0.115 0-0.225 0.021-0.326 0.060l0.006-0.002zM20.083 9.275c3.129 3.706 9.367 12.908 7.605 16.161 2.075-2.554 3.332-5.845 3.332-9.43 0-4.181-1.709-7.962-4.467-10.684l-0.002-0.002c-0.029-0.021-0.063-0.039-0.1-0.052l-0.003-0.001c-0.1-0.036-0.216-0.056-0.336-0.056-0.005 0-0.011 0-0.016 0h0.001c-0.741-0-2.485 0.543-6.014 4.063zM6.114 27.306c2.627 2.306 6.093 3.714 9.888 3.714s7.261-1.407 9.905-3.728l-0.017 0.015c2.349-2.393-5.402-10.901-9.89-14.29-4.483 3.39-12.24 11.897-9.886 14.29z"></path></svg>`,
    nintendo: `<svg viewBox="0 0 34 34"><path d="M18.901 32h4.901c4.5 0 8.198-3.698 8.198-8.198v-15.604c0-4.5-3.698-8.198-8.198-8.198h-5c-0.099 0-0.203 0.099-0.203 0.198v31.604c0 0.099 0.099 0.198 0.302 0.198zM25 14.401c1.802 0 3.198 1.5 3.198 3.198 0 1.802-1.5 3.198-3.198 3.198-1.802 0-3.198-1.396-3.198-3.198-0.104-1.797 1.396-3.198 3.198-3.198zM15.198 0h-7c-4.5 0-8.198 3.698-8.198 8.198v15.604c0 4.5 3.698 8.198 8.198 8.198h7c0.099 0 0.203-0.099 0.203-0.198v-31.604c0-0.099-0.099-0.198-0.203-0.198zM12.901 29.401h-4.703c-3.099 0-5.599-2.5-5.599-5.599v-15.604c0-3.099 2.5-5.599 5.599-5.599h4.604zM5 9.599c0 1.698 1.302 3 3 3s3-1.302 3-3c0-1.698-1.302-3-3-3s-3 1.302-3 3z"/></svg>`
};

//Iconos SVG PEGI
const PEGI_ICONS = {
    3: `<svg viewBox="0 0 48 48"><rect width="36" height="36" x="6" y="6" fill="#a4c408"></rect><polygon fill="#c3d56a" points="41.875,6 36.085,6 6,28.623 6,32.976"></polygon><polygon fill="#c3d56a" points="32.758,6 26.969,6 6,21.768 6,26.121"></polygon><polygon fill="#c3d56a" points="14.526,6 8.736,6 6,8.058 6,12.411"></polygon><polygon fill="#c3d56a" points="42,12.76 42,8.407 6,35.478 6,39.831"></polygon><polygon fill="#c3d56a" points="23.642,6 17.853,6 6,14.913 6,19.266"></polygon><polygon fill="#c3d56a" points="42,19.616 42,15.262 6.443,42 12.232,42"></polygon><polygon fill="#c3d56a" points="42,33.326 42,28.972 24.675,42 30.465,42"></polygon><polygon fill="#c3d56a" points="42,40.181 42,35.828 33.791,42 39.58,42"></polygon><polygon fill="#c3d56a" points="42,26.47 42,22.117 15.559,42 21.348,42"></polygon><g><path fill="#fff" d="M22.162,19.084H16.92v-1.676c0,0-0.144-6.798,6.894-6.559c7.037,0.239,6.726,6.176,6.726,6.176v2.25 c0,0,0.048,2.92-2.298,3.949c2.178,1.34,2.657,2.92,2.657,4.739s0,2.489,0,2.489s0.168,6.846-6.415,6.846c-0.359,0-2.489,0-2.489,0 s-5.481-0.096-5.481-7.396c0.024-0.574,0-2.178,0-2.178h5.601v2.872c0,2.178,2.896,2.154,2.92-0.311c0.024-2.513,0-2.082,0-2.082 s0.191-2.681-1.819-2.681c-0.694,0.048-1.652,0-1.652,0v-4.261h1.58c0,0,1.819,0.144,1.819-1.939c0-0.718,0-1.221,0-1.221 s0.215-2.513-1.34-2.513c-1.245,0-1.436,1.125-1.436,1.556S22.162,19.084,22.162,19.084z"></path></g></svg>`,
    7: `<svg viewBox="0 0 48 48"><rect width="36" height="36" x="6" y="6" fill="#a4c408"></rect><polygon fill="#c3d56a" points="41.875,6 36.085,6 6,28.623 6,32.976"></polygon><polygon fill="#c3d56a" points="32.758,6 26.969,6 6,21.768 6,26.121"></polygon><polygon fill="#c3d56a" points="14.526,6 8.736,6 6,8.058 6,12.411"></polygon><polygon fill="#c3d56a" points="42,12.76 42,8.407 6,35.478 6,39.831"></polygon><polygon fill="#c3d56a" points="23.642,6 17.853,6 6,14.913 6,19.266"></polygon><polygon fill="#c3d56a" points="42,19.616 42,15.262 6.443,42 12.232,42"></polygon><polygon fill="#c3d56a" points="42,33.326 42,28.972 24.675,42 30.465,42"></polygon><polygon fill="#c3d56a" points="42,40.181 42,35.828 33.791,42 39.58,42"></polygon><polygon fill="#c3d56a" points="42,26.47 42,22.117 15.559,42 21.348,42"></polygon><g><path fill="#fff" d="M22.162,19.084H16.92v-1.676c0,0-0.144-6.798,6.894-6.559c7.037,0.239,6.726,6.176,6.726,6.176v2.25 c0,0,0.048,2.92-2.298,3.949c2.178,1.34,2.657,2.92,2.657,4.739s0,2.489,0,2.489s0.168,6.846-6.415,6.846c-0.359,0-2.489,0-2.489,0 s-5.481-0.096-5.481-7.396c0.024-0.574,0-2.178,0-2.178h5.601v2.872c0,2.178,2.896,2.154,2.92-0.311c0.024-2.513,0-2.082,0-2.082 s0.191-2.681-1.819-2.681c-0.694,0.048-1.652,0-1.652,0v-4.261h1.58c0,0,1.819,0.144,1.819-1.939c0-0.718,0-1.221,0-1.221 s0.215-2.513-1.34-2.513c-1.245,0-1.436,1.125-1.436,1.556S22.162,19.084,22.162,19.084z"></path></g></svg>`,
    12: `<svg viewBox="0 0 48 48"><rect width="36" height="36" x="6" y="6" fill="#a4c408"></rect><polygon fill="#c3d56a" points="41.875,6 36.085,6 6,28.623 6,32.976"></polygon><polygon fill="#c3d56a" points="32.758,6 26.969,6 6,21.768 6,26.121"></polygon><polygon fill="#c3d56a" points="14.526,6 8.736,6 6,8.058 6,12.411"></polygon><polygon fill="#c3d56a" points="42,12.76 42,8.407 6,35.478 6,39.831"></polygon><polygon fill="#c3d56a" points="23.642,6 17.853,6 6,14.913 6,19.266"></polygon><polygon fill="#c3d56a" points="42,19.616 42,15.262 6.443,42 12.232,42"></polygon><polygon fill="#c3d56a" points="42,33.326 42,28.972 24.675,42 30.465,42"></polygon><polygon fill="#c3d56a" points="42,40.181 42,35.828 33.791,42 39.58,42"></polygon><polygon fill="#c3d56a" points="42,26.47 42,22.117 15.559,42 21.348,42"></polygon><g><path fill="#fff" d="M27.048,36.916h-5.697c0.479-7.707,1.819-14.697,3.543-20.681h-7.707v-4.931h14.074 C29.011,21.645,27.307,29.696,27.048,36.916z"></path></g></svg>`,
    16: `<svg viewBox="0 0 48 48"><rect width="36" height="36" x="6" y="6" fill="#f5a200"></rect><polygon fill="#fabe5d" points="41.875,6 36.085,6 6,28.623 6,32.976"></polygon><polygon fill="#fabe5d" points="32.758,6 26.969,6 6,21.768 6,26.121"></polygon><polygon fill="#fabe5d" points="14.526,6 8.736,6 6,8.058 6,12.411"></polygon><polygon fill="#fabe5d" points="42,12.76 42,8.407 6,35.478 6,39.831"></polygon><polygon fill="#fabe5d" points="23.642,6 17.853,6 6,14.913 6,19.266"></polygon><polygon fill="#fabe5d" points="42,19.616 42,15.262 6.443,42 12.232,42"></polygon><polygon fill="#fabe5d" points="42,33.326 42,28.972 24.675,42 30.465,42"></polygon><polygon fill="#fabe5d" points="42,40.181 42,35.828 33.791,42 39.58,42"></polygon><polygon fill="#fabe5d" points="42,26.47 42,22.117 15.559,42 21.348,42"></polygon><g><path fill="#fff" d="M18.42,10.826l-4.356,0c-0.649,2.389-2.333,3.496-4.835,3.59v3.207l3.638-0.048v19.293h5.553V10.826 z"></path></g><g><path fill="#fff" d="M37.936,27.198c-0.255-8.585-6.798-7.468-8.617-5.17c0,0,0.064-1.117,0.064-4.245 c0-3.064,3.064-2.521,3.064-0.734l0,1.404c0,0,3.223,0,5.234,0c0.009-1.116-0.028-2.184-0.223-3 c-1.053-4.404-5.617-4.596-5.617-4.596s-0.925,0-1.468,0c-6.191,0-6.798,6.798-6.798,9c0,0,0,5.84,0,7.851 c-0.141,10.025,6.303,9.511,6.686,9.511c0,0,0.527,0,1.293,0c6.75,0,6.383-7.34,6.383-7.34S37.968,28.507,37.936,27.198z M30.963,32.368c-0.925,0-1.676-0.798-1.676-3.511c0-2.585,0.75-3.511,1.676-3.511s1.676,0.957,1.676,3.511 C32.638,31.571,31.888,32.368,30.963,32.368z"></path></g></svg>`,
    18: `<svg viewBox="0 0 48 48"><rect width="36" height="36" x="6" y="6" fill="#e2061a"></rect><polygon fill="#eb6d4b" points="41.875,6 36.085,6 6,28.623 6,32.976"></polygon><polygon fill="#eb6d4b" points="32.758,6 26.969,6 6,21.768 6,26.121"></polygon><polygon fill="#eb6d4b" points="14.526,6 8.736,6 6,8.058 6,12.411"></polygon><polygon fill="#eb6d4b" points="42,12.76 42,8.407 6,35.478 6,39.831"></polygon><polygon fill="#eb6d4b" points="23.642,6 17.853,6 6,14.913 6,19.266"></polygon><polygon fill="#eb6d4b" points="42,19.616 42,15.262 6.443,42 12.232,42"></polygon><polygon fill="#eb6d4b" points="42,33.326 42,28.972 24.675,42 30.465,42"></polygon><polygon fill="#eb6d4b" points="42,40.181 42,35.828 33.791,42 39.58,42"></polygon><polygon fill="#eb6d4b" points="42,26.47 42,22.117 15.559,42 21.348,42"></polygon><g><path fill="#fff" d="M18.383,10.826l-4.356,0c-0.649,2.389-2.333,3.496-4.835,3.59l0,3.207l3.638-0.048v19.293h5.553 V10.826z"></path></g><g><path fill="#fff" d="M35.15,23.41c1.436-1.19,2.35-2.986,2.35-4.996v-1.388c0-3.345-2.711-6.056-6.056-6.056h-1.628 c-3.345,0-6.056,2.711-6.056,6.056v1.388c0,2.01,0.915,3.806,2.35,4.996c-1.625,1.179-2.686,3.088-2.686,5.248v2.585 c0,3.345,2.711,6.056,6.056,6.056h2.298c3.345,0,6.056-2.711,6.056-6.056v-2.585C37.835,26.497,36.774,24.589,35.15,23.41z M30.638,15.565c0.828,0,1.5,0.827,1.5,3.032c0,2.343-0.672,3.032-1.5,3.032s-1.5-0.689-1.5-3.032 C29.138,16.365,29.81,15.565,30.638,15.565z M30.638,32.512c-0.925,0-1.676-0.762-1.676-3.351c0-2.468,0.75-3.351,1.676-3.351 c0.925,0,1.676,0.914,1.676,3.351C32.314,31.75,31.564,32.512,30.638,32.512z"></path></g></svg>`
};


function getPlatformIcon(id) {
    if([6, 3, 14].includes(id)) return ICONS.pc;
    if([48, 167, 9].includes(id)) return ICONS.ps;
    if([49, 169, 12].includes(id)) return ICONS.xbox;
    if([130, 5, 41].includes(id)) return ICONS.nintendo;
    return '';
}

// ==================== CARGA PRINCIPAL (OPTIMIZADA) ====================
async function inicializarDetalle() {
    const requestToken = ++detalleRequestToken;
    const gameId = window.__pendingGameDetailId || window.__pageNavigationContext?.gameId || window.__detalleGameId;
    if (!gameId) return;
    window.__pendingGameDetailId = null;
    initNoteJeu(gameId);

    
    //LIMPIEZA TOTAL ANTES DE CARGAR EL NUEVO ---
    steamAppId = null; 
    screenshotsData = [];
    document.getElementById('ui-media').innerHTML = ''; // Borra videos/fotos anteriores
    document.getElementById('ui-similar').innerHTML = ''; // Borra similares anteriores
    
    // Reset del fondo (opcional, para que no se vea el anterior)
    const backdrop = document.getElementById('ui-backdrop');
    resetBackdropLayers(backdrop);
    // --------------------------------------------------------

    // IMPORTANTE: Inicializar botones ANTES de la peticiÃ³n
    // AsÃ­ el botÃ³n "Volver" funcionarÃ¡ incluso si la API falla
    inicializarBotones();
    inicializarLightbox();

    const query = `
        fields id, name, summary, storyline, cover.url,
               artworks.url, artworks.width, artworks.height,
               screenshots.url, videos.video_id,
               total_rating, total_rating_count, aggregated_rating,
               genres.name, platforms.id, age_ratings.*,
               similar_games.id, similar_games.name, similar_games.cover.url,
               external_games.uid, external_games.category, external_games.external_game_source; 
        where id = ${gameId}; limit 1;
    `;

    // Mostramos un pequeÃ±o feedback visual de carga si tienes un loader
    const titleElement = document.getElementById('ui-title');
    titleElement.textContent = "Cargando...";

    const result = await consultaIGDB('games', query);
    if (requestToken !== detalleRequestToken) return;
    
    if (!Array.isArray(result) || result.length === 0) {
        if (requestToken !== detalleRequestToken) return;
        titleElement.textContent = t('game-detail.errorCarga');
        console.error("No se pudo obtener respuesta tras reintentos.");
        return;
    }

    const juego = result[0];
    inicializarBotonBiblioteca(juego);
    initNoteJeu(juego.id, juego.name);
    const traduccionesCache = new Map();

    async function obtenerTraduccionesActuales() {
        const lang = window.getMainWindowLanguage?.() || localStorage.getItem('idioma-preferido') || 'en';
        if (traduccionesCache.has(lang)) return traduccionesCache.get(lang);

        const response = await fetch(`../../locales/${lang}.json`);
        const traducciones = await response.json();
        traduccionesCache.set(lang, traducciones);
        return traducciones;
    }

    function obtenerBotonBiblioteca() {
        return document.querySelector('.action-buttons .btn-primary')
            || document.querySelector('[data-library-add-button]')
            || document.getElementById('btn-añadir-biblioteca')
            || document.getElementById('btn-anadir-biblioteca')
            || null;
    }

    async function traducirBotonBiblioteca(btn, key) {
        try {
            const traducciones = await obtenerTraduccionesActuales();
            const texto = obtenerValorPorRuta(traducciones, key);
            if (texto) btn.textContent = texto;
        } catch (error) {
            console.error('Error aplicando i18n del botÃ³n biblioteca:', error);
        }
    }

    function setBotonBibliotecaEstado(btn, key, { disabled = false, opacity = '' } = {}) {
        btn.setAttribute('data-i18n', key);
        btn.disabled = disabled;
        btn.style.opacity = opacity;
        traducirBotonBiblioteca(btn, key);
    }

    function inicializarBotonBiblioteca(juego) {
        const btn = obtenerBotonBiblioteca();
        if (!btn) return;

        const estadoBoton = {
            existe: false,
            cargando: true,
            procesando: false
        };

        btn.textContent = '...';
        btn.disabled = true;

        btn.onclick = async (e) => {
            e?.preventDefault?.();
            e?.stopPropagation?.();

            if (estadoBoton.procesando || estadoBoton.existe) return;

            if (estadoBoton.cargando) {
                try {
                    const juegoExistente = await window.api.ejecutarAsync('biblioteca:getJuegoPorIGDB', juego.id);
                    if (juegoExistente) {
                        estadoBoton.existe = true;
                        setBotonBibliotecaEstado(btn, 'game-detail.añadido', { disabled: true, opacity: '0.5' });
                        return;
                    }
                } catch (err) {
                    console.warn('No se pudo verificar si el juego ya estaba en la biblioteca:', err);
                }
            }

            estadoBoton.procesando = true;
            setBotonBibliotecaEstado(btn, 'game-detail.añadiendo', { disabled: true, opacity: '' });

            try {
                const juegoParaGuardar = {
                    nombre: juego.name,
                    igdb_id: juego.id,
                    steam_id: steamAppId ? parseInt(steamAppId) : null,
                    descripcion: juego.summary || juego.storyline || null,
                    genero: juego.genres?.[0]?.name || null,
                    anio: juego.first_release_date
                        ? new Date(juego.first_release_date * 1000).getFullYear()
                        : null,
                    horas_jugadas: 0,
                    last_played: 0,
                    cover_url: juego.cover?.url
                        ? `https:${juego.cover.url.replace('t_thumb', 't_cover_big')}`
                        : null,
                    art_url: steamAppId
                        ? `https://cdn.akamai.steamstatic.com/steam/apps/${steamAppId}/library_hero.jpg`
                        : null,
                    ruta_ejecutable: null,
                    instalado: 0
                };

                const juegoExistente = estadoBoton.cargando
                    ? null
                    : await window.api.ejecutarAsync('biblioteca:getJuegoPorIGDB', juego.id).catch(() => null);

                if (juegoExistente) {
                    estadoBoton.existe = true;
                    setBotonBibliotecaEstado(btn, 'game-detail.añadido', { disabled: true, opacity: '0.5' });
                    return;
                }

                await window.api.ejecutarAsync('biblioteca:addJuego', juegoParaGuardar);
                estadoBoton.existe = true;
                setBotonBibliotecaEstado(btn, 'game-detail.añadido', { disabled: true, opacity: '0.6' });
            } catch (err) {
                console.error('Error añadiendo juego:', err);
                btn.textContent = 'Error';
                btn.disabled = false;
                setTimeout(() => {
                    estadoBoton.procesando = false;
                    setBotonBibliotecaEstado(btn, 'game-detail.añadir', { disabled: false, opacity: '' });
                }, 2000);
                return;
            }

            estadoBoton.procesando = false;
        };

        window.api.ejecutarAsync('biblioteca:getJuegoPorIGDB', juego.id)
            .then(juegoExistente => {
                estadoBoton.cargando = false;

                if (juegoExistente) {
                    estadoBoton.existe = true;
                    setBotonBibliotecaEstado(btn, 'game-detail.añadido', { disabled: true, opacity: '0.5' });
                    btn.onclick = null;
                    return;
                }

                setBotonBibliotecaEstado(btn, 'game-detail.añadir', { disabled: false, opacity: '' });
            })
            .catch(() => {
                estadoBoton.cargando = false;
                setBotonBibliotecaEstado(btn, 'game-detail.añadir', { disabled: false, opacity: '' });
            });
    }

    // Buscamos Steam App ID de forma segura
    const externalGames = juego.external_games || [];
    try {
        const steamEntries = externalGames.filter(e => e.external_game_source === 1 && /^\d+$/.test(e.uid));
        if(steamEntries.length > 0) {
            steamAppId = steamEntries[0].uid; // Simplificado para no saturar con mÃ¡s fetches
        }
    } catch (e) {
        steamAppId = null;
    }

    // RENDERIZADO
    if (requestToken !== detalleRequestToken) return;
    renderizarTopSection(juego);
    try { window.dispatchEvent(new CustomEvent('pl:detalle-steam', { detail: { appid: steamAppId || null, token: requestToken } })); } catch {} // [design] pastille de compatibilité (compat-pill.js)
    const mediaPromise = renderizarMedia(juego, requestToken);
    renderizarSimilares(juego);
    await mediaPromise;
    if (requestToken !== detalleRequestToken) return;

    setTimeout(() => {
        if (requestToken !== detalleRequestToken) return;
        setupScrollLogic();
    }, 300);
}




// ==================== RENDER: TOP SECTION ====================
function renderizarTopSection(juego) {
    // 1. Usamos la lÃ³gica de selecciÃ³n inteligente
    const mejorImagen = elegirMejorFondo(juego);
    
    if (mejorImagen) {
        // Usamos 1080p para el fondo de la pÃ¡gina de detalles
        const bgUrl = `https:${mejorImagen.url.replace('t_thumb', 't_1080p')}`;
        
        const loader = new Image();
        loader.onload = () => {
            const backdrop = document.getElementById('ui-backdrop');
            if (backdrop) {
                setBackdropLayerImage(backdrop, 'final', bgUrl);
                backdrop.classList.add('final-loaded');
            }
        };
        loader.src = bgUrl;
    }

    //Columna Izquierda (Info Principal)
    document.getElementById('ui-title').textContent = juego.name;
    const descripcionLarga = juego.storyline || juego.summary || 'DescripciÃ³n no disponible.';
    document.getElementById('ui-main-desc').textContent = descripcionLarga;


    //Columna Derecha (Paneles)
    document.getElementById('ui-side-title').textContent = juego.name;
    document.getElementById('ui-user-score').textContent = juego.total_rating ? Math.round(juego.total_rating) : 'N/A';
    document.getElementById('ui-rating-count').textContent = juego.total_rating_count ? `(${juego.total_rating_count.toLocaleString()})` : '';
    const descCorta = juego.summary ? juego.summary.substring(0, 180) + '...' : 'Sin resumen.';
    document.getElementById('ui-short-desc').textContent = descCorta;

    //Panel Inferior (Grid 2x2)
    document.getElementById('ui-critic-score').textContent = juego.aggregated_rating ? Math.round(juego.aggregated_rating) : '-';
    
    if (juego.platforms) {
        const uniqueIcons = new Set(juego.platforms.map(p => getPlatformIcon(p.id)).filter(i => i !== ''));
        document.getElementById('ui-platforms').innerHTML = Array.from(uniqueIcons).join('') || 'PC/Consola';
    }

    //PARA EL PEGI
    let pegiHTML = '';

    if (juego.age_ratings) {

        const pegiMap = {
            9: 3,
            10: 7,
            11: 12,
            12: 18,
            13: 18
        };

        const pegiRating = juego.age_ratings.find(r => r.organization === 2);

        if (pegiRating && pegiMap[pegiRating.rating_category]) {

            const edad = pegiMap[pegiRating.rating_category];

            pegiHTML = PEGI_ICONS[edad] || '';
        }
    }

    document.getElementById('ui-pegi').innerHTML = pegiHTML;



    if (juego.genres) {
        document.getElementById('ui-genres').innerHTML = juego.genres.slice(0, 3).map(g => `<span>${g.name}</span>`).join('');
    } else {
        document.getElementById('ui-genres').innerHTML = '<span>Desconocido</span>';
    }
}

function elegirMejorFondo(juego) {
    const esHeader = (img) => img.width >= 1600 && img.width / img.height >= 1.7;

    return (
        juego.artworks?.find(esHeader) ||     
        juego.artworks?.find(img => img.width > img.height) ||
        juego.screenshots?.[0] ||
        juego.cover ||      
        null
    );

}





// ==================== RENDER: BOTTOM SECTION ====================
async function obtenerVideoSteam(appId) {
    if (!appId) return null;
    try {
        const url = `https://store.steampowered.com/api/appdetails?appids=${appId}&filters=movies&l=english`;
        const res = await fetch(url);
        const text = await res.text();
        const data = JSON.parse(text);
        const movies = data[appId]?.data?.movies;
        if (!movies?.length) return null;

        // Devuelve TODOS los vÃ­deos, no solo el primero
       return movies
            .map(m => ({
                nombre:    m.name,
                thumbnail: m.thumbnail,
                urlVideo:  m.hls_h264 || m.dash_h264 || m.dash_av1 || null,
            }))
            .filter(v => v.urlVideo);

    } catch (e) {
        console.error('[Steam] Error:', e);
        return null;
    }
}

async function renderizarMedia(juego, requestToken = detalleRequestToken) {
    const container = document.getElementById('ui-media');
    container.innerHTML = '';
    let html = '';

    // 1. VÃ­deos de Steam
    const videosSteam = steamAppId ? await obtenerVideoSteam(steamAppId) : null;
    if (requestToken !== detalleRequestToken) return;

    if (videosSteam?.length) {
        videosSteam.forEach(v => {
            html += `
                <div class="media-card focusable" tabindex="0" data-gamepad-focus
                     onclick="abrirVideoDirecto('${v.urlVideo}')">
                    <img src="${v.thumbnail}" onload="this.classList.add('loaded')">
                    <div class="play-overlay"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></div>
                    <span class="video-badge">STEAM</span>
                </div>`;
        });
    } else if (juego.videos?.length) {
        // 2. Fallback YouTube si Steam no tiene vÃ­deos
        juego.videos.slice(0, 3).forEach(v => {
            html += `
                <div class="media-card focusable" tabindex="0" data-gamepad-focus
                     onclick="abrirVideoYoutube('${v.video_id}')">
                    <img src="https://img.youtube.com/vi/${v.video_id}/mqdefault.jpg"
                         onload="this.classList.add('loaded')">
                    <div class="play-overlay"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></div>
                    <span class="video-badge">YT</span>
                </div>`;
        });
    }

    // 3. Screenshots
    screenshotsData = juego.screenshots || [];
    screenshotsData.forEach((s, i) => {
        const url = `https:${s.url.replace('t_thumb', 't_screenshot_med')}`;
        html += `
            <div class="media-card focusable" tabindex="0" data-gamepad-focus
                 onclick="abrirLightbox(${i})">
                <img src="${url}" onload="this.classList.add('loaded')">
            </div>`;
    });

    container.innerHTML = html || '<p style="color:#444;font-size:13px;">Sin media disponible.</p>';
    setTimeout(() => updateScrollArrows('ui-media'), 150);
}

function renderizarSimilares(juego) {
    const container = document.getElementById('ui-similar');
    if (!juego.similar_games) {
        container.innerHTML = `<p style="color:#666; font-size:14px;">${t('game-detail.sinSimilares')}</p>`;
        return;
    }

    const html = juego.similar_games.filter(g => g.cover).slice(0, 10).map(g => {
        const imgUrl = `https:${g.cover.url.replace('t_thumb', 't_cover_big')}`;
        return `
            <div class="similar-card focusable" tabindex="0" data-gamepad-focus onclick="irASimilar(${g.id})">
                <img src="${imgUrl}" onload="this.classList.add('loaded')">
            </div>`;
    }).join('');
    container.innerHTML = html;
}

window.irASimilar = (id) => {
    window.__pendingGameDetailId = String(id);
    if (window.navigateTo) {
        window.navigateTo('../pages/game-detail/game-detail.html', 'game-detail', { gameId: String(id) });
    }
};


// FunciÃ³n para actualizar la visibilidad de las flechas
function setupScrollLogic() {
    const scrolls = document.querySelectorAll('.horizontal-scroll');
    scrolls.forEach(container => {
        // 1. Limpiar eventos previos si existen
        container.onscroll = null; 
        
        // 2. Asignar evento de scroll
        container.addEventListener('scroll', () => {
            updateScrollArrows(container.id);
        });
        
        // 3. Primera comprobaciÃ³n manual
        updateScrollArrows(container.id);
    });
}

function updateScrollArrows(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;

    const wrapper = container.parentElement;
    const prevBtn = wrapper.querySelector('.prev-btn');
    const nextBtn = wrapper.querySelector('.next-btn');

    if (!prevBtn || !nextBtn) return;

    const scrollLeft = container.scrollLeft;
    // Usamos Math.ceil para evitar errores por decimales en el zoom del navegador
    const scrollWidth = Math.ceil(container.scrollWidth);
    const clientWidth = Math.ceil(container.clientWidth);
    const maxScroll = scrollWidth - clientWidth;

    // Si el contenido no desborda (no hay scroll), ocultamos ambas
    if (scrollWidth <= clientWidth) {
        prevBtn.classList.add('hidden');
        nextBtn.classList.add('hidden');
        return;
    }

    // Flecha Izquierda
    if (scrollLeft <= 10) {
        prevBtn.classList.add('hidden');
    } else {
        prevBtn.classList.remove('hidden');
    }

    // Flecha Derecha
    if (scrollLeft >= maxScroll - 10) {
        nextBtn.classList.add('hidden');
    } else {
        nextBtn.classList.remove('hidden');
    }
}

window.scrollSlider = (id, direction) => {
    const container = document.getElementById(id);
    if (!container) return;

    const scrollStep = container.clientWidth * 0.7;
    
    container.scrollBy({
        left: direction * scrollStep,
        behavior: 'smooth'
    });

    // Actualizamos flechas justo despuÃ©s de iniciar el movimiento
    // y otra vez al terminar la animaciÃ³n suave
    setTimeout(() => updateScrollArrows(id), 100);
    setTimeout(() => updateScrollArrows(id), 600);
};




// ==================== AUTO-SCROLL PARA MANDO (OPTIMIZADO) ====================
function inicializarAutoScrollMando() {
    document.addEventListener('focusin', (e) => {
        const enfocado = e.target;
        const contenedor = enfocado.closest('.horizontal-scroll');
        
        if (contenedor) {
            // Usamos requestAnimationFrame para esperar a que el foco se asiente
            requestAnimationFrame(() => {
                const contenedorRect = contenedor.getBoundingClientRect();
                const itemRect = enfocado.getBoundingClientRect();

                // Calculamos si el elemento se sale por la DERECHA
                if (itemRect.right > contenedorRect.right) {
                    const scrollAmount = itemRect.right - contenedorRect.right + 60; // margen
                    contenedor.scrollBy({
                        left: scrollAmount,
                        behavior: 'smooth'
                    });
                } 
                // Calculamos si el elemento se sale por la IZQUIERDA
                else if (itemRect.left < contenedorRect.left) {
                    const scrollAmount = itemRect.left - contenedorRect.left - 60; // margen
                    contenedor.scrollBy({
                        left: scrollAmount,
                        behavior: 'smooth'
                    });
                }
            });
        }
    }, true);
}

// Llamamos a la funciÃ³n al arrancar
inicializarAutoScrollMando();










//==================== LOGICA BOTONES ====================
function inicializarBotones() {
    //BOTON DE VOLVER
    const btnBack = document.getElementById('btn-back');
    if (btnBack) {
        btnBack.onclick = () => {
            if (window.navigateTo) 
                window.navigateTo('../pages/nexus/nexus.html', 'nexus');
            else 
                window.history.back();
        };
    }

    //BOTON PARA VER MAS INFORMACION
    const btnMoreInfo = document.getElementById('btn-more-info');
    if (btnMoreInfo) {
        btnMoreInfo.onclick = () => {
            const titulo = document.getElementById('ui-title')?.textContent || '';
            window.open(
                `https://www.google.com/search?q=${titulo} game`,
                '_blank'
            );
        };
    }
}







// ==================== LIGHTBOX ====================
// SOLUCIÃ“N: Encapsulamos los listeners en la funciÃ³n que faltaba
function inicializarLightbox() {
    // Usamos ?. para que si el elemento no existe (null), no intente hacer el addEventListener
    document.getElementById('lightbox-close')?.addEventListener('click', cerrarLightbox);
    document.getElementById('lb-close')?.addEventListener('click', cerrarLightbox);
    document.getElementById('lb-prev')?.addEventListener('click', () => moverLightbox(-1));
    document.getElementById('lb-next')?.addEventListener('click', () => moverLightbox(1));
    
    document.addEventListener('keydown', (e) => {
        const lb = document.getElementById('lightbox');
        // Si no hay lightbox en esta pÃ¡gina, salimos de la funciÃ³n inmediatamente
        if (!lb || !lb.classList.contains('open')) return;
        
        if (e.key === 'Escape') cerrarLightbox();
        if (e.key === 'ArrowLeft') moverLightbox(-1);
        if (e.key === 'ArrowRight') moverLightbox(1);
    });
}

function setScrollState(block) {
    const state = block ? 'hidden' : '';
    document.body.style.overflow = state;
    
    // Si usas un contenedor principal para el scroll, bloquÃ©alo tambiÃ©n:
    const mainFrame = document.getElementById('main-frame');
    if (mainFrame) mainFrame.style.overflow = state;
}

let scrollPosAnterior = 0;

function getScrollContainer() {
    return document.getElementById('main-frame') || document.scrollingElement || document.documentElement;
}

window.abrirLightbox = (index) => {
    const scrollContainer = getScrollContainer();
    scrollPosAnterior = scrollContainer ? scrollContainer.scrollTop : window.scrollY;

    // 2. Subimos al top para el lightbox
    if (scrollContainer) {
        scrollContainer.scrollTo({ top: 0, behavior: 'auto' });
    }

    lightboxIndex = index;
    const lb = document.getElementById('lightbox');
    setScrollState(true)
    
    lb.classList.add('open');
    // Bloqueamos el scroll del fondo (usa body o el contenedor principal)
    document.body.style.overflow = 'hidden'; 

    // Reset de videos
    document.getElementById('video-container').style.display = 'none';
    const videoNative = document.getElementById('lightbox-video-native');
    const videoYT     = document.getElementById('lightbox-video-yt');
    videoNative.pause();
    videoNative.src = '';
    videoYT.src     = '';

    // Mostrar Imagen
    document.getElementById('lightbox-img').style.display = 'block';
    actualizarLightboxImg();
};

function actualizarLightboxImg() {
    const imgEl = document.getElementById('lightbox-img');
    if (!screenshotsData || screenshotsData.length === 0) return;
    const item = screenshotsData[lightboxIndex];
    const urlGrande = `https:${item.url.replace('t_thumb', 't_1080p')}`;
    imgEl.src = urlGrande;
}

function moverLightbox(dir) {
    if (screenshotsData.length === 0) return;

    lightboxIndex += dir;

    //Bucle infinito: si llegas al final vuelve al principio y viceversa
    if (lightboxIndex >= screenshotsData.length) lightboxIndex = 0;
    if (lightboxIndex < 0) lightboxIndex = screenshotsData.length - 1;

    actualizarLightboxImg();
}

window.cerrarLightbox = () => {
    const lb = document.getElementById('lightbox');
    if (!lb) return;

    lb.classList.remove('open', 'video-mode');
    document.body.style.overflow = 'auto';
    setScrollState(false);

    // 1. DETENER VIDEO NATIVO (MP4 / HLS)
    const videoNative = document.getElementById('lightbox-video-native');
    if (videoNative) {
        videoNative.pause(); // Para el sonido
        videoNative.src = ""; // Libera el recurso
        videoNative.load();   // Fuerza la detenciÃ³n total
    }

    // 2. DETENER VIDEO YOUTUBE
    // Usamos el ID correcto: lightbox-video-yt
    const videoYT = document.getElementById('lightbox-video-yt');
    if (videoYT) {
        videoYT.src = ""; // Al vaciar el src, el iframe deja de reproducir
    }

    // 3. RESTAURAMOS la posiciÃ³n guardada
    const scrollContainer = getScrollContainer();
    requestAnimationFrame(() => {
        if (scrollContainer) {
            scrollContainer.scrollTo({
                top: scrollPosAnterior,
                behavior: 'auto'
            });
        } else {
            window.scrollTo({ top: scrollPosAnterior, behavior: 'auto' });
        }
    });

    if (window.gamepadManager) {
        window.gamepadManager.updateNavigableElements();
    }
};




window.abrirVideoDirecto = (url) => {
    const scrollContainer = getScrollContainer();
    scrollPosAnterior = scrollContainer ? scrollContainer.scrollTop : window.scrollY;
    if (scrollContainer) {
        scrollContainer.scrollTo({ top: 0, behavior: 'auto' });
    }

    const lb          = document.getElementById('lightbox');
    const videoNative = document.getElementById('lightbox-video-native');
    const videoYT     = document.getElementById('lightbox-video-yt');

    videoNative.volume = 0.5;

    // Preparamos UI
    document.getElementById('lightbox-img').style.display = 'none';
    videoYT.style.display = 'none';
    videoYT.src = '';

    document.getElementById('video-container').style.display = 'block';
    videoNative.style.display = 'block';
    
    lb.classList.add('open', 'video-mode');
    setScrollState(true)
    document.body.style.overflow = 'hidden';

    //LÃ³gica de carga de video
    if (url.includes('.m3u8') || url.includes('.mpd')) {
        if (window.Hls) {
            arrancarHls(url, videoNative);
        } else {
            const script  = document.createElement('script');
            script.src    = 'https://cdn.jsdelivr.net/npm/hls.js@latest';
            script.onload = () => arrancarHls(url, videoNative);
            document.head.appendChild(script);
        }
    } else {
        videoNative.src = url;
        videoNative.play();
    }
};

function arrancarHls(url, videoEl) {
    if (Hls.isSupported()) {
        const hls = new Hls();
        hls.loadSource(url);
        hls.attachMedia(videoEl);
        hls.on(Hls.Events.MANIFEST_PARSED, () => videoEl.play());
    } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
        videoEl.src = url;
        videoEl.play();
    }
}

window.abrirVideoYoutube = (videoId) => {
    const scrollContainer = getScrollContainer();
    scrollPosAnterior = scrollContainer ? scrollContainer.scrollTop : window.scrollY;
    if (scrollContainer) {
        scrollContainer.scrollTo({ top: 0, behavior: 'auto' });
    }

    const lb = document.getElementById('lightbox');
    const videoYT = document.getElementById('lightbox-video-yt');
    const videoNative = document.getElementById('lightbox-video-native');

    //Limpieza previa
    videoNative.style.display = 'none';
    videoNative.pause();
    videoNative.src = '';
    
    document.getElementById('lightbox-img').style.display = 'none';
    document.getElementById('video-container').style.display = 'block';
    videoYT.style.display = 'block';

    const origin = window.location.origin;

    // v=3 y widget_referrer para saltar problemas de configuracion
    videoYT.src = `https://www.youtube-nocookie.com/embed/${videoId}?` + 
                  `autoplay=1&` +
                  `modestbranding=1&` +
                  `rel=0&` +
                  `hl=en&` + //CAMBIAR IDIOMA
                  `enablejsapi=1&` +
                  `origin=${encodeURIComponent(origin)}&` +
                  `widget_referrer=${encodeURIComponent(origin)}`;

    lb.classList.add('open', 'video-mode');
    setScrollState(true)
    document.body.style.overflow = 'hidden';
};






//Arrancar

//Escucho el evento global que emite main-window.js
document.addEventListener('pageReady', (e) => {
    //Si la pÃ¡gina que acaba de cargar es game-detail, arranco la maquinaria
    if (e.detail.pagina === 'game-detail') {
        console.log("ðŸŽ¬ Disparando inicializarDetalle() desde el evento pageReady...");
        
        // impieza de seguridad por si ha quedado rastro del juego anterior
        const uiBackdrop = document.getElementById('ui-backdrop');
        const uiTitle = document.getElementById('ui-title');
        
        if (uiBackdrop) {
            resetBackdropLayers(uiBackdrop);
        }
        
        window.__pageNavigationContext = e.detail.context || null;
        inicializarDetalle();
    }
});
