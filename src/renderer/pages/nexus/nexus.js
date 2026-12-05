import { gamepadManager } from '../../scripts/gamepad.js';
import { cambiarIdioma, obtenerValorPorRuta, t } from '../../scripts/i18n.js';
import { hasStoredIGDBCredentials, queryIGDBDetailed } from '../../scripts/igdb.js';
import { fetchNexusApi } from '../../scripts/nexus-api.js';
import { initRecoNexus } from '../../scripts/reco.js';   // [design] « Recommandé pour toi »

let heroRequestToken = 0;

function escapeJsSingleQuotedString(value) {
    return String(value)
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'");
}

async function consultaIGDBProxy(endpoint, query) {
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
        return await response.json();
    } catch (error) {
        console.error("Error crítico al conectar con el Worker de Cloudflare:", error);
        return null;
    }
}

const consultaIGDB = (endpoint, query) => queryIGDBDetailed(endpoint, query);

function getNexusLanguage() {
    const lang = document.documentElement.lang
        || window.getMainWindowLanguage?.()
        || localStorage.getItem('idioma-preferido')
        || 'en';
    return String(lang).toLowerCase().startsWith('es') ? 'es' : 'en';
}



let originalHomeContent = null;

async function restoreNexusHomeContent() {
    const homeWrapper = document.getElementById('home-content-wrapper');
    if (!homeWrapper || !originalHomeContent) return;
    const hasCoreHomeMarkup = homeWrapper.querySelector('#hero-title') || homeWrapper.querySelector('#genre-games-list');
    if (!hasCoreHomeMarkup) {
        homeWrapper.innerHTML = originalHomeContent;
        try {
            await cambiarIdioma(getNexusLanguage());
        } catch (error) {
            console.error('Error re-aplicando i18n en Nexus:', error);
        }
        if (window.gamepadManager) {
            window.gamepadManager.updateNavigableElements();
        }
    }
}

const NEXUS_FAILURE_ICON = `
<svg class="nexus-error-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M2 7.92647C3.24008 7.13029 4.58126 6.47786 6 5.99271M22 7.92647C19.1151 6.07423 15.683 5 12 5C11.6645 5 11.3311 5.00891 11 5.02652" />
    <path d="M5.17159 11.7046C6.63169 10.86 8.26267 10.2779 9.99998 10.0229M18.8284 11.7046C17.9699 11.2079 17.0522 10.8021 16.0886 10.5001" />
    <path d="M9.07355 15.2544C9.98888 14.9309 10.9739 14.7549 12 14.7549C13.0261 14.7549 14.0111 14.9309 14.9265 15.2544" />
    <path d="M11.9181 19.1465L11.902 19.1304" />
    <path d="M2 2L22 22" />
</svg>`;

function renderNexusFailureState(containerId, source, { compact = false } = {}) {
    const container = document.getElementById(containerId);
    if (!container) return;

    const mode = source === 'personal' ? 'personal' : 'proxy';
    const sizeClass = compact ? 'nexus-error-compact' : 'nexus-error-full';
    container.style.display = 'block';
    container.innerHTML = `
        <style>
            .nexus-error-shell {
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                min-height: ${compact ? '320px' : '65vh'};
                text-align: center;
                padding: 32px 20px;
                gap: 14px;
                color: #f4f7fb !important;
                position: relative;
            }
            .nexus-error-shell, .nexus-error-shell * {
                color: inherit;
            }
            .nexus-error-shell .nexus-error-kicker {
                font-size: ${compact ? '1.05rem' : '1.2rem'};
                letter-spacing: 0.12em;
                text-transform: uppercase;
                color: var(--color-principal, #ff8a00) !important;
                font-weight: 700;
                display: flex;
                align-items: center;
                gap: 10px;
            }
            .nexus-error-shell .nexus-error-icon {
                width: ${compact ? '32px' : '40px'};
                height: ${compact ? '32px' : '40px'};
                flex: 0 0 auto;
                stroke: #ff8a00 !important;
                stroke-width: 2;
                stroke-linecap: round;
                stroke-linejoin: round;
                fill: none;
            }
            .nexus-error-shell .nexus-error-title {
                margin: 0;
                font-size: ${compact ? '1.9rem' : '2.8rem'};
                line-height: 1.05;
                color: #f8fbff !important;
                text-shadow: 0 2px 16px rgba(0, 0, 0, 0.35);
            }
            .nexus-error-shell .nexus-error-body {
                margin: 0;
                max-width: ${compact ? '620px' : '760px'};
                font-size: ${compact ? '1rem' : '1.12rem'};
                line-height: 1.65;
                color: rgba(244, 247, 251, 0.88) !important;
            }
            .nexus-error-shell .nexus-error-hint {
                margin: 0;
                font-size: 0.95rem;
                color: rgba(244, 247, 251, 0.62) !important;
            }
            .nexus-error-shell .nexus-error-button {
                margin-top: 8px;
                appearance: none;
                border: 0;
                border-radius: 999px;
                padding: 14px 26px;
                min-width: 170px;
                background: linear-gradient(135deg, #ff8a00, #ffb347);
                color: #1d1202 !important;
                font-weight: 800;
                letter-spacing: 0.02em;
                box-shadow: 0 12px 30px rgba(255, 138, 0, 0.28);
                cursor: pointer;
                transition: transform 0.18s ease, box-shadow 0.18s ease, filter 0.18s ease;
            }
            .nexus-error-shell .nexus-error-button:hover {
                transform: translateY(-1px);
                filter: brightness(1.03);
                box-shadow: 0 16px 36px rgba(255, 138, 0, 0.35);
            }
            .nexus-error-shell .nexus-error-button:focus-visible {
                outline: 3px solid rgba(255, 138, 0, 0.55);
                outline-offset: 3px;
            }
        </style>
        <div class="${sizeClass}" style="display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:${compact ? '320px' : '65vh'};text-align:center;padding:32px 20px;gap:14px;">
            <div class="nexus-error-shell">
                <div class="nexus-error-kicker">
                    ${NEXUS_FAILURE_ICON}
                    <span>Nexus</span>
                </div>
                <h2 class="nexus-error-title" data-i18n="nexus.error.${mode}.title"></h2>
                <p class="nexus-error-body" data-i18n="nexus.error.${mode}.body"></p>
                <p class="nexus-error-hint" data-i18n="nexus.error.${mode}.hint"></p>
                <button type="button" id="nexus-failure-retry" class="nexus-error-button" data-i18n="nexus.error.retry"></button>
            </div>
        </div>
    `;
    cambiarIdioma((window.getMainWindowLanguage && window.getMainWindowLanguage()) || 'en').catch(() => {});

    const retryButton = container.querySelector('#nexus-failure-retry');
    if (retryButton) {
        retryButton.addEventListener('click', () => {
            inicializarNexus();
        });
    }

    if (containerId === 'home-content-wrapper') {
        const searchWrapper = document.getElementById('search-results-wrapper');
        if (searchWrapper) {
            searchWrapper.style.display = 'none';
        }
    }

    if (window.gamepadManager) {
        window.gamepadManager.updateNavigableElements();
    }
}

