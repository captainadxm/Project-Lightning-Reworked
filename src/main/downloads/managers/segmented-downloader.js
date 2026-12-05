'use strict';

// ═══════════════════════════════════════════════════════════════
// TÉLÉCHARGEMENT SEGMENTÉ  ([design], module ajouté)
//
// Une source HTTP unique bride souvent chaque connexion : ouvrir plusieurs
// plages en parallèle multiplie le débit sans changer d'hébergeur.
//
// CE QUI PROTÈGE LE FICHIER :
//   - la plage demandée n'est acceptée que si le serveur renvoie exactement
//     l'offset attendu (206 + Content-Range cohérent). Un serveur qui ignore
//     `Range` renvoie 200 : on refuse et l'appelant reprend en flux simple ;
//   - chaque écriture est positionnée à l'offset de la plage et contrôlée
//     (écriture partielle => erreur, jamais de compteur optimiste) ;
//   - aucune plage ne peut écrire au-delà de sa fin ;
//   - à la fin, chaque segment doit avoir livré exactement sa longueur et le
//     fichier sur disque doit faire la taille annoncée.
// Une connexion interrompue reprend à l'offset réellement écrit, sans
// redemander ce qui est déjà sur le disque.
// ═══════════════════════════════════════════════════════════════

const fs = require('fs');
const http = require('http');
const https = require('https');
const { isSessionOnlyHost } = require('../session-fetch');

const MAX_REDIRECTS = 5;
const PROBE_TIMEOUT_MS = 15000;
const CONNECT_TIMEOUT_MS = 12000;
const IDLE_TIMEOUT_MS = 8000;
const SEGMENT_ATTEMPTS = 8;
const PROGRESS_INTERVAL_MS = 400;

const HTTP_AGENT = new http.Agent({ keepAlive: true, maxSockets: 256 });
const HTTPS_AGENT = new https.Agent({ keepAlive: true, maxSockets: 256 });

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

