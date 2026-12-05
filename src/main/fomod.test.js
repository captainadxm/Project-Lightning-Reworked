// Tests du module FOMOD (pur) : node --test main/fomod.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fomod = require('./fomod');

const XML = `<?xml version="1.0" encoding="UTF-16"?>
<!-- commentaire -->
<config xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <moduleName>Super Mod &amp; Co</moduleName>
  <moduleImage path="fomod\\images\\logo.png" />
  <moduleDependencies operator="And">
    <fileDependency file="Skyrim.esm" state="Active" />
  </moduleDependencies>
  <requiredInstallFiles>
    <folder source="00 Core" destination="" />
    <file source="readme.txt" />
  </requiredInstallFiles>
  <installSteps order="Explicit">
    <installStep name="Choix">
      <optionalFileGroups order="Explicit">
        <group name="Textures" type="SelectExactlyOne">
          <plugins order="Explicit">
            <plugin name="2K">
              <description>Textures
                haute définition</description>
              <image path="fomod/2k.jpg" />
              <conditionFlags><flag name="res">2k</flag></conditionFlags>
              <files><folder source="10 2K" destination="textures" priority="1" /></files>
              <typeDescriptor><type name="Recommended" /></typeDescriptor>
            </plugin>
            <plugin name="1K">
              <description>Légères</description>
              <conditionFlags><flag name="res">1k</flag></conditionFlags>
              <files><folder source="11 1K" destination="textures" /></files>
              <typeDescriptor><type name="Optional" /></typeDescriptor>
            </plugin>
          </plugins>
        </group>
        <group name="Extras" type="SelectAny">
          <plugins order="Ascending">
            <plugin name="Zeta">
              <description>Z</description>
              <files><file source="z.esp" destination="z.esp" /></files>
              <typeDescriptor><type name="Optional" /></typeDescriptor>
            </plugin>
            <plugin name="Alpha">
              <description>Toujours</description>
              <files><file source="a.esp" destination="a.esp" /></files>
              <typeDescriptor><type name="Required" /></typeDescriptor>
            </plugin>
            <plugin name="Cassé">
              <description>Jamais</description>
              <files><file source="never.esp" destination="never.esp" alwaysInstall="false" /></files>
              <typeDescriptor><type name="NotUsable" /></typeDescriptor>
            </plugin>
          </plugins>
        </group>
      </optionalFileGroups>
    </installStep>
    <installStep name="Patchs 2K">
      <visible><flagDependency flag="res" value="2k" /></visible>
      <optionalFileGroups>
        <group name="Patch" type="SelectAtMostOne">
          <plugins>
            <plugin name="Patch A">
              <description>A</description>
              <conditionFlags><flag name="patch">A</flag></conditionFlags>
              <files><file source="pa.esp" destination="pa.esp" /></files>
              <typeDescriptor>
                <dependencyType>
                  <defaultType name="Optional" />
                  <patterns>
                    <pattern>
                      <dependencies operator="And"><fileDependency file="Dawnguard.esm" state="Active" /></dependencies>
                      <type name="Recommended" />
                    </pattern>
                  </patterns>
                </dependencyType>
              </typeDescriptor>
            </plugin>
            <plugin name="Patch B">
              <description>B</description>
              <files><file source="pb.esp" destination="pb.esp" /></files>
              <typeDescriptor><type name="Optional" /></typeDescriptor>
            </plugin>
          </plugins>
        </group>
        <group name="Tout" type="SelectAll">
          <plugins>
            <plugin name="Base"><description/><files><file source="base.ini" destination="ini/base.ini" /></files><typeDescriptor><type name="Optional" /></typeDescriptor></plugin>
          </plugins>
        </group>
      </optionalFileGroups>
    </installStep>
  </installSteps>
  <conditionalFileInstalls>
    <patterns>
      <pattern>
        <dependencies operator="Or">
          <flagDependency flag="patch" value="A" />
          <flagDependency flag="res" value="1k" />
        </dependencies>
        <files><file source="cond/extra.esp" destination="extra.esp" priority="5" /></files>
      </pattern>
    </patterns>
  </conditionalFileInstalls>
</config>`;