function getNexusSectionErrorMessage(source) {
    const lang = getNexusLanguage();
    const mode = source === 'personal' ? 'personal' : 'proxy';

    if (lang === 'es') {
        return mode === 'personal'
            ? 'Tu clave personal no responde ahora mismo.'
            : 'Mi servidor no responde ahora mismo.';
    }

    return mode === 'personal'
        ? 'Your personal key is not responding right now.'
        : 'My server is not responding right now.';
}

function obtenerSteamAppIdDesdeExternalGames(externalGames = []) {
    try {
        const steamEntries = externalGames.filter(e => e.external_game_source === 1 && /^\d+$/.test(e.uid));
        return steamEntries.length > 0 ? steamEntries[0].uid : null;
    } catch (error) {
        return null;
    }
}

function obtenerBotonHeroBiblioteca() {
    const btn = document.getElementById('hero-add-button');
    return btn || null;
}

async function obtenerTraduccionesActuales() {
    const lang = document.documentElement.lang || window.getMainWindowLanguage?.() || localStorage.getItem('idioma-preferido') || 'en';
    const response = await fetch(`../../locales/${lang}.json`);
    return await response.json();
}

async function traducirBotonHeroBiblioteca(label, key) {
    if (!label) return;

    try {
        const traducciones = await obtenerTraduccionesActuales();
        const texto = obtenerValorPorRuta(traducciones, key);
        if (texto) label.textContent = texto;
    } catch (error) {
        console.error('Error aplicando i18n del boton de biblioteca del hero:', error);
    }
}

function setBotonHeroBibliotecaEstado(btn, key, { disabled = false, opacity = '' } = {}) {
    if (!btn) return;
    const label = btn.querySelector('.hero-add-label');
    if (label) label.setAttribute('data-i18n', key);
    btn.disabled = disabled;
    btn.style.opacity = opacity;
    traducirBotonHeroBiblioteca(label, key);
}

