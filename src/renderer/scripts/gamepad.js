// [rework] remappage des touches par manette (logique pure testée sous Node)
import { appliquerMapping, mappingPour, cleManette, nouvellePression, doitProposerConfiguration, STORAGE_KEY as MAPPING_KEY } from './gamepad-mapping.js';
import { t as tI18n } from './i18n.js';

class GamepadManager {
    constructor() {
        this.gamepadIndex = null;
        this.disconnectedGamepadIndices = new Set();
        this.quarantinedNativeGamepadIndices = new Set();
        this.quarantinedNativeGamepadIds = new Set();
        this.suppressedGamepadStates = new Map();
        this.nativeGamepadConnected = false;
        this.nativeBrowserGamepadIndex = null;
        this.lastNativeBrowserGamepadIndex = null;
        this.nativeGamepadName = '';
        this.buttons = {};
        this.axes = {};
        this.isCursorVisible = false;
        this.deadzone = 0.2; //Zona muerta para los joysticks
        this.repeatDelay = 200; //Delay entre repeticiones (ms)
        this.lastAction = {};
        this.enabled = true;
        this.focusedElement = null;
        this.navigableElements = [];
        
        this.init();
    }

    getConnectedGamepadIndex() {
        try {
            const pads = navigator.getGamepads?.() || [];
            const pad = Array.from(pads).find(
                gamepad => gamepad?.connected
                    && !this.disconnectedGamepadIndices.has(gamepad.index)
                    && !this.isQuarantinedNativeGamepad(gamepad)
            );
            return pad ? pad.index : null;
        } catch (_) {
            return null;
        }
    }

    normalizeGamepadId(value) {
        return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    }

    isQuarantinedNativeGamepadId(value) {
        const id = this.normalizeGamepadId(value);
        if (!id) return false;
        return Array.from(this.quarantinedNativeGamepadIds).some(quarantinedId =>
            id === quarantinedId || id.includes(quarantinedId) || quarantinedId.includes(id)
        );
    }

    isQuarantinedNativeGamepad(gamepad) {
        if (!gamepad) return false;
        if (this.isQuarantinedNativeGamepadId(gamepad.id)) return true;
        return this.quarantinedNativeGamepadIndices.has(gamepad.index)
            && !this.normalizeGamepadId(gamepad.id);
    }

    getNativeBrowserGamepadIndex(name = this.nativeGamepadName) {
        try {
            const pads = Array.from(navigator.getGamepads?.() || []).filter(pad => pad?.connected);
            const normalize = value => this.normalizeGamepadId(value);
            const nativeName = normalize(name);
            const matchingPad = nativeName
                ? pads.find(pad => {
                    const padName = normalize(pad.id);
                    return padName && (padName.includes(nativeName) || nativeName.includes(padName));
                })
                : null;
            if (matchingPad) return matchingPad.index;

            if (this.lastNativeBrowserGamepadIndex !== null) {
                const previousPad = pads.find(pad => pad.index === this.lastNativeBrowserGamepadIndex);
                if (previousPad && (!nativeName || normalize(previousPad.id) === nativeName || pads.length === 1)) {
                    return previousPad.index;
                }
            }

            // Steam puede presentar el DualSense como un mando virtual con otro nombre.
            return pads.length === 1 ? pads[0].index : null;
        } catch (_) {
            return null;
        }
    }

    getGamepadStateKey(gamepad) {
        return `${gamepad?.index}:${this.normalizeGamepadId(gamepad?.id)}`;
    }

    getGamepadInputSignature(gamepad) {
        const axes = Array.from(gamepad?.axes || []).map(value => {
            const axis = Number(value) || 0;
            if (Math.abs(axis) <= this.deadzone) return 0;
            return Math.round(axis * 10) / 10;
        });
        const buttons = Array.from(gamepad?.buttons || []).map(button =>
            Boolean(button?.pressed || Number(button?.value) > 0.5)
        );
        return JSON.stringify({ axes, buttons });
    }

    suppressCurrentGamepadStates() {
        this.suppressedGamepadStates.clear();
        try {
            for (const gamepad of Array.from(navigator.getGamepads?.() || [])) {
                if (!gamepad?.connected) continue;
                this.suppressedGamepadStates.set(
                    this.getGamepadStateKey(gamepad),
                    this.getGamepadInputSignature(gamepad)
                );
            }
        } catch (_) {
            // Si Chromium no permite consultar los mandos, no impedimos otros inputs.
        }
    }

    isSuppressedGamepadState(gamepad) {
        const key = this.getGamepadStateKey(gamepad);
        if (!this.suppressedGamepadStates.has(key)) return false;
        if (this.suppressedGamepadStates.get(key) === this.getGamepadInputSignature(gamepad)) {
            return true;
        }
        this.suppressedGamepadStates.delete(key);
        return false;
    }

    setHintBarVisible(visible) {
        const shouldShow = Boolean(visible);
        const bar = document.getElementById('gamepad-hint-bar');
        if (bar) {
            bar.classList.toggle('is-visible', shouldShow);
            bar.setAttribute('aria-hidden', shouldShow ? 'false' : 'true');
        }
        document.body?.classList?.toggle('gamepad-hints-visible', shouldShow);

        // Este indicador tiene su propia clase y no depende del hint bar global.
        // La desconexión HID no genera mousemove, así que sincronizarlo aquí evita
        // que quede visible hasta el siguiente sondeo del renderer.
        const miniHint = document.getElementById('dl-mini-gamepad-hint');
        const mini = document.getElementById('download-mini');
        const pageHintBar = document.querySelector('.gamepad-hint-bar');
        if (pageHintBar) pageHintBar.hidden = !shouldShow;
        const miniHintVisible = shouldShow
            && this.isCursorVisible
            && mini
            && mini.style.display !== 'none'
            && window.getComputedStyle(mini).display !== 'none';
        if (miniHint) {
            miniHint.classList.toggle('is-visible', Boolean(miniHintVisible));
            miniHint.setAttribute('aria-hidden', miniHintVisible ? 'false' : 'true');
            if (miniHintVisible) {
                requestAnimationFrame(() => {
                    const rect = mini.getBoundingClientRect();
                    miniHint.style.left = `${rect.right + 6}px`;
                    miniHint.style.top = `${rect.top + rect.height / 2 - 10}px`;
                    miniHint.style.right = 'auto';
                });
            }
        }
    }

    hideGamepadControls() {
        this.showGamepadCursor(false);
        this.setHintBarVisible(false);

        // Algunas páginas añaden el resaltado fuera de focusedElement.
        document.querySelectorAll('.gamepad-focused').forEach(element => {
            element.classList.remove('gamepad-focused');
        });

    }

    syncConnectedGamepad() {
        const connectedIndex = this.getConnectedGamepadIndex();

        if (connectedIndex === null) {
            const hasConnectedGamepad = this.gamepadIndex !== null;
            const cursorActive = this.isCursorVisible || document.body?.classList.contains('gamepad-active');
            const hintBar = document.getElementById('gamepad-hint-bar');
            const hintsActive = document.body?.classList.contains('gamepad-hints-visible')
                || hintBar?.classList.contains('is-visible');

            this.gamepadIndex = null;
            if (cursorActive) {
                this.showGamepadCursor(false);
            }
            if (hasConnectedGamepad || hintsActive) {
                this.setHintBarVisible(false);
            }
            return false;
        }

        this.gamepadIndex = connectedIndex;
        return true;
    }

