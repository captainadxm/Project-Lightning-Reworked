'use strict';

// [rework] Raccourci Windows sur le bureau pour un jeu installé : .lnk au nom du jeu, vers l'exécutable de lancement
// choisi, dossier de travail = celui de l'exe, icône = l'exe. Jamais de doublon : si un raccourci du bureau (utilisateur
// ou public) pointe déjà vers cet exe, rien n'est créé ; un .lnk du même nom qui pointe ailleurs n'est pas écrasé.
// Réglage : config.json « raccourciBureau » (Paramètres › Bibliothèque), activé par défaut.

const fs = require('fs');
const path = require('path');
const { app, shell } = require('electron');

function reglageActif() {
    try {
        const c = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'config.json'), 'utf8'));
        return c.raccourciBureau !== false;
    } catch { return true; }
}

function nomFichier(nom) {
    const propre = String(nom || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
    return (propre || 'Jeu').slice(0, 120);
}

function bureaux() {
    const out = [];
    try { out.push(app.getPath('desktop')); } catch { /*ignore*/ }
    const pub = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop');
    out.push(pub);
    return out.filter((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
}

const meme = (a, b) => path.normalize(String(a || '')).toLowerCase() === path.normalize(String(b || '')).toLowerCase();

// Un raccourci vers cet exe, ou vers un autre fichier du dossier du jeu (ex. son « Run Me!.bat »), compte comme existant.
function raccourciExistantVers(cible, dossierJeu = '') {
    const d0 = dossierJeu ? path.normalize(dossierJeu).replace(/[\\/]+$/, '') : '';
    // garde-fou : jamais une racine de disque ni le dossier de téléchargement commun
    const utilisable = d0 && path.dirname(d0) !== d0 && !/^project lightning games$/i.test(path.basename(d0));
    const racine = utilisable ? d0.toLowerCase() + path.sep : '';
    for (const d of bureaux()) {
        let noms = [];
        try { noms = fs.readdirSync(d).filter((n) => /\.lnk$/i.test(n)); } catch { continue; }
        for (const n of noms) {
            try {
                const l = shell.readShortcutLink(path.join(d, n));
                if (meme(l.target, cible)) return path.join(d, n);
                if (racine && path.normalize(String(l.target || '')).toLowerCase().startsWith(racine)) return path.join(d, n);
            } catch { /*raccourci illisible*/ }
        }
    }
    return '';
}

/**
 * @param {{ nombre: string, ruta: string, dossier?: string }} jeu  dossier : dossier d'installation du jeu
 * @param {{ force?: boolean }} [o] force : ignore le réglage (bouton manuel)
 * @returns {{ ok: boolean, chemin?: string, raison: string }}
 */
function creerRaccourciBureau(jeu, { force = false } = {}) {
    if (process.platform !== 'win32') return { ok: false, raison: 'plateforme' };
    if (!force && !reglageActif()) return { ok: false, raison: 'desactive' };
    const cible = String(jeu?.ruta || '').trim();
    if (!cible || !fs.existsSync(cible)) return { ok: false, raison: 'exe-absent' };

    const existant = raccourciExistantVers(cible, jeu.dossier);
    if (existant) return { ok: true, chemin: existant, raison: 'existe-deja' };

    let bureau = '';
    try { bureau = app.getPath('desktop'); } catch { return { ok: false, raison: 'bureau-introuvable' }; }
    let lnk = path.join(bureau, `${nomFichier(jeu.nombre)}.lnk`);
    if (fs.existsSync(lnk)) {
        // même nom mais autre cible (raccourci de l'utilisateur) : on ne l'écrase pas
        lnk = path.join(bureau, `${nomFichier(jeu.nombre)} (Project Lightning).lnk`);
        if (fs.existsSync(lnk)) return { ok: false, raison: 'nom-pris' };
    }
    const ok = shell.writeShortcutLink(lnk, 'create', {
        target: cible,
        cwd: path.dirname(cible),
        description: String(jeu.nombre || ''),
        ...(/\.exe$/i.test(cible) ? { icon: cible, iconIndex: 0 } : {})
    });
    return ok ? { ok: true, chemin: lnk, raison: 'cree' } : { ok: false, raison: 'ecriture' };
}

module.exports = { creerRaccourciBureau, reglageActif, nomFichier };