function inicializarBotonHeroBiblioteca(juego, requestToken) {
    const btn = obtenerBotonHeroBiblioteca();
    if (!btn) return;

    btn.disabled = true;
    btn.style.opacity = '0.7';

    window.api.ejecutarAsync('biblioteca:getJuegoPorIGDB', juego.id)
        .then(juegoExistente => {
            if (requestToken !== heroRequestToken) return;

            if (juegoExistente) {
                setBotonHeroBibliotecaEstado(btn, 'game-detail.añadido', { disabled: true, opacity: '0.5' });
                btn.onclick = null;
                return;
            }

            setBotonHeroBibliotecaEstado(btn, 'game-detail.añadir', { disabled: false, opacity: '' });

            btn.onclick = async (e) => {
                e?.preventDefault?.();
                e?.stopPropagation?.();

                setBotonHeroBibliotecaEstado(btn, 'game-detail.añadiendo', { disabled: true, opacity: '' });

                try {
                    const steamAppId = obtenerSteamAppIdDesdeExternalGames(juego.external_games || []);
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

                    await window.api.ejecutarAsync('biblioteca:addJuego', juegoParaGuardar);
                    if (requestToken !== heroRequestToken) return;
                    setBotonHeroBibliotecaEstado(btn, 'game-detail.añadido', { disabled: true, opacity: '0.6' });
                } catch (err) {
                    console.error('Error añadiendo juego desde el hero:', err);
                    if (requestToken !== heroRequestToken) return;
                    setBotonHeroBibliotecaEstado(btn, 'game-detail.añadir', { disabled: false, opacity: '' });
                }
            };
        })
        .catch(() => {
            if (requestToken !== heroRequestToken) return;
            setBotonHeroBibliotecaEstado(btn, 'game-detail.añadir', { disabled: false, opacity: '' });
        });
}
// CARGAR SECCIONES DE LA TIENDA
async function inicializarNexus() {
    console.log("Iniciando Nexus...");
    try {
        await restoreNexusHomeContent();
        const homeWrapper = document.getElementById('home-content-wrapper');
        const searchWrapper = document.getElementById('search-results-wrapper');
        if (homeWrapper) homeWrapper.style.display = 'block';
        if (searchWrapper) searchWrapper.style.display = 'none';

        // PREPARAMOS VARIABLES PARA LA MULTICONSULTA
        const hoy = new Date();
        const semilla = hoy.getFullYear() * 10000 + (hoy.getMonth() + 1) * 100 + hoy.getDate();
        const salto = semilla % 40; 
        const haceDosAnos = Math.floor(Date.now() / 1000) - (2 * 365 * 24 * 60 * 60);
        const ahora = Math.floor(Date.now() / 1000);
        const en60Dias = ahora + (60 * 24 * 60 * 60);
        const juegosPorPagina = 12;
        // [design] « Tendance » = sorties des 12 derniers mois les plus suivies (avant : les plus notées de tous les temps, donc toujours GTA V, Witcher 3…)
        const unAnoAtras = ahora - (365 * 24 * 60 * 60);
        window.__nexusChargeLe = Date.now();

        // PONEMOS LOS SKELETONS INMEDIATAMENTE
        const contTendencias = document.getElementById('trending-games');
        if (contTendencias) contTendencias.innerHTML = Array(10).fill('<div class="skeleton-card"></div>').join('');
        
        const contNovedades = document.getElementById('new-releases');
        if (contNovedades) contNovedades.innerHTML = Array(juegosPorPagina).fill('<div class="skeleton-card"></div>').join('');

        // CONSTRUIMOS EL MULTI-QUERY
        const multiQuery = `
            query games "hero" {
                fields name, summary, storyline, cover.url, genres.name, first_release_date,
                       artworks.url, artworks.width, artworks.height, artworks.alpha_channel,
                       screenshots.url, screenshots.width, screenshots.height,
                       external_games.uid, external_games.category, external_games.external_game_source,
                       total_rating, total_rating_count;
                where platforms = (6) & first_release_date > ${haceDosAnos} & total_rating > 80 & total_rating_count > 50 & artworks != null;
                sort popularity desc; limit 5; offset ${salto};
            };

            query games "tendencias" {
                fields name, cover.url, total_rating, first_release_date;
                where cover != null & platforms = (6) & first_release_date > ${unAnoAtras} & first_release_date < ${ahora} & total_rating_count > 3;
                sort total_rating_count desc; limit 20;
            };

            query games "novedades" {
                fields name, cover.url;
                where first_release_date < ${ahora} & cover != null & platforms = (6, 130, 167) & total_rating > 60 & platforms = (6);
                sort first_release_date desc; limit ${juegosPorPagina}; offset 0;
            };

            query games "anticipados" {
                fields id, name, artworks.url, artworks.width, artworks.height, screenshots.url, screenshots.width, screenshots.height, cover.url, first_release_date, hypes, follows, rating_count;
                where first_release_date > ${ahora} & first_release_date <= ${en60Dias} & hypes > 10 & (artworks != null | screenshots != null | cover != null);
                sort hypes desc; limit 4;
            };

            query games "genero_inicial" {
                fields id, name, artworks.url, screenshots.url, total_rating, first_release_date, hypes;
                where genres = (4) & (artworks != null | screenshots != null) & total_rating > 75 & platforms = (6);
                sort hypes desc; limit 10;
            };
        `;

        // EJECUTAMOS LA PETICIÓN MÚLTIPLE
        // [rework] cache local de 6 h : la page s'affiche tout de suite aux visites suivantes (avant : requête IGDB à chaque ouverture)
        const CLE_CACHE = `nexus-accueil-v1-${semilla}-${document.documentElement.lang || ''}`;
        let resultado = null;
        try {
            const c = JSON.parse(localStorage.getItem(CLE_CACHE) || 'null');
            if (c && Date.now() - c.t < 6 * 3600 * 1000 && Array.isArray(c.data)) resultado = { ok: true, data: c.data };
        } catch { /* cache illisible : on refait la requête */ }
        if (!resultado) {
            resultado = await consultaIGDB('multiquery', multiQuery);
            if (resultado?.ok && Array.isArray(resultado.data)) {
                try {
                    Object.keys(localStorage).filter((k) => k.startsWith('nexus-accueil-v1-') && k !== CLE_CACHE).forEach((k) => localStorage.removeItem(k));
                    localStorage.setItem(CLE_CACHE, JSON.stringify({ t: Date.now(), data: resultado.data }));
                } catch { /* stockage plein : sans cache */ }
            }
        }

        if (!resultado.ok) {
            console.error('Error cargando Nexus:', resultado.error);
            renderNexusFailureState('home-content-wrapper', resultado.source, { compact: false });
            const searchWrapper = document.getElementById('search-results-wrapper');
            if (searchWrapper) {
                searchWrapper.style.display = 'none';
                searchWrapper.innerHTML = '';
            }
            return;
        }

        const resultados = resultado.data;

        if (resultados) {
            // Mapeamos los resultados por nombre
            const datos = {};
            resultados.forEach(res => {
                datos[res.name] = res.result;
            });

            // LLAMAMOS A TUS FUNCIONES ORIGINALES PASÁNDOLE LOS DATOS YA DESCARGADOS
            if (datos['hero']) cargarHeroCarrusel(datos['hero']);
            if (datos['tendencias']) cargarTendencias(datos['tendencias']);
            if (datos['novedades']) cargarNovedades(0, datos['novedades']);
            if (datos['anticipados']) cargarAnticipados(datos['anticipados']);
            let generoInicialCargado = false;
            if (datos['genero_inicial']) {
                inicializarEventosGeneros();
                cargarJuegosPorGenero('action', 'Action', datos['genero_inicial']);
                generoInicialCargado = true;
            }
            if (!generoInicialCargado) {
                inicializarEventosGeneros();
                await cargarJuegosPorGenero('action', 'Action');
            }
        } else {
            inicializarEventosGeneros();
            await cargarJuegosPorGenero('action', 'Action');
        }
        // [design] Recommandations : après les données de la page, sans bloquer
        setTimeout(() => initRecoNexus(), 0);
        const defaultGenre = 'action';
        const defaultChip = document.querySelector(`.genre-chip[data-genre="${defaultGenre}"]`);
        if (defaultChip) {
            defaultChip.classList.add('active');
        }

    } catch (e) {
        console.error("Error de autenticación", e);
    }
}







//--**********************--
//--PARTE PARA LA BUSQUEDA--
//--**********************--
let debounceTimer;

const inputBusqueda = document.getElementById('nexus-search');
const btnClear = document.getElementById('btn-clear-search');

// Función para RESETEAR la búsqueda
function resetearBusqueda() {
    const inputBusqueda = document.getElementById('nexus-search');
    const btnClear = document.getElementById('btn-clear-search');
    const homeWrapper = document.getElementById('home-content-wrapper');
    const searchWrapper = document.getElementById('search-results-wrapper');

    // 1. Reset visual
    inputBusqueda.value = '';
    btnClear.style.display = 'none';
    homeWrapper.style.display = 'block';
    searchWrapper.style.display = 'none';
    searchWrapper.innerHTML = '';

    // 2. Notificar al manager importado
    if (gamepadManager) {
        // Limpiamos rastro visual
        document.querySelectorAll('.gamepad-focused').forEach(el => el.classList.remove('gamepad-focused'));

        // Forzamos al manager a re-escanear el DOM (ahora verá el home-content-wrapper)
        gamepadManager.updateNavigableElements();

        // Pequeño delay para que el DOM se asiente
        setTimeout(() => {
            gamepadManager.setFocus(inputBusqueda);
            // Forzamos que el cursor sea visible para que aparezca el borde
            gamepadManager.showGamepadCursor(true);
            console.log("Mando re-activado en Nexus");
        }, 100);
    }
}

inputBusqueda.addEventListener('input', (e) => {
    const query = e.target.value.trim();
    const btnClear = document.getElementById('btn-clear-search');
    const searchIcon = document.querySelector('.search-icon');

    if (query.length > 0) {
        btnClear.style.display = 'flex';
        // La clase CSS se encargará de mover la lupa gracias al selector ~
    } else {
        btnClear.style.display = 'none';
    }
    
    // Actualizar elementos navegables para que el mando "vea" el botón nuevo
    if (window.gamepadManager) window.gamepadManager.updateNavigableElements();

    clearTimeout(debounceTimer);

    if (query.length === 0) {
        resetearBusqueda();
        return;
    }

    if (query.length < 3) return;

    debounceTimer = setTimeout(() => {
        ejecutarBusqueda(query);
    }, 500);
});