    init() {
        this.syncConnectedGamepad();

        //DETECTAR SI EL JUEGO ESTÁ EN PRIMER PLANO
        //Cuando el usuario abre un juego, la ventana de Electron pierde el foco (blur)
        window.addEventListener('blur', () => {
            console.log('🔌 Aplicación en segundo plano: Desactivando mando en la interfaz');
            this.enabled = false;
            this.setHintBarVisible(false);
        });

        //Cuando el usuario cierra el juego y regresa a Project Lightning (focus)
        window.addEventListener('focus', () => {
            console.log('🔌 Aplicación en primer plano: Reactivando mando');
            this.enabled = true;
            
            //Si el mando de Steam Input sigue conectado (index 99), restauramos la barra
            if (this.gamepadIndex === 99) {
                this.setHintBarVisible(true);
            }
        });

        //ESCUCHAR EL CANAL NATIVO DESDE EL MAIN.JS
        try {
            //[Lightning Design] Le renderer est isolé (contextIsolation) : pas d'accès direct à ipcRenderer.
            //On passe par le pont exposé dans preload.js (window.api.on), qui transmet les mêmes données.
            if (!window.api || typeof window.api.on !== 'function') {
                throw new Error('Pont IPC window.api.on indisponible');
            }

            //Escuchar datos de botones y ejes del mando de PS4/PS5 puro
            window.api.on('mando-nativo-input', (datos) => {
                if (!this.nativeGamepadConnected) return;
                this.gamepadIndex = 99; //Usamos un index ficticio (99) para engañar al loop principal
                this.enabled = true;

                //Creamos un objeto falso idéntico a lo que espera tu función 'this.handleInput'
                // [design] 17 boutons « standard » (L1/R1, gâchettes, croix directionnelle, PS…), plus seulement 4
                const std = datos.standard;
                const buttons = std && Array.isArray(std.pressed)
                    ? std.pressed.map((p, k) => ({ pressed: !!p, value: Number(std.values?.[k] ?? (p ? 1 : 0)) }))
                    : [datos.buttons.equis, datos.buttons.circulo, datos.buttons.cuadrado, datos.buttons.triangulo]
                        .map((p) => ({ pressed: !!p, value: p ? 1 : 0 }));
                while (buttons.length < 17) buttons.push({ pressed: false, value: 0 });
                const fakeGamepad = { index: 99, id: this.nativeGamepadName || 'Sony HID', mapping: 'standard', axes: datos.axes, buttons };

                // [design] Plus de traitement direct : le lecteur HID envoie des centaines de rapports par
                // seconde (répétitions, défilement et doubles actions erratiques). On garde le dernier état
                // et on cumule les pressions ; loop() traite une seule manette fusionnée par image.
                this.nativeState = fakeGamepad;
                this.nativeStateAt = performance.now();
                this.nativeAccum ??= new Array(17).fill(false);
                buttons.forEach((b, k) => { if (b.pressed) this.nativeAccum[k] = true; });
            });

            //Escuchar si se conecta/desconecta el hardware nativo
            window.api.on('mando-nativo-status', (status) => {
                if (status.conectado) {
                    console.log('🎮 Steam Input Activo:', status.name);
                    document.dispatchEvent(new CustomEvent('pl-gamepad-detected', { detail: { id: 'sony ' + (status.name || '') } }));
                    document.body?.classList?.remove('gamepad-hid-disconnected');
                    this.suppressedGamepadStates.clear();
                    this.nativeGamepadConnected = true;
                    this.nativeGamepadName = String(status.name || this.nativeGamepadName);
                    const nativeIndex = this.getNativeBrowserGamepadIndex(this.nativeGamepadName);
                    if (nativeIndex !== null) {
                        this.quarantinedNativeGamepadIndices.delete(nativeIndex);
                        this.disconnectedGamepadIndices.delete(nativeIndex);
                        const nativePad = Array.from(navigator.getGamepads?.() || [])
                            .find(pad => pad?.index === nativeIndex);
                        const nativeId = this.normalizeGamepadId(nativePad?.id);
                        if (nativeId) this.quarantinedNativeGamepadIds.delete(nativeId);
                        this.nativeBrowserGamepadIndex = nativeIndex;
                        this.lastNativeBrowserGamepadIndex = nativeIndex;
                    }
                    this.quarantinedNativeGamepadIds.delete(this.normalizeGamepadId(this.nativeGamepadName));
                    this.gamepadIndex = 99;
                    this.setHintBarVisible(true);
                    this.updateNavigableElements();
                } else {
                    console.log('🎮 Steam Input Desconectado');
                    const wasNativeConnected = this.nativeGamepadConnected;
                    if (wasNativeConnected) this.suppressCurrentGamepadStates();
                    document.body?.classList?.add('gamepad-hid-disconnected');
                    this.nativeGamepadConnected = false;
                    const nativeIndex = this.nativeBrowserGamepadIndex
                        ?? (wasNativeConnected ? this.lastNativeBrowserGamepadIndex : null);
                    if (nativeIndex !== null) {
                        this.disconnectedGamepadIndices.add(nativeIndex);
                        this.quarantinedNativeGamepadIndices.add(nativeIndex);
                        const nativePad = Array.from(navigator.getGamepads?.() || [])
                            .find(pad => pad?.index === nativeIndex);
                        const nativeId = this.normalizeGamepadId(nativePad?.id);
                        if (nativeId) this.quarantinedNativeGamepadIds.add(nativeId);
                    }
                    const nativeNameId = this.normalizeGamepadId(this.nativeGamepadName);
                    if (nativeNameId) this.quarantinedNativeGamepadIds.add(nativeNameId);
                    this.nativeBrowserGamepadIndex = null;
                    if (this.gamepadIndex === 99 || this.gamepadIndex === nativeIndex) {
                        this.gamepadIndex = null;
                    }
                    this.hideGamepadControls();
                    this.syncConnectedGamepad();
                }
            });
        } catch (e) {
            console.error("No se pudo iniciar el receptor de Steam Input:", e);
        }

        //Detectar cuando se conecta un gamepad (mandos que sí soporta Chromium de forma nativa)
        window.addEventListener('gamepadconnected', (e) => {
            if (this.isQuarantinedNativeGamepad(e.gamepad)) {
                return;
            }

            const isPreviouslyConnectedPad = this.suppressedGamepadStates.has(
                this.getGamepadStateKey(e.gamepad)
            );
            if (document.body?.classList.contains('gamepad-hid-disconnected') && isPreviouslyConnectedPad) {
                return;
            }

            // Un gamepad nuevo y no relacionado vuelve a habilitar sus indicaciones.
            document.body?.classList?.remove('gamepad-hid-disconnected');

            // Chromium reutiliza índices. Si el índice en cuarentena reaparece
            // con otro identificador, es un mando nuevo, no el estado HID obsoleto.
            this.quarantinedNativeGamepadIndices.delete(e.gamepad.index);

            if (this.nativeGamepadConnected) {
                const nativeIndex = this.getNativeBrowserGamepadIndex(this.nativeGamepadName);
                if (nativeIndex === e.gamepad.index) {
                    this.disconnectedGamepadIndices.delete(e.gamepad.index);
                    this.nativeBrowserGamepadIndex = e.gamepad.index;
                    this.lastNativeBrowserGamepadIndex = e.gamepad.index;
                    this.gamepadIndex = 99;
                    this.setHintBarVisible(true);
                    return;
                }
            }

            if (this.disconnectedGamepadIndices.has(e.gamepad.index)) {
                // Chromium puede repetir una conexión de un mando no nativo;
                // solo se libera su índice si no quedó marcado como HID obsoleto.
                this.disconnectedGamepadIndices.delete(e.gamepad.index);
            }

            if (this.nativeGamepadConnected && this.gamepadIndex === 99) {
                // Una conexión independiente no debe reemplazar la entrada HID activa.
                this.disconnectedGamepadIndices.delete(e.gamepad.index);
                return;
            }

            console.log('🎮 Gamepad conectado:', e.gamepad.id, e.gamepad.mapping || '(non standard)');
            this.proposerConfiguration(e.gamepad);
            document.dispatchEvent(new CustomEvent('pl-gamepad-detected', { detail: { id: e.gamepad.id } }));
            this.disconnectedGamepadIndices.delete(e.gamepad.index);
            if (this.nativeGamepadConnected) {
                this.nativeBrowserGamepadIndex = e.gamepad.index;
                this.lastNativeBrowserGamepadIndex = e.gamepad.index;
            }
            this.gamepadIndex = e.gamepad.index;
            this.updateNavigableElements();
        });

        //Detectar cuando se desconecta
        window.addEventListener('gamepaddisconnected', (e) => {
            console.log('🎮 Gamepad desconectado');
            this.disconnectedGamepadIndices.add(e.gamepad.index);
            if (e.gamepad.index === this.nativeBrowserGamepadIndex) {
                this.quarantinedNativeGamepadIndices.add(e.gamepad.index);
                this.nativeBrowserGamepadIndex = null;
            }
            if (this.gamepadIndex === e.gamepad.index) {
                this.gamepadIndex = null;
            }
            this.hideGamepadControls();
            this.syncConnectedGamepad();
        });

        // [rework] Mapping modifié (Paramètres ou autre fenêtre) : recharger le cache.
        document.addEventListener('pl-gamepad-mapping-changed', () => this.invaliderMappings());
        window.addEventListener('storage', (e) => { if (e.key === MAPPING_KEY) this.invaliderMappings(); });

        //Si el usuario mueve el ratón, el cursor vuelve a aparecer
        // [design] souris, molette, clic ou clavier : retour immédiat au mode souris/clavier
        // (seulement si la manette était active, pour ne pas recalculer à chaque mouvement)
        const reprendreSouris = () => { if (this.isCursorVisible || document.body.classList.contains('gamepad-active')) this.hideGamepadControls(); };
        window.addEventListener('mousemove', reprendreSouris, { passive: true });
        window.addEventListener('mousedown', reprendreSouris, { passive: true, capture: true });
        window.addEventListener('wheel', reprendreSouris, { passive: true });
        window.addEventListener('keydown', (e) => { if (!e.isTrusted) return; reprendreSouris(); }, { capture: true });

        //Loop principal
        this.loop();
        
        //DETECTAR APERTURA DE MODAL DE NOTICIAS Y ESTABLECER FOCO EN PRIMERA TARJETA
        const observer = new MutationObserver((mutations) => {
            mutations.forEach((mutation) => {
                if (mutation.type === 'attributes' && mutation.attributeName === 'class') {
                    const newsScreen = document.getElementById('news-screen');
                    if (newsScreen && newsScreen.classList.contains('open')) {
                        //El modal de noticias se acaba de abrir
                        console.log('🎮 [News] Modal de noticias detectado, estableciendo foco en primera tarjeta...');
                        
                        //Pequeño delay para asegurar que el DOM está listo
                        setTimeout(() => {
                            const firstCarouselItem = newsScreen.querySelector('.carousel-item');
                            if (firstCarouselItem && (!this.focusedElement || !newsScreen.contains(this.focusedElement))) {
                                console.log('🎮 [News] Foco establecido en primera tarjeta del carrusel');
                                this.showGamepadCursor(true);
                                this.setFocus(firstCarouselItem);
                            }
                        }, 100);
                    }
                }
            });
        });
        
        //Observar cambios en el modal de noticias
        const newsScreen = document.getElementById('news-screen');
        if (newsScreen) {
            observer.observe(newsScreen, { attributes: true });
        }
    }

    // [design] Une seule manette logique par image : le lecteur HID natif (Sony) et toutes les
    // manettes vues par Chromium (dont la manette virtuelle de Steam Input, qui est souvent la MÊME
    // manette physique) sont fusionnées (boutons OU, axes de plus grande amplitude). Avant, chaque
    // source était traitée à part : actions doublées, R1 qui saute deux onglets ou semble ignoré.
    fusionnerManettes() {
        const sources = [];
        const now = performance.now();
        if (this.nativeGamepadConnected && this.nativeState && now - (this.nativeStateAt || 0) < 1500) {
            const acc = this.nativeAccum || [];
            sources.push(this.remapper({
                ...this.nativeState,
                buttons: this.nativeState.buttons.map((b, k) => (acc[k] && !b.pressed ? { pressed: true, value: 1 } : b))
            }, this.nativeState));
            this.nativeAccum = this.nativeState.buttons.map((b) => b.pressed);
        }
        let pads = [];
        try { pads = Array.from(navigator.getGamepads?.() || []); } catch { /*ignore*/ }
        for (const p of pads) {
            if (!p?.connected || this.disconnectedGamepadIndices.has(p.index) || this.isQuarantinedNativeGamepad(p)) continue;
            if (this.isSuppressedGamepadState(p)) continue;
            sources.push(this.remapper(this.normaliserManette(p), p));
        }
        if (!sources.length) return null;
        if (sources.length === 1) return sources[0];
        const buttons = Array.from({ length: 17 }, (_, k) => {
            let pressed = false, value = 0;
            for (const s of sources) { const b = s.buttons?.[k]; if (b) { pressed ||= !!b.pressed; value = Math.max(value, Number(b.value) || 0); } }
            return { pressed, value };
        });
        const axes = [0, 1, 2, 3].map((k) => sources.reduce((m, s) => (Math.abs(s.axes?.[k] || 0) > Math.abs(m) ? (s.axes[k] || 0) : m), 0));
        return { id: sources[0].id, index: sources[0].index, mapping: 'standard', connected: true, axes, buttons };
    }

