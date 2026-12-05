// Options de lancement par jeu (« -fullscreen -dx12 »…), quelle que soit l'origine du jeu :
// jeux natifs Project Lightning, Steam, Epic Games, GOG, jeux ajoutés à la main.
// Stockage : userData/launch-options.json (fichier à part ; biblioteca.db n'est jamais touché).
// Sans option enregistrée, aucun lancement ne change : la fonction est donc active par défaut.
// Les arguments sont passés en tableau à spawn(), jamais à un shell : pas d'injection de commande possible.
'use strict';

const { ipcMain, app } = require('electron');
const fs = require('fs');
const path = require('path');

const MAX_LEN = 1024;
const FILE = () => path.join(app.getPath('userData'), 'launch-options.json');
let datos = null;

function cargar() {
    if (datos) return datos;
    try {
        const d = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
        datos = { version: 1, opciones: (d && typeof d.opciones === 'object' && d.opciones) || {} };
    } catch {
        datos = { version: 1, opciones: {} };
    }
    return datos;
}

function guardar() {
    const file = FILE();
    fs.writeFileSync(file + '.tmp', JSON.stringify(datos, null, 1), 'utf8');
    fs.renameSync(file + '.tmp', file);
}

/** Découpe une ligne d'options comme le fait Windows : espaces, et guillemets pour regrouper. */
function separarArgumentos(texto) {
    const out = [];
    let cur = '';
    let enComillas = false;
    let tiene = false;
    for (const ch of String(texto || '')) {
        if (ch === '"') { enComillas = !enComillas; tiene = true; continue; }
        if (!enComillas && /\s/.test(ch)) {
            if (tiene) { out.push(cur); cur = ''; tiene = false; }
            continue;
        }
        cur += ch;
        tiene = true;
    }
    if (tiene) out.push(cur);
    return out;
}

function getTexto(clave) {
    return String(cargar().opciones[String(clave)] || '');
}

/** Tableau d'arguments à ajouter au lancement de ce jeu (vide si aucune option). */
function getArgumentos(clave) {
    return separarArgumentos(getTexto(clave));
}

function setTexto(clave, texto) {
    const k = String(clave || '').trim();
    if (!k) throw new Error('Jeu inconnu');
    const v = String(texto || '').replace(/[\r\n\t]+/g, ' ').trim();
    if (v.length > MAX_LEN) throw new Error(`Options trop longues (${MAX_LEN} caractères au plus)`);
    cargar();
    if (v) datos.opciones[k] = v;
    else delete datos.opciones[k];
    guardar();
    return v;
}

/** Clé d'un jeu natif de la bibliothèque (table juegos). Les jeux importés utilisent leur clé « store:id ». */
const claveNativo = (id) => `lightning:${id}`;

function registrarOpcionesLanzamientoIPC() {
    ipcMain.handle('lanzamiento:get', async (_e, clave) => getTexto(clave));
    ipcMain.handle('lanzamiento:set', async (_e, { clave, texto } = {}) => setTexto(clave, texto));
}

module.exports = { registrarOpcionesLanzamientoIPC, getArgumentos, getTexto, setTexto, separarArgumentos, claveNativo };
