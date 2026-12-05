/**
 * ÉCRAN DES MISES EN AVANT (« Dernières nouvelles ») — [design] réécrit, mêmes exports et mêmes IDs.
 *
 * Contenu : actualités Project Lightning + Steam (« Les plus souhaités », « Nouveautés populaires »)
 * + « Ma liste » (veille manuelle) + jeux possédés. Le flux est construit et mis en cache par le
 * processus main (main/hero-feed.js) ; si ce module manque, on retombe sur le Gist d'origine.
 *
 * Image plein cadre agrandie proprement si elle est plus petite que l'écran (scripts/upscale.js),
 * boutons en bas à gauche, bande-annonce plein écran (scripts/hero-video.js), LB / RB, points de
 * pagination, défilement automatique en pause dès que le focus entre dans l'écran.
 */
import { t } from '../../scripts/i18n.js';
import { imagenNitida } from '../../scripts/upscale.js';
import { lireDash, urlYoutube } from '../../scripts/hero-video.js';

const NEWS_URL = 'https://gist.githubusercontent.com/LightnigFast/6bed7658352076c6d9a372335e63f091/raw/noticias.json';
const ROTATION_MS = 8000;

let items = [];
let currentNewsIndex = -1;
let autoRotateTimer = null;
let newsShownThisSession = false;
let isMenuPrincipalActive = false;
let feedMeta = null;
let feedPendiente = null;
let capa = 0;
let pararTrailer = null;
let poseidos = { porSteam: new Map(), porIgdb: new Map(), porTitulo: new Map(), recientes: [] };
let enLista = new Set();
// La rotation se met en pause quand l'UTILISATEUR entre dans l'écran (focus déplacé, LB/RB, clic, touche).
// Le focus posé automatiquement par gamepad.js sur la première carte à l'ouverture ne compte pas.
let abiertoEn = 0;
let interaccion = false;
let focoAuto = false;
const marcarInteraccion = () => { if (!focoAuto && Date.now() - abiertoEn > 1200) interaccion = true; };

/** Rotation sans intervention : le focus automatique suit la carte affichée (anneau et image restent d'accord). */
function seguirFoco(i) {
    const actual = document.querySelector('#news-screen .carousel-item.gamepad-focused');
    const carte = $('news-carousel-track')?.children[i];
    if (!actual || !carte || actual === carte) return;
    focoAuto = true;
    try { window.gamepadManager?.setFocus ? window.gamepadManager.setFocus(carte) : carte.focus({ preventScroll: true }); }
    finally { focoAuto = false; }
}

const $ = (id) => document.getElementById(id);
const lang = () => document.documentElement.lang || localStorage.getItem('idioma-preferido') || 'en';
const fmt = (key, vars = {}) => String(t(key)).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text == null ? '' : String(text);
    return div.innerHTML;
}

// ─── Données ─────────────────────────────────────────────────────────────────
async function obtenerFeed() {
    try {
        return await window.api.ejecutarAsync('hero:getFeed', { lang: lang() });
    } catch (err) {
        // Module main absent : comportement d'origine (Gist seul).
        console.warn('[Noticias] flux enrichi indisponible, repli sur le Gist :', err?.message || err);
        try {
            const r = await fetch(`${NEWS_URL}?t=${Date.now()}`, { cache: 'no-store' });
            const data = await r.json();
            return { items: (Array.isArray(data) ? data : []).map((n) => ({ clave: `noticia:${n.id}`, tipo: 'noticia', titulo: n.title, descripcion: n.description, imagen: n.bg_image, miniatura: n.bg_image })), actualizadoEn: Date.now(), origen: 'gist', vigilancia: [] };
        } catch { return { items: [], origen: 'aucun', vigilancia: [] }; }
    }
}

// [rework] titre normalisé (accents, ™®©, ponctuation) pour reconnaître un jeu possédé sans identifiant commun
const normTitulo = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Fiche de la bibliothèque qui correspond à une mise en avant : AppID Steam, puis id IGDB, puis titre identique. */
function juegoDe(it) {
    if (it.juego) return it.juego;
    if (it.steamAppid && poseidos.porSteam.has(Number(it.steamAppid))) return poseidos.porSteam.get(Number(it.steamAppid));
    if (it.igdbId && poseidos.porIgdb.has(Number(it.igdbId))) return poseidos.porIgdb.get(Number(it.igdbId));
    if (it.tipo === 'noticia') return null;   // titre d'annonce (« … COMING TO PROJECT LIGHTNING ») : pas de rapprochement par nom
    return poseidos.porTitulo.get(normTitulo(it.nombreJuego || it.titulo)) || null;
}