    // [design] Compensation automatique de la dérive des sticks (joystick drift).
    // Quand un stick reste immobile ~0,75 s (écart < 0,04), sa position est sa position de repos :
    // elle est apprise (moyenne glissante, mémorisée), soustraite, et la zone morte s'élargit selon
    // l'ampleur de la dérive (radiale, 0,15 → 0,45). Un stick qui dérive ne fait plus bouger le focus.
    corrigerDerive(pad) {
        if (!pad?.axes) return pad;
        if (!this.derive) {
            try { this.derive = JSON.parse(localStorage.getItem('pl-manette-derive') || 'null'); } catch { this.derive = null; }
            this.derive ||= { g: { x: 0, y: 0 }, d: { x: 0, y: 0 } };
            this.deriveHist = { g: [], d: [] };
        }
        const appuye = (pad.buttons || []).some((b) => b?.pressed);
        const axes = Array.from(pad.axes);
        [['g', 0, 1], ['d', 2, 3]].forEach(([cle, ix, iy]) => {
            const x = Number(axes[ix]) || 0, y = Number(axes[iy]) || 0;
            const h = this.deriveHist[cle];
            h.push([x, y]); if (h.length > 45) h.shift();
            if (!appuye && h.length === 45 && Math.hypot(x, y) < 0.6) {
                const xs = h.map((p) => p[0]), ys = h.map((p) => p[1]);
                const ecart = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
                if (ecart < 0.04) {
                    const r = this.derive[cle];
                    r.x += (x - r.x) * 0.1; r.y += (y - r.y) * 0.1;
                    const now = performance.now();
                    if (now - (this.deriveSauve || 0) > 5000) {
                        this.deriveSauve = now;
                        try { localStorage.setItem('pl-manette-derive', JSON.stringify(this.derive)); } catch { /*ignore*/ }
                    }
                }
            }
            const r = this.derive[cle];
            const cx = x - r.x, cy = y - r.y;
            const mag = Math.hypot(cx, cy);
            const zone = Math.min(0.45, Math.max(0.15, 0.12 + Math.hypot(r.x, r.y) * 1.5));
            if (mag < zone) { axes[ix] = 0; axes[iy] = 0; return; }
            const k = Math.min(1, (mag - zone) / (1 - zone)) / mag;
            axes[ix] = cx * k; axes[iy] = cy * k;
        });
        return { ...pad, axes };
    }

    // [rework] Mapping enregistré pour cette manette (Paramètres › Configurer les touches), mis en cache.
    // Appliqué à CHAQUE source avant la fusion : un bouton physique n'a qu'une seule action.
    remapper(pad, origine = pad) {
        if (!pad) return pad;
        this.mappingCache ??= new Map();
        const cle = cleManette(origine?.id || pad.id);
        let map = this.mappingCache.get(cle);
        if (!map) {
            map = mappingPour(window.localStorage, { id: origine?.id || pad.id, mapping: origine?.mapping || pad.mapping });
            this.mappingCache.set(cle, map);
        }
        if (!Object.keys(map).length) return pad;
        return { ...pad, mapping: 'standard', buttons: appliquerMapping(pad.buttons, map) };
    }

    invaliderMappings() { this.mappingCache?.clear(); }

    // [rework] Mode capture : l'interface de configuration reçoit la prochaine touche physique
    // (après conversion de la croix « hat ») et la navigation est suspendue pendant ce temps.
    // `rappel({ index, id, nom })` ; renvoie une fonction d'annulation.
    capturerTouche(rappel, { id = null } = {}) {
        this.capture = { rappel, id, prec: new Map(), debut: performance.now() };
        return () => { if (this.capture?.rappel === rappel) this.capture = null; };
    }

    traiterCapture() {
        const c = this.capture;
        let pads = [];
        try { pads = Array.from(navigator.getGamepads?.() || []).filter((p) => p?.connected); } catch { /*ignore*/ }
        const sources = pads.map((p) => ({ id: p.id, mapping: p.mapping, buttons: this.normaliserManette(p).buttons }));
        if (this.nativeGamepadConnected && this.nativeState) sources.push({ id: this.nativeState.id, mapping: 'standard', buttons: this.nativeState.buttons });
        for (const s of sources) {
            if (c.id && cleManette(s.id) !== cleManette(c.id)) continue;
            const prec = c.prec.get(s.id);
            c.prec.set(s.id, s.buttons.map((b) => ({ pressed: !!b?.pressed, value: Number(b?.value) || 0 })));
            if (!prec || performance.now() - c.debut < 250) continue;   // ignore la touche qui a ouvert la capture
            const k = nouvellePression(prec, s.buttons);
            if (k >= 0) {
                this.capture = null;
                try { c.rappel({ index: k, id: s.id }); } catch (e) { console.warn('[gamepad] capture :', e); }
                // La touche capturée ne doit pas déclencher d'action en sortant du mode capture.
                this.lastAction = {};
                this.precedentsEnfonces = null;
                this.suppressCurrentGamepadStates();
                return;
            }
        }
    }

    /** Manettes connectées vues par l'application (pour l'écran de configuration). */
    manettesConnectees() {
        let pads = [];
        try { pads = Array.from(navigator.getGamepads?.() || []).filter((p) => p?.connected); } catch { /*ignore*/ }
        const liste = pads.map((p) => ({ id: p.id, mapping: p.mapping, index: p.index }));
        if (this.nativeGamepadConnected && this.nativeState) liste.unshift({ id: this.nativeState.id, mapping: 'standard', index: 99 });
        return liste;
    }

    // [rework] Manette DirectInput inconnue : une seule fois par modèle, invite à configurer les touches.
    proposerConfiguration(gamepad) {
        try {
            if (!doitProposerConfiguration(window.localStorage, gamepad)) return;
            const cle = 'pl-manette-proposee:' + cleManette(gamepad.id);
            if (sessionStorage.getItem(cle)) return;
            sessionStorage.setItem(cle, '1');
            document.dispatchEvent(new CustomEvent('pl-gamepad-config-suggest', { detail: { id: gamepad.id } }));
            const t = (k, d) => { const v = tI18n(k); return v && v !== k ? v : d; };
            const el = document.createElement('div');
            el.className = 'pl-pad-toast';
            el.setAttribute('role', 'status');
            el.textContent = t('ajustes.manette.suggestion', 'Manette non reconnue : si A/B ne répondent pas, ouvrez Paramètres › Configurer les touches.');
            Object.assign(el.style, { position: 'fixed', left: '50%', bottom: '28px', transform: 'translateX(-50%)', zIndex: 99999,
                padding: '12px 18px', borderRadius: '14px', background: 'rgb(20 20 28 / 0.92)', color: '#fff', font: '500 14px/1.4 system-ui, sans-serif',
                boxShadow: '0 10px 30px rgb(0 0 0 / 0.35)', maxWidth: 'min(560px, 90vw)', textAlign: 'center' });
            document.body.appendChild(el);
            setTimeout(() => el.remove(), 8000);
        } catch { /*ignore*/ }
    }

    loop() {
        try {
            if (this.gamepadIndex === null || this.gamepadIndex !== 99) this.syncConnectedGamepad();
            if (this.nativeGamepadConnected && this.nativeState) this.gamepadIndex = 99;
            if (this.capture) {
                this.traiterCapture();
            } else if (this.enabled) {
                const manette = this.fusionnerManettes();
                if (manette) this.handleInput(this.corrigerDerive(manette));
            }
        } catch (e) {
            console.warn('[gamepad] boucle :', e?.message || e);
        }
        requestAnimationFrame(() => this.loop());
    }

    // [design] Manettes « non standard » (DirectInput génériques, certains clones et adaptateurs) :
    // la croix est souvent un axe « hat » (axes[9] le plus souvent) au lieu des boutons 12-15.
    // On la convertit en boutons de croix pour que toute la navigation fonctionne pareil.
    normaliserManette(gamepad) {
        if (!gamepad || gamepad.mapping === 'standard' || !gamepad.axes) return gamepad;
        const axes = Array.from(gamepad.axes);
        const buttons = Array.from(gamepad.buttons || []).map((b) => ({ pressed: Boolean(b?.pressed), value: Number(b?.value) || 0 }));
        while (buttons.length < 17) buttons.push({ pressed: false, value: 0 });
        this.hatAxis ??= {};
        const cle = gamepad.id || String(gamepad.index);
        // Un axe hat vaut ≈ 1,2857 au repos : on le repère dès qu'il prend une valeur > 1,1.
        if (this.hatAxis[cle] === undefined) {
            const idx = axes.findIndex((v, i) => i >= 4 && v > 1.1);
            if (idx >= 0) this.hatAxis[cle] = idx;
            // déjà enfoncée au premier relevé : axe 9 sur une valeur de hat exacte (k × 2/7 − 1)
            else if (axes.length >= 10 && axes[9] !== 0 && Math.abs(((axes[9] + 1) / (2 / 7)) - Math.round((axes[9] + 1) / (2 / 7))) < 0.02) this.hatAxis[cle] = 9;
        }
        const hat = this.hatAxis[cle];
        if (hat !== undefined && Math.abs(axes[hat]) <= 1.05) {
            const pos = Math.round((axes[hat] + 1) / (2 / 7));   // 0 = haut, 1 = haut-droite … 7 = haut-gauche
            const haut = [7, 0, 1].includes(pos), droite = [1, 2, 3].includes(pos), bas = [3, 4, 5].includes(pos), gauche = [5, 6, 7].includes(pos);
            [[12, haut], [13, bas], [14, gauche], [15, droite]].forEach(([i, on]) => { if (on) buttons[i] = { pressed: true, value: 1 }; });
        }
        return { id: gamepad.id, index: gamepad.index, mapping: 'standard', axes, buttons, connected: true, vibrationActuator: gamepad.vibrationActuator };
    }

