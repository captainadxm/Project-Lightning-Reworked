// Tests des ajouts « Mods » : déploiement sûr (sauvegardes, manifeste), priorités, navigateur Nexus.
// node --test main/mods-plus.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-modsplus-'));
const electronStub = {
    ipcMain: { handle() {} },
    app: { getPath: () => tmpUserData, getVersion: () => '5.0.0-test' },
    net: { request: () => { throw new Error('net non disponible en test'); } },
    dialog: {}, shell: {},
    safeStorage: { isEncryptionAvailable: () => false },
    BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null }
};
const loadOrig = Module._load;
Module._load = function (request) {
    if (request === 'electron') return electronStub;
    return loadOrig.apply(this, arguments);
};
const mods = require('./mods-manager');
const nav = require('./nexus-browser');

const leer = (p) => fsp.readFile(p, 'utf8');
async function escribir(p, txt) { await fsp.mkdir(path.dirname(p), { recursive: true }); await fsp.writeFile(p, txt); }

async function prepararJuego(dominio) {
    const juego = path.join(tmpUserData, 'juego-' + dominio);
    const staging = (id) => path.join(tmpUserData, 'mods', dominio, 'staging', id);
    await escribir(path.join(juego, 'Data', 'orig.txt'), 'ORIGINAL');
    await escribir(path.join(staging('a'), 'orig.txt'), 'MOD-A');
    await escribir(path.join(staging('a'), 'a.esp'), 'A');
    await escribir(path.join(staging('b'), 'orig.txt'), 'MOD-B');
    const e = await mods._estado(dominio);
    e.carpetaJuego = juego;
    e.subcarpeta = 'Data';
    e.mods = [
        { id: 'a', nombre: 'A', activo: true, ficheros: ['orig.txt', 'a.esp'] },
        { id: 'b', nombre: 'B', activo: true, ficheros: ['orig.txt'] }
    ];
    return { e, juego, data: path.join(juego, 'Data') };
}

test('desplegar : priorité (dernier gagne), original sauvegardé puis restauré', async () => {
    const { data } = await prepararJuego('jeuun');
    const r = await mods.desplegar('jeuun');
    assert.strictEqual(await leer(path.join(data, 'orig.txt')), 'MOD-B');
    assert.strictEqual(r.respaldados, 1);
    // Sauvegarde relative au dossier du jeu : respaldo/Data/orig.txt
    assert.strictEqual(await leer(path.join(tmpUserData, 'mods', 'jeuun', 'respaldo', 'Data', 'orig.txt')), 'ORIGINAL');
    const v = await mods.verificarDespliegue('jeuun');
    assert.ok(v.sain, JSON.stringify(v));
    await mods.retirarTodo('jeuun');
    assert.strictEqual(await leer(path.join(data, 'orig.txt')), 'ORIGINAL');
    assert.ok(!fs.existsSync(path.join(data, 'a.esp')));
});

test('desplegar : redéploiement incrémental, sauvegarde faite une seule fois', async () => {
    const { e, data } = await prepararJuego('jeudeux');
    await mods.desplegar('jeudeux');
    const r2 = await mods.desplegar('jeudeux');
    assert.strictEqual(r2.copiados, 0, 'rien à recopier');
    assert.strictEqual(r2.conservados, 2);
    assert.strictEqual(r2.respaldados, 1);
    // B désactivé : A reprend orig.txt, l'original reste sauvegardé.
    e.mods[1].activo = false;
    await mods.desplegar('jeudeux');
    assert.strictEqual(await leer(path.join(data, 'orig.txt')), 'MOD-A');
    // A désactivé aussi : l'original revient.
    e.mods[0].activo = false;
    await mods.desplegar('jeudeux');
    assert.strictEqual(await leer(path.join(data, 'orig.txt')), 'ORIGINAL');
    assert.ok(!fs.existsSync(path.join(data, 'a.esp')));
});

test('retirar : un fichier modifié depuis le déploiement n’est jamais supprimé', async () => {
    const { data } = await prepararJuego('jeutrois');
    await mods.desplegar('jeutrois');
    // Le jeu (ou un autre outil) réécrit a.esp : ce n'est plus notre fichier.
    await fsp.rm(path.join(data, 'a.esp'));
    await fsp.writeFile(path.join(data, 'a.esp'), 'ECRIT PAR LE JEU');
    const v = await mods.verificarDespliegue('jeutrois');
    assert.deepStrictEqual(v.modifies, ['a.esp']);
    const r = await mods.retirarTodo('jeutrois');
    assert.strictEqual(await leer(path.join(data, 'a.esp')), 'ECRIT PAR LE JEU');
    assert.ok(r.avisos.some((a) => a.includes('a.esp')));
    assert.strictEqual(await leer(path.join(data, 'orig.txt')), 'ORIGINAL');
});

