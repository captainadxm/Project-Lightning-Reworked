// [design] Page « Émulateurs » — détection auto, bibliothèque rétro, manettes.
// • Backend : src/main/emulators.js (IPC « emuladores:* »).
// • Aucune configuration : les émulateurs, leurs dossiers et les jeux sont trouvés seuls.
// • Les manettes sont lues par l'API Gamepad du navigateur (à chaud, sans redémarrage).
import { t, cambiarIdioma } from '../../scripts/i18n.js';
import { queryIGDB } from '../../scripts/igdb.js'; // [rework] repli des jaquettes

const api = window.api;
const call = (canal, payload = {}) => api.ejecutarAsync(canal, payload);
const tx = (k, fallback) => {
    const v = t('emuladores.' + k);
    return v && v !== 'emuladores.' + k ? v : fallback;
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const S = {
    emuladores: [],
    resumen: { total: 0, instalados: 0, sistemas: [] },
    ajustes: { rutas: [], scanAuto: true, mando: null },
    roms: [],
    sistemas: [],
    tab: 'emuladores',
    filtro: '',
    sistema: 'todos',
    truncado: false,
    pads: [],
    padActivo: 0,
    listo: false,
    cargando: false,
    filtroEmu: '',          // [design] recherche d'émulateurs
    familia: 'todas',       // filtre par constructeur
    orden: 'nom',           // tri des jeux
    majs: {},               // [rework] état des mises à jour par émulateur
    covers: {},             // [rework] jaquettes par id de jeu (URL locale ou null)
    favoris: new Set((() => { try { return JSON.parse(localStorage.getItem('pl-emu-favoris') || '[]'); } catch { return []; } })())
};

const $ = (sel, root = document) => root.querySelector(sel);
const elSub = $('#emu-sub');
const elStatus = $('#emu-status');
const elGrid = $('#emu-grid');
const elEmpty = $('#emu-empty');
const elGames = $('#emu-games');
const elGamesEmpty = $('#emu-games-empty');
const elSystems = $('#emu-systems');
const elGameCount = $('#emu-game-count');
const elSearch = $('#emu-search');
const elPads = $('#emu-pads');
const elPadsEmpty = $('#emu-pads-empty');
const elPadTest = $('#emu-pad-test');
const elPadTestName = $('#emu-pad-test-name');
const elPadButtons = $('#emu-pad-buttons');
const elPadAxes = $('#emu-pad-axes');
const elFolders = $('#emu-folders');

const COLORES = [
    ['#8ef0c0', '#2f9e6a'], ['#a9c9ff', '#4763c9'], ['#ffd28a', '#c9802f'], ['#f6a6ff', '#9a3fb0'],
    ['#9ff0e6', '#278c83'], ['#ffb3a7', '#c04a3a'], ['#d8c2ff', '#6b4fb3'], ['#c9f08a', '#6b9e2f']
];
const CORTO = {    ps1: 'PS1', ps2: 'PS2', ps3: 'PS3', psp: 'PSP', psvita: 'PSV', ps4: 'PS4',
    gc: 'GC', wii: 'WII', wiiu: 'WIIU', switch: 'SWITCH', nes: 'NES', snes: 'SNES', n64: 'N64',
    gb: 'GB', gbc: 'GBC', gba: 'GBA', nds: 'NDS', '3ds': '3DS', genesis: 'MD', sms: 'SMS', gg: 'GG',
    saturn: 'SAT', dreamcast: 'DC', xbox: 'XBX', xbox360: 'X360', arcade: 'ARC', multi: 'MULTI'
};

// Domaine du site officiel, utilisé comme repère quand l'émulateur n'est pas installé.
function sitio(web) {
    try { return new URL(web).hostname.replace(/^www\./, ''); } catch { return ''; }
}

function setStatus(msg, tipo = 'info') {
    if (!msg) { elStatus.textContent = ''; delete elStatus.dataset.tipo; return; }
    elStatus.textContent = msg;
    elStatus.dataset.tipo = tipo;
}

function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + ' Go';
    if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(0) + ' Mo';
    if (n >= 1024) return (n / 1024).toFixed(0) + ' Ko';
    return n + ' o';
}