const INFO = `<fomod><Name>Super Mod</Name><Author>Moi</Author><Version MachineVersion="1.2">1.2.0</Version><Website>https://example.com</Website></fomod>`;

test('analizar : en-tête, image, dépendances, fichiers requis', () => {
    const f = fomod.analizar(XML, INFO);
    assert.strictEqual(f.moduleName, 'Super Mod & Co');
    assert.strictEqual(f.imagen, 'fomod\\images\\logo.png');
    assert.deepStrictEqual(f.required[0], { source: '00 Core', destination: '', carpeta: true });
    // destination absente = même chemin que la source
    assert.deepStrictEqual(f.required[1], { source: 'readme.txt', destination: 'readme.txt', carpeta: false });
    assert.strictEqual(f.info.version, '1.2.0');
    assert.strictEqual(f.info.autor, 'Moi');
    assert.strictEqual(f.steps.length, 2);
});

test('analizar : plugins, ordre, drapeaux, types dynamiques, priorité', () => {
    const f = fomod.analizar(XML);
    const [tex, extras] = f.steps[0].grupos;
    assert.strictEqual(tex.tipo, 'SelectExactlyOne');
    assert.strictEqual(tex.plugins[0].descripcion, 'Textures\nhaute définition');
    assert.strictEqual(tex.plugins[0].imagen, 'fomod/2k.jpg');
    assert.deepStrictEqual(tex.plugins[0].flags, [{ nombre: 'res', valor: '2k' }]);
    assert.strictEqual(tex.plugins[0].ficheros[0].prioridad, 1);
    assert.deepStrictEqual(extras.plugins.map((p) => p.nombre), ['Alpha', 'Cassé', 'Zeta'], 'order="Ascending"');
    const pa = f.steps[1].grupos[0].plugins[0];
    assert.strictEqual(pa.tipoDinamico.defecto, 'Optional');
    assert.strictEqual(pa.tipoDinamico.patrones[0].tipo, 'Recommended');
    assert.ok(f.steps[1].visible);
    assert.strictEqual(f.condicionales.length, 1);
});

test('decodificarXml : UTF-16 LE avec BOM et UTF-8 avec BOM', () => {
    const s = '<config><moduleName>Été</moduleName></config>';
    const le = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(s, 'utf16le')]);
    assert.strictEqual(fomod.analizar(le).moduleName, 'Été');
    const be = Buffer.from(s, 'utf16le');
    for (let i = 0; i + 1 < be.length; i += 2) { const t = be[i]; be[i] = be[i + 1]; be[i + 1] = t; }
    assert.strictEqual(fomod.analizar(Buffer.concat([Buffer.from([0xFE, 0xFF]), be])).moduleName, 'Été');
    const u8 = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(s, 'utf8')]);
    assert.strictEqual(fomod.analizar(u8).moduleName, 'Été');
    assert.strictEqual(fomod.analizar(Buffer.from(s, 'utf16le')).moduleName, 'Été', 'UTF-16 sans BOM');
});

test('evaluarTodo : pré-sélection, obligatoires, inutilisables, visibilité par drapeau', () => {
    const f = fomod.analizar(XML);
    const ev = fomod.evaluarTodo(f, {});
    assert.deepStrictEqual(ev.seleccion[0][0], [0], 'Recommended pré-coché');
    assert.deepStrictEqual(ev.seleccion[0][1], [0], 'Required coché (Alpha), NotUsable exclu');
    assert.strictEqual(ev.flags.res, '2k');
    assert.deepStrictEqual(ev.visibles, [true, true]);
    assert.deepStrictEqual(ev.seleccion[1][1], [0], 'SelectAll');
    // L'utilisateur choisit 1K : l'étape « Patchs 2K » disparaît.
    const ev2 = fomod.evaluarTodo(f, { 0: { 0: [1], 1: [1, 1] } });
    assert.deepStrictEqual(ev2.seleccion[0][1], [0], 'NotUsable retiré, Required réinséré');
    assert.deepStrictEqual(ev2.visibles, [true, false]);
    assert.deepStrictEqual(ev2.errores, {});
});