//[correctif pause] attente interrompue dès l'annulation
function sleepUnlessAborted(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

// ─── Point de contrôle (reprise après pause) ───────────────────────────
//Le .part segmenté est troué : seul ce fichier dit quelles plages sont écrites.
const SEG_CHECKPOINT_EXT = '.seg.json';
const segCheckpointPath = (tempPath) => `${tempPath}${SEG_CHECKPOINT_EXT}`;

function loadSegmentCheckpoint(tempPath, totalLength) {
  try {
    if (!tempPath || !totalLength || !fs.existsSync(tempPath)) return null;
    const data = JSON.parse(fs.readFileSync(segCheckpointPath(tempPath), 'utf8'));
    if (!data || data.v !== 1 || Number(data.totalLength) !== Number(totalLength)) return null;
    const list = (Array.isArray(data.segments) ? data.segments : [])
      .map((seg) => ({ start: Number(seg?.start), end: Number(seg?.end), received: Number(seg?.received) }))
      .sort((a, b) => a.start - b.start);
    if (!list.length) return null;
    //Les plages doivent couvrir tout le fichier, sans trou ni chevauchement.
    let expected = 0;
    for (const seg of list) {
      if (![seg.start, seg.end, seg.received].every(Number.isInteger)) return null;
      if (seg.start !== expected || seg.end < seg.start || seg.end >= totalLength) return null;
      if (seg.received < 0 || seg.received > seg.end - seg.start + 1) return null;
      expected = seg.end + 1;
    }
    if (expected !== totalLength) return null;
    return list.map((seg, index) => ({
      index, start: seg.start, end: seg.end, received: seg.received, pos: seg.start + seg.received, active: false
    }));
  } catch {
    return null;
  }
}

function hasSegmentCheckpoint(tempPath, totalLength) {
  return Boolean(loadSegmentCheckpoint(tempPath, totalLength));
}

function clearSegmentCheckpoint(tempPath) {
  try { fs.unlinkSync(segCheckpointPath(tempPath)); } catch { /*absent*/ }
}

async function saveSegmentCheckpoint(tempPath, totalLength, segments) {
  const payload = JSON.stringify({
    v: 1,
    totalLength,
    segments: segments.map((seg) => ({ start: seg.start, end: seg.end, received: seg.received }))
  });
  const file = segCheckpointPath(tempPath);
  await fs.promises.writeFile(`${file}.tmp`, payload, 'utf8');
  await fs.promises.rename(`${file}.tmp`, file);
}

function abortError(reason) {
  const error = new Error(reason || 'aborted');
  error.name = 'AbortError';
  error.abortReason = reason || 'aborted';
  return error;
}

function parseContentRange(value) {
  if (!value) return null;
  const match = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(String(value));
  if (!match) return null;
  return {
    start: Number(match[1]),
    end: Number(match[2]),
    total: match[3] === '*' ? 0 : Number(match[3])
  };
}

function openNodeRequest(targetUrl, { method = 'GET', headers = {}, signal, timeoutMs = CONNECT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (error) {
      reject(error);
      return;
    }
    const isHttp = parsed.protocol === 'http:';
    const transport = isHttp ? http : https;
    const onAbort = () => request.destroy(abortError('aborted'));
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const request = transport.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || undefined,
      path: `${parsed.pathname}${parsed.search}`,
      method,
      headers,
      agent: isHttp ? HTTP_AGENT : HTTPS_AGENT
    }, (response) => {
      cleanup();
      resolve({
        request,
        response,
        setIdleTimeout: (ms) => request.setTimeout(ms),
        resetIdleTimeout: () => undefined,
        destroy: () => request.destroy()
      });
    });

    request.setTimeout(timeoutMs, () => request.destroy(new Error('expiration de la connexion')));
    request.on('error', (error) => {
      cleanup();
      reject(error);
    });
    if (signal) {
      if (signal.aborted) {
        cleanup();
        request.destroy(abortError('aborted'));
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }
    request.end();
  });
}

function openElectronRequest(targetUrl, { method = 'GET', headers = {}, signal, timeoutMs = CONNECT_TIMEOUT_MS, stopOnCdnRedirect = false } = {}) {
  const { net } = require('electron');

  return new Promise((resolve, reject) => {
    let settled = false;
    let idleMs = 0;
    let connectTimer = null;
    let idleTimer = null;
    let req = null;

    const clearTimers = () => {
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    };
    const onAbort = () => {
      clearTimers();
      try { req?.abort(); } catch { /*ignore*/ }
      if (!settled) {
        settled = true;
        reject(abortError('aborted'));
      }
    };
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    try {
      req = net.request({ url: targetUrl, method, useSessionCookies: true });
    } catch (error) {
      cleanup();
      reject(error);
      return;
    }

    for (const [key, value] of Object.entries(headers || {})) {
      try { req.setHeader(key, value); } catch { /*en-tête refusé*/ }
    }

    connectTimer = setTimeout(() => {
      try { req.abort(); } catch { /*ignore*/ }
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error('expiration de la connexion'));
      }
    }, timeoutMs);

    if (stopOnCdnRedirect) {
      req.on('redirect', (_statusCode, _method, redirectUrl) => {
        if (redirectUrl && !isSessionOnlyHost(redirectUrl) && !settled) {
          settled = true;
          clearTimers();
          cleanup();
          try { req.abort(); } catch { /*ignore*/ }
          resolve({ redirectedUrl: redirectUrl });
        }
      });
    }

    req.on('response', (response) => {
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      cleanup();
      if (settled) return;
      settled = true;

      const armIdle = () => {
        if (idleTimer) clearTimeout(idleTimer);
        if (idleMs > 0) {
          idleTimer = setTimeout(() => {
            try { req.abort(); } catch { /*ignore*/ }
            response.emit('error', new Error('expiration de la connexion'));
          }, idleMs);
        }
      };

      response.once('end', clearTimers);
      response.once('error', clearTimers);

      resolve({
        request: req,
        response,
        status: response.statusCode || 0,
        setIdleTimeout: (ms) => {
          idleMs = ms;
          armIdle();
        },
        resetIdleTimeout: armIdle,
        destroy: () => {
          clearTimers();
          try { req.abort(); } catch { /*ignore*/ }
        }
      });
    });

    req.on('error', (error) => {
      clearTimers();
      cleanup();
      if (!settled) {
        settled = true;
        reject(error);
      }
    });

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    req.end();
  });
}

