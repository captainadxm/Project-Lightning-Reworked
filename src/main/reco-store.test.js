const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseVDF, extrairePlaytimes, fusionnerPlaytimes, creerStore, lireVigilance, lireSessions } = require('./reco-store');

(async () => {
  // Parseur VDF : guillemets, échappements, commentaires, conditions, casse, clés en double
  const vdf = `
"UserLocalConfigStore"
{
  // commentaire
  "Software"
  {
    "Valve"
    {
      "Steam"
      {
        "Apps"
        {
          "570"
          {
            "LastPlayed"   "1700000000"
            "Playtime"     "6000"
            "cloud" { "last_sync_state" "synchronized" }
          }
          "730" [$WIN32]
          {
            "Playtime"  "120"
          }
          "12345" { "name" "Jeu \\"cité\\"" }
        }
      }
    }
  }
}`;
  const arbre = parseVDF(vdf);
  assert.strictEqual(arbre.UserLocalConfigStore.Software.Valve.Steam.Apps['570'].Playtime, '6000');
  assert.strictEqual(arbre.UserLocalConfigStore.Software.Valve.Steam.Apps['12345'].name, 'Jeu "cité"');
  const pts = extrairePlaytimes(arbre);
  assert.deepStrictEqual(pts.find((p) => p.appid === 570), { appid: 570, minutes: 6000, lastPlayed: 1700000000 * 1000 });
  assert.strictEqual(pts.find((p) => p.appid === 730).minutes, 120);
  assert.ok(!pts.some((p) => p.appid === 12345), 'jeu sans temps ignoré');

  // Tolérance : texte tronqué / vide / clés dupliquées fusionnées
  assert.doesNotThrow(() => parseVDF('"a" { "b" { "c" "1"'));
  assert.deepStrictEqual(parseVDF(''), {});
  assert.deepStrictEqual(parseVDF('"a" { "x" "1" } "a" { "y" "2" }'), { a: { x: '1', y: '2' } });
  assert.deepStrictEqual(extrairePlaytimes({}), []);

  // Fusion entre comptes : max
  const fus = fusionnerPlaytimes([[{ appid: 1, minutes: 10, lastPlayed: 5 }], [{ appid: 1, minutes: 30, lastPlayed: 2 }, { appid: 2, minutes: 1, lastPlayed: 0 }]]);
  assert.deepStrictEqual(fus[0], { appid: 1, minutes: 30, lastPlayed: 5 });
  assert.strictEqual(fus.length, 2);

  // Persistance du profil
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reco-test-'));
  const fichier = path.join(dir, 'reco-profile.json');
  let s = creerStore(fichier);
  assert.deepStrictEqual(s.getProfile().ratings, {});
  assert.strictEqual(s.setRating({ igdbId: 1942, rating: 5, name: 'The Witcher 3' }).ok, true);
  assert.strictEqual(s.setRating({ igdbId: 'abc', rating: 5 }).ok, false);
  assert.strictEqual(s.setRating({ igdbId: 7, rating: 9 }).ok, false);
  s.setRating({ igdbId: 7, rating: 1 });
  s.setRating({ igdbId: 7, rating: 0 });                     // 0 = retrait
  s.dismiss({ igdbId: 99, name: 'FIFA' });
  s.dismiss({ igdbId: 99 });
  s.dismiss({ igdbId: 100 });
  s.undismiss({ igdbId: 100 });
  assert.strictEqual(s.setTaste({ key: 'theme:19', value: 1 }).ok, true);
  assert.strictEqual(s.setTaste({ key: 'evil:1', value: 1 }).ok, false);
  s.setTaste({ key: 'genre:14', value: -1 });
  s.setCache({ key: 'list', value: { items: [1, 2] }, ttlMs: 60000 });
  s.setCache({ key: 'old', value: 1, ttlMs: 1000 });
  assert.ok(!fs.existsSync(fichier + '.tmp'), 'écriture atomique : pas de .tmp résiduel');

  s = creerStore(fichier);                                    // relecture depuis le disque
  const prof = s.getProfile();
  assert.deepStrictEqual(prof.ratings, { 1942: 5 });
  assert.deepStrictEqual(prof.dismissed, [99]);
  assert.deepStrictEqual(prof.tastes, { 'theme:19': 1, 'genre:14': -1 });
  assert.strictEqual(prof.names[1942], 'The Witcher 3');
  assert.ok(prof.rev >= 8, 'révision incrémentée à chaque changement');
  assert.ok(!('cache' in prof), 'le profil public ne contient pas le cache');
  assert.deepStrictEqual(s.getCache({ key: 'list' }), { items: [1, 2] });
  assert.strictEqual(s.getCache({ key: 'absent' }), null);

  // Élagage : le fichier reste sous 2 Mo
  const gros = 'x'.repeat(300 * 1024);
  for (let i = 0; i < 10; i++) s.setCache({ key: `g${i}`, value: gros, ttlMs: 60000 });
  assert.ok(fs.statSync(fichier).size < 2 * 1024 * 1024, 'fichier élagué sous 2 Mo');
  assert.strictEqual(s.getCache({ key: 'g9' }), gros, 'les entrées récentes sont gardées');
  assert.strictEqual(s.getCache({ key: 'g0' }), null, 'les plus anciennes sont supprimées');

  // Fichier corrompu : profil vide, pas d'exception
  fs.writeFileSync(fichier, '{pas du json');
  assert.deepStrictEqual(creerStore(fichier).getProfile().ratings, {});

  // Ma liste (hero-feed.json)
  const hf = path.join(dir, 'hero-feed.json');
  fs.writeFileSync(hf, JSON.stringify({ vigilancia: [{ tipo: 'igdb', id: 52189, nombre: 'GTA VI' }, { tipo: 'x', id: 1 }] }));
  assert.deepStrictEqual(lireVigilance(hf).map((v) => v.id), [52189]);
  assert.deepStrictEqual(lireVigilance(path.join(dir, 'absent.json')), []);

  // v2 : horodatages, préférences, journal (anneau), modèle et bandits
  s = creerStore(path.join(dir, 'v2.json'));
  s.setRating({ igdbId: 5, rating: 4 });
  s.dismiss({ igdbId: 6 });
  let pv = s.getProfile();
  assert.ok(pv.ratedAt[5] > 0 && pv.dismissedAt[6] > 0, 'horodatages note / refus');
  assert.deepStrictEqual(pv.prefs, { pop: 0, window: 'all' });
  assert.strictEqual(s.setPrefs({ pop: 0.3, window: '5y' }).ok, true);
  assert.strictEqual(s.setPrefs({ window: 'jamais' }).ok, false);
  assert.strictEqual(s.setPrefs({ pop: 'x' }).ok, false);
  s.setPrefs({ pop: 9 });
  assert.deepStrictEqual(s.getProfile().prefs, { pop: 0.5, window: '5y' }, 'λpop borné');
  s.undismiss({ igdbId: 6 });
  assert.ok(!(6 in s.getProfile().dismissedAt));
  const t0 = Date.now() - 1000;
  const lot = Array.from({ length: 300 }, (_, i) => ({ t: t0 + i, k: i % 2 ? 'imp' : 'det', id: 1000 + i, pos: i % 12, row: 'main', x: i % 10 === 3 ? 1 : 0, pad: 0 }));
  const rev0 = s.getProfile().rev;
  assert.strictEqual(s.logEvents({ events: [...lot, { t: t0, k: 'evil', id: 1 }, { t: 5, k: 'imp', id: 2 }, { t: t0, k: 'imp', id: -3 }] }).n, 300, 'événements invalides rejetés');
  assert.strictEqual(s.getProfile().rev, rev0, 'le journal ne change pas la révision');
  for (let i = 0; i < 20; i++) s.logEvents({ events: lot });
  const appris = s.getLearn();
  assert.strictEqual(appris.events.length, 5000, 'anneau ≤ 5000');
  assert.deepStrictEqual(Object.keys(appris.events[0]).sort(), ['id', 'k', 'pad', 'pos', 'row', 't', 'x']);
  assert.strictEqual(appris.model, null);
  assert.strictEqual(s.setLearn({ model: { w: [1, 2], b: 0, n: 1 } }).ok, false, 'modèle invalide refusé');
  assert.strictEqual(s.setLearn({ model: { w: [1, 1.3, 0.5, 0, 0.2, 0.4, 0.6, 0.1], b: -3, n: 250 } }).ok, false, 'ancien modèle à 8 poids écarté (v3)');
  s.setLearn({ model: { w: [1, 1.3, 0.5, 0, 0.2, 0.4, 0.6, 0.1, 0.5], b: -3, n: 250 }, bandit: { clusters: { 'genre:5': { s: 2, f: 3, t: 1 }, 'bad key': { s: 1, f: 1 } }, rows: { ctx: { s: 1, f: 4, t: 1 } } } });
  const relu = creerStore(path.join(dir, 'v2.json')).getLearn();
  assert.strictEqual(relu.model.n, 250);
  assert.deepStrictEqual(Object.keys(relu.bandit.clusters), ['genre:5'], 'clé de bandit invalide filtrée');
  assert.strictEqual(relu.bandit.rows.ctx.f, 4);
  assert.ok(fs.statSync(path.join(dir, 'v2.json')).size < 400 * 1024, 'journal compact');

  // Sessions : lecture seule, échec silencieux
  assert.deepStrictEqual(lireSessions(path.join(dir, 'absent.db')), []);
  let sqlite = null;
  try { sqlite = require('better-sqlite3'); new sqlite(':memory:').close(); } catch { sqlite = null; }
  if (sqlite) {
    const dbf = path.join(dir, 'biblioteca.db');
    const db = new sqlite(dbf);
    db.exec('CREATE TABLE sesiones (id INTEGER PRIMARY KEY, juego_id INTEGER, inicio INTEGER, fin INTEGER, duracion_s INTEGER)');
    const now = Date.now();
    db.prepare('INSERT INTO sesiones (juego_id, inicio, fin, duracion_s) VALUES (?,?,?,?)').run(1, now - 3600e3, now, 3600);
    db.prepare('INSERT INTO sesiones (juego_id, inicio, fin, duracion_s) VALUES (?,?,?,?)').run(2, now - 400 * 864e5, now - 400 * 864e5 + 1e6, 1000);
    db.prepare('INSERT INTO sesiones (juego_id, inicio, fin, duracion_s) VALUES (?,?,?,?)').run(3, now - 7200e3, null, null);
    db.close();
    const ss = lireSessions(dbf, now);
    assert.deepStrictEqual(ss.map((x) => x.juegoId), [3, 1], 'sessions des 365 derniers jours');
    assert.strictEqual(ss[1].dur, 3600);
    console.log('  (sessions SQLite testées)');
  } else console.log('  (better-sqlite3 indisponible sous node : test SQLite sauté, repli [] vérifié)');

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('reco-store tests passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
