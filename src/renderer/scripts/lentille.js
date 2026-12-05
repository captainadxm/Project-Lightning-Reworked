// [design] Liquid Glass : « lentille » qui glisse sous l'élément sélectionné de chaque groupe d'onglets
// ou de segments (Émulateurs, Mods, Réglages › Apparence, sélecteur de manette…).
// Rien ne change pour les pages : elles posent toujours .active / aria-checked ; ce script ne fait que suivre.
(() => {
    'use strict';
    const GROUPES = '.emu-tabs, .mods-tabs, .pl-seg, .lg-subnav, .emu2-seg, .mods2-seg, .sort-group, .mods-sorts, .gsm-tabs, .gsm-media-subtabs, .icon-selector-grid, .sidebar-nav';
    const ACTIF = '.active, [aria-checked="true"], [aria-selected="true"]';
    const reduit = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
    const suivis = new WeakMap();

    function brancher(groupe) {
        if (suivis.has(groupe)) return suivis.get(groupe);
        const lens = document.createElement('span');
        lens.className = 'lg-lens';
        lens.setAttribute('aria-hidden', 'true');
        groupe.classList.add('lg-has-lens');
        if (getComputedStyle(groupe).position === 'static') groupe.style.position = 'relative';
        groupe.prepend(lens);
        // Pas de réfraction ici : sur un fond uni elle ne montre que des franges colorées (« lumière buggée »).
        let dernier = null;
        const placer = () => {
            const actif = [...groupe.children].find((el) => el !== lens && el.matches(ACTIF));
            if (!actif || !actif.offsetWidth) { lens.style.opacity = '0'; dernier = null; return; }
            const x = actif.offsetLeft, y = actif.offsetTop, w = actif.offsetWidth, h = actif.offsetHeight;
            const premier = dernier === null || lens.style.opacity !== '1';
            if (premier) {
                lens.style.transition = 'none';
                requestAnimationFrame(() => requestAnimationFrame(() => { lens.style.transition = ''; }));
            } else if (Math.abs(dernier - x) > 4 && lens.animate && !reduit()) {
                const r = (parseFloat(lens.style.width) || w) / w;     // FLIP : largeur posée d'un coup, échelle animée
                lens.animate([{ scale: `${r} 1` }, { scale: `${r * 0.5 + 0.56} 0.9`, offset: 0.35 }, { scale: '1 1' }], { duration: 460, easing: 'cubic-bezier(0.3, 0.7, 0.2, 1)' });
            }
            dernier = x;
            lens.style.opacity = '1';
            lens.style.width = w + 'px';
            lens.style.height = h + 'px';
            lens.style.translate = `${x}px ${y}px`;
        };
        new MutationObserver(placer).observe(groupe, { subtree: true, attributes: true, attributeFilter: ['class', 'aria-checked', 'aria-selected', 'hidden'] });
        if ('ResizeObserver' in window) {
            const ro = new ResizeObserver(placer);
            ro.observe(groupe);
            [...groupe.children].forEach((c) => c !== lens && ro.observe(c));
        }
        suivis.set(groupe, placer);
        placer();
        return placer;
    }

    function scanner(root = document) {
        root.querySelectorAll?.(GROUPES).forEach(brancher);
    }

    const demarrer = () => {
        scanner();
        // Les pages sont injectées à la volée : on branche les groupes dès qu'ils apparaissent,
        // et on replace les lentilles quand une page cachée redevient visible.
        new MutationObserver((muts) => {
            for (const m of muts) {
                for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.matches?.(GROUPES)) brancher(n); scanner(n); }
            }
        }).observe(document.body, { childList: true, subtree: true });
        document.addEventListener('pageReady', () => requestAnimationFrame(() => {
            document.querySelectorAll('.lg-has-lens').forEach((g) => suivis.get(g)?.());
        }));
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', demarrer, { once: true });
    else demarrer();
})();