/** Fiche installée ? (jeu natif : instalado = 1 ; jeu importé d'un store : estado_store « instalado »). */
const estaInstalado = (j) => Boolean(j) && (j.estado_store ? j.estado_store === 'instalado' : Number(j.instalado) === 1);

async function cargarPoseidos() {
    const out = { porSteam: new Map(), porIgdb: new Map(), porTitulo: new Map(), recientes: [] };
    try {
        const [nativos, importados, ocultos] = await Promise.all([
            window.api.ejecutarAsync('biblioteca:getJuegos').catch(() => []),
            window.api.ejecutarAsync('importacion:getJuegosBiblioteca').catch(() => []),      // sans les jeux masqués
            window.api.ejecutarAsync('importacion:getOcultosNativos').catch(() => [])
        ]);
        const setOcultos = new Set((ocultos || []).map(String));
        const todos = [...(nativos || []).filter((j) => j && !setOcultos.has(String(j.id))), ...(importados || [])]
            .filter((j) => j && (j.estado_store ? j.estado_store === 'instalado' : true));
        for (const j of todos) {
            if (j.steam_id) out.porSteam.set(Number(j.steam_id), j);
            // [rework] fiches IGDB (GTA VI…) et titre normalisé : un jeu de la bibliothèque sans AppID Steam est reconnu aussi
            if (j.igdb_id) out.porIgdb.set(Number(j.igdb_id), j);
            const k = normTitulo(j.nombre);
            if (k && !out.porTitulo.has(k)) out.porTitulo.set(k, j);
        }
        out.todos = todos;
        out.recientes = todos.filter((j) => Number(j.last_played) > 0).sort((a, b) => b.last_played - a.last_played);
    } catch (err) { console.warn('[Noticias] bibliothèque indisponible :', err); }
    return out;
}

function itemDeJuego(j, det) {
    return {
        clave: `juego:${j.id}`, tipo: 'bibliotheque', titulo: j.nombre, descripcion: det?.descripcion || j.descripcion || '',
        imagen: det?.heroe || j.art_url || j.cover_url, miniatura: det?.cabecera || j.art_url || j.cover_url,
        logo: det?.logo || j.logo_url || null, logoRespaldo: det?.logoRespaldo || null,
        steamAppid: j.steam_id ? Number(j.steam_id) : null, trailer: det?.trailer || null, juego: j
    };
}

async function componer(feed) {
    feedMeta = feed;
    enLista = new Set((feed.vigilancia || []).map((v) => `${v.tipo}:${v.id}`));
    poseidos = await cargarPoseidos();
    let lista = (feed.items || []).map((it) => ({ ...it }));

    // Jeux possédés récemment joués : deux au plus, juste après la première mise en avant.
    const recientes = poseidos.recientes.slice(0, 2);
    let det = {};
    const ids = recientes.map((j) => Number(j.steam_id)).filter(Boolean);
    if (ids.length) { try { det = await window.api.ejecutarAsync('hero:detallesSteam', { appids: ids, lang: lang() }); } catch {} }
    // [rework] pas de doublon : un jeu déjà mis en avant (par AppID, id IGDB ou titre) n'est pas répété
    const dejaLa = (j) => lista.some((x) => (x.steamAppid && j.steam_id && Number(x.steamAppid) === Number(j.steam_id))
        || (x.igdbId && j.igdb_id && Number(x.igdbId) === Number(j.igdb_id))
        || (x.tipo !== 'noticia' && normTitulo(x.titulo) === normTitulo(j.nombre)));
    const propios = recientes.filter((j) => !dejaLa(j)).map((j) => itemDeJuego(j, det[Number(j.steam_id)])).filter((it) => it.imagen);

    if (!lista.length) {
        // Hors ligne et sans cache : repli sur la bibliothèque.
        lista = (poseidos.todos || []).filter((j) => j.art_url || j.cover_url).slice(0, 8).map((j) => itemDeJuego(j, null));
        feedMeta = { ...feed, origen: 'bibliotheque' };
    } else {
        lista.splice(1, 0, ...propios);
    }
    for (const it of lista) {
        const j = juegoDe(it);
        it.posee = Boolean(j);
        it.instalado = estaInstalado(j);
        it.juego = j || null;
        it.miniatura = it.miniatura || it.imagen;
    }
    items = lista;
}

