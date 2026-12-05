// [design] Page « Mods » — navigateur Nexus Mods + gestionnaire local.
// • Onglets : Installés, Parcourir Nexus, Conflits, Profils, Plugins.
// • Backend : src/main/mods-manager.js (IPC « mods:* »).
import { t, cambiarIdioma } from '../../scripts/i18n.js';

const api = window.api;
const call = (canal, p = {}) => api.ejecutarAsync(canal, p);
const tx = (k, fallback) => {
    const v = t('mods.' + k);
    return v && v !== 'mods.' + k ? v : fallback;
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => {
    n = Number(n) || 0;
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
    return String(n);
};

// Domaine local pour un jeu que Nexus ne référence pas : il garde tout de même
// son staging, ses profils et son déploiement.
function slugLocal(nombre) {
    let h = 0;
    const s = String(nombre || '');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return 'local-' + h.toString(16).padStart(8, '0');
}
const claveDir = (p) => String(p || '').toLowerCase().replace(/[\\/]+$/, '');
const baseDe = (ruta) => String(ruta || '').replace(/[\\/][^\\/]+$/, '');

const S = {
    dominio: null,
    estado: null,
    juegos: [],
    nexusTipo: 'trending',
    nexusCache: {},
    nexusLista: [],
    filtro: '',
    updates: {},
    conflictos: [],
    plugins: [],
    ordenPlugins: [],
    fomod: null,
    fomodSel: {},
    detalle: null,
    tab: 'installed',
    listo: false,
    gen: 0,
    juegoActual: null,
    filtroLista: '',          // [design] recherche dans « Mes mods »
    filtroEstado: 'todos',    // todos | activos | inactivos | maj
    arte: {},                 // nom de jeu (minuscules) → image de la bibliothèque
    wiz: null,                // [design] assistant FOMOD
    busqueda: ''              // [design] recherche Nexus (serveur)
};

// ───────────────────────── Références DOM ─────────────────────────
const $ = (sel, root = document) => root.querySelector(sel);
const root = $('#mods-root');
const elSub = $('#mods-sub');
const elStatus = $('#mods-status');
const elSelect = $('#mods-game-select');
const elList = $('#mods-list');
const elEmpty = $('#mods-empty');
const elPending = $('#mods-pending');
const elGrid = $('#mods-grid');
const elBrowseEmpty = $('#mods-browse-empty');
const elBrowseEmptyText = $('#mods-browse-empty-text');
const elNexusNote = $('#mods-nexus-note');
const elConflicts = $('#mods-conflicts');
const elConflictsEmpty = $('#mods-conflicts-empty');
const elProfiles = $('#mods-profiles');
const elProfilesEmpty = $('#mods-profiles-empty');
const elPlugins = $('#mods-plugins');
const elPluginsEmpty = $('#mods-plugins-empty');
const elFomodVeil = $('#mods-fomod-veil');
const elFomodBody = $('#mods-fomod-body');
const elFomodSub = $('#mods-fomod-sub');
const elDetailVeil = $('#mods-detail-veil');
const elDetailBody = $('#mods-detail-body');
const elDetailTitle = $('#mods-detail-title');
const elDetailSub = $('#mods-detail-sub');

function setStatus(msg, tipo = 'info') {
    if (!msg) { elStatus.textContent = ''; delete elStatus.dataset.tipo; return; }
    elStatus.textContent = msg;
    elStatus.dataset.tipo = tipo;
}

// ───────────────────────── Chargement des jeux ─────────────────────────
// Aucune saisie : la bibliothèque, les launchers (Steam/Epic/GOG) et le cache de résolution
// Nexus sont fusionnés. Les jeux trouvés par le registre Windows (EA, Ubisoft, Battle.net,
// standalone) sont vérifiés en arrière-plan, un par un, pour ne pas saturer le site.
async function cargarJuegos({ forzar = false } = {}) {
    const gen = ++S.gen;
    setStatus(tx('detection', 'Détection des jeux installés…'), 'info');
    const [configurados, lib, detectados] = await Promise.all([
        call('mods:juegos').catch(() => []),
        call('biblioteca:getJuegos').catch(() => []),
        call('mods:detectarJuegos', { forzar }).catch(() => null)
    ]);
    if (gen !== S.gen) return;
    const estados = Array.isArray(configurados) ? configurados : [];
    const biblioteca = Array.isArray(lib) ? lib : (lib?.juegos || []);
    const locales = Array.isArray(detectados?.juegos) ? detectados.juegos : [];
    const porCarpeta = new Map(locales.map((d) => [claveDir(d.carpeta), d]));

    const seguros = [];     // Steam / Epic / GOG / bibliothèque : sources fiables
    const dudosos = [];     // registre Windows : à confirmer en arrière-plan
    const usadas = new Set();

    for (const j of biblioteca) {
        const img = j.art_url || j.screenshot_url || j.artwork_url || (j.steam_id ? `https://cdn.akamai.steamstatic.com/steam/apps/${j.steam_id}/library_hero.jpg` : '') || j.cover_url;
        if (img && j.nombre) S.arte[String(j.nombre).toLowerCase()] = versUrl(String(img).replace(/\/t_[^/]+\//, '/t_1080p/'));
    }
    for (const j of biblioteca) {
        const exe = j.ruta_ejecutable || j.exe_path || '';
        const carpeta = j.install_path || (exe ? baseDe(exe) : '');
        const det = porCarpeta.get(claveDir(carpeta)) || null;
        if (det) usadas.add(claveDir(det.carpeta));
        seguros.push({
            nombre: j.nombre || 'Jeu',
            carpeta: carpeta || det?.carpeta || null,
            exe: exe || det?.exe || null,
            fuente: det?.fuente || 'biblioteca'
        });
    }

    for (const d of locales) {
        if (usadas.has(claveDir(d.carpeta))) continue;
        if (seguros.some((e) => claveDir(e.carpeta) === claveDir(d.carpeta))) continue;
        (d.fuente === 'registre' ? dudosos : seguros).push({
            nombre: d.nombre, carpeta: d.carpeta, exe: d.exe || null, fuente: d.fuente
        });
    }

    const resueltos = await call('mods:resolverJuegos', { juegos: seguros, max: 6 }).catch(() => null);
    if (gen !== S.gen) return;
    const mapa = new Map();
    seguros.forEach((e, i) => {
        const r = (Array.isArray(resueltos) ? resueltos[i] : null) || {};
        insertarJuego(mapa, {
            dominio: r.dominio || e.dominio || slugLocal(e.nombre),
            nombre: e.nombre,
            carpetaSugerida: e.carpeta || null,
            fuente: e.fuente || 'biblioteca',
            sinNexus: !r.dominio,
            configurado: false
        });
    });

    for (const e of estados) {
        if (!e?.dominio) continue;
        const prev = mapa.get(e.dominio);
        const nombre = e.nombre && e.nombre !== e.dominio ? e.nombre : null;
        if (prev) {
            prev.configurado = true;
            if (nombre) prev.nombre = nombre;
            prev.carpetaSugerida = prev.carpetaSugerida || e.carpetaJuego || null;
            prev.sinNexus = /^local-/.test(e.dominio);
        } else {
            insertarJuego(mapa, {
                dominio: e.dominio,
                nombre: nombre || e.dominio,
                carpetaSugerida: e.carpetaJuego || null,
                fuente: 'configure',
                sinNexus: /^local-/.test(e.dominio),
                configurado: true
            });
        }
    }

    S.juegos = [...mapa.values()].sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), undefined, { sensitivity: 'base' }));
    pintarSelect();
    setStatus('');

    if (dudosos.length) confirmarEnSegundoPlano(dudosos, mapa, gen, estados);
}

function insertarJuego(mapa, j) {
    const prev = mapa.get(j.dominio);
    if (!prev) { mapa.set(j.dominio, j); return; }
    if (!prev.carpetaSugerida && j.carpetaSugerida) prev.carpetaSugerida = j.carpetaSugerida;
    if (j.configurado) prev.configurado = true;
}

const FUENTE = { steam: 'Steam', epic: 'Epic', gog: 'GOG', registre: 'PC', biblioteca: '', configure: '' };

// Les entrées du registre ne deviennent visibles que si Nexus connaît vraiment le jeu.
async function confirmarEnSegundoPlano(lista, mapa, gen, estados) {
    const configurados = new Set(estados.map((e) => e.dominio));
    for (const e of lista.slice(0, 40)) {
        if (gen !== S.gen) return;
        const r = await call('mods:resolverJuego', { nombre: e.nombre, carpeta: e.carpeta, exe: e.exe, estricto: true }).catch(() => null);
        if (gen !== S.gen) return;
        if (!r?.dominio) continue;
        if (mapa.has(r.dominio)) continue;
        const j = {
            dominio: r.dominio,
            nombre: e.nombre,
            carpetaSugerida: e.carpeta || null,
            fuente: e.fuente,
            sinNexus: false,
            configurado: configurados.has(r.dominio)
        };
        mapa.set(j.dominio, j);
        S.juegos.push(j);
        S.juegos.sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), undefined, { sensitivity: 'base' }));
        pintarSelect();
    }
}

function pintarSelect() {
    if (!S.juegos.length) {
        elSelect.innerHTML = '<option value="">— Aucun jeu détecté —</option>';
        return;
    }
    elSelect.innerHTML = S.juegos.map((j) => {
        const origen = FUENTE[j.fuente] ? ' \u00b7 ' + FUENTE[j.fuente] : '';
        const nexus = j.sinNexus ? ' \u00b7 sans Nexus' : '';
        return '<option value="' + esc(j.dominio) + '">' + esc(j.nombre + origen + nexus) + '</option>';
    }).join('');
    if (S.dominio && S.juegos.some((j) => j.dominio === S.dominio)) elSelect.value = S.dominio;
    nomJeuBouton();
}

// ───────────────────────── Sélection d'un jeu ─────────────────────────
async function seleccionar(dominio, { autoCarpeta = true } = {}) {
    dominio = String(dominio || '').toLowerCase().trim();
    if (!/^[a-z0-9_-]{2,64}$/.test(dominio)) return;
    S.dominio = dominio;
    call('mods:nexusNavegadorDominio', { dominio }).catch(() => {});
    if (elSelect.value !== dominio) elSelect.value = dominio;
    try { localStorage.setItem('pl-mods-ultimo', dominio); } catch {}
    S.updates = {};
    S.nexusCache = {};
    S.nexusLista = [];
    setStatus('');
    let e = await call('mods:estado', { dominio });
    if (e?.ok === false) { setStatus(e.error || 'Erreur', 'error'); return; }
    const juego = S.juegos.find((j) => j.dominio === dominio);
    S.juegoActual = juego || null;
    nomJeuBouton();
    if (autoCarpeta && !e.carpetaJuego && juego?.carpetaSugerida) {
        const r = await call('mods:setCarpeta', { dominio, carpeta: juego.carpetaSugerida });
        if (r?.ok !== false) { e = r; setStatus(tx('dossierAuto', 'Dossier du jeu détecté automatiquement.'), 'ok'); }
    }
    S.estado = e;
    pintar();
    if (S.tab === 'browse') cargarNexus(S.nexusTipo);
}

