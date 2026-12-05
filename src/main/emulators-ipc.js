// [design] Canaux IPC « emuladores:* ».
// Le renderer ne fait aucune supposition : il demande l'état complet, puis agit.
'use strict';

const { ipcMain, dialog, shell, BrowserWindow } = require('electron');
const path = require('path');
const emu = require('./emulators');

function ventana(evento) {
    try { return BrowserWindow.fromWebContents(evento.sender) || BrowserWindow.getFocusedWindow(); } catch { return null; }
}

function registrarEmuladoresIPC() {
    ipcMain.handle('emuladores:detectar', async (_e, { forzar = false } = {}) => {
        try {
            const detectado = await emu.detectarEmuladores({ forzar: !!forzar });
            return { ok: true, ...detectado, ajustes: emu.leerAjustes() };
        } catch (err) {
            return { ok: false, error: err.message, emuladores: [], resumen: { total: 0, instalados: 0, sistemas: [] } };
        }
    });

    ipcMain.handle('emuladores:ajustes', () => ({ ok: true, ...emu.leerAjustes() }));

    ipcMain.handle('emuladores:setAjustes', (_e, patch = {}) => {
        try { return { ok: true, ...emu.setAjustes(patch) }; }
        catch (err) { return { ok: false, error: err.message }; }
    });

    ipcMain.handle('emuladores:addRuta', async (evento) => {
        const win = ventana(evento);
        const r = await dialog.showOpenDialog(win || undefined, {
            title: 'Choisir un dossier de jeux rétro',
            properties: ['openDirectory'],
            buttonLabel: 'Ajouter ce dossier'
        });
        if (r.canceled || !r.filePaths?.length) return { ok: false, cancelado: true };
        const actuales = emu.leerAjustes().rutas.map((p) => p.toLowerCase());
        const nuevas = r.filePaths.filter((p) => !actuales.includes(p.toLowerCase()));
        const ajustes = emu.setAjustes({ rutas: [...emu.leerAjustes().rutas, ...nuevas] });
        return { ok: true, ...ajustes };
    });

    ipcMain.handle('emuladores:quitarRuta', (_e, { ruta } = {}) => {
        if (!ruta) return { ok: false, error: 'Dossier manquant.' };
        const restantes = emu.leerAjustes().rutas.filter((p) => p.toLowerCase() !== String(ruta).toLowerCase());
        return { ok: true, ...emu.setAjustes({ rutas: restantes }) };
    });

    ipcMain.handle('emuladores:roms', async (_e, { forzar = false } = {}) => {
        try { return { ok: true, ...(await emu.listarRoms({ forzar: !!forzar })) }; }
        catch (err) { return { ok: false, error: err.message, juegos: [], sistemas: [] }; }
    });

    ipcMain.handle('emuladores:lanzar', async (_e, payload = {}) => {
        try { return await emu.lanzar(payload); }
        catch (err) { return { ok: false, error: err.message }; }
    });

    ipcMain.handle('emuladores:abrirCarpeta', async (_e, { ruta, emuladorId } = {}) => {
        let destino = ruta || null;
        if (!destino && emuladorId) {
            const detectado = await emu.detectarEmuladores();
            const e = detectado.emuladores.find((x) => x.id === emuladorId);
            destino = e?.dir || e?.configDir || null;
        }
        if (!destino) return { ok: false, error: 'Aucun dossier à ouvrir.' };
        const err = await shell.openPath(destino);
        return err ? { ok: false, error: err } : { ok: true };
    });

    ipcMain.handle('emuladores:abrirWeb', async (_e, { url } = {}) => {
        const limpia = String(url || '');
        if (!/^https:\/\//i.test(limpia)) return { ok: false, error: 'Lien invalide.' };
        await shell.openExternal(limpia);
        return { ok: true };
    });

    ipcMain.handle('emuladores:guardarMando', (_e, perfil = {}) => {
        try { return emu.guardarMando(perfil); }
        catch (err) { return { ok: false, error: err.message }; }
    });
}

module.exports = { registrarEmuladoresIPC };
