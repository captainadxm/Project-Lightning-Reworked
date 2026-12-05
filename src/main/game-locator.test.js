// Tests de game-locator.js — uniquement les parties pures (pas d'appel PowerShell).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');
const loc = require('./game-locator');

function carpetaTemporal(nombre) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-loc-'));
    if (nombre) fs.writeFileSync(path.join(dir, nombre), 'MZ');
    return dir;
}

test('fusionar : une même installation n’apparaît qu’une fois', () => {
    const dir = carpetaTemporal('game.exe');
    const r = loc.fusionar({
        steam: [{ nombre: 'Steam Name', carpeta: dir, appId: '1' }],
        otros: [{ nombre: 'Autre nom', carpeta: dir }]
    });
    assert.equal(r.length, 1);
});

test('fusionar : la source la plus fiable gagne (Steam > registre)', () => {
    const dir = carpetaTemporal('game.exe');
    const r = loc.fusionar({
        steam: [{ nombre: 'Steam Name', carpeta: dir, appId: '1' }],
        otros: [{ nombre: 'Registre', carpeta: dir }]
    });
    assert.equal(r[0].fuente, 'steam');
    assert.equal(r[0].nombre, 'Steam Name');
});

test('fusionar : la casse et la barre finale ne créent pas de doublon', () => {
    const dir = carpetaTemporal('game.exe');
    const r = loc.fusionar({
        steam: [{ nombre: 'A', carpeta: dir }],
        epic: [{ nombre: 'A', carpeta: dir.toUpperCase() }]
    });
    assert.equal(r.length, 1);
});

test('fusionar : un dossier inexistant est écarté', () => {
    const r = loc.fusionar({ steam: [{ nombre: 'Fantôme', carpeta: 'Z:\\nope\\jeu' }] });
    assert.equal(r.length, 0);
});

test('fusionar : les redistribuables et outils ne sont pas des jeux', () => {
    const dir = carpetaTemporal('tool.exe');
    const r = loc.fusionar({
        steam: [{ nombre: 'Steamworks Common Redistributables', carpeta: dir }],
        otros: [{ nombre: 'Git', carpeta: dir }]
    });
    assert.equal(r.length, 0);
});

test('pareceJuego : vrai avec un .exe à la racine, faux sinon', () => {
    assert.equal(loc.pareceJuego(carpetaTemporal('game.exe')), true);
    const vacia = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-loc-'));
    assert.equal(loc.pareceJuego(vacia), false);
});

test('extraerExe : prend le plus gros exécutable, ignore les désinstalleurs', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-loc-'));
    fs.writeFileSync(path.join(dir, 'unins000.exe'), 'x');
    fs.writeFileSync(path.join(dir, 'Game.exe'), 'x'.repeat(200));
    fs.writeFileSync(path.join(dir, 'crashpad_handler.exe'), 'x');
    const exe = loc.extraerExe(dir);
    assert.equal(path.basename(exe), 'Game.exe');
});

test('buscarPorCarpeta : retrouve le jeu par dossier ou par sous-dossier', () => {
    const lista = [{ nombre: 'A', carpeta: 'D:\\Games\\A' }];
    assert.equal(loc.buscarPorCarpeta(lista, 'D:\\Games\\A').nombre, 'A');
    assert.equal(loc.buscarPorCarpeta(lista, 'D:\\Games\\A\\Binaries').nombre, 'A');
    assert.equal(loc.buscarPorCarpeta(lista, 'D:\\Games\\B'), null);
});
