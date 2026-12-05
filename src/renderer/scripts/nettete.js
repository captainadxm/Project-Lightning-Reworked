/**
 * Netteté automatique des images ([design], module ajouté).
 * Une image affichée plus grande que sa définition réelle (pixels physiques) est améliorée :
 *   1. IGDB : on demande d'abord la taille supérieure au serveur (vraie définition, rien d'inventé) ;
 *   2. sinon, agrandissement Lanczos-3 + RCAS (passe de netteté de FSR 1) via scripts/upscale.js.
 * Seules les images visibles sont traitées, une à la fois, quand l'app est au repos.
 */
import { imagenNitida } from './upscale.js';

const CIBLES = [
    '.carousel-item-img',                          // accueil : cartes du carrousel
    '[data-pagina="nexus"] img',
    '[data-pagina="game-detail"] img',
    '[data-pagina="menuPrincipal"] img',
    '.pl-reco-card img'                            // recommandations
].join(',');
const SEUIL = 1.08;                                // en dessous, l'image suffit
const MIN_AFFICHAGE = 72;                          // icônes, avatars : ignorés

// Taille IGDB suivante (même cadrage, définition supérieure)
const IGDB_SUIVANTE = {
    t_thumb: 't_cover_big', t_cover_small: 't_cover_big', t_cover_big: 't_cover_big_2x',
    t_screenshot_med: 't_screenshot_big', t_screenshot_big: 't_screenshot_huge', t_screenshot_huge: 't_1080p',
    t_logo_med: 't_logo_med_2x', t_720p: 't_1080p', t_1080p: 't_1080p_2x'
};

const enCours = new WeakSet();
const file = [];
let actif = false;

function besoin(img) {
    const r = img.getBoundingClientRect();
    if (r.width < MIN_AFFICHAGE || r.height < MIN_AFFICHAGE) return 0;
    const dpr = window.devicePixelRatio || 1;
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) return 0;
    // object-fit: cover (cas des jaquettes) : c'est le plus grand rapport qui compte
    return { escala: Math.max((r.width * dpr) / w, (r.height * dpr) / h), ancho: r.width, alto: r.height };
}

function chargerSrc(img, src) {
    return new Promise((res) => {
        const pre = new Image();
        pre.crossOrigin = img.crossOrigin || null;
        pre.onload = () => { img.dataset.plSelf = src; img.src = src; res(true); };
        pre.onerror = () => res(false);
        pre.src = src;
    });
}

async function traiter(img) {
    if (!img.isConnected || !img.complete) return;
    const src = img.currentSrc || img.src || '';
    if (!/^https?:/i.test(src) || /\.svg(\?|$)/i.test(src)) return;
    let b = besoin(img);
    if (!b || b.escala <= SEUIL) return;

    // 1. IGDB : définition supérieure servie par le CDN
    const m = /\/igdb\/image\/upload\/(t_[a-z0-9_]+)\//i.exec(src);
    if (m && IGDB_SUIVANTE[m[1]] && !img.dataset.plIgdb) {
        img.dataset.plIgdb = '1';
        const plusGrande = src.replace(`/${m[1]}/`, `/${IGDB_SUIVANTE[m[1]]}/`);
        if (await chargerSrc(img, plusGrande)) {
            await new Promise((r) => requestAnimationFrame(r));
            b = besoin(img);
            if (!b || b.escala <= SEUIL) return;
        }
    }

    // 2. Agrandissement propre (Lanczos-3 + RCAS)
    if (img.dataset.plNet) return;
    img.dataset.plNet = '1';
    const r = await imagenNitida(img.currentSrc || img.src, b.ancho, b.alto);
    if (r?.metodo !== 'original' && r?.url && img.isConnected) {
        img.dataset.plUpscale = r.escala.toFixed(2);
        await chargerSrc(img, r.url);
    }
}

function pomper() {
    if (actif) return;
    const img = file.shift();
    if (!img) return;
    actif = true;
    const suite = () => { actif = false; (window.requestIdleCallback || setTimeout)(pomper, { timeout: 400 }); };
    traiter(img).catch(() => {}).finally(suite);
}

function planifier(img) {
    if (enCours.has(img)) return;
    enCours.add(img);
    file.push(img);
    pomper();
}

const visibles = new IntersectionObserver((entrees) => {
    for (const e of entrees) {
        if (!e.isIntersecting) continue;
        const img = e.target;
        visibles.unobserve(img);
        if (img.complete && img.naturalWidth) planifier(img);
        else img.addEventListener('load', () => planifier(img), { once: true });
    }
}, { rootMargin: '200px' });

const vus = new WeakSet();
function scanner() {
    document.querySelectorAll(CIBLES).forEach((img) => {
        if (img.tagName !== 'IMG' || vus.has(img)) return;
        vus.add(img);
        visibles.observe(img);
    });
}

let attente = 0;
new MutationObserver(() => { if (!attente) attente = setTimeout(() => { attente = 0; scanner(); }, 250); })
    .observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
// Une image dont la source change (nouvelle jaquette) est réexaminée
document.addEventListener('load', (e) => {
    const img = e.target;
    if (img?.tagName === 'IMG' && vus.has(img) && !img.src.startsWith('blob:') && img.src !== img.dataset.plSelf) {
        enCours.delete(img); delete img.dataset.plNet; delete img.dataset.plIgdb;
        if (img.matches(CIBLES)) planifier(img);
    }
}, true);
scanner();
