// Outil asar du design (utilisé par reapply-design.ps1). Ne modifie jamais l'asar d'origine.
//   node tools/asar-tool.js extract  <app.asar> <dossier>
//   node tools/asar-tool.js pack     <dossier> <sortie.asar> <asar-de-référence>
//   node tools/asar-tool.js unpacked <app.asar>
// « pack » reproduit exactement l'ensemble des fichiers « unpacked » de l'asar de référence
// (modules natifs .node et leurs paquets) et vérifie le résultat ; il échoue sinon.
'use strict';
const path = require('path');
const fs = require('fs');
const asar = require('./node_modules/@electron/asar');

function walkHeader(node, prefix, out) {
    for (const [name, entry] of Object.entries(node.files || {})) {
        const p = prefix ? `${prefix}/${name}` : name;
        if (entry.files) walkHeader(entry, p, out);
        else out.push({ path: p, unpacked: Boolean(entry.unpacked) });
    }
    return out;
}

function listFiles(asarPath) {
    return walkHeader(asar.getRawHeader(asarPath).header, '', []);
}

function packageRoot(p) {
    const parts = p.split('/');
    const i = parts.lastIndexOf('node_modules');
    if (i === -1) return null;
    const take = parts[i + 1]?.startsWith('@') ? i + 3 : i + 2;
    return parts.slice(0, take).join('/');
}

async function main() {
    const [cmd, a, b, c] = process.argv.slice(2);
    if (cmd === 'extract') {
        asar.extractAll(path.resolve(a), path.resolve(b));
        console.log(JSON.stringify({ ok: true, fichiers: listFiles(path.resolve(a)).length }));
        return;
    }
    if (cmd === 'unpacked') {
        console.log(JSON.stringify(listFiles(path.resolve(a)).filter((f) => f.unpacked).map((f) => f.path)));
        return;
    }
    if (cmd === 'pack') {
        const src = path.resolve(a), out = path.resolve(b), ref = path.resolve(c);
        const refFiles = listFiles(ref);
        const refUnpacked = new Set(refFiles.filter((f) => f.unpacked).map((f) => f.path));
        // Dossiers de paquets entièrement « unpacked » dans la référence.
        const roots = new Set();
        for (const p of refUnpacked) { const r = packageRoot(p); if (r) roots.add(r); }
        const rootList = [...roots].filter((r) => refFiles.filter((f) => f.path.startsWith(r + '/')).every((f) => f.unpacked));
        const loose = [...refUnpacked].filter((p) => !rootList.some((r) => p.startsWith(r + '/')));
        const opts = {};
        if (rootList.length) opts.unpackDir = rootList.length === 1 ? rootList[0] : `{${rootList.join(',')}}`;
        if (loose.length) opts.unpack = loose.length === 1 ? loose[0] : `{${loose.join(',')}}`;
        await asar.createPackageWithOptions(src, out, opts);
        const newUnpacked = new Set(listFiles(out).filter((f) => f.unpacked).map((f) => f.path));
        const manque = [...refUnpacked].filter((p) => !newUnpacked.has(p) && fs.existsSync(path.join(src, p)));
        const enTrop = [...newUnpacked].filter((p) => !refUnpacked.has(p));
        const ok = manque.length === 0 && enTrop.length === 0;
        console.log(JSON.stringify({ ok, fichiers: listFiles(out).length, unpacked_reference: refUnpacked.size, unpacked_nouveau: newUnpacked.size, paquets_natifs: rootList.length, manque: manque.slice(0, 10), en_trop: enTrop.slice(0, 10) }));
        if (!ok) process.exit(3);
        return;
    }
    console.error('commande inconnue'); process.exit(2);
}
main().catch((e) => { console.error(e?.stack || e); process.exit(1); });
