const { BrowserWindow, session } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { resolvePlaywrightBrowsersPath } = require('./playwright-paths');
const { resolvePythonCandidates } = require('./python-resolver');
const {
  resolveBuzzheavierDirectLink,
  isBuzzheavierUrl,
  isReallyFuckingFastUrl,
  extractHosterFileId,
  HOSTER_USER_AGENT,
  HOSTER_REFERER
} = require('../../download-providers');

//Toute la famille Buzzheavier : pages historiques, miroirs Really Fucking Fast.
const BUZZHEAVIER_COOKIE_DOMAIN_RE = /(^|\.)(bzzhr\.(co|to)|buzzheavier\.com|fuckingfast\.(co|net))$/i;
//Boutons de téléchargement des deux interfaces (historique, puis htmx).
const BUZZHEAVIER_SELECTORS = [
  'a.download-btn.gay-button',
  '[hx-post*="/go"]',
  '[hx-get*="/download"]',
  'a[href*="/dl/"]'
];
//Action déclarée par la page (`<a hx-get="…/download?t=…">`, `<button hx-post="/f/…/go">`).
const SHARE_ACTION_RE = /hx-(get|post)="([^"]*(?:\/download|\/go)[^"]*)"/i;
//Un lien CDN absolu peut déjà figurer dans le HTML (les hôtes changent).
const HTML_DIRECT_RE = /["'](https?:\/\/[^"'\s]+\/(?:d|dl)\/[^"']+)["']/i;
const CLOUDFLARE_PAGE_RE = /<title>\s*(Just a moment|Attention Required)/i;
const SHARE_PAGE_HOST_RE = /(^|\.)(bzzhr\.(co|to)|buzzheavier\.com|fuckingfast\.(co|net))$/i;
//CDN finaux : capturés dès qu'une redirection y mène, sans attendre l'interface.
//Les domaines changent souvent (dl.xh.ax en 2026) : on teste l'hôte, pas une
//liste figée, et on exige un chemin de fichier.
const CDN_HOST_RE = /(^|\.)(xh\.ax|fafda\.to|dl\.fuckingfast\.co|ts\.fuckingfast\.net|ts\.buzzheavier\.com|ts\.bzzhr\.(co|to))$/i;
//Hôtes de partage : un `/dl/<jeton>` y sert aussi le fichier directement.
const SHARE_HOST_RE = /(^|\.)(bzzhr\.(co|to)|buzzheavier\.com|fuckingfast\.(co|net))$/i;
const BUZZHEAVIER_UI_TIMEOUT_MS = 90000;
const BUZZHEAVIER_PY_TIMEOUT_MS = 120000;
const BUZZHEAVIER_HTTP_TIMEOUT_MS = 20000;
const BUZZHEAVIER_SESSION_TIMEOUT_MS = 25000;

function normalizeUrl(value) {
  return String(value || '').trim();
}

function isBuzzheavierCookie(cookie) {
  if (!cookie || typeof cookie !== 'object') return false;
  const domain = String(cookie.domain || '').trim();
  if (!domain) return false;
  return BUZZHEAVIER_COOKIE_DOMAIN_RE.test(domain.replace(/^\./, ''));
}

function hasValidCookieValue(cookie) {
  if (!cookie || typeof cookie !== 'object') return false;
  const expires = Number(cookie.expirationDate || 0);
  return !expires || expires > (Date.now() / 1000);
}

function filterBuzzheavierCookies(cookies) {
  return (Array.isArray(cookies) ? cookies : [])
    .filter(isBuzzheavierCookie)
    .filter(hasValidCookieValue);
}

async function getBuzzheavierCookies() {
  const cookies = await session.defaultSession.cookies.get({});
  return filterBuzzheavierCookies(cookies);
}

function resolvePythonScriptPath() {
  const candidates = [
    path.join(process.resourcesPath, 'scripts', 'python', 'bzzhr_cookie_scraper.py'),
    path.resolve(__dirname, '..', '..', '..', '..', 'scripts', 'python', 'bzzhr_cookie_scraper.py')
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  return candidates[0];
}

function execFileAsync(file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function buildPythonRuntimeEnv() {
  return {
    ...process.env,
    PLAYWRIGHT_BROWSERS_PATH: resolvePlaywrightBrowsersPath()
  };
}

async function runBuzzheavierPythonResolver(url, cookies) {
  const scriptPath = resolvePythonScriptPath();
  const cookiePayload = JSON.stringify(cookies || []);

  if (!fs.existsSync(scriptPath)) {
    throw new Error(`No se encontro el script de Python en ${scriptPath}`);
  }

  const candidates = resolvePythonCandidates();
  let lastError = null;

  for (const pythonCmd of candidates) {
    try {
      const { stdout, stderr } = await execFileAsync(
        pythonCmd[0],
        [...pythonCmd.slice(1), scriptPath, url, cookiePayload],
        {
          windowsHide: true,
          timeout: BUZZHEAVIER_PY_TIMEOUT_MS,
          maxBuffer: 10 * 1024 * 1024,
          env: buildPythonRuntimeEnv()
        }
      );

      const directLink = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
      if (!directLink) {
        throw new Error(stderr?.trim() || 'El script de Python no devolvio un enlace.');
      }
      return {
        directLink,
        filename: '',
        requestHeaders: {
          'User-Agent': HOSTER_USER_AGENT,
          'Referer': url
        }
      };
    } catch (error) {
      lastError = error;
      const message = String(error?.message || '');
      if (message.includes('ENOENT') || message.includes('not found') || message.includes('No such file') || error?.code === 'ENOENT') {
        continue;
      }
      break;
    }
  }

  const stderr = String(lastError?.stderr || '').trim();
  const stdout = String(lastError?.stdout || '').trim();
  const detail = stderr || stdout || lastError?.message || 'Error desconocido';
  throw new Error(`Fallo el resolver de Python: ${detail}`);
}

function isDirectDownloadUrl(url) {
  const value = String(url || '');
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    const parsed = new URL(value);
    const isFilePath = /^\/(d|dl)\//i.test(parsed.pathname);
    if (!isFilePath) return false;
    return CDN_HOST_RE.test(parsed.hostname) || SHARE_HOST_RE.test(parsed.hostname);
  } catch {
    return false;
  }
}

function firstHeader(headers, name) {
  if (!headers) return '';
  const wanted = String(name).toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    const value = headers[key];
    return Array.isArray(value) ? String(value[0] || '') : String(value || '');
  }
  return '';
}

function normalizeShareUrl(value) {
  const raw = normalizeUrl(value);
  try {
    const parsed = new URL(raw);
    const id = extractHosterFileId(raw);
    if (id) return `${parsed.protocol}//${parsed.host}/${id}`;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return raw;
  }
}

/**
 * Requête via la session Electron : cookies `cf_clearance` déjà présents et
 * empreinte TLS de Chromium, donc Cloudflare laisse passer là où `https`/`fetch`
 * de Node reçoivent un 403. Aucune fenêtre n'est ouverte.
 */
function netRequest(url, { method = 'GET', headers = {}, timeoutMs = 20000, readBody = 0, redirect = 'follow' } = {}) {
  const { net } = require('electron');

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;

    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };

    let req;
    try {
      req = net.request({ url, method, useSessionCookies: true, redirect });
    } catch (error) {
      reject(error);
      return;
    }

    for (const [key, value] of Object.entries(headers)) {
      try { req.setHeader(key, value); } catch { /*en-tête refusé*/ }
    }

    timer = setTimeout(() => {
      try { req.abort(); } catch { /*ignore*/ }
      settle(reject, new Error(`Delai depasse (${Math.round(timeoutMs / 1000)} s)`));
    }, timeoutMs);

    req.on('response', (response) => {
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        if (!readBody || size >= readBody) return;
        chunks.push(chunk);
        size += chunk.length;
      });
      response.on('end', () => settle(resolve, {
        status: response.statusCode,
        headers: response.headers || {},
        body: readBody ? Buffer.concat(chunks).toString('utf8') : ''
      }));
      response.on('error', (error) => settle(reject, error));
    });

    req.on('error', (error) => settle(reject, error));
    req.on('abort', () => settle(reject, new Error('Requete annulee')));
    req.end();
  });
}

