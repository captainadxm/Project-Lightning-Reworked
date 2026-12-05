// [design] Raccords de la page « Mods » (src/renderer/pages/mods/) avec le reste de l'app.
// • Bouton « Mods » posé à côté de « Plus d'infos » sur la fiche jeu → ouvre la page dédiée.
// • Lien nxm:// reçu (événement IPC « mods:abrir ») → ouvre la page sur le bon jeu.
// • Carte Réglages › Nexus Mods : clé API et association des liens « Mod Manager Download ».
// Le gestionnaire lui-même vit dans src/main/mods-manager.js.
import { t } from './i18n.js';

const api = window.api;
const call = (canal, p) => api.ejecutarAsync(canal, p);
const tx = (k, repli) => { const v = t('mods.' + k); return v && v !== 'mods.' + k ? v : repli; };

// Le domaine Nexus n'est plus deviné ici : la page Mods le résout et le vérifie
// (src/main/nexus-domain.js), pour ne jamais ouvrir une page 404.

// ───────── Navigation vers la page Mods ─────────
function abrirPagina(contexto) {
    if (typeof window.navigateTo !== 'function') return;
    window.navigateTo('../pages/mods/mods.html', 'mods', contexto || null);
}

// Un lien nxm:// arrive : la page Mods affiche la progression du téléchargement.
api?.on?.('mods:abrir', ({ dominio }) => {
    const pagina = document.querySelector('.page-container[data-pagina="mods"]');
    if (pagina && pagina.style.display !== 'none') return;   // la page Mods gère déjà la sélection
    abrirPagina(dominio ? { dominio } : null);
});

// ───────── Bouton « Mods » sur la fiche jeu ─────────
window.addEventListener('pl:detalle-steam', () => {
    const info = document.getElementById('btn-more-info');
    if (!info || document.getElementById('pl-btn-mods')) return;
    const b = document.createElement('button');
    b.id = 'pl-btn-mods';
    b.className = 'btn-secondary focusable';
    b.tabIndex = 0;
    b.textContent = tx('boton', 'Mods');
    b.addEventListener('click', () => {
        const nombre = document.getElementById('ui-title')?.textContent || '';
        abrirPagina(nombre ? { nombre } : null);
    });
    info.insertAdjacentElement('afterend', b);
});

// ───────── Réglages › Nexus Mods ─────────
async function syncAjustes() {
    const card = document.getElementById('ajustes-mods');
    if (!card || card.dataset.listo) return;
    card.dataset.listo = '1';
    const c = await call('mods:config').catch(() => null);
    if (!c) return;
    pintarAjustes(c);
}
function pintarAjustes(c) {
    const card = document.getElementById('ajustes-mods');
    if (!card) return;
    const est = card.querySelector('#mods-clave-estado');
    if (est) {
        est.textContent = c.tieneClave
            ? `${tx('clave-ok', 'Clé enregistrée')}${c.usuario?.nombre ? ' · ' + c.usuario.nombre : ''}${c.usuario ? ' · ' + (c.usuario.premium ? 'Premium' : tx('gratuito', 'compte gratuit')) : ''}`
            : tx('clave-no', 'Aucune clé enregistrée.');
    }
    const borrar = card.querySelector('[data-mods-accion="borrar"]');
    if (borrar) borrar.hidden = !c.tieneClave;
    card.querySelectorAll('[data-mods-nxm] [data-valor]').forEach((b) => {
        b.setAttribute('aria-checked', String((b.dataset.valor === 'si') === !!c.nxmActivo));
        b.tabIndex = 0;
    });
    const n = card.querySelector('#mods-nxm-estado');
    if (n) {
        n.textContent = c.nxmActivo ? tx('nxm-activo', 'Les liens « Mod Manager Download » s’ouvrent dans Project Lightning.')
            : c.nxmPropietario ? `${tx('nxm-actual', 'Ils s’ouvrent aujourd’hui dans')} ${c.nxmPropietario}.`
            : tx('nxm-nadie', 'Aucune application ne les gère pour l’instant.');
        n.dataset.tipo = '';
    }
}
document.addEventListener('click', async (e) => {
    const card = e.target.closest?.('#ajustes-mods');
    if (!card) return;
    const b = e.target.closest('[data-mods-accion], [data-mods-nxm] [data-valor]');
    if (!b) return;
    const est = card.querySelector('#mods-clave-estado');
    if (b.dataset.modsAccion === 'guardar' || b.dataset.modsAccion === 'borrar') {
        const inp = card.querySelector('#mods-clave');
        const clave = b.dataset.modsAccion === 'borrar' ? '' : inp.value;
        if (est) est.textContent = tx('verificando', 'Vérification auprès de Nexus Mods…');
        const r = await call('mods:setClave', { clave });
        if (inp) inp.value = '';
        if (r?.ok === false) { if (est) { est.textContent = r.error; est.dataset.tipo = 'error'; } return; }
        if (est) est.dataset.tipo = 'ok';
        pintarAjustes(await call('mods:config'));
    } else if (b.dataset.valor) {
        const activo = b.dataset.valor === 'si';
        const n = card.querySelector('#mods-nxm-estado');
        const r = await call('mods:setNxm', { activo, forzar: b.dataset.forzar === '1' });
        if (r?.conflicto) {
            if (n) {
                n.textContent = `${tx('nxm-conflicto', 'Les liens nxm sont gérés par')} ${r.conflicto}. ${tx('nxm-confirmer', 'Clique encore sur « Activer » pour les reprendre ; l’association actuelle sera sauvegardée et remise en place si tu désactives.')}`;
                n.dataset.tipo = 'error';
            }
            b.dataset.forzar = '1';
            return;
        }
        delete b.dataset.forzar;
        if (r?.ok === false) { if (n) { n.textContent = r.error; n.dataset.tipo = 'error'; } return; }
        pintarAjustes(r);
    }
});
new MutationObserver(() => {
    const card = document.getElementById('ajustes-mods');
    if (card && !card.dataset.listo) syncAjustes();
}).observe(document.body, { childList: true, subtree: true });

// L'interface est prête : les liens nxm:// arrivés au démarrage peuvent être traités.
call('mods:listo').catch(() => {});