function pintar() {
    const e = S.estado;
    if (!e) return;
    const activos = e.mods.filter((m) => m.activo).length;
    const partes = [
        `${e.mods.length} ${tx('nMods', 'mod(s)')}`,
        `${activos} ${tx('nActifs', 'actif(s)')}`,
        e.desplegado ? `${e.desplegado} ${tx('nDeployes', 'fichier(s) déployé(s)')}` : null,
        e.cambiosPendientes ? tx('enAttente', 'changements à appliquer') : null,
        e.perfilActivo ? `${tx('profil', 'profil')} : ${e.perfilActivo}` : null
    ].filter(Boolean);
    elSub.textContent = partes.join(' · ');
    $('#count-installed').textContent = String(e.mods.length);
    pintarHero();
    pintarDock();
    pintarLista();
    pintarPending();
    pintarProfiles();
    if (S.tab === 'conflicts') cargarConflictos();
    if (S.tab === 'plugins') cargarPlugins();
}


// ───────────────────────── [design] En-tête, dock, icônes ─────────────────────────
const ICO = {
    up: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>',
    down: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
    folder: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    trash: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>',
    warn: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/></svg>',
    note: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
    grip: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>',
    puzzle: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4a2 2 0 1 1 4 0v2h3a1 1 0 0 1 1 1v3h-1a2 2 0 1 0 0 4h1v3a1 1 0 0 1-1 1h-3v-1a2 2 0 1 0-4 0v1H7a1 1 0 0 1-1-1v-3h1a2 2 0 1 0 0-4H6V7a1 1 0 0 1 1-1h3z"/></svg>'
};
const PLUGINS_DOMINIOS = /^(skyrim|skyrimspecialedition|skyrimvr|fallout4|fallout4vr|fallout3|falloutnv|oblivion|oblivionremastered|morrowind|starfield|enderal|enderalspecialedition|fallout76)$/;