async function openFollowingRedirects(targetUrl, options = {}, redirects = MAX_REDIRECTS) {
  if (options.useSession) {
    return openElectronRequest(targetUrl, options);
  }
  const opened = await openNodeRequest(targetUrl, options);
  const status = opened.response.statusCode || 0;
  const location = opened.response.headers.location;
  if (location && [301, 302, 303, 307, 308].includes(status) && redirects > 0) {
    opened.response.on('error', () => undefined);
    opened.response.resume();
    const nextUrl = new URL(location, targetUrl).toString();
    return openFollowingRedirects(nextUrl, options, redirects - 1);
  }
  return { ...opened, status };
}

function discardResponse(response, destroyFn) {
  if (!response) return;
  response.on('error', () => undefined);
  if (typeof destroyFn === 'function') {
    try { destroyFn(); return; } catch { /*ignore*/ }
  }
  if (typeof response.destroy === 'function') {
    try { response.destroy(); return; } catch { /*ignore*/ }
  }
  if (typeof response.resume === 'function') {
    try { response.resume(); } catch { /*ignore*/ }
  }
}

/**
 * Lit une réponse morceau par morceau, en série, avec contre-pression :
 * le flux réseau est mis en pause tant que le disque n'a pas suivi, pour
 * que la mémoire ne gonfle jamais. Se termine aussi si la connexion se
 * ferme sans `end` ni `error` (socket coupée de notre côté).
 */
function consumeResponse(response, onChunk) {
  return new Promise((resolve, reject) => {
    let writeChain = Promise.resolve();
    let queued = 0;
    let paused = false;
    let settled = false;
    let ended = false;

    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const finish = () => {
      writeChain.then(() => {
        if (settled) return;
        settled = true;
        resolve();
      }, fail);
    };

    response.on('data', (chunk) => {
      if (settled) return;
      queued += 1;
      if (queued >= 32 && !paused && typeof response.pause === 'function') {
        paused = true;
        response.pause();
      }
      writeChain = writeChain.then(() => {
        if (!settled) return onChunk(chunk);
      }).then(() => {
        queued -= 1;
        if (paused && queued <= 8 && typeof response.resume === 'function') {
          paused = false;
          response.resume();
        }
      }).catch(fail);
    });

    response.on('end', () => {
      ended = true;
      finish();
    });
    response.on('error', fail);
    response.on('close', () => {
      if (ended) return;
      //Fermée sans `end` : on laisse les écritures en cours se terminer puis
      //l'appelant décide (segment complet => succès, sinon reprise).
      writeChain.then(() => fail(new Error('connexion fermée')), fail);
    });
    //[correctif pause] net.request d'Electron coupé : 'aborted' sans 'close'.
    response.on('aborted', () => {
      if (ended) return;
      writeChain.then(() => fail(new Error('connexion interrompue')), fail);
    });
  });
}

/**
 * Plan initial : une plage par connexion, de tailles égales.
 * Le partage dynamique (vol de travail) fait ensuite le reste.
 */
