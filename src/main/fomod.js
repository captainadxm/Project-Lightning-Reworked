// [design] Installateurs FOMOD — module pur (aucune dépendance Electron), testé par fomod.test.js.
// • Lit fomod/ModuleConfig.xml (+ info.xml) : étapes, groupes, plugins, images, drapeaux,
//   types dynamiques (dependencyType), fichiers requis, installations conditionnelles, priorités.
// • Évalue une sélection : étapes visibles, types des plugins, drapeaux, fichiers à installer.
// Sélection = { indexÉtape: { indexGroupe: [indexPlugin, …] } }.
'use strict';

// ───────────────────────── Décodage ─────────────────────────
// Beaucoup de ModuleConfig.xml sont en UTF-16 (avec ou sans BOM).
function decodificarXml(buf) {
    if (typeof buf === 'string') return buf.replace(/^﻿/, '');
    if (!buf || !buf.length) return '';
    if (buf[0] === 0xFF && buf[1] === 0xFE) return buf.toString('utf16le', 2);
    if (buf[0] === 0xFE && buf[1] === 0xFF) {
        const b = Buffer.from(buf.subarray(2));
        for (let i = 0; i + 1 < b.length; i += 2) { const t = b[i]; b[i] = b[i + 1]; b[i + 1] = t; }
        return b.toString('utf16le');
    }
    if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return buf.toString('utf8', 3);
    // Sans BOM : beaucoup d'octets nuls aux positions impaires = UTF-16 LE.
    let nulos = 0;
    const n = Math.min(buf.length, 400);
    for (let i = 1; i < n; i += 2) if (buf[i] === 0) nulos++;
    if (nulos > n / 4) return buf.toString('utf16le');
    return buf.toString('utf8');
}