test('conflictosGrupos / resumenConflictos / priorizar', () => {
    const e = { mods: [
        { id: 'a', nombre: 'A', activo: true, ficheros: ['x', 'y', 'z'] },
        { id: 'b', nombre: 'B', activo: true, ficheros: ['x', 'y'] },
        { id: 'c', nombre: 'C', activo: true, ficheros: ['z'] }
    ] };
    const g = mods.conflictosGrupos(e);
    assert.strictEqual(g.length, 2);
    assert.deepStrictEqual(g[0], { gana: { id: 'b', nombre: 'B', pos: 1 }, pierde: { id: 'a', nombre: 'A', pos: 0 }, ficheros: ['x', 'y'] });
    assert.deepStrictEqual(mods.resumenConflictos(e), { b: { gana: 2, pierde: 0 }, a: { gana: 0, pierde: 3 }, c: { gana: 1, pierde: 0 } });
    assert.strictEqual(mods.priorizar(e, 'a', 'b'), true);
    assert.deepStrictEqual(e.mods.map((m) => m.id), ['b', 'a', 'c']);
    assert.strictEqual(mods.priorizar(e, 'a', 'b'), false, 'déjà prioritaire');
});

test('versionDistinta', () => {
    assert.strictEqual(mods.versionDistinta('1.2.0', 'v1.2'), false);
    assert.strictEqual(mods.versionDistinta('1.3', '1.2'), true);
    assert.strictEqual(mods.versionDistinta('1.3', ''), false);
});

test('nexus-browser : hôtes autorisés', () => {
    assert.ok(nav.hostPermitido('https://www.nexusmods.com/skyrimspecialedition/mods/12604'));
    assert.ok(nav.hostPermitido('https://users.nexusmods.com/auth/sign_in'));
    assert.ok(nav.hostPermitido('https://cf-files.nexus-cdn.com/x.7z'));
    assert.ok(nav.hostPermitido('https://supporter-files.nexus-cdn.com/x.7z'));
    assert.ok(!nav.hostPermitido('http://www.nexusmods.com/'), 'https seulement');
    assert.ok(!nav.hostPermitido('https://evil-nexusmods.com/'));
    assert.ok(!nav.hostPermitido('https://nexusmods.com.evil.io/'));
    assert.ok(!nav.hostPermitido('https://accounts.google.com/'));
    assert.ok(!nav.hostPermitido('javascript:alert(1)'));
});

test('nexus-browser : URL de page et nom de fichier CDN', () => {
    assert.deepStrictEqual(nav.analizarUrlNexus('https://www.nexusmods.com/skyrimspecialedition/mods/12604?tab=files&file_id=35407'),
        { dominio: 'skyrimspecialedition', modId: '12604', fileId: '35407' });
    assert.deepStrictEqual(nav.analizarUrlNexus('https://www.nexusmods.com/games/stardewvalley/mods/2400'),
        { dominio: 'stardewvalley', modId: '2400', fileId: null });
    assert.strictEqual(nav.analizarUrlNexus('https://www.google.com/a/mods/1'), null);
    assert.deepStrictEqual(nav.analizarNombreArchivo('SkyUI_5_2_SE-12604-5-2SE.7z'), { nombre: 'SkyUI 5 2 SE', modId: '12604', version: '5.2SE', ts: null });
    assert.deepStrictEqual(nav.analizarNombreArchivo('Simplified Chinese Patch-12604-1-1-1774365242.zip'),
        { nombre: 'Simplified Chinese Patch', modId: '12604', version: '1.1', ts: 1774365242 });
    // Le modId connu lève l'ambiguïté d'un nom contenant « -2- ».
    assert.strictEqual(nav.analizarNombreArchivo('Mod-2-Fix-12604-1-0-1700000000 (1).zip', '12604').version, '1.0');
    assert.strictEqual(nav.analizarNombreArchivo('readme.txt'), null);
    const files = [{ fileId: 1, uri: 'A-1-1-0.zip' }, { fileId: 2, uri: 'A-1-2-0.zip' }];
    assert.strictEqual(nav.emparejarArchivo(files, 'A-1-2-0 (1).zip').fileId, 2);
    assert.strictEqual(nav.emparejarArchivo(files, 'x.zip', 1).fileId, 1);
});

test.after(() => { try { fs.rmSync(tmpUserData, { recursive: true, force: true }); } catch {} });
