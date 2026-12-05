// [design] Regroupement « Outils » : Lightning Tools, Bypass et OnlineFix ne font plus qu'un onglet.
// Les trois pages restent celles de l'app (aucun changement fonctionnel) ; la barre n'affiche qu'un onglet
// « Outils », et chacune des trois pages porte en tête un sélecteur pour passer de l'une à l'autre.
(() => {
    'use strict';
    const OUTILS = [
        { page: 'lightningtools', cle: 'main-window.lightningtools', defaut: 'Lightning Tools' },
        { page: 'bypass', cle: 'main-window.bypass', defaut: 'Bypass' },
        { page: 'online-fix', cle: 'main-window.online-fix', defaut: 'OnlineFix' }
    ];
    const PAGES = new Set(['lightningtools', 'bypass', 'bypass-detail', 'online-fix']);
    const LIBELLE = { fr: 'Outils', en: 'Tools', es: 'Herramientas', de: 'Werkzeuge', pt: 'Ferramentas' };
    const langue = () => (localStorage.getItem('idioma-preferido') || document.documentElement.lang || 'fr').slice(0, 2);
    const btn = (cle) => document.querySelector(`.cabecera .btn-nav[data-i18n="${cle}"]`);

    function barre() {
        const principal = btn('main-window.lightningtools');
        if (!principal) return;
        for (const k of ['main-window.bypass', 'main-window.online-fix']) btn(k)?.classList.add('lg-nav-fusion');
        const poserLibelle = () => {
            const txt = LIBELLE[langue()] || LIBELLE.en;
            if (principal.textContent.trim() !== txt) principal.textContent = txt;
        };
        poserLibelle();
        new MutationObserver(poserLibelle).observe(principal, { childList: true, characterData: true, subtree: true });
    }

    function libelleOutil(o) {
        // texte traduit d'origine des onglets masqués (ils restent traduits par l'app)
        const b = btn(o.cle);
        return (o.page === 'lightningtools' ? null : b?.textContent?.trim()) || o.defaut;
    }

    function sousNav(page) {
        const cont = document.querySelector(`.page-container[data-pagina="${page}"]`);
        if (!cont || cont.querySelector(':scope > .lg-subnav')) return;
        const nav = document.createElement('nav');
        nav.className = 'lg-subnav';
        nav.setAttribute('role', 'tablist');
        for (const o of OUTILS) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'focusable';
            b.dataset.outil = o.page;
            b.setAttribute('role', 'tab');
            b.textContent = libelleOutil(o);
            const actif = o.page === page || (page === 'bypass-detail' && o.page === 'bypass');
            b.setAttribute('aria-selected', actif ? 'true' : 'false');
            b.addEventListener('click', () => {
                if (o.page === page) return;
                window.navigateTo?.(`../pages/${o.page}/${o.page}.html`, o.page);
            });
            nav.appendChild(b);
        }
        cont.prepend(nav);
    }

    document.addEventListener('pageReady', (e) => {
        const p = e.detail?.pagina;
        const principal = btn('main-window.lightningtools');
        if (PAGES.has(p)) {
            if (p !== 'bypass-detail') sousNav(p);
            document.querySelectorAll('.cabecera .btn-nav.active').forEach((b) => b !== principal && b.classList.remove('active'));
            principal?.classList.add('active');
            window.gamepadManager?.updateNavigableElements?.();
        }
    });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', barre, { once: true });
    else barre();
})();
