'use strict';

//Hôtes derrière le défi Cloudflare : `fetch` de Node y reçoit toujours un 403
//(empreinte TLS), même avec le bon cookie. Le téléchargement doit passer par
//la session Electron, comme la résolution du lien.
const PROTECTED_HOST_RE = /(^|\.)(bzzhr\.(co|to)|buzzheavier\.com|fuckingfast\.(co|net))$/i;
//Les CDN de la famille ne sont pas derrière le défi : `fetch` de Node y passe
//et la segmentation multi-connexions reste disponible.
const CDN_HOST_RE = /(^|\.)(xh\.ax|fafda\.to|dl\.fuckingfast\.co|ts\.fuckingfast\.net|ts\.buzzheavier\.com|ts\.bzzhr\.(co|to))$/i;

function isSessionOnlyHost(url) {
  try {
    const host = new URL(String(url)).hostname;
    if (CDN_HOST_RE.test(host)) return false;
    return PROTECTED_HOST_RE.test(host);
  } catch {
    return false;
  }
}

//Adaptateur minimal de `fetch` au-dessus de `net.request` : mêmes champs
//(`ok`, `status`, `headers.get`, `body` Web Stream), donc le reste de
//`downloadFile` (progression, reprise, écriture) est inchangé.
function sessionFetch(url, { headers = {}, signal } = {}) {
  const { net } = require('electron');

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    let req;
    try {
      req = net.request({ url, method: 'GET', useSessionCookies: true });
    } catch (error) {
      fail(error);
      return;
    }

    for (const [key, value] of Object.entries(headers || {})) {
      try { req.setHeader(key, value); } catch { /*en-tête refusé*/ }
    }

    const abort = () => {
      try { req.abort(); } catch { /*ignore*/ }
      fail(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    };
    if (signal) {
      if (signal.aborted) { abort(); return; }
      signal.addEventListener('abort', abort, { once: true });
    }

    req.on('response', (response) => {
      const headerMap = new Map();
      for (const [key, value] of Object.entries(response.headers || {})) {
        headerMap.set(String(key).toLowerCase(), Array.isArray(value) ? value.join(', ') : String(value));
      }

      const body = new ReadableStream({
        start(controller) {
          response.on('data', (chunk) => {
            try { controller.enqueue(new Uint8Array(chunk)); } catch { /*flux fermé*/ }
          });
          response.on('end', () => {
            try { controller.close(); } catch { /*ignore*/ }
          });
          response.on('error', (error) => {
            try { controller.error(error); } catch { /*ignore*/ }
          });
        },
        cancel() {
          try { req.abort(); } catch { /*ignore*/ }
        }
      });

      settled = true;
      resolve({
        ok: response.statusCode >= 200 && response.statusCode < 300,
        status: response.statusCode,
        headers: { get: (name) => headerMap.get(String(name).toLowerCase()) ?? null },
        body
      });
    });

    req.on('error', fail);
    req.end();
  });
}

module.exports = {
  isSessionOnlyHost,
  sessionFetch
};
