// [design] Navigateur Nexus Mods intégré — téléchargement SANS clé API.
// • Fenêtre Electron sur une session persistante « persist:nexus » : l'utilisateur se connecte
//   une seule fois sur le site, normalement.
// • « Slow download » / « Manual download » : le fichier est intercepté (will-download), enregistré
//   dans un dossier temporaire, puis installé dans les mods du jeu (mêmes étapes qu'une archive locale).
// • Navigation limitée à https://*.nexusmods.com et aux CDN Nexus ; les autres liens s'ouvrent dehors.
'use strict';

const PARTICION = 'persist:nexus';
const ARCHIVO_OK = /\.(zip|7z|rar)$/i;

// [rework] Captcha / connexion : la page de connexion Nexus (users.nexusmods.com) passe par Cloudflare Turnstile ou
// Google reCAPTCHA, et propose « Se connecter avec Google / Steam / Apple / Discord ». Ces hôtes doivent pouvoir se
// charger DANS la fenêtre (cadres, redirections, fenêtres d'authentification), sinon la vérification échoue.
const HOTES_AUTH = [
    'challenges.cloudflare.com',                       // Turnstile
    'www.google.com', 'www.gstatic.com', 'www.recaptcha.net', 'recaptcha.net',   // reCAPTCHA
    'accounts.google.com', 'appleid.apple.com', 'steamcommunity.com', 'discord.com', 'id.twitch.tv',
    'hcaptcha.com', 'newassets.hcaptcha.com', 'js.hcaptcha.com'
];

// ───────────────────────── Fonctions pures (testées) ─────────────────────────
function hostPermitido(url) {
    let u;
    try { u = new URL(String(url)); } catch { return false; }
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h === 'nexusmods.com' || h.endsWith('.nexusmods.com') || h === 'nexus-cdn.com' || h.endsWith('.nexus-cdn.com');
}

// [rework] Hôte d'authentification / de captcha autorisé dans la fenêtre Nexus (https seulement).
function hostAuth(url) {
    let u;
    try { u = new URL(String(url)); } catch { return false; }
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return HOTES_AUTH.some((x) => h === x || h.endsWith('.' + x));
}

/**
 * [rework] User-Agent de Chrome correspondant au Chromium embarqué, sans jeton « Electron » ni nom d'app.
 * Format réduit de Chrome (« Chrome/144.0.0.0 ») : identique à un vrai Chrome de même version sous Windows.
 */
