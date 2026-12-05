// [design] Pastille de compatibilité matérielle (verte / jaune / rouge + « 1080p • 60 FPS • High »).
// Ajout : chargé en module à la fin d'index.html. La fiche jeu (game-detail.js, correctif d'une ligne) émet
// « pl:detalle-steam » avec l'appid Steam ; on demande le verdict au processus principal (hw-info.js, IPC hw:compat)
// et on pose la pastille sous la note, dans la carte de résumé.
// Préférence locale à l'appareil (localStorage « pl-compat ») : Réglages › Général › carte « Compatibilité ».
import { t } from './i18n.js';

const CLE = 'pl-compat';
const api = window.api;

function visible() {
    try { return (JSON.parse(localStorage.getItem(CLE) || '{}').visible || 'si') !== 'no'; } catch { return true; }
}
function definir(v) {
    try { localStorage.setItem(CLE, JSON.stringify({ visible: v })); } catch {}
}

const tx = (k, repli) => { const v = t(k); return v && v !== k ? v : repli; };

// ───────── Pastille sur la fiche jeu ─────────
let dernier = 0;

function quitar() { document.querySelectorAll('.pl-compat').forEach((n) => n.remove()); }

function info(res) {
    const hw = res.hw || {};
    const fmt = (r) => r ? [r.gpu, r.cpu, r.ramGB ? `${Math.round(r.ramGB)} GB RAM` : null].filter(Boolean).join(' · ') : '—';
    const lineas = [
        `${tx('compat.tu-pc', 'Votre PC')} : ${[hw.gpu, hw.cpu, hw.ramGB ? `${hw.ramGB} GB RAM` : null].filter(Boolean).join(' · ')}`,
        `${tx('compat.minimo', 'Minimum')} : ${fmt(res.req?.min)}`,
        `${tx('compat.recomendado', 'Recommandé')} : ${fmt(res.req?.rec)}`,
        tx('compat.aproximado', 'Estimation approximative.')
    ];
    return lineas.join('\n');
}

async function pintar({ appid, token }) {
    dernier = token;
    quitar();
    if (!appid || !visible() || !api?.ejecutarAsync) return;
    let res;
    try { res = await api.ejecutarAsync('hw:compat', { appid }); } catch { return; }
    if (token !== dernier || !res || res.nivel === 'desconocido') return;
    const ancla = document.getElementById('ui-stars');
    if (!ancla) return;
    quitar();
    const etiqueta = { verde: 'compat.verde', amarillo: 'compat.amarillo', rojo: 'compat.rojo' }[res.nivel];
    const repli = { verde: 'Compatible', amarillo: 'Juste', rojo: 'Insuffisant' }[res.nivel];
    const el = document.createElement('div');
    el.className = 'pl-compat';
    el.dataset.nivel = res.nivel;
    el.title = info(res);
    el.setAttribute('role', 'note');
    const punto = document.createElement('span');
    punto.className = 'pl-compat-dot';
    punto.setAttribute('aria-hidden', 'true');
    const lbl = document.createElement('span');
    lbl.className = 'pl-compat-label';
    lbl.textContent = res.texto || tx(etiqueta, repli);
    el.setAttribute('aria-label', `${tx(etiqueta, repli)}${res.texto ? ' — ' + res.texto : ''}`);
    el.append(punto, lbl);
    ancla.insertAdjacentElement('afterend', el);
}

window.addEventListener('pl:detalle-steam', (e) => { pintar(e.detail || {}); });

// ───────── Réglages ─────────
let equipoTexto = null;

async function synchroniser() {
    const v = visible() ? 'si' : 'no';
    document.querySelectorAll('[data-compat="visible"] [data-valor]').forEach((b) => {
        b.setAttribute('aria-checked', b.dataset.valor === v ? 'true' : 'false');
        b.tabIndex = 0;
    });
    const eq = document.getElementById('compat-equipo');
    if (eq && !eq.dataset.listo) {
        eq.dataset.listo = '1';
        if (!equipoTexto && api?.ejecutarAsync) {
            try {
                const hw = await api.ejecutarAsync('hw:info');
                equipoTexto = `${tx('compat.tu-pc', 'Votre PC')} : ${[hw.gpu, hw.cpu, hw.ramGB ? `${hw.ramGB} GB RAM` : null].filter(Boolean).join(' · ')}`;
            } catch { equipoTexto = ''; }
        }
        eq.textContent = equipoTexto || '';
    }
}

document.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-compat="visible"] [data-valor]');
    if (!b) return;
    definir(b.dataset.valor === 'no' ? 'no' : 'si');
    synchroniser();
    if (!visible()) quitar();
});

const obs = new MutationObserver(() => {
    if (document.querySelector('[data-compat] [data-valor]:not([tabindex])')) synchroniser();
});
obs.observe(document.body, { childList: true, subtree: true });
synchroniser();

// diagnostic (lecture seule) pour les tests
window.__compat = { visible, pintar };