// ─── Rendu ───────────────────────────────────────────────────────────────────
function textoCuando(it) {
    const loc = lang();
    const f = (ms, o) => new Date(ms).toLocaleDateString(loc, o);
    if (it.tipo === 'noticia' || it.tipo === 'bibliotheque') return '';
    // [rework] jeu dans la bibliothèque : il est jouable, ce n'est plus une sortie « à venir »
    if (it.instalado) return t('heroe.cuando.instalado');
    if (it.posee) return t('heroe.cuando.disponible');
    const p = it.salidaPrecision || '';
    // date déjà passée (sortie connue) : disponible, même si la fiche disait « date PC non annoncée »
    if (it.salida && it.salida <= Date.now() && p !== 'date_year' && p !== 'date_quarter' && p !== 'date_month' && !it.proximamente) {
        return it.tipo === 'veille' || it.tipo === 'attendu' ? t('heroe.cuando.disponible') : fmt('heroe.cuando.salido', { fecha: f(it.salida, { day: 'numeric', month: 'long', year: 'numeric' }) });
    }
    if (p === 'pc_tba') return t('heroe.cuando.pc-tba');
    if (it.salidaTexto) return it.salidaTexto;
    if (!it.salida || p === 'text_tba') return it.proximamente ? t('heroe.cuando.tba') : '';
    const d = new Date(it.salida);
    if (p === 'date_year') return fmt('heroe.cuando.anio', { anio: d.getFullYear() });
    if (p === 'date_quarter') return fmt('heroe.cuando.trimestre', { q: Math.floor(d.getMonth() / 3) + 1, anio: d.getFullYear() });
    if (p === 'date_month') return fmt('heroe.cuando.mes', { mes: f(it.salida, { month: 'long', year: 'numeric' }) });
    const jours = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(new Date().setHours(0, 0, 0, 0))) / 864e5);
    if (jours < 0) return fmt('heroe.cuando.salido', { fecha: f(it.salida, { day: 'numeric', month: 'long', year: 'numeric' }) });
    if (jours === 0) return t('heroe.cuando.hoy');
    if (jours === 1) return t('heroe.cuando.manana');
    if (jours <= 14) return fmt('heroe.cuando.dias', { n: jours });
    return fmt('heroe.cuando.fecha', { fecha: f(it.salida, { day: 'numeric', month: 'long', year: 'numeric' }) });
}

function claveLista(it) {
    if (it.steamAppid) return `steam:${it.steamAppid}`;
    if (it.igdbId) return `igdb:${it.igdbId}`;
    return null;
}

function renderFrescura() {
    const el = $('hero-freshness');
    if (!el) return;
    if (feedMeta?.origen === 'bibliotheque' || feedMeta?.origen === 'aucun') { el.textContent = t('heroe.estado.hors-ligne'); el.dataset.tono = 'off'; return; }
    delete el.dataset.tono;
    if (!feedMeta?.actualizadoEn) { el.textContent = ''; return; }
    const min = Math.round((Date.now() - feedMeta.actualizadoEn) / 60000);
    let hace;
    try {
        const rtf = new Intl.RelativeTimeFormat(lang(), { numeric: 'auto' });
        hace = min < 60 ? rtf.format(-min, 'minute') : rtf.format(-Math.round(min / 60), 'hour');
    } catch { hace = `${min} min`; }
    el.textContent = fmt('heroe.estado.actualizado', { hace });
}

function construirCarrusel() {
    const track = $('news-carousel-track');
    const dots = $('hero-dots');
    if (!track) return;
    track.innerHTML = '';
    items.forEach((it, i) => {
        const card = document.createElement('div');
        card.className = 'carousel-item';
        card.tabIndex = -1;                                   // focusable par la manette (element.focus), sans doublon dans la navigation
        card.dataset.index = i;
        card.dataset.tipo = it.tipo;
        card.setAttribute('role', 'button');
        card.setAttribute('aria-label', it.titulo || '');
        const tipoLabel = it.tipo === 'noticia' ? '' : t(`heroe.tipos.${it.tipo}`);
        card.innerHTML = `
            ${tipoLabel ? `<span class="carousel-item-badge">${escapeHtml(tipoLabel)}</span>` : ''}
            <img class="carousel-item-img" src="${escapeHtml(it.miniatura || it.imagen)}" alt="" loading="lazy" decoding="async"
                 onerror="this.style.visibility='hidden'">
            <div class="carousel-item-overlay"></div>
            <span class="carousel-item-label">${escapeHtml(it.nombreJuego || it.titulo)}</span>`;
        card.addEventListener('click', () => { interaccion = true; mostrarNoticia(i); reiniciarRotacion(); });
        card.addEventListener('focus', () => { marcarInteraccion(); mostrarNoticia(i); reiniciarRotacion(); });
        track.appendChild(card);
    });
    if (dots) {
        //[design] Points cliquables : chacun ouvre sa diapositive (avant : décor seul).
        // [rework] vrais onglets : le point actif est atteignable au clavier (Tab), ← / → passent d'un point à l'autre,
        // Entrée / Espace (clic natif du bouton) et le bouton A de la manette ouvrent la diapositive.
        dots.setAttribute('role', 'tablist');
        dots.setAttribute('aria-label', t('heroe.paginacion'));
        dots.innerHTML = items.map((_, i) => `<button type="button" class="hero-dot" role="tab" data-index="${i}" tabindex="${i === Math.max(0, currentNewsIndex) ? 0 : -1}" aria-selected="false" aria-label="${escapeHtml(fmt('heroe.diapo', { n: i + 1, total: items.length }))}"></button>`).join('');
        if (!dots.dataset.cablado) {
            dots.dataset.cablado = '1';
            dots.addEventListener('click', (e) => {
                const dot = e.target.closest('.hero-dot');
                const i = Number(dot?.dataset.index);
                if (!dot || !Number.isInteger(i)) return;
                irA(i);
            });
            dots.addEventListener('keydown', (e) => {
                const dot = e.target.closest('.hero-dot');
                if (!dot || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) || e.ctrlKey) return;
                e.preventDefault();
                e.stopPropagation();
                const n = items.length;
                const i = Number(dot.dataset.index);
                const j = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + n) % n;
                irA(j, { foco: 'dot' });
            });
        }
    }
}