// ───────────────────────── Chargement ─────────────────────────
async function cargar({ forzar = false } = {}) {
    if (S.cargando) return;
    S.cargando = true;
    setStatus(tx('detection', 'Détection des émulateurs et des jeux…'), 'info');
    try {
        const detect = await call('emuladores:detectar', { forzar }).catch(() => null);
        if (detect?.ok) {
            S.emuladores = detect.emuladores || [];
            S.resumen = detect.resumen || S.resumen;
            S.ajustes = detect.ajustes || S.ajustes;
        } else if (detect?.error) {
            setStatus(detect.error, 'error');
        }

        const roms = await call('emuladores:roms', { forzar }).catch(() => null);
        if (roms?.ok) {
            S.roms = roms.juegos || [];
            S.sistemas = roms.sistemas || [];
            S.truncado = !!roms.truncado;
        } else if (roms?.error) {
            setStatus(roms.error, 'error');
        }

        pintarTodo();
        const n = S.resumen.instalados || 0;
        const total = S.roms.length;
        setStatus(
            n
                ? `${n} ${tx('emulateursTrouves', 'émulateur(s) détecté(s)')} · ${total} ${tx('jeuxTrouves', 'jeu(x) rétro')}${S.truncado ? ' · ' + tx('analysePartielle', 'analyse partielle (dossier très volumineux)') : ''}`
                : tx('aucunTrouve', 'Aucun émulateur détecté pour le moment.'),
            n ? 'ok' : 'info'
        );
    } finally {
        S.cargando = false;
    }
    if (S.resumen.instalados) verifierMajs().catch(() => {});
}

// [rework] Mises à jour : vérifiées après la détection, sans bloquer l'affichage.
async function verifierMajs() {
    const r = await call('emuladores:majVerifier').catch(() => null);
    if (!r?.ok) return;
    S.majs = r.etats || {};
    const box = $('#emu-maj-auto');
    if (box) box.checked = r.majAuto !== false;
    pintarEmuladores();
    const n = Object.values(S.majs).filter((m) => m.disponible).length;
    if (n && !S.cargando) setStatus(`${n} ${tx('majsDispo', 'mise(s) à jour d’émulateur disponible(s).')}`, 'info');
}

// ───────────────────────── Rendu ─────────────────────────
function pintarTodo() {
    $('#stat-emus').textContent = S.resumen.instalados || 0;
    $('#stat-games').textContent = S.roms.length;
    $('#stat-pads').textContent = S.pads.length;
    $('#count-emus').textContent = S.resumen.instalados || 0;
    $('#count-games').textContent = S.roms.length;
    elSub.textContent = `${S.resumen.instalados || 0} ${tx('emulateursTrouves', 'émulateurs détectés')} · ${S.roms.length} ${tx('jeuxTrouves', 'jeux rétro')} · ${S.ajustes.rutas.length} ${tx('dossiers', 'dossier(s)')}`;
    pintarGuia();
    pintarEmuladores();
    pintarSistemas();
    pintarJuegos();
    pintarDossiers();
    pintarManos();
}

// [design] Constructeurs (filtres et couleurs) et émulateur conseillé par console
const FAMILIAS = {
    nintendo: { label: 'Nintendo', c: ['#ff6b6b', '#c0262d'], sys: ['nes', 'snes', 'n64', 'gb', 'gbc', 'gba', 'nds', '3ds', 'gc', 'wii', 'wiiu', 'switch'] },
    playstation: { label: 'PlayStation', c: ['#6aa8ff', '#1f4fc4'], sys: ['ps1', 'ps2', 'ps3', 'ps4', 'psp', 'psvita'] },
    xbox: { label: 'Xbox', c: ['#7ee07e', '#1f8f3a'], sys: ['xbox', 'xbox360'] },
    sega: { label: 'Sega', c: ['#7fd0ff', '#2470b8'], sys: ['genesis', 'sms', 'gg', 'saturn', 'dreamcast'] },
    multi: { label: 'Multi-consoles', c: ['#d8c2ff', '#6b4fb3'], sys: ['multi', 'arcade'] }
};
const familiaDe = (systems = []) => {
    const n = {};
    for (const s of systems) for (const [k, f] of Object.entries(FAMILIAS)) if (f.sys.includes(s)) n[k] = (n[k] || 0) + 1;
    if (systems.includes('multi')) return 'multi';
    return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] || 'multi';
};
const CONSEILLE = { retroarch: 1, pcsx2: 1, rpcs3: 1, dolphin: 1, cemu: 1, ryujinx: 1, azahar: 1, ppsspp: 1, duckstation: 1, mgba: 1, melonds: 1, xemu: 1, xenia: 1, shadps4: 1, vita3k: 1 };

