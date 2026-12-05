'use strict';

// ═══════════════════════════════════════════════════════════════
// MISE À JOUR AUTOMATIQUE DU DESIGN  ([design], module ajouté)
//
// Le design est publié sous forme de Release GitHub (repo dans design-version.json) :
// une pièce jointe « Installer-Project-Lightning-Design*.exe » (le même setup que pour
// une première installation). L'app :
//   1. lit la dernière Release (jamais les pré-versions ni les brouillons) ;
//   2. si sa version est plus récente, télécharge l'exe et vérifie sa taille et son
//      SHA-256 (champ « digest » de l'API GitHub : sans empreinte, rien n'est installé) ;
//   3. l'installe à la fermeture de l'app (silencieux), ou tout de suite si l'utilisateur
//      clique sur le bandeau. Le setup refuse de lui-même un paquet prévu pour une autre
//      version de Project Lightning.
// ═══════════════════════════════════════════════════════════════

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app, ipcMain, BrowserWindow } = require('electron');

const INFO = (() => { try { return require('../design-version.json'); } catch { return { version: '0.0.0', repo: '' }; } })();
const ASSET = /^(Project-Lightning-Reworked-Setup|Installer-Project-Lightning-Design).*\.exe$/i;
// [rework] contrôle quelques secondes après le lancement puis toutes les minutes (requêtes conditionnelles, repli sur 403/429)
const { prochainControle, PREMIER_CONTROLE_MS } = require('./design-update-planning');
const HOTES_AUTORISES = /^(github\.com|api\.github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com|github-releases\.githubusercontent\.com)$/i;
const UA = 'ProjectLightning-Design-Updater';

let etat = { estado: 'inactif', actuelle: INFO.version, version: null, notes: '', fichier: null, erreur: null };
let installationLancee = false;
let minuteur = null;

function journal(ligne) {
    try { console.log(`[design-update] ${ligne}`); } catch { /*ignore*/ }
    try {
        const f = path.join(app.getPath('userData'), 'design-update.log');
        try { if (fs.statSync(f).size > 512 * 1024) fs.unlinkSync(f); } catch { /*absent*/ }
        fs.appendFileSync(f, `${new Date().toISOString()} ${ligne}\n`);
    } catch { /*ignore*/ }
}

function depot() {
    const brut = String(INFO.repo || '').trim();
    const m = /^(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(brut);
    return m ? `${m[1]}/${m[2]}` : '';
}

function comparer(a, b) {
    const pa = String(a).replace(/^v/i, '').split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
    const pb = String(b).replace(/^v/i, '').split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < 3; i += 1) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0); }
    return 0;
}

function diffuser() {
    for (const w of BrowserWindow.getAllWindows()) {
        try { if (!w.isDestroyed()) w.webContents.send('design-update:estado', publicEtat()); } catch { /*ignore*/ }
    }
}
function publicEtat() { const { fichier, ...rest } = etat; return { ...rest, pret: Boolean(fichier) }; }
function poser(changes) { etat = { ...etat, ...changes }; diffuser(); }

function requete(url, { json = false, redirections = 5, etag = null } = {}) {
    return new Promise((resolve, reject) => {
        let u;
        try { u = new URL(url); } catch { reject(new Error('URL invalide')); return; }
        if (u.protocol !== 'https:' || !HOTES_AUTORISES.test(u.hostname)) { reject(new Error(`hôte refusé : ${u.hostname}`)); return; }
        const headers = { 'User-Agent': UA, Accept: json ? 'application/vnd.github+json' : 'application/octet-stream' };
        if (etag) headers['If-None-Match'] = etag;   // [rework] 304 = gratuit pour le quota GitHub
        const req = https.get(u, { headers, timeout: 30000 }, (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirections > 0) {
                res.resume();
                resolve(requete(new URL(res.headers.location, u).href, { json, redirections: redirections - 1, etag }));
                return;
            }
            if (res.statusCode === 304 && etag) { res.resume(); resolve(res); return; }
            if (res.statusCode !== 200) {
                res.resume();
                const err = new Error(`HTTP ${res.statusCode}`);
                err.statut = res.statusCode; err.entetes = res.headers;
                reject(err); return;
            }
            resolve(res);
        });
        req.on('timeout', () => req.destroy(new Error('délai dépassé')));
        req.on('error', reject);
    });
}

