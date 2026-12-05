// [rework] Tests : jaquettes rétro (noms), mises à jour d'émulateurs, détection par historique Windows.
const test = require('node:test');
const assert = require('assert');
const covers = require('./emu-covers');
const majs = require('./emu-updates');
const emu = require('./emulators');

const GC = [
    'Mario Kart - Double Dash!! (Europe) (En,Fr,De,Es,It).png', 'Mario Kart - Double Dash!! (USA).png',
    'Mario Kart - Double Dash!! (USA) (Debug).png', 'Mario Kart - Double Dash!! (Japan).png',
    'Mario Party 5 (Europe) (En,Fr,De,Es,It).png', 'Mario Party 5 (USA).png',
    'Super Mario Sunshine (Europe) (En,Fr,De,Es,It).png', 'Super Mario Sunshine (USA).png',
    'Legend of Zelda, The - The Wind Waker (Europe) (En,Fr,De,Es,It).png'
];

test('titre nettoyé : tags de région/version et suffixes retirés', () => {
    assert.strictEqual(covers.tituloLimpio('Mario Kart - Double Dash!! (Europe).rvz'), 'Mario Kart - Double Dash!!');
    assert.strictEqual(covers.tituloLimpio('Super Mario Sunshine-RVZ'), 'Super Mario Sunshine');
    assert.strictEqual(covers.tituloLimpio('Final_Fantasy_X_(USA)_[!].iso'), 'Final Fantasy X');
});

test('correspondance libretro : région du fichier, sinon Europe, versions debug écartées', () => {
    assert.strictEqual(covers.mejorCoincidencia('Mario Kart - Double Dash!! (Europe)', GC), 'Mario Kart - Double Dash!! (Europe) (En,Fr,De,Es,It).png');
    assert.strictEqual(covers.mejorCoincidencia('Mario Kart - Double Dash!! (USA).iso', GC), 'Mario Kart - Double Dash!! (USA).png');
    assert.strictEqual(covers.mejorCoincidencia('Mario Party 5', GC), 'Mario Party 5 (Europe) (En,Fr,De,Es,It).png');
    assert.strictEqual(covers.mejorCoincidencia('Super Mario Sunshine-RVZ', GC), 'Super Mario Sunshine (Europe) (En,Fr,De,Es,It).png');
    assert.strictEqual(covers.mejorCoincidencia('The Legend of Zelda The Wind Waker', GC), 'Legend of Zelda, The - The Wind Waker (Europe) (En,Fr,De,Es,It).png');
    assert.strictEqual(covers.mejorCoincidencia('Pikmin', GC), null);
    assert.match(covers.urlLibretro('gc', 'Mario Party 5 (USA).png'), /^https:\/\/raw\.githubusercontent\.com\/libretro-thumbnails\/Nintendo_-_GameCube\/master\/Named_Boxarts\/Mario%20Party%205%20\(USA\)\.png$/);
});

test('versions : comparaison et version publiée', () => {
    assert.strictEqual(majs.comparerVersions('2.6.1', 'v2.8.2'), -1);
    assert.strictEqual(majs.comparerVersions('0.0.44-20690', '0.0.44-20690'), 0);
    assert.strictEqual(majs.comparerVersions('latest', '1.0'), null);
    assert.strictEqual(majs.versionDeRelease({ tag_name: 'v.0.21.0' }, {}), '0.21.0');
    assert.strictEqual(majs.versionDeRelease({ tag_name: 'build-07fc5bc0' }, { name: 'rpcs3-v0.0.44-20690-07fc5bc0_win64_msvc.7z' }), '0.0.44-20690');
    const rel = { assets: [{ name: 'pcsx2-v2.8.2-windows-x64-installer.exe', browser_download_url: 'https://github.com/a/b/x' }, { name: 'pcsx2-v2.8.2-windows-x64-Qt.7z', browser_download_url: 'https://github.com/PCSX2/pcsx2/releases/download/v2.8.2/x.7z' }, { name: 'evil-windows-x64-Qt.7z', browser_download_url: 'https://evil.example/x.7z' }] };
    assert.strictEqual(majs.choisirAsset(rel, majs.DEPOTS.pcsx2.asset).name, 'pcsx2-v2.8.2-windows-x64-Qt.7z');
});