function carteEmulador(e) {
    const fam = FAMILIAS[familiaDe(e.systems)];
    const maj = S.majs[e.id];
    const estado = e.found
        ? (maj?.disponible
            ? `<span class="emu-state maj" title="${esc((maj.actuelle || '?') + ' → ' + (maj.derniere || ''))}"><i></i>${esc(tx('majDispo', 'Mise à jour disponible'))}</span>`
            : `<span class="emu-state ok"><i></i>${esc(tx('installe', 'Installé'))}${(maj?.actuelle || e.version) ? ' · ' + esc(String(maj?.actuelle || e.version).slice(0, 18)) : ''}</span>`)
        : e.configDir
            ? `<span class="emu-state cfg"><i></i>${esc(tx('configSeule', 'Config trouvée'))}</span>`
            : (CONSEILLE[e.id] ? `<span class="emu-state reco"><i></i>Conseillé</span>` : '');
    const chips = e.systems.slice(0, 4)
        .map((s) => `<span class="emu-chip">${esc(tx('sys.' + s, CORTO[s] || s))}</span>`).join('')
        + (e.systems.length > 4 ? `<span class="emu-chip more">+${e.systems.length - 4}</span>` : '');
    // [rework] Installé : Ouvrir (+ Mettre à jour). Absent : Télécharger + « J'ai déjà cet émulateur ».
    const btnMaj = e.found && maj?.disponible
        ? (maj.portable
            ? `<button type="button" class="emu-btn small focusable" data-gamepad-focus data-act="maj" data-id="${esc(e.id)}">${esc(tx('mettreAJour', 'Mettre à jour'))} ${esc(maj.derniere || '')}</button>`
            : `<button type="button" class="emu-btn small ghost focusable" data-gamepad-focus data-act="majPage" data-id="${esc(e.id)}">${esc(tx('voirMaj', 'Voir la mise à jour'))}</button>`)
        : '';
    const acciones = e.found
        ? `<button type="button" class="emu-btn small primary focusable" data-gamepad-focus data-act="lanzar" data-id="${esc(e.id)}">${esc(tx('lancer', 'Ouvrir'))}</button>${btnMaj}
           <button type="button" class="mods-ico emu-ico focusable" data-gamepad-focus data-act="carpeta" data-id="${esc(e.id)}" title="${esc(tx('dossier', 'Dossier'))}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></button>`
        : `<button type="button" class="emu-btn small focusable" data-gamepad-focus data-act="web" data-id="${esc(e.id)}"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>${esc(tx('telecharger', 'Télécharger'))}</button>
           <button type="button" class="emu-link focusable" data-gamepad-focus data-act="exe" data-id="${esc(e.id)}">${esc(tx('jaiDeja', 'J’ai déjà cet émulateur'))}</button>
           ${e.configDir ? `<button type="button" class="mods-ico emu-ico focusable" data-gamepad-focus data-act="carpeta" data-id="${esc(e.id)}" title="${esc(tx('dossier', 'Dossier'))}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></button>` : ''}`;
    return `<article class="emu-card ${e.found ? 'is-found' : 'is-missing'}" data-emu="${esc(e.id)}">
        <div class="emu-card-top">
            <div class="emu-logo" style="--logo-a:${fam.c[0]};--logo-b:${fam.c[1]}">${esc(e.name.slice(0, 2))}</div>
            <div class="emu-card-title">
                <h3>${esc(e.name)}</h3>
                <p title="${esc(e.exe || e.configDir || e.web || '')}">${esc(e.found ? (e.exe || '') : (e.configDir ? tx('configSansExe', 'Configuration trouvée, programme introuvable') : (sitio(e.web) || '')))}</p>
            </div>
            ${estado}
        </div>
        <div class="emu-systems-list">${chips}</div>
        <div class="emu-card-actions">${acciones}</div>
    </article>`;
}

function pintarFiltrosEmu() {
    const el = $('#emu-emu-filters');
    if (!el) return;
    const presentes = new Set(S.emuladores.map((e) => familiaDe(e.systems)));
    const opts = [['todas', 'Toutes'], ['installes', 'Installés'], ...Object.entries(FAMILIAS).filter(([k]) => presentes.has(k)).map(([k, f]) => [k, f.label])];
    el.innerHTML = opts.map(([k, l]) => `<button type="button" class="focusable ${S.familia === k ? 'active' : ''}" data-gamepad-focus data-fam="${k}">${esc(l)}</button>`).join('');
}

function pintarEmuladores() {
    const q = S.filtroEmu.trim().toLowerCase();
    const lista = S.emuladores.filter((e) => {
        if (S.familia === 'installes' && !e.found) return false;
        if (!['todas', 'installes'].includes(S.familia) && familiaDe(e.systems) !== S.familia) return false;
        if (!q) return true;
        const sys = e.systems.map((s) => `${s} ${CORTO[s] || ''} ${tx('sys.' + s, '')}`).join(' ');
        return `${e.name} ${sys}`.toLowerCase().includes(q);
    });
    const inst = lista.filter((e) => e.found);
    const rest = lista.filter((e) => !e.found).sort((a, b) => (CONSEILLE[b.id] || 0) - (CONSEILLE[a.id] || 0));
    elEmpty.hidden = lista.length > 0;
    const bloc = (titre, arr) => arr.length ? `<h2 class="e2-section">${esc(titre)} <span>${arr.length}</span></h2><div class="e2-grid">${arr.map(carteEmulador).join('')}</div>` : '';
    elGrid.innerHTML = bloc('Installés', inst) + bloc(inst.length ? 'À installer' : 'Émulateurs disponibles', rest);
    pintarFiltrosEmu();
}

