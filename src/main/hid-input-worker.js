const { parentPort } = require('worker_threads');
const HID = require('node-hid');

let device = null;
let devicePath = null;
let lastInputAt = 0;
let reportedConnectionState = null;
let retryTimer = null;
let stopped = false;
let lastMonitorError = '';

function closeDevice() {
    if (!device) return;
    const currentDevice = device;
    device = null;
    devicePath = null;
    lastInputAt = 0;
    currentDevice.removeAllListeners();
    try {
        currentDevice.close();
    } catch (error) {
        parentPort.postMessage({ type: 'warning', message: `No se pudo cerrar el mando HID: ${error.message}` });
    }
}

function scheduleReconnect() {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => {
        retryTimer = null;
        connectDevice();
    }, 3000);
}

function publishConnectionStatus(connected, detail = '') {
    if (reportedConnectionState === connected) return;
    reportedConnectionState = connected;
    if (connected) {
        parentPort.postMessage({ type: 'connected', name: detail });
    } else {
        parentPort.postMessage({ type: 'disconnected', message: detail });
    }
}

function checkDeviceConnection() {
    if (stopped || !device || !devicePath) return;

    try {
        const stillPresent = HID.devices().some(candidate => candidate.path === devicePath);
        lastMonitorError = '';
        const inputTimedOut = Date.now() - lastInputAt > 3000;
        if (stillPresent && !inputTimedOut) return;

        const reason = stillPresent
            ? 'El mando ha dejado de enviar reportes de entrada.'
            : 'El mando ya no aparece conectado al sistema.';
        publishConnectionStatus(false, reason);
        closeDevice();
        scheduleReconnect();
    } catch (error) {
        const message = String(error?.message || error);
        if (message !== lastMonitorError) {
            lastMonitorError = message;
            parentPort.postMessage({ type: 'warning', message: `No se pudo comprobar la conexión del mando HID: ${message}` });
        }
    }
}

function connectDevice() {
    if (stopped || device) return;

    try {
        const sonyController = HID.devices().find(
            candidate => candidate.vendorId === 1356 && candidate.usagePage !== 65280
        );
        if (!sonyController) {
            scheduleReconnect();
            return;
        }

        device = new HID.HID(sonyController.path);
        devicePath = sonyController.path;
        lastInputAt = Date.now();
        device.on('data', data => {
            lastInputAt = Date.now();
            publishConnectionStatus(true, sonyController.product || '');
            parentPort.postMessage({ type: 'input', data: Array.from(data), productId: sonyController.productId });
        });
        device.on('error', error => {
            publishConnectionStatus(false, error.message);
            closeDevice();
            scheduleReconnect();
        });
    } catch (error) {
        publishConnectionStatus(false, error.message);
        closeDevice();
        scheduleReconnect();
    }
}

parentPort.on('message', message => {
    if (message?.type !== 'stop') return;
    stopped = true;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    clearInterval(deviceMonitor);
    closeDevice();
});

const deviceMonitor = setInterval(checkDeviceConnection, 1500);
connectDevice();