async function pintarFondo(it) {
    const bg = $('news-bg-blur');
    if (!bg) return;
    let capas = bg.querySelectorAll('.hero-layer');
    if (capas.length < 2) {
        bg.innerHTML = '<div class="hero-layer"></div><div class="hero-layer"></div>';
        capas = bg.querySelectorAll('.hero-layer');
    }
    const objetivo = items[currentNewsIndex];
    const r = await imagenNitida(it.imagen, window.innerWidth, window.innerHeight);
    if (objetivo !== items[currentNewsIndex]) return;       // l'utilisateur est déjà passé à la suivante
    const siguiente = capas[1 - capa];
    await new Promise((res) => { const im = new Image(); im.onload = res; im.onerror = res; im.src = r.url; });
    if (objetivo !== items[currentNewsIndex]) return;
    siguiente.style.backgroundImage = `url("${r.url}")`;
    siguiente.dataset.upscale = r.metodo === 'original' ? '1' : r.escala.toFixed(2);
    siguiente.dataset.source = r.origen ? `${r.origen.ancho}x${r.origen.alto}` : `${r.ancho}x${r.alto}`;
    siguiente.classList.add('is-visible');
    capas[capa].classList.remove('is-visible');
    capa = 1 - capa;
}

function mostrarNoticia(index, { force = false } = {}) {
    const it = items[index];
    if (!it) return;
    if (!force && index === currentNewsIndex) return;
    currentNewsIndex = index;

    pintarFondo(it);

    const kind = $('hero-kind'), when = $('hero-when');
    if (kind) kind.textContent = t(`heroe.tipos.${it.tipo}`);
    if (when) { const w = textoCuando(it); when.textContent = w; when.hidden = !w; }

    const titleEl = $('news-title'), descEl = $('news-desc'), logo = $('hero-logo');
    if (titleEl) { titleEl.textContent = it.tipo === 'noticia' ? it.titulo : (it.titulo || ''); titleEl.classList.remove('is-logo-shown'); }
    if (descEl) descEl.textContent = it.descripcion || '';
    if (logo) {
        logo.hidden = true;
        logo.onload = () => { if (items[currentNewsIndex] === it) { logo.hidden = false; titleEl?.classList.add('is-logo-shown'); } };
        logo.onerror = () => { if (it.logoRespaldo && logo.src !== it.logoRespaldo) logo.src = it.logoRespaldo; else logo.hidden = true; };
        if (it.logo && it.tipo !== 'noticia') logo.src = it.logo; else logo.removeAttribute('src');
    }

    // Bouton principal adaptatif
    const prim = $('hero-primary-btn');
    if (prim) {
        const span = prim.querySelector('span');
        const svg = prim.querySelector('svg');
        const cl = claveLista(it);
        prim.hidden = !it.posee && !cl;
        if (it.posee) {
            span.textContent = t('biblioteca.jugar');
            svg.innerHTML = '<path d="M8 5v14l11-7z"/>'; svg.setAttribute('fill', 'currentColor'); svg.setAttribute('stroke', 'none');
            prim.dataset.accion = 'jugar';
        } else {
            const dentro = cl && enLista.has(cl);
            span.textContent = t(dentro ? 'heroe.botones.en-lista' : 'heroe.botones.agregar');
            svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
            svg.innerHTML = dentro ? '<polyline points="20 6 9 17 4 12"/>' : '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>';
            prim.dataset.accion = dentro ? 'quitar' : 'agregar';
        }
        prim.setAttribute('aria-pressed', prim.dataset.accion === 'quitar' ? 'true' : 'false');
    }
    const trailerBtn = $('hero-trailer-btn');
    if (trailerBtn) trailerBtn.hidden = !it.trailer;

    document.querySelectorAll('#news-carousel-track .carousel-item').forEach((el, i) => el.classList.toggle('active', i === index));
    document.querySelectorAll('#hero-dots .hero-dot').forEach((el, i) => {
        el.classList.toggle('is-active', i === index);
        el.setAttribute('aria-selected', i === index ? 'true' : 'false');   // [rework]
        el.tabIndex = i === index ? 0 : -1;
    });
    $('news-screen')?.setAttribute('aria-label', fmt('heroe.diapo', { n: index + 1, total: items.length }));

    const track = $('news-carousel-track');
    const activeItem = track?.children[index];
    if (track && activeItem) {
        const container = track.parentElement;
        container.scrollTo({ left: activeItem.offsetLeft - container.offsetWidth / 2 + activeItem.offsetWidth / 2, behavior: 'smooth' });
    }
    window.gamepadManager?.updateNavigableElements?.();
}

