// [design] Fenêtre « Intégrité des fichiers » (main/integrity.js).
// Ajout : chargé en module à la fin d'index.html. Ouverte par le bouton « Vérifier l'intégrité » des options d'un jeu
// dans la Bibliothèque : #edit-game-integ (jeu Project Lightning) ou #go-integ (jeu importé ou ajouté à la main).
// Réutilise la matière de la fenêtre Mods (classes .pl-mods-*, glass-pages.css §15) ; ajouts en §16.
import { t } from './i18n.js';

const api = window.api;
const call = (canal, p) => api.ejecutarAsync(canal, p);
const tx = (k, repli) => { const v = t('integ.' + k); return v && v !== 'integ.' + k ? v : repli; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fecha = (ms) => { try { return new Date(ms).toLocaleString(document.documentElement.lang || 'fr', { dateStyle: 'medium', timeStyle: 'short' }); } catch { return ''; } };
const NOMBRE_STORE = { steam: 'Steam', epic: 'Epic Games', gog: 'GOG Galaxy' };

let ui = null, info = null, ocupado = false, previoFoco = null;

function crear() {
    if (ui) return ui;
    ui = document.createElement('div');
    ui.className = 'pl-mods-velo pl-integ-velo';
    ui.innerHTML = `
      <div class="pl-mods pl-integ" role="dialog" aria-modal="true" aria-labelledby="pl-integ-titulo">
        <header class="pl-mods-cab">
          <div><h2 id="pl-integ-titulo">${esc(tx('titulo', 'Intégrité des fichiers'))}</h2><p class="pl-mods-sub" id="pl-integ-sub"></p></div>
          <button type="button" class="pl-mods-cerrar focusable" data-gamepad-focus data-accion="cerrar" aria-label="${esc(tx('cerrar', 'Fermer'))}">✕</button>
        </header>
        <div class="pl-integ-prog" id="pl-integ-prog" hidden>
          <div class="pl-integ-barra"><span id="pl-integ-barra"></span></div>
          <p id="pl-integ-prog-txt" role="status" aria-live="polite"></p>
          <button type="button" class="pl-mods-btn focusable" data-gamepad-focus data-accion="cancelar">${esc(tx('cancelar', 'Annuler'))}</button>
        </div>
        <div class="pl-integ-res" id="pl-integ-res" role="status" aria-live="polite"></div>
        <div class="pl-integ-cuerpo" id="pl-integ-cuerpo"></div>
      </div>`;
    document.body.appendChild(ui);
    ui.addEventListener('click', onClick);
    ui.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); cerrar(); } });
    return ui;
}

function seccion(titulo, ayuda, contenido) {
    return `<section class="pl-integ-sec"><h3>${esc(titulo)}</h3><p class="pl-integ-ayuda">${esc(ayuda)}</p>${contenido}</section>`;
}

