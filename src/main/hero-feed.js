// Flux des mises en avant (écran « Dernières nouvelles ») — canaux IPC « hero:* ».
// Sources, toutes publiques et sans clé :
//   1. les actualités Project Lightning (le même Gist qu'avant) ;
//   2. Steam « Les plus souhaités » (jeux ultra attendus) et « Nouveautés populaires » ;
//   3. la liste de veille de l'utilisateur (« Ma liste ») : jeu Steam ou fiche IGDB, pour un jeu
//      pas encore référencé sur Steam (GTA VI sur PC, par exemple) ;
//   4. les jeux possédés, ajoutés par l'interface.
// Cache horodaté dans userData/hero-feed.json, rafraîchi toutes les 30 min. Hors ligne ou en cas
// d'échec : on garde le cache tel quel (rien ne clignote) ; sans cache, l'interface se replie sur la bibliothèque.
'use strict';

const { ipcMain, app, BrowserWindow, session } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const M = require('./media-lookup');
const R = require('./hero-rank');   // [rework] sélection des « meilleurs jeux du moment »

const NEWS_URL = 'https://gist.githubusercontent.com/LightnigFast/6bed7658352076c6d9a372335e63f091/raw/noticias.json';
const TTL_MS = 30 * 60 * 1000;
const FILE = () => path.join(app.getPath('userData'), 'hero-feed.json');
const SEMILLA = [{ tipo: 'igdb', id: 52189, nombre: 'Grand Theft Auto VI' }];   // exemple demandé, retirable

let datos = null;
let enCurso = null;