function pintarGuia() {
    const g = $('#emu-guide');
    if (!g) return;
    const n = S.resumen.instalados || 0, d = (S.ajustes.rutas || []).length, j = S.roms.length;
    g.hidden = n > 0 && d > 0 && j > 0;
    const step = (sel, ok, txt) => { const b = g.querySelector(`[data-step="${sel}"]`); b?.classList.toggle('is-done', ok); const sm = b?.querySelector('small'); if (sm) sm.textContent = txt; };
    step('emuladores', n > 0, n ? `${n} installé${n > 1 ? 's' : ''}` : 'Choisis-en un dans la liste ci-dessous');
    step('dossier', d > 0, d ? `${d} dossier${d > 1 ? 's' : ''} suivi${d > 1 ? 's' : ''}` : 'Le dossier où sont rangés tes ROMs et ISO');
    step('jeux', j > 0, j ? `${j} jeu${j > 1 ? 'x' : ''} prêt${j > 1 ? 's' : ''}` : 'Les jeux trouvés apparaîtront dans « Mes jeux »');
}

function pintarSistemas() {
    const total = S.sistemas.reduce((n, s) => n + s.count, 0);
    const nFav = S.roms.filter((j) => S.favoris.has(j.path)).length;
    elSystems.innerHTML = `<button type="button" class="focusable ${S.sistema === 'todos' ? 'active' : ''}" data-gamepad-focus data-sys="todos">${esc(tx('tous', 'Tous'))} · ${total}</button>`
        + (nFav ? `<button type="button" class="focusable ${S.sistema === 'favoris' ? 'active' : ''}" data-gamepad-focus data-sys="favoris">★ Favoris · ${nFav}</button>` : '')
        + S.sistemas.map((s) => `<button type="button" class="focusable ${S.sistema === s.id ? 'active' : ''}" data-gamepad-focus data-sys="${esc(s.id)}">${esc(CORTO[s.id] || s.label)} · ${s.count}</button>`).join('');
}

function juegosFiltrados() {
    const f = S.filtro.trim().toLowerCase();
    return S.roms.filter((j) => {
        if (S.sistema === 'favoris') { if (!S.favoris.has(j.path)) return false; }
        else if (S.sistema !== 'todos' && j.system !== S.sistema) return false;
        if (!f) return true;
        return j.name.toLowerCase().includes(f) || j.path.toLowerCase().includes(f);
    });
}

function ordenar(lista) {
    const l = [...lista];
    if (S.orden === 'systeme') l.sort((a, b) => (a.systemLabel || '').localeCompare(b.systemLabel || '') || a.name.localeCompare(b.name));
    else if (S.orden === 'taille') l.sort((a, b) => (b.size || 0) - (a.size || 0));
    else l.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    // favoris en tête
    l.sort((a, b) => (S.favoris.has(b.path) ? 1 : 0) - (S.favoris.has(a.path) ? 1 : 0));
    return l;
}

function pintarJuegos() {
    const lista = ordenar(juegosFiltrados());
    elGameCount.textContent = `${lista.length} ${tx('jeuxTrouves', 'jeux')}${S.truncado ? ' · ' + tx('partiel', 'partiel') : ''}`;
    elGamesEmpty.hidden = S.roms.length > 0;
    const limite = 300;
    elGames.innerHTML = lista.slice(0, limite).map(filaJuego).join('');
    chargerCovers(lista.slice(0, limite)).catch(() => {});
    if (lista.length > limite) {
        const mas = document.createElement('button');
        mas.type = 'button';
        mas.className = 'emu-btn ghost emu-more focusable';
        mas.dataset.gamepadFocus = '';
        mas.textContent = `+ ${lista.length - limite} ${tx('autres', 'autres jeux')}`;
        mas.addEventListener('click', () => { elGames.innerHTML = lista.map(filaJuego).join(''); });
        elGames.appendChild(mas);
    }
}

// [rework] Jaquette : image nette (contain) sur un fond flouté de la même image.
function artCover(url) {
    const u = esc(url);
    return `<img class="e2-cover-bg" src="${u}" alt="" aria-hidden="true" loading="lazy"><img class="e2-cover" src="${u}" alt="" loading="lazy">`;
}