function buildResolvedLink(directLink, referer) {
  return {
    directLink,
    filename: '',
    requestHeaders: {
      'User-Agent': HOSTER_USER_AGENT,
      'Referer': referer
    }
  };
}

/**
 * Résolution en deux requêtes, dans la session Electron :
 *   GET  /{id}                     → page (avec le référent du catalogue)
 *   GET  /{id}/download?t=…        → 204 + en-tête `hx-redirect` vers le CDN
 * puis le CDN sert le fichier (Range supporté, aucun cookie requis).
 */
async function resolveBuzzheavierWithSession(url) {
  //Un lien CDN ou `/dl/<jeton>` est déjà le fichier : rien à résoudre.
  if (isDirectDownloadUrl(url)) {
    return buildResolvedLink(normalizeUrl(url), HOSTER_REFERER);
  }

  const shareUrl = normalizeShareUrl(url);
  const origin = new URL(shareUrl).origin;
  const pageHeaders = {
    'User-Agent': HOSTER_USER_AGENT,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer': HOSTER_REFERER
  };

  const page = await netRequest(shareUrl, {
    headers: pageHeaders,
    readBody: 1024 * 1024,
    timeoutMs: 15000
  });

  if (page.status === 403 || page.status === 503 || CLOUDFLARE_PAGE_RE.test(page.body)) {
    throw new Error(`Cloudflare bloque la requete (HTTP ${page.status})`);
  }
  if (page.status !== 200) {
    throw new Error(`Page de partage indisponible (HTTP ${page.status})`);
  }

  const htmlDirect = HTML_DIRECT_RE.exec(page.body)?.[1] || '';
  if (htmlDirect && isDirectDownloadUrl(htmlDirect)) {
    return buildResolvedLink(htmlDirect, shareUrl);
  }

  const action = SHARE_ACTION_RE.exec(page.body);
  if (!action) {
    throw new Error('Aucune action de telechargement dans la page');
  }

  const method = action[1].toUpperCase();
  const actionUrl = new URL(action[2].replace(/&amp;/g, '&'), origin).toString();
  const actionHeaders = {
    ...pageHeaders,
    'hx-request': 'true',
    'hx-current-url': shareUrl,
    'Referer': shareUrl
  };
  if (method === 'POST') actionHeaders['Content-Length'] = '0';

  const answer = await netRequest(actionUrl, {
    method,
    headers: actionHeaders,
    readBody: 256 * 1024,
    timeoutMs: 15000,
    //Une redirection HTTP classique doit être lue, pas suivie : la suivre
    //téléchargerait le fichier au lieu de rendre son URL.
    redirect: 'manual'
  });

  const headerLink = firstHeader(answer.headers, 'hx-redirect')
    || firstHeader(answer.headers, 'location')
    || firstHeader(answer.headers, 'x-redirect');
  if (headerLink) {
    const absolute = new URL(headerLink, origin).toString();
    if (isDirectDownloadUrl(absolute)) return buildResolvedLink(absolute, shareUrl);
  }

  const bodyLink = HTML_DIRECT_RE.exec(answer.body || '')?.[1] || '';
  if (bodyLink && isDirectDownloadUrl(bodyLink)) {
    return buildResolvedLink(bodyLink, shareUrl);
  }

  throw new Error(`L'action de telechargement n'a pas renvoye de lien CDN (HTTP ${answer.status})`);
}

