'use strict';

// [rework] Optimisation automatique par PC pour les jeux lancés par Americas Launcher.
// Lit le matériel (hw-info.js + mémoire vidéo dans le registre), classe le PC (optimisation-core.js) et pose les
// réglages dans %LOCALAPPDATA%\AmericasLauncher\config.json. Ce que l'app a posé est noté dans
// userData/optimisation.json : une ré-application (démarrage de l'app, après une mise à jour de l'app ou du lanceur,
// avant chaque lancement, après une installation) ne re-pose une clé que si elle vaut encore notre valeur ou a disparu.

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { app } = require('electron');
const core = require('./optimisation-core');

const FICHIER = () => path.join(app.getPath('userData'), 'optimisation.json');
const CONFIG_AL = () => path.join(process.env.LOCALAPPDATA || path.join(require('os').homedir(), 'AppData', 'Local'), 'AmericasLauncher', 'config.json');

let profilCache = null;

function journal(l) { try { console.log(`[optimisation] ${l}`); } catch { /*ignore*/ } }

function lireEtat() {
    try { const e = JSON.parse(fs.readFileSync(FICHIER(), 'utf8')); return e && typeof e === 'object' ? e : {}; } catch { return {}; }
}
function sauverEtat(e) {
    try { fs.writeFileSync(FICHIER(), JSON.stringify(e, null, 2), 'utf8'); } catch (err) { journal(`écriture impossible : ${err?.message || err}`); }
}
function actif(etat = lireEtat()) { return etat.actif !== false; }

function memoireVideo() {
    if (process.platform !== 'win32') return Promise.resolve({});
    const cmd = "Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | ForEach-Object { \"$($_.DriverDesc)|$($_.'HardwareInformation.qwMemorySize')\" }";
    return new Promise((res) => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 8000 }, (err, out) => {
            const vram = {};
            if (!err) {
                for (const l of String(out || '').split(/\r?\n/)) {
                    const [nom, octets] = l.split('|');
                    const n = Number(octets);
                    if (nom && n > 0) vram[nom.trim().toLowerCase()] = Math.round((n / 1024 ** 3) * 10) / 10;
                }
            }
            res(vram);
        });
    });
}

async function profilPC() {
    if (profilCache) return profilCache;
    const hw = require('./hw-info');
    const info = await hw.hwInfo();
    const vram = await memoireVideo();
    // même correction que hw-info : « AMD Radeon Graphics » d'un Ryzen 7000/9000 de bureau = 2 unités de calcul
    const igpuMinimo = /ryzen\s*[3579]\s*[79]\d{3}(?!\s*[a-z]*g)/i.test(info.cpu || '');
    const gpus = (info.gpus || []).map((nom) => ({
        nom,
        score: igpuMinimo && /^amd radeon\s*\(?tm\)?\s*graphics$/i.test(nom.trim()) ? 10 : hw.scoreGPU(nom),
        vramGB: vram[nom.trim().toLowerCase()] ?? null
    }));
    profilCache = core.classerPC({ cpu: info.cpu, cpuScore: info.cpuScore, ramGB: info.ramGB, gpus });
    return profilCache;
}

function lireConfigAL() {
    try { return JSON.parse(fs.readFileSync(CONFIG_AL(), 'utf8').replace(/^﻿/, '')); } catch { return null; }
}

function runnerDe(cfg) { return String(cfg?.SelectedRunnerId || cfg?.OneClickRunnerId || 'revictory'); }

/**
 * Pose (ou re-pose) les réglages d'Americas Launcher pour ce PC.
 * @returns {Promise<{ ok: boolean, raison?: string, modifiees?: string[], ignorees?: string[] }>}
 */
async function appliquerAmericas({ motif = '' } = {}) {
    const etat = lireEtat();
    if (!actif(etat)) return { ok: false, raison: 'desactive' };
    const cfg = lireConfigAL();
    if (!cfg) return { ok: false, raison: 'lanceur-absent' };
    const profil = await profilPC();
    const voulus = core.reglagesAmericas(profil, runnerDe(cfg));
    const r = core.appliquerReglages(cfg, voulus, etat.americas?.registre || {});
    if (r.modifiees.length) {
        try { fs.writeFileSync(CONFIG_AL(), JSON.stringify(r.config, null, 2), 'utf8'); } catch (err) { return { ok: false, raison: String(err?.message || err) }; }
    }
    sauverEtat({
        ...etat,
        actif: true,
        profil,
        americas: {
            registre: r.registre,
            runner: runnerDe(cfg),
            voulus,
            appliqueLe: r.modifiees.length ? new Date().toISOString() : (etat.americas?.appliqueLe || new Date().toISOString()),
            verifieLe: new Date().toISOString(),
            versionApp: app.getVersion(),
            ignorees: r.ignorees
        }
    });
    if (r.modifiees.length || r.ignorees.length) journal(`${motif || 'application'} : posées ${r.modifiees.join(', ') || '—'} ; laissées (changées à la main) ${r.ignorees.join(', ') || '—'}`);
    return { ok: true, modifiees: r.modifiees, ignorees: r.ignorees };
}

async function definirActif(valeur) {
    const etat = lireEtat();
    if (valeur) {
        sauverEtat({ ...etat, actif: true });
        await appliquerAmericas({ motif: 'réactivation' });
    } else {
        const cfg = lireConfigAL();
        if (cfg && etat.americas?.registre) {
            const r = core.restaurerReglages(cfg, etat.americas.registre);
            if (r.restaurees.length) { try { fs.writeFileSync(CONFIG_AL(), JSON.stringify(r.config, null, 2), 'utf8'); } catch { /*ignore*/ } }
            journal(`désactivée : remises ${r.restaurees.join(', ') || '—'}`);
        }
        sauverEtat({ ...etat, actif: false, americas: { ...(etat.americas || {}), registre: {} } });
    }
    return etatPublic();
}

async function etatPublic() {
    const etat = lireEtat();
    const profil = await profilPC().catch(() => etat.profil || null);
    const cfg = lireConfigAL();
    return {
        actif: actif(etat),
        profil,
        americasPresent: Boolean(cfg),
        runner: cfg ? runnerDe(cfg) : null,
        reglages: cfg ? { console: cfg.ConsoleMode?.[runnerDe(cfg)] ?? null, gpu: cfg.RunnerGpu?.[runnerDe(cfg)] ?? null, recommandes: cfg.UseRecommended ?? null } : null,
        ignorees: etat.americas?.ignorees || []
    };
}

function registrarOptimisationIPC(ipcMain) {
    ipcMain.handle('optimisation:estado', () => etatPublic());
    ipcMain.handle('optimisation:activer', (_e, valeur) => definirActif(valeur !== false));
    // Démarrage (couvre les mises à jour de l'app) : quelques secondes après, sans bloquer.
    setTimeout(() => { appliquerAmericas({ motif: 'démarrage' }).catch((e) => journal(`démarrage : ${e?.message || e}`)); }, 8000).unref?.();
}

module.exports = { appliquerAmericas, definirActif, etatPublic, profilPC, registrarOptimisationIPC };
