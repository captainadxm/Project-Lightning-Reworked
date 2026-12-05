// [design] Ajout. Les liens Instant Gaming de l'app forcent la version anglaise du site (/en/).
// On remplace la langue du lien par celle de l'app (fr, es, de, pt, en) : le site s'ouvre dans la bonne
// langue, avec la devise de la région (euros pour la France). Le lien s'ouvre toujours dans le navigateur
// habituel (main.js : shell.openExternal), où la connexion au compte Instant Gaming reste mémorisée.
// Rien d'autre ne change : même domaine, même paramètre d'affiliation (igr).
(() => {
    'use strict';
    const LANGUES = ['fr', 'en', 'es', 'de', 'pt'];
    const RE = /^(https:\/\/(?:www\.)?instant-gaming\.com\/)([a-z]{2})\//i;
    const langue = () => {
        let l = '';
        try { l = (localStorage.getItem('idioma-preferido') || document.documentElement.lang || '').slice(0, 2).toLowerCase(); } catch {}
        return LANGUES.includes(l) ? l : null;
    };
    const ouvrir = window.open.bind(window);
    window.open = function (url, ...reste) {
        const l = langue();
        if (l && typeof url === 'string' && RE.test(url)) url = url.replace(RE, (_, base) => base + l + '/');
        return ouvrir(url, ...reste);
    };
})();