function planSegments(totalLength, { minSize = 8 * 1024 * 1024, maxSegments = 16, targetSegmentBytes = 8 * 1024 * 1024 } = {}) {
  if (!totalLength || totalLength < minSize) return null;
  const count = Math.min(maxSegments, Math.max(2, Math.ceil(totalLength / targetSegmentBytes)));
  const size = Math.ceil(totalLength / count);
  const segments = [];
  for (let index = 0; index < count; index += 1) {
    const start = index * size;
    if (start >= totalLength) break;
    segments.push({ index, start, end: Math.min(totalLength - 1, start + size - 1), received: 0, pos: start, active: false });
  }
  return segments;
}

//Une plage n'est coupée en deux que s'il lui reste au moins 2 × ce volume.
const MIN_SPLIT_BYTES = 512 * 1024;
const HARD_STATUS = new Set([401, 403, 404, 410]);

/**
 * Téléchargement multi-connexions avec vol de travail :
 *   - N connexions démarrent chacune sur 1/N du fichier ;
 *   - une connexion qui a fini prend la moitié restante de la plage la plus
 *     en retard : la fin du fichier ne traîne jamais sur une seule socket lente ;
 *   - un lien expiré (403/404/410) est renouvelé via `refreshUrl` sans perdre
 *     ce qui est déjà écrit.
 *
 * @returns {Promise<{ok:boolean, reason?:string, received?:number, segments?:number}>}
 *          `ok:false` = le serveur ne permet pas le découpage, l'appelant
 *          reprend en un seul flux. Une annulation lève une AbortError.
 */
