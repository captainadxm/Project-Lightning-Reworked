//VARIABLE PARA GUARDAR LAS TRADUCCIONES EN MEMORIA
let traduccionesActuales = {};

export function obtenerValorPorRuta(obj, ruta) {
    return ruta.split('.').reduce((o, i) => (o ? o[i] : null), obj);
}

//NUEVA FUNCIÓN PARA OBTENER UN TEXTO DESDE JS
export function t(ruta) {
    return obtenerValorPorRuta(traduccionesActuales, ruta) || ruta;
}

export async function cambiarIdioma(lang) {
    const localeCode = String(lang || 'es').split('-')[0];
    const localePath = new URL(`../../locales/${localeCode}.json`, import.meta.url);
    const response = await fetch(localePath.href);
    traduccionesActuales = await response.json(); //GUARDAMOS EL JSON AQUÍ
    // [rework] clés absentes d'une langue (arabe, russe, allemand, portugais) : repli sur l'anglais au lieu d'un texte vide
    if (localeCode !== 'en') {
        try {
            const base = await (await fetch(new URL('../../locales/en.json', import.meta.url).href)).json();
            const fusion = (a, b) => {
                for (const k in a) {
                    if (b[k] == null || b[k] === '') b[k] = a[k];
                    else if (a[k] && typeof a[k] === 'object' && !Array.isArray(a[k]) && typeof b[k] === 'object') fusion(a[k], b[k]);
                }
                return b;
            };
            traduccionesActuales = fusion(base, traduccionesActuales);
        } catch { /* anglais illisible : on garde la langue seule */ }
    }
    
    document.documentElement.lang = localeCode;
    document.documentElement.dir = localeCode === 'ar' ? 'rtl' : 'ltr';

    document.querySelectorAll('[data-i18n]').forEach(el => {
        const ruta = el.getAttribute('data-i18n');
        const texto = obtenerValorPorRuta(traduccionesActuales, ruta);
        
        if (texto) {
            const target = el.getAttribute('data-i18n-target');
            if (target === 'title') {
                el.title = texto;
            } else if (target === 'aria-label') {
                el.setAttribute('aria-label', texto);
            } else if (target === 'alt') {
                el.setAttribute('alt', texto);
            } else if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
                if (['button', 'submit'].includes(el.type)) {
                    el.value = texto;
                } else {
                    el.placeholder = texto;
                }
            } else if (el.hasAttribute('data-i18n-html')) {
                el.innerHTML = texto;
            } else {
                el.textContent = texto;
            }
        }
    });
}