// ─── Actions ─────────────────────────────────────────────────────────────────
async function accionPrincipal() {
    const it = items[currentNewsIndex];
    const prim = $('hero-primary-btn');
    if (!it || !prim) return;
    if (prim.dataset.accion === 'jugar' && it.juego) {
        // Même chemin que dans la bibliothèque (store fermé, sessions, etc.) : on y sélectionne le jeu et on le lance.
        window.__heroJugar = { id: it.juego.id };
        cerrarNoticias();
        const nav = document.querySelector('.btn-nav[data-i18n$=".biblioteca"]');
        if (nav) nav.click(); else window.navigateTo?.('../pages/biblioteca/biblioteca.html', 'biblioteca');
        return;
    }
    const cl = claveLista(it);
    if (!cl) return;
    const [tipo, id] = cl.split(':');
    try {
        const canal = prim.dataset.accion === 'quitar' ? 'hero:vigilancia:quitar' : 'hero:vigilancia:agregar';
        const v = await window.api.ejecutarAsync(canal, { tipo, id: Number(id), nombre: it.nombreJuego || it.titulo, lang: lang() });
        enLista = new Set((v || []).map((x) => `${x.tipo}:${x.id}`));
        if (feedMeta) feedMeta.vigilancia = v;
    } catch (err) { console.warn('[Noticias] ma liste :', err); }
    mostrarNoticia(currentNewsIndex, { force: true });
}

async function abrirTrailer() {
    const it = items[currentNewsIndex];
    if (!it?.trailer) return;
    const ov = $('hero-trailer'), video = $('hero-trailer-video'), frame = $('hero-trailer-frame'), status = $('hero-trailer-status');
    detenerAutoRotacion();
    $('hero-trailer-title').textContent = it.nombreJuego || it.titulo || '';
    status.textContent = t('heroe.trailer.cargando');
    status.hidden = false;
    ov.hidden = false;
    setTimeout(() => $('hero-trailer-close')?.focus(), 30);
    if (it.trailer.tipo === 'youtube') {
        video.hidden = true; frame.hidden = false;
        frame.src = urlYoutube(it.trailer.id);
        frame.onload = () => { status.hidden = true; };
        return;
    }
    frame.hidden = true; video.hidden = false;
    if (it.trailer.poster) video.poster = it.trailer.poster;
    try {
        pararTrailer = await lireDash(video, it.trailer.url, { onInfo: (i) => { video.dataset.hauteur = i.hauteur || ''; } });
        video.onplaying = () => { status.hidden = true; };
        await video.play().catch(() => {});
    } catch (err) {
        console.warn('[Noticias] bande-annonce :', err);
        status.textContent = t('heroe.trailer.error');
    }
}

function cerrarTrailer() {
    const ov = $('hero-trailer');
    if (!ov || ov.hidden) return false;
    try { pararTrailer?.(); } catch {}
    pararTrailer = null;
    const frame = $('hero-trailer-frame');
    frame.src = 'about:blank';
    ov.hidden = true;
    $('hero-trailer-btn')?.focus();
    iniciarAutoRotacion();
    return true;
}