function cargar() {
    if (datos) return datos;
    try { datos = JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch { datos = {}; }
    if (datos.version !== 3) {   // [rework] v3 : classement par avis/popularité, filtre adulte → ancien cache écarté
        datos.cache = null;
    }
    datos.version = 3;
    if (!Array.isArray(datos.vigilancia)) datos.vigilancia = [];
    if (!datos.semillaHecha) {
        for (const s of SEMILLA) if (!datos.vigilancia.some((v) => v.tipo === s.tipo && v.id === s.id)) datos.vigilancia.push({ ...s, agregadoEn: Date.now() });
        datos.semillaHecha = true;
    }
    datos.noticiasSteam = datos.noticiasSteam || {};
    datos.detalles = datos.detalles || {};
    return datos;
}

function guardar() {
    fs.writeFileSync(FILE() + '.tmp', JSON.stringify(datos), 'utf8');
    fs.renameSync(FILE() + '.tmp', FILE());
}

function broadcast(canal, data) {
    for (const w of BrowserWindow.getAllWindows()) { try { if (!w.isDestroyed()) w.webContents.send(canal, data); } catch {} }
}

const limpiarTitulo = (t) => String(t || '')
    .replace(/\b(coming to|now on|available (on|in)|for supporters|for everyone)\b.*$/i, '')
    .replace(/[™®©]/g, '').replace(/\s+/g, ' ').trim();

/** Associe une actualité à un jeu Steam (pour sa bande-annonce, savoir s'il est possédé, l'ajouter à ma liste). */
async function resolverNoticia(n, lang) {
    const k = String(n.id);
    if (Object.prototype.hasOwnProperty.call(datos.noticiasSteam, k)) return datos.noticiasSteam[k];
    const titulo = limpiarTitulo(n.title);
    let appid = null;
    // Seules les annonces de jeu sont rapprochées d'une fiche Steam (« … COMING TO PROJECT LIGHTNING », « … FOR SUPPORTERS »).
    const esJuego = /\b(coming to|for supporters|available)\b/i.test(String(n.title || ''));
    if (esJuego && titulo.length >= 3) {
        try {
            const res = await M.steamBuscar(titulo, lang);
            const nt = M.normaliser(titulo);
            const hit = res.find((r) => M.normaliser(r.nombre) === nt);   // nom identique seulement
            appid = hit ? hit.id : null;
        } catch { return null; }   // réseau : on réessaiera au prochain rafraîchissement
    }
    datos.noticiasSteam[k] = appid;
    return appid;
}

function itemSteam(det, tipo, extra = {}) {
    return {
        clave: `steam:${det.appid}`, tipo, titulo: det.nombre, descripcion: det.descripcion,
        imagen: det.heroe, imagenAncho: det.heroeAncho, logo: det.logo, logoRespaldo: det.logoRespaldo,
        portada: det.portada, steamAppid: det.appid, igdbId: null,
        salida: det.salida, salidaPrecision: det.salidaPrecision || '', salidaTexto: det.salidaTexto || '',
        proximamente: det.proximamente, trailer: det.trailer, ...extra
    };
}

function itemIgdb(g, tipo) {
    return {
        clave: `igdb:${g.igdbId}`, tipo, titulo: g.nombre, descripcion: g.descripcion,
        imagen: g.heroe, imagenAncho: g.heroeAncho, logo: null, logoRespaldo: null, portada: g.portada,
        steamAppid: null, igdbId: g.igdbId,
        // Date de la version PC uniquement (IGDB mélange les plateformes) ; inconnue → « date PC non annoncée ».
        salida: g.salidaPC, salidaPrecision: g.salidaPC ? 'date_full' : 'pc_tba', salidaTexto: '',
        proximamente: !g.salidaPC || g.salidaPC > Date.now(), trailer: g.trailer
    };
}

async function construir(lang) {
    cargar();
    // Test du repli hors ligne : actif seulement si la variable d'environnement est posée au lancement.
    if (process.env.PL_HERO_HORS_LIGNE === '1') throw new Error('hors ligne simulé (PL_HERO_HORS_LIGNE=1)');
    // [rework] Sources Steam publiques sans clé : plus souhaités, nouveautés populaires, top ventes, plus joués.
    const [news, attendus, nouveaux, ventes, joues] = await Promise.allSettled([
        M.fetchJson(`${NEWS_URL}?t=${Date.now()}`, { cache: 'no-store' }),
        M.steamLista('popularwishlist', lang, 25),
        M.steamLista('popularnew', lang, 30),
        M.steamLista('topsellers', lang, 25),
        M.steamMasJugados(50)
    ]);
    if ([news, attendus, nouveaux, ventes, joues].every((r) => r.status === 'rejected')) {
        throw new Error('Aucune source joignable');
    }
    const noticias = news.status === 'fulfilled' && Array.isArray(news.value) ? news.value : [];
    for (const n of noticias) n.__appid = await resolverNoticia(n, lang);

    const ok = (r) => (r.status === 'fulfilled' && Array.isArray(r.value) ? r.value : []);
    const vigSteam = datos.vigilancia.filter((v) => v.tipo === 'steam').map((v) => v.id);
    const idsAttendus = ok(attendus).slice(0, 25);   // 25 : pour repérer les sorties imminentes
    const listas = { nouveaux: ok(nouveaux).slice(0, 30), ventes: ok(ventes).slice(0, 25), joues: ok(joues).slice(0, 50) };
    let det = new Map();
    try {
        det = await M.steamItems([...idsAttendus, ...listas.nouveaux, ...listas.ventes, ...listas.joues, ...vigSteam,
            ...noticias.map((n) => n.__appid).filter(Boolean)], lang);
    } catch (e) { console.warn('[hero] détails Steam indisponibles:', e?.message || e); }

    const items = [];
    const vistos = new Set();
    const titres = new Set();
    // [rework] doublons écartés aussi par titre (même jeu venu de deux sources)
    const push = (it) => {
        if (!it || !it.imagen || vistos.has(it.clave)) return;
        const k = it.tipo === 'noticia' ? null : R.titreCle(it.titulo);
        if (k && titres.has(k)) return;
        vistos.add(it.clave); if (k) titres.add(k);
        items.push(it);
    };

    // Grand Theft Auto VI (igdb:52189) toujours en tête à l'accueil.
    const gta6 = datos.vigilancia.find((v) => v.tipo === 'igdb' && Number(v.id) === 52189);
    if (gta6) {
        try {
            const g = await M.igdbPorId(52189);
            if (g) push(itemIgdb(g, 'veille'));
        } catch (e) { console.warn('[hero] GTA VI indisponible:', e?.message || e); }
    }

    // Sortie imminente (moins de 14 jours, date au jour près) : en tête — jamais un jeu adulte ni un DLC.
    const ahora = Date.now();
    R.imminents(det, idsAttendus, { ahora }).forEach((d) => push(itemSteam(d, 'attendu')));

    // Actualités Project Lightning : image choisie par l'éditeur, enrichie par la fiche Steam si trouvée.
    for (const n of noticias.slice(0, 8)) {
        const d = n.__appid ? det.get(n.__appid) : null;
        const clave = d ? `steam:${d.appid}` : `noticia:${n.id}`;
        push({
            clave, tipo: 'noticia', titulo: n.title, descripcion: n.description, imagen: n.bg_image, imagenAncho: 0,
            logo: null, logoRespaldo: null, portada: d?.portada || null, steamAppid: d?.appid || null, igdbId: null,
            salida: null, salidaPrecision: '', salidaTexto: '', proximamente: false, trailer: d?.trailer || null,
            nombreJuego: d?.nombre || null
        });
    }

    // Ma liste (veille manuelle) : choix de l'utilisateur, gardés tels quels.
    for (const v of datos.vigilancia) {
        try {
            if (v.tipo === 'steam') { const d = det.get(Number(v.id)); if (d) push(itemSteam(d, 'veille')); }
            else if (v.tipo === 'igdb') { const g = await M.igdbPorId(v.id); if (g) push(itemIgdb(g, 'veille')); }
        } catch (e) { console.warn('[hero] veille indisponible:', v, e?.message || e); }
    }

    // [rework] Meilleurs jeux du moment : sortis, bien notés (≥ 75 % d'avis positifs), récents ou encore en tête
    // des ventes / des plus joués, classés par score (main/hero-rank.js). Puis les plus attendus (avec bande-annonce).
    const mejores = R.meilleursDuMoment(det, listas, { ahora, n: 6 });
    mejores.forEach((x) => push(itemSteam(x.d, x.tipo, { score: x.score })));
    R.attendus(det, idsAttendus, { ahora, n: 4 }).forEach((d) => push(itemSteam(d, 'attendu')));
    console.log('[hero] meilleurs du moment :', mejores.map((x) => `${x.d.nombre} (${x.score})`).join(', ') || 'aucun');

    return items.slice(0, 18);
}

async function refrescar(lang = 'fr', { forzar = false } = {}) {
    cargar();
    const c = datos.cache;
    if (!forzar && c && c.lang === lang && Date.now() - c.en < TTL_MS) return c;
    if (enCurso) return enCurso;
    enCurso = (async () => {
        try {
            const items = await construir(lang);
            if (!items.length) throw new Error('Flux vide');
            const huella = crypto.createHash('sha1').update(JSON.stringify(items)).digest('hex');
            const cambio = !c || c.huella !== huella || c.lang !== lang;
            datos.cache = { en: Date.now(), lang, items, huella };
            guardar();
            if (cambio) broadcast('hero:feed-actualizado', publico(datos.cache, 'red'));
            return datos.cache;
        } catch (e) {
            // Échec : le cache reste tel quel. L'interface ne change rien à l'écran.
            console.warn('[hero] rafraîchissement impossible, cache conservé:', e?.message || e);
            if (datos.cache) { datos.cache.ultimoError = { en: Date.now(), mensaje: String(e?.message || e) }; guardar(); }
            return datos.cache || null;
        } finally { enCurso = null; }
    })();
    return enCurso;
}

function publico(cache, origen) {
    return {
        items: (cache?.items || []).map((it) => ({ ...it, titulo: M.reparar(it.titulo), descripcion: M.reparar(it.descripcion) })),
        actualizadoEn: cache?.en || null, origen,
        ultimoError: cache?.ultimoError || null,
        vigilancia: datos.vigilancia.map((v) => ({ tipo: v.tipo, id: v.id, nombre: v.nombre }))
    };
}

/** Détails Steam pour les jeux possédés (cache 24 h). */
async function detallesSteam(appids, lang = 'fr') {
    cargar();
    const ahora = Date.now();
    const faltan = appids.map(Number).filter((id) => id && !(datos.detalles[id] && ahora - datos.detalles[id].en < 864e5));
    if (faltan.length) {
        try {
            const det = await M.steamItems(faltan, lang);
            for (const [id, d] of det) datos.detalles[id] = { en: ahora, d };
            guardar();
        } catch (e) { console.warn('[hero] détails des jeux possédés indisponibles:', e?.message || e); }
    }
    const out = {};
    for (const id of appids.map(Number)) if (datos.detalles[id]) {
        const d = datos.detalles[id].d;
        out[id] = { ...d, nombre: M.reparar(d.nombre), descripcion: M.reparar(d.descripcion) };   // cache écrit avant la réparation
    }
    return out;
}

/** « steam:123 », URL du store, nombre seul → Steam ; « igdb:123 » → IGDB ; sinon recherche dans les deux. */
async function buscar(term, lang = 'fr') {
    const t = String(term || '').trim();
    if (!t) return [];
    const url = t.match(/store\.steampowered\.com\/app\/(\d+)/i);
    const steamId = url ? Number(url[1]) : (t.match(/^steam:(\d+)$/i) ? Number(t.slice(6)) : (/^\d+$/.test(t) ? Number(t) : null));
    if (steamId) {
        const det = await M.steamItems([steamId], lang);
        const d = det.get(steamId);
        return d ? [{ tipo: 'steam', id: steamId, nombre: d.nombre, imagen: d.cabecera || d.portada }] : [];
    }
    const igdbId = t.match(/^igdb:(\d+)$/i);
    if (igdbId) {
        const g = await M.igdbPorId(igdbId[1]);
        return g ? [{ tipo: 'igdb', id: g.igdbId, nombre: g.nombre, imagen: g.portada, salida: g.salida }] : [];
    }
    const [s, g] = await Promise.allSettled([M.steamBuscar(t, lang), M.igdbBuscar(t, 6)]);
    const out = [];
    if (s.status === 'fulfilled') out.push(...s.value.slice(0, 6));
    if (g.status === 'fulfilled') out.push(...g.value.slice(0, 6).map((x) => ({ tipo: 'igdb', id: x.igdbId, nombre: x.nombre, imagen: x.portada, salida: x.salida })));
    return out;
}

/**
 * YouTube refuse désormais les intégrations sans en-tête Referer (« Erreur 153 »). Une page chargée depuis un
 * fichier local n'en envoie pas : on l'ajoute UNIQUEMENT sur les requêtes d'intégration YouTube.
 * Profite aussi aux vidéos YouTube de l'aide et de la fiche de jeu, touchées par la même erreur.
 * L'app n'utilise pas onBeforeSendHeaders (seulement onBeforeRedirect, un autre événement) : aucun conflit.
 */
function referenteYoutube() {
    try {
        session.defaultSession.webRequest.onBeforeSendHeaders(
            { urls: ['https://www.youtube-nocookie.com/embed/*', 'https://www.youtube.com/embed/*'] },
            (details, callback) => {
                const h = details.requestHeaders;
                if (!h.Referer && !h.referer) h.Referer = 'https://www.youtube-nocookie.com/';
                callback({ requestHeaders: h });
            }
        );
    } catch (e) { console.warn('[hero] en-tête Referer YouTube impossible:', e?.message || e); }
}

function registrarHeroIPC() {
    referenteYoutube();
    ipcMain.handle('hero:getFeed', async (_e, { lang = 'fr' } = {}) => {
        cargar();
        const c = datos.cache;
        const fresco = c && c.lang === lang && Date.now() - c.en < TTL_MS;
        if (c && !fresco) refrescar(lang);                      // en arrière-plan : l'écran s'affiche tout de suite
        if (c) return publico(c, fresco ? 'cache' : 'cache-ancien');
        const r = await Promise.race([refrescar(lang), new Promise((res) => setTimeout(() => res(null), 15000))]);
        return r ? publico(r, 'red') : publico(null, 'aucun');
    });
    ipcMain.handle('hero:refrescar', async (_e, { lang = 'fr' } = {}) => publico(await refrescar(lang, { forzar: true }), 'red'));
    ipcMain.handle('hero:detallesSteam', async (_e, { appids = [], lang = 'fr' } = {}) => detallesSteam(appids, lang));
    ipcMain.handle('hero:buscar', async (_e, { term, lang = 'fr' } = {}) => buscar(term, lang));
    ipcMain.handle('hero:vigilancia:agregar', async (_e, { tipo, id, nombre, lang = 'fr' } = {}) => {
        cargar();
        if (!['steam', 'igdb'].includes(tipo) || !Number(id)) throw new Error('Jeu invalide');
        if (!datos.vigilancia.some((v) => v.tipo === tipo && Number(v.id) === Number(id))) {
            datos.vigilancia.push({ tipo, id: Number(id), nombre: String(nombre || ''), agregadoEn: Date.now() });
            guardar();
        }
        refrescar(lang, { forzar: true });
        return datos.vigilancia;
    });
    ipcMain.handle('hero:vigilancia:quitar', async (_e, { tipo, id, lang = 'fr' } = {}) => {
        cargar();
        datos.vigilancia = datos.vigilancia.filter((v) => !(v.tipo === tipo && Number(v.id) === Number(id)));
        guardar();
        refrescar(lang, { forzar: true });
        return datos.vigilancia;
    });
    // Rafraîchissement périodique tant que l'app est ouverte.
    const t = setInterval(() => { const c = cargar().cache; refrescar(c?.lang || 'fr'); }, TTL_MS);
    t.unref?.();
}

module.exports = { registrarHeroIPC, detallesSteam };