// [rework] Jaquettes des jeux affichés : libretro (main, en cache local), puis IGDB via le proxy de l'application.
let coversJeton = 0;
async function chargerCovers(lista) {
    const jeton = ++coversJeton;
    const manquants = lista.filter((j) => !(j.id in S.covers)).slice(0, 300);
    if (!manquants.length) return;
    const r = await call('emuladores:covers', { juegos: manquants.map((j) => ({ id: j.id, name: j.name, system: j.system })) }).catch(() => null);
    if (!r?.ok || jeton !== coversJeton) return;
    const sansImage = [];
    for (const j of manquants) {
        const c = r.covers?.[j.id];
        if (c?.url) { S.covers[j.id] = c.url; appliquerCover(j.id); }
        else if (c?.echec && !c.igdbTente) sansImage.push(j);
        else S.covers[j.id] = null;
    }
    // Repli IGDB (séquentiel, 25 max par passage pour ménager le proxy).
    for (const j of sansImage.slice(0, 25)) {
        if (jeton !== coversJeton) return;
        const titre = j.name.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/\s*[\[(].*?[\])]\s*/g, ' ').replace(/[-_. ](rvz|nkit|iso|wbfs)$/i, '').replace(/"/g, '').trim();
        const plat = r.plataformas?.[j.system];
        let url = null;
        try {
            const res = await queryIGDB('games', `search "${titre}"; fields name,cover.image_id,platforms; ${plat ? `where platforms = (${plat});` : ''} limit 5;`);
            const g = (res || []).find((x) => x.cover?.image_id);
            if (g) url = `https://images.igdb.com/igdb/image/upload/t_cover_big_2x/${g.cover.image_id}.jpg`;
        } catch { /* proxy indisponible */ }
        const m = await call('emuladores:coverMemoriser', { name: j.name, system: j.system, url }).catch(() => null);
        S.covers[j.id] = m?.url || null;
        if (S.covers[j.id]) appliquerCover(j.id);
    }
}

function appliquerCover(id) {
    const el = elGames.querySelector(`[data-cover-id="${CSS.escape(id)}"]`);
    if (!el || !S.covers[id]) return;
    el.classList.add('has-cover');
    el.querySelector('b')?.remove();
    el.insertAdjacentHTML('afterbegin', artCover(S.covers[id]));
}

function filaJuego(j) {
    const fam = FAMILIAS[familiaDe([j.system])];
    const fav = S.favoris.has(j.path);
    const boton = j.emulator
        ? `<button type="button" class="emu-btn small primary focusable" data-gamepad-focus data-play="${esc(j.path)}" data-emu="${esc(j.emulator)}"><svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M7 4v16l13-8z"/></svg>${esc(tx('jouer', 'Jouer'))}</button>`
        : `<button type="button" class="emu-btn small focusable" data-gamepad-focus data-need="${esc(j.system)}">${esc(tx('installerEmu', 'Installer l’émulateur'))}</button>`;
    const titre = j.name.replace(/\s*[\[(].*?[\])]\s*/g, ' ').replace(/[-_. ](rvz|nkit|iso|wbfs)$/i, '').replace(/_/g, ' ').trim() || j.name;   // [rework] « -RVZ »
    return `<div class="emu-game e2-tile" style="--fam-a:${fam.c[0]};--fam-b:${fam.c[1]}">
        <div class="e2-tile-art${S.covers[j.id] ? ' has-cover' : ''}" data-cover-id="${esc(j.id)}">${S.covers[j.id] ? artCover(S.covers[j.id]) : `<b>${esc(titre.slice(0, 1).toUpperCase())}</b>`}<span>${esc(CORTO[j.system] || j.systemLabel)}</span></div>
        <button type="button" class="e2-fav ${fav ? 'on' : ''}" data-fav="${esc(j.path)}" title="${fav ? 'Retirer des favoris' : 'Ajouter aux favoris'}" aria-pressed="${fav}">★</button>
        <div class="emu-game-info">
            <div class="emu-game-name" title="${esc(j.name)}">${esc(titre)}</div>
            <div class="emu-game-meta" title="${esc(j.path)}">${esc(j.systemLabel || '')} · ${esc(j.ext.slice(1).toUpperCase())} · ${fmtSize(j.size)}</div>
        </div>
        ${boton}
    </div>`;
}