function uaChrome(versionChrome, plataforma = process.platform) {
    const major = String(versionChrome || '').split('.')[0] || '144';
    const os = plataforma === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : plataforma === 'linux' ? 'X11; Linux x86_64' : 'Windows NT 10.0; Win64; x64';
    return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

// Permissions accordées au site Nexus et aux captchas : rien de sensible (caméra, micro, géolocalisation, notifications…).
// Les captchas ont besoin de l'accès au stockage (cookies tiers dans le cadre Turnstile / reCAPTCHA).
const PERMISOS_OK = new Set(['clipboard-sanitized-write', 'fullscreen', 'storage-access', 'top-level-storage-access']);
const permisoOk = (permiso) => PERMISOS_OK.has(String(permiso));

// https://www.nexusmods.com/<jeu>/mods/<id>?tab=files&file_id=<f>  (aussi /games/<jeu>/mods/<id>)
function analizarUrlNexus(url) {
    let u;
    try { u = new URL(String(url)); } catch { return null; }
    if (!/(^|\.)nexusmods\.com$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/(?:games\/)?([a-z0-9_-]{2,64})\/mods\/(\d+)/i);
    if (!m) return null;
    const fid = u.searchParams.get('file_id') || u.searchParams.get('id');
    return { dominio: m[1].toLowerCase(), modId: m[2], fileId: /^\d+$/.test(fid || '') ? fid : null };
}

// Nom de fichier CDN : « Nom-<modId>-<version>-<horodatage>.7z » (points de la version → tirets).
function analizarNombreArchivo(nombre, modIdEsperado) {
    const n = String(nombre || '').replace(/ \(\d+\)(?=\.[^.]+$)/, '');   // « (1) » ajouté par le navigateur
    const ext = n.match(/\.(zip|7z|rar)$/i);
    if (!ext) return null;
    const base = n.slice(0, -ext[0].length);
    let m = null;
    if (modIdEsperado) {
        const i = base.lastIndexOf(`-${modIdEsperado}-`);
        if (i > 0) m = [null, base.slice(0, i), String(modIdEsperado), base.slice(i + String(modIdEsperado).length + 2)];
    }
    if (!m) {
        const r = base.match(/^(.+?)-(\d+)-(.+)$/);
        if (!r) return null;
        m = r;
    }
    let resto = m[3];
    let ts = null;
    const t = resto.match(/^(.*)-(\d{9,11})$/);
    if (t) { resto = t[1]; ts = Number(t[2]); }
    return { nombre: m[1].replace(/_/g, ' ').trim(), modId: m[2], version: resto.replace(/-/g, '.'), ts };
}

// Le fichier de la liste publique (modFiles) qui correspond à l'archive téléchargée.
function emparejarArchivo(archivos, nombreArchivo, fileId) {
    const lista = Array.isArray(archivos) ? archivos : [];
    if (fileId) { const f = lista.find((x) => String(x.fileId) === String(fileId)); if (f) return f; }
    const limpio = String(nombreArchivo || '').replace(/ \(\d+\)(?=\.[^.]+$)/, '').toLowerCase();
    return lista.find((x) => String(x.uri || '').toLowerCase() === limpio) || null;
}

// ───────────────────────── Fenêtre (Electron) ─────────────────────────
// deps : { instalar(dominio, archivo, meta), broadcast, archivosPublicos(dominio, modId), modPublico(dominio, modId),
//          dominiosConocidos(), dirArchivos(dominio) }
function crear(deps) {
    const { BrowserWindow, session, shell, app } = require('electron');
    const path = require('path');
    const fsp = require('fs').promises;
    let win = null;
    let dominioActual = null;
    let sesionLista = false;
    const UA = uaChrome(process.versions.chrome);   // [rework] même version que le Chromium d'Electron, sans « Electron »
    const tmp = () => path.join(app.getPath('temp'), 'project-lightning-nexus');

    function ventanaPrincipal() {
        return BrowserWindow.getAllWindows().find((w) => w !== win && !w.isDestroyed()) || null;
    }

    async function elegirDominio(pagina) {
        const sel = dominioActual;
        const pd = pagina?.dominio;
        if (pd && pd === sel) return sel;
        // Page d'un autre jeu déjà configuré : on l'installe là où il doit aller.
        if (pd) { try { if ((await deps.dominiosConocidos()).includes(pd)) return pd; } catch {} }
        return sel || pd || null;
    }

    async function alDescargar(item, wc) {
        const nombre = item.getFilename();
        const urlPagina = (() => { try { return wc?.getURL() || ''; } catch { return ''; } })();
        const pagina = analizarUrlNexus(urlPagina) || analizarUrlNexus(item.getReferrer?.() || '');
        if (!ARCHIVO_OK.test(nombre)) {
            // Autre type de fichier : simple téléchargement dans « Téléchargements ».
            item.setSavePath(path.join(app.getPath('downloads'), nombre));
            return;
        }
        // setSavePath doit être appelé de façon synchrone, sinon Electron ouvre une boîte « Enregistrer sous ».
        try { require('fs').mkdirSync(tmp(), { recursive: true }); } catch {}
        const destTmp = path.join(tmp(), `${Date.now()}-${nombre.replace(/[<>:"/\\|?*]/g, '_')}`);
        item.setSavePath(destTmp);
        // Écouteurs posés AVANT toute attente : un petit fichier peut finir tout de suite.
        const id = `dl-${Date.now()}`;
        const base = { dominio: dominioActual, id, nombre, origen: 'navegador' };
        const pDominio = elegirDominio(pagina).then((d) => { base.dominio = d; return d; }, () => base.dominio);
        deps.broadcast('mods:nexusDescarga', { ...base, fase: 'inicio', total: item.getTotalBytes() });
        let ultimo = 0;
        item.on('updated', () => {
            const ahora = Date.now();
            if (ahora - ultimo < 250) return;
            ultimo = ahora;
            const r = item.getReceivedBytes(), t = item.getTotalBytes();
            if (win && !win.isDestroyed() && t) win.setProgressBar(r / t);
            deps.broadcast('mods:progreso', { ...base, fase: 'telechargement', recibido: r, total: t });
            deps.broadcast('mods:nexusDescarga', { ...base, fase: 'progreso', recibido: r, total: t });
        });
        item.once('done', async (_e, estado) => {
            if (win && !win.isDestroyed()) win.setProgressBar(-1);
            if (estado !== 'completed') {
                deps.broadcast('mods:nexusDescarga', { ...base, fase: 'error', error: estado === 'cancelled' ? 'Téléchargement annulé' : 'Téléchargement interrompu' });
                fsp.rm(destTmp, { force: true }).catch(() => {});
                return;
            }
            const dominio = await pDominio;
            try {
                if (!dominio) throw new Error('Choisis d’abord un jeu dans la page Mods');
                const meta = await metaDescarga(dominio, pagina, nombre);
                // L'archive rejoint les autres archives du jeu (réinstallation possible).
                const dirA = deps.dirArchivos(dominio);
                await fsp.mkdir(dirA, { recursive: true });
                const archivo = path.join(dirA, nombre.replace(/[<>:"/\\|?*]/g, '_'));
                try { await fsp.rename(destTmp, archivo); } catch { await fsp.copyFile(destTmp, archivo); await fsp.rm(destTmp, { force: true }); }
                const r = await deps.instalar(dominio, archivo, meta);
                if (r?.fomodPendiente) {
                    deps.broadcast('mods:abrir', { dominio });
                    deps.broadcast('mods:fomodPendiente', { dominio, id: r.id });
                    const p = ventanaPrincipal();
                    if (p) { if (p.isMinimized()) p.restore(); p.focus(); }
                }
                deps.broadcast('mods:nexusDescarga', { ...base, fase: 'fin', nombre: meta.nombre, fomod: !!r?.fomodPendiente, modId: meta.modId });
                if (win && !win.isDestroyed()) win.setTitle(`✓ ${meta.nombre} — Nexus Mods`);
            } catch (err) {
                deps.broadcast('mods:nexusDescarga', { ...base, fase: 'error', error: String(err?.message || err) });
                deps.broadcast('mods:progreso', { dominio, fase: 'error', error: String(err?.message || err) });
            }
        });
    }

    // Identifiants Nexus du fichier : liste publique (sans clé) puis URL de la page, puis nom du fichier.
    async function metaDescarga(dominio, pagina, nombre) {
        const mismoJuego = pagina && pagina.dominio === dominio;
        const parsed = analizarNombreArchivo(nombre, mismoJuego ? pagina.modId : null);
        const modId = (mismoJuego && pagina.modId) || parsed?.modId || null;
        let fichero = null, mod = null;
        if (modId) {
            try { fichero = emparejarArchivo(await deps.archivosPublicos(dominio, modId), nombre, mismoJuego ? pagina.fileId : null); } catch {}
            try { mod = await deps.modPublico(dominio, modId); } catch {}
        }
        const fileId = fichero?.fileId || (mismoJuego ? pagina.fileId : null) || null;
        return {
            id: modId && fileId ? `${modId}-${fileId}` : undefined,
            nombre: mod?.nombre || parsed?.nombre || nombre.replace(ARCHIVO_OK, ''),
            version: fichero?.version || parsed?.version || mod?.version || '',
            modId, fileId,
            autor: mod?.autor || '', imagen: mod?.imagen || '', descripcion: mod?.resume || '',
            categoria: mod?.categoria || '', endorsements: mod?.endorsements || 0, descargas: mod?.descargas || 0,
            nexusUrl: modId ? `https://www.nexusmods.com/${dominio}/mods/${modId}` : ''
        };
    }

    function prepararSesion() {
        const ses = session.fromPartition(PARTICION);
        if (sesionLista) return ses;
        sesionLista = true;
        // [rework] UA de Chrome sur toute la session (pages, cadres du captcha, service workers). Accept-Language laissé
        // par défaut : il doit rester identique à navigator.languages (une différence est un signal de robot). Les Client
        // Hints (Sec-CH-UA, navigator.userAgentData) restent ceux du Chromium embarqué : même version majeure que l'UA,
        // donc cohérents — on ne les falsifie pas (une incohérence UA / Client Hints fait échouer Turnstile).
        ses.setUserAgent(UA);
        ses.on('will-download', (_e, item, wc) => { alDescargar(item, wc).catch(() => {}); });
        // Aucune permission sensible pour le site (caméra, micro, notifications…). [rework] Le contrôle (« check ») donne
        // la même réponse que la demande : Notification.permission et permissions.query() concordent, comme dans Chrome.
        ses.setPermissionRequestHandler((_wc, permiso, cb) => cb(permisoOk(permiso)));
        ses.setPermissionCheckHandler((_wc, permiso) => permisoOk(permiso));
        return ses;
    }

    function abrir({ dominio, url } = {}) {
        if (dominio && /^[a-z0-9_-]{2,64}$/.test(dominio)) dominioActual = dominio;
        const destino = url && hostPermitido(url) ? url : `https://www.nexusmods.com/${dominioActual && !/^local-/.test(dominioActual) ? dominioActual : ''}`;
        if (win && !win.isDestroyed()) {
            if (win.isMinimized()) win.restore();
            win.focus();
            if (url) win.loadURL(destino, { userAgent: UA });
            return { ok: true, url: destino };
        }
        prepararSesion();
        const padre = ventanaPrincipal();
        win = new BrowserWindow({
            width: 1280, height: 860, minWidth: 820, minHeight: 560,
            title: 'Nexus Mods', backgroundColor: '#101114', autoHideMenuBar: true, show: false,
            parent: undefined, icon: padre?.getIcon?.() || undefined,
            // [rework] aucun preload ni script injecté (le captcha doit voir une page intacte) ; isolation et bac à sable gardés
            webPreferences: { partition: PARTICION, contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, webSecurity: true }
        });
        win.setMenuBarVisibility(false);
        win.once('ready-to-show', () => win?.show());
        const wc = win.webContents;
        const bloquear = (ev, url, _enPlace, esPrincipal) => {
            const u = ev?.url || url;
            // [rework] les cadres (Turnstile, reCAPTCHA) ne sont jamais bloqués : « will-redirect » concerne aussi les
            // sous-cadres, et bloquer une redirection du captcha donnait « échec de la vérification ».
            const principal = typeof ev?.isMainFrame === 'boolean' ? ev.isMainFrame : esPrincipal !== false;
            if (!principal) return;
            if (hostPermitido(u) || hostAuth(u)) return;   // connexion Google / Steam / Apple… dans la fenêtre
            ev.preventDefault();
            if (/^https?:\/\//i.test(u)) shell.openExternal(u);
        };
        wc.on('will-navigate', bloquear);
        wc.on('will-redirect', bloquear);
        wc.setWindowOpenHandler(({ url }) => {
            // [rework] fenêtre d'authentification (Google, Apple…) : vraie fenêtre enfant, même session, avec window.opener
            // (le site attend le retour du jeton par cette fenêtre).
            if (hostAuth(url)) {
                return {
                    action: 'allow',
                    overrideBrowserWindowOptions: {
                        width: 520, height: 720, autoHideMenuBar: true, backgroundColor: '#ffffff',
                        webPreferences: { partition: PARTICION, contextIsolation: true, nodeIntegration: false, sandbox: true }
                    }
                };
            }
            if (hostPermitido(url)) { wc.loadURL(url, { userAgent: UA }); return { action: 'deny' }; }
            if (/^https?:\/\//i.test(url)) shell.openExternal(url);
            return { action: 'deny' };
        });
        // Raccourcis : Alt+← / Alt+→, F5, Ctrl+W, Échap = fermer.
        wc.on('before-input-event', (ev, i) => {
            if (i.type !== 'keyDown') return;
            const nav = wc.navigationHistory;
            if (i.alt && i.key === 'ArrowLeft' && nav?.canGoBack()) { nav.goBack(); ev.preventDefault(); }
            else if (i.alt && i.key === 'ArrowRight' && nav?.canGoForward()) { nav.goForward(); ev.preventDefault(); }
            else if (i.key === 'F5') { wc.reload(); ev.preventDefault(); }
            else if ((i.control && i.key.toLowerCase() === 'w')) { win?.close(); ev.preventDefault(); }
        });
        win.on('closed', () => { win = null; deps.broadcast('mods:nexusNavegador', { abierto: false }); });
        win.loadURL(destino, { userAgent: UA });
        deps.broadcast('mods:nexusNavegador', { abierto: true });
        return { ok: true, url: destino };
    }

    return {
        abrir,
        cerrar: () => { if (win && !win.isDestroyed()) win.close(); return { ok: true }; },
        setDominio: (d) => { if (d && /^[a-z0-9_-]{2,64}$/.test(d)) dominioActual = d; },
        abierto: () => !!(win && !win.isDestroyed()),
        // Déconnexion : efface cookies et cache de la session Nexus.
        async olvidar() {
            const ses = prepararSesion();
            await ses.clearStorageData();
            await ses.clearCache();
            return { ok: true };
        }
    };
}

module.exports = { crear, hostPermitido, hostAuth, uaChrome, permisoOk, analizarUrlNexus, analizarNombreArchivo, emparejarArchivo, PARTICION };