function pintar() {
    const c = ui.querySelector('#pl-integ-cuerpo');
    const partes = [];
    const s = info.store;
    if (s === 'steam' || s === 'epic') {
        partes.push(seccion(`${tx('store', 'Vérification par')} ${NOMBRE_STORE[s]}`,
            tx('store-ayuda', 'Le store compare le jeu à ses serveurs et retélécharge ce qui manque ou est abîmé. Il s’ouvre et fait le travail.'),
            `<div class="pl-mods-barra"><button type="button" class="pl-mods-btn primario focusable" data-gamepad-focus data-accion="store">${esc(tx('store-btn', 'Vérifier avec'))} ${NOMBRE_STORE[s]}</button></div>`));
    } else if (s === 'gog') {
        partes.push(seccion(`${tx('store', 'Vérification par')} GOG Galaxy`, tx('gog', 'GOG Galaxy ne se laisse pas piloter : dans Galaxy, ouvre le jeu › Paramètres (icône à côté de Jouer) › Gérer l’installation › Vérifier / Réparer.'), ''));
    }
    // Fichiers d'empreintes (QuickSFV)
    const lista = info.sumas.length
        ? `<ul class="pl-integ-lista">${info.sumas.map((x, i) => `
            <li><div><strong>${esc(x.nombre)}</strong><span>${esc(x.tipo.toUpperCase())} · ${x.n} ${esc(tx('ficheros', 'fichier(s)'))}</span></div>
              <button type="button" class="pl-mods-btn focusable" data-gamepad-focus data-accion="sumas" data-i="${i}">${esc(tx('verificar', 'Vérifier'))}</button></li>`).join('')}</ul>`
        : `<p class="pl-integ-vacio">${esc(tx('sin-sumas', 'Aucun fichier .md5 / .sfv trouvé dans le dossier du jeu ni dans celui du téléchargement.'))}</p>`;
    if (s !== 'steam' && s !== 'epic' || info.sumas.length) {
        partes.push(seccion(tx('sumas', 'Fichiers d’empreintes (QuickSFV)'),
            tx('sumas-ayuda', 'Comme QuickSFV.exe : contrôle les fichiers téléchargés (setup, .bin) grâce aux fichiers .md5 / .sfv livrés avec le jeu. À faire tant que ces fichiers sont là, idéalement avant d’installer.') +
            (info.quickSfv ? ' ' + tx('sumas-qsfv', 'QuickSFV.exe est présent : inutile de le lancer, la vérification se fait ici.') : ''),
            lista + `<div class="pl-mods-barra"><button type="button" class="pl-mods-btn focusable" data-gamepad-focus data-accion="buscar">${esc(tx('buscar', 'Chercher dans un dossier…'))}</button></div>`));
    }
    // Référence locale
    const r = info.referencia;
    const carpeta = info.carpetaJuego;
    partes.push(seccion(tx('ref', 'Référence locale'),
        tx('ref-ayuda', 'Un instantané du dossier du jeu installé. Plus tard, « Vérifier » liste les fichiers manquants, modifiés ou ajoutés depuis. Crée-la quand le jeu marche bien.'),
        `<p class="pl-integ-estado">${r ? `${esc(tx('ref-del', 'Référence du'))} ${esc(fecha(r.fecha))} · ${r.n} ${esc(tx('ficheros', 'fichier(s)'))}${r.completo ? ' · ' + esc(tx('completa', 'empreinte complète')) : ''}` : esc(tx('ref-no', 'Pas encore de référence pour ce jeu.'))}</p>
         <p class="pl-integ-ruta"><code>${esc(carpeta || tx('sin-carpeta', 'Dossier du jeu inconnu'))}</code></p>
         <div class="pl-mods-barra">
           ${r ? `<button type="button" class="pl-mods-btn primario focusable" data-gamepad-focus data-accion="verificar-ref">${esc(tx('verificar', 'Vérifier'))}</button>` : ''}
           <button type="button" class="pl-mods-btn ${r ? '' : 'primario'} focusable" data-gamepad-focus data-accion="crear-ref" ${carpeta ? '' : 'disabled'}>${esc(r ? tx('ref-rehacer', 'Refaire la référence') : tx('ref-crear', 'Créer la référence'))}</button>
           <label class="pl-integ-check focusable" data-gamepad-focus tabindex="0"><input type="checkbox" id="pl-integ-completo" tabindex="-1"> ${esc(tx('completa-opt', 'Empreinte complète (plus lent, plus sûr)'))}</label>
         </div>`));
    c.innerHTML = partes.join('');
    ui.querySelector('#pl-integ-sub').textContent = [info.nombre, NOMBRE_STORE[s] || (s === 'lightning' ? 'Project Lightning' : tx('local', 'Ajouté à la main'))].filter(Boolean).join(' · ');
}

function progreso(visible, texto = '', pct = null) {
    const p = ui.querySelector('#pl-integ-prog');
    p.hidden = !visible;
    ui.querySelector('#pl-integ-prog-txt').textContent = texto;
    const b = ui.querySelector('#pl-integ-barra');
    b.style.width = pct == null ? '100%' : `${Math.max(0, Math.min(100, pct))}%`;
    b.dataset.indet = pct == null ? '1' : '';
}
function resultado(html, tipo = '') {
    const r = ui.querySelector('#pl-integ-res');
    r.innerHTML = html;
    r.dataset.tipo = tipo;
}
function lista(titulo, arr) {
    if (!arr?.length) return '';
    const max = 40;
    return `<details open><summary>${esc(titulo)} (${arr.length})</summary><ul>${arr.slice(0, max).map((x) => `<li><code>${esc(String(x).replace(/^(\.\.[\\/])+/, ''))}</code></li>`).join('')}${arr.length > max ? `<li>… +${arr.length - max}</li>` : ''}</ul></details>`;
}