    // [design] Petit retour haptique (validation, changement d'onglet) ; désactivable :
    // localStorage « pl-manette-vibration » = '0'.
    vibrer(force = 0.25, duree = 22) {
        try {
            if (localStorage.getItem('pl-manette-vibration') === '0') return;
            const pad = this.gamepadIndex !== null && this.gamepadIndex !== 99 ? navigator.getGamepads?.()[this.gamepadIndex] : null;
            pad?.vibrationActuator?.playEffect?.('dual-rumble', { duration: duree, weakMagnitude: force, strongMagnitude: force * 0.4 }).catch?.(() => {});
        } catch { /*manette sans vibration*/ }
    }

    // [design] Stick droit : défilement analogique du conteneur actif (fenêtre modale ou page),
    // et défilement horizontal de la rangée de jaquettes qui a le focus.
    defilerStickDroit(gamepad) {
        const x = Number(gamepad.axes?.[2]) || 0, y = Number(gamepad.axes?.[3]) || 0;
        const zone = 0.22;
        const courbe = (v) => (Math.abs(v) < zone ? 0 : Math.sign(v) * ((Math.abs(v) - zone) / (1 - zone)) ** 2);
        const dy = courbe(y) * 26, dx = courbe(x) * 26;
        if (!dy && !dx) return;
        if (dy) {
            const modal = this.getActiveModalContainer?.();
            const cible = (modal && modal.scrollHeight > modal.clientHeight ? modal : null) || document.getElementById('main-frame');
            cible?.scrollBy({ top: dy, behavior: 'instant' });
        }
        if (dx) {
            const rangee = (this.focusedElement || document.activeElement)?.closest?.('.games-grid-3x5, .games-grid-2x6, .anticipated-grid, .carousel-track, .games-scroll-horizontal, .news-carousel-container');
            rangee?.scrollBy({ left: dx, behavior: 'instant' });
        }
    }

    handleInput(gamepad) {
        gamepad = this.normaliserManette(gamepad);
        const now = Date.now();
        this.defilerStickDroit(gamepad);

        //Si el teclado virtual está abierto, secuestramos el foco para controlar SOLO el teclado
        if (window.keyboardOpen) {
            this.handleKeyboardNavigation(gamepad, now);
            return;
        }

        //Revisar si hay movimiento significativo en joysticks o botones
        // DualSense expone el panel táctil como botón 16. Al apagar por Bluetooth,
        // Chromium puede dejarlo pulsado; no es una acción de navegación de la app.
        // [design] La manette ne reprend la main (curseur, barre d'aide) que sur une NOUVELLE pression
        // ou un vrai mouvement de stick : un bouton resté vu comme enfoncé ou la dérive d'un stick ne
        // bloquent plus la souris et le clavier.
        const enfonces = Array.from(gamepad.buttons || []).slice(0, 16).map(b => !!(b?.pressed || b?.value > 0.5));
        const nouvellePression = enfonces.some((e, k) => e && !this.precedentsEnfonces?.[k]);
        this.precedentsEnfonces = enfonces;
        const stickActif = Math.hypot(gamepad.axes?.[0] || 0, gamepad.axes?.[1] || 0) > 0.55
            || Math.hypot(gamepad.axes?.[2] || 0, gamepad.axes?.[3] || 0) > 0.55;
        const hasActivity = nouvellePression || (stickActif && !this.stickDejaActif);
        this.stickDejaActif = stickActif;

        if (hasActivity) {
            this.showGamepadCursor(true);
            this.setHintBarVisible(true);
        }

        //BOTONES (mapeo para Xbox/Play/Generico)
        //A/X (0) = Aceptar
        if (this.isButtonPressed(gamepad, 0, 'accept', now)) {
            if (Date.now() - (window.lastClosedTime || 0) < 500) return;
            this.onAccept();
        }

        //B/O (1) = Cancelar/Volver
        if (this.isButtonPressed(gamepad, 1, 'cancel', now)) {
            this.onCancel();
        }

        //D-Pad / Joystick Izquierdo para navegación
        const vertical = this.getAxisValue(gamepad.axes[1]); //Eje vertical
        const horizontal = this.getAxisValue(gamepad.axes[0]); //Eje horizontal

        // [design] Un seul axe à la fois (le dominant) : une diagonale ne fait plus deux sauts,
        // et relâcher le stick réarme la répétition (premier pas immédiat, puis accélération).
        const dominantVertical = Math.abs(vertical) >= Math.abs(horizontal);
        const v = dominantVertical ? vertical : 0, h = dominantVertical ? 0 : horizontal;
        if (v >= 0) delete this.lastAction.up;
        if (v <= 0) delete this.lastAction.down;
        if (h >= 0) delete this.lastAction.left;
        if (h <= 0) delete this.lastAction.right;

        //Navegación vertical
        if (v < 0 && this.canRepeat('up', now)) {
            this.navigate('up');
        } else if (v > 0 && this.canRepeat('down', now)) {
            this.navigate('down');
        }

        //Navegación horizontal
        if (h < 0 && this.canRepeat('left', now)) {
            this.navigate('left');
        } else if (h > 0 && this.canRepeat('right', now)) {
            this.navigate('right');
        }

        //Cruceta (botones 12-15)
        if (this.isButtonPressed(gamepad, 12, 'dpad-up', now)) {
            this.navigate('up');
        }
        if (this.isButtonPressed(gamepad, 13, 'dpad-down', now)) {
            this.navigate('down');
        }
        if (this.isButtonPressed(gamepad, 14, 'dpad-left', now)) {
            this.navigate('left');
        }
        if (this.isButtonPressed(gamepad, 15, 'dpad-right', now)) {
            this.navigate('right');
        }

        //Bumpers (L1/R1) para navegación rápida entre tabs
        if (this.isButtonPressed(gamepad, 4, 'lb', now)) {
            this.onBumperLeft();
        }
        if (this.isButtonPressed(gamepad, 5, 'rb', now)) {
            this.onBumperRight();
        }

        //R2/RT (botón 7): Abrir modal de descarga si el mini-círculo está visible
        if (this.isButtonPressed(gamepad, 7, 'rt', now)) {
            if (this.enabled) {
                const dlMini = document.getElementById('download-mini');
                if (dlMini && dlMini.style.display !== 'none' && window.getComputedStyle(dlMini).display !== 'none') {
                    dlMini.click();
                }
            }
        }

        this.debugButtons(gamepad);
    }

    handleKeyboardNavigation(gamepad, now) {
        //Buscar el overlay en todo el documento (puede estar en el body principal)
        const overlay = document.getElementById('virtual-keyboard-overlay');
        if (!overlay || overlay.style.display === 'none' || window.getComputedStyle(overlay).display === 'none') {
            window.keyboardOpen = false;
            return;
        }

        //Si el teclado se abrió hace menos de 400ms, ignoramos CUALQUIER botón
        if (overlay.dataset.justOpened === 'true') {
            return; 
        }

        const keys = Array.from(overlay.querySelectorAll('.vk-key'));
        if (keys.length === 0) return;

        let activeKey = overlay.querySelector('.vk-key.vk-key-active');

        //Si no hay tecla activa, seleccionamos la primera
        if (!activeKey) {
            activeKey = keys[0];
            activeKey.classList.add('vk-key-active');
        }

        const h = this.getAxisValue(gamepad.axes[0]);
        const v = this.getAxisValue(gamepad.axes[1]);

        //BOTÓN A (0): Pulsar tecla activa (pero no si el teclado acaba de abrirse)
        if (this.isButtonPressed(gamepad, 0, 'kb-a', now)) {
            if (overlay.dataset.justOpened !== 'true') {
                //Guardamos si la tecla es la de cerrar/enter antes de hacer click
                const isEnter = activeKey.dataset.action === 'enter';
                
                activeKey.click();
                
                //Si acabamos de pulsar Enter, detenemos la ejecución de esta función
                //para que el mando no procese nada más en este frame
                if (isEnter) return; 
            }
        }

        //BOTÓN B (1): Cerrar teclado
        if (this.isButtonPressed(gamepad, 1, 'kb-b', now)) {
            if (typeof window.cerrarTecladoVirtual === 'function') {
                window.cerrarTecladoVirtual();
            }
            return;
        }

        //BOTÓN X (2): Atajo directo a Backspace
        if (this.isButtonPressed(gamepad, 2, 'kb-x', now)) {
            const backspaceKey = keys.find(k => k.dataset.action === 'backspace' || k.textContent.trim() === '⌫');
            if (backspaceKey) backspaceKey.click();
        }

        //BOTÓN Y (3): Atajo directo a Espacio
        if (this.isButtonPressed(gamepad, 3, 'kb-y', now)) {
            const spaceKey = keys.find(k => k.dataset.action === 'space' || k.textContent.trim().toUpperCase() === 'ESPACIO');
            if (spaceKey) spaceKey.click();
        }


        //Registro las pulsaciones del D-Pad
        const dpadUp = this.isButtonPressed(gamepad, 12, 'kb-dpad-up', now);
        const dpadDown = this.isButtonPressed(gamepad, 13, 'kb-dpad-down', now);
        const dpadLeft = this.isButtonPressed(gamepad, 14, 'kb-dpad-left', now);
        const dpadRight = this.isButtonPressed(gamepad, 15, 'kb-dpad-right', now);

        //calculo la intención de movimiento unificada
        //Uso nombres de acción genéricos ('kb-up', etc) para que el delay sea el mismo
        const moveUp = (v < -0.5 || dpadUp) && this.canRepeat('kb-up', now);
        const moveDown = (v > 0.5 || dpadDown) && this.canRepeat('kb-down', now);
        const moveLeft = (h < -0.5 || dpadLeft) && this.canRepeat('kb-left', now);
        const moveRight = (h > 0.5 || dpadRight) && this.canRepeat('kb-right', now);

        //Ejecuto el movimiento
        if (moveUp) {
            this.moveKeyboardFocus(keys, activeKey, 'up');
        } else if (moveDown) {
            this.moveKeyboardFocus(keys, activeKey, 'down');
        } else if (moveLeft) {
            this.moveKeyboardFocus(keys, activeKey, 'left');
        } else if (moveRight) {
            this.moveKeyboardFocus(keys, activeKey, 'right');
        }
    }

