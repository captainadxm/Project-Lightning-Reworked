// [rework] Logique pure du remappage des touches de manette (aucune dépendance DOM : testée sous Node).
// Un « mapping » associe un index de bouton « standard » (ordre W3C : 0 = A/Croix, 1 = B/Rond, …)
// à l'index du bouton PHYSIQUE renvoyé par la manette. Il est enregistré par manette (cleManette).

export const STORAGE_KEY = 'pl-manette-mapping';

// Actions configurables, dans l'ordre affiché par l'interface. `std` = index standard W3C.
export const ACTIONS = [
    { id: 'accept', std: 0 },
    { id: 'cancel', std: 1 },
    { id: 'action1', std: 2 },
    { id: 'action2', std: 3 },
    { id: 'lb', std: 4 },
    { id: 'rb', std: 5 },
    { id: 'lt', std: 6 },
    { id: 'rt', std: 7 },
    { id: 'select', std: 8 },
    { id: 'start', std: 9 },
    { id: 'up', std: 12 },
    { id: 'down', std: 13 },
    { id: 'left', std: 14 },
    { id: 'right', std: 15 }
];

const MAX_BOUTONS = 32;

/** Vendor/product (hex 4 car.) extraits de l'identifiant Chromium, s'ils y figurent. */
export function vendorProduit(id = '') {
    const s = String(id);
    let m = /vendor:\s*([0-9a-f]{4}).*?product:\s*([0-9a-f]{4})/i.exec(s);
    if (!m) m = /^([0-9a-f]{4})-([0-9a-f]{4})-/i.exec(s);
    return m ? { vendor: m[1].toLowerCase(), product: m[2].toLowerCase() } : null;
}

/** Clé stable d'une manette (même modèle = même clé, que l'index Chromium change ou non). */
export function cleManette(id = '') {
    const vp = vendorProduit(id);
    if (vp) return `${vp.vendor}:${vp.product}`;
    return String(id).toLowerCase().replace(/\s+/g, ' ').trim() || 'inconnue';
}

/** Famille de glyphes à afficher. Xbox est testé AVANT « wireless controller » (aussi nom des Xbox Bluetooth). */
export function marqueManette(id = '') {
    const s = String(id).toLowerCase();
    const vp = vendorProduit(id);
    if (vp?.vendor === '045e' || /xbox|xinput|x-box|microsoft/.test(s)) return 'xbox';
    if (vp?.vendor === '054c' || /dualsense|dualshock|playstation|ps4|ps5|sony/.test(s)) return 'playstation';
    if (vp?.vendor === '057e' || /nintendo|pro controller|joy-con/.test(s)) return 'nintendo';
    if (/wireless controller/.test(s) && !vp) return 'playstation';   // nom historique des DualShock 4
    return 'xbox';
}

// Dispositions connues de manettes DirectInput « non standard » (index standard -> index physique).
// Logitech F310/F510/F710 en mode D, et la plupart des clones « Xbox » génériques en DirectInput :
// 1 = A, 2 = B, 0 = X, 3 = Y. Sans ce correctif, A agissait comme « Retour » et B ne faisait rien.
const DISPOSITIONS_CONNUES = [
    { test: (vp) => vp?.vendor === '046d', map: { 0: 1, 1: 2, 2: 0, 3: 3 } }
];

/** Mapping par défaut : identité pour les manettes « standard » (XInput, DualSense…), disposition connue sinon. */
export function mappingParDefaut(gamepad = {}) {
    if (gamepad.mapping === 'standard') return {};
    const vp = vendorProduit(gamepad.id);
    const connue = DISPOSITIONS_CONNUES.find((d) => d.test(vp));
    return connue ? { ...connue.map } : {};
}

/** Nettoie un mapping lu du stockage : entiers bornés, actions connues seulement. */
export function validerMapping(map) {
    const out = {};
    if (!map || typeof map !== 'object') return out;
    const stdOk = new Set(ACTIONS.map((a) => a.std));
    for (const [k, v] of Object.entries(map)) {
        const std = Number(k), raw = Number(v);
        if (!stdOk.has(std) || !Number.isInteger(raw) || raw < 0 || raw >= MAX_BOUTONS) continue;
        out[std] = raw;
    }
    return out;
}

/** Actions qui partagent le même bouton physique (conflits à signaler dans l'interface). */
export function conflits(map = {}) {
    const parRaw = new Map();
    for (const [std, raw] of Object.entries(validerMapping(map))) {
        if (!parRaw.has(raw)) parRaw.set(raw, []);
        parRaw.get(raw).push(Number(std));
    }
    return [...parRaw.values()].filter((l) => l.length > 1);
}

/** Applique un mapping à une liste de boutons ; renvoie ≥ 17 boutons dans l'ordre standard. */
export function appliquerMapping(buttons = [], map = {}) {
    const src = Array.from(buttons || []).map((b) => ({ pressed: Boolean(b?.pressed), value: Number(b?.value) || 0 }));
    const n = Math.max(17, src.length);
    const vide = { pressed: false, value: 0 };
    const m = validerMapping(map);
    if (!Object.keys(m).length) {
        while (src.length < n) src.push({ ...vide });
        return src;
    }
    // Les boutons physiques déplacés vers une action ne gardent pas leur ancienne action.
    const utilises = new Set(Object.values(m));
    const out = [];
    for (let k = 0; k < n; k++) {
        if (m[k] !== undefined) out.push({ ...(src[m[k]] || vide) });
        else if (utilises.has(k)) out.push({ ...vide });
        else out.push({ ...(src[k] || vide) });
    }
    return out;
}

/** Premier bouton physique NOUVELLEMENT enfoncé entre deux relevés (capture d'une touche), sinon -1. */
export function nouvellePression(prec = [], cour = []) {
    const enfonce = (b) => Boolean(b?.pressed || Number(b?.value) > 0.5);
    for (let k = 0; k < cour.length; k++) {
        if (enfonce(cour[k]) && !enfonce(prec[k])) return k;
    }
    return -1;
}

/** Lecture / écriture du magasin { [cle]: { nom, map } } (objet de stockage injecté pour les tests). */
export function lireMappings(storage) {
    try {
        const brut = JSON.parse(storage?.getItem?.(STORAGE_KEY) || '{}');
        return brut && typeof brut === 'object' ? brut : {};
    } catch { return {}; }
}

export function mappingPour(storage, gamepad = {}) {
    const entree = lireMappings(storage)[cleManette(gamepad.id)];
    return entree ? validerMapping(entree.map) : mappingParDefaut(gamepad);
}

export function enregistrerMapping(storage, id, map, nom = '') {
    const tout = lireMappings(storage);
    tout[cleManette(id)] = { nom: String(nom || id).slice(0, 120), map: validerMapping(map), maj: Date.now() };
    storage?.setItem?.(STORAGE_KEY, JSON.stringify(tout));
    return tout[cleManette(id)];
}

export function reinitialiserMapping(storage, id) {
    const tout = lireMappings(storage);
    delete tout[cleManette(id)];
    storage?.setItem?.(STORAGE_KEY, JSON.stringify(tout));
}

/** Manette sans disposition reconnue ni mapping enregistré : proposer la configuration. */
export function doitProposerConfiguration(storage, gamepad = {}) {
    if (!gamepad || gamepad.mapping === 'standard') return false;
    if (lireMappings(storage)[cleManette(gamepad.id)]) return false;
    return Object.keys(mappingParDefaut(gamepad)).length === 0;
}