// ─── Ma liste ────────────────────────────────────────────────────────────────
function renderLista() {
    const box = $('hero-watch-list');
    if (!box) return;
    const v = feedMeta?.vigilancia || [];
    box.innerHTML = v.length
        ? `<h3 class="hero-watch-heading">${escapeHtml(t('heroe.lista.titulo'))}</h3>` + v.map((x) => `
            <div class="hero-watch-row"><span class="hero-watch-name">${escapeHtml(x.nombre || `${x.tipo}:${x.id}`)}</span>
            <span class="hero-watch-src">${x.tipo === 'steam' ? 'Steam' : 'IGDB'}</span>
            <button type="button" class="hero-sheet-btn" data-quitar="${x.tipo}:${x.id}">${escapeHtml(t('heroe.lista.quitar'))}</button></div>`).join('')
        : `<p class="hero-sheet-status">${escapeHtml(t('heroe.lista.vacia'))}</p>`;
    box.querySelectorAll('[data-quitar]').forEach((b) => b.addEventListener('click', async () => {
        const [tipo, id] = b.dataset.quitar.split(':');
        const r = await window.api.ejecutarAsync('hero:vigilancia:quitar', { tipo, id: Number(id), lang: lang() }).catch(() => null);
        if (r) { feedMeta.vigilancia = r; enLista = new Set(r.map((x) => `${x.tipo}:${x.id}`)); }
        renderLista(); window.gamepadManager?.updateNavigableElements?.();
    }));
}

async function buscarLista() {
    const term = $('hero-watch-input').value.trim();
    const status = $('hero-watch-status'), res = $('hero-watch-results');
    if (!term) return;
    status.textContent = t('heroe.lista.buscando');
    res.innerHTML = '';
    let r = [];
    try { r = await window.api.ejecutarAsync('hero:buscar', { term, lang: lang() }); }
    catch { status.textContent = t('heroe.lista.error'); return; }
    status.textContent = r.length ? t('heroe.lista.resultados') : t('heroe.lista.sin-resultados');
    res.innerHTML = r.map((x) => {
        const dentro = enLista.has(`${x.tipo}:${x.id}`);
        return `<div class="hero-watch-row">
            ${x.imagen ? `<img class="hero-watch-thumb" src="${escapeHtml(x.imagen)}" alt="" loading="lazy">` : '<span class="hero-watch-thumb"></span>'}
            <span class="hero-watch-name">${escapeHtml(x.nombre)}</span>
            <span class="hero-watch-src">${x.tipo === 'steam' ? 'Steam' : 'IGDB'}</span>
            <button type="button" class="hero-sheet-btn hero-sheet-btn--primary" data-agregar="${x.tipo}:${x.id}" data-nombre="${escapeHtml(x.nombre)}" ${dentro ? 'disabled' : ''}>${escapeHtml(t(dentro ? 'heroe.lista.en-lista' : 'heroe.lista.agregar'))}</button>
        </div>`;
    }).join('');
    res.querySelectorAll('[data-agregar]').forEach((b) => b.addEventListener('click', async () => {
        const [tipo, id] = b.dataset.agregar.split(':');
        const v = await window.api.ejecutarAsync('hero:vigilancia:agregar', { tipo, id: Number(id), nombre: b.dataset.nombre, lang: lang() }).catch(() => null);
        if (v) { feedMeta.vigilancia = v; enLista = new Set(v.map((x) => `${x.tipo}:${x.id}`)); b.disabled = true; b.textContent = t('heroe.lista.en-lista'); }
        renderLista(); window.gamepadManager?.updateNavigableElements?.();
    }));
    window.gamepadManager?.updateNavigableElements?.();
}

function abrirLista() {
    const m = $('hero-watch-modal');
    if (!m) return;
    detenerAutoRotacion();
    renderLista();
    m.hidden = false;
    setTimeout(() => $('hero-watch-input')?.focus(), 30);
}

function cerrarLista() {
    const m = $('hero-watch-modal');
    if (!m || m.hidden) return false;
    m.hidden = true;
    $('hero-watch-btn')?.focus();
    if (currentNewsIndex >= 0) mostrarNoticia(currentNewsIndex, { force: true });
    iniciarAutoRotacion();
    return true;
}

// ─── Ouverture, fermeture, rotation ─────────────────────────────────────────
function enPausa() {
    const screen = $('news-screen');
    if (!screen) return true;
    if (!$('hero-trailer')?.hidden || !$('hero-watch-modal')?.hidden) return true;
    if (document.querySelector(':is(.legal-overlay, .changelog-overlay, .help-overlay).open')) return true;   // fenêtre de l'accueil ouverte
    if (interaccion && screen.querySelector('.gamepad-focused')) return true;   // l'utilisateur a pris la main à la manette
    if (screen.querySelector('.news-bottom-content:hover')) return true;
    return false;
}

function iniciarAutoRotacion() {
    detenerAutoRotacion();
    if (items.length < 2) return;
    autoRotateTimer = setInterval(() => {
        if (enPausa()) return;
        const i = (currentNewsIndex + 1) % items.length;
        mostrarNoticia(i);
        seguirFoco(i);
    }, ROTATION_MS);
}