function pintarDossiers() {
    const auto = $('#emu-auto-scan');
    if (auto) auto.checked = S.ajustes.scanAuto !== false;
    const majAuto = $('#emu-maj-auto');   // [rework]
    if (majAuto) majAuto.checked = S.ajustes.majAuto !== false;
    const rutas = S.ajustes.rutas || [];
    elFolders.innerHTML = rutas.length
        ? rutas.map((r) => {
            const n = S.roms.filter((j) => j.path.toLowerCase().startsWith(r.toLowerCase())).length;
            return `<div class="emu-folder">
                <div class="emu-folder-info">
                    <div class="emu-folder-path" title="${esc(r)}">${esc(r)}</div>
                    <div class="emu-folder-meta">${n} ${tx('jeuxTrouves', 'jeu(x)')}</div>
                </div>
                <button type="button" class="emu-btn small ghost focusable" data-gamepad-focus data-folder-open="${esc(r)}">${esc(tx('ouvrir', 'Ouvrir'))}</button>
                <button type="button" class="emu-btn small ghost focusable" data-gamepad-focus data-folder-del="${esc(r)}">${esc(tx('retirer', 'Retirer'))}</button>
            </div>`;
        }).join('')
        : `<div class="emu-empty"><h3>${esc(tx('aucunDossier', 'Aucun dossier'))}</h3><p>${esc(tx('aucunDossierTexte', 'Ajoute le dossier où sont rangés tes jeux rétro.'))}</p></div>`;
}

function pintarManos() {
    elPads.innerHTML = S.pads.map((p, i) => `<button type="button" class="emu-pad focusable" data-gamepad-focus data-pad="${i}" style="text-align:left;background:rgba(255,255,255,.05);cursor:pointer">
        <div class="emu-pad-icon">🎮</div>
        <div style="min-width:0">
            <div class="emu-pad-name">${esc(p.id)}</div>
            <div class="emu-pad-meta">${p.mapping === 'standard' ? 'XInput / standard' : esc(p.mapping)} · ${p.buttons} ${esc(tx('boutons', 'boutons'))} · ${p.axes} ${esc(tx('axes', 'axes'))}</div>
        </div>
    </button>`).join('');
    elPadsEmpty.hidden = S.pads.length > 0;
    elPadTest.hidden = S.pads.length === 0;
    if (S.pads.length) {
        if (S.padActivo >= S.pads.length) S.padActivo = 0;
        elPadTestName.textContent = S.pads[S.padActivo].id;
    }
}

// ───────────────────────── Manettes ─────────────────────────
function leerPads() {
    try {
        const pads = navigator.getGamepads ? [...navigator.getGamepads()] : [];
        return pads.filter(Boolean).map((p) => ({
            index: p.index,
            id: p.id,
            mapping: p.mapping || 'standard',
            buttons: p.buttons?.length || 0,
            axes: p.axes?.length || 0,
            connected: p.connected
        }));
    } catch { return []; }
}

function refrescarPads() {
    const nuevos = leerPads();
    const cambio = nuevos.length !== S.pads.length || nuevos.some((p, i) => S.pads[i]?.id !== p.id);
    S.pads = nuevos;
    $('#stat-pads').textContent = S.pads.length;
    if (cambio) pintarManos();
    if (S.tab === 'manettes') animarPad();
}

let rafPad = 0;
function animarPad() {
    cancelAnimationFrame(rafPad);
    const step = () => {
        const p = leerPads()[S.padActivo];
        if (!p) { rafPad = requestAnimationFrame(step); return; }
        const gp = navigator.getGamepads()[p.index];
        if (gp) {
            if (!elPadButtons.children.length) {
                elPadButtons.innerHTML = ['A', 'B', 'X', 'Y'].map((n, i) => `<div class="emu-pad-key" data-key="${i}">${n}</div>`).join('');
                elPadAxes.innerHTML = ['X', 'Y', 'Z', 'R'].map((n, i) => `<div class="emu-axis"><span>${n}</span><div class="emu-axis-track"><div class="emu-axis-dot" data-axis="${i}"></div></div></div>`).join('');
            }
            for (let i = 0; i < 4; i++) {
                const key = elPadButtons.querySelector(`[data-key="${i}"]`);
                if (!key) continue;
                const on = !!gp.buttons?.[i]?.pressed;
                key.classList.toggle('on', on);
            }
            for (let i = 0; i < 4; i++) {
                const dot = elPadAxes.querySelector(`[data-axis="${i}"]`);
                if (!dot) continue;
                const v = Number(gp.axes?.[i] || 0);
                dot.style.left = `${50 + Math.max(-1, Math.min(1, v)) * 46}%`;
            }
        }
        rafPad = requestAnimationFrame(step);
    };
    rafPad = requestAnimationFrame(step);
}

function detenerPad() {
    cancelAnimationFrame(rafPad);
}

