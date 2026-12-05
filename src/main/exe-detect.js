'use strict';

// [rework] Détection automatique de l'exécutable d'un jeu installé (testé par exe-detect.test.js).
// Ordre de préférence pour l'exécutable à LANCER :
//   1. un lanceur connu (AmericasLauncher.exe) ;
//   2. l'exe que lance un « Run Me!.bat » / « Launch*.bat » / « Play*.bat » du dossier ;
//   3. le plus gros .exe qui n'est ni un installateur, ni un désinstalleur, ni un redistribuable, ni un rapporteur de plantage.
// L'exécutable à SUIVRE (processus du jeu) : game\game_scarlett_master.exe pour Americas Launcher, sinon le plus
// gros autre exe quand on lance un « launcher », sinon rien (on suit l'exe lancé).

const fs = require('fs');
const path = require('path');

const PROFONDEUR_MAX = 4;
const MAX_FICHIERS = 400;

// Noms d'exécutables à ne jamais choisir.
const EXE_EXCLUS = new RegExp([
    '^(unins\\d*|uninst(all)?|install(er)?|dxsetup|ndp\\d+|oalinst|physx|ue[34]?prereq\\w*|prereq\\w*|quicksfv|notification_helper|cleanup|7za?|unrar|unzip|aria2c|update(r)?|patcher)$',
    'setup', 'redist', 'uninst', 'dxweb', 'dotnet', 'directx',
    'crash(pad|report|handler|sender|_?reporter)', '(bug|error)_?report', 'bugsplat', 'eossdk', 'easyanticheat_(eos_)?setup'
].join('|'), 'i');
// Dossiers à ignorer.
const DOSSIERS_EXCLUS = /^(_?redist|_commonredist|commonredist|directx|dotnet|vcredist|prereq(uisite)?s?|support|_installer|__installer|installers?|docs?|crashreport(er|s)?|easyanticheat|battleye|optimisation-igpu|\.[^.]+)$/i;
const BAT_LANCEURS = /^(run\s*me|launch|play|start|jouer|lancer)[^\\/]*\.(bat|cmd)$/i;
const LANCEURS_CONNUS = [/^americas\s*launcher\.exe$/i, /^americaslauncher\.exe$/i];

function estExeExclu(nom) {
    const base = path.basename(String(nom || ''));
    if (!/\.(exe|bat|cmd)$/i.test(base)) return true;
    return EXE_EXCLUS.test(base.replace(/\.(exe|bat|cmd)$/i, ''));
}

function existeFichier(p) {
    try { return Boolean(p) && fs.statSync(p).isFile(); } catch { return false; }
}

// Liste des .exe/.bat/.cmd sous root (profondeur bornée), avec leur taille.
function listerExecutables(root, profondeurMax = PROFONDEUR_MAX) {
    const out = [];
    const marcher = (dir, prof) => {
        if (prof > profondeurMax || out.length >= MAX_FICHIERS) return;
        let entrees = [];
        try { entrees = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entrees) {
            if (out.length >= MAX_FICHIERS) return;
            const p = path.join(dir, e.name);
            if (e.isDirectory()) {
                if (!DOSSIERS_EXCLUS.test(e.name)) marcher(p, prof + 1);
            } else if (e.isFile() && /\.(exe|bat|cmd)$/i.test(e.name)) {
                let taille = 0;
                try { taille = fs.statSync(p).size; } catch { /*ignore*/ }
                out.push({ chemin: p, nom: e.name, taille, profondeur: prof });
            }
        }
    };
    marcher(root, 0);
    return out;
}

// Exe lancé par un .bat : on suit les « set VAR=… » et %~dp0 / %CD%, puis on garde le premier .exe qui existe.
function exeDepuisBat(batPath) {
    let texte = '';
    try { texte = fs.readFileSync(batPath, 'utf8'); } catch { return ''; }
    const dir = path.dirname(batPath);
    const vars = { '~dp0': dir + path.sep, CD: dir };
    const developper = (s) => {
        let r = String(s);
        for (let i = 0; i < 5; i += 1) {
            const avant = r;
            r = r.replace(/%~dp0/gi, vars['~dp0'])
                // %VAR:~0,-1% (retire le \ final) puis %VAR%
                .replace(/%([A-Za-z_][\w]*):~0,-1%/g, (m, k) => { const v = vars[k.toUpperCase()]; return v != null ? v.replace(/[\\/]$/, '') : m; })
                .replace(/%([A-Za-z_][\w]*)%/g, (m, k) => { const v = vars[k.toUpperCase()]; return v != null ? v : m; });
            if (r === avant) break;
        }
        return r;
    };
    const lignes = texte.split(/\r?\n/);
    for (const brut of lignes) {
        const l = brut.trim();
        const m = /^set\s+"?([A-Za-z_][\w]*)=([^"]*)"?\s*$/i.exec(l);
        if (m) {
            // « if "%X:~-1%"=="\" set "X=%X:~0,-1%" » : on garde la version sans \ final
            vars[m[1].toUpperCase()] = developper(m[2]);
        }
    }
    const trouves = [];
    for (const brut of lignes) {
        const l = brut.trim();
        if (/^(rem|::|echo)\b/i.test(l)) continue;
        const exp = developper(l);
        const re = /"([^"]+?\.exe)"|([^\s"=]+?\.exe)\b/gi;
        let m;
        while ((m = re.exec(exp))) trouves.push(m[1] || m[2]);
    }
    for (const t of trouves) {
        const p = path.normalize(path.isAbsolute(t) ? t : path.join(dir, t));
        if (existeFichier(p) && !estExeExclu(p)) return p;
    }
    return '';
}