function detenerAutoRotacion() {
    if (autoRotateTimer) { clearInterval(autoRotateTimer); autoRotateTimer = null; }
}

function reiniciarRotacion() {
    if (autoRotateTimer) iniciarAutoRotacion();
}

/**
 * [rework] Aller à la diapositive i (points de pagination) : image, texte, carte du carrousel (et son focus manette
 * si le focus est dans le carrousel), point actif, puis le défilement automatique repart de zéro.
 */
function irA(i, { foco = null } = {}) {
    if (!items.length || !Number.isInteger(i) || i < 0 || i >= items.length) return;
    interaccion = true;
    mostrarNoticia(i);
    if (autoRotateTimer) iniciarAutoRotacion(); else if ($('news-screen')?.classList.contains('open')) iniciarAutoRotacion();
    const focused = document.querySelector('#news-screen .gamepad-focused');
    if (focused?.classList.contains('carousel-item')) window.gamepadManager?.setFocus?.($('news-carousel-track').children[i]);
    if (foco === 'dot') {
        const d = $('hero-dots')?.children[i];
        if (d) { window.gamepadManager?.setFocus ? window.gamepadManager.setFocus(d) : d.focus({ preventScroll: true }); }
    }
}

function cambiar(delta) {
    if (!items.length) return;
    const i = (currentNewsIndex + delta + items.length) % items.length;
    interaccion = true;
    mostrarNoticia(i);
    reiniciarRotacion();
    const focused = document.querySelector('#news-screen .gamepad-focused');
    if (focused?.classList.contains('carousel-item')) window.gamepadManager?.setFocus?.($('news-carousel-track').children[i]);
}
window.__heroCarrusel = {
    anterior: () => cambiar(-1),
    siguiente: () => cambiar(1),
    irA: (i) => irA(Number(i)),   // [rework]
    // diagnostic (lecture seule) : utile aux tests et au débogage
    estado: () => ({ rotacion: Boolean(autoRotateTimer), enPausa: enPausa(), interaccion, indice: currentNewsIndex, total: items.length, origen: feedMeta?.origen || null })
};

function cerrarNoticias() {
    const screen = $('news-screen');
    if (!screen) return;
    cerrarTrailer(); cerrarLista();
    screen.classList.add('closing');
    detenerAutoRotacion();
    setTimeout(() => {
        screen.classList.remove('open', 'closing');
        screen.style.display = 'none';
        document.body.style.overflow = '';
        if (feedPendiente) aplicarFeedPendiente();
    }, 350);
}

async function aplicarFeedPendiente() {
    const f = feedPendiente; feedPendiente = null;
    const actual = items[currentNewsIndex]?.clave;
    await componer(f);
    construirCarrusel();
    const i = Math.max(0, items.findIndex((x) => x.clave === actual));
    currentNewsIndex = -1;
    mostrarNoticia(i);
    renderFrescura();
}

let listenersListos = false;
function inicializarOverlay() {
    construirCarrusel();
    mostrarNoticia(0, { force: true });
    renderFrescura();
    if (listenersListos) return;
    listenersListos = true;
    $('news-close-btn')?.addEventListener('click', cerrarNoticias);
    $('hero-primary-btn')?.addEventListener('click', accionPrincipal);
    for (const id of ['hero-primary-btn', 'hero-trailer-btn', 'hero-watch-btn', 'news-close-btn']) $(id)?.addEventListener('focus', marcarInteraccion);
    $('hero-trailer-btn')?.addEventListener('click', abrirTrailer);
    $('hero-trailer-close')?.addEventListener('click', cerrarTrailer);
    $('hero-watch-btn')?.addEventListener('click', abrirLista);
    $('hero-watch-close')?.addEventListener('click', cerrarLista);
    $('hero-watch-search')?.addEventListener('click', buscarLista);
    $('hero-watch-input')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') buscarLista(); });
    document.addEventListener('keydown', (e) => {
        const screen = $('news-screen');
        if (e.key === 'Escape') {
            if (cerrarTrailer() || cerrarLista()) { e.stopPropagation(); return; }
            // accueil unique : Échap ne ferme plus l'accueil (il n'y a rien derrière)
            if (screen?.classList.contains('open') && !document.body.classList.contains('inicio-heroe')) cerrarNoticias();
            return;
        }
        if (!screen?.classList.contains('open') || !$('hero-trailer').hidden || !$('hero-watch-modal').hidden) return;
        if (document.activeElement?.tagName === 'INPUT') return;
        if (e.key === 'PageDown' || (e.key === 'ArrowRight' && e.ctrlKey)) cambiar(1);
        if (e.key === 'PageUp' || (e.key === 'ArrowLeft' && e.ctrlKey)) cambiar(-1);
    }, true);
    // Flux rafraîchi en arrière-plan : appliqué en silence si l'écran est fermé, sinon à la fermeture (aucun clignotement).
    window.api?.on?.('hero:feed-actualizado', (feed) => {
        if (!feed?.items?.length) return;
        feedPendiente = feed;
        if (!$('news-screen')?.classList.contains('open')) aplicarFeedPendiente();
    });
}