// ───────────────────────── Actions ─────────────────────────
async function lanzarJuego(romPath, emuladorId) {
    setStatus(tx('lancement', 'Lancement du jeu…'), 'info');
    const r = await call('emuladores:lanzar', { romPath, emuladorId: emuladorId || null }).catch((e) => ({ ok: false, error: e.message }));
    if (r?.ok) setStatus(`${tx('lance', 'Lancé dans')} ${r.emulator || emuladorId}.`, 'ok');
    else setStatus(r?.error || tx('erreurLancement', 'Impossible de lancer le jeu.'), 'error');
}

async function accionEmulador(act, id) {
    const emu = S.emuladores.find((e) => e.id === id);
    if (!emu) return;
    if (act === 'lanzar') {
        setStatus(`${tx('ouverture', 'Ouverture de')} ${emu.name}…`, 'info');
        const r = await call('emuladores:lanzar', { emuladorId: id }).catch((e) => ({ ok: false, error: e.message }));
        setStatus(r?.ok ? `${emu.name} ${tx('ouvert', 'est ouvert.')}` : (r?.error || 'Erreur'), r?.ok ? 'ok' : 'error');
    } else if (act === 'carpeta') {
        const r = await call('emuladores:abrirCarpeta', { emuladorId: id }).catch((e) => ({ ok: false, error: e.message }));
        if (r?.ok === false) setStatus(r.error, 'error');
    } else if (act === 'web') {
        await call('emuladores:abrirWeb', { url: emu.web }).catch(() => {});
    } else if (act === 'exe') {   // [rework]
        const r = await call('emuladores:elegirExe', { id }).catch((e) => ({ ok: false, error: e.message }));
        if (r?.cancelado) return;
        if (!r?.ok) { setStatus(r?.error || 'Erreur', 'error'); return; }
        S.emuladores = r.emuladores || S.emuladores; S.resumen = r.resumen || S.resumen; S.ajustes = r.ajustes || S.ajustes;
        pintarTodo();
        setStatus(r.avertissement
            ? tx('exeDouteux', 'Exécutable enregistré, mais son nom ne correspond pas à cet émulateur : vérifiez avec « Ouvrir ».')
            : `${emu.name} : ${tx('exeEnregistre', 'emplacement enregistré.')}`, r.avertissement ? 'error' : 'ok');
        verifierMajs();
    } else if (act === 'maj') {
        setStatus(`${tx('majEnCours', 'Mise à jour de')} ${emu.name}… ${tx('majSauvegarde', '(sauvegarde de l’ancienne version, configurations conservées)')}`, 'info');
        const r = await call('emuladores:majAppliquer', { id }).catch((e) => ({ ok: false, error: e.message }));
        if (r?.ok) { setStatus(`${emu.name} ${tx('majFaite', 'mis à jour en')} ${r.version}.`, 'ok'); await cargar({ forzar: true }); }
        else setStatus(r?.error || 'Erreur', 'error');
    } else if (act === 'majPage') {
        const page = S.majs[id]?.page;
        if (page) await call('emuladores:abrirWeb', { url: page }).catch(() => {});
    }
}

function activarTab(tab) {
    S.tab = tab;
    document.querySelectorAll('#emu-tabs [data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.emu-panel').forEach((p) => { p.hidden = p.dataset.panel !== tab; p.classList.toggle('active', p.dataset.panel === tab); });
    if (tab === 'manettes') { refrescarPads(); animarPad(); } else detenerPad();
    if (tab === 'dossiers') pintarDossiers();
    if (tab === 'jeux') { pintarSistemas(); pintarJuegos(); }
}

// ───────────────────────── Écouteurs ─────────────────────────
$('#emu-rescan')?.addEventListener('click', () => cargar({ forzar: true }));
$('#emu-add-folder')?.addEventListener('click', async () => {
    const r = await call('emuladores:addRuta').catch(() => null);
    if (r?.ok) { S.ajustes = r; setStatus(tx('dossierAjoute', 'Dossier ajouté, analyse en cours…'), 'ok'); await cargar({ forzar: true }); }
});
$('#emu-open-folder')?.addEventListener('click', () => call('emuladores:abrirCarpeta', { ruta: S.ajustes.rutas[0] || null }));
$('#emu-games-add')?.addEventListener('click', () => $('#emu-add-folder')?.click());
$('#emu-folder-add')?.addEventListener('click', () => $('#emu-add-folder')?.click());
$('#emu-folder-scan')?.addEventListener('click', () => cargar({ forzar: true }));
$('#emu-auto-scan')?.addEventListener('change', async (ev) => {
    const r = await call('emuladores:setAjustes', { scanAuto: ev.target.checked }).catch(() => null);
    if (r?.ok) S.ajustes = r;
});