    moveKeyboardFocus(keys, activeKey, direction) {
        if (!activeKey) return;

        const currentRect = activeKey.getBoundingClientRect();
        const currentCenterX = currentRect.left + currentRect.width / 2;
        const currentCenterY = currentRect.top + currentRect.height / 2;

        let bestMatch = null;
        let bestScore = Infinity;

        const horizontalThreshold = currentRect.width * 0.3;
        const verticalThreshold = currentRect.height * 0.5;

        keys.forEach(key => {
            if (key === activeKey) return;

            const rect = key.getBoundingClientRect();
            const centerX = rect.left + rect.width / 2;
            const centerY = rect.top + rect.height / 2;

            const distX = centerX - currentCenterX;
            const distY = centerY - currentCenterY;

            let isValid = false;
            let score = Infinity;

            if (direction === 'right') {
                if (distX > horizontalThreshold) {
                    const verticalAligned = Math.abs(distY) < verticalThreshold;
                    score = Math.abs(distX) + (verticalAligned ? 0 : Math.abs(distY) * 8);
                    isValid = true;
                }
            } else if (direction === 'left') {
                if (distX < -horizontalThreshold) {
                    const verticalAligned = Math.abs(distY) < verticalThreshold;
                    score = Math.abs(distX) + (verticalAligned ? 0 : Math.abs(distY) * 8);
                    isValid = true;
                }
            } else if (direction === 'down') {
                if (distY > verticalThreshold) {
                    const horizontalAligned = Math.abs(distX) < horizontalThreshold * 2;
                    score = Math.abs(distY) + (horizontalAligned ? 0 : Math.abs(distX) * 5);
                    isValid = true;
                }
            } else if (direction === 'up') {
                if (distY < -verticalThreshold) {
                    const horizontalAligned = Math.abs(distX) < horizontalThreshold * 2;
                    score = Math.abs(distY) + (horizontalAligned ? 0 : Math.abs(distX) * 5);
                    isValid = true;
                }
            }

            if (isValid && score < bestScore) {
                bestScore = score;
                bestMatch = key;
            }
        });

        if (bestMatch) {
            keys.forEach(k => k.classList.remove('vk-key-active'));
            bestMatch.classList.add('vk-key-active');
            bestMatch.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
        }
    }

    showGamepadCursor(show) {
        this.isCursorVisible = show; //Actualizamos el estado
        if (show) {
            document.body.classList.add('gamepad-active');
            //Si mostramos el cursor y hay un elemento guardado, le ponemos la clase
            if (this.focusedElement) {
                this.focusedElement.classList.add('gamepad-focused');
            }
        } else {
            document.body.classList.remove('gamepad-active');
            //Si ocultamos (por mover el ratón), quitamos la clase visual pero recordamos el elemento
            if (this.focusedElement) {
                this.focusedElement.classList.remove('gamepad-focused');
            }
        }
    }

    isButtonPressed(gamepad, buttonIndex, actionName, now) {
        const button = gamepad.buttons[buttonIndex];
        const isPressed = button && (button.pressed || button.value > 0.5);
        // [design] Relâché : la prochaine pression agit tout de suite (sauf pénalité en cours).
        if (!isPressed) {
            const t = this.lastAction[actionName];
            if (t !== undefined && t <= now) { delete this.lastAction[actionName]; delete this.repeatCount?.[actionName]; }
            return false;
        }
        return this.canRepeat(actionName, now);
    }

    getAxisValue(axisValue) {
        //Aplicar deadzone
        return Math.abs(axisValue) > this.deadzone ? axisValue : 0;
    }

    // [design] Valider, retour, gâchettes, bumpers : une action par pression (avant : répétées
    // toutes les 200 ms tant que le bouton restait enfoncé → doubles clics).
    // Directions : premier pas immédiat, deuxième après 380 ms, puis de plus en plus vite (150 → 65 ms).
    canRepeat(action, now) {
        this.repeatCount ??= {};
        const t = this.lastAction[action];
        if (t === undefined) {
            this.lastAction[action] = now;
            this.repeatCount[action] = 0;
            return true;
        }
        if (t > now) return false;                       // pénalité posée ailleurs (clavier virtuel)
        if (!/^(up|down|left|right|dpad-|kb-dpad-|kb-b$)/.test(action)) return false;
        const n = this.repeatCount[action] || 0;
        const attente = n === 0 ? 380 : Math.max(65, 150 - 18 * n);
        if (now - t >= attente) {
            this.lastAction[action] = now;
            this.repeatCount[action] = n + 1;
            return true;
        }
        return false;
    }



    //=====ACCIONES=====

    onAccept() {
        this.vibrer(0.22);   // [design] retour haptique
        const activeModal = this.getActiveModalContainer();
        if (activeModal) {
            const isFocusedInsideModal = this.focusedElement && activeModal.contains(this.focusedElement);
            if (!isFocusedInsideModal) {
                this.updateNavigableElements();
                
                //Si es el modal de noticias, enfocar la primera tarjeta del carrusel
                if (activeModal.id === 'news-screen') {
                    //Buscar específicamente las tarjetas del carrusel
                    const carouselItems = activeModal.querySelectorAll('.carousel-item');
                    if (carouselItems.length > 0) {
                        this.setFocus(carouselItems[0]);
                        return;
                    }
                }
                
                const firstInModal =
                    this.navigableElements.find(el => activeModal.contains(el)) ||
                    activeModal.querySelector('button:not([disabled]), .focusable, [data-gamepad-focus], [tabindex]:not([tabindex="-1"]), input, select, textarea');
                if (firstInModal) {
                    this.setFocus(firstInModal);
                }
                return;
            }
        }

        if (!this.focusedElement) {
            console.log('🎮 onAccept: No hay elemento enfocado');
            return;
        }

        console.log('🎮 Aceptar:', this.focusedElement);
        console.log('🎮 ID del elemento:', this.focusedElement.id);
        console.log('🎮 TagName:', this.focusedElement.tagName);
        console.log('🎮 Función disponible?', typeof window.abrirTecladoVirtual);

        //Si el elemento activo es un input de texto relevante, abrimos teclado virtual
        const shouldOpenVirtualKeyboard = ['nexus-search', 'library-search', 'edit-game-name', 'edit-game-path', 'edit-game-args', 'go-args', 'hero-watch-input', 'ds-manual-url']
            .includes(this.focusedElement.id);
        if (shouldOpenVirtualKeyboard) {
            if (typeof window.abrirTecladoVirtual === 'function') {
                //1. Marcamos el inicio de la acción para evitar rebotes en el Manager
                this.lastAction['kb-a'] = Date.now() + 500; // Penalizamos el futuro botón A del teclado
                
                //2. Abrimos el teclado
                window.abrirTecladoVirtual(this.focusedElement.id);
                return;
            }
        }

        const modalBeforeClick = this.getActiveModalContainer();
        const clickedWasLibraryCard = this.focusedElement?.classList?.contains('library-card');

        //Para el resto, comportamiento normal: clic
        console.log('🎮 Haciendo click normal en:', this.focusedElement);
        this.focusedElement.click();

        //Si el click abrió un modal NUEVO, trasladamos el foco al modal automáticamente.
        //No forzamos foco si ya estábamos dentro de un modal (evita saltar a "General" en cada click).
        const enforceModalFocus = () => {
            const modal = this.getActiveModalContainer();
            if (!modal) {
                if (modalBeforeClick) {
                    this.updateNavigableElements();
                    const preferredMain =
                        document.getElementById('lib-hero-play-btn') ||
                        this.navigableElements.find(el => el.id !== 'nexus-search') ||
                        this.navigableElements[0];
                    if (preferredMain) {
                        this.showGamepadCursor(true);
                        this.setFocus(preferredMain);
                    }
                }
                return;
            }

            if (modalBeforeClick && modalBeforeClick === modal) return;

            const preferred =
                modal.querySelector('.gsm-tab[data-tab="general"]') ||
                modal.querySelector('#gsm-close, #ds-close, #dl-close, #exe-close, #installer-close') ||
                modal.querySelector('button:not([disabled]), .focusable, [data-gamepad-focus], [tabindex]:not([tabindex="-1"]), input, select, textarea');
            if (preferred) {
                this.showGamepadCursor(true);
                this.setFocus(preferred);
            }
        };

        setTimeout(enforceModalFocus, 0);
        setTimeout(enforceModalFocus, 50);

        //Caso específico Biblioteca: al seleccionar una carátula del grid,
        //devolvemos foco al botón principal del hero.
        if (clickedWasLibraryCard) {
            const restoreLibraryMainFocus = () => {
                const playBtn = document.getElementById('lib-hero-play-btn');
                if (!playBtn) return;
                this.showGamepadCursor(true);
                this.updateNavigableElements();
                this.setFocus(playBtn);
            };
            setTimeout(restoreLibraryMainFocus, 0);
            setTimeout(restoreLibraryMainFocus, 120);
            setTimeout(restoreLibraryMainFocus, 260);
        }
    }

