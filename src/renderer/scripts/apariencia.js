// [design] Apparence : thème (sombre / clair / système) et transparence (complète / réduite / système).
// Ajout : chargé tôt dans index.html (avant le rendu) pour éviter un flash de thème au démarrage.
// Préférence propre à l'appareil, gardée dans localStorage ; aucun fichier de l'app n'est modifié.
// Les contrôles vivent dans Réglages › Général (carte « Apparence ») ; ajustes.js n'en sait rien :
// ce script les relie par délégation d'événements et les resynchronise à chaque affichage de la page.
(() => {
    'use strict';
    const CLE = 'pl-apariencia';
    const DEFAUT = { tema: 'dark', vidrio: 'system' };   // sombre par défaut ; transparence selon Windows
    const VALEURS = { tema: ['dark', 'light', 'system'], vidrio: ['full', 'low', 'system'] };
    const root = document.documentElement;
    const mqClair = window.matchMedia('(prefers-color-scheme: light)');

    function lire() {
        try {
            const d = JSON.parse(localStorage.getItem(CLE) || '{}');
            return {
                tema: VALEURS.tema.includes(d.tema) ? d.tema : DEFAUT.tema,
                vidrio: VALEURS.vidrio.includes(d.vidrio) ? d.vidrio : DEFAUT.vidrio
            };
        } catch { return { ...DEFAUT }; }
    }
    function ecrire(p) {
        try { localStorage.setItem(CLE, JSON.stringify(p)); } catch {}
    }

    function appliquer(p = lire()) {
        const clair = p.tema === 'light' || (p.tema === 'system' && mqClair.matches);
        if (clair) root.setAttribute('data-theme', 'light'); else root.removeAttribute('data-theme');
        // « full » force le verre même si Windows réduit la transparence ; « system » suit Windows (colors.css).
        if (p.vidrio === 'system') root.removeAttribute('data-glass'); else root.setAttribute('data-glass', p.vidrio);
    }

    function synchroniser(scope = document) {
        const p = lire();
        scope.querySelectorAll('[data-apariencia]').forEach((groupe) => {
            const cle = groupe.dataset.apariencia;
            groupe.querySelectorAll('[data-valor]').forEach((b) => {
                const actif = b.dataset.valor === p[cle];
                b.setAttribute('aria-checked', actif ? 'true' : 'false');
                b.tabIndex = 0;
            });
        });
    }

    appliquer();
    mqClair.addEventListener?.('change', () => { if (lire().tema === 'system') appliquer(); });

    document.addEventListener('click', (e) => {
        const b = e.target.closest?.('[data-apariencia] [data-valor]');
        if (!b) return;
        const cle = b.closest('[data-apariencia]').dataset.apariencia;
        if (!VALEURS[cle]?.includes(b.dataset.valor)) return;
        const p = { ...lire(), [cle]: b.dataset.valor };
        ecrire(p);
        synchroniser();
        // [design] Changement de thème en fondu (instantanés) au lieu d'un basculement sec.
        const cible = (q) => ((q.tema === 'light' || (q.tema === 'system' && mqClair.matches)) ? 'light' : 'dark') + '|' + (q.vidrio === 'system' ? '' : q.vidrio);
        const actuel = (root.getAttribute('data-theme') === 'light' ? 'light' : 'dark') + '|' + (root.getAttribute('data-glass') || '');
        if (cible(p) !== actuel && document.startViewTransition && document.visibilityState === 'visible' && document.hasFocus() && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
            document.startViewTransition(() => appliquer(p));
        } else appliquer(p);
    });

    // La page Réglages est injectée à chaque navigation : on resynchronise quand la carte apparaît.
    const obs = new MutationObserver(() => {
        if (document.querySelector('[data-apariencia] [data-valor]:not([tabindex])')) synchroniser();
    });
    const demarrer = () => { obs.observe(document.body, { childList: true, subtree: true }); synchroniser(); };
    if (document.body) demarrer(); else document.addEventListener('DOMContentLoaded', demarrer, { once: true });

    // diagnostic (lecture seule) pour les tests
    window.__apariencia = { lire, appliquer };
})();
