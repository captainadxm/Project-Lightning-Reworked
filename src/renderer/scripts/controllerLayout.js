import { marqueManette } from './gamepad-mapping.js'; // [rework]
/**
 * ControllerLayoutManager
 * Gestiona el layout visual de los botones del gamepad según la marca elegida.
 * Funciona igual que i18n: carga un JSON de mapeo y devuelve rutas de imágenes.
 */

const CONTROLS_BASE_PATH = '../../res/assets/controls';
const AVAILABLE_BRANDS = ['playstation', 'xbox', 'nintendo'];

class ControllerLayoutManager {
    constructor() {
        this.currentBrand = 'xbox'; // valor por defecto
        this.layout = null;
    }

    /**
     * Inicializa el manager cargando la marca guardada en settings (o la de por defecto)
     */
    async init() {
        // Intentar cargar la preferencia guardada
        const savedBrand = await this._loadSavedBrand();
        await this.setBrand(savedBrand || 'xbox');
    }

    /**
     * Cambia la marca y recarga el layout. Después actualiza todos los elementos del DOM.
     * @param {string} brand - 'playstation' | 'xbox' | 'nintendo'
     */
    async setBrand(brand) {
        if (!AVAILABLE_BRANDS.includes(brand)) {
            console.warn(`[ControllerLayout] Marca desconocida: "${brand}". Usando playstation.`);
            brand = 'playstation';
        }

        try {
            const response = await fetch(`${CONTROLS_BASE_PATH}/${brand}.json`);
            if (!response.ok) throw new Error(`No se pudo cargar el layout de ${brand}`);
            
            this.layout = await response.json();
            this.currentBrand = brand;

            console.log(`🎮 [ControllerLayout] Layout cargado: ${this.layout.displayName}`);
            
            // Actualizar el data-button del hint de descarga según la marca
            this._updateDownloadMiniButton(brand);
            
            // Actualizar todos los elementos del DOM que usen data-button
            this._applyToDOM();
            document.dispatchEvent(new CustomEvent('controllerLayoutChanged', {
                detail: { brand: this.currentBrand, layout: this.layout }
            }));
            
        } catch (err) {
            console.error(`[ControllerLayout] Error cargando layout:`, err);
        }
    }

    /**
     * Devuelve la ruta completa de la imagen para un botón dado.
     * @param {string} buttonName - ej: 'accept', 'cancel', 'lb'...
     * @param {string} extension - 'png' por defecto
     * @returns {string} ruta de la imagen
     */
    getButtonImage(buttonName, extension = 'png') {
        if (!this.layout) {
            console.warn('[ControllerLayout] Layout no inicializado todavía.');
            return '';
        }

        //[Lightning Design] Les profils ne nomment pas les gâchettes pareil (Xbox : lb/rb/lt/rt,
        //PlayStation : L1/R1/L2/R2). On accepte les deux noms pour que les repères LB/RB du shell
        //s'affichent quelle que soit la manette choisie.
        const BUTTON_ALIASES = { lb: 'L1', rb: 'R1', lt: 'L2', rt: 'R2', L1: 'lb', R1: 'rb', L2: 'lt', R2: 'rt' };
        const fileName = this.layout.buttons[buttonName] || this.layout.buttons[BUTTON_ALIASES[buttonName]];
        if (!fileName) {
            console.warn(`[ControllerLayout] Botón desconocido: "${buttonName}"`);
            return '';
        }

        return `${CONTROLS_BASE_PATH}/${fileName}.${extension}`;
    }

    /**
     * Actualiza el data-button del hint de descarga según la marca del controlador
     */
    _updateDownloadMiniButton(brand) {
        const dlMiniHint = document.getElementById('dl-mini-gamepad-hint');
        if (!dlMiniHint) return;
        
        const btnImg = dlMiniHint.querySelector('.dl-mini-gamepad-btn');
        if (!btnImg) return;
        
        // Mapeo de botones por marca: Xbox usa 'rt', PlayStation usa 'R2' (con mayúscula)
        const buttonMap = {
            'xbox': 'rt',
            'playstation': 'R2',
            'nintendo': 'rt'
        };
        
        const buttonName = buttonMap[brand] || 'rt';
        btnImg.setAttribute('data-button', buttonName);
    }
    
    /**
     * Actualiza automáticamente todos los <img data-button="..."> del DOM.
     * Puedes añadir data-button a cualquier <img> y se actualizará sola.
     */
    _applyToDOM() {
    document.querySelectorAll('[data-button]').forEach(el => {
        const buttonName = el.getAttribute('data-button');
        const imgSrc = this.getButtonImage(buttonName);
        
        if (imgSrc) {
            if (el.tagName === 'IMG') {
                el.src = imgSrc;
                el.alt = buttonName;
            } else {
                el.style.backgroundImage = `url('${imgSrc}')`;
            }
        }
    });
}

    /**
     * Lee la marca guardada en settings (via electron API si existe)
     */
    async _loadSavedBrand() {
        try {
            // Ajusta esto según cómo guardes settings en tu proyecto
            if (window.api && window.api.obtenerConfig) {
                const config = await window.api.obtenerConfig();
                return config?.controllerBrand || null;
            }
        } catch {
            // Sin settings guardados, no pasa nada
        }
        return localStorage.getItem('controller-brand');
    }

    /**
     * Guarda la preferencia de marca
     */
    async saveBrand(brand) {
        try {
            if (window.api && window.api.guardarConfig) {
                await window.api.guardarConfig({ controllerBrand: brand });
            }
        } catch (err) {
            console.warn('[ControllerLayout] No se pudo guardar la preferencia:', err);
        } finally {
            localStorage.setItem('controller-brand', brand);
        }
    }
}

// Instancia global, igual que gamepadManager
export const controllerLayout = new ControllerLayoutManager();

// [design] Icônes automatiques : une manette Sony branchée affiche les glyphes PlayStation, une autre ceux
// d'Xbox — sauf si l'utilisateur a choisi lui-même dans Paramètres (« controller-brand-manual »).
// [rework] « Xbox Wireless Controller » (Bluetooth, vendor 045e) contient « wireless controller » : il était pris
// pour une DualShock et affichait Croix/Rond. La détection (vendor d'abord) est dans gamepad-mapping.js.
export function marquePourManette(id = '') {
    const marque = marqueManette(id);
    return marque === 'playstation' ? 'playstation' : 'xbox';   // pas de glyphes Nintendo fournis
}
document.addEventListener('pl-gamepad-detected', (e) => {
    if (localStorage.getItem('controller-brand-manual') === '1') return;
    const brand = marquePourManette(e.detail?.id);
    if (brand !== controllerLayout.currentBrand) {
        controllerLayout.setBrand(brand).then(() => controllerLayout.saveBrand?.(brand)).catch(() => {});
    }
});
