// [design] Ajout. Indicateur d'onglet qui glisse (façon iOS) dans la barre de navigation.
// Une seule pastille blanche se déplace et s'adapte à la largeur de l'onglet actif, avec un ressort.
// Rien ne change pour l'app : main-window.js pose toujours .active sur le bouton ; ce script ne fait que suivre.
(() => {
    'use strict';
    function demarrer() {
        // [design] Liquid Glass : la sélection est une goutte de verre posée AU-DESSUS des onglets.
        // Elle réfracte et grossit le libellé qu'elle recouvre (scripts/liquid-glass.js, mode « goutte »),
        // glisse en ressort d'un onglet à l'autre en s'étirant, grossit à l'appui, et se laisse traîner.
        const cab = document.querySelector('.cabecera');
        const nav = document.querySelector('.cabecera-nav');
        if (!cab || !nav || cab.querySelector('.nav-indicator')) return;
        const ind = document.createElement('span');
        ind.className = 'nav-indicator';
        ind.setAttribute('aria-hidden', 'true');
        cab.appendChild(ind);
        document.documentElement.classList.add('has-nav-indicator');
        const reduit = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

        let x0 = null, enTrain = null;   // enTrain : { pointerId, depart, bouton }
        const geo = (b) => {
            const r = b.getBoundingClientRect(), c = cab.getBoundingClientRect();
            return { x: r.left - c.left, y: r.top - c.top, w: r.width, h: r.height };
        };
        // La largeur change d'un coup (carte de réfraction exacte, précalculée) ; le passage d'une largeur
        // à l'autre est rendu par une mise à l'échelle animée (FLIP), combinée à l'étirement de la goutte.
        let w0 = null;
        const ressort = getComputedStyle(document.documentElement).getPropertyValue('--spring-bouncy').trim() || 'cubic-bezier(0.25, 1.3, 0.4, 1)';
        // Une seule animation explicite (WAAPI), partant de la position RÉELLEMENT affichée :
        // pas de transitions CSS superposées (déplacement / largeur / étirement) qui faisaient sauter la goutte.
        const poser = (x, y, w, h, anim = true) => {
            // position via la propriété `translate` : `scale` (étirement) ne la déforme pas, contrairement à `transform`
            // rectangle réellement affiché (étirement et soulèvement compris), origine de l'étirement au centre
            const ra = ind.getBoundingClientRect(), rc = cab.getBoundingClientRect();
            const xAff = ra.left - rc.left, yAff = ra.top - rc.top, wAff = ra.width || w, hAff = ra.height || h;
            ind.getAnimations().forEach((a) => a.cancel());
            const bouge = anim && x0 !== null && Math.abs(xAff - x) > 2 && !enTrain && ind.animate && !reduit();
            x0 = x; w0 = w;
            ind.style.opacity = '1';
            ind.style.width = w + 'px';
            ind.style.height = h + 'px';
            ind.style.translate = `${x}px ${y}px`;
            if (!bouge) return;
            const r = wAff / w, ry = hAff / h;
            ind.animate([
                { translate: `${xAff + (wAff - w) / 2}px ${yAff + (hAff - h) / 2}px`, scale: `${r} ${ry}` },
                { scale: `${(r + 1) / 2 * 1.14} 0.86`, offset: 0.28 },
                { scale: '0.98 1.03', offset: 0.66 },
                { translate: `${x}px ${y}px`, scale: '1 1' }
            ], { duration: 560, easing: 'linear' }).effect.updateTiming({ easing: ressort });
        };
        const placer = (anim = true) => {
            if (enTrain) return;
            const actif = nav.querySelector('.btn-nav.active');
            if (!actif || !actif.offsetWidth) { ind.style.opacity = '0'; return; }
            const g = geo(actif);
            poser(g.x, g.y, g.w, g.h, anim && x0 !== null);
        };

        // Glisser la goutte : appui sur n'importe quel onglet, on traîne, on relâche sur un autre onglet.
        // Appui sur l'onglet actif : la goutte se soulève. Glissé depuis un autre onglet : la goutte vient
        // sous le doigt puis le suit. La goutte garde sa largeur pendant le glissé (pas de saut de taille,
        // pas de nouvelle carte de réfraction) ; le relâché la pose en ressort sur l'onglet visé.
        const onglets = () => [...nav.querySelectorAll('.btn-nav:not(.btn-nav--disabled)')].filter((b) => b.offsetParent);
        const sousX = (x) => onglets().find((b) => { const r = b.getBoundingClientRect(); return x >= r.left && x <= r.right; });
        let bloquerClic = false;
        const finGlisse = () => { nav.classList.remove('is-dragging-indicator'); ind.classList.remove('is-pressed', 'is-dragging', 'is-catching'); };
        nav.addEventListener('pointerdown', (e) => {
            const b = e.target.closest('.btn-nav');
            if (!b || e.button !== 0 || b.classList.contains('btn-nav--disabled')) return;
            ind.getAnimations().forEach((a) => a.finish());
            enTrain = { id: e.pointerId, depart: e.clientX, bouton: b, bouge: false, actif: b.classList.contains('active') };
            if (enTrain.actif) ind.classList.add('is-pressed');
        });
        window.addEventListener('pointermove', (e) => {
            if (!enTrain || e.pointerId !== enTrain.id) return;
            if (!(e.buttons & 1)) { relacher(e); return; }          // bouton relâché hors de la fenêtre
            if (!enTrain.bouge) {
                if (Math.abs(e.clientX - enTrain.depart) < 8) return;
                enTrain.bouge = true;
                nav.classList.add('is-dragging-indicator');
                ind.classList.add('is-pressed', 'is-dragging');
                if (!enTrain.actif) {                                   // la goutte rejoint le doigt en douceur
                    ind.classList.add('is-catching');
                    setTimeout(() => ind.classList.remove('is-catching'), 200);
                }
                window.getSelection?.()?.removeAllRanges();
            }
            const c = cab.getBoundingClientRect(), n = nav.getBoundingClientRect();
            const w = parseFloat(ind.style.width) || enTrain.bouton.offsetWidth;
            const x = Math.min(Math.max(e.clientX - c.left - w / 2, n.left - c.left), n.right - c.left - w);
            ind.style.translate = `${x}px ${geo(enTrain.bouton).y}px`;
            x0 = x;
        });
        const relacher = (e) => {
            if (!enTrain || (e && e.pointerId !== undefined && e.pointerId !== enTrain.id)) return;
            const { bouge } = enTrain;
            enTrain = null;
            const cible = bouge && e && e.clientX !== undefined ? sousX(e.clientX) : null;
            if (bouge) {
                // Le clic natif qui suit un glissé viserait la barre ou l'onglet de départ : on l'ignore.
                bloquerClic = true;
                setTimeout(() => { bloquerClic = false; }, 120);
            }
            if (cible && !cible.classList.contains('active')) {
                bloquerClic = false; cible.click(); bloquerClic = true;   // navigation ; la goutte part de là où elle est
                finGlisse();
                return;
            }
            finGlisse();
            if (bouge) placer(true);                                   // retour en ressort sur l'onglet actif
        };
        nav.addEventListener('click', (e) => {
            if (bloquerClic && e.isTrusted) { e.stopPropagation(); e.preventDefault(); bloquerClic = false; }
        }, true);
        window.addEventListener('pointerup', relacher);
        window.addEventListener('pointercancel', relacher);
        window.addEventListener('blur', () => relacher());

        new MutationObserver(() => placer(true)).observe(nav, { subtree: true, attributes: true, attributeFilter: ['class'] });
        window.addEventListener('resize', () => placer(false));
        if ('ResizeObserver' in window) {
            const ro = new ResizeObserver(() => placer(false));
            ro.observe(nav);
            nav.querySelectorAll('.btn-nav').forEach((b) => ro.observe(b));
        }
        document.fonts?.ready?.then(() => placer(false));
        placer(false);
        // Réfraction « goutte » : grossit ce qui est dessous
        const brancherVerre = () => {
            window.LiquidGlass?.suivre(ind, { goutte: true, scale: 26, blur: 0, sat: 1.35, specular: 1, chroma: 0.12, lumiere: false });
            const tailles = [...nav.querySelectorAll('.btn-nav')].map((b) => [b.offsetWidth, b.offsetHeight]);
            (window.requestIdleCallback || setTimeout)(() => window.LiquidGlass?.prechauffer(ind, tailles));
        };
        if (window.LiquidGlass) brancherVerre(); else window.addEventListener('load', brancherVerre, { once: true });
    }
    // Rangées horizontales : .is-scrolled dès qu'elles ont défilé (fondu large à gauche, voir main-window.css §21)
    const RANGEES = '.news-carousel-container, .carousel-track, .games-grid-3x5, .games-grid-2x6, .anticipated-grid';
    document.addEventListener('scroll', (e) => {
        const el = e.target;
        if (el?.matches?.(RANGEES)) {
            el.classList.toggle('is-scrolled', el.scrollLeft > 8);
            el.classList.toggle('is-end', el.scrollLeft + el.clientWidth >= el.scrollWidth - 8);   // [rework] plus de fondu à droite en fin de rangée
            el.__plFleches?.();
        }
    }, true);
    // [design] Flèches de verre sur les rangées de jaquettes : défilement d'une « page » de cartes.
    const RANGEES_FLECHES = '.games-grid-3x5, .games-grid-2x6, .anticipated-grid, #genre-games-list.games-scroll-horizontal';
    const ICONE = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="${d}"/></svg>`;
    const equiper = (rangee) => {
        if (rangee.__plFleches || !rangee.parentElement) return;
        const hote = rangee.parentElement;
        hote.classList.add('pl-shelf-host');
        const mk = (sens) => {
            const b = document.createElement('button');
            b.type = 'button'; b.tabIndex = -1;
            b.className = `pl-shelf-arrow ${sens > 0 ? 'next' : 'prev'}`;
            b.setAttribute('aria-label', sens > 0 ? 'Suivant' : 'Précédent');
            b.innerHTML = ICONE(sens > 0 ? '9 18 15 12 9 6' : '15 18 9 12 15 6');
            b.addEventListener('click', () => {
                const pas = Math.max(200, rangee.clientWidth - parseFloat(getComputedStyle(rangee).paddingLeft || 0) * 2);
                rangee.scrollBy({ left: sens * pas, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
            });
            hote.appendChild(b);
            return b;
        };
        const prev = mk(-1), next = mk(1);
        rangee.__plFleches = () => {
            const top = rangee.offsetTop + rangee.offsetHeight / 2;
            prev.style.top = next.style.top = `${top}px`;
            prev.classList.toggle('can', rangee.scrollLeft > 8);
            next.classList.toggle('can', rangee.scrollLeft + rangee.clientWidth < rangee.scrollWidth - 8);
        };
        new ResizeObserver(() => rangee.__plFleches()).observe(rangee);
        new MutationObserver(() => requestAnimationFrame(() => rangee.__plFleches())).observe(rangee, { childList: true });
        rangee.__plFleches();
    };
    let attente = 0;
    const scanner = () => { attente = 0; document.querySelectorAll(RANGEES_FLECHES).forEach(equiper); };
    new MutationObserver(() => { if (!attente) attente = requestAnimationFrame(scanner); })
        .observe(document.documentElement, { childList: true, subtree: true });
    // Focus (manette ou clavier) dans une rangée horizontale : la rangée défile pour garder l'élément visible.
    document.addEventListener('focusin', (e) => {
        const rangee = e.target?.closest?.('.games-grid-3x5, .games-grid-2x6, .anticipated-grid, .carousel-track');
        if (!rangee) return;
        const r = e.target.getBoundingClientRect(), g = rangee.getBoundingClientRect();
        const marge = Math.min(g.width * 0.18, 240);
        if (r.left < g.left + marge || r.right > g.right - marge) {
            rangee.scrollBy({ left: (r.left + r.width / 2) - (g.left + g.width / 2), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        }
    }, true);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', demarrer, { once: true });
    else demarrer();
})();