$('#emu-maj-auto')?.addEventListener('change', async (ev) => {   // [rework]
    const r = await call('emuladores:setAjustes', { majAuto: ev.target.checked }).catch(() => null);
    if (r?.ok) S.ajustes = r;
});

$('#emu-tabs')?.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-tab]');
    if (b) activarTab(b.dataset.tab);
});

elSystems.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-sys]');
    if (!b) return;
    S.sistema = b.dataset.sys;
    pintarSistemas();
    pintarJuegos();
});

elSearch.addEventListener('input', (ev) => {
    S.filtro = ev.target.value;
    pintarJuegos();
});

elGrid.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-act]');
    if (b) accionEmulador(b.dataset.act, b.dataset.id);
});

elGames.addEventListener('click', (ev) => {
    const play = ev.target.closest('[data-play]');
    if (play) { lanzarJuego(play.dataset.play, play.dataset.emu); return; }
    const need = ev.target.closest('[data-need]');
    if (need) {
        activarTab('emuladores');
        setStatus(`${tx('aucunEmuPour', 'Aucun émulateur installé pour')} ${need.dataset.need.toUpperCase()}.`, 'error');
    }
});

elPads.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-pad]');
    if (!b) return;
    S.padActivo = Number(b.dataset.pad) || 0;
    elPadButtons.innerHTML = '';
    elPadAxes.innerHTML = '';
    pintarManos();
    animarPad();
});

$('#emu-pad-sync')?.addEventListener('click', async () => {
    const p = S.pads[S.padActivo] || S.pads[0];
    if (!p) { setStatus(tx('brancherManette', 'Branche une manette avant de synchroniser.'), 'error'); return; }
    const r = await call('emuladores:guardarMando', { id: p.id, label: p.id, mapping: p.mapping, buttons: p.buttons, axes: p.axes }).catch((e) => ({ ok: false, error: e.message }));
    if (r?.ok) {
        S.ajustes.mando = r.perfil;
        setStatus(tx('synchroOk', 'Manette synchronisée : elle est reconnue par l’application et par tes émulateurs compatibles.'), 'ok');
    } else setStatus(r?.error || 'Erreur', 'error');
});

elFolders.addEventListener('click', async (ev) => {
    const del = ev.target.closest('[data-folder-del]');
    if (del) {
        const r = await call('emuladores:quitarRuta', { ruta: del.dataset.folderDel }).catch(() => null);
        if (r?.ok) { S.ajustes = r; pintarTodo(); }
        return;
    }
    const open = ev.target.closest('[data-folder-open]');
    if (open) call('emuladores:abrirCarpeta', { ruta: open.dataset.folderOpen });
});

// [design] recherche / filtres / tri / favoris / démarrage guidé
$('#emu-emu-search')?.addEventListener('input', (ev) => { S.filtroEmu = ev.target.value; pintarEmuladores(); });
$('#emu-emu-filters')?.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-fam]');
    if (!b) return;
    S.familia = b.dataset.fam;
    pintarEmuladores();
});
$('#emu-sort')?.addEventListener('change', (ev) => { S.orden = ev.target.value; pintarJuegos(); });
elGames.addEventListener('click', (ev) => {
    const f = ev.target.closest('[data-fav]');
    if (!f) return;
    ev.stopPropagation();
    const p = f.dataset.fav;
    if (S.favoris.has(p)) S.favoris.delete(p); else S.favoris.add(p);
    try { localStorage.setItem('pl-emu-favoris', JSON.stringify([...S.favoris])); } catch {}
    pintarSistemas(); pintarJuegos();
}, true);
$('#emu-guide')?.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-step]');
    if (!b) return;
    if (b.dataset.step === 'dossier') $('#emu-add-folder')?.click();
    else activarTab(b.dataset.step);
});

window.addEventListener('gamepadconnected', refrescarPads);
window.addEventListener('gamepaddisconnected', refrescarPads);

// ───────────────────────── Démarrage ─────────────────────────
async function iniciar() {
    try {
        const lang = (window.getMainWindowLanguage && window.getMainWindowLanguage()) ||
            localStorage.getItem('idioma-preferido') || 'fr';
        await cambiarIdioma(lang);
    } catch { /* la page reste utilisable en français */ }
    await cargar();
    activarTab(S.roms.length ? 'jeux' : 'emuladores');   // [design] les jeux d'abord quand il y en a
    refrescarPads();
    S.listo = true;
}

iniciar();
setInterval(refrescarPads, 1200);

document.addEventListener('pageReady', (ev) => {
    if (ev.detail?.pagina !== 'emuladores' || !S.listo) return;
    if (S.ajustes.scanAuto !== false) cargar({ forzar: false });
});