/**
 * Ouvre la page de partage dans un vrai Chromium (Cloudflare passe), puis
 * capture le lien CDN :
 *   - redirection d'une requête vers fafda.to / dl.fuckingfast.co / ts.* ;
 *   - ou navigation principale vers ce même CDN ;
 *   - ou téléchargement déclenché par le bouton.
 * Retourne `{ directLink, cookies }` : le lien dès qu'il est vu, sinon les
 * cookies de session pour le résolveur Python.
 */
function createBuzzheavierWindow(url) {
  return new Promise((resolve, reject) => {
    let finished = false;
    let win = null;
    let pollTimer = null;
    let timeoutTimer = null;
    let revealTimer = null;
    let clickedAt = 0;
    let windowRevealed = false;

    const cleanup = () => {
      if (pollTimer) clearInterval(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (revealTimer) clearTimeout(revealTimer);
      pollTimer = null;
      timeoutTimer = null;
      revealTimer = null;
      try {
        if (win && !win.isDestroyed()) {
          const ses = win.webContents.session;
          try { ses.webRequest.onBeforeRedirect(null); } catch { /*ignore*/ }
          try { ses.webRequest.onHeadersReceived(null); } catch { /*ignore*/ }
          win.removeAllListeners('closed');
          win.destroy();
        }
      } catch {
        //Ignore cleanup errors
      }
      win = null;
    };

    const done = (error, payload) => {
      if (finished) return;
      finished = true;
      cleanup();
      if (error) {
        reject(error);
      } else {
        resolve(payload);
      }
    };

    try {
      win = new BrowserWindow({
        width: 560,
        height: 760,
        minWidth: 420,
        minHeight: 560,
        show: false,
        title: 'Desbloqueando Buzzheavier',
        autoHideMenuBar: true,
        alwaysOnTop: true,
        focusable: true,
        backgroundColor: '#111111',
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          backgroundThrottling: false
        }
      });
    } catch (error) {
      done(error);
      return;
    }

    const revealWindow = () => {
      if (windowRevealed || !win || win.isDestroyed() || finished) return;
      windowRevealed = true;
      try {
        win.show();
        win.focus();
      } catch {
        //Ignore reveal failures
      }
    };

    const webContents = win.webContents;
    const ses = webContents.session;

    const grabDirect = (candidate) => {
      if (finished) return false;
      const value = normalizeUrl(candidate);
      if (!isDirectDownloadUrl(value)) return false;
      done(null, { directLink: value, cookies: [] });
      return true;
    };

    //1) Toute redirection de requête vers le CDN : le lien direct est là.
    try {
      ses.webRequest.onBeforeRedirect({ urls: ['*://*/*'] }, (details) => {
        grabDirect(details?.redirectURL);
      });
    } catch {
      //Ignore : la capture par navigation reste disponible.
    }

    //2) L'interface htmx répond `204` + en-tête `hx-redirect` (ce n'est pas une
    //redirection HTTP : sans ceci, le lien CDN n'était jamais vu).
    try {
      ses.webRequest.onHeadersReceived({ urls: ['*://*/*'] }, (details, callback) => {
        const headers = details?.responseHeaders || {};
        const value = headers['hx-redirect'] || headers['HX-Redirect'] || headers['Hx-Redirect'];
        const link = Array.isArray(value) ? value[0] : value;
        //Le callback d'abord : grabDirect ferme la fenêtre, ce qui ne doit pas
        //arriver au milieu du traitement de la réponse par Electron.
        callback({ responseHeaders: headers });
        if (link) grabDirect(link);
      });
    } catch {
      //Ignore : la capture par navigation reste disponible.
    }

    //3) Un téléchargement déclenché par le bouton : son URL est le lien direct.
    ses.on('will-download', (_event, item) => {
      if (!item) return;
      const itemUrl = typeof item.getURL === 'function' ? item.getURL() : '';
      if (!grabDirect(itemUrl)) {
        try { item.cancel(); } catch { /*ignore*/ }
      }
    });

    win.on('closed', () => {
      if (!finished) {
        done(new Error('La ventana de verificacion se cerro antes de completar el desafio de Cloudflare.'));
      }
    });

    webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    webContents.on('will-navigate', (_event, nextUrl) => {
      if (!/^https?:\/\//i.test(String(nextUrl || ''))) {
        _event.preventDefault();
        return;
      }
      if (grabDirect(nextUrl)) _event.preventDefault();
    });
    webContents.on('will-redirect', (_event, nextUrl) => {
      grabDirect(nextUrl);
    });

    timeoutTimer = setTimeout(() => {
      done(new Error('Timeout esperando a que Buzzheavier quede accesible tras Cloudflare.'));
    }, BUZZHEAVIER_UI_TIMEOUT_MS);

    revealTimer = setTimeout(() => {
      revealWindow();
    }, 8000);

    pollTimer = setInterval(async () => {
      if (finished || !win || win.isDestroyed()) return;
      try {
        const selector = BUZZHEAVIER_SELECTORS.join(', ');
        const state = await webContents.executeJavaScript(`
          (() => {
            const el = document.querySelector(${JSON.stringify(selector)});
            return { found: Boolean(el), label: (el?.textContent || '').trim().slice(0, 60) };
          })()
        `, true);

        if (!state?.found) return;

        //Interface htmx : la requête faite DANS la page (mêmes cookies, même
        //défi déjà passé) répond `204` + `hx-redirect` vers le CDN. C'est
        //immédiat, alors qu'un clic suivi d'une navigation pouvait attendre
        //le renouvellement du jeton.
        const direct = await webContents.executeJavaScript(`
          (async () => {
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return '';
            const href = el.getAttribute('href') || '';
            if (/^https?:\\/\\//i.test(href)) return href;
            const action = el.getAttribute('hx-get') || el.getAttribute('hx-post') || '';
            if (!action) return '';
            const response = await fetch(action, {
              method: el.hasAttribute('hx-post') ? 'POST' : 'GET',
              headers: { 'hx-request': 'true' },
              redirect: 'manual'
            });
            return response.headers.get('hx-redirect') || response.headers.get('location') || '';
          })()
        `, true).catch(() => '');
        if (direct && grabDirect(direct)) return;

        //Repli : les deux interfaces peuvent aussi lancer le téléchargement
        //au clic. Un clic toutes les 15 s, pas plus : recliquer annule la
        //requête htmx en cours et repousse le lien.
        if (!clickedAt || Date.now() - clickedAt > 15000) {
          clickedAt = Date.now();
          await webContents.executeJavaScript(`
            (() => {
              const el = document.querySelector(${JSON.stringify(selector)});
              if (!el) return false;
              el.click();
              return true;
            })()
          `, true).catch(() => false);
        }

        //Après un clic, on laisse la redirection arriver avant de rendre la
        //main aux cookies : le lien CDN est la seule preuve utilisable.
        if (clickedAt && Date.now() - clickedAt < 6000) return;

        await new Promise((r) => setTimeout(r, 1200));
        const cookies = filterBuzzheavierCookies(await ses.cookies.get({}));
        if (!cookies.length) return;
        done(null, { directLink: '', cookies });
      } catch (error) {
        if (!windowRevealed) {
          revealWindow();
        }
        if (process.env.DEBUG_BUZZHEAVIER) {
          console.warn('[Buzzheavier] Polling error:', error?.message || error);
        }
      }
    }, 1000);

    webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || finished) return;
      done(new Error(`Fallo la carga de Buzzheavier (${errorCode}): ${errorDescription} - ${validatedURL}`));
    });

    webContents.loadURL(url, {
      userAgent: HOSTER_USER_AGENT,
      httpReferrer: 'https://steamrip.com/'
    }).catch((error) => done(error));
  });
}

