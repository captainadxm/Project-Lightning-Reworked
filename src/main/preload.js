const { contextBridge, ipcRenderer, webUtils } = eval('require')('electron');

const fromGameShortcut = process.argv.includes('--from-game-shortcut=true');
const launchGameIdArg = process.argv.find((arg) => arg.startsWith('--launch-game-id='));
const launchGameId = launchGameIdArg ? launchGameIdArg.split('=')[1] : null;

contextBridge.exposeInMainWorld('api', {
    ejecutar: (...args) => ipcRenderer.send('accion-sistema', ...args),
    ejecutarAsync: (canal, ...args) => ipcRenderer.invoke(canal, ...args),
    on: (canal, callback) => {
        if (typeof callback !== 'function') return;
        const handler = (_event, data) => callback(data);
        ipcRenderer.on(canal, handler);
        return () => ipcRenderer.removeListener(canal, handler);
    }
});

contextBridge.exposeInMainWorld('appLaunchContext', {
    fromGameShortcut,
    launchGameId
});

// Chemin réel d'un fichier déposé (glisser-déposer). `file.path` a été retiré des
// versions récentes d'Electron : webUtils.getPathForFile est la voie officielle.
contextBridge.exposeInMainWorld('appFiles', {
    ruta: (file) => {
        try {
            if (webUtils && typeof webUtils.getPathForFile === 'function') {
                return webUtils.getPathForFile(file) || null;
            }
        } catch { /* file non issu d'un drop */ }
        return file?.path || null;
    }
});

contextBridge.exposeInMainWorld('nodeFs', {
    existsSync: (p) => ipcRenderer.sendSync('fs-exists-sync', p),
    mkdirSync: (p, opts) => ipcRenderer.sendSync('fs-mkdir-sync', p, opts),
    readdirSync: (p) => ipcRenderer.sendSync('fs-readdir-sync', p),
    readFileSync: (p, enc) => ipcRenderer.sendSync('fs-readfile-sync', p, enc),
    statSync: (p) => ipcRenderer.sendSync('fs-stat-sync', p)
});

contextBridge.exposeInMainWorld('nodePath', {
    join: (...parts) => ipcRenderer.sendSync('path-join', ...parts),
    parse: (p) => ipcRenderer.sendSync('path-parse', p),
    basename: (p) => ipcRenderer.sendSync('path-basename', p),
    extname: (p) => ipcRenderer.sendSync('path-extname', p)
});

//─────────────────────────────────────────────────────────────
//Auto-Update System Bridge (contextBridge secure)
//─────────────────────────────────────────────────────────────
contextBridge.exposeInMainWorld('appConfig', {
    getVersion: () => ipcRenderer.sendSync('get-app-version'),
    instalarActualizacion: (data) => ipcRenderer.send('descargar-e-instalar', data)
});