btnClear.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    resetearBusqueda();
});


async function ejecutarBusqueda(texto) {
    // 1. Intercambiamos los contenedores
    document.getElementById('home-content-wrapper').style.display = 'none';
    const searchWrapper = document.getElementById('search-results-wrapper');
    searchWrapper.style.display = 'block';
    
    // Mostramos un pequeÃ±o mensaje de carga opcional
    searchWrapper.innerHTML = `
        <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 50vh; width: 100%; gap: 20px;">
            <div class="loader-spinner" style="width: 50px; height: 50px; border: 5px solid #f3f3f3; border-top: 5px solid var(--color-principal, #007bff); border-radius: 50%; animation: spin 1s linear infinite;"></div>
            
            <p style="font-size: 1.8rem; color: #888; font-weight: 300; margin: 0; animation: pulse 1.5s infinite;" data-i18n="nexus.busqueda.buscando">
                Buscando...
            </p>
        </div>

        <style>
            @keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
            @keyframes pulse { 0% { opacity: 0.5; } 50% { opacity: 1; } 100% { opacity: 0.5; } }
        </style>`;
    cambiarIdioma((window.getMainWindowLanguage && window.getMainWindowLanguage()) || 'en').catch((e) => {
        console.error('Error aplicando i18n en bÃƒÂºsqueda:', e);
    });

    const variantes = generarVariantes(texto);
    const esBusquedaGta = /\bgta\b|\bgrand\s+theft\s+auto\b/i.test(texto);

    const condiciones = variantes
        .map(v => `name ~ *"${v}"*`)
        .join(' | ');

    const query = `
        fields name, cover.url, total_rating;
        where platforms = (4, 5, 6, 18, 19, 20, 21, 22, 24, 33, 37, 41, 48, 49, 130, 167, 169, 508)
            & cover != null
            & (${condiciones});
        sort total_rating desc;
        limit 20;
    `;

    try {
        const [resultado, gta6Res] = await Promise.all([
            consultaIGDB('games', query),
            esBusquedaGta
                ? consultaIGDB('games', 'fields name, cover.url, total_rating; where id = 52189 & cover != null; limit 1;').catch(() => null)
                : Promise.resolve(null)
        ]);
        if (!resultado.ok) {
            renderNexusFailureState('search-results-wrapper', resultado.source, { compact: true });
            return;
        }
        let juegos = Array.isArray(resultado.data) ? [...resultado.data] : [];
        const gta6 = gta6Res?.ok && Array.isArray(gta6Res.data) ? gta6Res.data[0] : null;
        if (gta6) {
            juegos = [gta6, ...juegos.filter(j => j.id !== gta6.id)];
        }
        renderizarResultadosBusqueda(juegos);
    } catch (error) {
        console.error("Error en la busqueda:", error);
        renderNexusFailureState('search-results-wrapper', hasStoredIGDBCredentials() ? 'personal' : 'proxy', { compact: true });
    }
}

