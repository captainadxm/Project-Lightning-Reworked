// Tests du gestionnaire de mods (fonctions pures et système de fichiers).
// Electron n'est pas disponible sous `node --test` : on le remplace par un stub.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-mods-test-'));
const electronStub = {
    ipcMain: { handle() {} },
    app: {
        getPath: () => tmpUserData,
        getVersion: () => '5.0.0-test',
        setAsDefaultProtocolClient: () => true,
        removeAsDefaultProtocolClient: () => true
    },
    net: { request: () => { throw new Error('net non disponible en test'); } },
    dialog: {},
    shell: {},
    safeStorage: { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() },
    BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null }
};
const loadOrig = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronStub;
    return loadOrig.apply(this, arguments);
};

const mods = require('./mods-manager');

// ───────────────────────── nxm ─────────────────────────
test('analizarNxm : décompose un lien nxm complet', () => {
    const n = mods.analizarNxm('nxm://skyrimspecialedition/mods/12604/files/42861?key=abc123&expires=1700000000&user_id=42');
    assert.deepStrictEqual(n, {
        dominio: 'skyrimspecialedition', modId: '12604', fileId: '42861',
        key: 'abc123', expires: '1700000000', userId: '42'
    });
});

test('analizarNxm : rejette un lien invalide', () => {
    assert.strictEqual(mods.analizarNxm('https://www.nexusmods.com/skyrimspecialedition/mods/1'), null);
    assert.strictEqual(mods.analizarNxm('nxm://bad'), null);
    assert.strictEqual(mods.analizarNxm(''), null);
});

// ───────────────────────── Conflits ─────────────────────────
test('conflictos : le dernier mod actif gagne, les inactifs sont ignorés', () => {
    const e = {
        mods: [
            { id: 'a', nombre: 'A', activo: true, ficheros: ['Data/x.esp', 'Data/y.esp'] },
            { id: 'b', nombre: 'B', activo: true, ficheros: ['data/X.ESP'] },
            { id: 'c', nombre: 'C', activo: false, ficheros: ['Data/x.esp'] }
        ]
    };
    const c = mods.conflictos(e);
    assert.strictEqual(c.length, 1);
    assert.strictEqual(c[0].archivo, 'Data/x.esp');
    assert.strictEqual(c[0].gana.id, 'b');
    assert.deepStrictEqual(c[0].perdedores.map((m) => m.id), ['a']);
});

test('conflictos : aucun conflit quand chaque fichier est unique', () => {
    const e = { mods: [
        { id: 'a', nombre: 'A', activo: true, ficheros: ['a.txt'] },
        { id: 'b', nombre: 'B', activo: true, ficheros: ['b.txt'] }
    ] };
    assert.deepStrictEqual(mods.conflictos(e), []);
});

