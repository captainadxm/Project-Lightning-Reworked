'use strict';
// [rework] tests de la détection automatique d'exécutable (exe-detect.js), sur des dossiers temporaires.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const D = require('./exe-detect');

function arbo(fichiers) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exe-detect-'));
    for (const [rel, taille] of Object.entries(fichiers)) {
        const p = path.join(root, rel);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, typeof taille === 'string' ? taille : Buffer.alloc(taille));
    }
    return root;
}

const RUN_ME = [
    '@echo off',
    'set "SCRIPT_DIR=%~dp0"',
    'if "%SCRIPT_DIR:~-1%"=="\\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"',
    'set "GAME_DIR=%SCRIPT_DIR%\\Grand Theft Auto VI"',
    'set "GAME_EXE=%GAME_DIR%\\AmericasLauncher.exe"',
    'echo GameExe: %GAME_EXE% >> "%LOG_FILE%"',
    'pushd "%GAME_DIR%"',
    'start "" "%GAME_EXE%"'
].join('\r\n');

test('GTA VI : AmericasLauncher.exe à lancer, game_scarlett_master.exe à suivre', () => {
    const root = arbo({
        'Run Me!.bat': RUN_ME,
        'Grand Theft Auto VI/AmericasLauncher.exe': 3000,
        'Grand Theft Auto VI/unins000.exe': 500,
        'Grand Theft Auto VI/game/game_scarlett_master.exe': 2000,
        'Grand Theft Auto VI/_Redist/dxwebsetup.exe': 100,
        'Grand Theft Auto VI/_Redist/QuickSFV.EXE': 100,
        'Grand Theft Auto VI/Optimisation-iGPU/Jouer-iGPU-1080p.ps1': 'x'
    });
    const r = D.detecterExecutables(root);
    assert.strictEqual(r.lancement, path.join(root, 'Grand Theft Auto VI', 'AmericasLauncher.exe'));
    assert.strictEqual(r.suivi, path.join(root, 'Grand Theft Auto VI', 'game', 'game_scarlett_master.exe'));
    assert.strictEqual(r.raison, 'lanceur-connu');
});

test('Run Me!.bat : l\'exe qu\'il lance est choisi', () => {
    const bat = RUN_ME.replace(/AmericasLauncher\.exe/g, 'Jeu.exe');
    const root = arbo({
        'Run Me!.bat': bat,
        'Grand Theft Auto VI/Jeu.exe': 100,
        'Grand Theft Auto VI/Gros-Outil.exe': 9000
    });
    assert.strictEqual(D.exeDepuisBat(path.join(root, 'Run Me!.bat')), path.join(root, 'Grand Theft Auto VI', 'Jeu.exe'));
    const r = D.detecterExecutables(root);
    assert.strictEqual(r.lancement, path.join(root, 'Grand Theft Auto VI', 'Jeu.exe'));
    assert.strictEqual(r.raison, 'bat');
});

test('sinon le plus gros exe, jamais un installateur / désinstalleur / redist / crash reporter', () => {
    const root = arbo({
        'setup.exe': 99999,
        'unins000.exe': 99999,
        'UnityCrashHandler64.exe': 99999,
        'CrashReportClient.exe': 99999,
        'vc_redist.x64.exe': 99999,
        '_CommonRedist/DirectX/DXSETUP.exe': 99999,
        'Game/Binaries/Win64/Game-Win64-Shipping.exe': 5000,
        'Game.exe': 300
    });
    const r = D.detecterExecutables(root);
    assert.strictEqual(r.lancement, path.join(root, 'Game', 'Binaries', 'Win64', 'Game-Win64-Shipping.exe'));
    assert.strictEqual(r.raison, 'plus-gros');
});

test('dossier vide ou absent', () => {
    assert.strictEqual(D.detecterExecutables(arbo({ 'lisez-moi.txt': 'x' })).lancement, '');
    assert.strictEqual(D.detecterExecutables(path.join(os.tmpdir(), 'absent-' + Date.now())).lancement, '');
});

test('exclusions par nom', () => {
    for (const n of ['unins000.exe', 'Setup.exe', 'dxwebsetup.exe', 'QuickSFV.EXE', 'vcredist_x64.exe', 'CrashReportClient.exe', 'UnityCrashHandler64.exe']) {
        assert.ok(D.estExeExclu(n), n);
    }
    for (const n of ['AmericasLauncher.exe', 'game_scarlett_master.exe', 'Crash Bandicoot.exe', 'Hades.exe']) {
        assert.ok(!D.estExeExclu(n), n);
    }
});

test('planifierMiseAJour : un exe choisi à la main et qui existe n\'est jamais remplacé', () => {
    const det = { lancement: 'C:\\G\\AmericasLauncher.exe', suivi: 'C:\\G\\game\\game_scarlett_master.exe' };
    const existe = () => true;
    // choix manuel (pas dans le registre auto) : on garde
    assert.deepStrictEqual(D.planifierMiseAJour({ ruta_ejecutable: 'C:\\G\\Autre.exe', ruta_seguimiento: 'C:\\G\\x.exe' }, det, {}, existe), {});
    // vide : on remplit les deux
    assert.deepStrictEqual(D.planifierMiseAJour({}, det, {}, existe), { ruta_ejecutable: det.lancement, ruta_seguimiento: det.suivi });
    // GTA VI réel : lanceur déjà bon, suivi vide
    assert.deepStrictEqual(D.planifierMiseAJour({ ruta_ejecutable: det.lancement }, det, {}, existe), { ruta_seguimiento: det.suivi });
    // exe disparu : remplacé
    assert.deepStrictEqual(D.planifierMiseAJour({ ruta_ejecutable: 'C:\\G\\vieux.exe' }, det, {}, (p) => p !== 'C:\\G\\vieux.exe'),
        { ruta_ejecutable: det.lancement, ruta_seguimiento: det.suivi });
    // désinstalleur : remplacé même s'il existe
    assert.deepStrictEqual(D.planifierMiseAJour({ ruta_ejecutable: 'C:\\G\\unins000.exe' }, det, {}, existe).ruta_ejecutable, det.lancement);
    // ancien choix automatique : on peut le mettre à jour
    assert.deepStrictEqual(D.planifierMiseAJour({ ruta_ejecutable: 'C:\\G\\ancien.exe' }, det, { lancement: 'C:\\G\\ancien.exe' }, existe).ruta_ejecutable, det.lancement);
    // lancement manuel différent du lanceur détecté : le suivi n'est pas touché
    assert.deepStrictEqual(D.planifierMiseAJour({ ruta_ejecutable: 'C:\\G\\Autre.exe' }, det, {}, existe), {});
});