async function tareaLarga(fn) {
    if (ocupado) return;
    ocupado = true;
    resultado('');
    ui.querySelectorAll('[data-accion]:not([data-accion="cerrar"]):not([data-accion="cancelar"])').forEach((b) => { b.disabled = true; });
    try { return await fn(); }
    finally {
        ocupado = false;
        progreso(false);
        ui.querySelectorAll('[data-accion]').forEach((b) => { b.disabled = false; });
        if (!info?.carpetaJuego) ui.querySelector('[data-accion="crear-ref"]')?.setAttribute('disabled', '');
    }
}
function fallo(r) {
    if (r?.cancelada) resultado(esc(tx('cancelado', 'Vérification annulée.')));
    else resultado(esc(r?.error || tx('error', 'Échec')), 'error');
}

async function onClick(ev) {
    if (ev.target === ui) { cerrar(); return; }
    const b = ev.target.closest('[data-accion]');
    if (!b || b.disabled) return;
    switch (b.dataset.accion) {
        case 'cerrar': cerrar(); break;
        case 'cancelar': call('integ:cancelar'); break;
        case 'store': {
            const r = await call('integ:store', { store: info.store, storeId: info.storeId });
            resultado(r?.ok ? esc(`${NOMBRE_STORE[info.store]} ${tx('store-ok', 's’ouvre et lance la vérification.')}`) : esc(r?.error || tx('error', 'Échec')), r?.ok ? 'ok' : 'error');
            break;
        }
        case 'buscar': {
            const r = await call('integ:buscarSumas');
            if (r?.sumas) {
                const nuevas = r.sumas.filter((x) => !info.sumas.some((y) => y.archivo === x.archivo));
                info.sumas.push(...nuevas);
                pintar();
                if (!r.sumas.length) resultado(esc(tx('sin-sumas-dir', 'Aucun fichier .md5 / .sfv dans ce dossier (ni dans ses sous-dossiers).')), 'error');
            }
            break;
        }
        case 'sumas': {
            const s = info.sumas[Number(b.dataset.i)];
            await tareaLarga(async () => {
                progreso(true, tx('calculando', 'Calcul des empreintes…'), 0);
                const r = await call('integ:verificarSumas', { archivo: s.archivo });
                if (r?.ok === false) return fallo(r);
                const bien = !r.malos.length && !r.faltantes.length;
                resultado(`<p><strong>${esc(bien ? tx('sumas-ok', 'Tout est bon') : tx('sumas-ko', 'Problème détecté'))}</strong> — ${r.correctos}/${r.total} ${esc(tx('correctos', 'fichier(s) correct(s)'))}.</p>` +
                    (bien ? '' : `<p>${esc(tx('sumas-consejo', 'Retélécharge les fichiers en cause (ou le jeu) avant d’installer : un fichier abîmé fait souvent échouer l’installation.'))}</p>`) +
                    lista(tx('danados', 'Abîmés'), r.malos) + lista(tx('faltan', 'Manquants'), r.faltantes), bien ? 'ok' : 'error');
            });
            break;
        }
        case 'crear-ref': {
            const completo = ui.querySelector('#pl-integ-completo')?.checked;
            await tareaLarga(async () => {
                progreso(true, tx('creando', 'Création de la référence…'), 0);
                const r = await call('integ:crearReferencia', { clave: info.clave, carpeta: info.carpetaJuego, completo });
                if (r?.ok === false) return fallo(r);
                info.referencia = { fecha: r.fecha, n: r.n, completo: r.completo };
                pintar();
                resultado(esc(`${tx('ref-creada', 'Référence enregistrée')} : ${r.n} ${tx('ficheros', 'fichier(s)')}.`), 'ok');
            });
            break;
        }
        case 'verificar-ref': {
            await tareaLarga(async () => {
                progreso(true, tx('comparando', 'Comparaison avec la référence…'), 0);
                const r = await call('integ:verificarReferencia', { clave: info.clave, carpeta: info.carpetaJuego });
                if (r?.ok === false) return fallo(r);
                const bien = !r.faltantes.length && !r.modificados.length;
                resultado(`<p><strong>${esc(bien ? tx('ref-ok', 'Identique à la référence') : tx('ref-ko', 'Différences trouvées'))}</strong>${r.anadidos.length && bien ? ` — ${r.anadidos.length} ${esc(tx('anadidos-n', 'fichier(s) ajouté(s) (sauvegardes, configs, mods…)'))}` : ''}</p>` +
                    (bien ? '' : `<p>${esc(info.store === 'steam' || info.store === 'epic' ? tx('ref-consejo-store', 'Lance la vérification du store pour réparer.') : tx('ref-consejo', 'Hors store, rien ne peut être retéléchargé automatiquement : réinstalle le jeu ou remets les fichiers en cause.'))}</p>`) +
                    lista(tx('faltan', 'Manquants'), r.faltantes) + lista(tx('modificados', 'Modifiés'), r.modificados) + (bien ? '' : lista(tx('anadidos', 'Ajoutés'), r.anadidos)), bien ? 'ok' : 'error');
            });
            break;
        }
    }
}
api?.on?.('integ:progreso', (p) => {
    if (!ui || !ocupado) return;
    if (p.fase === 'sumas') progreso(true, `${tx('calculando', 'Calcul des empreintes…')} ${p.fichero ? '« ' + p.fichero + ' » ' : ''}(${p.i}/${p.n}) · ${(p.hechos / 1073741824).toFixed(2)} / ${(p.total / 1073741824).toFixed(2)} Go`, p.total ? (p.hechos / p.total) * 100 : null);
    else progreso(true, `${p.fase === 'referencia' ? tx('creando', 'Création de la référence…') : tx('comparando', 'Comparaison avec la référence…')} ${p.hechos}/${p.total}`, p.total ? (p.hechos / p.total) * 100 : null);
});
document.addEventListener('keydown', (e) => {
    const s = e.target.closest?.('.pl-integ-check');
    if (s && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); const c = s.querySelector('input'); c.checked = !c.checked; }
});