function plusGros(liste, sauf = []) {
    const exclus = new Set(sauf.map((s) => path.normalize(s).toLowerCase()));
    return liste
        .filter((x) => /\.exe$/i.test(x.nom) && !estExeExclu(x.nom) && !exclus.has(path.normalize(x.chemin).toLowerCase()))
        .sort((a, b) => (b.taille - a.taille) || (a.profondeur - b.profondeur))[0] || null;
}

/**
 * @param {string} root dossier d'installation du jeu
 * @returns {{ lancement: string, suivi: string, raison: string }}
 */
function detecterExecutables(root) {
    const vide = { lancement: '', suivi: '', raison: 'aucun' };
    if (!root) return vide;
    try { if (!fs.statSync(root).isDirectory()) return vide; } catch { return vide; }
    const tous = listerExecutables(root);

    // 1. lanceur connu
    const connu = tous
        .filter((x) => LANCEURS_CONNUS.some((re) => re.test(x.nom)))
        .sort((a, b) => a.profondeur - b.profondeur)[0];
    if (connu) {
        const dossier = path.dirname(connu.chemin);
        const scarlett = path.join(dossier, 'game', 'game_scarlett_master.exe');
        let suivi = existeFichier(scarlett) ? scarlett : '';
        if (!suivi) {
            const sous = tous.filter((x) => x.chemin.toLowerCase().startsWith(dossier.toLowerCase() + path.sep));
            suivi = plusGros(sous, [connu.chemin])?.chemin || '';
        }
        return { lancement: connu.chemin, suivi, raison: 'lanceur-connu' };
    }

    // 2. .bat de lancement fourni avec le jeu
    const bats = tous.filter((x) => BAT_LANCEURS.test(x.nom)).sort((a, b) => a.profondeur - b.profondeur);
    for (const b of bats) {
        const exe = exeDepuisBat(b.chemin);
        if (exe) {
            let suivi = '';
            if (/launcher/i.test(path.basename(exe))) {
                const sous = tous.filter((x) => x.chemin.toLowerCase().startsWith(path.dirname(exe).toLowerCase() + path.sep));
                suivi = plusGros(sous, [exe])?.chemin || '';
            }
            return { lancement: exe, suivi, raison: 'bat' };
        }
    }

    // 3. le plus gros exe utile
    const gros = plusGros(tous);
    if (!gros) return vide;
    let suivi = '';
    if (/launcher/i.test(gros.nom)) suivi = plusGros(tous, [gros.chemin])?.chemin || '';
    return { lancement: gros.chemin, suivi, raison: 'plus-gros' };
}

/**
 * Décide quels champs de la bibliothèque mettre à jour (pur).
 * Un exécutable choisi à la main (absent de `auto`, le dernier choix automatique) et qui existe toujours n'est jamais remplacé.
 * @param {{ ruta_ejecutable?: string, ruta_seguimiento?: string }} juego
 * @param {{ lancement: string, suivi: string }} detection
 * @param {{ lancement?: string, suivi?: string }} auto dernier choix automatique enregistré pour ce jeu
 * @param {(p: string) => boolean} existe
 * @returns {{ ruta_ejecutable?: string, ruta_seguimiento?: string }}
 */
function planifierMiseAJour(juego, detection, auto = {}, existe = existeFichier) {
    const changements = {};
    const meme = (a, b) => path.normalize(String(a || '')).toLowerCase() === path.normalize(String(b || '')).toLowerCase();
    const actuelLancement = String(juego?.ruta_ejecutable || '').trim();
    const actuelSuivi = String(juego?.ruta_seguimiento || '').trim();
    const remplacable = (actuel, dernierAuto) => !actuel || !existe(actuel) || estExeExclu(actuel) || (dernierAuto && meme(actuel, dernierAuto));

    if (detection?.lancement && !meme(actuelLancement, detection.lancement) && remplacable(actuelLancement, auto.lancement)) {
        changements.ruta_ejecutable = detection.lancement;
    }
    const lancementFinal = changements.ruta_ejecutable || actuelLancement;
    // Le suivi n'a de sens que pour le lanceur détecté (sinon on suit l'exe lancé).
    if (detection?.suivi && meme(lancementFinal, detection.lancement) && !meme(actuelSuivi, detection.suivi)
        && remplacable(actuelSuivi, auto.suivi)) {
        changements.ruta_seguimiento = detection.suivi;
    }
    return changements;
}

module.exports = { detecterExecutables, planifierMiseAJour, exeDepuisBat, estExeExclu, listerExecutables };