// [rework] cache ETag + dernière Release lue (une 304 n'a pas de corps)
const cacheRelease = { etag: null, rel: null, charge: false };
function fichierCache() { return path.join(app.getPath('userData'), 'design-update-cache.json'); }
function chargerCache() {
    if (cacheRelease.charge) return;
    cacheRelease.charge = true;
    try {
        const c = JSON.parse(fs.readFileSync(fichierCache(), 'utf8'));
        if (c && c.repo === depot() && typeof c.etag === 'string' && c.rel) { cacheRelease.etag = c.etag; cacheRelease.rel = c.rel; }
    } catch { /*absent*/ }
}
function sauverCache() {
    try { fs.writeFileSync(fichierCache(), JSON.stringify({ repo: depot(), etag: cacheRelease.etag, rel: cacheRelease.rel })); } catch { /*ignore*/ }
}

// Renvoie { rel, statut, entetes } ; statut 304 => rel vient du cache.
async function lireRelease(url) {
    chargerCache();
    const res = await requete(url, { json: true, etag: cacheRelease.rel ? cacheRelease.etag : null });
    if (res.statusCode === 304) return { rel: cacheRelease.rel, statut: 304, entetes: res.headers };
    const morceaux = [];
    let taille = 0;
    for await (const c of res) { taille += c.length; if (taille > 4 * 1024 * 1024) throw new Error('réponse trop grande'); morceaux.push(c); }
    const brut = JSON.parse(Buffer.concat(morceaux).toString('utf8'));
    // on ne garde que les champs utiles (taille du cache bornée)
    const rel = {
        tag_name: brut.tag_name, draft: brut.draft, prerelease: brut.prerelease, body: String(brut.body || '').slice(0, 8000),
        assets: (brut.assets || []).map((a) => ({ name: a.name, size: a.size, digest: a.digest, browser_download_url: a.browser_download_url }))
    };
    if (res.headers.etag) { cacheRelease.etag = String(res.headers.etag); cacheRelease.rel = rel; sauverCache(); }
    return { rel, statut: 200, entetes: res.headers };
}

async function telecharger(url, dest, tailleAttendue, shaAttendu) {
    const res = await requete(url);
    const tmp = `${dest}.part`;
    const hash = crypto.createHash('sha256');
    let recu = 0;
    await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(tmp);
        res.on('data', (c) => {
            recu += c.length; hash.update(c);
            if (recu > tailleAttendue) res.destroy(new Error('fichier plus grand que prévu'));
        });
        res.on('error', reject);
        out.on('error', reject);
        out.on('finish', resolve);
        res.pipe(out);
    });
    const sha = hash.digest('hex');
    if (recu !== tailleAttendue) { fs.rmSync(tmp, { force: true }); throw new Error(`taille ${recu} ≠ ${tailleAttendue}`); }
    if (sha !== shaAttendu) { fs.rmSync(tmp, { force: true }); throw new Error('empreinte SHA-256 différente'); }
    fs.renameSync(tmp, dest);
}

function shaFichier(f) {
    try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return ''; }
}

let derniereReponse = { statut: 0, entetes: {}, erreur: false };   // [rework] lue par la planification