test('état de mise à jour : marqueur, version, date', () => {
    assert.deepStrictEqual(majs.etatMaj({ marqueur: { tag: 'v1', assetMaj: 'a' } }, { tag: 'v1', assetMaj: 'a' }), { disponible: false, certitude: 'marqueur' });
    assert.strictEqual(majs.etatMaj({ marqueur: { tag: 'v1' } }, { tag: 'v2' }).disponible, true);
    assert.deepStrictEqual(majs.etatMaj({ version: '2.6.0' }, { version: '2.8.2' }), { disponible: true, certitude: 'version' });
    const vieux = Date.parse('2026-01-01');
    assert.deepStrictEqual(majs.etatMaj({ mtime: vieux }, { publie: '2026-11-26T01:40:51Z' }), { disponible: true, certitude: 'date' });
    assert.deepStrictEqual(majs.etatMaj({}, {}), { disponible: false, certitude: 'inconnue' });
});

test('copie de mise à jour : configs, sauvegardes, BIOS et firmwares jamais touchés', () => {
    assert.strictEqual(majs.copiable('pcsx2-qt.exe', true), true);
    assert.strictEqual(majs.copiable('resources\\shaders\\a.glsl', true), true);
    assert.strictEqual(majs.copiable('inis\\PCSX2.ini', false), false);
    assert.strictEqual(majs.copiable('memcards\\Mcd001.ps2', false), false);
    assert.strictEqual(majs.copiable('dev_hdd0\\game\\x', false), false);
    assert.strictEqual(majs.copiable('settings.ini', true), false);
    assert.strictEqual(majs.copiable('settings.ini', false), true);
    assert.strictEqual(majs.copiable('..\\evil.exe', false), false);
    assert.strictEqual(majs.estPortable({ dir: 'C:\\Program Files\\PCSX2', source: 'dossier' }), false);
    assert.strictEqual(majs.estPortable({ dir: 'D:\\Emus\\PCSX2', source: 'registre' }), false);
    assert.strictEqual(majs.estPortable({ dir: 'D:\\Emus\\PCSX2', source: 'historique' }), true);
});

test('détection : historique Windows (reg query) et noms d’exécutables', () => {
    const sortie = [
        'HKEY_CURRENT_USER\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell\\MuiCache',
        '    D:\\Emus\\Dolphin-x64\\Dolphin.exe.FriendlyAppName    REG_SZ    Dolphin',
        '    C:\\Users\\a\\Downloads\\pcsx2-v2.2.0\\pcsx2-qt.exe.ApplicationCompany    REG_SZ    PCSX2',
        '    C:\\Users\\a\\Downloads\\Cemu\\Cemu.exe    REG_BINARY    534143500100',
        '    LangID    REG_BINARY    0904'
    ].join('\r\n');
    assert.deepStrictEqual(emu._internals.exesDeRegQuery(sortie), [
        'D:\\Emus\\Dolphin-x64\\Dolphin.exe', 'C:\\Users\\a\\Downloads\\pcsx2-v2.2.0\\pcsx2-qt.exe', 'C:\\Users\\a\\Downloads\\Cemu\\Cemu.exe'
    ]);
    const ids = ['pcsx2-qtx64-avx2.exe', 'Dolphin.exe', 'DolphinWX.exe', 'Cemu.exe', 'Ryujinx.exe', 'shadPS4.exe', 'yuzu.exe', 'citra-qt.exe', 'xenia_canary.exe', 'pcsx2-updater.exe', 'DolphinTool.exe'].map(emu.idDeExe);
    assert.deepStrictEqual(ids, ['pcsx2', 'dolphin', 'dolphin', 'cemu', 'ryujinx', 'shadps4', 'yuzu', 'citra', 'xenia', null, null]);
});