// Chemin Windows (C:\…) → URL file:/// valide pour CSS ; les URL http(s)/file restent telles quelles
function versUrl(p) {
    if (!p) return '';
    if (/^(https?|file|data):/i.test(p)) return p;
    if (/^[a-z]:[\\/]/i.test(p) || p.startsWith('\\\\')) return 'file:///' + encodeURI(p.replace(/\\/g, '/')).replace(/#/g, '%23');
    return p;
}

function pintarHero() {
    const j = S.juegoActual;
    const nombre = j?.nombre || '';
    const img = S.arte[nombre.toLowerCase()] || '';
    const el = $('#mods-hero-art');
    if (el) {
        el.style.backgroundImage = img ? `url("${img.replace(/"/g, '%22')}")` : '';
        el.classList.toggle('is-monogram', !img);
        el.dataset.mono = (nombre.match(/[A-Z0-9]/gi) || ['?']).slice(0, 2).join('').toUpperCase();
    }
    const tabP = $('#mods-tab-plugins');
    if (tabP) tabP.hidden = !PLUGINS_DOMINIOS.test(S.dominio || '');
    if (tabP?.hidden && S.tab === 'plugins') activarTab('installed');
}

function pintarDock() {
    const e = S.estado;
    const dock = $('#mods-dock'), st = $('#mods-dock-state');
    if (!dock || !st) return;
    dock.hidden = !S.dominio;
    let cls = 'ok', txt = tx('aJour', 'Appliqué au jeu');
    if (!e?.mods?.length) { cls = 'idle'; txt = tx('rienAAppliquer', 'Aucun mod'); }
    else if (e.cambiosPendientes) { cls = 'pending'; txt = tx('aAppliquer', 'Changements à appliquer'); }
    else if (!e.desplegado) { cls = 'idle'; txt = tx('nonApplique', 'Non appliqué'); }
    st.dataset.etat = cls;
    st.querySelector('b').textContent = txt;
    $('#mods-deploy')?.classList.toggle('is-attention', cls === 'pending');
}

function modsFiltrados() {
    const mods = S.estado?.mods || [];
    const q = S.filtroLista.trim().toLowerCase();
    return mods.map((m, i) => ({ m, i })).filter(({ m }) => {
        if (q && !`${m.nombre} ${m.autor || ''}`.toLowerCase().includes(q)) return false;
        if (S.filtroEstado === 'activos' && !m.activo) return false;
        if (S.filtroEstado === 'inactivos' && m.activo) return false;
        if (S.filtroEstado === 'maj' && !S.updates[m.id]) return false;
        return true;
    });
}

function pintarLista() {
    const mods = S.estado?.mods || [];
    const vista = modsFiltrados();
    elEmpty.hidden = mods.length > 0;
    const fe = $('#mods-filter-empty');
    if (fe) fe.hidden = !(mods.length > 0 && vista.length === 0);
    elList.hidden = vista.length === 0;
    const hint = $('#mods-order-hint');
    if (hint) hint.hidden = mods.length < 2;
    const reordenable = !S.filtroLista && S.filtroEstado === 'todos';
    elList.classList.toggle('is-reorderable', reordenable);
    if (!vista.length) { elList.innerHTML = ''; return; }
    const F = 'class="mods-ico focusable" tabindex="0" data-gamepad-focus';
    elList.innerHTML = vista.map(({ m, i }) => {
        const upd = S.updates[m.id];
        const cf = S.estado?.conflictosPorMod?.[m.id];
        const meta = [
            m.version ? `v${esc(m.version)}` : null,
            m.autor ? esc(m.autor) : null,
            `${m.nFicheros} ${tx('fichiers', 'fichier(s)')}`,
            m.modId ? `Nexus #${esc(m.modId)}` : esc(tx('local', 'archive locale'))
        ].filter(Boolean).join(' · ');
        const badges = [
            m.fomod ? `<span class="mods-badge fomod">FOMOD</span>` : null,
            upd ? `<span class="mods-badge update">MAJ ${esc(upd.ultima)}</span>` : null,
            // [design] conflits : fichiers gagnés / perdus, clic = onglet Conflits
            cf && m.activo ? `<button type="button" class="mp-cf-badge focusable" tabindex="0" data-gamepad-focus data-act="voir-conflits" title="${esc(tx('plus.cfTitre', 'Fichiers gagnés / perdus face aux autres mods'))}">${cf.gana ? `<b>▲ ${cf.gana}</b>` : ''}${cf.pierde ? `<i>▼ ${cf.pierde}</i>` : ''}</button>` : null
        ].filter(Boolean).join(' ');
        const thumb = m.imagen
            ? `<img class="mods-thumb" src="${esc(m.imagen)}" alt="" loading="lazy" decoding="async">`
            : `<div class="mods-thumb placeholder">${ICO.puzzle}</div>`;
        return `<li class="mods-item ${m.activo ? '' : 'inactivo'}" data-id="${esc(m.id)}" data-index="${i}" ${reordenable ? 'draggable="true"' : ''}>
            <span class="m2-grip" aria-hidden="true">${reordenable ? ICO.grip : ''}</span>
            <span class="m2-rank" title="${esc(tx('plus.prioriteTitre', 'Priorité : le numéro le plus haut gagne'))}">${i + 1}</span>
            ${thumb}
            <div class="mods-info">
                <strong title="${esc(m.nombre)}">${esc(m.nombre)}</strong>
                <div class="mods-meta"><span>${meta}</span> ${badges}</div>
                ${m.nota ? `<div class="mp-note-line" title="${esc(m.nota)}">${ICO.note}<span>${esc(m.nota)}</span></div>` : ''}
            </div>
            <div class="mods-acc">
                <button type="button" ${F} data-act="up" ${i === 0 ? 'disabled' : ''} title="${esc(tx('monter', 'Monter'))}">${ICO.up}</button>
                <button type="button" ${F} data-act="down" ${i === mods.length - 1 ? 'disabled' : ''} title="${esc(tx('descendre', 'Descendre'))}">${ICO.down}</button>
                <button type="button" ${F} data-act="note" title="${esc(tx('plus.noteTitre', 'Note personnelle'))}">${ICO.note}</button>
                <button type="button" ${F} data-act="open" title="${esc(tx('plus.ouvrirDossierMod', 'Ouvrir le dossier du mod'))}">${ICO.folder}</button>
                <button type="button" class="mods-ico danger focusable" tabindex="0" data-gamepad-focus data-act="delete" title="${esc(tx('supprimer', 'Supprimer'))}">${ICO.trash}</button>
            </div>
            <label class="mods-switch" title="${esc(tx('activer', 'Activer / désactiver'))}">
                <input type="checkbox" class="focusable" data-gamepad-focus data-act="toggle" ${m.activo ? 'checked' : ''} aria-label="${esc(m.nombre)}">
                <span></span>
            </label>
        </li>`;
    }).join('');
}

function pintarPending() {
    const pend = S.estado?.pendientes || [];
    elPending.hidden = pend.length === 0;
    if (!pend.length) { elPending.innerHTML = ''; return; }
    elPending.innerHTML = pend.map((p) => `<div class="mods-pending-item">
        <span>🧩</span>
        <strong>${esc(p.nombre)}</strong>
        <span>${tx('fomodAttente', 'installation FOMOD en attente de tes choix')}</span>
        <span class="mods-toolbar-spacer"></span>
        <button type="button" class="mods-btn small primary focusable" tabindex="0" data-gamepad-focus data-act="fomod" data-id="${esc(p.id)}">${tx('configurer', 'Configurer')}</button>
        <button type="button" class="mods-btn small danger focusable" tabindex="0" data-gamepad-focus data-act="fomod-cancel" data-id="${esc(p.id)}">${tx('annuler', 'Annuler')}</button>
    </div>`).join('');
}

// ───────────────────────── Actions liste ─────────────────────────
async function accionLista(act, id, el) {
    const dominio = S.dominio;
    if (!dominio) return;
    if (act === 'toggle') {
        const r = await call('mods:actualizar', { dominio, id, activo: el.checked });
        if (r?.ok !== false) S.estado = r;
        pintar();
    } else if (act === 'up' || act === 'down') {
        const r = await call('mods:actualizar', { dominio, id, mover: act === 'up' ? -1 : 1 });
        if (r?.ok !== false) S.estado = r;
        pintar();
    } else if (act === 'note') {
        abrirNota(id);
    } else if (act === 'open') {
        await call('mods:abrirStaging', { dominio, id });
    } else if (act === 'delete') {
        const btn = el;
        if (btn.dataset.confirm !== '1') {
            btn.dataset.confirm = '1';
            btn.innerHTML = ICO.warn; btn.classList.add('is-confirm'); btn.title = tx('confirmerSuppr', 'Cliquer encore pour supprimer');
            setTimeout(() => { if (btn.isConnected) { delete btn.dataset.confirm; btn.innerHTML = ICO.trash; btn.classList.remove('is-confirm'); } }, 3000);
            return;
        }
        const r = await call('mods:eliminar', { dominio, id });
        if (r?.ok === false) setStatus(r.error, 'error');
        else { S.estado = r; pintar(); }
    }
}

// ───────────────────────── [design] Assistant FOMOD ─────────────────────────
// Étape par étape ; la logique (visibilité, types, drapeaux, fichiers) vit côté main (fomod.js),
// interrogée à chaque choix via « mods:fomodEvaluar ».
const elWizSteps = $('#mods-fomod-steps');
const elWizPreview = $('#mods-fomod-preview');
const elWizCount = $('#mods-fomod-count');
const elWizLogo = $('#mods-fomod-logo');
const UNICO = /^(SelectExactlyOne|SelectOne|SelectAtMostOne)$/i;
const TIPO_TXT = () => ({
    Required: tx('plus.requis', 'Requis'), Recommended: tx('plus.recommande', 'Recommandé'),
    NotUsable: tx('plus.indisponible', 'Indisponible'), CouldBeUsable: tx('plus.peutServir', 'Peut servir')
});
const REGLE_TXT = (tipo) => ({
    SelectExactlyOne: tx('exactementUn', 'exactement un'), SelectOne: tx('exactementUn', 'exactement un'),
    SelectAtMostOne: tx('plus.auPlusUn', 'au plus un'), SelectAtLeastOne: tx('auMoinsUn', 'au moins un'),
    SelectAll: tx('plus.tous', 'tous inclus'), SelectAny: tx('plus.auChoix', 'au choix')
}[tipo] || tipo);

function pasosVisibles() { return (S.wiz?.visibles || []).map((v, i) => (v ? i : -1)).filter((i) => i >= 0); }

async function abrirFomod(id) {
    if (!S.dominio) return;
    const r = await call('mods:fomodDatos', { dominio: S.dominio, id });
    if (r?.ok === false || !r?.fomod) { setStatus(r?.error || tx('fomodIntrouvable', 'Options FOMOD introuvables.'), 'error'); return; }
    S.wiz = { id, nombre: r.nombre, fomod: r.fomod, imagenes: r.imagenes || {}, sel: r.seleccion, visibles: r.visibles, tipos: r.tipos,
        errores: r.errores || {}, dependenciasOk: r.dependenciasOk !== false, paso: 0, foco: null, nFicheros: null };
    S.fomod = { id };   // compat : drapeau « assistant ouvert »
    S.wiz.paso = pasosVisibles()[0] ?? -1;
    const f = r.fomod;
    elFomodSub.textContent = [r.nombre, f.moduleName && f.moduleName !== r.nombre ? f.moduleName : null, f.info?.version ? 'v' + f.info.version : null, f.info?.autor].filter(Boolean).join(' · ');
    const logo = f.imagen && S.wiz.imagenes[f.imagen];
    if (elWizLogo) { elWizLogo.style.backgroundImage = logo ? `url("${versUrl(logo).replace(/"/g, '%22')}")` : ''; elWizLogo.hidden = !logo; }
    elFomodVeil.hidden = false;
    await evaluarWiz();
    requestAnimationFrame(() => {
        (elFomodBody.querySelector('.mp-opt:not([aria-disabled="true"])') || $('#mods-fomod-install'))?.focus({ preventScroll: true });
        window.gamepadManager?.updateNavigableElements?.();
    });
}

async function evaluarWiz() {
    const w = S.wiz;
    if (!w) return;
    const r = await call('mods:fomodEvaluar', { dominio: S.dominio, id: w.id, seleccion: w.sel });
    if (S.wiz !== w) return;
    if (r?.ok !== false) {
        Object.assign(w, { sel: r.seleccion, visibles: r.visibles, tipos: r.tipos, errores: r.errores || {}, dependenciasOk: r.dependenciasOk !== false, nFicheros: r.nFicheros });
        // L'étape courante a pu disparaître (drapeau changé) : on se recale sur la plus proche.
        const vis = pasosVisibles();
        if (w.paso >= 0 && !vis.includes(w.paso)) w.paso = vis.filter((i) => i < w.paso).pop() ?? vis[0] ?? -1;
    }
    pintarFomod();
}

function pluginEnFoco() {
    const w = S.wiz;
    if (!w || w.paso < 0) return null;
    const step = w.fomod.steps[w.paso];
    if (w.foco) return { ...w.foco, p: step?.grupos?.[w.foco.g]?.plugins?.[w.foco.p] };
    for (const [gi, g] of (step?.grupos || []).entries()) {
        const pi = w.sel?.[w.paso]?.[gi]?.[0];
        if (pi !== undefined) return { g: gi, p: g.plugins[pi] };
    }
    return null;
}

function pintarPreview() {
    const w = S.wiz;
    if (!w || !elWizPreview) return;
    const foco = pluginEnFoco();
    const f = w.fomod;
    const p = foco?.p;
    const img = p?.imagen ? w.imagenes[p.imagen] : (f.imagen ? w.imagenes[f.imagen] : null);
    const titulo = p?.nombre || f.info?.nombre || f.moduleName || w.nombre;
    const texto = p ? (p.descripcion || '') : (f.info?.descripcion || '');
    elWizPreview.innerHTML = `
        ${img ? `<div class="mp-wiz-img" style="background-image:url('${esc(versUrl(img)).replace(/'/g, '%27')}')"></div>` : `<div class="mp-wiz-img is-empty">${ICO.puzzle}</div>`}
        <h3>${esc(titulo)}</h3>
        ${texto ? `<p>${esc(texto)}</p>` : `<p class="is-muted">${esc(tx('plus.pasDeDescription', 'Pas de description.'))}</p>`}`;
}

function pintarFomod() {
    const w = S.wiz;
    if (!w) return;
    const vis = pasosVisibles();
    const steps = w.fomod.steps || [];
    const pos = vis.indexOf(w.paso);
    if (elWizSteps) {
        elWizSteps.hidden = vis.length < 2;
        elWizSteps.innerHTML = vis.map((si, k) => `<li class="${k < pos ? 'is-done' : ''} ${si === w.paso ? 'is-current' : ''}"><i>${k + 1}</i><span>${esc(steps[si]?.nombre || tx('etape', 'Étape') + ' ' + (k + 1))}</span></li>`).join('');
    }
    const aviso = w.dependenciasOk ? '' : `<p class="mp-wiz-warn">${ICO.warn}<span>${esc(tx('plus.depsManquantes', 'Ce mod indique des fichiers requis absents du jeu. Tu peux quand même l’installer.'))}</span></p>`;
    if (w.paso < 0) {
        elFomodBody.innerHTML = aviso + `<p class="mods-panel-hint">${esc(tx('fomodSansChoix', 'Ce mod n’a pas d’options à choisir. Les fichiers requis seront installés.'))}</p>`;
    } else {
        const step = steps[w.paso];
        const T = TIPO_TXT();
        elFomodBody.innerHTML = aviso + (step.grupos || []).map((g, gi) => {
            const unico = UNICO.test(g.tipo || '');
            const sel = w.sel?.[w.paso]?.[gi] || [];
            const tipos = w.tipos?.[w.paso]?.[gi] || [];
            const err = w.errores?.[`${w.paso}:${gi}`];
            return `<section class="mp-wiz-group" role="${unico ? 'radiogroup' : 'group'}" aria-label="${esc(g.nombre)}">
                <header><h4>${esc(g.nombre)}</h4><span>${esc(REGLE_TXT(g.tipo || 'SelectAny'))}</span></header>
                ${err ? `<p class="mp-wiz-err">${esc(err === 'auPlusUn' ? tx('plus.auPlusUn', 'au plus un') : tx(err, err))}</p>` : ''}
                ${(g.plugins || []).map((p, pi) => {
                    const t = tipos[pi] || 'Optional';
                    const on = sel.includes(pi);
                    const bloqueado = t === 'NotUsable' || t === 'Required' || /^SelectAll$/i.test(g.tipo || '');
                    return `<button type="button" class="mp-opt focusable ${on ? 'is-on' : ''}" tabindex="0" data-gamepad-focus
                        role="${unico ? 'radio' : 'checkbox'}" aria-checked="${on}" ${bloqueado ? 'aria-disabled="true"' : ''}
                        data-g="${gi}" data-p="${pi}" data-tipo="${esc(t)}">
                        <span class="mp-opt-mark ${unico ? 'is-radio' : ''}" aria-hidden="true"></span>
                        <span class="mp-opt-txt"><b>${esc(p.nombre)}</b>${p.descripcion ? `<small>${esc(p.descripcion.split('\n')[0])}</small>` : ''}</span>
                        ${T[t] ? `<em class="mp-opt-tag" data-tipo="${esc(t)}">${esc(T[t])}</em>` : ''}
                    </button>`;
                }).join('')}
            </section>`;
        }).join('');
    }
    const ultimo = pos === vis.length - 1 || w.paso < 0;
    $('#mods-fomod-prev').hidden = pos <= 0;
    $('#mods-fomod-next').hidden = ultimo;
    $('#mods-fomod-install').hidden = !ultimo;
    if (elWizCount) elWizCount.textContent = w.nFicheros != null ? `${w.nFicheros} ${tx('plus.entreesInstallees', 'élément(s) à installer')}` : '';
    pintarPreview();
}

async function clicOpcion(btn) {
    const w = S.wiz;
    if (!w || btn.getAttribute('aria-disabled') === 'true') return;
    const gi = Number(btn.dataset.g), pi = Number(btn.dataset.p);
    const g = w.fomod.steps[w.paso]?.grupos?.[gi];
    if (!g) return;
    const actual = new Set(w.sel?.[w.paso]?.[gi] || []);
    if (UNICO.test(g.tipo || '')) {
        const ya = actual.has(pi);
        actual.clear();
        if (!ya || !/^SelectAtMostOne$/i.test(g.tipo)) actual.add(pi);
    } else if (actual.has(pi)) actual.delete(pi); else actual.add(pi);
    w.sel[w.paso] = w.sel[w.paso] || {};
    w.sel[w.paso][gi] = [...actual].sort((a, b) => a - b);
    w.foco = { g: gi, p: pi };
    await evaluarWiz();
    elFomodBody.querySelector(`.mp-opt[data-g="${gi}"][data-p="${pi}"]`)?.focus({ preventScroll: true });
}

function moverPaso(d) {
    const w = S.wiz;
    if (!w) return;
    const vis = pasosVisibles();
    const k = vis.indexOf(w.paso) + d;
    if (k < 0 || k >= vis.length) return;
    w.paso = vis[k];
    w.foco = null;
    pintarFomod();
    elFomodBody.scrollTop = 0;
    requestAnimationFrame(() => (elFomodBody.querySelector('.mp-opt:not([aria-disabled="true"])') || $(d > 0 ? '#mods-fomod-next' : '#mods-fomod-prev'))?.focus({ preventScroll: true }));
}

function cerrarFomod() { elFomodVeil.hidden = true; S.fomod = null; S.wiz = null; }

async function instalarFomod() {
    if (!S.wiz) return;
    setStatus(tx('installation', 'Installation…'), 'info');
    const btn = $('#mods-fomod-install');
    if (btn) btn.disabled = true;
    const r = await call('mods:fomodInstalar', { dominio: S.dominio, id: S.wiz.id, seleccion: S.wiz.sel });
    if (btn) btn.disabled = false;
    if (r?.ok === false) { setStatus(r.error, 'error'); return; }
    cerrarFomod();
    S.estado = r;
    pintar();
    setStatus(tx('fomodInstalle', 'Mod installé avec les options choisies. Applique-le au jeu quand tu veux.'), 'ok');
}

// ───────────────────────── [design] Conflits regroupés + priorité ─────────────────────────
async function cargarConflictos() {
    if (!S.dominio) return;
    const r = await call('mods:conflictosGrupos', { dominio: S.dominio });
    S.conflictos = Array.isArray(r) ? r : [];
    $('#count-conflicts').textContent = String(S.conflictos.length);
    elConflictsEmpty.hidden = S.conflictos.length > 0;
    elConflicts.innerHTML = S.conflictos.map((c) => `
        <div class="mods-conflict mp-conf">
            <div class="mp-conf-head">
                <div class="mp-conf-pair">
                    <span class="mp-conf-win" title="${esc(tx('plus.gagnant', 'Gagnant'))}">▲ ${esc(c.gana.nombre)}</span>
                    <span class="mp-conf-vs">${esc(tx('plus.lemportesur', 'l’emporte sur'))}</span>
                    <span class="mp-conf-lose">${esc(c.pierde.nombre)}</span>
                </div>
                <span class="mp-conf-n">${c.ficheros.length} ${esc(tx('fichiers', 'fichier(s)'))}</span>
                <button type="button" class="mods-btn small ghost focusable" tabindex="0" data-gamepad-focus data-act="priorizar" data-mod="${esc(c.pierde.id)}" data-sobre="${esc(c.gana.id)}">${esc(tx('plus.faireGagner', 'Faire gagner'))} ${esc(c.pierde.nombre)}</button>
            </div>
            <details class="mp-conf-files">
                <summary class="focusable" tabindex="0" data-gamepad-focus>${esc(tx('plus.voirFichiers', 'Voir les fichiers'))}</summary>
                <ul>${c.ficheros.slice(0, 400).map((f) => `<li><code>${esc(f)}</code><b>${esc(c.gana.nombre)}</b></li>`).join('')}${c.ficheros.length > 400 ? `<li class="is-muted">… +${c.ficheros.length - 400}</li>` : ''}</ul>
            </details>
        </div>`).join('');
}

// ───────────────────────── Profils ─────────────────────────
function pintarProfiles() {
    const perfiles = S.estado?.perfiles || [];
    elProfilesEmpty.hidden = perfiles.length > 0;
    elProfiles.innerHTML = perfiles.map((n) => `
        <div class="mods-profile ${S.estado.perfilActivo === n ? 'activo' : ''}">
            <div>
                <strong>${esc(n)}</strong>
                ${S.estado.perfilActivo === n ? `<div class="mods-meta">${tx('actif', 'actif')}</div>` : ''}
            </div>
            <span class="mods-toolbar-spacer"></span>
            <button type="button" class="mods-btn small primary" data-act="profile-load" data-name="${esc(n)}">${tx('charger', 'Charger')}</button>
            <button type="button" class="mods-btn small danger" data-act="profile-delete" data-name="${esc(n)}">${tx('supprimer', 'Supprimer')}</button>
        </div>`).join('');
}

// ───────────────────────── Plugins ─────────────────────────
async function cargarPlugins() {
    if (!S.dominio) return;
    if (!S.estado?.pluginsSoportados) {
        elPlugins.innerHTML = '';
        elPluginsEmpty.hidden = false;
        elPluginsEmpty.querySelector('p').textContent = tx('pluginsNonSupporte', 'Ce jeu n’utilise pas de liste de plugins (.esp/.esm/.esl).');
        return;
    }
    const r = await call('mods:ordenAuto', { dominio: S.dominio });
    if (r?.ok === false) {
        elPlugins.innerHTML = '';
        elPluginsEmpty.hidden = false;
        elPluginsEmpty.querySelector('p').textContent = r.error || '';
        return;
    }
    S.plugins = r.plugins || [];
    const guardado = (S.estado?.ordenPlugins || []).filter((n) => S.plugins.includes(n));
    const orden = [...guardado];
    for (const n of (r.orden || [])) if (!orden.includes(n)) orden.push(n);
    S.ordenPlugins = orden;
    elPluginsEmpty.hidden = S.plugins.length > 0;
    if (!S.plugins.length) {
        const p = elPluginsEmpty.querySelector('p');
        if (p) p.textContent = tx('aucunPluginTexte', 'Les mods actifs ne contiennent pas de fichier .esp/.esm/.esl, ou ce jeu n’utilise pas de liste de plugins.');
    }
    pintarPlugins();
}

function pintarPlugins() {
    elPlugins.innerHTML = S.ordenPlugins.map((n, i) => `
        <li data-name="${esc(n)}">
            <code>${esc(n)}</code>
            ${/\.esm$/i.test(n) ? '<span class="mods-badge">MASTER</span>' : ''}
            <button type="button" class="mods-ico" data-act="plug-up" data-name="${esc(n)}" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="mods-ico" data-act="plug-down" data-name="${esc(n)}" ${i === S.ordenPlugins.length - 1 ? 'disabled' : ''}>↓</button>
        </li>`).join('');
}

// ───────────────────────── Navigateur Nexus ─────────────────────────
async function cargarNexus(tipo) {
    if (!S.dominio) return;
    S.nexusTipo = tipo || 'trending';
    elNexusNote.textContent = '';
    delete elNexusNote.dataset.tipo;
    elGrid.innerHTML = '';
    elBrowseEmpty.hidden = true;
    // Nexus ne référence pas tous les jeux : inutile d'appeler une page qui n'existe pas.
    if (S.juegoActual?.sinNexus) {
        elBrowseEmpty.hidden = false;
        elBrowseEmptyText.textContent = tx('sansNexus', 'Nexus Mods ne référence pas ce jeu. Tu peux quand même installer des archives avec « Installer une archive ».');
        return;
    }
    const claveCache = S.busqueda ? `q:${S.busqueda}:${S.nexusTipo}` : S.nexusTipo;
    const cache = S.nexusCache[claveCache];
    if (cache) { S.nexusLista = cache; pintarNexus(); return; }
    elNexusNote.textContent = tx('chargement', 'Chargement du catalogue Nexus…');
    const pedido = S.busqueda;
    const r = S.busqueda && tipo !== 'seguidos'
        ? await call('mods:nexusBuscar', { dominio: S.dominio, q: S.busqueda, tri: tipo })
        : tipo === 'seguidos'
            ? await call('mods:nexusSeguidos', { dominio: S.dominio })
            : await call('mods:nexusLista', { dominio: S.dominio, tipo });
    if (pedido !== S.busqueda || tipo !== S.nexusTipo) return;   // réponse périmée
    if (r?.ok === false) {
        if (r.code === 'SIN_CLAVE') { pintarSansCle(); return; }
        elNexusNote.textContent = r.error || tx('erreurNexus', 'Impossible de charger le catalogue.');
        elNexusNote.dataset.tipo = 'error';
        elBrowseEmpty.hidden = false;
        elBrowseEmptyText.textContent = r.error || '';
        return;
    }
    S.nexusLista = Array.isArray(r) ? r : [];
    S.nexusCache[claveCache] = S.nexusLista;
    if (!S.nexusLista.length) {
        elBrowseEmpty.hidden = false;
        elBrowseEmptyText.textContent = tx('aucunResultat', 'Aucun mod à afficher pour cette liste.');
        return;
    }
    pintarNexus();
}

// Sans clé API : au lieu d'un écran vide, un parcours clair — la clé est gratuite,
// et l'installation d'archives locales marche déjà sans rien configurer.
function pintarSansCle() {
    elNexusNote.textContent = '';
    delete elNexusNote.dataset.tipo;
    elBrowseEmpty.hidden = true;
    const jeu = S.juegoActual?.nombre || S.dominio || '';
    elGrid.innerHTML = `
    <div class="mods-onboard">
        <div class="mods-onboard-head">
            <span class="mods-onboard-icon" aria-hidden="true">🔑</span>
            <div>
                <h3>${esc(tx('cleTitre', 'Active le catalogue Nexus — c’est gratuit'))}</h3>
                <p>${esc(tx('cleIntro', 'Une clé API personnelle débloque la recherche et l’installation en un clic. Elle reste sur ce PC et ne sert qu’à Nexus.'))}</p>
                ${jeu ? `<span class="mods-onboard-game">${esc(jeu)}</span>` : ''}
            </div>
        </div>
        <ol class="mods-onboard-steps">
            <li>
                <i>1</i>
                <div><b>${esc(tx('cleEtape1Titre', 'Ouvre tes clés API Nexus'))}</b>
                <span>${esc(tx('cleEtape1', 'Connecte-toi puis Account › API Keys, ou clique ci-dessous.'))}</span></div>
                <button type="button" class="mods-btn small ghost focusable" data-gamepad-focus data-act="onboard-keys">${esc(tx('cleOuvrirCles', 'Ouvrir Nexus'))}</button>
            </li>
            <li>
                <i>2</i>
                <div><b>${esc(tx('cleEtape2Titre', 'Crée une clé'))}</b>
                <span>${esc(tx('cleEtape2', 'Clique sur « Create API Key » et copie la clé (elle commence par un long code).'))}</span></div>
            </li>
            <li>
                <i>3</i>
                <div><b>${esc(tx('cleEtape3Titre', 'Colle-la dans Réglages › Nexus Mods'))}</b>
                <span>${esc(tx('cleEtape3', 'Reviens ensuite ici : le catalogue se charge tout seul.'))}</span></div>
                <button type="button" class="mods-btn small primary focusable" data-gamepad-focus data-act="onboard-settings">${esc(tx('cleOuvrirReglages', 'Ouvrir les réglages'))}</button>
            </li>
        </ol>
        <div class="mods-onboard-foot">
            <button type="button" class="mods-btn small ghost focusable" data-gamepad-focus data-act="onboard-nexus">${esc(tx('cleVoirJeu', 'Voir le jeu sur Nexus'))}</button>
            <p>${esc(tx('cleSansCle', 'Sans clé, tu peux déjà installer n’importe quelle archive .zip, .7z ou .rar avec « Installer une archive ».'))}</p>
        </div>
    </div>`;
}

function pintarNexus() {
    // [design] sans clé : catalogue public + navigateur Nexus intégré pour télécharger
    if (S.nexusLista[0]?.sinClave) { elNexusNote.textContent = tx('plus.catalogPublic', 'Catalogue public Nexus Mods, sans clé API. « Installer » ouvre Nexus dans l’app : connecte-toi une fois, puis « Slow download » installe le mod ici.'); elNexusNote.dataset.tipo = 'info'; }
    const lista = S.nexusLista;
    elBrowseEmpty.hidden = lista.length > 0;
    if (!lista.length) { elGrid.innerHTML = ''; elBrowseEmptyText.textContent = S.busqueda ? tx('plus.aucunResultatRecherche', 'Aucun mod ne correspond à cette recherche.') : tx('aucunResultat', 'Aucun mod à afficher pour cette liste.'); return; }
    const instalados = new Set((S.estado?.mods || []).map((m) => String(m.modId || '')).filter(Boolean));
    elGrid.innerHTML = lista.map((m) => {
        const src = m.miniatura || m.imagen;
        const cover = src
            ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async">
               <div class="mods-cover-fallback" hidden>🧩</div>`
            : `<div class="mods-cover-fallback">🧩</div>`;
        const ya = instalados.has(String(m.modId));
        return `<article class="mods-card" data-mod="${esc(m.modId)}">
            <div class="mods-cover">${cover}${m.version ? `<span class="mods-rank">v${esc(m.version)}</span>` : ''}${ya ? `<span class="mp-installed">${esc(tx('plus.installe', 'Installé'))}</span>` : ''}</div>
            <div class="mods-card-body">
                <h3 title="${esc(m.nombre)}">${esc(m.nombre)}</h3>
                <div class="mods-author">${esc(m.autor || tx('auteurInconnu', 'Auteur inconnu'))}${m.categoria ? ` · ${esc(m.categoria)}` : ''}</div>
                <p class="mods-summary">${esc(m.resume || '')}</p>
                <div class="mods-stats">
                    <span title="${esc(tx('plus.telechargements', 'Téléchargements'))}">⬇ ${fmt(m.descargas)}</span>
                    <span title="${esc(tx('plus.soutiens', 'Soutiens (endorsements)'))}">♥ ${fmt(m.endorsements)}</span>
                    ${m.actualizado ? `<span>${new Date(m.actualizado).toLocaleDateString()}</span>` : ''}
                </div>
                <div class="mods-card-foot">
                    <button type="button" class="mods-btn small primary focusable" tabindex="0" data-gamepad-focus data-act="nexus-install" data-mod="${esc(m.modId)}">${ya ? tx('plus.reinstaller', 'Réinstaller') : tx('installer', 'Installer')}</button>
                    <button type="button" class="mods-btn small ghost focusable" tabindex="0" data-gamepad-focus data-act="nexus-open" data-mod="${esc(m.modId)}">${tx('voir', 'Voir')}</button>
                </div>
            </div>
        </article>`;
    }).join('');
}

async function instalarDesdeNexus(modId, fileId) {
    if (!S.dominio) return;
    setStatus(tx('telechargement', 'Téléchargement depuis Nexus…'), 'info');
    elDetailVeil.hidden = true;
    const r = await call('mods:nexusInstalar', { dominio: S.dominio, modId, fileId });
    if (r?.ok === false) {
        if (r.code === 'PREMIUM' && r.url) {
            setStatus(r.error, 'error');
            if (confirm(r.error + '\n\n' + tx('ouvrirPage', 'Ouvrir la page du mod sur Nexus ?'))) {
                call('mods:abrirNexus', { dominio: S.dominio, url: r.url });
            }
        } else setStatus(r.error, 'error');
        return;
    }
    if (r?.navegador) {
        setStatus(tx('plus.navOuvert', 'Nexus est ouvert dans une fenêtre : connecte-toi si besoin, puis clique « Slow download ». Le mod s’installera ici.'), 'info');
        return;
    }
    if (r?.fomodPendiente) {
        S.estado = await call('mods:estado', { dominio: S.dominio });
        pintar();
        abrirFomod(r.id);
        return;
    }
    S.estado = r;
    pintar();
    setStatus(tx('installe', 'Mod installé. Applique-le au jeu quand tu veux.'), 'ok');
}

// ───────────────────────── Fiche Nexus ─────────────────────────
async function abrirDetalle(modId) {
    if (!S.dominio) return;
    S.detalle = { modId, mod: null, archivos: [] };
    elDetailTitle.textContent = tx('chargementTitre', 'Chargement…');
    elDetailSub.textContent = '';
    elDetailBody.innerHTML = `<p class="mods-panel-hint">${esc(tx('chargement', 'Chargement…'))}</p>`;
    elDetailVeil.hidden = false;
    const r = await call('mods:nexusMod', { dominio: S.dominio, modId });
    if (r?.ok === false) {
        elDetailTitle.textContent = tx('erreurNexus', 'Impossible de charger la fiche.');
        elDetailBody.innerHTML = `<p class="mods-panel-hint">${esc(r.error || '')}</p>`;
        return;
    }
    S.detalle = { modId, mod: r.mod || null, archivos: r.archivos || [] };
    pintarDetalle();
}

function pintarDetalle() {
    const d = S.detalle;
    if (!d?.mod) return;
    const m = d.mod;
    elDetailTitle.textContent = m.nombre || `#${d.modId}`;
    elDetailSub.textContent = [m.autor ? `par ${m.autor}` : null, m.version ? `v${m.version}` : null, m.categoria].filter(Boolean).join(' · ');
    const archivos = [...(d.archivos || [])].sort((a, b) => (b.principal ? 1 : 0) - (a.principal ? 1 : 0));
    elDetailBody.innerHTML = `
        <div class="mods-detail-hero">
            ${m.imagen ? `<img src="${esc(m.imagen)}" alt="" loading="lazy">` : ''}
            <div>
                <p class="mods-detail-desc">${esc(m.resume || '')}</p>
                <div class="mods-detail-meta">
                    <span>⬇ ${fmt(m.descargas)}</span>
                    <span>♥ ${fmt(m.endorsements)}</span>
                    ${m.actualizado ? `<span>${new Date(m.actualizado).toLocaleDateString()}</span>` : ''}
                </div>
            </div>
        </div>
        ${m.descripcion ? `<p class="mods-detail-desc">${esc(String(m.descripcion).slice(0, 4000))}</p>` : ''}
        <div>
            <h3 class="mods-fomod-step">${esc(tx('fichiersDispo', 'Fichiers disponibles'))}</h3>
            <div class="mods-files">
                ${archivos.length ? archivos.map((f) => `
                    <div class="mods-file">
                        <div class="mods-file-name">
                            <strong>${esc(f.nombre)}</strong>
                            <span>${esc([f.categoria, f.version ? 'v' + f.version : null].filter(Boolean).join(' · '))}</span>
                        </div>
                        <span class="mods-file-size">${f.tamano ? (f.tamano / 1024).toFixed(1) + ' Mo' : ''}</span>
                        <button type="button" class="mods-btn small primary focusable" tabindex="0" data-gamepad-focus data-file="${esc(f.fileId)}">
                            ${esc(tx('telecharger', 'Télécharger'))}
                        </button>
                    </div>`).join('') : `<p class="mods-panel-hint">${esc(tx('aucunFichier', 'Aucun fichier téléchargeable.'))}</p>`}
            </div>
        </div>`;
}

// ───────────────────────── Onglets ─────────────────────────
function activarTab(tab) {
    S.tab = tab;
    document.querySelectorAll('#mods-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.mods-panel').forEach((p) => {
        const on = p.dataset.panel === tab;
        p.classList.toggle('active', on);
        p.hidden = !on;
    });
    if (tab === 'browse' && !S.nexusLista.length) cargarNexus(S.nexusTipo);
    if (tab === 'conflicts') cargarConflictos();
    if (tab === 'plugins') cargarPlugins();
}

// ───────────────────────── Événements ─────────────────────────
document.getElementById('mods-tabs')?.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-tab]');
    if (b) activarTab(b.dataset.tab);
});