async function verifier({ manuel = false } = {}) {
    if (process.platform !== 'win32') return publicEtat();
    const repo = depot();
    if (!repo) { poser({ estado: 'non-configure' }); return publicEtat(); }
    if (['telechargement', 'verification'].includes(etat.estado)) return publicEtat();
    const etatAvant = etat.estado;
    // [rework] contrôle de fond : ne pas faire clignoter l'état « vérification » (une fois par minute)
    if (manuel || etatAvant !== 'pret') poser({ estado: 'verification', erreur: null });
    try {
        const { rel, statut, entetes } = await lireRelease(`https://api.github.com/repos/${repo}/releases/latest`);
        derniereReponse = { statut, entetes, erreur: false };
        const reste = entetes?.['x-ratelimit-remaining'];
        const version = String(rel.tag_name || '').replace(/^v/i, '');
        journal(`contrôle ${statut === 304 ? '304 (inchangé)' : '200'} · dernière v${version || '?'} · installée v${INFO.version}${reste != null ? ` · quota ${reste}` : ''}`);
        if (statut === 304 && etatAvant === 'pret' && etat.fichier) { poser({ estado: 'pret' }); return publicEtat(); }
        if (!version || rel.draft || rel.prerelease || comparer(version, INFO.version) <= 0) {
            poser({ estado: 'a-jour', version: version || null });
            return publicEtat();
        }
        // Une Release peut indiquer sa version de base (« base: 5.1.0 ») : sinon le setup contrôle lui-même.
        const base = /base\s*[:=]\s*v?(\d+\.\d+\.\d+)/i.exec(String(rel.body || ''))?.[1];
        if (base && base !== app.getVersion()) {
            poser({ estado: 'incompatible', version, notes: `prévue pour Project Lightning ${base}` });
            journal(`v${version} ignorée : base ${base}, app ${app.getVersion()}`);
            return publicEtat();
        }
        const asset = (rel.assets || []).find((a) => ASSET.test(a.name || ''));
        const sha = /^sha256:([a-f0-9]{64})$/i.exec(String(asset?.digest || ''))?.[1]?.toLowerCase();
        if (!asset || !sha || !(asset.size > 0) || asset.size > 200 * 1024 * 1024) {
            throw new Error('Release sans installeur vérifiable (pièce jointe ou empreinte SHA-256 absente)');
        }
        const dossier = path.join(app.getPath('userData'), 'design-update');
        fs.mkdirSync(dossier, { recursive: true });
        const fichier = path.join(dossier, `design-${version.replace(/[^\w.-]/g, '')}.exe`);
        if (shaFichier(fichier) !== sha) {
            poser({ estado: 'telechargement', version });
            await telecharger(asset.browser_download_url, fichier, asset.size, sha);
            journal(`v${version} téléchargée et vérifiée (${asset.size} o)`);
        }
        // anciennes versions téléchargées
        for (const f of fs.readdirSync(dossier)) {
            if (f !== path.basename(fichier)) { try { fs.rmSync(path.join(dossier, f), { force: true }); } catch { /*ignore*/ } }
        }
        etat.fichier = fichier;
        poser({ estado: 'pret', version, notes: String(rel.body || '').slice(0, 2000) });
    } catch (e) {
        if (e?.statut) derniereReponse = { statut: e.statut, entetes: e.entetes || {}, erreur: true };
        else derniereReponse = { ...derniereReponse, erreur: true };
        journal(`échec : ${e?.message || e}`);
        // garder une mise à jour déjà prête si seul le contrôle a échoué
        if (etatAvant === 'pret' && etat.fichier) poser({ estado: 'pret' });
        else poser({ estado: 'erreur', erreur: String(e?.message || e) });
    }
    return publicEtat();
}

// [rework] boucle de contrôle : délai recalculé après chaque réponse (60 s, 15 min+ sur limite GitHub)
function planifier(delai) {
    clearTimeout(minuteur);
    minuteur = setTimeout(async () => {
        derniereReponse = { statut: 0, entetes: {}, erreur: false };
        try { await verifier(); } catch (e) { derniereReponse = { statut: 0, entetes: {}, erreur: true }; journal(`échec : ${e?.message || e}`); }
        const { delai: d, raison } = prochainControle(derniereReponse);
        if (raison !== 'normal') journal(`prochain contrôle dans ${Math.round(d / 60000)} min (${raison})`);
        planifier(d);
    }, delai);
    minuteur.unref?.();
}

function lancerInstallation({ relancer }) {
    if (installationLancee || !etat.fichier || shaFichier(etat.fichier) === '') return false;
    installationLancee = true;
    const args = ['-Silencieux'];
    if (!relancer) args.push('-NePasLancer');
    try {
        spawn(etat.fichier, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        journal(`installation de v${etat.version} lancée (${relancer ? 'maintenant' : 'à la fermeture'})`);
        return true;
    } catch (e) {
        installationLancee = false;
        journal(`lancement impossible : ${e?.message || e}`);
        return false;
    }
}

function registrarDesignUpdater() {
    ipcMain.handle('design-update:estado', () => publicEtat());
    ipcMain.handle('design-update:verifier', () => verifier({ manuel: true }));
    ipcMain.handle('design-update:installer', () => {
        if (!lancerInstallation({ relancer: true })) return { ok: false };
        setTimeout(() => app.quit(), 400);   // le setup attend la fermeture de l'app puis la relance
        return { ok: true };
    });
    // Installation automatique à la fermeture : l'utilisateur ne voit rien, l'app suivante est à jour.
    app.on('will-quit', () => { if (etat.estado === 'pret') lancerInstallation({ relancer: false }); });
    if (process.platform === 'win32' && depot()) planifier(PREMIER_CONTROLE_MS);   // [rework] 5 s puis toutes les minutes
}

module.exports = { registrarDesignUpdater, comparer, depot };