function normalizar(texto) {
    return texto
        .toLowerCase()
        .replace(/-/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
function generarVariantes(texto) {
    const base = normalizar(texto);
    const extra = [];
    if (/^gta\b/i.test(base)) {
        extra.push(base.replace(/^gta\b/i, 'grand theft auto'));
    }
    return [...new Set([
        base,
        base.replace(/\s/g, ''),
        base.replace(/\s/g, '-'),
        ...extra
    ])];
}

function renderizarResultadosBusqueda(juegos) {
    const searchWrapper = document.getElementById('search-results-wrapper');
    const queryText = document.getElementById('nexus-search').value;

    let html = '';
    
    if (!juegos || juegos.length === 0) {
        html = `
        <div class="content-block" style="display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 60vh; text-align: center;">
            <p style="font-size: 2rem; font-weight: bold; color: #888; margin: 0;" data-i18n="nexus.busqueda.no-resultados"></p>
        </div>`;
    } else {
        html = `
        <div class="content-block">
            <div class="block-header">
                <h2 class="block-title">
                    <span data-i18n="nexus.busqueda.resultados"></span>
                    <span style="color:var(--color-principal)">${queryText}</span>
                </h2>
            </div>
            <div class="search-results-grid">
                ${juegos.map(juego => `
                    <div class="search-game-card focusable" tabindex="0" onclick="abrirDetalleJuego(${juego.id})">
                        <img src="https:${juego.cover.url.replace('t_thumb', 't_cover_big')}" onload="this.classList.add('loaded')">
                        <div class="search-card-info">
                            <div class="search-card-name">${juego.name}</div>
                        </div>
                    </div>
                `).join('')}
            </div>
        </div>`;
    }

    searchWrapper.innerHTML = html;
    cambiarIdioma((window.getMainWindowLanguage && window.getMainWindowLanguage()) || 'en').catch((e) => {
        console.error('Error aplicando i18n en resultados:', e);
    });

    // Hacemos scroll arriba para ver los resultados
    const mainFrame = document.querySelector('.nexus-main');
    if (mainFrame) mainFrame.scrollTo({ top: 0, behavior: 'smooth' });

    // Notificamos al Gamepad que el mapa de botones ha cambiado
    if (window.gamepadManager) {
        window.gamepadManager.updateNavigableElements();

        // Opcional: Si quieres que el foco salte automáticamente del buscador al primer juego
        setTimeout(() => {
            const primerJuego = searchWrapper.querySelector('.search-game-card');
            if (primerJuego) {
                window.gamepadManager.setFocus(primerJuego);
            }
        }, 100);
    }
}

// ==================== TECLADO VIRTUAL PROPIO ====================

window.keyboardOpen = false;

function getVkTargetInput() {
    const targetId = String(window.__vkTargetInputId || '').trim();
    if (targetId) {
        const input = document.getElementById(targetId);
        if (input) return input;
    }
    return document.getElementById('nexus-search');
}

function aplicarTeclaVirtual(tipo, valor) {
    const input = getVkTargetInput();
    if (!input) return;

    let texto = input.value || '';

    if (tipo === 'char') {
        texto += valor;
    } else if (tipo === 'space') {
        texto += ' ';
    } else if (tipo === 'backspace') {
        texto = texto.slice(0, -1);
    } else if (tipo === 'enter') {
        // Enter: simplemente cerramos el teclado.
        window.cerrarTecladoVirtual();
        return;
    }

    input.value = texto;
    // Disparamos el mismo evento que el teclado físico para reutilizar la lógica de búsqueda
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

function construirTecladoVirtual() {
    let contenedor = document.getElementById('vk-keys');
    if (!contenedor || contenedor.dataset.built === '1') return;

    // 1. NÃºmeros arriba
    // 2. Letras QWERTY (10 teclas por fila para que cuadren con los nÃºmeros)
    // 3. Fila inferior con las acciones grandes
    const filas = [
        ['1','2','3','4','5','6','7','8','9','0'],
        ['q','w','e','r','t','y','u','i','o','p'],
        ['a','s','d','f','g','h','j','k','l','ñ'],
        ['z','x','c','v','b','n','m',',','.','-'],
        ['{bksp}', '{space}', '{enter}'] // Las 3 acciones en la base
    ];

    filas.forEach(fila => {
        const rowEl = document.createElement('div');
        rowEl.className = 'vk-row';

        fila.forEach(key => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'vk-key';

            if (key === '{space}') {
                btn.classList.add('vk-key-space');
                btn.dataset.action = 'space';
                //Icono de espacio
                btn.innerHTML = `<svg width="40" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M 32 9 v 3 H 6 V 9"/></svg>`;
            } else if (key === '{bksp}') {
                btn.classList.add('vk-key-wide'); 
                btn.dataset.action = 'backspace';
                //Icono de retroceso/borrar
                btn.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"/><line x1="18" y1="9" x2="12" y2="15"/><line x1="12" y1="9" x2="18" y2="15"/></svg>`;
            } else if (key === '{enter}') {
                btn.classList.add('vk-key-wide');
                btn.dataset.action = 'enter';
                //Icono de Enter / Lupa de búsqueda
                btn.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`;
            } else {
                btn.textContent = key.toUpperCase();
                btn.dataset.key = key;
            }

            btn.onclick = () => {
                if (btn.dataset.key) aplicarTeclaVirtual('char', btn.dataset.key);
                else aplicarTeclaVirtual(btn.dataset.action);
            };

            rowEl.appendChild(btn);
        });
        contenedor.appendChild(rowEl);
    });
    contenedor.dataset.built = '1';
}

window.abrirTecladoVirtual = function(targetInputId = null) {
    console.log('⌨️ abrirTecladoVirtual llamado');
    if (targetInputId) {
        window.__vkTargetInputId = targetInputId;
    }
    
    // Buscar el overlay en el documento actual primero
    let overlay = document.getElementById('virtual-keyboard-overlay');
    
    // Si no existe, crearlo en el body principal (fuera del page-container)
    if (!overlay) {
        console.log('⌨️ Overlay no encontrado, creándolo en el body principal...');
        const mainBody = document.body; // El body del documento principal
        
        overlay = document.createElement('div');
        overlay.id = 'virtual-keyboard-overlay';
        overlay.className = 'vk-overlay';
        overlay.style.display = 'none';
        
        const container = document.createElement('div');
        container.className = 'vk-container';
        
        const keysContainer = document.createElement('div');
        keysContainer.id = 'vk-keys';
        keysContainer.className = 'vk-keys';
        
        container.appendChild(keysContainer);
        overlay.appendChild(container);
        mainBody.appendChild(overlay);
        
        console.log('⌨️ Overlay creado en el body principal');
    }
    
    const input = getVkTargetInput();
    
    console.log('⌨️ Overlay encontrado:', !!overlay);
    console.log('⌨️ Input encontrado:', !!input);
    
    if (!overlay) {
        console.error('❌ No se pudo crear el overlay del teclado virtual');
        return;
    }
    
    if (!input) {
        console.error('❌ No se encontró el input de búsqueda');
        return;
    }

    // Asegurarnos de que el overlay esté en el body principal
    const mainBody = document.body;
    if (overlay.parentElement !== mainBody) {
        console.log('⌨️ Moviendo overlay al body principal...');
        mainBody.appendChild(overlay);
    }

    construirTecladoVirtual();

    if (window.controllerLayout) window.controllerLayout._applyToDOM();

    // Mostrar el overlay ANTES de cambiar el estado
    overlay.style.display = 'flex';
    window.keyboardOpen = true;

    overlay.dataset.justOpened = 'true';
    
    console.log('⌨️ Teclado abierto, keyboardOpen:', window.keyboardOpen);
    console.log('⌨️ Display del overlay:', overlay.style.display);
    console.log('⌨️ Overlay parent:', overlay.parentElement?.tagName);

    // Seleccionamos la primera tecla para el mando (con delay para evitar clicks accidentales)
    setTimeout(() => {
        const keys = Array.from(overlay.querySelectorAll('.vk-key'));
        console.log('⌨️ Teclas encontradas:', keys.length);
        if (keys.length > 0) {
            keys.forEach(k => k.classList.remove('vk-key-active'));
            keys[0].classList.add('vk-key-active');
            console.log('⌨️ Primera tecla activada:', keys[0].textContent);
            
            // Marcar que el teclado acaba de abrirse para prevenir clicks accidentales
            overlay.dataset.justOpened = 'true';
            setTimeout(() => {
                overlay.dataset.justOpened = 'false';
            }, 300); // 300ms de protección contra clicks accidentales
        } else {
            console.error('❌ No se encontraron teclas en el teclado');
        }
    }, 100);
};

window.cerrarTecladoVirtual = function() {
    const overlay = document.getElementById('virtual-keyboard-overlay');
    if (!overlay) return;

    window.lastClosedTime = Date.now(); // 👈 PRIMERO esto
    window.keyboardOpen = false;
    overlay.style.display = 'none';
    getVkTargetInput()?.blur(); 
};

// Enter con teclado físico: ejecuta la búsqueda inmediatamente (sin abrir teclado virtual)
if (inputBusqueda) {
    inputBusqueda.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
            ev.preventDefault();
            const query = ev.target.value.trim();
            if (query.length >= 3) {
                ejecutarBusqueda(query);
            }
        }
    });
}





//--********************************--
//--PARTE PARA LOS JUEGOS DESTACADOS--
//--********************************--

async function cargarHeroCarrusel(juegos) {
    try {
        if (juegos && juegos.length > 0) {
            let indiceActual = 0;

            // Función interna para traducir textos al vuelo
            const traducirTexto = async (texto) => {
                if (!texto) return "";
                try {
                    // DETECTO EL IDIOMA DEL INDEX.HTML
                    const lang = document.documentElement.lang;
                    if (lang.startsWith('en')) {
                        return texto;
                    }
                    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=${lang}&dt=t&q=${encodeURI(texto)}`;
                    const res = await fetch(url);
                    const data = await res.json();
                    return data[0].map(item => item[0]).join("");
                } catch (e) {
                    return texto; // SI FALLA DEVUELVO EL TEXTO ORIGINAL
                }
            };

            const actualizarHero = async (index) => {
                const requestToken = ++heroRequestToken;
                const juego = juegos[index];
                const bgLayer = document.getElementById('hero-bg-image');
                inicializarBotonHeroBiblioteca(juego, requestToken);
                
                // BUSCO EL KEY ART
                const keyArt = juego.artworks.find(img => 
                    img.width > img.height && img.alpha_channel !== true
                ) || juego.screenshots?.[0] || juego.artworks[0];

                const imgUrl = `https:${keyArt.url.replace('t_thumb', 't_1080p')}`;

                // TRADUZCO EL TEXTO MIENTRAS SE CARGA LA IMAGEN
                const textoOriginal = juego.storyline || juego.summary || "Explora este título en Nexus.";
                const textoTraducido = await traducirTexto(textoOriginal);

                // CREO LA PRECARGA
                const imgLoader = new Image();
                imgLoader.src = imgUrl;

                // BAJO LA OPACIDAD DE LA IMAGEN
                if (bgLayer) bgLayer.style.opacity = '0';

                // SOLO CUANDO ESTA DESCARGADA, MUESTRO LA IMAGEN
                imgLoader.onload = () => {
                    if (requestToken !== heroRequestToken) return;
                    // UN PEQUEÑO RETRASO
                    setTimeout(() => {
                        if (requestToken !== heroRequestToken) return;
                        if (bgLayer) {
                            bgLayer.style.backgroundImage = `url(${imgUrl})`;
                            bgLayer.style.opacity = '1';
                        }
                        
                        // ACTUALIZAR LOS TEXTOS CUANDO LA IMAGEN ESTA LISTA
                        document.getElementById('hero-title').innerText = juego.name;
                        document.getElementById('hero-desc').innerText = textoTraducido;
                        document.getElementById('hero-main-button').onclick = () => abrirDetalleJuego(juego.id);
                        
                        // ACTUALIZAR LOS DOTS
                        const dots = document.querySelectorAll('.hero-carousel-dots .dot');
                        dots.forEach((dot, i) => {
                            dot.classList.toggle('active', i === index);
                        });
                    }, 300); 
                };
            };

            actualizarHero(0);

            // INTERVALO DE TIEMPO AUTOMATICO
            //[design] Un seul minuteur (l'ancien n'était jamais arrêté en quittant la page),
            //remis à zéro quand on choisit une diapositive.
            const programarRotacion = () => {
                clearInterval(window.__nexusHeroTimer);
                window.__nexusHeroTimer = setInterval(() => {
                    if (!document.getElementById('hero-bg-image')) { clearInterval(window.__nexusHeroTimer); return; }
                    indiceActual = (indiceActual + 1) % juegos.length;
                    actualizarHero(indiceActual);
                }, 7000);
            };
            programarRotacion();

            //[design] Points cliquables : un par jeu mis en avant.
            const puntos = document.getElementById('hero-pagination-dots');
            if (puntos) {
                puntos.innerHTML = juegos.map((j, i) => `<button type="button" class="dot${i === 0 ? ' active' : ''}" data-index="${i}" tabindex="-1" aria-label="${String(j.name || '').replace(/"/g, '&quot;')}"></button>`).join('');
                puntos.onclick = (e) => {
                    const dot = e.target.closest('.dot');
                    const i = Number(dot?.dataset.index);
                    if (!dot || !Number.isInteger(i) || i === indiceActual) return;
                    indiceActual = i;
                    puntos.querySelectorAll('.dot').forEach((d, k) => d.classList.toggle('active', k === i));
                    actualizarHero(i);
                    programarRotacion();
                };
            }
            
        }
    } catch (error) {
        console.error("Error en el Hero:", error);
    }
}


//--*************************--
//--PARTE PARA LAS TENDENCIAS--
//--*************************--

async function cargarTendencias(games) {
    const contenedor = document.getElementById('trending-games');
    if (!contenedor || !games) return;

    contenedor.innerHTML = games.map(juego => {
        const coverUrl = juego.cover.url.replace('t_thumb', 't_cover_big');
        const rating = Math.round(juego.total_rating) || 'N/A';

        return `
            <div class="game-card-portrait focusable" tabindex="0" data-gamepad-focus
                data-game-id="${juego.id}" onclick="abrirDetalleJuego(${juego.id})">
                <img src="https:${coverUrl}" alt="${juego.name}" onload="this.classList.add('loaded')">
                <div class="game-card-overlay">
                    <h3 class="game-card-title">${juego.name}</h3>
                    <div class="game-card-rating">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/>
                        </svg>
                        <span>${rating}%</span>
                    </div>
                </div>
            </div>
        `;
    }).join('');
}


//--************************--
//--PARTE PARA LAS NOVEDADES--
//--************************--
let paginaActualNovedades = 0;
const juegosPorPagina = 12;

// Adaptada para aceptar juegos pre-cargados o buscarlos si navegas por páginas
async function cargarNovedades(pagina = 0, juegosPrecargados = null) {
    const contenedor = document.getElementById('new-releases');
    const btnPrev = document.getElementById('btn-prev');
    const btnNext = document.getElementById('btn-next');
    const labelPagina = document.querySelector('.page-current');

    if (!contenedor) return;

    // BLOQUEO LOS CLICKS PARA QUE NO HAYA BUGS SI HACEN CLICK MUY RAPIDO
    btnPrev.disabled = true;
    btnNext.disabled = true;

    let games = juegosPrecargados;

    // Si NO hay juegos precargados (porque estamos usando las flechas de paginación), consultamos a la API
    if (!games) {
        contenedor.innerHTML = Array(juegosPorPagina).fill('<div class="skeleton-card"></div>').join('');
        const offset = pagina * juegosPorPagina;
        const query = `
            fields name, cover.url;
            where first_release_date < ${Math.floor(Date.now() / 1000)} 
            & cover != null 
            & platforms = (6, 130, 167) 
            & total_rating > 60
            & platforms = (6);
            
            sort first_release_date desc;
            limit ${juegosPorPagina};
            offset ${offset};
        `;

        try {
            const resultado = await consultaIGDB('games', query);
            if (!resultado.ok) {
                console.error("Error cargando novedades:", resultado.error);
                contenedor.innerHTML = `<p class='error-msg'>${getNexusSectionErrorMessage(resultado.source)}</p>`;
                return;
            }
            games = resultado.data;
        } catch (e) {
            console.error("Error cargando novedades:", e);
            contenedor.innerHTML = `<p>${t('comun.errorCarga')}</p>`;
        }
    }

    // PINTAR LOS JUEGOS
    if (games) {
        contenedor.innerHTML = games.map(juego => {
            const imgUrl = `https:${juego.cover.url.replace('t_thumb', 't_cover_big')}`;
            return `
                <div class="game-card-portrait focusable" tabindex="0" data-gamepad-focus
                    data-game-id="${juego.id}" onclick="abrirDetalleJuego(${juego.id})">
                    <img src="${imgUrl}" alt="${juego.name}" onload="this.classList.add('loaded')">
                    <div class="game-card-overlay">
                        <h3 class="game-card-title">${juego.name}</h3>
                    </div>
                </div>
            `;
        }).join('');

        paginaActualNovedades = pagina;
        if(labelPagina) labelPagina.innerText = pagina + 1;

        if (window.gamepadManager) window.gamepadManager.updateNavigableElements();
    }

    // REACTIVO LOS CONTROLES
    btnPrev.disabled = false;
    btnNext.disabled = false;
}

document.getElementById('btn-prev').addEventListener('click', () => {
    if (paginaActualNovedades > 0) {
        cargarNovedades(paginaActualNovedades - 1);
    }
});

document.getElementById('btn-next').addEventListener('click', () => {
    if (paginaActualNovedades < 4) { // Límite de 5 páginas (0 a 4)
        cargarNovedades(paginaActualNovedades + 1);
    }
});


//--************************--
//--PARTE PARA MAS ESPERADOS--
//--************************--
// Variable para limpiar el intervalo cuando salgo de la página
let anticipatedInterval = null;

async function cargarAnticipados(juegos) {
    const contenedor = document.getElementById('most-anticipated');
    if (!contenedor || !juegos) return;

    console.log("Juegos anticipados:", juegos);
    contenedor.innerHTML = juegos.map(juego => {
        // LÓGICA DE SELECCIÓN DE IMAGEN:
        // Busco un artwork que sea ancho (para evitar logos verticales/cuadrados)
        const mejorImagen = elegirArtworkHeader(juego);
        if (!mejorImagen) return ''; // Saltamos si no hay nada

        const imgUrl = `https:${mejorImagen.url.replace('t_thumb', 't_720p')}`;
        
        return `
            <div class="game-card-artwork focusable" tabindex="0" data-gamepad-focus data-game-id="${juego.id}" onclick="abrirDetalleJuego(${juego.id})">
                <img src="${imgUrl}" alt="${juego.name}" class="artwork-img" onload="this.classList.add('loaded')">
                <div class="artwork-gradient"></div>
                
                <div class="anticipated-info">
                    <h3 class="anticipated-title">${juego.name}</h3>
                    <div class="countdown-always-visible" id="timer-${juego.id}">
                        <div class="countdown-unit"><span class="unit-value">00</span><span class="unit-label">d</span></div>
                        <div class="countdown-unit"><span class="unit-value">00</span><span class="unit-label">h</span></div>
                        <div class="countdown-unit"><span class="unit-value">00</span><span class="unit-label">m</span></div>
                        <div class="countdown-unit"><span class="unit-value">00</span><span class="unit-label">s</span></div>
                    </div>
                </div>
            </div>
        `;
    }).join('');

    iniciarContadores(juegos);
}

function iniciarContadores(juegos) {
    if (anticipatedInterval) clearInterval(anticipatedInterval);

    anticipatedInterval = setInterval(() => {
        const ahora = Math.floor(Date.now() / 1000);

        juegos.forEach(juego => {
            const diff = juego.first_release_date - ahora;
            const container = document.getElementById(`timer-${juego.id}`);
            if (!container || diff <= 0) return;

            const d = Math.floor(diff / (24 * 3600));
            const h = Math.floor((diff % (24 * 3600)) / 3600);
            const m = Math.floor((diff % 3600) / 60);
            const s = diff % 60;

            const values = container.querySelectorAll('.unit-value');
            if(values.length === 4) {
                values[0].innerText = d.toString().padStart(2, '0');
                values[1].innerText = h.toString().padStart(2, '0');
                values[2].innerText = m.toString().padStart(2, '0');
                values[3].innerText = s.toString().padStart(2, '0');
            }
        });
    }, 1000);
}

function elegirArtworkHeader(juego) {
    // SOLO IMAGENES GRANDES HORIZONTALES
    const esHeader = (img) => img.width >= 1600 && img.width / img.height >= 1.7;

    return (
        juego.artworks?.find(esHeader) ||     
        juego.artworks?.find(img => img.width > img.height) ||
        juego.screenshots?.[0] ||
        juego.cover ||      
        null
    );
}


//--**********************--
//--PARTE PARA MAS GENEROS--
//--**********************--
const GENRE_MAP = {
    'action': 4,
    'rpg': 12,
    'shooter': 5,
    'adventure': 31,
    'strategy': 15,
    'indie': 32,
    'sports': 14,
    'racing': 10
};

// Caché para no repetir llamadas entre géneros
const cacheAppIds = new Map();

function esSteamAppId(uid) {
    return /^\d+$/.test(uid) && parseInt(uid) >= 10000 && parseInt(uid) <= 3000000;
}

async function obtenerSteamAppId(igdbGameId) {
    if (cacheAppIds.has(igdbGameId)) return cacheAppIds.get(igdbGameId);

    const query = `
        fields uid;
        where game = ${igdbGameId};
        limit 20;
    `;
    try {
        const result = await consultaIGDB('external_games', query);
        if (!result.ok) {
            console.error(`[IGDB] Error obteniendo AppID:`, result.error);
            return null;
        }
        const steamEntry = result.data?.find(e => esSteamAppId(e.uid));
        const appId = steamEntry?.uid || null;
        cacheAppIds.set(igdbGameId, appId);
        return appId;
    } catch (e) {
        console.error(`[IGDB] ❌ Error obteniendo AppID:`, e);
        return null;
    }
}

async function verificarImagenSteam(steamAppId) {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload  = () => resolve(`https://cdn.akamai.steamstatic.com/steam/apps/${steamAppId}/header.jpg`);
        img.onerror = () => resolve(null);
        img.src = `https://cdn.akamai.steamstatic.com/steam/apps/${steamAppId}/header.jpg`;
    });
}

// Añadimos el parámetro juegosPrecargados (por defecto null)
async function cargarJuegosPorGenero(genreKey, genreName, juegosPrecargados = null) {
    const resultsSection = document.getElementById('genre-results');
    const listado = document.getElementById('genre-games-list');

    const genreId = GENRE_MAP[genreKey];
    if (!genreId) return;
    if (!resultsSection || !listado) {
        console.warn(`cargarJuegosPorGenero: DOM elements not found for genre ${genreKey}`);
        return;
    }

    // 1. Limpieza y preparación visual
    listado.scrollTo({ left: 0 });
    resultsSection.style.display = 'block';

    let games = juegosPrecargados;

    // 2. Si NO tenemos juegos ya descargados, los pedimos a IGDB
    if (!games) {
        // Ponemos esqueletos solo si vamos a hacer una carga nueva
        listado.innerHTML = Array(5).fill('<div class="skeleton-banner"></div>').join('');
        
        const query = `
            fields id, name, artworks.url, screenshots.url, total_rating,
                   first_release_date, hypes;
            where genres = (${genreId})
                & (artworks != null | screenshots != null)
                & total_rating > 75
                & total_rating_count > 20
                & platforms = (6)
                & first_release_date > ${Math.floor(Date.now() / 1000) - (60 * 60 * 24 * 365 * 4)};
            sort hypes desc;
            limit 10;
        `;

        try {
            const resultado = await consultaIGDB('games', query);
            if (!resultado.ok) {
                console.error("Error cargando géneros:", resultado.error);
                listado.innerHTML = `<p class='error-msg'>${getNexusSectionErrorMessage(resultado.source)}</p>`;
                return;
            }
            games = resultado.data;
        } catch (e) {
            console.error("Error cargando géneros:", e);
            listado.innerHTML = `<p class='error-msg'>${t('nexus.errorBaseDatos')}</p>`;
            return;
        }
    }

    // 3. Procesar resultados (Sea de donde sea que vengan los datos)
    if (!games || games.length === 0) {
        listado.innerHTML = "<p class='error-msg'>No se encontraron juegos para este género.</p>";
        return;
    }

    try {
        // Lógica de imágenes (Steam + IGDB Fallback)
        const juegosConImagenes = await Promise.all(
            games.map(async (juego) => {
                let imgUrl = null;

                const steamAppId = await obtenerSteamAppId(juego.id);
                if (steamAppId) {
                    imgUrl = await verificarImagenSteam(steamAppId);
                }

                if (!imgUrl) {
                    const obj = juego.artworks?.[0] || juego.screenshots?.[0];
                    imgUrl = obj
                        ? `https:${obj.url.replace('t_thumb', 't_720p')}`
                        : 'assets/no-image-horizontal.jpg';
                }

                return { ...juego, imgUrl };
            })
        );

        // 4. Renderizado final
        listado.innerHTML = juegosConImagenes.map(juego => `
            <div class="game-card-banner focusable" tabindex="0" data-gamepad-focus 
                data-game-id="${juego.id}" onclick="abrirDetalleJuego(${juego.id})">
                <img src="${juego.imgUrl}" alt="${juego.name}" onload="this.classList.add('loaded')">
                <div class="banner-overlay">
                    <h3 class="banner-title">${juego.name}</h3>
                </div>
            </div>
        `).join('');

        if (window.gamepadManager) {
            window.gamepadManager.updateNavigableElements();
        }

    } catch (e) {
        console.error("Error procesando imágenes de género:", e);
    }
}

// Configurar los clicks en los chips
function inicializarEventosGeneros() {
    const chips = document.querySelectorAll('.genre-chip');

    chips.forEach(chip => {
        chip.addEventListener('click', async () => {

            // Quitar active a todos
            chips.forEach(c => c.classList.remove('active'));

            // Activar solo el clicado
            chip.classList.add('active');

            const genreKey = chip.getAttribute('data-genre');
            const genreName = chip.querySelector('.genre-label').innerText;

            await cargarJuegosPorGenero(genreKey, genreName);
        });
    });
}


window.scrollGeneros = function(direction) {
    const contenedor = document.getElementById('genre-games-list');
    const btnPrev = document.getElementById('scroll-prev');
    const btnNext = document.getElementById('scroll-next');
    if (!contenedor) return;
    
    const scrollAmount = 800;
    contenedor.scrollBy({
        left: direction * scrollAmount,
        behavior: 'smooth'
    });
};

// Lógica para ocultar/mostrar flechas según la posición del scroll
const genreGamesList = document.getElementById('genre-games-list');
if (genreGamesList) {
    genreGamesList.addEventListener('scroll', function() {
        const contenedor = this;
        const btnPrev = document.getElementById('scroll-prev');
        const btnNext = document.getElementById('scroll-next');

        if(btnPrev) btnPrev.style.display = contenedor.scrollLeft > 10 ? 'flex' : 'none';

        const maxScroll = contenedor.scrollWidth - contenedor.clientWidth;
        if(btnNext) btnNext.style.display = contenedor.scrollLeft >= maxScroll - 10 ? 'none' : 'flex';
    });
}


//--************************--
//--PARTE PARA LA NAVEGACION--
//--************************--
function abrirDetalleJuego(gameId) {
    console.log("Abriendo detalle para juego ID:", gameId);
    window.__pendingGameDetailId = String(gameId);

    if (window.navigateTo) {
        window.navigateTo('../pages/game-detail/game-detail.html', 'game-detail', { gameId: String(gameId) });
    }
}

window.abrirDetalleJuego = abrirDetalleJuego;

function renderizarFila(juegos, elementId) {
    const container = document.getElementById(elementId);
    if (!container) return;

    container.innerHTML = juegos.map(juego => {
        const img = juego.cover.url.replace('t_thumb', 't_720p').replace('//', 'https://');
        return `
            <div class="game-card focusable" tabindex="0">
                <img src="${img}" alt="${juego.name}" loading="lazy">
                <div class="card-info">
                    <h4>${juego.name}</h4>
                </div>
            </div>
        `;
    }).join('');
}

// Guardamos el HTML original del home para poder restaurarlo después de un error.
originalHomeContent = document.getElementById('home-content-wrapper')?.innerHTML || null;

// Arrancar todo
inicializarNexus();

// [design] Actualisation : en revenant sur Nexus après 20 minutes, les sélections sont rechargées.
document.addEventListener('pageReady', (e) => {
    if (e.detail?.pagina !== 'nexus') return;
    if (window.__nexusChargeLe && Date.now() - window.__nexusChargeLe > 20 * 60 * 1000) inicializarNexus();
});