test('evaluarTodo : SelectExactlyOne garde un seul choix, SelectAtMostOne accepte zéro', () => {
    const f = fomod.analizar(XML);
    const ev = fomod.evaluarTodo(f, { 0: { 0: [0, 1] }, 1: { 0: [] } });
    assert.strictEqual(ev.seleccion[0][0].length, 1);
    assert.deepStrictEqual(ev.seleccion[1][0], []);
    assert.strictEqual(fomod.errorGrupo({ tipo: 'SelectExactlyOne' }, []), 'exactementUn');
    assert.strictEqual(fomod.errorGrupo({ tipo: 'SelectAtLeastOne' }, []), 'auMoinsUn');
    assert.strictEqual(fomod.errorGrupo({ tipo: 'SelectAtMostOne' }, [0, 1]), 'auPlusUn');
    assert.strictEqual(fomod.errorGrupo({ tipo: 'SelectAny' }, []), null);
});

test('tipoPlugin : dependencyType suit l’état des fichiers du jeu', () => {
    const f = fomod.analizar(XML);
    const pa = f.steps[1].grupos[0].plugins[0];
    assert.strictEqual(fomod.tipoPlugin(pa, {}, {}), 'Optional');
    const ctx = { estadoFichero: (n) => (/dawnguard\.esm/i.test(n) ? 'Active' : 'Missing') };
    assert.strictEqual(fomod.tipoPlugin(pa, {}, ctx), 'Recommended');
    assert.strictEqual(fomod.evaluarTodo(f, {}, ctx).dependenciasOk, false, 'Skyrim.esm absent');
    const ctx2 = { estadoFichero: () => 'Active' };
    assert.strictEqual(fomod.evaluarTodo(f, {}, ctx2).dependenciasOk, true);
    // Recommended dynamique → pré-coché, drapeau « patch » posé.
    assert.deepStrictEqual(fomod.evaluarTodo(f, {}, ctx2).seleccion[1][0], [0]);
});

test('resolver : fichiers requis + choix + conditionnels, triés par priorité', () => {
    const f = fomod.analizar(XML);
    const ctx = { estadoFichero: () => 'Active' };   // Patch A recommandé → flag patch=A
    const r = fomod.resolver(f, {}, ctx);
    const src = r.ficheros.map((e) => e.source);
    assert.deepStrictEqual(src, ['00 Core', 'readme.txt', 'a.esp', 'pa.esp', 'base.ini', '10 2K', 'cond/extra.esp']);
    assert.ok(!src.includes('never.esp'));
    // 1K : étape 2 masquée, conditionnel par res=1k
    const r2 = fomod.resolver(f, { 0: { 0: [1] } });
    assert.deepStrictEqual(r2.ficheros.map((e) => e.source), ['00 Core', 'readme.txt', '11 1K', 'a.esp', 'cond/extra.esp']);
    // Aucun drapeau correspondant : pas de conditionnel
    const r3 = fomod.resolver(f, { 0: { 0: [0] }, 1: { 0: [1] } });
    assert.ok(!r3.ficheros.some((e) => e.source === 'cond/extra.esp'));
});

test('destinoDe : racine, dossier explicite, destination finissant par /', () => {
    assert.strictEqual(fomod.destinoDe({ source: 'a/b.esp', destination: '', carpeta: false }), 'b.esp');
    assert.strictEqual(fomod.destinoDe({ source: 'core', destination: '', carpeta: true }), '');
    assert.strictEqual(fomod.destinoDe({ source: 'a\\b.esp', destination: 'Data\\', carpeta: false }), 'Data/b.esp');
    assert.strictEqual(fomod.destinoDe({ source: 'x', destination: 'textures/', carpeta: true }), 'textures');
});