elSelect?.addEventListener('change', () => seleccionar(elSelect.value));

$('#mods-install-archive')?.addEventListener('click', async () => {
    if (!S.dominio) return;
    setStatus(tx('installation', 'Installation…'), 'info');
    const r = await call('mods:instalarArchivo', { dominio: S.dominio });
    if (r?.ok === false) { setStatus(r.error, 'error'); return; }
    if (r?.cancelado) { setStatus(''); return; }
    if (r?.fomodPendiente) { S.estado = await call('mods:estado', { dominio: S.dominio }); pintar(); abrirFomod(r.id); return; }
    if (r?.mods) { S.estado = r; pintar(); setStatus(tx('installe', 'Mod installé. Applique-le au jeu quand tu veux.'), 'ok'); }
});

$('#mods-deploy')?.addEventListener('click', async () => {
    if (!S.dominio) return;
    if (!S.estado?.carpetaJuego) { setStatus(tx('choisirDossier', 'Choisis d’abord le dossier du jeu avec « Dossier ».'), 'error'); return; }
    setStatus(tx('application', 'Application des mods…'), 'info');
    const r = await call('mods:desplegar', { dominio: S.dominio });
    if (r?.ok === false) { setStatus(r.error, 'error'); return; }
    S.estado = r;
    pintar();
    const parts = [`${r.copiados} ${tx('fichiers', 'fichier(s)')}`];
    if (r.enlaces) parts.push(`${r.enlaces} ${tx('liensDurs', 'lien(s) dur(s)')}`);
    if (r.respaldados) parts.push(`${r.respaldados} ${tx('sauvegardes', 'sauvegardé(s)')}`);
    if (r.avisos?.length) parts.push(`${r.avisos.length} ${tx('avertissements', 'avertissement(s)')}`);
    setStatus(`${tx('applique', 'Mods appliqués')} : ${parts.join(' · ')}`, 'ok');
});

