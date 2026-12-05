/**
 * IMPORTACIÓN — Steam / Epic Games / GOG  ([design], página nueva)
 * Toda la lectura de los stores ocurre en el proceso principal (store-import-ipc.js),
 * por trozos y de forma asíncrona: esta página solo muestra el estado y el progreso.
 */
import { t } from '../../scripts/i18n.js';

const STORES = ['steam', 'epic', 'gog'];
let estado = null;
let escaneando = false;
const progreso = {};

const $ = (id) => document.getElementById(id);
const fmt = (key, vars = {}) => String(t(key)).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
const nombreStore = (s) => t(`importacion.stores.${s}`);
const lang = () => document.documentElement.lang || 'en';

function escapeHtml(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatDuracion(ms) {
    const s = Math.max(0, Number(ms) || 0) / 1000;
    try { return new Intl.NumberFormat(lang(), { style: 'unit', unit: 'second', unitDisplay: 'short', maximumFractionDigits: 1 }).format(s); }
    catch { return `${s.toFixed(1)} s`; }
}

function formatFecha(ms) {
    try { return new Date(ms).toLocaleString(lang(), { dateStyle: 'medium', timeStyle: 'short' }); }
    catch { return new Date(ms).toLocaleString(); }
}

function setI18n(el, key, vars) {
    if (!el) return;
    if (vars) el.removeAttribute('data-i18n');
    else el.setAttribute('data-i18n', key);
    el.textContent = vars ? fmt(key, vars) : t(key);
}

// ─── Rendu ───────────────────────────────────────────────────────────────────
function textoEstadoStore(s) {
    if (escaneando && progreso[s]) return { key: 'importacion.estado.en-curso', vars: progreso[s], tono: 'curso' };
    if (!estado?.ajustes?.[s]) return { key: 'importacion.estado.desactivado', tono: 'off' };
    const inf = estado?.ultimoEscaneo?.informes?.[s];
    if (!inf) return { key: 'importacion.estado.no-escaneado', tono: 'neutro' };
    if (inf.estado === 'introuvable') return { key: 'importacion.estado.introuvable', tono: 'aviso' };
    if (inf.estado === 'erreur') return { key: 'importacion.estado.erreur', tono: 'error' };
    const c = estado.porStore?.[s] || { instalados: 0, ausentes: 0 };
    return { key: 'importacion.estado.ok', vars: c, tono: 'ok' };
}

function render() {
    if (!estado) return;
    const activos = STORES.filter((s) => estado.ajustes[s]);

    for (const s of STORES) {
        const card = document.querySelector(`.imp-store[data-store="${s}"]`);
        const sw = $(`imp-switch-${s}`);
        const on = Boolean(estado.ajustes[s]);
        card?.classList.toggle('is-on', on);
        if (sw) {
            sw.setAttribute('aria-checked', on ? 'true' : 'false');
            sw.disabled = escaneando;
            setI18n(sw.querySelector('.imp-switch-label'), on ? 'importacion.interruptor.activado' : 'importacion.interruptor.desactivado');
        }
        const st = textoEstadoStore(s);
        const statusEl = $(`imp-status-${s}`);
        if (statusEl) {
            statusEl.dataset.tono = st.tono;
            setI18n(statusEl, st.key, st.vars);
        }
        const bar = $(`imp-bar-${s}`);
        if (bar) {
            const p = progreso[s];
            bar.hidden = !(escaneando && p);
            if (p) bar.style.setProperty('--imp-progress', String(p.total ? p.hechos / p.total : 1));
        }
    }

    const scanBtn = $('imp-scan-btn');
    if (scanBtn) {
        scanBtn.disabled = escaneando || activos.length === 0;
        scanBtn.setAttribute('aria-busy', escaneando ? 'true' : 'false');
        setI18n(scanBtn.querySelector('span'), escaneando ? 'importacion.escaneando' : 'importacion.escanear');
    }
    $('imp-empty').hidden = activos.length > 0;
    renderInforme();
    window.gamepadManager?.updateNavigableElements?.();
}

function renderInforme() {
    const box = $('imp-report');
    const ult = estado?.ultimoEscaneo;
    const informes = ult?.informes || {};
    const stores = STORES.filter((s) => informes[s]);
    if (!ult || !stores.length || escaneando) { box.hidden = true; return; }
    box.hidden = false;
    $('imp-report-date').textContent = fmt('importacion.informe.fecha', { fecha: formatFecha(ult.en), duracion: formatDuracion(ult.duracionMs) });

    $('imp-report-list').innerHTML = stores.map((s) => {
        const inf = informes[s];
        const store = nombreStore(s);
        const lineas = [];
        if (inf.estado === 'introuvable') lineas.push({ tono: 'aviso', texto: fmt('importacion.informe.introuvable', { store }) });
        else if (inf.estado === 'erreur') lineas.push({ tono: 'error', texto: fmt('importacion.informe.erreur', { detalle: inf.detalle || '—' }) });
        for (const a of inf.avertissements || []) {
            const key = a.code === 'dossier_absent' ? 'importacion.informe.aviso-dossier' : 'importacion.informe.aviso-fichier';
            lineas.push({ tono: 'aviso', texto: fmt(key, { ruta: a.ruta }) });
        }
        if (inf.estado === 'ok' && !inf.encontrados && !inf.ausentes) lineas.push({ tono: 'neutro', texto: t('importacion.informe.ninguno') });

        const chips = (inf.estado === 'erreur' || inf.estado === 'introuvable') ? [] : [
            ['encontrados', inf.encontrados, 'ok'],
            ['nuevos', inf.nuevos, 'info'],
            ['recuperados', inf.recuperados, 'info'],
            ['ausentes', inf.ausentes, 'aviso']
        ].filter(([k, n]) => k === 'encontrados' || n > 0);

        return `
            <article class="imp-report-item focusable" tabindex="0" data-store="${s}" data-estado="${escapeHtml(inf.estado)}">
                <h3 class="imp-report-store"><span class="imp-store-mark" aria-hidden="true"></span>${escapeHtml(store)}</h3>
                <div class="imp-report-chips">
                    ${chips.map(([k, n, tono]) => `<span class="imp-chip" data-tono="${tono}">${escapeHtml(fmt(`importacion.informe.${k}`, { n }))}</span>`).join('')}
                </div>
                ${lineas.map((l) => `<p class="imp-report-line" data-tono="${l.tono}">${escapeHtml(l.texto)}</p>`).join('')}
            </article>`;
    }).join('');
}

function renderProgresoVivo(d) {
    const live = $('imp-live');
    if (!live) return;
    if (!escaneando) { live.textContent = ''; return; }
    if (d && d.fase === 'store-fin' && !progreso[d.store]) return; // store introuvable : pas de compteur
    if (d && d.store && progreso[d.store]) {
        live.textContent = fmt('importacion.progreso', { store: nombreStore(d.store), ...progreso[d.store] });
    } else {
        live.textContent = t('importacion.progreso-inicio');
    }
}

// ─── Acciones ────────────────────────────────────────────────────────────────
async function cargarEstado() {
    try {
        estado = await window.api.ejecutarAsync('importacion:getEstado');
        escaneando = Boolean(estado?.escaneando);
    } catch (err) {
        console.error('[importacion] estado no disponible:', err);
        estado = { ajustes: { steam: false, epic: false, gog: false }, porStore: {}, ultimoEscaneo: null };
    }
    render();
}

async function cambiarStore(store) {
    if (escaneando || !estado) return;
    try {
        estado = await window.api.ejecutarAsync('importacion:setStore', { store, activo: !estado.ajustes[store] });
    } catch (err) {
        console.error('[importacion] interruptor:', err);
    }
    render();
}

async function escanear() {
    if (escaneando) return;
    escaneando = true;
    for (const k of Object.keys(progreso)) delete progreso[k];
    render();
    renderProgresoVivo();
    try {
        estado = await window.api.ejecutarAsync('importacion:escanear');
    } catch (err) {
        console.error('[importacion] escaneo:', err);
    }
    escaneando = false;
    render();
    renderProgresoVivo();
    const primero = document.querySelector('#imp-report-list .imp-report-item');
    if (primero) {
        window.gamepadManager?.setFocus?.(primero);
        primero.focus({ preventScroll: false });
    }
}

function irABiblioteca() {
    const boton = document.querySelector('.btn-nav[data-i18n$=".biblioteca"]');
    if (boton) { boton.click(); return; }
    window.navigateTo?.('../pages/biblioteca/biblioteca.html', 'biblioteca');
}

window.api?.on?.('importacion:progreso', (d) => {
    if (!d) return;
    if (d.fase === 'store') progreso[d.store] = { hechos: d.hechos, total: d.total };
    if (d.fase === 'store' || d.fase === 'inicio' || d.fase === 'store-fin') {
        if (!document.querySelector('[data-pagina="importacion"]')) return;
        if (!estado) return;
        render();
        renderProgresoVivo(d);
    }
});

for (const s of STORES) $(`imp-switch-${s}`)?.addEventListener('click', () => cambiarStore(s));
async function agregarLocal() {
    const status = $('imp-local-status');
    let ruta = null;
    try { ruta = await window.api.ejecutarAsync('dialog:openFile'); } catch (err) { console.error('[importacion] sélecteur:', err); }
    if (!ruta) return;
    let r;
    try { r = await window.api.ejecutarAsync('importacion:agregarLocal', { ruta }); }
    catch (err) { r = { ok: false, codigo: 'ERROR' }; }
    status.dataset.tono = r?.ok ? 'ok' : (r?.codigo === 'EXISTE' ? 'neutro' : 'error');
    status.textContent = r?.ok ? fmt('importacion.local.agregado', { juego: r.juego })
        : r?.codigo === 'EXISTE' ? fmt('importacion.local.existe', { juego: r.juego })
        : t('importacion.local.error');
}

$('imp-scan-btn')?.addEventListener('click', escanear);
$('imp-local-btn')?.addEventListener('click', agregarLocal);
$('imp-library-btn')?.addEventListener('click', irABiblioteca);
$('imp-back')?.addEventListener('click', irABiblioteca);

document.addEventListener('pageReady', (e) => {
    if (e.detail?.pagina === 'importacion') cargarEstado();
});