    onCancel() {
        console.log('🎮 Cancelar');

        //Si hay un modal abierto, cerrar ese modal tiene prioridad sobre "back".
        const activeModal = this.getActiveModalContainer();
        if (activeModal) {
            const modalId = activeModal.id || '';

            if (modalId === 'virtual-keyboard-overlay' && typeof window.cerrarTecladoVirtual === 'function') {
                window.cerrarTecladoVirtual();
                return;
            }

            const closeSelectors = [
                '#gsm-close',
                '#gsm-cancel',
                '#ds-close',
                '#dl-close',
                '#exe-close',
                '#installer-close',
                '#news-close-btn',
                '.gsm-close',
                '.ds-close',
                '.dl-close',
                '.exe-close',
                '[data-modal-close]'
            ];

            const closeBtn = closeSelectors
                .map(selector => activeModal.querySelector(selector))
                .find(Boolean);

            if (closeBtn) {
                closeBtn.click();
                const restoreMainFocus = () => {
                    const primaryLibraryBtn = document.getElementById('lib-hero-play-btn');
                    this.updateNavigableElements();
                    if (primaryLibraryBtn && this.navigableElements.includes(primaryLibraryBtn)) {
                        this.showGamepadCursor(true);
                        this.setFocus(primaryLibraryBtn);
                        return;
                    }
                    const fallback = this.navigableElements.find(el => el.id !== 'nexus-search') || this.navigableElements[0];
                    if (fallback) {
                        this.showGamepadCursor(true);
                        this.setFocus(fallback);
                    }
                };
                setTimeout(restoreMainFocus, 0);
                setTimeout(restoreMainFocus, 60);
                return;
            }
        }
        
        //Si hay un lightbox abierto, lo cierro
        const lightbox = document.getElementById('lightbox');
        if (lightbox && lightbox.classList.contains('open')) {
            if (window.cerrarLightbox) window.cerrarLightbox();
            return;
        }

        //Si no hay lightbox, hago el "Back" normal
        const btnBack = document.getElementById('btn-back');
        if (btnBack) {
            btnBack.click();
        } else {
            window.history.back();
        }
    }

    
    //FUNCION PARA DETECTAR LOS LIGHTBOX
    isLightboxOpen() {
        const lb = document.getElementById('lightbox');
        return lb && lb.classList.contains('open');
    }

    navigate(direction) {
        const activeModal = this.getActiveModalContainer();
        // [design] écran des mises en avant (fenêtre ou accueil unique) : ↑ depuis une carte → bouton principal du héros ;
        // ↓ depuis un bouton du héros → carte affichée (même logique que le héros de la bibliothèque).
        const ecranNews = document.getElementById('news-screen');
        const heros = (activeModal && activeModal.id === 'news-screen') ? activeModal
            : (!activeModal && document.body.classList.contains('inicio-heroe') && ecranNews?.classList.contains('open') ? ecranNews : null);
        if (heros && this.focusedElement && heros.contains(this.focusedElement)) {
            const fe = this.focusedElement;
            if (direction === 'up' && fe.classList.contains('carousel-item')) {
                const cible = Array.from(heros.querySelectorAll('#hero-actions .hero-btn')).find((b) => !b.hidden && b.offsetWidth > 0);
                if (cible) { this.setFocus(cible); return; }
            }
            if (direction === 'down' && fe.closest('#hero-actions')) {
                const carte = heros.querySelector('#news-carousel-track .carousel-item.active');
                if (carte) { this.setFocus(carte); return; }
            }
        }
        if (activeModal && (!this.focusedElement || !activeModal.contains(this.focusedElement))) {
            this.updateNavigableElements();
            
            //Si es el modal de noticias, enfocar la primera tarjeta del carrusel
            if (activeModal.id === 'news-screen') {
                const firstCarouselItem = activeModal.querySelector('.carousel-item');
                if (firstCarouselItem) {
                    this.setFocus(firstCarouselItem);
                    return;
                }
            }
            
            const firstInModal =
                this.navigableElements.find(el => activeModal.contains(el)) ||
                activeModal.querySelector('button:not([disabled]), .focusable, [data-gamepad-focus], [tabindex]:not([tabindex="-1"]), input, select, textarea');
            if (firstInModal) {
                this.setFocus(firstInModal);
                return;
            }
        }

        //Biblioteca: desde el botón principal del hero, al bajar
        //volvemos al último juego activo del carrusel (comportamiento esperado tipo Steam).
        if (
            direction === 'down' &&
            this.focusedElement &&
            ['lib-hero-play-btn', 'lib-hero-info-btn', 'lib-hero-settings-btn'].includes(this.focusedElement.id)
        ) {
            const activeCarouselCard =
                document.querySelector('.carousel-card.active') ||
                document.querySelector('#carousel-track .carousel-card');
            if (activeCarouselCard) {
                this.setFocus(activeCarouselCard);
                return;
            }
        }

        //Si el lightbox está abierto, navegamos entre imágenes
        if (this.isLightboxOpen()) {
            this.navigateLightbox(direction);
            return;
        }
        
        //BLOQUEO TOTAL: Si está cargando, no permitimos ningún movimiento.
        if (window.cargandoNovedades) {
            console.log("🎮 Navegación bloqueada por carga...");
            return; 
        }

        this.updateNavigableElements();
        
        //Si por lo que sea no hay elementos, no hacemos nada.
        if (this.navigableElements.length === 0) return;

        //Si el elemento enfocado desapareció, intentamos recuperarlo discretamente
        if (this.focusedElement && !document.body.contains(this.focusedElement)) {
            this.focusedElement = null;
        }

        if (!this.focusedElement) {
            const primerElementoValido = this.navigableElements.find(el => el.id !== 'nexus-search');
            this.setFocus(primerElementoValido || this.navigableElements[0]);
            return;
        }

        const currentIndex = this.navigableElements.indexOf(this.focusedElement);
        if (currentIndex === -1) {
            this.focusedElement = null;
            const primerElementoValido = this.navigableElements.find(el => el.id !== 'nexus-search');
            if (primerElementoValido || this.navigableElements[0]) {
                this.setFocus(primerElementoValido || this.navigableElements[0]);
            }
            return;
        }

        //═══════════════════════════════════════════════
        //LÓGICA ESPECIAL PARA PÁGINA DE AJUSTES
        //═══════════════════════════════════════════════
        const settingsContainer = document.querySelector('.settings-container');
        if (settingsContainer && this.focusedElement && settingsContainer.contains(this.focusedElement)) {
            const isInSidebar = this.focusedElement.closest('.sidebar');
            const isInContent = this.focusedElement.closest('.content-area');
            
            //Si estamos en el contenido y vamos a la IZQUIERDA
            if (direction === 'left' && isInContent) {
                const currentRect = this.focusedElement.getBoundingClientRect();
                const currentCenterY = currentRect.top + currentRect.height / 2;
                
                //Buscar TODOS los elementos del contenido que estén espacialmente a la izquierda
                const contentItems = this.navigableElements.filter(el => 
                    el.closest('.content-area') && !el.closest('.sidebar')
                );
                
                //Filtrar solo elementos que estén a la izquierda Y en la MISMA FILA (misma posición vertical)
                const leftCandidates = contentItems.filter(el => {
                    if (el === this.focusedElement) return false;
                    const rect = el.getBoundingClientRect();
                    const elCenterY = rect.top + rect.height / 2;
                    
                    //El elemento debe estar a la izquierda
                    if (rect.right >= currentRect.left) return false;
                    
                    //Y debe estar en la MISMA FILA (diferencia vertical mínima)
                    const verticalDiff = Math.abs(currentCenterY - elCenterY);
                    return verticalDiff < 30; //Tolerancia MUY ESTRICTA de 30px (solo misma fila)
                });
                
                if (leftCandidates.length > 0) {
                    //Encontrar el más cercano espacialmente (el que está más a la derecha pero a la izquierda del actual)
                    const closestLeft = leftCandidates.reduce((closest, el) => {
                        const elRect = el.getBoundingClientRect();
                        const closestRect = closest.getBoundingClientRect();
                        //Priorizar el elemento cuya derecha esté más cerca de la izquierda del elemento actual
                        const elDist = currentRect.left - elRect.right;
                        const closestDist = currentRect.left - closestRect.right;
                        return elDist < closestDist ? el : closest;
                    });
                    this.setFocus(closestLeft);
                    return;
                }
                
                //Si no hay elementos a la izquierda en el contenido, ir al menú lateral
                const sidebarItems = this.navigableElements.filter(el => el.closest('.sidebar'));
                if (sidebarItems.length > 0) {
                    const closestSidebarItem = sidebarItems.reduce((closest, el) => {
                        const elRect = el.getBoundingClientRect();
                        const closestRect = closest.getBoundingClientRect();
                        const elDist = Math.abs(elRect.top - currentRect.top);
                        const closestDist = Math.abs(closestRect.top - currentRect.top);
                        return elDist < closestDist ? el : closest;
                    });
                    this.setFocus(closestSidebarItem);
                    return;
                }
            }
            
            //Si estamos en el menú lateral y vamos a la DERECHA
            if (direction === 'right' && isInSidebar) {
                const activeSection = document.querySelector('.settings-section.active');
                if (activeSection) {
                    //Buscar el primer elemento del contenido (el más arriba)
                    const contentItems = this.navigableElements.filter(el => 
                        activeSection.contains(el) && !el.closest('.sidebar')
                    );
                    if (contentItems.length > 0) {
                        const currentRect = this.focusedElement.getBoundingClientRect();
                        const closestContentItem = contentItems.reduce((closest, el) => {
                            const elRect = el.getBoundingClientRect();
                            const closestRect = closest.getBoundingClientRect();
                            const elDist = Math.abs(elRect.top - currentRect.top);
                            const closestDist = Math.abs(closestRect.top - currentRect.top);
                            return elDist < closestDist ? el : closest;
                        });
                        this.setFocus(closestContentItem);
                        return;
                    }
                }
            }
            
            //Si estamos en el menú lateral, solo navegar verticalmente dentro del menú
            if (isInSidebar && (direction === 'up' || direction === 'down')) {
                const sidebarItems = this.navigableElements.filter(el => el.closest('.sidebar'));
                if (sidebarItems.length > 0) {
                    const currentSidebarIndex = sidebarItems.indexOf(this.focusedElement);
                    if (currentSidebarIndex !== -1) {
                        let newSidebarIndex;
                        if (direction === 'up') {
                            newSidebarIndex = currentSidebarIndex > 0 ? currentSidebarIndex - 1 : sidebarItems.length - 1;
                        } else {
                            newSidebarIndex = currentSidebarIndex < sidebarItems.length - 1 ? currentSidebarIndex + 1 : 0;
                        }
                        this.setFocus(sidebarItems[newSidebarIndex]);
                        return;
                    }
                }
            }
            
            //Si estamos en el contenido, solo navegar verticalmente dentro del contenido
            if (isInContent && (direction === 'up' || direction === 'down')) {
                const activeSection = document.querySelector('.settings-section.active');
                if (activeSection) {
                    const contentItems = this.navigableElements.filter(el => 
                        activeSection.contains(el) && !el.closest('.sidebar')
                    );
                    if (contentItems.length > 0) {
                        const currentContentIndex = contentItems.indexOf(this.focusedElement);
                        if (currentContentIndex !== -1) {
                            let newContentIndex;
                            if (direction === 'up') {
                                newContentIndex = currentContentIndex > 0 ? currentContentIndex - 1 : 0;
                            } else {
                                newContentIndex = currentContentIndex < contentItems.length - 1 ? currentContentIndex + 1 : contentItems.length - 1;
                            }
                            this.setFocus(contentItems[newContentIndex]);
                            return;
                        } else {
                            //Si el elemento actual no está en la lista de contenido, ir al primero
                            const firstContentItem = contentItems.reduce((closest, el) => {
                                const elRect = el.getBoundingClientRect();
                                const closestRect = closest.getBoundingClientRect();
                                return elRect.top < closestRect.top ? el : closest;
                            });
                            this.setFocus(firstContentItem);
                            return;
                        }
                    }
                }
                
                //Si llegamos aquí, no hay más elementos verticales en el contenido
                //NO ir al menú lateral, simplemente no hacer nada (quedarse en el último elemento)
                return;
            }
        }

        const newIndex = this.findClosestElement(currentIndex, direction);

        if (newIndex !== currentIndex) {
            this.setFocus(this.navigableElements[newIndex]);
            return;
        }

        //Fallback: si no hay nuevo foco en modal, permitimos scroll manual del contenido.
        if (activeModal && (direction === 'up' || direction === 'down')) {
            this.scrollActiveModal(activeModal, direction);
        }
    }

