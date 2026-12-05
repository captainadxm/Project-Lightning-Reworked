const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { app } = require('electron');

// ═══════════════════════════════════════════════════════════════
// GOFILE MANAGER
// Maneja el nuevo sistema de tokens dinámicos de Gofile
// ═══════════════════════════════════════════════════════════════

const GOFILE = {
  apiBase: 'https://api.gofile.io',
  websiteUrl: 'https://gofile.io/',
  websiteTokenScriptUrls: [
    'https://gofile.io/js/wt.obf.js',
    'https://gofile.io/dist/js/wt.obf.js',
  ],
  alternateCdnBaseUrl: 'https://gofilecdn.eu.cc',
  alternateCdnProbeTimeoutMs: 5000,
  alternateCdnProbeTtlMs: 15000,
  alternateCdnProbeCache: new Map(),
  pageSize: 1000,
  cacheVersion: 1,
  timeoutMs: 15000,
  language: 'en-US',
  userAgent: process.env.GOFILE_USER_AGENT || process.env.GF_USERAGENT || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  configuredToken: process.env.GOFILE_TOKEN?.trim() || process.env.GF_TOKEN?.trim() || null,
  token: process.env.GOFILE_TOKEN?.trim() || process.env.GF_TOKEN?.trim() || null,
  websiteTokenSecret: null,
  websiteTokenSecretPromise: null,
  authorizePromise: null,
};

// ═══════════════════════════════════════════════════════════════
// UTILIDADES
// ═══════════════════════════════════════════════════════════════

function getCachePath() {
  try {
    return path.join(app.getPath('userData'), 'gofile-guest-token.json');
  } catch {
    return path.join(require('os').tmpdir(), 'gofile-guest-token.json');
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status) {
  return [408, 425, 429, 500, 502, 503, 504].includes(status);
}

async function fetchWithTimeout(url, init = {}, timeoutMs = GOFILE.timeoutMs) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const externalSignal = init.signal;
  const abortFromExternalSignal = () => controller.abort(externalSignal.reason);

  if (externalSignal?.aborted) {
    abortFromExternalSignal();
  } else {
    externalSignal?.addEventListener('abort', abortFromExternalSignal, { once: true });
  }

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      if (externalSignal?.aborted) throw error;
      throw new Error(`Request timed out: ${init.method || 'GET'} ${url}`);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', abortFromExternalSignal);
  }
}

// ═══════════════════════════════════════════════════════════════
// EXTRACCIÓN DEL SECRETO DEL TOKEN (NUEVO SISTEMA)
// ═══════════════════════════════════════════════════════════════

function extractWebsiteTokenSecret(script) {
  let rawHashInput;
  const probeUserAgent = 'HydraGofileUserAgent';
  const probeLanguage = 'HydraGofileLanguage';
  const probeToken = 'HydraGofileToken';
  const navigator = {
    userAgent: probeUserAgent,
    language: probeLanguage,
  };

  const context = vm.createContext({
    appdata: {},
    crypto: crypto.webcrypto,
    console: {
      error: () => {},
      log: () => {},
      warn: () => {},
    },
    Date,
    Math,
    navigator,
    URLSearchParams,
    window: {
      crypto: crypto.webcrypto,
      location: {
        hostname: 'gofile.io',
        search: '',
      },
      navigator,
    },
  });

  // 1. EJECUTAR EL SCRIPT PARA CARGARLO EN EL CONTEXTO
  vm.runInContext(script, context, { timeout: 1000 });

  if (typeof context.generateWT !== 'function') {
    throw new Error('Gofile WT generator was not found');
  }

  // 2. INYECTAR EL "SPY" PARA INTERCEPTAR EL HASH
  context._sha256 = (input) => {
    rawHashInput = String(input);
    return '0'.repeat(64);
  };

  // 3. EJECUTAR EL GENERADOR CON UN TOKEN DE PRUEBA
  vm.runInContext(`generateWT(${JSON.stringify(probeToken)})`, context, {
    timeout: 1000,
  });

  if (!rawHashInput) {
    throw new Error('Gofile WT generator did not hash any input');
  }

  // 4. EXTRAER EL SECRETO DEL INPUT CAPTURADO
  const expectedPrefix = `${probeUserAgent}::${probeLanguage}::${probeToken}::`;
  if (!rawHashInput.startsWith(expectedPrefix)) {
    throw new Error('Gofile WT generator format is unsupported');
  }

  const [, ...secretParts] = rawHashInput
    .slice(expectedPrefix.length)
    .split('::');
  const secret = secretParts.join('::').trim();

  if (!secret) {
    throw new Error('Gofile WT secret was empty');
  }

  return secret;
}