$('#mods-withdraw')?.addEventListener('click', async () => {
    if (!S.dominio) return;
    if (!confirm(tx('confirmerRetrait', 'Retirer tous les mods déployés et restaurer les fichiers d’origine du jeu ?'))) return;
    const r = await call('mods:retirar', { dominio: S.dominio });
    if (r?.ok === false) { setStatus(r.error, 'error'); return; }
    S.estado = r;
    pintar();
    setStatus(tx('retire', 'Mods retirés : le jeu est revenu à son état d’origine.'), 'ok');
});

$('#mods-open-folder')?.addEventListener('click', async () => {
    if (!S.dominio) return;
    if (!S.estado?.carpetaJuego) {
        const r = await call('mods:setCarpeta', { dominio: S.dominio, elegir: true });
        if (r?.ok === false) { setStatus(r.error, 'error'); return; }
        S.estado = r;
        pintar();
        return;
    }
    call('mods:abrirCarpeta', { dominio: S.dominio });
});

$('#mods-check-updates')?.addEventListener('click', async () => {
    if (!S.dominio) return;
    setStatus(tx('verification', 'Vérification des mises à jour…'), 'info');
    const r = await call('mods:actualizaciones', { dominio: S.dominio });
    if (r?.ok === false) { setStatus(r.error, 'error'); return; }
    S.updates = r || {};
    pintarLista();
    const n = Object.keys(S.updates).length;
    setStatus(n ? `${n} ${tx('majDispo', 'mise(s) à jour disponible(s).')}` : tx('aucuneMaj', 'Tous les mods sont à jour.'), n ? 'info' : 'ok');
});