async function downloadSegmented({
  directUrl,
  headers = {},
  totalLength,
  tempPath,
  signal,
  shouldAbort,
  onProgress,
  useSession = false,
  minSize = 8 * 1024 * 1024,
  maxSegments = 16,
  targetSegmentBytes = 8 * 1024 * 1024,
  refreshUrl = null,
  resume = false
}) {
  const abortReason = () => (typeof shouldAbort === 'function' ? String(shouldAbort() || '') : '');
  const isAborted = () => Boolean(abortReason() || signal?.aborted);
  const checkAborted = () => {
    if (isAborted()) throw abortError(abortReason() || 'aborted');
  };

  const planned = planSegments(totalLength, { minSize, maxSegments, targetSegmentBytes });
  if (!planned) {
    clearSegmentCheckpoint(tempPath);
    return { ok: false, reason: 'fichier trop petit pour le découpage' };
  }
  const workerCount = planned.length;
  //[correctif pause] reprise : les plages déjà écrites ne sont pas redemandées.
  const restored = resume ? loadSegmentCheckpoint(tempPath, totalLength) : null;
  const segments = restored || planned;

  //[correctif pause] annulation locale : pause (shouldAbort) ou signal parent
  //=> toutes les sockets ouvertes sont détruites, même en plein flux.
  const local = new AbortController();
  const liveRequests = new Set();
  const stopAll = () => {
    if (!local.signal.aborted) local.abort();
    for (const opened of liveRequests) {
      try { opened.destroy(); } catch { /*ignore*/ }
    }
  };
  const onParentAbort = () => stopAll();
  if (signal?.aborted) stopAll();
  else signal?.addEventListener('abort', onParentAbort, { once: true });
  const abortPoll = setInterval(() => { if (isAborted()) stopAll(); }, 200);
  abortPoll.unref?.();
  const releaseAbort = () => {
    clearInterval(abortPoll);
    signal?.removeEventListener('abort', onParentAbort);
  };
  try {
    return await runSegmented();
  } finally {
    releaseAbort();
  }

  async function runSegmented() {

  let activeUrl = directUrl;
  let activeUseSession = Boolean(useSession || isSessionOnlyHost(directUrl));

  // ── Sonde : le serveur honore-t-il vraiment les plages ? ────────────────
  let probe = await openFollowingRedirects(activeUrl, {
    headers: { ...headers, Range: 'bytes=0-0' },
    timeoutMs: PROBE_TIMEOUT_MS,
    signal: local.signal,
    useSession: activeUseSession,
    stopOnCdnRedirect: activeUseSession
  });
  if (probe?.redirectedUrl) {
    activeUrl = probe.redirectedUrl;
    activeUseSession = false;
    probe = await openFollowingRedirects(activeUrl, {
      headers: { ...headers, Range: 'bytes=0-0' },
      timeoutMs: PROBE_TIMEOUT_MS,
      signal: local.signal,
      useSession: false
    });
  }
  const probeRange = parseContentRange(probe.response?.headers?.['content-range']);
  discardResponse(probe.response, probe.destroy);
  if (probe.status !== 206 || !probeRange || probeRange.start !== 0) {
    clearSegmentCheckpoint(tempPath);
    return { ok: false, reason: `plages non supportées (HTTP ${probe.status})` };
  }
  if (probeRange.total && probeRange.total !== totalLength) {
    //Le serveur annonce une autre taille : ce n'est pas le fichier attendu.
    clearSegmentCheckpoint(tempPath);
    return { ok: false, reason: `taille différente (${probeRange.total} au lieu de ${totalLength})` };
  }
  checkAborted();

  // ── Renouvellement du lien (jeton CDN expiré) ───────────────────────────
  let refreshing = null;
  let refreshCount = 0;
  const renewUrl = async (failedUrl) => {
    if (typeof refreshUrl !== 'function') return false;
    if (activeUrl !== failedUrl) return true; //déjà renouvelé par une autre connexion
    if (!refreshing) {
      if (refreshCount >= 4) return false;
      refreshCount += 1;
      refreshing = (async () => {
        try {
          const next = await refreshUrl();
          if (next && typeof next === 'string') {
            activeUrl = next;
            activeUseSession = Boolean(useSession || isSessionOnlyHost(next));
            return true;
          }
        } catch { /*renouvellement impossible*/ }
        return false;
      })().finally(() => { setTimeout(() => { refreshing = null; }, 0); });
    }
    return refreshing;
  };

  //Reprise : 'r+' garde les plages écrites ; sinon fichier neuf.
  const fileHandle = await fs.promises.open(tempPath, restored ? 'r+' : 'w');
  const WRITE_BUFFER_BYTES = 1024 * 1024;
  const startedAt = Date.now();
  let received = segments.reduce((sum, seg) => sum + seg.received, 0);
  let lastEmit = 0;
  let openConnections = 0;
  const speedWindow = [];

  const emit = (force = false) => {
    if (isAborted()) return; //[correctif pause] plus de progression après la pause
    const now = Date.now();
    if (!force && (now - lastEmit) < PROGRESS_INTERVAL_MS) return;
    lastEmit = now;
    speedWindow.push({ t: now, bytes: received });
    while (speedWindow.length > 2 && (now - speedWindow[0].t) > 3000) speedWindow.shift();
    const oldest = speedWindow[0];
    const span = (now - oldest.t) / 1000;
    if (typeof onProgress === 'function') {
      onProgress({
        received,
        total: totalLength,
        speedBps: span > 0 ? (received - oldest.bytes) / span : 0,
        connections: openConnections
      });
    }
  };

  const writeAt = async (buffer, position) => {
    let written = 0;
    while (written < buffer.length) {
      const { bytesWritten } = await fileHandle.write(buffer, written, buffer.length - written, position + written);
      if (!bytesWritten) throw new Error('écriture disque incomplète');
      written += bytesWritten;
    }
  };

  const remainingOf = (seg) => seg.end - seg.pos + 1;
  const isDone = (seg) => seg.received >= (seg.end - seg.start + 1);

  //Choisit le travail d'une connexion libre : une plage jamais commencée,
  //sinon la moitié de la plage active la plus en retard.
  const takeWork = () => {
    const idle = segments.find((seg) => !seg.active && !isDone(seg));
    if (idle) return idle;
    let victim = null;
    for (const seg of segments) {
      if (!seg.active || isDone(seg)) continue;
      if (!victim || remainingOf(seg) > remainingOf(victim)) victim = seg;
    }
    if (!victim || remainingOf(victim) < MIN_SPLIT_BYTES * 2) return null;
    const half = Math.floor(remainingOf(victim) / 2);
    const mid = victim.pos + (remainingOf(victim) - half);
    const stolen = { index: segments.length, start: mid, end: victim.end, received: 0, pos: mid, active: false };
    victim.end = mid - 1; //la connexion en cours s'arrêtera ici (borne lue à chaque morceau)
    segments.push(stolen);
    return stolen;
  };

  const runSegment = async (segment) => {
    let attempt = 0;
    while (!isDone(segment)) {
      checkAborted();
      const offset = segment.start + segment.received;
      segment.pos = offset;
      const urlUsed = activeUrl;
      let writtenThisRequest = 0;
      let opened = null;
      try {
        opened = await openFollowingRedirects(urlUsed, {
          //Le CDN ignore la borne haute et envoie jusqu'à la fin : on demande
          //une plage ouverte et on coupe nous-mêmes à `segment.end`, ce qui
          //permet aussi d'allonger/raccourcir la plage en cours de route.
          headers: { ...headers, Range: `bytes=${offset}-` },
          timeoutMs: CONNECT_TIMEOUT_MS,
          signal: local.signal,
          useSession: activeUseSession
        });
        liveRequests.add(opened);
        if (local.signal.aborted) opened.destroy();
        const { response, status } = opened;
        opened.setIdleTimeout(IDLE_TIMEOUT_MS);

        if (status !== 206) {
          discardResponse(response, opened.destroy);
          const err = new Error(`segment ${segment.index}: HTTP ${status}`);
          err.httpStatus = status;
          throw err;
        }

        const range = parseContentRange(response.headers?.['content-range']);
        if (!range || range.start !== offset) {
          discardResponse(response, opened.destroy);
          //Le serveur a réécrit la plage : écrire à l'aveugle corromprait le
          //fichier, on abandonne le découpage.
          return { fatal: `plage incohérente (attendu ${offset}, reçu ${range ? range.start : 'aucune'})` };
        }

        openConnections += 1;
        let counted = true;
        const uncount = () => {
          if (counted) { counted = false; openConnections = Math.max(0, openConnections - 1); }
        };

        let bufferedPos = offset;
        let pendingChunks = [];
        let pendingBytes = 0;
        let reachedEnd = false;

        const flushPending = async () => {
          if (!pendingBytes) return;
          const batch = pendingChunks.length === 1 ? pendingChunks[0] : Buffer.concat(pendingChunks, pendingBytes);
          const writePos = bufferedPos;
          pendingChunks = [];
          pendingBytes = 0;
          await writeAt(batch, writePos);
          bufferedPos += batch.length;
          writtenThisRequest += batch.length;
          segment.received += batch.length;
          received += batch.length;
          emit();
        };

        try {
          await consumeResponse(response, async (chunk) => {
            if (reachedEnd) return;
            checkAborted();
            opened.resetIdleTimeout();
            const remaining = segment.end - segment.pos + 1;
            if (remaining <= 0) {
              reachedEnd = true;
              await flushPending();
              discardResponse(response, opened.destroy);
              return;
            }
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            const slice = buffer.length > remaining ? buffer.subarray(0, remaining) : buffer;
            segment.pos += slice.length;
            pendingChunks.push(slice);
            pendingBytes += slice.length;
            if (segment.pos > segment.end) {
              reachedEnd = true;
              await flushPending();
              //Le reste du flux appartient à une autre plage : on coupe.
              discardResponse(response, opened.destroy);
              return;
            }
            if (pendingBytes >= WRITE_BUFFER_BYTES) await flushPending();
          });
          await flushPending();
        } catch (streamErr) {
          await flushPending().catch(() => undefined);
          if (!isDone(segment)) throw streamErr;
        } finally {
          uncount();
        }

        if (!isDone(segment)) throw new Error(`segment ${segment.index}: flux interrompu`);
        return undefined;
      } catch (error) {
        if (isAborted()) throw abortError(abortReason() || 'aborted');
        if (error?.name === 'AbortError' || local.signal.aborted) throw error;
        if (writtenThisRequest > 0) {
          //La connexion a livré des octets : on reprend juste après, sans délai.
          attempt = 0;
          continue;
        }
        if (HARD_STATUS.has(error?.httpStatus)) {
          //Jeton CDN expiré : on renouvelle le lien et on reprend à l'offset écrit.
          const renewed = await renewUrl(urlUsed);
          if (renewed) continue;
        }
        attempt += 1;
        if (attempt >= SEGMENT_ATTEMPTS) {
          return { fatal: `segment ${segment.index}: ${error?.message || error} (après ${attempt} essais)` };
        }
        await sleepUnlessAborted(Math.min(1000 * attempt, 6000), local.signal);
      } finally {
        if (opened) liveRequests.delete(opened);
      }
    }
    return undefined;
  };

  let keepCheckpoint = false;
  try {
    emit(true);
    let fatalFailure = null;
    let workerError = null;
    const workers = Array.from({ length: workerCount }, async () => {
      try {
        while (!fatalFailure) {
          checkAborted();
          const segment = takeWork();
          if (!segment) return;
          segment.active = true;
          let res;
          try {
            res = await runSegment(segment);
          } finally {
            segment.active = false;
          }
          if (res?.fatal) {
            fatalFailure = res.fatal;
            stopAll();
            return;
          }
        }
      } catch (error) {
        if (!workerError) workerError = error;
        stopAll();
      }
    });
    //[correctif pause] aucune écriture ne doit survivre à la fermeture du
    //fichier ni au point de contrôle : on attend tous les ouvriers.
    await Promise.all(workers);
    if (isAborted()) {
      await fileHandle.sync().catch(() => undefined);
      await saveSegmentCheckpoint(tempPath, totalLength, segments).catch(() => undefined);
      keepCheckpoint = true;
      throw abortError(abortReason() || 'aborted');
    }
    if (fatalFailure) return { ok: false, reason: fatalFailure };
    if (workerError) throw workerError;

    //Un vol de travail tardif peut laisser une plage non prise : on finit.
    const leftovers = segments.filter((seg) => !isDone(seg));
    for (const seg of leftovers) {
      seg.active = true;
      let res;
      try {
        res = await runSegment(seg);
      } catch (error) {
        if (isAborted()) {
          await fileHandle.sync().catch(() => undefined);
          await saveSegmentCheckpoint(tempPath, totalLength, segments).catch(() => undefined);
          keepCheckpoint = true;
        }
        throw error;
      } finally {
        seg.active = false;
      }
      if (res?.fatal) return { ok: false, reason: res.fatal };
    }

    await fileHandle.sync().catch(() => undefined);
    const stat = await fileHandle.stat();
    const delivered = segments.reduce((sum, seg) => sum + seg.received, 0);
    if (delivered !== totalLength || stat.size !== totalLength) {
      return { ok: false, reason: `segments incomplets (${delivered}/${totalLength}, disque ${stat.size})` };
    }

    emit(true);
    return {
      ok: true,
      received,
      segments: segments.length,
      elapsedMs: Date.now() - startedAt
    };
  } finally {
    await fileHandle.close().catch(() => undefined);
    //Seule une pause garde le point de contrôle (succès/échec => .part non fiable).
    if (!keepCheckpoint) clearSegmentCheckpoint(tempPath);
  }
  }
}

module.exports = {
  downloadSegmented,
  planSegments,
  hasSegmentCheckpoint,
  clearSegmentCheckpoint,
  segCheckpointPath
};