// ───────────────────────── FOMOD ─────────────────────────
test('analizarFomodXml : lit moduleName, fichiers requis et étapes', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
    <config>
      <moduleName>Mon Mod</moduleName>
      <requiredInstallFiles>
        <folder source="Core" destination="" />
        <file source="readme.txt" destination="docs/readme.txt" />
      </requiredInstallFiles>
      <installSteps>
        <installStep name="Style">
          <optionalFileGroups>
            <group name="Couleur" type="SelectExactlyOne">
              <plugins>
                <plugin name="Rouge">
                  <description>Version rouge</description>
                  <files><file source="Rouge/tex.dds" destination="textures/tex.dds" /></files>
                  <typeDescriptor><type name="Optional" /></typeDescriptor>
                </plugin>
                <plugin name="Bleu">
                  <description><![CDATA[Version <bleue>]]></description>
                  <files><folder source="Bleu" destination="textures" /></files>
                </plugin>
              </plugins>
            </group>
          </optionalFileGroups>
        </installStep>
      </installSteps>
    </config>`;
    const f = mods.analizarFomodXml(xml);
    assert.strictEqual(f.moduleName, 'Mon Mod');
    assert.strictEqual(f.required.length, 2);
    assert.deepStrictEqual(f.required[0], { source: 'Core', destination: '', carpeta: true });
    assert.strictEqual(f.steps.length, 1);
    assert.strictEqual(f.steps[0].nombre, 'Style');
    const g = f.steps[0].grupos[0];
    assert.strictEqual(g.nombre, 'Couleur');
    assert.strictEqual(g.tipo, 'SelectExactlyOne');
    assert.strictEqual(g.plugins.length, 2);
    assert.strictEqual(g.plugins[0].nombre, 'Rouge');
    assert.strictEqual(g.plugins[0].descripcion, 'Version rouge');
    assert.strictEqual(g.plugins[0].ficheros[0].source, 'Rouge/tex.dds');
    assert.strictEqual(g.plugins[1].descripcion, 'Version <bleue>');
    assert.strictEqual(g.plugins[1].ficheros[0].carpeta, true);
});

// ───────────────────────── normalizarRaiz ─────────────────────────
test('normalizarRaiz : retire une enveloppe unique « NomDuMod/ »', async () => {
    const staging = await fsp.mkdtemp(path.join(os.tmpdir(), 'pl-stage-'));
    await fsp.mkdir(path.join(staging, 'MonMod'));
    await fsp.writeFile(path.join(staging, 'MonMod', 'mod.esp'), 'x');
    await fsp.writeFile(path.join(staging, 'MonMod', 'lisezmoi.txt'), 'x');
    await mods.normalizarRaiz(staging, { subcarpeta: 'Data' });
    assert.ok(fs.existsSync(path.join(staging, 'mod.esp')));
    assert.ok(!fs.existsSync(path.join(staging, 'MonMod')));
    await fsp.rm(staging, { recursive: true, force: true });
});

test('normalizarRaiz : retire « Data/ » quand la cible est déjà Data (Bethesda)', async () => {
    const staging = await fsp.mkdtemp(path.join(os.tmpdir(), 'pl-stage-'));
    await fsp.mkdir(path.join(staging, 'Data'));
    await fsp.writeFile(path.join(staging, 'Data', 'mod.esp'), 'x');
    await mods.normalizarRaiz(staging, { subcarpeta: 'Data' });
    assert.ok(fs.existsSync(path.join(staging, 'mod.esp')));
    await fsp.rm(staging, { recursive: true, force: true });
});

test('normalizarRaiz : garde « Data/ » quand la cible est la racine (Cyberpunk/BG3)', async () => {
    const staging = await fsp.mkdtemp(path.join(os.tmpdir(), 'pl-stage-'));
    await fsp.mkdir(path.join(staging, 'Data'));
    await fsp.writeFile(path.join(staging, 'Data', 'mod.esp'), 'x');
    await mods.normalizarRaiz(staging, { subcarpeta: '' });
    assert.ok(fs.existsSync(path.join(staging, 'Data', 'mod.esp')));
    await fsp.rm(staging, { recursive: true, force: true });
});

test('normalizarRaiz : ne remanie pas la racine quand un FOMOD est présent', async () => {
    const staging = await fsp.mkdtemp(path.join(os.tmpdir(), 'pl-stage-'));
    await fsp.mkdir(path.join(staging, 'fomod'));
    await fsp.writeFile(path.join(staging, 'fomod', 'ModuleConfig.xml'), '<config/>');
    await fsp.mkdir(path.join(staging, 'Main Files'));
    await fsp.writeFile(path.join(staging, 'Main Files', 'mod.esp'), 'x');
    await mods.normalizarRaiz(staging, { subcarpeta: 'Data' });
    // Les sources décrites par ModuleConfig.xml restent à leur place.
    assert.ok(fs.existsSync(path.join(staging, 'Main Files', 'mod.esp')));
    assert.ok(fs.existsSync(path.join(staging, 'fomod', 'ModuleConfig.xml')));
    await fsp.rm(staging, { recursive: true, force: true });
});

// ───────────────────────── Ordre des plugins ─────────────────────────
function pluginBuffer(masters = []) {
    const subs = [];
    for (const m of masters) {
        const data = Buffer.from(m + '\0', 'latin1');
        const head = Buffer.alloc(6);
        head.write('MAST', 0, 'latin1');
        head.writeUInt16LE(data.length, 4);
        subs.push(head, data);
    }
    return Buffer.concat([Buffer.from('TES4', 'latin1'), Buffer.alloc(20), ...subs]);
}

test('ordenarPlugins : place les masters avant leurs dépendants', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'pl-plug-'));
    const write = async (name, masters) => {
        const p = path.join(dir, name);
        await fsp.writeFile(p, pluginBuffer(masters));
        return { nombre: name, ruta: p };
    };
    const mod = await write('Mod.esp', ['Skyrim.esm', 'Update.esm']);
    const update = await write('Update.esm', ['Skyrim.esm']);
    const skyrim = await write('Skyrim.esm', []);
    const orden = await mods.ordenarPlugins([mod, update, skyrim]);
    assert.deepStrictEqual(orden, ['Skyrim.esm', 'Update.esm', 'Mod.esp']);
    await fsp.rm(dir, { recursive: true, force: true });
});

test('ordenarPlugins : conserve un ordre stable sans masters', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'pl-plug-'));
    const mk = async (name) => {
        const p = path.join(dir, name);
        await fsp.writeFile(p, pluginBuffer([]));
        return { nombre: name, ruta: p };
    };
    const a = await mk('B.esp'), b = await mk('A.esp'), c = await mk('C.esp');
    assert.deepStrictEqual(await mods.ordenarPlugins([a, b, c]), ['B.esp', 'A.esp', 'C.esp']);
    await fsp.rm(dir, { recursive: true, force: true });
});

// ───────────────────────── Application FOMOD ─────────────────────────
test('aplicarFomodEnSitio : copie le contenu requis et les options choisies', async () => {
    const staging = await fsp.mkdtemp(path.join(os.tmpdir(), 'pl-fomod-'));
    await fsp.mkdir(path.join(staging, 'fomod'));
    await fsp.writeFile(path.join(staging, 'fomod', 'ModuleConfig.xml'), '<config/>');
    await fsp.mkdir(path.join(staging, 'Core'));
    await fsp.writeFile(path.join(staging, 'Core', 'a.txt'), 'core');
    await fsp.mkdir(path.join(staging, 'Rouge'));
    await fsp.writeFile(path.join(staging, 'Rouge', 'tex.dds'), 'rouge');
    await fsp.mkdir(path.join(staging, 'Bleu'));
    await fsp.writeFile(path.join(staging, 'Bleu', 'tex.dds'), 'bleu');

    const fomod = {
        moduleName: 'Test',
        required: [{ source: 'Core', destination: '', carpeta: true }],
        steps: [{ nombre: 'Style', grupos: [{ nombre: 'Couleur', tipo: 'SelectExactlyOne', plugins: [
            { nombre: 'Rouge', ficheros: [{ source: 'Rouge/tex.dds', destination: 'textures/tex.dds', carpeta: false }] },
            { nombre: 'Bleu', ficheros: [{ source: 'Bleu/tex.dds', destination: 'textures/tex.dds', carpeta: false }] }
        ] }] }]
    };
    await mods.aplicarFomodEnSitio(staging, fomod, { 0: { 0: [0] } });

    assert.ok(fs.existsSync(path.join(staging, 'a.txt')), 'fichier requis à la racine');
    assert.strictEqual(await fsp.readFile(path.join(staging, 'textures', 'tex.dds'), 'utf8'), 'rouge');
    assert.ok(!fs.existsSync(path.join(staging, 'fomod')), 'dossier fomod supprimé');
    assert.ok(!fs.existsSync(path.join(staging, 'Rouge')), 'sources supprimées');
    assert.ok(!fs.existsSync(path.join(staging, 'Bleu')), 'option non choisie supprimée');
    await fsp.rm(staging, { recursive: true, force: true });
});

test.after(() => {
    try { fs.rmSync(tmpUserData, { recursive: true, force: true }); } catch {}
});