// « + » : ajouter un jeu déjà installé sur le disque, à partir de son dossier.
// Le domaine Nexus et le nom sont déduits, jamais demandés.
$('#mods-add-game')?.addEventListener('click', async () => {
    const r = await call('mods:elegirJuego').catch(() => null);
    if (r?.ok === false) { setStatus(r.error, 'error'); return; }
    if (!r || r.cancelado) return;
    await cargarJuegos();
    seleccionar(r.dominio, { autoCarpeta: true });
    setStatus(r.sinNexus
        ? tx('ajouteSansNexus', 'Jeu ajouté. Nexus ne le référence pas : utilise les archives locales.')
        : `${tx('ajoute', 'Jeu ajouté')} : ${r.nombre} (${r.dominio})`, 'ok');
});

// « ⟳ » : relancer la détection (nouveau jeu installé depuis l'ouverture).
$('#mods-rescan')?.addEventListener('click', async () => {
    await cargarJuegos({ forzar: true });
    setStatus(`${S.juegos.length} ${tx('jeuxDetectes', 'jeu(x) détecté(s) sur ce PC.')}`, 'ok');
});

// Application automatique après chaque installation (comme Vortex).
const elAuto = $('#mods-auto-deploy');
elAuto?.addEventListener('change', async () => {
    const r = await call('mods:setAutoDesplegar', { activo: elAuto.checked }).catch(() => null);
    const v = r?.ok === false ? null : r?.autoDesplegar;
    if (v === null) { elAuto.checked = !elAuto.checked; return; }
    setStatus(v ? tx('autoActive', 'Application automatique activée.') : tx('autoDesactive', 'Application manuelle : pense à « Appliquer ».'), 'info');
});

$('#mods-open-nexus')?.addEventListener('click', () => {
    call('mods:nexusNavegador', { dominio: S.juegoActual?.sinNexus ? null : S.dominio });
    mostrarRepliExterne();
});

// [rework] Repli de connexion : Nexus dans le navigateur du système + bouton « Mod Manager Download » (nxm://).
// Affiché dès que la fenêtre intégrée s'ouvre (le captcha peut y échouer : « échec de la vérification »).
let urlRepli = null;
function mostrarRepliExterne(url = null) {
    urlRepli = url || urlRepli;
    const box = $('#mods-nexus-externe');
    if (box) box.hidden = false;
}
$('#mods-nexus-externe-btn')?.addEventListener('click', async () => {
    const txt = $('#mods-nexus-externe-txt');
    const r = await call('mods:nexusExterno', { dominio: S.juegoActual?.sinNexus ? null : S.dominio, url: urlRepli }).catch((e) => ({ ok: false, error: String(e?.message || e) }));
    if (!txt) return;
    if (r?.ok && r.nxmActivo) {
        txt.textContent = r.activado
            ? tx('plus.externeActive', 'Nexus est ouvert dans ton navigateur. Liens « Mod Manager Download » activés pour Project Lightning : connecte-toi, puis clique « Mod Manager Download » sur le fichier voulu, le mod s’installera ici.')
            : tx('plus.externeOk', 'Nexus est ouvert dans ton navigateur : connecte-toi, puis clique « Mod Manager Download » sur le fichier voulu, le mod s’installera ici.');
        txt.dataset.tipo = 'ok';
    } else if (r?.ok) {
        txt.textContent = r.conflicto
            ? `${tx('plus.externeConflit', 'Nexus est ouvert dans ton navigateur, mais les liens « Mod Manager Download » sont gérés par')} ${r.conflicto}. ${tx('plus.externeConflit2', 'Active-les pour Project Lightning dans Paramètres › Nexus Mods pour que les mods s’installent ici.')}`
            : tx('plus.externeSansNxm', 'Nexus est ouvert dans ton navigateur. Active « Liens Mod Manager Download » dans Paramètres › Nexus Mods pour que les mods s’installent ici.');
        txt.dataset.tipo = 'error';
    } else {
        txt.textContent = r?.error || tx('plus.externeErreur', 'Impossible d’ouvrir le navigateur.');
        txt.dataset.tipo = 'error';
    }
});

$('#mods-sorts')?.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-sort]');
    if (!b) return;
    document.querySelectorAll('#mods-sorts button').forEach((x) => x.classList.toggle('active', x === b));
    S.nexusLista = [];
    cargarNexus(b.dataset.sort);
});

// [design] recherche côté Nexus (API publique), avec un court délai de frappe
let tBusqueda = 0;
$('#mods-search-input')?.addEventListener('input', (ev) => {
    clearTimeout(tBusqueda);
    const q = ev.target.value.trim();
    tBusqueda = setTimeout(() => {
        const nq = q.length >= 2 ? q : '';
        if (nq === S.busqueda) return;
        S.busqueda = nq; S.filtro = nq;
        S.nexusLista = [];
        cargarNexus(S.nexusTipo === 'seguidos' ? 'populares' : S.nexusTipo);
    }, 420);
});

$('#mods-fomod-close')?.addEventListener('click', cerrarFomod);
$('#mods-fomod-cancel')?.addEventListener('click', cerrarFomod);
$('#mods-fomod-install')?.addEventListener('click', instalarFomod);
$('#mods-fomod-next')?.addEventListener('click', () => moverPaso(1));
$('#mods-fomod-prev')?.addEventListener('click', () => moverPaso(-1));
elFomodBody?.addEventListener('click', (ev) => { const b = ev.target.closest('.mp-opt'); if (b) clicOpcion(b); });
// Aperçu : l'option survolée ou sélectionnée à la manette s'affiche à droite.
for (const evn of ['focusin', 'mouseover']) elFomodBody?.addEventListener(evn, (ev) => {
    const b = ev.target.closest?.('.mp-opt');
    if (!b || !S.wiz) return;
    const f = { g: Number(b.dataset.g), p: Number(b.dataset.p) };
    if (S.wiz.foco?.g === f.g && S.wiz.foco?.p === f.p) return;
    S.wiz.foco = f; pintarPreview();
});

// Fiche Nexus : fermeture et choix du fichier à télécharger.
$('#mods-detail-close')?.addEventListener('click', () => { elDetailVeil.hidden = true; });
$('#mods-detail-close2')?.addEventListener('click', () => { elDetailVeil.hidden = true; });
elDetailVeil?.addEventListener('click', (ev) => { if (ev.target === elDetailVeil) elDetailVeil.hidden = true; });
$('#mods-detail-nexus')?.addEventListener('click', () => {
    if (!S.dominio) return;
    const url = S.detalle?.mod?.url || `https://www.nexusmods.com/${S.dominio}/mods/${S.detalle?.modId || ''}`;
    call('mods:nexusNavegador', { dominio: S.dominio, url });
    mostrarRepliExterne(url);
});
elDetailBody?.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-file]');
    if (!b || !S.detalle) return;
    // Fichiers listés sans clé : page du fichier dans le navigateur intégré.
    if ((S.detalle.archivos || []).some((f) => f.sinClave)) {
        elDetailVeil.hidden = true;
        call('mods:nexusNavegador', { dominio: S.dominio, modId: S.detalle.modId, fileId: b.dataset.file });
        mostrarRepliExterne(`https://www.nexusmods.com/${S.dominio}/mods/${S.detalle.modId}?tab=files&file_id=${encodeURIComponent(b.dataset.file)}`);
        setStatus(tx('plus.navOuvert', 'Nexus est ouvert dans une fenêtre : connecte-toi si besoin, puis clique « Slow download ». Le mod s’installera ici.'), 'info');
        return;
    }
    instalarDesdeNexus(S.detalle.modId, b.dataset.file);
});

document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if (elDetailVeil) elDetailVeil.hidden = true;
    if (elFomodVeil && !elFomodVeil.hidden) cerrarFomod();
    cerrarNota();
});

