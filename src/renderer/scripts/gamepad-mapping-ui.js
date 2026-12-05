// [rework] Paramètres › « Configurer les touches » : choisir le bouton physique de chaque action,
// par manette (clé vendor:product). Enregistré dans localStorage, appliqué par gamepad.js.
import { t } from './i18n.js';
import { ACTIONS, cleManette, mappingPour, enregistrerMapping, reinitialiserMapping, conflits, marqueManette } from './gamepad-mapping.js';

const NOMS_DEFAUT = {
    accept: 'Valider (A / Croix)', cancel: 'Retour (B / Rond)', action1: 'Action 1 (X / Carré)', action2: 'Action 2 (Y / Triangle)',
    lb: 'Onglet gauche (LB / L1)', rb: 'Onglet droit (RB / R1)', lt: 'Gâchette gauche (LT / L2)', rt: 'Téléchargements (RT / R2)',
    select: 'Vue / Partager', start: 'Menu / Options',
    up: 'Croix : haut', down: 'Croix : bas', left: 'Croix : gauche', right: 'Croix : droite'
};
const tr = (cle, defaut, vars = {}) => {
    const v = t(cle);
    const s = v && v !== cle ? v : defaut;
    return s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
};

export function initMappingUI(gamepadManager) {
    const root = document.getElementById('pl-map-root');
    if (!root || !gamepadManager) return;
    const elPad = root.querySelector('#pl-map-pad');
    const elStatus = root.querySelector('#pl-map-status');
    const grid = root.querySelector('#pl-map-grid');
    const btnAll = root.querySelector('#pl-map-all');
    const btnReset = root.querySelector('#pl-map-reset');
    let manette = null;          // { id, mapping }
    let annulerCapture = null;
    let file = [];               // actions restantes pour « Tout configurer »
    let minuterie = null;

    const choisirManette = () => {
        const liste = gamepadManager.manettesConnectees?.() || [];
        const prec = manette && liste.find((p) => cleManette(p.id) === cleManette(manette.id));
        manette = prec || liste[0] || null;
    };

    const nomBouton = (index) => (index === undefined ? tr('ajustes.manette.defaut', 'par défaut') : tr('ajustes.manette.bouton', 'Bouton {n}', { n: index }));

    const rendre = () => {
        choisirManette();
        const actif = Boolean(manette);
        btnAll.disabled = !actif;
        btnReset.disabled = !actif;
        elPad.textContent = actif
            ? tr('ajustes.manette.connectee', 'Manette : {nom} ({type})', {
                nom: manette.id.replace(/\s*\(.*$/, '') || manette.id,
                type: manette.mapping === 'standard' ? tr('ajustes.manette.standard', 'disposition standard') : tr('ajustes.manette.nonStandard', 'disposition non standard')
            })
            : tr('ajustes.manette.aucune', 'Aucune manette détectée — branchez-la puis appuyez sur un bouton.');
        elPad.dataset.brand = actif ? marqueManette(manette.id) : '';
        const map = actif ? mappingPour(window.localStorage, manette) : {};
        const doublons = new Set(conflits(map).flat());
        grid.innerHTML = '';
        for (const a of ACTIONS) {
            const ligne = document.createElement('button');
            ligne.type = 'button';
            ligne.className = 'pl-map-row focusable';
            ligne.dataset.action = a.id;
            ligne.disabled = !actif;
            if (doublons.has(a.std)) ligne.classList.add('is-conflict');
            const nom = document.createElement('span');
            nom.className = 'pl-map-name';
            nom.textContent = tr(`ajustes.manette.actions.${a.id}`, NOMS_DEFAUT[a.id]);
            const val = document.createElement('span');
            val.className = 'pl-map-value';
            val.textContent = map[a.std] !== undefined ? nomBouton(map[a.std]) : `${nomBouton(undefined)} · ${nomBouton(a.std)}`;
            ligne.append(nom, val);
            ligne.addEventListener('click', () => { file = []; capturer(a); });
            grid.appendChild(ligne);
        }
        if (doublons.size) elStatus.textContent = tr('ajustes.manette.conflit', 'Attention : plusieurs actions utilisent le même bouton.');
        gamepadManager.updateNavigableElements?.();
    };

    const finCapture = () => {
        clearTimeout(minuterie);
        annulerCapture?.();
        annulerCapture = null;
        grid.querySelectorAll('.is-listening').forEach((el) => el.classList.remove('is-listening'));
    };

    const capturer = (action) => {
        if (!manette) return;
        finCapture();
        const ligne = grid.querySelector(`[data-action="${action.id}"]`);
        ligne?.classList.add('is-listening');
        elStatus.textContent = tr('ajustes.manette.appuyez', 'Appuyez sur le bouton de la manette pour « {action} »… (Échap pour annuler)', {
            action: tr(`ajustes.manette.actions.${action.id}`, NOMS_DEFAUT[action.id])
        });
        const id = manette.id;
        annulerCapture = gamepadManager.capturerTouche(({ index }) => {
            annulerCapture = null;
            clearTimeout(minuterie);
            const map = { ...mappingPour(window.localStorage, manette), [action.std]: index };
            enregistrerMapping(window.localStorage, id, map, id);
            document.dispatchEvent(new CustomEvent('pl-gamepad-mapping-changed'));
            elStatus.textContent = tr('ajustes.manette.enregistre', 'Enregistré : {action} → bouton {n}.', {
                action: tr(`ajustes.manette.actions.${action.id}`, NOMS_DEFAUT[action.id]), n: index
            });
            rendre();
            const suivante = file.shift();
            if (suivante) setTimeout(() => capturer(suivante), 300);
            else grid.querySelector(`[data-action="${action.id}"]`) && gamepadManager.setFocus?.(grid.querySelector(`[data-action="${action.id}"]`));
        }, { id });
        minuterie = setTimeout(() => {
            finCapture();
            file = [];
            elStatus.textContent = tr('ajustes.manette.expire', 'Aucun bouton détecté. Réessayez.');
        }, 10000);
    };

    btnAll.addEventListener('click', () => {
        file = ACTIONS.slice(1);
        capturer(ACTIONS[0]);
    });
    btnReset.addEventListener('click', () => {
        if (!manette) return;
        finCapture();
        file = [];
        reinitialiserMapping(window.localStorage, manette.id);
        document.dispatchEvent(new CustomEvent('pl-gamepad-mapping-changed'));
        elStatus.textContent = tr('ajustes.manette.reinitialise', 'Touches réinitialisées pour cette manette.');
        rendre();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && annulerCapture) {
            e.stopPropagation();
            finCapture();
            file = [];
            elStatus.textContent = tr('ajustes.manette.annule', 'Configuration annulée.');
        }
    }, true);
    window.addEventListener('gamepadconnected', () => setTimeout(rendre, 50));
    window.addEventListener('gamepaddisconnected', () => setTimeout(rendre, 50));
    document.addEventListener('pl-gamepad-detected', () => setTimeout(rendre, 50));
    // Chromium n'expose une manette qu'après une première pression : on relit la liste tant qu'aucune n'est vue.
    const sonde = setInterval(() => {
        if (!document.body.contains(root)) { clearInterval(sonde); finCapture(); return; }
        if (!manette && (gamepadManager.manettesConnectees?.() || []).length) rendre();
    }, 1000);
    rendre();
}