function shouldRetryWithWindow(error) {
  const message = String(error?.message || '');
  return [
    'Cloudflare',
    'cookie',
    'cookies',
    'selector',
    'timeout',
    '403',
    '401',
    'No se encontro',
    'No se pudo',
    'Fallo el resolver'
  ].some((token) => message.includes(token));
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} : delai depasse (${Math.round(ms / 1000)} s)`)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
}

async function resolveBuzzheavierDownload(url) {
  const targetUrl = normalizeUrl(url);
  if (!targetUrl) {
    throw new Error('Buzzheavier URL invalida');
  }
  if (!isBuzzheavierUrl(targetUrl)) {
    throw new Error('URL no compatible con Buzzheavier');
  }

  const reallyFast = isReallyFuckingFastUrl(targetUrl);
  const attempts = [];

  // ── 1. Session Electron : cookies `cf_clearance` + TLS Chromium ─────────
  //C'est le seul chemin qui passe Cloudflare : `https`/`fetch` de Node sont
  //toujours rejetés en 403. Deux requêtes, sans ouvrir de fenêtre.
  try {
    return await withTimeout(
      resolveBuzzheavierWithSession(targetUrl),
      BUZZHEAVIER_SESSION_TIMEOUT_MS,
      'Resolution session'
    );
  } catch (error) {
    attempts.push(`Session: ${String(error?.message || error).split('\n')[0]}`);
  }

  // ── 2. HTTP Node : utile hors Cloudflare (hôtes directs, tests) ─────────
  try {
    const direct = await withTimeout(
      resolveBuzzheavierDirectLink(targetUrl),
      BUZZHEAVIER_HTTP_TIMEOUT_MS,
      'Resolution HTTP'
    );
    return direct;
  } catch (error) {
    attempts.push(`HTTP: ${error?.message || error}`);
  }

  // ── 3. Fenêtre Electron : résout le défi, puis rejoue la session ────────
  let windowResult = null;
  try {
    windowResult = await createBuzzheavierWindow(targetUrl);
  } catch (error) {
    attempts.push(`Fenetre: ${String(error?.message || error).split('\n')[0]}`);
  }

  if (windowResult?.directLink) {
    return {
      directLink: windowResult.directLink,
      filename: '',
      requestHeaders: {
        'User-Agent': HOSTER_USER_AGENT,
        'Referer': targetUrl
      }
    };
  }

  if (windowResult?.cookies?.length) {
    //Le défi est passé : les cookies de la fenêtre sont maintenant dans la
    //session, la résolution rapide doit aboutir.
    try {
      return await withTimeout(
        resolveBuzzheavierWithSession(targetUrl),
        BUZZHEAVIER_SESSION_TIMEOUT_MS,
        'Resolution session (apres fenetre)'
      );
    } catch (error) {
      attempts.push(`Session (apres fenetre): ${String(error?.message || error).split('\n')[0]}`);
    }
  }

  // ── 4. Scraper Python (interface historique, CDN ts.bzzhr.to) ───────────
  //En dernier : Playwright passe le défi mais coûte ~45 s, alors que la
  //session Electron l'a déjà fait. Inutile sur Really Fucking Fast.
  if (!reallyFast) {
    let cookies = Array.isArray(windowResult?.cookies) && windowResult.cookies.length
      ? windowResult.cookies
      : [];
    if (!cookies.length) {
      try { cookies = await getBuzzheavierCookies(); } catch { /*ignore*/ }
    }

    if (cookies.length) {
      try {
        return await runBuzzheavierPythonResolver(targetUrl, cookies);
      } catch (error) {
        attempts.push(`Python: ${String(error?.message || error).split('\n')[0]}`);
      }
    }
  }

  // ── 5. Dernier recours : même logique, via le manager ───────────────────
  try {
    const { resolveBuzzheavierDownloadFallback } = require('./buzzheavier-manager');
    return await resolveBuzzheavierDownloadFallback(targetUrl);
  } catch (fallbackError) {
    attempts.push(`Fallback HTML: ${String(fallbackError?.message || fallbackError).split('\n')[0]}`);
  }

  throw new Error(`No se pudo resolver Buzzheavier | ${attempts.join(' | ')}`);
}

async function downloadFileWithSession(url, destPath, referer, redirectCount = 0) {
  const { net } = require('electron');
  const MAX_REDIRECTS = 10;

  return new Promise((resolve, reject) => {
    const req = net.request({
      url,
      method: 'GET',
      useSessionCookies: true
    });

    req.setHeader('User-Agent', HOSTER_USER_AGENT);
    //Chromium bloque (`ERR_BLOCKED_BY_CLIENT`) un référent de page de partage
    //vers le CDN : le référent du catalogue est celui qui passe.
    req.setHeader('Referer', HOSTER_REFERER);
    req.setHeader('Accept', '*/*');

    req.on('response', (response) => {
      const statusCode = response.statusCode;

      // Manejar redirecciones (301, 302, 303, 307, 308)
      if ([301, 302, 303, 307, 308].includes(statusCode)) {
        const redirectUrl = response.headers.location;
        if (!redirectUrl) {
          return reject(new Error(`Redirect (${statusCode}) sin Location header`));
        }

        if (redirectCount >= MAX_REDIRECTS) {
          return reject(new Error(`Demasiadas redirecciones (${MAX_REDIRECTS})`));
        }

        // Cerrar respuesta actual y seguir redirección
        response.on('data', () => {});
        response.on('end', () => {});
        response.on('error', () => {});

        return downloadFileWithSession(redirectUrl, destPath, referer, redirectCount + 1)
          .then(resolve)
          .catch(reject);
      }

      if (statusCode !== 200) {
        return reject(new Error(`Download failed (HTTP ${statusCode})`));
      }

      const stream = fs.createWriteStream(destPath);
      response.on('data', (chunk) => {
        stream.write(chunk);
      });
      response.on('end', () => {
        stream.end();
        resolve(destPath);
      });
      response.on('error', (err) => {
        stream.destroy();
        reject(err);
      });

      // Manejar cierre abrupto del servidor
      response.on('aborted', () => {
        stream.destroy();
        reject(new Error('Conexión cerrada por el servidor durante la descarga'));
      });
    });

    req.on('error', (err) => {
      // Limpiar archivo parcial si existe
      try {
        if (fs.existsSync(destPath)) {
          fs.unlinkSync(destPath);
        }
      } catch {
        // Ignorar errores de limpieza
      }
      reject(err);
    });

    req.end();
  });
}

module.exports = {
  resolveBuzzheavierDownload,
  resolveBuzzheavierWithSession,
  downloadFileWithSession,
  getBuzzheavierCookies,
  createBuzzheavierWindow,
  runBuzzheavierPythonResolver,
  isBuzzheavierUrl,
  isDirectDownloadUrl
};