// Délégation générale (liste, conflits, profils, plugins, cartes Nexus).
root?.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    const id = b.closest('[data-id]')?.dataset.id;
    const name = b.dataset.name;
    if (act === 'fomod') return abrirFomod(b.dataset.id);
    if (act === 'fomod-cancel') {
        const r = await call('mods:fomodCancelar', { dominio: S.dominio, id: b.dataset.id });
        if (r?.ok !== false) { S.estado = r; pintar(); }
        return;
    }
    if (act === 'priorizar') {
        const r = await call('mods:priorizar', { dominio: S.dominio, id: b.dataset.mod, sobre: b.dataset.sobre });
        if (r?.ok === false) { setStatus(r.error, 'error'); return; }
        S.estado = r; pintar(); cargarConflictos();
        setStatus(tx('plus.ordreChange', 'Ordre modifié. « Appliquer au jeu » pour le prendre en compte.'), 'info');
        return;
    }
    if (act === 'voir-conflits') return activarTab('conflicts');
    if (act === 'nexus-install') return instalarDesdeNexus(b.dataset.mod);
    if (act === 'nexus-open') return abrirDetalle(b.dataset.mod);
    if (act === 'onboard-keys') return call('mods:abrirNexus', { url: 'https://www.nexusmods.com/users/myaccount?tab=api' });
    if (act === 'onboard-settings') {
        if (typeof window.navigateTo === 'function') window.navigateTo('../pages/ajustes/ajustes.html', 'ajustes');
        return;
    }
    if (act === 'onboard-nexus') return call('mods:abrirNexus', { dominio: S.dominio });
    if (act === 'profile-load') {
        const r = await call('mods:perfilCargar', { dominio: S.dominio, nombre: name });
        if (r?.ok === false) { setStatus(r.error, 'error'); return; }
        S.estado = r; pintar(); setStatus(tx('profilCharge', 'Profil chargé. Applique-le au jeu.'), 'ok');
        return;
    }
    if (act === 'profile-delete') {
        if (!confirm(tx('confirmerProfil', 'Supprimer ce profil ?'))) return;
        const r = await call('mods:perfilEliminar', { dominio: S.dominio, nombre: name });
        if (r?.ok !== false) { S.estado = r; pintar(); }
        return;
    }
    if (act === 'plug-up' || act === 'plug-down') {
        const i = S.ordenPlugins.indexOf(name);
        if (i < 0) return;
        const j = act === 'plug-up' ? i - 1 : i + 1;
        if (j < 0 || j >= S.ordenPlugins.length) return;
        [S.ordenPlugins[i], S.ordenPlugins[j]] = [S.ordenPlugins[j], S.ordenPlugins[i]];
        pintarPlugins();
        return;
    }
    if (id) return accionLista(act, id, b);
});

root?.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.dataset.act === 'toggle') accionLista('toggle', el.closest('[data-id]').dataset.id, el);
});

// Les vignettes Nexus viennent du réseau : en cas d'échec on affiche un jeton neutre.
root?.addEventListener('error', (ev) => {
    const img = ev.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.classList.contains('mods-thumb')) {
        const ph = document.createElement('div');
        ph.className = 'mods-thumb placeholder';
        ph.textContent = '🧩';
        img.replaceWith(ph);
    } else if (img.closest('.mods-cover')) {
        img.style.display = 'none';
        const fb = img.parentElement?.querySelector('.mods-cover-fallback');
        if (fb) fb.hidden = false;
    }
}, true);

$('#mods-profile-save')?.addEventListener('click', async () => {
    const nombre = String($('#mods-profile-name').value || '').trim();
    if (!nombre) { setStatus(tx('nomProfilRequis', 'Donne un nom au profil.'), 'error'); return; }
    const r = await call('mods:perfilGuardar', { dominio: S.dominio, nombre });
    if (r?.ok === false) { setStatus(r.error, 'error'); return; }
    $('#mods-profile-name').value = '';
    S.estado = r;
    pintar();
    setStatus(tx('profilEnregistre', 'Profil enregistré.'), 'ok');
});

$('#mods-plugins-auto')?.addEventListener('click', async () => {
    const r = await call('mods:ordenAuto', { dominio: S.dominio });
    if (r?.ok === false) { setStatus(r.error, 'error'); return; }
    S.ordenPlugins = r.orden || [];
    pintarPlugins();
    setStatus(tx('triEffectue', 'Ordre calculé : les masters passent avant leurs dépendants.'), 'info');
});

$('#mods-plugins-write')?.addEventListener('click', async () => {
    const r = await call('mods:ordenGuardar', { dominio: S.dominio, orden: S.ordenPlugins });
    if (r?.ok === false) { setStatus(r.error, 'error'); return; }
    S.ordenPlugins = r.orden || [];
    pintarPlugins();
    setStatus(`${tx('ordreEcrit', 'plugins.txt écrit dans')} ${r.dir}`, 'ok');
});

// ───────────────────────── IPC ─────────────────────────
api?.on?.('mods:progreso', (p) => {
    if (!p || p.dominio !== S.dominio) return;
    const n = p.nombre ? ` « ${p.nombre} »` : '';
    if (p.fase === 'preparation') setStatus(tx('preparation', 'Demande du lien à Nexus Mods…'), 'info');
    else if (p.fase === 'telechargement') setStatus(`${tx('telechargement', 'Téléchargement')}${n} : ${p.total ? Math.round((p.recibido / p.total) * 100) + ' %' : (p.recibido / 1048576).toFixed(1) + ' Mo'}`, 'info');
    else if (p.fase === 'extraction') setStatus(`${tx('extraction', 'Décompression')}${n}…`, 'info');
    else if (p.fase === 'fomod') setStatus(`${tx('fomodDetecte', 'Installateur FOMOD détecté')}${n}. ${tx('fomodChoisir', 'Choisis les options.')}`, 'info');
    else if (p.fase === 'despliegue') setStatus(`${tx('application', 'Application des mods…')} ${p.hechos}/${p.total}`, 'info');
    else if (p.fase === 'error') setStatus(p.error || tx('erreur', 'Échec'), 'error');
});

api?.on?.('mods:estado', (e) => {
    if (e?.dominio && e.dominio === S.dominio) { S.estado = e; pintar(); }
});

api?.on?.('mods:abrir', ({ dominio }) => {
    // Page déjà affichée : on bascule sur le jeu concerné. Sinon mods-panel.js ouvre
    // la page et transmet le domaine via le contexte de navigation.
    const pagina = document.querySelector('.page-container[data-pagina="mods"]');
    if (pagina && pagina.style.display !== 'none' && dominio) seleccionar(dominio);
});

// ───────────────────────── [design] Filtres, actions groupées, glisser-déposer ─────────────────────────
$('#mods-filter')?.addEventListener('input', (ev) => { S.filtroLista = ev.target.value; pintarLista(); });
$('#mods-filter-chips')?.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-filtro]');
    if (!b) return;
    S.filtroEstado = b.dataset.filtro;
    document.querySelectorAll('#mods-filter-chips [data-filtro]').forEach((x) => x.classList.toggle('active', x === b));
    pintarLista();
});
async function activarTodos(activo) {
    if (!S.dominio || !S.estado?.mods?.length) return;
    const r = await call('mods:activarTodos', { dominio: S.dominio, activo });
    if (r?.ok === false) { setStatus(r.error, 'error'); return; }
    S.estado = r; pintar();
}
$('#mods-all-on')?.addEventListener('click', () => activarTodos(true));
$('#mods-all-off')?.addEventListener('click', () => activarTodos(false));

