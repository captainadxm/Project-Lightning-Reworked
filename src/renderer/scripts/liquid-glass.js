// [design] Moteur Liquid Glass — vraie réfraction (Chromium : backdrop-filter: url(#filtre)).
// Pour chaque surface, on calcule à sa taille exacte :
//   • une carte de déplacement : bord convexe (profil « squircle ») qui courbe la lumière selon Snell (n = 1,5),
//     le centre reste net ; en mode « goutte » toute la surface est bombée et grossit ce qu'il y a dessous ;
//   • une carte spéculaire : liseré de lumière qui suit la forme (vif en haut à gauche, rappel en bas à droite) ;
//   • une légère aberration chromatique (R, V, B déplacés de façon inégale) sur l'arête.
// Les cartes sont mises en cache par taille. Mode GPU faible / transparence réduite : rien n'est appliqué.
(() => {
    'use strict';
    const NS = 'http://www.w3.org/2000/svg';
    const root = document.documentElement;
    let defs = null, seq = 0;
    const cache = new Map();       // clé taille+options → id du filtre
    const suivis = new Map();      // élément → { opts, cle }

    function actif() {
        const g = root.getAttribute('data-glass');
        if (g === 'low') return false;
        if (g !== 'full' && matchMedia('(prefers-reduced-transparency: reduce)').matches) return false;
        return true;
    }

    function assurerDefs() {
        if (defs) return defs;
        const svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('aria-hidden', 'true');
        svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
        defs = document.createElementNS(NS, 'defs');
        svg.appendChild(defs);
        document.body.appendChild(svg);
        return defs;
    }

    // Distance signée à un rectangle arrondi (négative dedans)
    function sdf(px, py, hw, hh, r) {
        const qx = Math.abs(px) - hw + r, qy = Math.abs(py) - hh + r;
        const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
        return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
    }
    // Profil de la surface : bord convexe arrondi (0 au bord → 1 au plateau)
    const hauteur = (t) => Math.pow(1 - Math.pow(1 - Math.min(Math.max(t, 0), 1), 4), 0.25);

    function cartes(W, H, R, bezel, goutte) {
        const c = document.createElement('canvas');
        c.width = W; c.height = H;
        const ctx = c.getContext('2d');
        const disp = ctx.createImageData(W, H);
        const spec = ctx.createImageData(W, H);
        const hw = W / 2, hh = H / 2;
        const n = 1.5, eps = 0.75;
        const L = [-0.55, -0.83];                          // lumière : en haut à gauche
        const vx = new Float32Array(W * H), vy = new Float32Array(W * H);
        let max = 0;
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const px = x + 0.5 - hw, py = y + 0.5 - hh;
                const d = -sdf(px, py, hw, hh, R);          // profondeur depuis le bord
                const i = y * W + x;
                if (d <= 0) continue;
                const t = d / bezel;
                if (t >= 1 && !goutte) continue;
                // normale extérieure (gradient de la distance)
                let gx = sdf(px + eps, py, hw, hh, R) - sdf(px - eps, py, hw, hh, R);
                let gy = sdf(px, py + eps, hw, hh, R) - sdf(px, py - eps, hw, hh, R);
                const gl = Math.hypot(gx, gy) || 1; gx /= gl; gy /= gl;
                // pente du profil → angle d'incidence → angle réfracté (Snell)
                const dt = 0.01;
                const pente = (hauteur(t + dt) - hauteur(t - dt)) / (2 * dt) * (goutte ? 0.9 : 0.6);
                const a1 = Math.atan(pente);
                const a2 = Math.asin(Math.sin(a1) / n);
                const m = Math.tan(a1 - a2);
                // l'échantillon est pris vers l'intérieur : l'arête « aspire » l'image, le centre grossit
                vx[i] = -gx * m; vy[i] = -gy * m;
                max = Math.max(max, Math.abs(vx[i]), Math.abs(vy[i]));
                // reflet spéculaire : arête éclairée selon l'orientation, plus rappel opposé
                if (t < 0.5) {
                    const face = gx * L[0] + gy * L[1];
                    const k = Math.pow(Math.max(face, 0), 2.2) + 0.35 * Math.pow(Math.max(-face, 0), 3);
                    const bord = Math.pow(1 - t / 0.5, 2.4);
                    const a = Math.min(1, k * bord * 1.15);
                    spec.data[i * 4] = spec.data[i * 4 + 1] = spec.data[i * 4 + 2] = 255;
                    spec.data[i * 4 + 3] = Math.round(a * 255);
                }
            }
        }
        max = max || 1;
        for (let i = 0; i < W * H; i++) {
            disp.data[i * 4] = Math.round(128 + (vx[i] / max) * 127);
            disp.data[i * 4 + 1] = Math.round(128 + (vy[i] / max) * 127);
            disp.data[i * 4 + 2] = 128;
            disp.data[i * 4 + 3] = 255;
        }
        ctx.putImageData(disp, 0, 0);
        const d = c.toDataURL('image/png');
        ctx.clearRect(0, 0, W, H);
        ctx.putImageData(spec, 0, 0);
        const s = c.toDataURL('image/png');
        return { disp: d, spec: s };
    }

    function el(nom, attrs, parent) {
        const e = document.createElementNS(NS, nom);
        for (const k in attrs) e.setAttribute(k, attrs[k]);
        parent?.appendChild(e);
        return e;
    }

    function filtre(W, H, o) {
        const R = Math.min(o.radius ?? H / 2, W / 2, H / 2);
        const bezel = o.goutte ? Math.min(W, H) / 2 : Math.min(o.bezel ?? 16, Math.min(W, H) / 2);
        const cle = cleFiltre(W, H, o);
        if (cache.has(cle)) { const v = cache.get(cle); cache.delete(cle); cache.set(cle, v); return v; }   // LRU
        if (cache.size >= 64) {                       // plafonné : on retire le filtre le plus ancien non utilisé
            const enUso = new Set([...suivis.values()].map((x) => x.id));
            for (const [k, v] of cache) { if (!enUso.has(v)) { document.getElementById(v)?.remove(); cache.delete(k); break; } }
        }
        const { disp, spec } = cartes(W, H, R, bezel, !!o.goutte);
        const id = 'lg-f' + (++seq);
        const f = el('filter', { id, x: 0, y: 0, width: W, height: H, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' }, assurerDefs());
        // Flou et saturation sont faits en CSS (accélérés GPU) avant le filtre : ici une seule passe de déplacement.
        el('feImage', { href: disp, x: 0, y: 0, width: W, height: H, preserveAspectRatio: 'none', result: 'carte' }, f);
        const S = o.scale ?? 40, ch = o.chroma ?? 0;
        if (ch > 0) {   // aberration chromatique : réservée aux petites surfaces (goutte de sélection)
            el('feDisplacementMap', { in: 'SourceGraphic', in2: 'carte', scale: S * (1 + ch), xChannelSelector: 'R', yChannelSelector: 'G', result: 'dR' }, f);
            el('feDisplacementMap', { in: 'SourceGraphic', in2: 'carte', scale: S, xChannelSelector: 'R', yChannelSelector: 'G', result: 'dG' }, f);
            el('feDisplacementMap', { in: 'SourceGraphic', in2: 'carte', scale: S * (1 - ch), xChannelSelector: 'R', yChannelSelector: 'G', result: 'dB' }, f);
            el('feColorMatrix', { in: 'dR', type: 'matrix', values: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0', result: 'cR' }, f);
            el('feColorMatrix', { in: 'dG', type: 'matrix', values: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0', result: 'cG' }, f);
            el('feColorMatrix', { in: 'dB', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0', result: 'cB' }, f);
            el('feComposite', { in: 'cR', in2: 'cG', operator: 'arithmetic', k2: 1, k3: 1, result: 'rg' }, f);
            el('feComposite', { in: 'rg', in2: 'cB', operator: 'arithmetic', k2: 1, k3: 1, result: 'rgb' }, f);
        } else {
            el('feDisplacementMap', { in: 'SourceGraphic', in2: 'carte', scale: S, xChannelSelector: 'R', yChannelSelector: 'G', result: 'rgb' }, f);
        }
        el('feImage', { href: spec, x: 0, y: 0, width: W, height: H, preserveAspectRatio: 'none', result: 'spec' }, f);
        el('feComponentTransfer', { in: 'spec', result: 'specA' }, f).appendChild(el('feFuncA', { type: 'linear', slope: o.specular ?? 0.75 }));
        el('feBlend', { in: 'specA', in2: 'rgb', mode: 'screen' }, f);
        cache.set(cle, id);
        return id;
    }

    // Les tailles changent pendant les animations (goutte qui s'étire) : on attend que la taille
    // soit stable avant de recalculer une carte ; entre-temps l'ancien filtre reste appliqué.
    const attente = new WeakMap();
    function planifier(elem) {
        clearTimeout(attente.get(elem));
        if (enCache(elem)) return appliquer(elem);          // taille déjà connue : immédiat, aucune coupure
        attente.set(elem, setTimeout(() => appliquer(elem), 140));
    }
    function params(elem, W, H) {
        const s = suivis.get(elem);
        const radius = s.opts.radius ?? (parseFloat(getComputedStyle(elem).borderTopLeftRadius) || H / 2);
        return { ...s.opts, radius };
    }
    function cleFiltre(W, H, o) {
        const R = Math.min(o.radius ?? H / 2, W / 2, H / 2);
        const bezel = o.goutte ? Math.min(W, H) / 2 : Math.min(o.bezel ?? 16, Math.min(W, H) / 2);
        return [W, H, Math.round(R), Math.round(bezel), o.scale, o.goutte ? 1 : 0, o.specular, o.chroma].join('|');
    }
    function enCache(elem) {
        const W = Math.round(elem.offsetWidth / 2) * 2, H = Math.round(elem.offsetHeight / 2) * 2;
        return W >= 8 && H >= 8 && cache.has(cleFiltre(W, H, params(elem, W, H)));
    }
    // Précalcul des cartes pour des tailles connues d'avance (largeurs des onglets)
    function prechauffer(elem, tailles) {
        if (!suivis.has(elem)) return;
        for (const [w, h] of tailles) { const W = Math.round(w / 2) * 2, H = Math.round(h / 2) * 2; if (W >= 8 && H >= 8) filtre(W, H, params(elem, W, H)); }
    }
    function appliquer(elem) {
        const s = suivis.get(elem);
        if (!s) return;
        if (!actif() || !elem.isConnected) { elem.style.removeProperty('backdrop-filter'); elem.classList.remove('lg-refract'); return; }
        const W = Math.round(elem.offsetWidth / 2) * 2, H = Math.round(elem.offsetHeight / 2) * 2;
        if (W < 8 || H < 8) return;
        const id = filtre(W, H, params(elem, W, H));
        s.id = id;
        const o = s.opts;
        const avant = `${o.blur ? `blur(${o.blur}px) ` : ''}saturate(${o.sat ?? 1.6})`;
        elem.style.setProperty('backdrop-filter', `${avant} url(#${id})${o.extra ? ' ' + o.extra : ''}`);
        elem.classList.add('lg-refract');
    }

    const ro = 'ResizeObserver' in window ? new ResizeObserver((entries) => entries.forEach((e) => planifier(e.target))) : null;

    // Lumière sous le pointeur : la matière s'illumine depuis le point de contact
    function lumiere(elem) {
        elem.addEventListener('pointermove', (e) => {
            const r = elem.getBoundingClientRect();
            elem.style.setProperty('--lg-x', `${e.clientX - r.left}px`);
            elem.style.setProperty('--lg-y', `${e.clientY - r.top}px`);
        }, { passive: true });
        elem.addEventListener('pointerenter', () => elem.classList.add('lg-hot'));
        elem.addEventListener('pointerleave', () => elem.classList.remove('lg-hot', 'lg-press'));
        elem.addEventListener('pointerdown', () => elem.classList.add('lg-press'));
        elem.addEventListener('pointerup', () => elem.classList.remove('lg-press'));
    }

    function suivre(elem, opts = {}) {
        if (!elem || suivis.has(elem)) return;
        suivis.set(elem, { opts });
        if (opts.lumiere !== false) lumiere(elem);
        ro?.observe(elem);
        appliquer(elem);
    }

    // Surfaces : flottantes (barre, aide manette, boutons du héros) et toute surface marquée data-lg
    const REGLES = [
        ['.cabecera-core', { bezel: 22, scale: 44, blur: 3, sat: 1.7, specular: 0.85 }],
        ['#gamepad-hint-bar, .mini-download, #mini-download', { bezel: 18, scale: 36, blur: 3, sat: 1.6 }],
        ['.hero-util-btn, .hero-watch-btn, .hero-btn--secondary, .carousel-arrow, .news-close', { bezel: 14, scale: 30, blur: 1.5, sat: 1.5, specular: 0.9 }],
        ['.lib-btn-details, .lib-btn-settings, .lib-hero-section .carousel-scroll-btn', { bezel: 14, scale: 30, blur: 1.5, sat: 1.5, specular: 0.9 }],
        ['[data-lg]', { bezel: 18, scale: 36, blur: 2, sat: 1.6 }]
    ];
    function scanner(base = document) {
        for (const [sel, opts] of REGLES) base.querySelectorAll?.(sel).forEach((e) => suivre(e, opts));
    }
    function toutReappliquer() { suivis.forEach((_, e) => appliquer(e)); }

    // Barre adaptative (thème clair) : sombre tant qu'elle flotte sur une image, claire sur le contenu.
    const PAGES_IMAGE = { menuPrincipal: Infinity, bypass: Infinity, 'instant-gaming': 0.5 };   // héros de la bibliothèque : voile clair en thème clair, barre claire
    function tonBarre() {
        const clair = root.getAttribute('data-theme') === 'light';
        const page = root.dataset.plPage;
        let sombre = false;
        if (clair && page in PAGES_IMAGE) {
            const lim = PAGES_IMAGE[page];
            const frame = document.getElementById('main-frame');
            sombre = lim === Infinity || (frame && frame.scrollTop < window.innerHeight * lim);
            if (page === 'menuPrincipal' && !document.body.classList.contains('inicio-heroe')) sombre = false;
        }
        root.classList.toggle('lg-nav-dark', sombre);
    }
    window.LiquidGlass = { suivre, appliquer, toutReappliquer, tonBarre, prechauffer };

    const demarrer = () => {
        scanner();
        // Nœuds ajoutés : traités par lot à l'image suivante (les pages ajoutent des centaines de cartes)
        const file = new Set(); let prevu = false;
        new MutationObserver((muts) => {
            for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) file.add(n);
            if (!prevu && file.size) {
                prevu = true;
                requestAnimationFrame(() => {
                    prevu = false;
                    for (const n of file) {
                        if (!n.isConnected) continue;
                        for (const [sel, opts] of REGLES) { if (n.matches(sel)) suivre(n, opts); n.querySelectorAll(sel).forEach((e) => suivre(e, opts)); }
                    }
                    file.clear();
                });
            }
        }).observe(document.body, { childList: true, subtree: true });
        new MutationObserver(toutReappliquer).observe(root, { attributes: true, attributeFilter: ['data-glass', 'data-theme'] });
        matchMedia('(prefers-reduced-transparency: reduce)').addEventListener?.('change', toutReappliquer);
        document.addEventListener('pageReady', () => requestAnimationFrame(() => { scanner(); toutReappliquer(); tonBarre(); }));
        document.getElementById('main-frame')?.addEventListener('scroll', tonBarre, { passive: true });
        new MutationObserver(tonBarre).observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-pl-page'] });
        new MutationObserver(tonBarre).observe(document.body, { attributes: true, attributeFilter: ['class'] });
        tonBarre();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', demarrer, { once: true });
    else demarrer();
})();