async function discoverWebsiteTokenScriptUrl() {
  try {
    const response = await fetchWithTimeout(GOFILE.websiteUrl, {
      method: 'GET',
      headers: {
        'User-Agent': GOFILE.userAgent,
        Accept: 'text/html,application/xhtml+xml',
      },
    });

    if (!response.ok) return undefined;

    const html = await response.text();
    const match = html.match(
      /<script[^>]+src=["']([^"']*wt[^"'/]*\.js)["']/i
    );

    if (!match) return undefined;

    const scriptUrl = new URL(match[1], GOFILE.websiteUrl);
    const websiteHostname = new URL(GOFILE.websiteUrl).hostname;
    const isWebsiteHost =
      scriptUrl.hostname === websiteHostname ||
      scriptUrl.hostname.endsWith(`.${websiteHostname}`);

    if (scriptUrl.protocol !== 'https:' || !isWebsiteHost) {
      console.warn(`[Gofile] Ignoring WT script URL outside the Gofile origin: ${scriptUrl.href}`);
      return undefined;
    }

    return scriptUrl.href;
  } catch (error) {
    console.warn('[Gofile] Failed to discover WT script URL', error?.message || error);
    return undefined;
  }
}

async function fetchWebsiteTokenScript(url) {
  const response = await fetchWithTimeout(url, {
    method: 'GET',
    headers: {
      'User-Agent': GOFILE.userAgent,
      Accept: 'application/javascript, text/javascript, */*;q=0.8',
      Referer: GOFILE.websiteUrl,
    },
  });

  if (!response.ok) {
    throw new Error(`Failed to load Gofile WT script: ${response.status}`);
  }

  const script = await response.text();

  if (script.trimStart().startsWith('<')) {
    throw new Error(`Gofile WT script URL returned markup: ${url}`);
  }

  return script;
}