let arrastre = null;
elList?.addEventListener('dragstart', (ev) => {
    const li = ev.target.closest?.('.mods-item[draggable="true"]');
    if (!li) return;
    arrastre = { id: li.dataset.id, desde: Number(li.dataset.index) };
    li.classList.add('is-dragging');
    ev.dataTransfer.effectAllowed = 'move';
    try { ev.dataTransfer.setData('text/plain', li.dataset.id); } catch {}
});
elList?.addEventListener('dragover', (ev) => {
    if (!arrastre) return;
    ev.preventDefault();
    const li = ev.target.closest?.('.mods-item');
    elList.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
    if (!li || li.dataset.id === arrastre.id) return;
    const r = li.getBoundingClientRect();
    li.classList.add(ev.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
});
elList?.addEventListener('dragend', () => {
    elList.querySelectorAll('.is-dragging, .drop-before, .drop-after').forEach((x) => x.classList.remove('is-dragging', 'drop-before', 'drop-after'));
    arrastre = null;
});
elList?.addEventListener('drop', async (ev) => {
    if (!arrastre) return;
    ev.preventDefault();
    const li = ev.target.closest?.('.mods-item');
    const a = arrastre; arrastre = null;
    elList.querySelectorAll('.is-dragging, .drop-before, .drop-after').forEach((x) => x.classList.remove('is-dragging', 'drop-before', 'drop-after'));
    if (!li || li.dataset.id === a.id) return;
    const r = li.getBoundingClientRect();
    let destino = Number(li.dataset.index) + (ev.clientY >= r.top + r.height / 2 ? 1 : 0);
    if (destino > a.desde) destino -= 1;
    if (destino === a.desde) return;
    const res = await call('mods:actualizar', { dominio: S.dominio, id: a.id, posicion: destino });
    if (res?.ok === false) { setStatus(res.error, 'error'); return; }
    S.estado = res; pintar();
});
document.addEventListener('keydown', (ev) => {
    const pagina = document.querySelector('.page-container[data-pagina="mods"]');
    if (!pagina || pagina.style.display === 'none') return;
    if (ev.ctrlKey && ev.key.toLowerCase() === 'f' && S.tab === 'installed') { ev.preventDefault(); $('#mods-filter')?.focus(); }
});

// ───────────────────────── [design] Menu de choix du jeu ─────────────────────────
const elPop = $('#mods-game-pop'), elPopList = $('#mods-game-list'), elPopQ = $('#mods-game-q'), elGameBtn = $('#mods-game-btn');
function nomJeuBouton() {
    const j = S.juegos.find((x) => x.dominio === (S.dominio || elSelect.value));
    const n = $('#mods-game-name');
    if (n) n.textContent = j?.nombre || (S.juegos.length ? tx('choisirJeu', 'Choisir un jeu') : tx('aucunJeu', 'Aucun jeu détecté'));
}
function vignette(j) {
    const img = S.arte[String(j.nombre || '').toLowerCase()];
    const mono = (String(j.nombre || '?').match(/[A-Z0-9]/gi) || ['?']).slice(0, 2).join('').toUpperCase();
    return img ? `<span class="m2-pop-thumb" style="background-image:url('${esc(img).replace(/'/g, '%27')}')"></span>` : `<span class="m2-pop-thumb mono">${esc(mono)}</span>`;
}
function pintarPop() {
    const q = (elPopQ?.value || '').trim().toLowerCase();
    const lista = S.juegos.filter((j) => !q || String(j.nombre).toLowerCase().includes(q));
    elPopList.innerHTML = lista.length ? lista.map((j) => `<button type="button" role="option" class="m2-pop-item focusable" data-gamepad-focus data-dom="${esc(j.dominio)}" aria-selected="${j.dominio === S.dominio}">
        ${vignette(j)}
        <span class="m2-pop-txt"><b>${esc(j.nombre)}</b><small>${esc([FUENTE[j.fuente], j.sinNexus ? 'sans Nexus' : null].filter(Boolean).join(' · ') || 'PC')}</small></span>
        ${j.dominio === S.dominio ? '<svg class="m2-pop-check" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10"/></svg>' : ''}
    </button>`).join('') : `<p class="m2-pop-empty">${esc(tx('aucunResultat', 'Aucun jeu trouvé'))}</p>`;
}
function ouvrirPop() {
    if (!S.juegos.length) return;
    const r = elGameBtn.getBoundingClientRect();
    elPop.style.left = Math.max(12, Math.min(r.left - 8, innerWidth - 392)) + 'px';
    elPop.style.top = (r.bottom + 10) + 'px';
    elPop.style.maxHeight = Math.max(240, innerHeight - r.bottom - 40) + 'px';
    elPopQ.value = '';
    pintarPop();
    elPop.hidden = false;
    elGameBtn.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => { elPop.classList.add('open'); (elPopList.querySelector('[aria-selected="true"]') || elPopQ).focus({ preventScroll: true }); elPopList.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'center' }); });
    window.gamepadManager?.updateNavigableElements?.();
}
function fermerPop() {
    if (elPop.hidden) return;
    elPop.classList.remove('open');
    elGameBtn.setAttribute('aria-expanded', 'false');
    setTimeout(() => { if (!elPop.classList.contains('open')) elPop.hidden = true; }, 180);
}
elGameBtn?.addEventListener('click', (e) => { e.stopPropagation(); elPop.hidden ? ouvrirPop() : fermerPop(); });
elPopQ?.addEventListener('input', pintarPop);
elPopList?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-dom]');
    if (!b) return;
    fermerPop();
    if (b.dataset.dom !== S.dominio) { elSelect.value = b.dataset.dom; seleccionar(b.dataset.dom); }
});
document.addEventListener('pointerdown', (e) => { if (!elPop.hidden && !elPop.contains(e.target) && !elGameBtn.contains(e.target)) fermerPop(); });
document.addEventListener('keydown', (e) => {
    if (elPop.hidden) return;
    if (e.key === 'Escape') { fermerPop(); elGameBtn.focus(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = [...elPopList.querySelectorAll('.m2-pop-item')];
        if (!items.length) return;
        e.preventDefault();
        const i = items.indexOf(document.activeElement);
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    }
});
window.addEventListener('resize', fermerPop);

// ───────────────────────── Démarrage ─────────────────────────
async function iniciar() {
    try {
        const lang = (window.getMainWindowLanguage && window.getMainWindowLanguage()) ||
            localStorage.getItem('idioma-preferido') || 'fr';
        await cambiarIdioma(lang);
    } catch {}
    await cargarJuegos();
    // État du déploiement automatique (activé par défaut, comme Vortex).
    try {
        const cfg = await call('mods:config');
        if (elAuto) elAuto.checked = cfg?.autoDesplegar !== false;
    } catch {}
    // Glisser-déposer d'archives directement sur la page.
    const zona = $('#mods-body');
    for (const evName of ['dragenter', 'dragover']) {
        zona?.addEventListener(evName, (ev) => { ev.preventDefault(); zona.classList.add('mods-dragover'); });
    }
    for (const evName of ['dragleave', 'drop']) {
        zona?.addEventListener(evName, () => zona.classList.remove('mods-dragover'));
    }
    zona?.addEventListener('drop', async (ev) => {
        ev.preventDefault();
        if (!S.dominio) return;
        const rutas = [...(ev.dataTransfer?.files || [])]
            .map((f) => window.appFiles?.ruta(f) || f.path || null)
            .filter((p) => p && /\.(zip|7z|rar)$/i.test(p));
        if (!rutas.length) { setStatus(tx('archiveSeule', 'Dépose une archive .zip, .7z ou .rar.'), 'error'); return; }
        for (const ruta of rutas) {
            setStatus(`${tx('installation', 'Installation…')} ${ruta.split(/[\\/]/).pop()}`, 'info');
            const r = await call('mods:instalarRuta', { dominio: S.dominio, ruta }).catch(() => null);
            if (r?.ok === false) { setStatus(r.error, 'error'); continue; }
            if (r?.fomodPendiente) { S.estado = await call('mods:estado', { dominio: S.dominio }); pintar(); abrirFomod(r.id); return; }
            if (r?.mods) { S.estado = r; pintar(); }
        }
        setStatus(tx('installe', 'Mod installé et appliqué au jeu.'), 'ok');
    });
    const ctx = window.__pageNavigationContext || {};
    let dominio = ctx.dominio || null;
    // Arrivée depuis la fiche d'un jeu : le titre est résolu (et vérifié) ici même.
    if (!dominio && ctx.nombre) {
        const r = await call('mods:resolverJuego', { nombre: ctx.nombre }).catch(() => null);
        if (r?.dominio) dominio = r.dominio;
    }
    // Retour sur la page : on retrouve le jeu choisi la dernière fois.
    if (!dominio) {
        try {
            const ultimo = localStorage.getItem('pl-mods-ultimo');
            if (ultimo && S.juegos.some((j) => j.dominio === ultimo)) dominio = ultimo;
        } catch {}
    }
    if (!dominio) dominio = S.juegos[0]?.dominio;
    if (dominio) {        if (!S.juegos.some((j) => j.dominio === dominio)) {
            S.juegos.push({
                dominio,
                nombre: ctx.nombre || dominio,
                carpetaSugerida: null,
                fuente: 'configure',
                sinNexus: /^local-/.test(dominio),
                configurado: true
            });
            pintarSelect();
        }
        await seleccionar(dominio);
    } else {
        elSub.textContent = tx('aucunJeu', 'Aucun jeu détecté. Installe un jeu via Steam/Epic/GOG, ou ajoute son dossier avec « + ».');
    }
    call('mods:listo').catch(() => {});
    activarTab('installed');
    S.listo = true;
}

iniciar();

// La page peut être réaffichée depuis le cache : on rafraîchit l'état.
document.addEventListener('pageReady', (ev) => {
    if (ev.detail?.pagina !== 'mods' || !S.listo) return;
    const ctx = ev.detail.context || window.__pageNavigationContext || {};
    const d = ctx.dominio || S.dominio;
    if (d) seleccionar(d, { autoCarpeta: false });
});

// ───────────────────────── [design] Navigateur Nexus intégré : téléchargements ─────────────────────────
const elDl = $('#mods-dl');
const descargas = new Map();
function pintarDescargas() {
    if (!elDl) return;
    elDl.hidden = descargas.size === 0;
    elDl.innerHTML = [...descargas.values()].map((d) => {
        const pct = d.total ? Math.min(100, Math.round((d.recibido / d.total) * 100)) : null;
        const estado = d.fase === 'error' ? esc(d.error || tx('erreur', 'Échec'))
            : d.fase === 'fin' ? esc(d.fomod ? tx('plus.dlFomod', 'Téléchargé : choisis les options') : tx('plus.dlInstalle', 'Installé'))
            : pct != null ? `${pct} %` : `${((d.recibido || 0) / 1048576).toFixed(1)} Mo`;
        return `<div class="mp-dl-item" data-fase="${esc(d.fase)}">
            <div class="mp-dl-top"><b title="${esc(d.nombre)}">${esc(d.nombre)}</b><span>${estado}</span></div>
            <div class="mp-dl-bar"><i style="width:${d.fase === 'fin' ? 100 : (pct ?? 8)}%"></i></div>
        </div>`;
    }).join('');
}
api?.on?.('mods:nexusDescarga', (d) => {
    if (!d?.id) return;
    const prev = descargas.get(d.id) || {};
    descargas.set(d.id, { ...prev, ...d });
    pintarDescargas();
    if (d.fase === 'fin' || d.fase === 'error') {
        if (d.fase === 'fin') setStatus(`${tx('plus.dlInstalle', 'Installé')} : ${d.nombre}`, 'ok');
        setTimeout(() => { descargas.delete(d.id); pintarDescargas(); }, d.fase === 'error' ? 9000 : 6000);
    }
});
// Archive FOMOD reçue du navigateur : l'assistant s'ouvre sur le bon jeu.
api?.on?.('mods:fomodPendiente', async ({ dominio, id } = {}) => {
    if (!dominio || !id) return;
    if (dominio !== S.dominio) await seleccionar(dominio, { autoCarpeta: false });
    else { const e = await call('mods:estado', { dominio }); if (e?.ok !== false) { S.estado = e; pintar(); } }
    activarTab('installed');
    abrirFomod(id);
});

// ───────────────────────── [design] Vérification du déploiement ─────────────────────────
$('#mods-verify')?.addEventListener('click', async () => {
    if (!S.dominio) return;
    const r = await call('mods:verificar', { dominio: S.dominio });
    if (r?.ok === false) { setStatus(r.error, 'error'); return; }
    if (!r.total && !(r.respaldosManquants || []).length) { setStatus(tx('plus.rienDeploye', 'Aucun fichier déployé pour ce jeu.'), 'info'); return; }
    if (r.sain) { setStatus(`${tx('plus.verifOk', 'Déploiement intact')} : ${r.intactos}/${r.total} ${tx('fichiers', 'fichier(s)')}`, 'ok'); return; }
    const parts = [];
    if (r.manquants.length) parts.push(`${r.manquants.length} ${tx('plus.manquants', 'manquant(s)')}`);
    if (r.modifies.length) parts.push(`${r.modifies.length} ${tx('plus.modifies', 'modifié(s) par le jeu ou un autre outil (ne seront pas supprimés)')}`);
    if (r.respaldosManquants.length) parts.push(`${r.respaldosManquants.length} ${tx('plus.sauvegardesManquantes', 'sauvegarde(s) manquante(s)')}`);
    setStatus(`${tx('plus.verifKo', 'À vérifier')} : ${parts.join(' · ')}. ${tx('plus.verifConseil', '« Appliquer au jeu » répare les fichiers manquants.')}`, 'error');
});

// ───────────────────────── [design] Note personnelle ─────────────────────────
const elNoteVeil = $('#mods-note-veil');
const elNoteText = $('#mods-note-text');
let notaId = null;
function abrirNota(id) {
    const m = (S.estado?.mods || []).find((x) => x.id === id);
    if (!m || !elNoteVeil) return;
    notaId = id;
    $('#mods-note-sub').textContent = [m.nombre, m.version ? 'v' + m.version : null].filter(Boolean).join(' · ');
    elNoteText.value = m.nota || '';
    elNoteVeil.hidden = false;
    requestAnimationFrame(() => { elNoteText.focus(); window.gamepadManager?.updateNavigableElements?.(); });
}
function cerrarNota() { if (elNoteVeil) elNoteVeil.hidden = true; notaId = null; }
$('#mods-note-close')?.addEventListener('click', cerrarNota);
$('#mods-note-cancel')?.addEventListener('click', cerrarNota);
elNoteVeil?.addEventListener('click', (ev) => { if (ev.target === elNoteVeil) cerrarNota(); });
$('#mods-note-save')?.addEventListener('click', async () => {
    if (!notaId) return;
    const r = await call('mods:nota', { dominio: S.dominio, id: notaId, nota: elNoteText.value });
    if (r?.ok === false) { setStatus(r.error, 'error'); return; }
    S.estado = r; pintar(); cerrarNota();
});