    findClosestElement(currentIndex, direction) {
        if (currentIndex < 0 || !this.navigableElements[currentIndex]) return currentIndex;

        const current = this.navigableElements[currentIndex];
        const currentRect = current.getBoundingClientRect();
        const currentScrollableParent = this.getScrollableParent(current);
        const isFromNavButton = current.id === 'btn-next' || current.id === 'btn-prev';

        let closest = currentIndex;
        let minDistance = Infinity;

        this.navigableElements.forEach((el, index) => {
            if (index === currentIndex) return;
            const rect = el.getBoundingClientRect();

            //Detección básica de dirección
            const isUp = direction === 'up' && rect.bottom <= (currentRect.top + 10);
            const isDown = direction === 'down' && rect.top >= (currentRect.bottom - 10);
            const isLeft = direction === 'left' && rect.right <= (currentRect.left + 10);
            const isRight = direction === 'right' && rect.left >= (currentRect.right - 10);

            if (isUp || isDown || isLeft || isRight) {
                const dx = Math.max(0, currentRect.left - rect.right, rect.left - currentRect.right);
                const dy = Math.max(0, currentRect.top - rect.bottom, rect.top - currentRect.bottom);
                const candidateScrollableParent = this.getScrollableParent(el);

                let penalty = 0;

                //Bloqueo de salto diagonal/lejano (MODIFICADO)
                //Si te mueves a los lados y el elemento está a más de 60px de diferencia vertical, penalizamos mucho
                if ((direction === 'left' || direction === 'right') && dy > 30) {
                return; //Ignorar este elemento
            }

                //Si intentamos ir ARRIBA desde un botón de página y el destino es la BÚSQUEDA
                if (direction === 'up' && isFromNavButton && el.id === 'nexus-search') {
                    penalty += 5000;
                }

                //En modales con zonas scrollables (p.ej. Danger Zone),
                //priorizamos elementos del mismo contenedor antes que footer/botones externos.
                if ((direction === 'up' || direction === 'down') && currentScrollableParent) {
                    const sameScrollable = candidateScrollableParent === currentScrollableParent;
                    if (!sameScrollable) {
                        penalty += 3500;
                    }
                }

                //Cálculo de distancia con multiplicador de eje (MODIFICADO)
                let dist;
                if (direction === 'left' || direction === 'right') {
                    //Multiplicamos dy por 20 para que el mando "prefiera" quedarse en la misma línea
                    dist = dx + (dy * 20) + penalty;
                } else {
                    //Multiplicamos dx por 20 para que al subir/bajar prefiera elementos alineados
                    dist = dy + (dx * 20) + penalty;
                }

                if (dist < minDistance) {
                    minDistance = dist;
                    closest = index;
                }
            }
        });

        return closest;
    }

    //── CAMBIO 4: nueva función navigateLightbox
    navigateLightbox(direction) {
        const lb = document.getElementById('lightbox');
        const isVideoMode = lb.classList.contains('video-mode');

        //En modo vídeo solo cerramos con B, no navegamos
        if (isVideoMode) return;

        //En modo imagen, flechas izq/der para navegar
        if (direction === 'left') {
            const btnPrev = document.getElementById('lb-prev');
            if (btnPrev) btnPrev.click();
        } else if (direction === 'right') {
            const btnNext = document.getElementById('lb-next');
            if (btnNext) btnNext.click();
        }
        //Up/Down no hacen nada en el lightbox
    }

    onBumperLeft() {
        this.vibrer(0.3);   // [design] retour haptique
        const activeModal = this.getActiveModalContainer();
        if (activeModal) {
            // [design] carrousel des actualités : LB / RB passent à la mise en avant précédente / suivante
            if (activeModal.id === 'news-screen' && window.__heroCarrusel) { window.__heroCarrusel.anterior(); return; }
            const tabs = Array.from(activeModal.querySelectorAll('.gsm-tab'));
            const active = activeModal.querySelector('.gsm-tab.active');
            if (tabs.length && active) {
                const idx = tabs.indexOf(active);
                const next = idx > 0 ? tabs[idx - 1] : tabs[tabs.length - 1];
                if (next) {
                    next.click();
                    this.updateNavigableElements();
                    this.setFocus(next);
                }
            }
            return;
        }

        const navButtons = Array.from(document.querySelectorAll('.btn-nav:not(.btn-nav--disabled)')).filter((b) => b.offsetParent !== null);   // [design] onglets regroupés (masqués) et désactivés ignorés
        const activeButton = document.querySelector('.btn-nav.active');
        
        if (activeButton && navButtons.length > 0) {
            const currentIndex = Array.from(navButtons).indexOf(activeButton);
            const newIndex = currentIndex > 0 ? currentIndex - 1 : navButtons.length - 1;

            navButtons[newIndex].click();

            this.resetFocusAfterPageChange();
        }
    }

    onBumperRight() {
        this.vibrer(0.3);   // [design] retour haptique
        const activeModal = this.getActiveModalContainer();
        if (activeModal) {
            // [design] carrousel des actualités : LB / RB passent à la mise en avant précédente / suivante
            if (activeModal.id === 'news-screen' && window.__heroCarrusel) { window.__heroCarrusel.siguiente(); return; }
            const tabs = Array.from(activeModal.querySelectorAll('.gsm-tab'));
            const active = activeModal.querySelector('.gsm-tab.active');
            if (tabs.length && active) {
                const idx = tabs.indexOf(active);
                const next = idx < tabs.length - 1 ? tabs[idx + 1] : tabs[0];
                if (next) {
                    next.click();
                    this.updateNavigableElements();
                    this.setFocus(next);
                }
            }
            return;
        }

        const navButtons = Array.from(document.querySelectorAll('.btn-nav:not(.btn-nav--disabled)')).filter((b) => b.offsetParent !== null);   // [design] onglets regroupés (masqués) et désactivés ignorés
        const activeButton = document.querySelector('.btn-nav.active');
        
        if (activeButton && navButtons.length > 0) {
            const currentIndex = Array.from(navButtons).indexOf(activeButton);
            const newIndex = currentIndex < navButtons.length - 1 ? currentIndex + 1 : 0;

            navButtons[newIndex].click();

            this.resetFocusAfterPageChange();
        }
    }


    updateNavigableElements() {
        const activeModal = this.getActiveModalContainer();

        //1. Definimos los contenedores donde queremos buscar elementos.
        //Si hay un modal activo, solo navegamos dentro de ese modal.
        const containers = activeModal
            ? [activeModal]
            : [
                document.getElementById('main-frame'),
                document.getElementById('home-content-wrapper'),
                document.getElementById('search-results-wrapper'), 
                document.querySelector('.settings-container'),
                // [design] accueil unique : le héros fait partie de la page Accueil
                document.body.classList.contains('inicio-heroe') ? document.getElementById('news-screen') : null
            ].filter(c => c !== null);

        this.navigableElements = [];

        containers.forEach(container => {
            //Solo buscamos si el contenedor es visible
            if (window.getComputedStyle(container).display === 'none') return;

            const elements = Array.from(
                //Añadimos '.focusable' que es la clase de tus cartas de búsqueda
                //Añadimos 'label' para poder navegar por opciones de radio como los iconos de mando
                container.querySelectorAll('button:not([disabled]), a, input, select, textarea, label, .focusable, [data-gamepad-focus], [tabindex]:not([tabindex="-1"])')
            ).filter(el => {
                const style = window.getComputedStyle(el);
                const isScrollBtn = el.classList.contains('scroll-btn') || el.id.includes('scroll-');
                const allowScrollElement = el.id === 'genre-games-list';

                return style.display !== 'none' && 
                    style.visibility !== 'hidden' && 
                    el.offsetWidth > 0 &&
                    (!isScrollBtn || allowScrollElement);
            });

            this.navigableElements.push(...elements);
        });

        //2. Lógica del Lightbox (la que ya tenías)
        const lb = document.getElementById('lightbox');
        if (lb && lb.classList.contains('open')) {
            const lbButtons = [
                document.getElementById('lb-close'),
                document.getElementById('lb-prev'),
                document.getElementById('lb-next')
            ].filter(btn => btn && btn.offsetWidth > 0);
            
            this.navigableElements.push(...lbButtons);
        }

        //3. Lógica especial para el modal de noticias - agregar tarjetas del carrusel
        const newsScreen = document.getElementById('news-screen');
        if (newsScreen && newsScreen.classList.contains('open')) {
            const carouselItems = Array.from(
                newsScreen.querySelectorAll('.carousel-item')
            ).filter(el => {
                const style = window.getComputedStyle(el);
                return style.display !== 'none' && 
                       style.visibility !== 'hidden' && 
                       el.offsetWidth > 0;
            });

            this.navigableElements.push(...carouselItems);
        }
    }