export async function initNoticias() {
    const screen = $('news-screen');
    if (!screen) return;
    if (newsShownThisSession) return;
    newsShownThisSession = true;

    const feed = await obtenerFeed();
    await componer(feed);
    if (!items.length) return;

    // Première image prête avant l'ouverture (pas d'écran vide puis image qui arrive).
    await imagenNitida(items[0].imagen, window.innerWidth, window.innerHeight).catch(() => null);
    inicializarOverlay();

    if (!isMenuPrincipalActive) return;
    abrirInicio();
}

/**
 * [design] Accueil unique : l'écran des mises en avant EST la page Accueil.
 * Il s'ouvre à chaque visite de l'onglet Accueil (pas seulement au démarrage), la barre d'onglets reste
 * visible par-dessus, et les actions de l'ancien accueil (guide, changements, mentions, don, Discord)
 * sont des boutons du héros qui déclenchent les boutons d'origine de la page (mêmes gestionnaires).
 */
function abrirInicio() {
    const screen = $('news-screen');
    if (!screen || !items.length) return;
    screen.style.display = '';
    document.body.classList.add('inicio-heroe');
    if (screen.classList.contains('open')) return;
    requestAnimationFrame(() => {
        abiertoEn = Date.now();
        interaccion = false;
        screen.scrollTop = 0;
        screen.classList.add('open');
        document.body.style.overflow = 'hidden';
        iniciarAutoRotacion();
        // À la manette, l'arrivée sur l'Accueil met le focus sur la carte affichée (pas sur la rangée d'actions).
        setTimeout(() => {
            const gm = window.gamepadManager;
            const carte = document.querySelector('#news-carousel-track .carousel-item.active');
            if (!gm || !carte || !document.body.classList.contains('gamepad-active')) return;
            if (gm.focusedElement?.closest?.('#hero-actions, #news-carousel-track')) return;
            focoAuto = true;
            try { gm.updateNavigableElements?.(); gm.setFocus(carte); } finally { focoAuto = false; }
        }, 600);
    });
}

const ACCIONES_INICIO = {
    guia: '.nav-btn[data-i18n="inicio.guia-rapida"]',
    cambios: '.nav-btn[data-i18n="inicio.cambios"]',
    legal: '.nav-btn[data-i18n="inicio.aviso-legal"]',
    donar: '.nav-btn[data-i18n="inicio.donar"]',
    discord: '.join-btn'
};
// Quitter l'accueil : dès le clic sur un autre onglet (souris ou LB/RB), puis confirmation par pageReady
// (toute autre navigation, par ex. « Jouer » qui ouvre la bibliothèque).
document.addEventListener('click', (e) => {
    const onglet = e.target.closest?.('.cabecera .btn-nav');
    if (onglet) setMenuPrincipalActive(onglet.dataset.i18n === 'main-window.menuPrincipal');
}, true);
document.addEventListener('pageReady', (e) => setMenuPrincipalActive(e.detail?.pagina === 'menuPrincipal'));

document.addEventListener('click', (e) => {
    const b = e.target.closest?.('#news-screen [data-inicio]');
    if (!b) return;
    const sel = ACCIONES_INICIO[b.dataset.inicio];
    const original = sel && document.querySelector('.menuPrincipal-root ' + sel);
    if (original) { marcarInteraccion(); original.click(); }
});

export function setMenuPrincipalActive(active) {
    isMenuPrincipalActive = active;
    if (active && listenersListos) abrirInicio();
    if (!active) {
        document.body.classList.remove('inicio-heroe');
        // le focus manette ne doit pas rester sur l'accueil qui s'efface
        setTimeout(() => {
            const gm = window.gamepadManager;
            if (gm?.focusedElement && $('news-screen')?.contains(gm.focusedElement)) gm.resetFocusAfterPageChange?.();
        }, 450);
        detenerAutoRotacion();
        cerrarTrailer();
        const screen = $('news-screen');
        // [design] disparition nette : sinon l'écran repasse en mode fenêtre AU-DESSUS de la barre et s'efface lentement
        if (screen) { screen.classList.remove('open', 'closing'); screen.style.display = 'none'; }
        document.body.style.overflow = '';
    }
}
