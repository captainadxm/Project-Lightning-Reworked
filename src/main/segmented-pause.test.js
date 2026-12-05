'use strict';

/**
 * Pause du téléchargement segmenté (segmented-downloader.js)
 *   1. pause via shouldAbort (sans signal) : rejet rapide, sockets fermées, plus aucun octet écrit
 *   2. reprise : seules les plages manquantes sont redemandées, fichier identique
 *   3. pause via AbortSignal : rejet rapide
 * Lancer : node src/main/segmented-pause.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { downloadSegmented, hasSegmentCheckpoint, segCheckpointPath } = require('./downloads/managers/segmented-downloader');

const TOTAL = 24 * 1024 * 1024;
const DATA = crypto.randomBytes(TOTAL);

//Serveur local : Range supporté, débit lent réglable, comptage des octets servis.
function startServer() {
  const state = { slow: true, sent: 0, open: 0, requests: 0, starts: [] };
  const server = http.createServer((req, res) => {
    state.requests += 1;
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Number(m[2]) : TOTAL - 1;
    if (!(m && m[2] === '0')) state.starts.push(start);
    res.writeHead(m ? 206 : 200, {
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${TOTAL}`,
      'Accept-Ranges': 'bytes'
    });
    state.open += 1;
    let pos = start;
    let closed = false;
    res.on('close', () => { closed = true; state.open -= 1; });
    const pump = () => {
      if (closed) return;
      if (pos > end) { res.end(); return; }
      const size = state.slow ? 16 * 1024 : 1024 * 1024;
      const chunk = DATA.subarray(pos, Math.min(end + 1, pos + size));
      pos += chunk.length;
      state.sent += chunk.length;
      const ok = res.write(chunk);
      const next = () => setTimeout(pump, state.slow ? 25 : 0);
      if (ok) next(); else res.once('drain', next);
    };
    pump();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, state, url: `http://127.0.0.1:${server.address().port}/file.bin` })));
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seg-pause-'));
  const tempPath = path.join(dir, 'file.bin.part');
  const { server, state, url } = await startServer();
  let failures = 0;
  const check = async (name, fn) => {
    try { await fn(); console.log(`  ok  ${name}`); } catch (e) { failures += 1; console.log(`  FAIL ${name}\n       ${e && e.stack || e}`); }
  };

  console.log('segmented-downloader : pause / reprise');

  await check('pause via shouldAbort : rejet < 2 s, sockets fermées, disque figé', async () => {
    let paused = '';
    const run = downloadSegmented({
      directUrl: url, totalLength: TOTAL, tempPath,
      shouldAbort: () => paused, minSize: 1024, maxSegments: 8, targetSegmentBytes: 1024 * 1024
    });
    await wait(800);
    assert.ok(state.open > 0, 'des connexions doivent être ouvertes');
    const flippedAt = Date.now();
    paused = 'paused';
    let error = null;
    try { await run; } catch (e) { error = e; }
    const took = Date.now() - flippedAt;
    assert.ok(error && error.name === 'AbortError', `AbortError attendue, reçu ${error && error.message}`);
    assert.ok(took < 2000, `rejet trop lent : ${took} ms`);
    await wait(300);
    assert.strictEqual(state.open, 0, `${state.open} socket(s) encore ouvertes`);
    const sizeAfter = fs.statSync(tempPath).size;
    const sentAfter = state.sent;
    const hashAfter = crypto.createHash('sha1').update(fs.readFileSync(tempPath)).digest('hex');
    await wait(700);
    assert.strictEqual(fs.statSync(tempPath).size, sizeAfter, 'le .part a grossi après la pause');
    assert.strictEqual(crypto.createHash('sha1').update(fs.readFileSync(tempPath)).digest('hex'), hashAfter, 'le .part a changé après la pause');
    assert.strictEqual(state.sent, sentAfter, 'le serveur envoie encore après la pause');
    assert.ok(hasSegmentCheckpoint(tempPath, TOTAL), 'point de contrôle attendu après la pause');
    console.log(`       (rejet en ${took} ms, ${(sentAfter / 1048576).toFixed(1)} Mo reçus avant pause)`);
  });

  await check('reprise : plages manquantes seulement, fichier identique', async () => {
    const saved = JSON.parse(fs.readFileSync(segCheckpointPath(tempPath), 'utf8'));
    const already = saved.segments.reduce((sum, seg) => sum + seg.received, 0);
    assert.ok(already > 0, 'le point de contrôle doit contenir des octets');
    state.slow = false;
    state.starts = [];
    const res = await downloadSegmented({
      directUrl: url, totalLength: TOTAL, tempPath, resume: true,
      shouldAbort: () => '', minSize: 1024, maxSegments: 8, targetSegmentBytes: 1024 * 1024
    });
    assert.ok(res.ok, `reprise échouée : ${res.reason}`);
    assert.ok(DATA.equals(fs.readFileSync(tempPath)), 'contenu différent après reprise');
    //aucune requête ne doit repartir dans une plage déjà écrite
    for (const start of state.starts) {
      const inside = saved.segments.some((seg) => seg.received > 0 && start >= seg.start && start < seg.start + seg.received);
      assert.ok(!inside, `plage déjà écrite redemandée à l'offset ${start}`);
    }
    assert.ok(!state.starts.includes(0) || saved.segments[0].received === 0, 'reprise repartie de zéro');
    assert.ok(!fs.existsSync(segCheckpointPath(tempPath)), 'le point de contrôle doit disparaître après succès');
    console.log(`       (${(already / 1048576).toFixed(1)} Mo repris, ${state.starts.length} plages redemandées)`);
  });

  await check('pause via AbortSignal : rejet < 2 s, sockets fermées', async () => {
    state.slow = true;
    fs.rmSync(tempPath, { force: true });
    const controller = new AbortController();
    const run = downloadSegmented({
      directUrl: url, totalLength: TOTAL, tempPath, signal: controller.signal,
      minSize: 1024, maxSegments: 8, targetSegmentBytes: 1024 * 1024
    });
    await wait(600);
    const t0 = Date.now();
    controller.abort();
    let error = null;
    try { await run; } catch (e) { error = e; }
    assert.ok(error && error.name === 'AbortError', 'AbortError attendue');
    assert.ok(Date.now() - t0 < 2000, 'rejet trop lent');
    await wait(300);
    assert.strictEqual(state.open, 0, 'sockets encore ouvertes');
  });

  server.close();
  server.closeAllConnections?.();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failures ? `\n${failures} échec(s)` : '\nTous les tests passent');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