    isElementVisible(el) {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
            return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    getActiveModalContainer() {
        const candidates = [
            document.getElementById('virtual-keyboard-overlay'),
            document.getElementById('installer-overlay'),
            document.getElementById('exe-select-overlay'),
            document.getElementById('download-overlay'),
            document.getElementById('store-launch-modal'), // [design] feuille de lancement par un store
            document.getElementById('game-options-modal'), // [design] options d'un jeu importé
            document.getElementById('hero-trailer'), // [design] bande-annonce plein écran
            document.getElementById('hero-watch-modal'), // [design] ma liste (veille)
            document.getElementById('ds-tip-multisource'), // [rework] astuce multi-source posée sur la modale Téléchargements
            document.getElementById('downloads-modal'),
            document.getElementById('download-warning-modal'),
            document.getElementById('game-settings-modal'),
            document.getElementById('lightbox'),
            document.getElementById('legal-modal'),
            document.getElementById('changelog-modal'),
            document.getElementById('news-screen')
        ].filter(Boolean).filter(el => this.isElementVisible(el))
            // [design] accueil unique : le héros EST la page d'accueil (barre d'onglets visible, LB/RB changent de page),
            // ce n'est plus une fenêtre modale.
            .filter(el => !(el.id === 'news-screen' && document.body.classList.contains('inicio-heroe')));

        if (!candidates.length) return null;

        const getZ = (el) => {
            const z = Number(window.getComputedStyle(el).zIndex);
            return Number.isFinite(z) ? z : 0;
        };

        candidates.sort((a, b) => {
            const zDiff = getZ(a) - getZ(b);
            if (zDiff !== 0) return zDiff;
            return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
        });

        return candidates[candidates.length - 1] || null;
    }


    resetFocusAfterPageChange() {
        //Quitar focus visual anterior
        if (this.focusedElement) {
            this.focusedElement.classList.remove('gamepad-focused');
        }

        this.focusedElement = null;

        //Esperar a que el nuevo contenido se renderice
        setTimeout(() => {
            this.updateNavigableElements();
            if (!this.shouldAutoFocusNavigation()) return;

            if (this.navigableElements.length > 0) {
                const preferred = this.getPreferredPageFocusElement();
                const firstValid = this.navigableElements.find(el => el.id !== 'nexus-search');
                this.setFocus(preferred || firstValid || this.navigableElements[0]);
            }
        }, 50); //pequeño delay para asegurar que el DOM cambió
    }


    setFocus(element) {
        if (!element) return;

        //1. Limpieza visual global (evita dobles focos residuales)
        document.querySelectorAll('.gamepad-focused').forEach(el => {
            if (el !== element) el.classList.remove('gamepad-focused');
        });

        //Limpieza del elemento recordado
        if (this.focusedElement) {
            this.focusedElement.classList.remove('gamepad-focused');
        }

        this.focusedElement = element;

        //2. Foco Real (Esto dispara los eventos del navegador y accesibilidad)
        element.focus({ preventScroll: true }); 

        if (this.isCursorVisible) {
            element.classList.add('gamepad-focused');
        }

        const esBiblioteca = element.closest('.lib-hero-section, .carousel-section');
        if (esBiblioteca) {
            //Al hacer return, evitamos que ejecute el scrollIntoView de abajo
            return; 
        }


        //3. Detección de Contenedor Horizontal (Generalizado)
        //Buscamos si el elemento está dentro de un scroll horizontal (Nexus o Detalle)
        const scrollableParent = this.getScrollableParent(element);
        if (scrollableParent) {
            this.scrollElementIntoContainer(element, scrollableParent);
        }

        const horizontalContainer = element.closest('.horizontal-scroll, #genre-games-list, #new-releases, .games-grid-3x5, .games-grid-2x6, .anticipated-grid'); // [design] rangées horizontales de Nexus

        if (horizontalContainer) {
            //SCROLL VERTICAL
            //Aseguramos que la fila sea visible en pantalla
            const contRect = horizontalContainer.getBoundingClientRect();
            if (contRect.bottom > window.innerHeight - 50 || contRect.top < 50) {
                horizontalContainer.scrollIntoView({ 
                    behavior: 'smooth', 
                    block: 'center' 
                });
            }

            //SCROLL HORIZONTAL (Cálculo de centrado)
            const rect = element.getBoundingClientRect();
            const containerRect = horizontalContainer.getBoundingClientRect();
            
            const currentScroll = horizontalContainer.scrollLeft;
            const relativeLeft = rect.left - containerRect.left;
            
            //Centramos el elemento enfocado en medio del contenedor
            const targetScroll = currentScroll + relativeLeft - (containerRect.width / 2) + (rect.width / 2);

            horizontalContainer.scrollTo({ 
                left: targetScroll, 
                behavior: 'smooth' 
            });

        } else {
            //SCROLL VERTICAL PARA ELEMENTOS FUERA DE FILAS (Buscador, botones laterales, etc.)
            if (!this.isFullyVisible(element)) {
                element.scrollIntoView({ 
                    behavior: 'smooth', 
                    block: 'center', 
                    inline: 'nearest' 
                });
            }
        }
    }



    //Considera un elemento visible si tiene al menos 80px de margen
    isFullyVisible(element) {
        if (!element) return false;
        const rect = element.getBoundingClientRect();
        const vh = window.innerHeight || document.documentElement.clientHeight;
        
        //Bajamos el margen a 20 para que no sea tan saltarín
        const margin = 80; 

        //Solo nos importa el eje vertical para decidir si la pantalla debe bajar/subir
        return rect.top >= margin && rect.bottom <= vh - margin;
    }







    getScrollableParent(element) {
        let current = element?.parentElement || null;
        while (current && current !== document.body) {
            const style = window.getComputedStyle(current);
            const canScrollY = /(auto|scroll)/.test(style.overflowY);
            if (canScrollY && current.scrollHeight > current.clientHeight + 2) {
                return current;
            }
            current = current.parentElement;
        }
        return null;
    }

    scrollElementIntoContainer(element, container) {
        if (!element || !container) return;
        const elementRect = element.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        const margin = 18;

        if (elementRect.top < containerRect.top + margin) {
            container.scrollBy({
                top: elementRect.top - containerRect.top - margin,
                behavior: 'smooth'
            });
            return;
        }

        if (elementRect.bottom > containerRect.bottom - margin) {
            container.scrollBy({
                top: elementRect.bottom - containerRect.bottom + margin,
                behavior: 'smooth'
            });
        }
    }

    scrollActiveModal(modal, direction) {
        if (!modal) return false;
        
        //Buscar elementos scrollables en el modal (incluyendo modales de menú principal)
        const scrollTargets = Array.from(
            modal.querySelectorAll('.gsm-body, .ds-results, .dl-body--unified, .exe-body, .installer-list, .dl-queue-list, .legal-body, .changelog-body')
        ).filter(el => {
            const style = window.getComputedStyle(el);
            return style.display !== 'none' && 
                   style.visibility !== 'hidden' && 
                   el.scrollHeight > el.clientHeight + 2;
        });

        const target = scrollTargets[0];
        if (!target) return false;

        const delta = direction === 'down' ? 90 : -90;
        target.scrollBy({ top: delta, behavior: 'smooth' });
        return true;
    }
    getPreferredPageFocusElement() {
        const libraryPrimary = document.getElementById('lib-hero-play-btn');
        if (libraryPrimary && this.navigableElements.includes(libraryPrimary)) {
            return libraryPrimary;
        }
        return null;
    }
    enable() {
        this.enabled = true;
    }

    disable() {
        this.enabled = false;
    }

    debugButtons(gamepad) {
        gamepad.buttons.forEach((btn, index) => {
            if (btn.pressed) console.log(`Boton ${index} pulsado`);
        });
    }

    shouldAutoFocusNavigation() {
        return this.gamepadIndex !== null && this.isCursorVisible;
    }


    onPageChanged(options = {}) {
        const { skipInitialFocus = false } = options;

        //Limpiar foco anterior
        if (this.focusedElement) {
            this.focusedElement.classList.remove('gamepad-focused');
        }

        this.focusedElement = null;
        if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
        }

        //Esperar a que el DOM realmente esté renderizado
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                this.updateNavigableElements();
                if (!this.shouldAutoFocusNavigation()) return;

                if (this.navigableElements.length > 0) {
                    const preferred = this.getPreferredPageFocusElement();
                    if (preferred) {
                        this.showGamepadCursor(true);
                        this.setFocus(preferred);
                        return;
                    }
                }

                if (!skipInitialFocus && this.navigableElements.length > 0) {
                    this.setFocus(this.navigableElements[0]);
                }
            });
        });
    }

}

//Exportar instancia única
export const gamepadManager = new GamepadManager();
// [design] exposé pour les pages : biblioteca.js appelait déjà window.gamepadManager?.updateNavigableElements(),
// sans effet faute d'exposition ; l'écran des mises en avant s'en sert pour faire suivre le focus automatique.
window.gamepadManager = gamepadManager;
