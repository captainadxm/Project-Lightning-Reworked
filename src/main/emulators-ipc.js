// [design] Canaux IPC « emuladores:* ».
// Le renderer ne fait aucune supposition : il demande l'état complet, puis agit.
'use strict';

const { ipcMain, dialog, shell, BrowserWindow } = require('electron');
const path = require('path');
const emu = require('./emulators');
const majs = require('./emu-updates');   // [rework]
const covers = require('./emu-covers'); // [rework]
const enCours = new Set();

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

    // [rework] « J'ai déjà cet émulateur » : l'utilisateur désigne l'exécutable, enregistré dans config.json.
    ipcMain.handle('emuladores:elegirExe', async (evento, { id } = {}) => {
        const def = emu.EMULADORES.find((d) => d.id === id);
        if (!def) return { ok: false, error: 'Émulateur inconnu.' };
        const r = await dialog.showOpenDialog(ventana(evento) || undefined, {
            title: `Où se trouve ${def.name} ?`,
            properties: ['openFile'],
            filters: [{ name: 'Programme', extensions: ['exe'] }],
            buttonLabel: 'Utiliser cet exécutable'
        });
        if (r.canceled || !r.filePaths?.length) return { ok: false, cancelado: true };
        const exe = r.filePaths[0];
        if (!/\.exe$/i.test(exe)) return { ok: false, error: 'Choisissez un fichier .exe.' };
        const autreId = emu.idDeExe(exe);
        emu.guardarExeManual(id, exe);
        const detectado = await emu.detectarEmuladores({ forzar: true });
        return { ok: true, ...detectado, ajustes: emu.leerAjustes(), avertissement: autreId && autreId !== id ? autreId : (def.re && !def.re.test(path.basename(exe)) ? 'nom' : null) };
    });

    ipcMain.handle('emuladores:olvidarExe', async (_e, { id } = {}) => {
        emu.guardarExeManual(id, null);
        const detectado = await emu.detectarEmuladores({ forzar: true });
        return { ok: true, ...detectado, ajustes: emu.leerAjustes() };
    });

    // [rework] Mises à jour (releases GitHub officielles).
    ipcMain.handle('emuladores:majVerifier', async () => {
        try {
            const detectado = await emu.detectarEmuladores();
            const etats = await majs.verifier(detectado.emuladores);
            const ajustes = emu.leerAjustes();
            // Mise à jour automatique : uniquement les installations portables déjà gérées par l'application.
            if (ajustes.majAuto) {
                for (const [id, e] of Object.entries(etats)) {
                    if (!e.disponible || !e.portable || !e.geree || enCours.has(id)) continue;
                    const cible = detectado.emuladores.find((x) => x.id === id);
                    enCours.add(id);
                    majs.appliquer(cible).then((r) => { e.disponible = false; e.auto = r.version; })
                        .catch((err) => { e.erreur = err.message; })
                        .finally(() => enCours.delete(id));
                }
            }
            return { ok: true, etats, majAuto: ajustes.majAuto };
        } catch (err) { return { ok: false, error: err.message, etats: {} }; }
    });

    ipcMain.handle('emuladores:majAppliquer', async (_e, { id } = {}) => {
        if (enCours.has(id)) return { ok: false, error: 'Mise à jour déjà en cours.' };
        enCours.add(id);
        try {
            const detectado = await emu.detectarEmuladores();
            const cible = detectado.emuladores.find((x) => x.id === id);
            const r = await majs.appliquer(cible);
            await emu.detectarEmuladores({ forzar: true });
            return r;
        } catch (err) { return { ok: false, error: err.message }; }
        finally { enCours.delete(id); }
    });

    // [rework] Jaquettes : libretro-thumbnails d'abord (main), IGDB ensuite (renderer, via le proxy).
    ipcMain.handle('emuladores:covers', async (_e, { juegos = [] } = {}) => {
        const out = {};
        const liste = (Array.isArray(juegos) ? juegos : []).slice(0, 400);
        let i = 0;
        const travailleur = async () => {
            while (i < liste.length) {
                const j = liste[i++];
                if (!j?.id || !j.name || !j.system) continue;
                out[j.id] = await covers.resoudre({ name: j.name, system: j.system }).catch((err) => ({ url: null, erreur: err.message }));
            }
        };
        await Promise.all([travailleur(), travailleur(), travailleur(), travailleur()]);
        return { ok: true, covers: out, plataformas: covers.PLATAFORMA_IGDB };
    });

    ipcMain.handle('emuladores:coverMemoriser', async (_e, { name, system, url } = {}) => {
        try { return { ok: true, ...(await covers.memoriser({ name, system, url })) }; }
        catch (err) { return { ok: false, error: err.message }; }
    });

    ipcMain.handle('emuladores:guardarMando', (_e, perfil = {}) => {
        try { return emu.guardarMando(perfil); }
        catch (err) { return { ok: false, error: err.message }; }
    });
}

module.exports = { registrarEmuladoresIPC };