async function getWebsiteTokenSecret() {
  if (GOFILE.websiteTokenSecret) return GOFILE.websiteTokenSecret;
  if (GOFILE.websiteTokenSecretPromise) return GOFILE.websiteTokenSecretPromise;

  GOFILE.websiteTokenSecretPromise = (async () => {
    const discoveredUrl = await discoverWebsiteTokenScriptUrl();
    const urls = [
      ...new Set(
        discoveredUrl
          ? [discoveredUrl, ...GOFILE.websiteTokenScriptUrls]
          : GOFILE.websiteTokenScriptUrls
      ),
    ];

    let lastError;

    for (const url of urls) {
      try {
        const secret = extractWebsiteTokenSecret(
          await fetchWebsiteTokenScript(url)
        );
        console.log(`[Gofile] Loaded website token secret from ${url}`);
        return secret;
      } catch (error) {
        lastError = error;
        console.warn(`[Gofile] Failed to load WT script from ${url}`, error?.message || error);
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('Failed to load Gofile WT script');
  })()
    .then((secret) => {
      GOFILE.websiteTokenSecret = secret;
      return secret;
    })
    .finally(() => {
      GOFILE.websiteTokenSecretPromise = null;
    });

  return GOFILE.websiteTokenSecretPromise;
}

async function generateWebsiteToken(accountToken) {
  const websiteTokenSecret = await getWebsiteTokenSecret();
  const timeSlot = Math.floor(Date.now() / 1000 / 14400);
  const raw = `${GOFILE.userAgent}::${GOFILE.language}::${accountToken}::${timeSlot}::${websiteTokenSecret}`;
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function hashPassword(password) {
  const trimmed = String(password || '').trim();
  if (/^[a-f0-9]{64}$/i.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return crypto.createHash('sha256').update(trimmed).digest('hex');
}

function getBaseHeaders(accountToken) {
  const headers = {
    'User-Agent': GOFILE.userAgent,
    'Accept-Encoding': 'gzip',
    Accept: 'application/json',
    Connection: 'keep-alive',
    Origin: 'https://gofile.io',
    Referer: 'https://gofile.io/',
  };

  if (accountToken) {
    headers.Authorization = `Bearer ${accountToken}`;
  }

  return headers;
}

// ═══════════════════════════════════════════════════════════════
// GESTIÓN DE TOKENS DE INVITADO (CON CACHÉ)
// ═══════════════════════════════════════════════════════════════

async function loadCachedGuestToken() {
  try {
    const cachePath = getCachePath();
    if (!fs.existsSync(cachePath)) return undefined;

    const text = fs.readFileSync(cachePath, 'utf-8');
    const parsed = JSON.parse(text);
    const token = parsed?.token?.trim();

    if (!token) return undefined;

    console.log('[Gofile] Loaded cached guest token');
    return token;
  } catch {
    return undefined;
  }
}

async function persistGuestToken(token) {
  const payload = {
    version: GOFILE.cacheVersion,
    token,
    createdAt: Date.now(),
  };

  try {
    const cachePath = getCachePath();
    fs.writeFileSync(cachePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
    console.log('[Gofile] Persisted guest token cache');
  } catch (error) {
    console.warn('[Gofile] Failed to persist guest token cache', error?.message || error);
  }
}

async function createGuestToken() {
  const requestHeaders = {
    ...getBaseHeaders(),
    'X-Website-Token': await generateWebsiteToken(''),
    'X-BL': GOFILE.language,
  };

  console.log('[Gofile] Creating guest token');

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetchWithTimeout(`${GOFILE.apiBase}/accounts`, {
      method: 'POST',
      headers: requestHeaders,
    });

    const payload = await response.json().catch(() => ({}));

    if (payload?.status === 'ok' && payload?.data?.token) {
      console.log('[Gofile] Guest token created');
      await persistGuestToken(payload.data.token);
      return payload.data.token;
    }

    if (
      attempt < 2 &&
      (payload?.status === 'error-rateLimit' ||
        isRetryableStatus(response.status))
    ) {
      await sleep(2 ** attempt * 1000);
      continue;
    }

    throw new Error(
      `Account creation failed: ${payload?.status || response.status}`
    );
  }

  throw new Error('Account creation failed after all retries');
}

async function clearCachedGuestToken() {
  try {
    await fs.promises.unlink(getCachedGuestTokenPath());
  } catch { /*absent : rien à faire*/ }
}

async function gofileAuthorize(forceRefresh = false) {
  if (GOFILE.configuredToken) return GOFILE.configuredToken;
  if (!forceRefresh && GOFILE.token) return GOFILE.token;

  if (!forceRefresh && GOFILE.authorizePromise) {
    return GOFILE.authorizePromise;
  }

  GOFILE.authorizePromise = (async () => {
    if (!forceRefresh) {
      const cachedToken = await loadCachedGuestToken();
      if (cachedToken) {
        GOFILE.token = cachedToken;
        return cachedToken;
      }
    }

    const token = await createGuestToken();
    GOFILE.token = token;
    return token;
  })().finally(() => {
    GOFILE.authorizePromise = null;
  });

  return GOFILE.authorizePromise;
}

// ═══════════════════════════════════════════════════════════════
// CDN ALTERNATIVO
// ═══════════════════════════════════════════════════════════════

function pruneAlternateCdnProbeCache() {
  const now = Date.now();
  for (const [key, value] of GOFILE.alternateCdnProbeCache) {
    if (value.expiresAt <= now) {
      GOFILE.alternateCdnProbeCache.delete(key);
    }
  }
}

async function probeAlternateCdn(id, signal) {
  const downloadUrl = `${GOFILE.alternateCdnBaseUrl}/${encodeURIComponent(id)}`;

  console.log(`[Gofile] Checking alternate CDN downloader for ${id}`);

  try {
    const response = await fetchWithTimeout(
      downloadUrl,
      {
        method: 'GET',
        headers: {
          'User-Agent': GOFILE.userAgent,
          Accept: '*/*',
          Range: 'bytes=0-0',
        },
        signal,
      },
      GOFILE.alternateCdnProbeTimeoutMs
    );

    await response.body?.cancel().catch(() => undefined);

    if (!response.ok) {
      console.log(
        `[Gofile] Alternate CDN unavailable for ${id}: ${response.status}; falling back to official downloader`
      );
      return null;
    }

    const contentType = (response.headers.get('content-type') || '')
      .toLowerCase()
      .trim();
    const looksLikeErrorBody = [
      'text/html',
      'application/xhtml',
      'text/plain',
      'application/json',
    ].some((type) => contentType.includes(type));

    if (looksLikeErrorBody) {
      console.log(
        `[Gofile] Alternate CDN returned a non-file response for ${id} (${contentType || 'no content-type'}); falling back to official downloader`
      );
      return null;
    }

    console.log(`[Gofile] Using alternate CDN downloader for ${id}`);
    return downloadUrl;
  } catch (error) {
    if (signal?.aborted) throw error;
    console.warn(
      `[Gofile] Alternate CDN check failed for ${id}; falling back to official downloader`,
      error?.message || error
    );
    return null;
  }
}

async function getAlternateCdnDownloadLinkIfAvailable(id, signal) {
  const cached = GOFILE.alternateCdnProbeCache.get(id);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }

  const result = await probeAlternateCdn(id, signal);

  GOFILE.alternateCdnProbeCache.set(id, {
    result,
    expiresAt: Date.now() + GOFILE.alternateCdnProbeTtlMs,
  });
  pruneAlternateCdnProbeCache();

  return result;
}

// ═══════════════════════════════════════════════════════════════
// CONTENIDO (CON PAGINACIÓN)
// ═══════════════════════════════════════════════════════════════

function statusToMessage(status, context) {
  switch (status) {
    case 'error-notFound':
      return `Content not found: ${context}`;
    case 'error-notPremium':
      return 'Gofile denied access with error-notPremium for this request/content.';
    case 'error-passwordRequired':
      return `Content ${context} requires a password.`;
    case 'error-passwordWrong':
      return `Password is incorrect for content ${context}.`;
    case 'error-wrongToken':
    case 'error-notAuthenticated':
      return 'The Gofile token is invalid or expired.';
    default:
      return `Gofile API returned ${status} for ${context}.`;
  }
}

function accessErrorMessage(data, contentId) {
  if (data?.password === true) {
    if (data?.passwordStatus === 'passwordRequired') {
      return `Content ${contentId} is password protected.`;
    }
    if (data?.passwordStatus === 'passwordWrong') {
      return `Password for content ${contentId} is incorrect.`;
    }
  }

  if (data?.public === false) {
    return `Content ${contentId} is private.`;
  }

  if (typeof data?.expire === 'number') {
    return `Content ${contentId} has expired.`;
  }

  return `Content ${contentId} is not accessible.`;
}

async function getContentPage(id, accountToken, page, password, signal) {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(GOFILE.pageSize),
    sortField: 'createTime',
    sortDirection: '-1',
  });

  if (password) {
    params.set('password', hashPassword(password));
  }

  const requestHeaders = {
    ...getBaseHeaders(accountToken),
    'X-Website-Token': await generateWebsiteToken(accountToken),
    'X-BL': GOFILE.language,
  };

  const response = await fetchWithTimeout(
    `${GOFILE.apiBase}/contents/${id}?${params.toString()}`,
    {
      method: 'GET',
      headers: requestHeaders,
      signal,
    }
  );

  const payload = await response.json().catch(() => ({}));

  if (payload?.status === 'error-rateLimit' || response.status === 429) {
    throw new Error(
      'RATE_LIMIT:Gofile rate limit reached. Please enable a VPN and try again in a few minutes.'
    );
  }

  if (payload?.status !== 'ok' || !payload?.data) {
    throw new Error(statusToMessage(payload?.status || 'unknown', id));
  }

  if (payload?.data?.canAccess === false) {
    throw new Error(accessErrorMessage(payload.data, id));
  }

  return {
    status: payload.status,
    data: payload.data,
    metadata: payload.metadata,
  };
}

async function parseLinksRecursively(id, accountToken, password, signal, visitedFolders = new Set()) {
  if (visitedFolders.has(id)) return null;
  visitedFolders.add(id);

  console.log(`[Gofile] Fetching content ${id}`);

  const firstPage = await getContentPage(id, accountToken, 1, password, signal);
  const totalPages = Math.max(1, firstPage.metadata?.totalPages || 1);
  const pages = [firstPage.data];

  for (let page = 2; page <= totalPages; page += 1) {
    console.log(`[Gofile] Fetching content ${id} page ${page}/${totalPages}`);
    pages.push(
      (await getContentPage(id, accountToken, page, password, signal)).data
    );
  }

  for (const content of pages) {
    if (content?.type === 'file') {
      return content?.link || null;
    }

    if (content?.type !== 'folder') {
      throw new Error('Unsupported content type');
    }

    const children = Object.values(content?.children || {});
    for (const child of children) {
      if (child?.type === 'file' && child?.link) {
        console.log(`[Gofile] Found file in content ${id}`);
        return child.link;
      }

      if (child?.type === 'folder') {
        if (child?.canAccess === false) {
          console.warn(`[Gofile] Skipping inaccessible folder ${child.id}`);
          continue;
        }

        const nestedLink = await parseLinksRecursively(
          child.id,
          accountToken,
          password,
          signal,
          visitedFolders
        );

        if (nestedLink) {
          return nestedLink;
        }
      }
    }
  }

  return null;
}

function isLikelyTokenAuthError(error) {
  if (!(error instanceof Error)) return false;

  const message = error.message.toLowerCase();
  return (
    message.includes('invalid or expired') ||
    message.includes('notauthenticated') ||
    message.includes('wrongtoken') ||
    message.includes('badtoken') ||
    message.includes('notpremium') ||
    message.includes('denied access') ||
    message.includes('authorization')
  );
}

// ═══════════════════════════════════════════════════════════════
// MÉTODOS PRINCIPALES
// ═══════════════════════════════════════════════════════════════

function parseGoFileId(url) {
  const text = String(url || '');
  const match = text.match(/gofile\.io\/d\/([a-zA-Z0-9]+)/i);
  if (match) return match[1];
  const alt = text.match(/gofile\.io\/\?c=([a-zA-Z0-9]+)/i);
  return alt ? alt[1] : null;
}

async function getGoFileDirectLink(contentId, password, signal) {
  console.log(`[Gofile] Resolving download link for content ${contentId}`);

  //Un jeton de compte (variable d'environnement) ne peut pas être régénéré :
  //seul le jeton invité est renouvelable.
  let token = await gofileAuthorize();
  let link;

  try {
    link = await parseLinksRecursively(contentId, token, password, signal);
  } catch (error) {
    if (GOFILE.configuredToken || !isLikelyTokenAuthError(error)) {
      throw error;
    }

    //Le jeton invité en cache peut être expiré : on le supprime du disque et on
    //en demande un neuf. Sans la purge de GOFILE.token, gofileAuthorize()
    //renverrait l'ancien jeton et le repli ne servirait à rien.
    console.warn('[Gofile] Guest token rejected; purging cache and requesting a fresh one');
    await clearCachedGuestToken();
    GOFILE.token = null;
    token = await gofileAuthorize(true);
    link = await parseLinksRecursively(contentId, token, password, signal);
  }

  if (!link) {
    throw new Error('No file links found in folder contents');
  }

  console.log(`[Gofile] Download link resolved for content ${contentId}`);
  return link;
}

async function checkGoFileContentExists(contentId) {
  let token = await gofileAuthorize();

  try {
    // getContentPage ya lanza un error si el contenido no es accesible,
    // así que si llega aquí, el contenido existe.
    await getContentPage(contentId, token, 1);
    return true;
  } catch (error) {
    if (GOFILE.configuredToken || !isLikelyTokenAuthError(error)) {
      return false;
    }

    console.warn('[Gofile] Guest token rejected; refreshing and retrying');
    token = await gofileAuthorize(true);
    try {
      await getContentPage(contentId, token, 1);
      return true;
    } catch {
      return false;
    }
  }
}

function getGoFileCookieHeader() {
  return GOFILE.token ? { Cookie: `accountToken=${GOFILE.token}` } : {};
}

async function checkDownloadUrl(url) {
  const token = await gofileAuthorize();
  const response = await fetchWithTimeout(url, {
    method: 'HEAD',
    headers: {
      Cookie: `accountToken=${token}`,
    },
  });

  if (response.status === 429) {
    throw new Error(
      'RATE_LIMIT:Gofile rate limit reached. Please enable a VPN and try again in a few minutes.'
    );
  }

  if (!response.ok) {
    throw new Error(`Failed to validate download URL: ${response.status}`);
  }

  console.log(`[Gofile] Download URL HEAD check returned ${response.status}`);
  return response;
}

module.exports = {
  parseGoFileId,
  getGoFileDirectLink,
  checkGoFileContentExists,
  getGoFileCookieHeader,
  checkDownloadUrl,
  getAlternateCdnDownloadLinkIfAvailable,
};