async function abrir(ctx) {
    crear();
    previoFoco = document.activeElement;
    resultado('');
    progreso(false);
    ui.classList.add('abierto');
    ui.querySelector('#pl-integ-cuerpo').innerHTML = `<p class="pl-integ-vacio">${esc(tx('buscando', 'Recherche des fichiers d’empreintes…'))}</p>`;
    const r = await call('integ:info', ctx);
    if (r?.ok === false) { resultado(esc(r.error), 'error'); return; }
    info = { ...r, nombre: r.nombre || ctx.nombre };
    pintar();
    setTimeout(() => ui.querySelector('.pl-integ-sec [data-accion]:not([disabled])')?.focus(), 30);
}
function cerrar() {
    if (!ui) return;
    if (ocupado) call('integ:cancelar');
    ui.classList.remove('abierto');
    try { previoFoco?.focus?.(); } catch {}
}

// Dossier du jeu = dossier de l'exe, en remontant les dossiers techniques (bin\x64, Binaries\Win64…).
const dir = (p) => {
    if (!p) return null;
    let d = String(p).replace(/[\\/][^\\/]+$/, '');
    for (let i = 0; i < 3 && /[\\/](x64|x86|win64|win32|bin|binaries|shipping)$/i.test(d); i++) d = d.replace(/[\\/][^\\/]+$/, '');
    return d;
};
document.addEventListener('click', async (e) => {
    const b = e.target.closest?.('#edit-game-integ, #go-integ');
    if (!b) return;
    if (b.id === 'go-integ') {
        const m = document.getElementById('game-options-modal');
        abrir({ clave: m?.dataset.key, nombre: document.getElementById('go-title')?.textContent || '' });
    } else {
        const id = document.getElementById('edit-game-id')?.value;
        let j = null;
        try { const l = await call('biblioteca:getJuegos'); j = (Array.isArray(l) ? l : l?.juegos || []).find((x) => String(x.id) === String(id)); } catch {}
        const exe = document.getElementById('edit-game-path')?.value || j?.ruta_ejecutable;
        abrir({ clave: `lightning-${id}`, nombre: j?.nombre || document.getElementById('edit-game-name')?.value, carpetaJuego: dir(exe) || j?.install_path || null, carpetaDescarga: j?.install_path || null });
    }
});

window.__integ = { abrir, cerrar };