// ───────────────────────── XML minimal ─────────────────────────
const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function entidades(s) {
    return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
        if (e[0] === '#') {
            const cp = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
            try { return String.fromCodePoint(cp); } catch { return m; }
        }
        return ENTIDADES[e.toLowerCase()] ?? m;
    });
}
// Analyseur tolérant : balises, attributs, texte, CDATA, commentaires.
function parseXml(texto) {
    const raiz = { nombre: '#root', atributos: {}, hijos: [], texto: '' };
    const pila = [raiz];
    const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|<\/\s*([\w:.-]+)\s*>|<\s*([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
    let m;
    const src = String(texto || '');
    while ((m = re.exec(src))) {
        if (m[1] !== undefined) { pila[pila.length - 1].texto += m[1]; continue; }
        if (m[2]) {
            const nombre = m[2].toLowerCase();
            for (let i = pila.length - 1; i > 0; i--) {
                if (pila[i].nombre.toLowerCase() === nombre) { pila.length = i; break; }
            }
            continue;
        }
        if (m[3]) {
            const nodo = { nombre: m[3], atributos: {}, hijos: [], texto: '' };
            const reAttr = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
            let a;
            while ((a = reAttr.exec(m[4] || ''))) nodo.atributos[a[1]] = entidades(a[2] !== undefined ? a[2] : a[3]);
            pila[pila.length - 1].hijos.push(nodo);
            if (!m[5]) pila.push(nodo);
            continue;
        }
        if (m[6]) pila[pila.length - 1].texto += entidades(m[6]);
    }
    return raiz;
}
function hijo(nodo, nombre) {
    if (!nodo) return null;
    const n = String(nombre).toLowerCase();
    return (nodo.hijos || []).find((h) => h.nombre.toLowerCase() === n) || null;
}
function hijos(nodo, nombre) {
    if (!nodo) return [];
    const n = String(nombre).toLowerCase();
    return (nodo.hijos || []).filter((h) => h.nombre.toLowerCase() === n);
}
// Texte lisible : espaces repliés, retours à la ligne conservés.
function textoDe(nodo) {
    return String(nodo?.texto || '')
        .replace(/\r\n?/g, '\n')
        .split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
const attr = (nodo, n) => {
    if (!nodo) return undefined;
    const k = Object.keys(nodo.atributos || {}).find((x) => x.toLowerCase() === n.toLowerCase());
    return k === undefined ? undefined : nodo.atributos[k];
};
const verdadero = (v) => /^(true|1|yes)$/i.test(String(v || '').trim());

// ───────────────────────── Lecture ─────────────────────────
// <file>/<folder> : destination absente = même chemin que la source ; vide = racine du mod.
function entradas(nodo) {
    const out = [];
    const conts = [];
    const f = hijo(nodo, 'files');
    if (f) conts.push(f);
    if ((nodo?.hijos || []).some((h) => /^(file|folder)$/i.test(h.nombre))) conts.push(nodo);
    for (const cont of conts) for (const x of cont.hijos || []) {
        const n = x.nombre.toLowerCase();
        if (n !== 'file' && n !== 'folder') continue;
        const source = String(attr(x, 'source') || '').trim();
        if (!source) continue;
        const dest = attr(x, 'destination');
        const e = { source, destination: dest === undefined ? source : String(dest).trim(), carpeta: n === 'folder' };
        const prio = parseInt(attr(x, 'priority'), 10);
        if (Number.isFinite(prio) && prio !== 0) e.prioridad = prio;
        if (verdadero(attr(x, 'alwaysInstall'))) e.siempre = true;
        if (verdadero(attr(x, 'installIfUsable'))) e.siUsable = true;
        out.push(e);
    }
    return out;
}

// Condition composite : { op: 'And'|'Or', hijos: [ {flag, valor} | {fichero, estado} | {siempre} | condition ] }
function condicion(nodo) {
    if (!nodo) return null;
    const op = /^or$/i.test(String(attr(nodo, 'operator') || '')) ? 'Or' : 'And';
    const out = { op, hijos: [] };
    for (const h of nodo.hijos || []) {
        const n = h.nombre.toLowerCase();
        if (n === 'flagdependency') out.hijos.push({ flag: String(attr(h, 'flag') || ''), valor: String(attr(h, 'value') ?? '') });
        else if (n === 'filedependency') out.hijos.push({ fichero: String(attr(h, 'file') || ''), estado: String(attr(h, 'state') || 'Active') });
        else if (n === 'dependencies') out.hijos.push(condicion(h));
        else if (/dependency$/.test(n)) out.hijos.push({ siempre: true });   // jeu, FOMM, script extender : non vérifiables ici
    }
    return out;
}

// Ordre : Explicit (ou absent) = ordre du fichier ; Ascending / Descending = alphabétique.
function ordenar(lista, nodo, clave) {
    const o = String(attr(nodo, 'order') || '').toLowerCase();
    if (o !== 'ascending' && o !== 'descending') return lista;
    const s = [...lista].sort((a, b) => String(a[clave]).localeCompare(String(b[clave]), undefined, { numeric: true, sensitivity: 'base' }));
    return o === 'descending' ? s.reverse() : s;
}

const TIPOS = ['Required', 'Optional', 'Recommended', 'NotUsable', 'CouldBeUsable'];
const tipoValido = (t) => TIPOS.find((x) => x.toLowerCase() === String(t || '').toLowerCase()) || 'Optional';

function leerPlugin(pn) {
    const td = hijo(pn, 'typeDescriptor');
    const tipoNode = td && hijo(td, 'type');
    const depNode = td && hijo(td, 'dependencyType');
    let tipoDinamico = null;
    if (depNode) {
        tipoDinamico = {
            defecto: tipoValido(attr(hijo(depNode, 'defaultType'), 'name')),
            patrones: hijos(hijo(depNode, 'patterns'), 'pattern').map((p) => ({
                cond: condicion(hijo(p, 'dependencies')),
                tipo: tipoValido(attr(hijo(p, 'type'), 'name'))
            }))
        };
    }
    const flags = hijos(hijo(pn, 'conditionFlags'), 'flag').map((f) => ({ nombre: String(attr(f, 'name') || ''), valor: String(f.texto || '').trim() }));
    const p = {
        nombre: String(attr(pn, 'name') || ''),
        descripcion: textoDe(hijo(pn, 'description')),
        imagen: String(attr(hijo(pn, 'image'), 'path') || ''),
        tipo: tipoNode ? tipoValido(attr(tipoNode, 'name')) : (tipoDinamico ? '' : ''),
        ficheros: entradas(pn)
    };
    if (tipoDinamico) p.tipoDinamico = tipoDinamico;
    if (flags.length) p.flags = flags;
    return p;
}

function analizar(xml, infoXml) {
    const raiz = parseXml(decodificarXml(xml));
    const config = hijo(raiz, 'config') || raiz;
    const required = entradas(hijo(config, 'requiredInstallFiles'));
    const steps = [];
    const stepsNode = hijo(config, 'installSteps');
    if (stepsNode) {
        const lista = hijos(stepsNode, 'installStep').map((sn) => {
            const step = { nombre: String(attr(sn, 'name') || ''), grupos: [] };
            const vis = hijo(sn, 'visible');
            if (vis) step.visible = condicion(vis);
            const gn = hijo(sn, 'optionalFileGroups');
            const grupos = hijos(gn, 'group').map((g) => {
                const pn = hijo(g, 'plugins');
                return {
                    nombre: String(attr(g, 'name') || ''),
                    tipo: String(attr(g, 'type') || 'SelectAny'),
                    plugins: ordenar(hijos(pn, 'plugin').map(leerPlugin), pn, 'nombre')
                };
            });
            step.grupos = ordenar(grupos, gn, 'nombre');
            return step;
        });
        steps.push(...ordenar(lista, stepsNode, 'nombre'));
    }
    const condicionales = hijos(hijo(hijo(config, 'conditionalFileInstalls'), 'patterns'), 'pattern').map((p) => ({
        cond: condicion(hijo(p, 'dependencies')),
        ficheros: entradas(p)
    }));
    const out = { moduleName: textoDe(hijo(config, 'moduleName')), required, steps };
    const img = attr(hijo(config, 'moduleImage'), 'path');
    if (img) out.imagen = String(img);
    if (condicionales.length) out.condicionales = condicionales;
    const deps = hijo(config, 'moduleDependencies');
    if (deps) out.dependencias = condicion(deps);
    if (infoXml) {
        const info = analizarInfo(infoXml);
        if (info) out.info = info;
    }
    return out;
}

// info.xml : nom, auteur, version, site, description.
function analizarInfo(xml) {
    const raiz = parseXml(decodificarXml(xml));
    const f = hijo(raiz, 'fomod');
    if (!f) return null;
    const v = (n) => textoDe(hijo(f, n));
    const info = { nombre: v('Name'), autor: v('Author'), version: v('Version'), web: v('Website'), descripcion: v('Description') };
    return Object.values(info).some(Boolean) ? info : null;
}

// ───────────────────────── Évaluation ─────────────────────────
function evaluar(cond, flags = {}, ctx = {}) {
    if (!cond || !cond.hijos?.length) return true;
    const test = (h) => {
        if (h.hijos) return evaluar(h, flags, ctx);
        if (h.siempre) return true;
        if (h.flag !== undefined) return String(flags[h.flag] ?? '') === String(h.valor ?? '');
        if (h.fichero !== undefined) {
            const st = String(ctx.estadoFichero?.(h.fichero) || 'Missing').toLowerCase();
            return st === String(h.estado || 'Active').toLowerCase();
        }
        return true;
    };
    return cond.op === 'Or' ? cond.hijos.some(test) : cond.hijos.every(test);
}

function tipoPlugin(p, flags = {}, ctx = {}) {
    if (p?.tipoDinamico) {
        for (const pat of p.tipoDinamico.patrones || []) if (evaluar(pat.cond, flags, ctx)) return pat.tipo;
        return p.tipoDinamico.defecto || 'Optional';
    }
    return tipoValido(p?.tipo);
}

const UNO = /^(SelectExactlyOne|SelectOne)$/i;
const COMO_MAX_UNO = /^SelectAtMostOne$/i;
const AL_MENOS_UNO = /^SelectAtLeastOne$/i;
const TODOS = /^SelectAll$/i;
const esUnico = (tipo) => UNO.test(tipo) || COMO_MAX_UNO.test(tipo);

// Applique les règles du groupe : obligatoires ajoutés, inutilisables retirés, cardinalité respectée.
function normalizarGrupo(grupo, sel, tipos) {
    const n = grupo.plugins?.length || 0;
    const usable = (i) => tipos[i] !== 'NotUsable';
    let s = [...new Set((sel || []).map(Number))].filter((i) => Number.isInteger(i) && i >= 0 && i < n && usable(i));
    const tipo = String(grupo.tipo || 'SelectAny');
    if (TODOS.test(tipo)) return [...Array(n).keys()].filter(usable);
    for (let i = 0; i < n; i++) if (tipos[i] === 'Required' && !s.includes(i)) s.push(i);
    s.sort((a, b) => a - b);
    if (esUnico(tipo) && s.length > 1) {
        const req = s.find((i) => tipos[i] === 'Required');
        s = [req !== undefined ? req : s[s.length - 1]];
    }
    if ((UNO.test(tipo) || AL_MENOS_UNO.test(tipo)) && !s.length) {
        const rec = [...Array(n).keys()].find((i) => tipos[i] === 'Recommended');
        const prim = rec !== undefined ? rec : [...Array(n).keys()].find(usable);
        if (prim !== undefined) s = [prim];
    }
    return s;
}

function errorGrupo(grupo, sel) {
    const tipo = String(grupo.tipo || 'SelectAny');
    const k = (sel || []).length;
    if (UNO.test(tipo) && k !== 1) return 'exactementUn';
    if (AL_MENOS_UNO.test(tipo) && k < 1) return 'auMoinsUn';
    if (COMO_MAX_UNO.test(tipo) && k > 1) return 'auPlusUn';
    return null;
}

// Parcourt les étapes dans l'ordre : visibilité, types et drapeaux dépendent des étapes précédentes.
// Sans sélection pour un groupe, les plugins Required / Recommended sont pré-cochés.
function evaluarTodo(fomod, seleccion = {}, ctx = {}) {
    const flags = {};
    const sel = {};
    const visibles = [];
    const tipos = [];
    const errores = {};
    (fomod?.steps || []).forEach((step, si) => {
        const vis = evaluar(step.visible, flags, ctx);
        visibles.push(vis);
        sel[si] = {};
        tipos[si] = [];
        (step.grupos || []).forEach((g, gi) => {
            const t = (g.plugins || []).map((p) => tipoPlugin(p, flags, ctx));
            tipos[si][gi] = t;
            const dada = seleccion?.[si]?.[gi];
            const base = Array.isArray(dada) ? dada : t.map((x, i) => (x === 'Required' || x === 'Recommended' ? i : -1)).filter((i) => i >= 0);
            sel[si][gi] = normalizarGrupo(g, base, t);
            if (vis) {
                const err = errorGrupo(g, sel[si][gi]);
                if (err) errores[`${si}:${gi}`] = err;
            }
        });
        if (!vis) return;
        // Les drapeaux d'une étape s'appliquent une fois tous ses groupes lus.
        (step.grupos || []).forEach((g, gi) => {
            for (const pi of sel[si][gi]) for (const f of g.plugins[pi]?.flags || []) flags[f.nombre] = f.valor;
        });
    });
    const dependenciasOk = evaluar(fomod?.dependencias, flags, ctx);
    return { seleccion: sel, visibles, tipos, flags, errores, dependenciasOk };
}

// Liste ordonnée des fichiers à copier (priorité croissante : la plus haute écrase en dernier).
function resolver(fomod, seleccion = {}, ctx = {}) {
    const ev = evaluarTodo(fomod, seleccion, ctx);
    const out = [];
    let orden = 0;
    const add = (e) => out.push({ ...e, _o: orden++ });
    for (const e of fomod?.required || []) add(e);
    (fomod?.steps || []).forEach((step, si) => {
        if (!ev.visibles[si]) return;
        (step.grupos || []).forEach((g, gi) => {
            const elegidos = new Set(ev.seleccion[si][gi]);
            (g.plugins || []).forEach((p, pi) => {
                const usable = ev.tipos[si][gi][pi] !== 'NotUsable';
                for (const e of p.ficheros || []) {
                    if (elegidos.has(pi) || e.siempre || (e.siUsable && usable)) add(e);
                }
            });
        });
    });
    for (const c of fomod?.condicionales || []) {
        if (evaluar(c.cond, ev.flags, ctx)) for (const e of c.ficheros || []) add(e);
    }
    out.sort((a, b) => (a.prioridad || 0) - (b.prioridad || 0) || a._o - b._o);
    return { ficheros: out.map(({ _o, ...e }) => e), flags: ev.flags, evaluacion: ev };
}

// Chemin de destination d'une entrée (relatif au mod) ; null = contenu du dossier à la racine.
function destinoDe(e) {
    let d = String(e.destination ?? '').replace(/\\/g, '/');
    if (!d) return e.carpeta ? '' : String(e.source).replace(/\\/g, '/').split('/').pop();
    if (!e.carpeta && /\/$/.test(d)) d += String(e.source).replace(/\\/g, '/').split('/').pop();
    return d.replace(/\/+$/, '');
}

module.exports = {
    decodificarXml, parseXml, analizar, analizarInfo, evaluar, tipoPlugin,
    normalizarGrupo, errorGrupo, evaluarTodo, resolver, destinoDe, TIPOS
};
