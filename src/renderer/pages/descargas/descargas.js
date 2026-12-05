// ── DOM refs ──
import { t } from '../../scripts/i18n.js';

const gameNameEl  = document.getElementById('game-name');
const statusPill  = document.getElementById('status-pill');
const sourcesGrid = document.getElementById('sources-grid');
const resultsList = document.getElementById('results-list');
const resultsMeta = document.getElementById('results-meta');
const sourcesMeta = document.getElementById('sources-meta');
const badge       = document.getElementById('results-badge');

// ── Params ──
const params   = new URLSearchParams(window.location.search);
const gameName = (params.get('q') || '').trim();

// ── Tab logic ──
document.querySelectorAll('.ds-tab').forEach(tab => {
    tab.addEventListener('click', () => {
        const target = tab.dataset.tab;
        document.querySelectorAll('.ds-tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.ds-tab-content').forEach(c => c.classList.remove('active'));
        tab.classList.add('active');
        document.querySelector(`.ds-tab-content[data-content="${target}"]`).classList.add('active');
    });
});

// ── Cancel ──
document.getElementById('ds-cancel')?.addEventListener('click', () => {
    if (window.history.length > 1) window.history.back();
    else window.close();
});

// ── Utils ──
function normalizeText(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function matchesGame(title, name) {
    if (!name) return true;
    const normTitle = normalizeText(title);
    const tokens    = normalizeText(name).split(' ').filter(Boolean);

    const normalizeTokenAlias = (token) => {
        if (token === 'volume' || token === 'vol' || token === 'vols') return 'vol';
        return token;
    };

    return tokens.every(token => normTitle.includes(normalizeTokenAlias(token)));
}

function formatDate(value) {
    if (!value) return 'Fecha desconocida';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'Fecha desconocida';
    return date.toLocaleDateString('es-ES', { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatSize(value) {
    if (!value) return 'Tamaño desconocido';
    return value;
}

// ── Render: Source cards ──
function renderSources(sources, matchesMap) {
    if (!sources?.length) {
        sourcesGrid.innerHTML = `<div class="ds-empty">${t('biblioteca.descargas.sin_fuentes')}</div>`;
        sourcesMeta.textContent = '0 activas';
        return;
    }

    sourcesMeta.textContent = `${sources.length} ${sources.length === 1 ? 'activa' : 'activas'}`;

    sourcesGrid.innerHTML = sources.map(source => {
        const count   = matchesMap.get(source.id)?.length ?? 0;
        const hasError = matchesMap.get(source.id) === null;
        const stateClass = hasError ? 'error' : count > 0 ? 'found' : 'active';

        return `
            <div class="ds-source-card ${stateClass}">
                <div class="ds-source-header">
                    <span class="ds-source-name">${source.nombre || 'Fuente sin nombre'}</span>
                    <span class="ds-source-dot"></span>
                </div>
                <span class="ds-source-desc">Datos guardados localmente</span>
                <span class="ds-source-count">${hasError ? 'Error de conexión' : `${count} coincidencias`}</span>
            </div>
        `;
    }).join('');
}

// ── Render: Results ──
function renderResults(sources, matchesMap) {
    resultsList.innerHTML = '';
    let total = 0;

    sources.forEach(source => {
        const matches = matchesMap.get(source.id) || [];
        total += matches.length;

        if (!matches.length) return; // Omitir fuentes sin resultados

        // Cabecera de fuente
        const header = document.createElement('div');
        header.style.cssText = 'margin-bottom:8px; margin-top:16px;';
        header.innerHTML = `
            <span style="font-size:10px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:rgba(255,255,255,0.3)">
                ${source.nombre || 'Fuente'}
            </span>`;
        resultsList.appendChild(header);

        matches.forEach(download => {
            const card = document.createElement('div');
            card.className = 'ds-result-item';
            card.innerHTML = `
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
                    <span class="ds-result-title">${download.title || 'Descarga sin título'}</span>
                    <span class="ds-result-source">${source.nombre || ''}</span>
                </div>
                <div class="ds-result-meta">
                    <span class="ds-result-tag">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                        ${formatSize(download.fileSize)}
                    </span>
                    <span class="ds-result-tag">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                        ${formatDate(download.uploadDate)}
                    </span>
                </div>
                <div class="ds-result-links"></div>
            `;

            const linksWrap = card.querySelector('.ds-result-links');
            (download.uris || []).forEach((uri, index) => {
                const btn = document.createElement('button');
                btn.className    = 'ds-link-btn';
                btn.type         = 'button';
                btn.textContent  = `Enlace ${index + 1}`;
                btn.onclick      = () => window.api.ejecutar('abrirURI', uri);
                linksWrap.appendChild(btn);
            });

            resultsList.appendChild(card);
        });
    });

    // Actualizar badge y meta
    resultsMeta.textContent = total > 0
        ? `${total} resultado${total !== 1 ? 's' : ''} para "${gameName || 'todos'}"`
        : `Sin resultados para "${gameName || 'todos'}"`;

    if (total > 0) {
        badge.textContent     = total;
        badge.style.display   = '';
    }

    if (total === 0) {
        resultsList.innerHTML = `<div class="ds-empty">No se encontraron descargas para este juego.<br>Prueba a buscar con otro nombre.</div>`;
    }
}

// ── Main ──
async function cargarFuentes() {
    gameNameEl.textContent  = gameName || 'Sin juego seleccionado';
    statusPill.textContent  = 'Cargando';
    statusPill.className    = 'ds-status';

    // Skeletons mientras carga
    sourcesGrid.innerHTML = Array(3).fill(`
        <div class="ds-source-card" style="opacity:0.4">
            <div class="ds-source-header">
                <span class="ds-source-name" style="background:rgba(255,255,255,0.1);border-radius:4px;color:transparent">————————</span>
                <span class="ds-source-dot"></span>
            </div>
            <span class="ds-source-desc" style="background:rgba(255,255,255,0.06);border-radius:4px;color:transparent">—————————————</span>
        </div>`
    ).join('');

    const sources = await window.api.ejecutarAsync('biblioteca:getCachedFuentes').catch((error) => {
        statusPill.textContent = 'Error';
        statusPill.classList.add('error');
        sourcesGrid.innerHTML  = '<div class="ds-empty">No se pudieron cargar las fuentes en caché.</div>';
        resultsMeta.textContent = 'Sin datos.';
        sourcesMeta.textContent = '0 activas';
        console.error('Error leyendo fuentes en caché:', error);
        return null;
    });

    if (!Array.isArray(sources)) {
        return;
    }

    const matchesMap = new Map();

    sources.forEach(source => {
        if (!source.cacheAvailable || !Array.isArray(source.downloads)) {
            console.error('No hay una copia local válida para la fuente:', source.nombre || source.id);
            matchesMap.set(source.id, null); // null = error
            return;
        }
        const matches = source.downloads.filter(item => matchesGame(item.title, gameName));
        matchesMap.set(source.id, matches);
    });

    renderSources(sources, matchesMap);
    renderResults(sources, matchesMap);

    const totalResultados = sources.reduce((acc, s) => acc + (matchesMap.get(s.id)?.length || 0), 0);
    statusPill.textContent = totalResultados > 0 ? 'Listo' : 'Sin resultados';
    statusPill.classList.add(totalResultados > 0 ? 'ready' : '');
}

cargarFuentes();

window.api.on('biblioteca:fuentes-updated', () => {
    cargarFuentes().catch((err) => {
        console.error('No se pudo refrescar la vista de descargas:', err);
    });
});

window.api.on('biblioteca:fuentes-cache-updated', () => {
    cargarFuentes().catch((err) => {
        console.error('No se pudo actualizar la vista con la caché nueva:', err);
    });
});
