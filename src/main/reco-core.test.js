// Test du moteur pur renderer/scripts/reco-core.js (module ES chargé dynamiquement)
const assert = require('assert');
const path = require('path');
const fs = require('fs');

(async () => {
  // package.json en commonjs : on charge le module ES (sans import) via une URL data:
  let src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'scripts', 'reco-core.js'), 'utf8'); if (process.env.RECO_DBG) src = src.replace('c.notes = brut.map(fin);', 'c.notes = brut.map(fin); globalThis.__dbg = c.notes;');
  const core = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
  const now = Date.UTC(2026, 11, 1);
  const an = (y) => Math.floor(Date.UTC(y, 5, 1) / 1000);

  const G = { adv: { id: 31, name: 'Adventure' }, shoot: { id: 5, name: 'Shooter' }, sport: { id: 14, name: 'Sport' }, plat: { id: 8, name: 'Platform' }, puzzle: { id: 9, name: 'Puzzle' }, sim: { id: 13, name: 'Simulator' } };
  const T = { horror: { id: 19, name: 'Horror' }, survival: { id: 21, name: 'Survival' }, scifi: { id: 18, name: 'Science fiction' }, action: { id: 1, name: 'Action' }, sandbox: { id: 33, name: 'Sandbox' }, stealth: { id: 23, name: 'Stealth' }, fantasy: { id: 17, name: 'Fantasy' } };
  const K = { zombie: { id: 501, name: 'zombies' }, gore: { id: 502, name: 'gore' }, football: { id: 601, name: 'football' }, ball: { id: 602, name: 'ball' }, jump: { id: 701, name: 'jumping' } };
  const solo = { id: 1, name: 'Single player' }, multi = { id: 2, name: 'Multiplayer' };
  const tps = { id: 2, name: 'Third person' }, fps = { id: 1, name: 'First person' };

  const jeu = (id, name, o = {}) => core.normaliserJeu({
    id, name, cover: { url: `//images.igdb.com/t_thumb/${id}.jpg` }, first_release_date: o.date || an(2020),
    total_rating: o.r ?? 80, total_rating_count: o.v ?? 300,
    genres: o.g || [], themes: o.t || [], keywords: o.k || [], player_perspectives: o.p || [tps], game_modes: o.m || [solo],
    involved_companies: (o.dev ? [{ developer: true, company: o.dev }] : []),
    franchises: o.f || [], collections: o.c || [], similar_games: o.sim || [], platforms: [6], game_type: 0
  });

  const capcom = { id: 37, name: 'Capcom' }, ea = { id: 1, name: 'EA Sports' };
  // Graines : 80 h sur un survival-horror, 1 ★ sur un jeu de sport
  const re7 = jeu(1, 'Resident Evil 7', { g: [G.adv, G.shoot], t: [T.horror, T.survival], k: [K.zombie, K.gore], dev: capcom, f: [100], sim: [11, 12, 13, 15, 21] });   // similar_games IGDB typiques
  const fifa = jeu(2, 'FIFA 23', { g: [G.sport, G.sim], t: [], k: [K.football, K.ball], m: [solo, multi], dev: ea, f: [200], sim: [31, 32] });

  const candidats = [
    jeu(11, 'Resident Evil 2', { g: [G.adv, G.shoot], t: [T.horror, T.survival], k: [K.zombie, K.gore], dev: capcom, f: [100], r: 92, v: 2500 }),
    jeu(12, 'Resident Evil 3', { g: [G.adv, G.shoot], t: [T.horror, T.survival], k: [K.zombie], dev: capcom, f: [100], r: 84, v: 1500 }),
    jeu(13, 'Dead Space', { g: [G.shoot, G.adv], t: [T.horror, T.scifi, T.survival], k: [K.gore], r: 89, v: 900 }),
    jeu(14, 'The Forest', { g: [G.adv, G.sim], t: [T.horror, T.survival, T.sandbox], k: [], m: [solo, multi], p: [fps], r: 80, v: 400 }),
    jeu(15, 'Alien: Isolation', { g: [G.adv, G.shoot], t: [T.horror, T.stealth, T.scifi], p: [fps], r: 85, v: 1200 }),
    jeu(31, 'FIFA 24', { g: [G.sport, G.sim], k: [K.football, K.ball], m: [solo, multi], dev: ea, f: [200], r: 75, v: 800 }),
    jeu(32, 'eFootball', { g: [G.sport], k: [K.football], m: [solo, multi], f: [201], r: 70, v: 600 }),
    jeu(33, 'NBA 2K24', { g: [G.sport, G.sim], k: [K.ball], m: [solo, multi], r: 78, v: 700 }),
    jeu(41, 'Celeste', { g: [G.plat, G.adv], t: [T.action], k: [K.jump], r: 94, v: 3000 }),
    jeu(42, 'Portal 2', { g: [G.puzzle, G.shoot], t: [T.scifi, T.action], p: [fps], m: [solo, multi], r: 95, v: 5000 }),
    jeu(43, 'Hollow Knight', { g: [G.plat, G.adv], t: [T.fantasy, T.action], r: 92, v: 2800 }),
    jeu(50, 'Unreleased Horror', { g: [G.adv], t: [T.horror, T.survival], date: an(2028) }),
    jeu(51, 'Owned Horror', { g: [G.adv], t: [T.horror, T.survival] })
  ];

  // Poids des graines
  const pj = core.poidsGraine({ hours: 80, lastPlayed: now - 10 * 864e5, now });
  assert.ok(pj.weight > 0.8 && pj.weight <= 1.3, `80 h récentes : poids fort (${pj.weight})`);
  assert.strictEqual(core.poidsGraine({ hours: 3, rating: 1, now }).weight, -1.0, '1 ★ remplace par -1');
  assert.strictEqual(core.poidsGraine({ owned: true, now }).weight, 0.12, 'possédé jamais joué');
  assert.strictEqual(core.poidsGraine({ hours: 0.5, lastPlayed: now - 60 * 864e5, now }).weight, -0.15, 'abandonné');
  assert.strictEqual(core.poidsGraine({ watch: true, now }).weight, 0.45, 'liste');
  assert.ok(core.poidsGraine({ hours: 80, lastPlayed: now, rating: 5, now }).weight > 1.9, '5 ★ s\'ajoute');

  const graines = core.construireGraines({
    library: [{ igdbId: 1, name: 'Resident Evil 7', hours: 80, lastPlayed: now - 10 * 864e5 }, { igdbId: 51, name: 'Owned Horror', hours: 0 }],
    steam: [{ igdbId: 2, minutes: 180, lastPlayed: now - 100 * 864e5 }],
    ratings: { 2: 1 }, names: { 2: 'FIFA 23' }, now
  });
  assert.strictEqual(graines.filter((s) => s.weight > 0)[0].id, 1, 'graine positive la plus forte');
  assert.ok(graines.find((s) => s.id === 2).weight < 0, 'graine négative pour le jeu de sport');

  const metaParId = new Map([[1, re7], [2, fifa], [51, candidats.find((c) => c.id === 51)]]);
  const { items, profil } = core.recommander({ graines, metaParId, candidats, exclus: new Set([51]), now, k: 8, reserve: 0 });
  const ids = items.map((x) => x.id);
  if (process.env.RECO_DBG) for (const n of globalThis.__dbg.sort((a, b) => b.S - a.S)) console.log(n.game.name, 'S=' + n.S.toFixed(3), Object.entries(n.comps).map(([k, v]) => k + '=' + v.toFixed(3)).join(' '));
  console.log('classement :', items.map((x) => `${x.name} ${x.match}% s=${x.score} [${x.reason.type}${x.reason.seedName ? ':' + x.reason.seedName : ''}${x.reason.features ? ':' + x.reason.features.map((f) => f.name).join('·') : ''}]`).join(' | '));

  // Horreur/survie en tête
  const horreur = new Set([11, 12, 13, 14, 15]);
  assert.ok(horreur.has(ids[0]) && horreur.has(ids[1]) && horreur.has(ids[2]), 'les 3 premiers sont horreur/survie');
  // Sport pénalisé : chaque jeu de sport classé après tous les jeux d'horreur présents et après les jeux neutres
  const rang = (id) => (ids.includes(id) ? ids.indexOf(id) : Infinity);
  for (const s of [31, 32, 33]) {
    for (const h of [13, 14, 15]) assert.ok(rang(s) > rang(h), `sport ${s} après horreur ${h}`);
    for (const n of [41, 42, 43]) assert.ok(rang(s) > rang(n), `sport ${s} après neutre ${n}`);
  }
  // Règles dures : ≤ 2 par franchise, jamais deux voisins de la même franchise (RE2/RE3 : franchise 100)
  for (let i = 1; i < items.length; i++) assert.ok(!items[i].groups.some((g) => items[i - 1].groups.includes(g)), 'pas deux voisins de même franchise');
  const parGroupe = {};
  for (const g of items.flatMap((x) => x.groups)) parGroupe[g] = (parGroupe[g] || 0) + 1;
  assert.ok(Object.values(parGroupe).every((n) => n <= 2), '≤ 2 par franchise');
  // Exclusions
  assert.ok(!ids.includes(50), 'non sorti exclu');
  assert.ok(!ids.includes(31), 'clone du jeu noté 1 ★ (FIFA 24) écarté');
  assert.ok(!ids.includes(51), 'possédé exclu');
  assert.ok(!ids.includes(1) && !ids.includes(2), 'graines exclues');
  // Raisons et calibrage
  assert.strictEqual(items[0].reason.type, 'seed');
  assert.strictEqual(items[0].reason.seedName, 'Resident Evil 7');
  assert.strictEqual(items[0].reason.hours, 80);
  assert.ok(items.every((x) => x.match >= 55 && x.match <= 99), 'affinité entre 55 et 99');
  assert.ok(items[0].match >= items[items.length - 1].match, 'affinité décroissante');
  assert.ok(profil.neg.has('genre:14'), 'sport dans le profil négatif');
  assert.ok(!profil.neg.has('mode:1'), 'solo (aussi aimé) non pénalisé');

  // Goûts explicites seuls (démarrage à froid avec puces)
  const froid = core.recommander({ graines: [], candidats, tastes: { 'genre:8': 1 }, now, k: 3, reserve: 0 });
  assert.ok([41, 43].includes(froid.items[0].id), 'goût « Platform » → jeu de plateforme en tête');
  assert.strictEqual(froid.items[0].reason.type, 'tastes');
  // Démarrage à froid total : qualité/popularité
  const vide = core.recommander({ graines: [], candidats, now, k: 3, reserve: 0 });
  assert.ok([42, 41, 43, 11].includes(vide.items[0].id), 'sans graine : jeu très bien noté');

  // MMR : diversité (λ) — deux clones quasi identiques ne passent pas avant un jeu différent
  const stats = core.frequences(candidats);
  assert.ok(core.cosinus(core.vecteur(candidats[0], stats), core.vecteur(candidats[1], stats)) > 0.8);
  assert.strictEqual(core.empreinte({ a: 1 }), core.empreinte({ a: 1 }));
  assert.notStrictEqual(core.empreinte({ a: 1 }), core.empreinte({ a: 2 }));

  // ═══ v2 ══════════════════════════════════════════════════════════════
  const J = 864e5;
  // (b) Étiquettes : abandon, rebond, complétion, note explicite, centile
  const ab = core.etiquette({ h: 1, T: 30, sessions: 3, joursDepuis: 60 });
  assert.strictEqual(ab.kind, 'abandon'); assert.strictEqual(ab.r, -0.3);
  const bo = core.etiquette({ h: 0.3, sessions: 1, joursDepuis: 10 });
  assert.strictEqual(bo.kind, 'bounce'); assert.strictEqual(bo.r, -0.5);
  const fini = core.etiquette({ h: 30, T: 30, sessions: 20, joursDepuis: 5 });
  assert.ok(Math.abs(fini.r - 1) < 1e-9 && fini.comp === 1, 'complété : r = 1');
  assert.ok(Math.abs(core.etiquette({ h: 45, T: 30 }).comp - 1.5) < 1e-9, 'comp plafonné à 1.5');
  assert.strictEqual(core.etiquette({ h: 10, pct: 0.8 }).r, 0.8, 'sans durée de vie : centile');
  const n5 = core.etiquette({ h: 2, note: 5 });
  assert.ok(n5.r === 1 && n5.c === 6 && n5.kind === 'rating', 'note explicite prioritaire');
  assert.ok(Math.abs(core.etiquette({ h: 0.5 }).c - (1 + 2 * Math.log(2))) < 1e-9, 'confiance');
  assert.ok(Math.abs(core.amortir(4, 120, 120) - 2) < 1e-9, 'demi-vie');
  const g2 = core.construireGraines2({
    library: [{ igdbId: 900, hours: 0.8, lastPlayed: now - 60 * J }, { igdbId: 901, hours: 0.2, lastPlayed: now - 5 * J }, { igdbId: 902, hours: 40, lastPlayed: now - 2 * J }],
    sessions: [{ igdbId: 900, start: now - 70 * J, dur: 1800 }, { igdbId: 900, start: now - 60 * J, dur: 1080 }, { igdbId: 901, start: now - 5 * J, dur: 720 }],
    ttb: new Map([[900, 25]]), now
  });
  const gx = (id) => g2.find((s) => s.id === id);
  assert.strictEqual(gx(900).kind, 'abandon'); assert.ok(gx(900).weight < 0);
  assert.strictEqual(gx(901).kind, 'bounce'); assert.ok(gx(901).weight < gx(900).weight);
  assert.ok(gx(902).weight > 5, 'jeu très joué : graine forte');
  assert.deepStrictEqual(core.lireTempsFin({ game_id: 7, normally: 36000, hastily: 18000 }), { id: 7, heures: 10 });
  assert.deepStrictEqual(core.lireTempsFin({ game: { id: 8 }, hastily: 7200, completely: 14400 }), { id: 8, heures: 3 });
  assert.strictEqual(core.lireTempsFin({ game_id: 9 }), null);

  // (a) Joueur de nuit : horreur entre 0 et 6 h, sport l'après-midi → à 1 h l'horreur passe devant, à 14 h le sport
  const horrorSeed = jeu(101, 'Night Horror', { g: [G.adv], t: [T.horror], p: [fps] });
  const sportSeed = jeu(102, 'Day Sport', { g: [G.sport], t: [T.action], p: [fps] });
  const hCand = jeu(103, 'Horror Candidate', { g: [G.adv], t: [T.horror], p: [fps], r: 82, v: 500 });
  const sCand = jeu(104, 'Sport Candidate', { g: [G.sport], t: [T.action], p: [fps], r: 82, v: 500 });
  const jourSemaine = (h, i) => { const d = new Date(2026, 9, 1 + i, h, 0, 0); while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 2); return d.getTime(); };
  const sessionsNuit = [];
  for (let i = 0; i < 30; i++) { sessionsNuit.push({ igdbId: 101, start: jourSemaine(1, i), dur: 7200 }); sessionsNuit.push({ igdbId: 102, start: jourSemaine(14, i), dur: 7200 }); }
  const metaNuit = new Map([[101, horrorSeed], [102, sportSeed]]);
  const grNuit = core.construireGraines2({ library: [{ igdbId: 101, name: 'Night Horror', hours: 60, lastPlayed: now - 2 * J }, { igdbId: 102, name: 'Day Sport', hours: 60, lastPlayed: now - 2 * J }], sessions: sessionsNuit, metaParId: metaNuit, now });
  const aHeure = (h) => core.recommander({ graines: grNuit, metaParId: metaNuit, candidats: [hCand, sCand], sessions: sessionsNuit, contexte: { ms: jourSemaine(h, 40), pad: null }, now, k: 2, reserve: 0, explorer: false });
  const nuitR = aHeure(1), jourR = aHeure(14);
  console.log('01:00 →', nuitR.items.map((x) => `${x.name} ${x.score}`).join(' | '), ' · 14:00 →', jourR.items.map((x) => `${x.name} ${x.score}`).join(' | '));
  assert.strictEqual(nuitR.items[0].id, 103, 'à 1 h : horreur en tête');
  assert.strictEqual(jourR.items[0].id, 104, 'à 14 h : sport en tête');
  assert.ok(nuitR.items.find((x) => x.id === 103).score > jourR.items.find((x) => x.id === 103).score, 'horreur mieux notée la nuit');
  assert.ok(nuitR.contexte.ok && ['theme:19', 'genre:31'].includes(nuitR.contexte.top) && nuitR.contexte.tod === 'nuit', 'contexte de nuit significatif (horreur)');
  const cpN = core.profilContexte(sessionsNuit, metaNuit);
  assert.ok(core.multiplicateurContexte(cpN, hCand, core.bucketDe(jourSemaine(1, 40))).m > 1.2);
  assert.ok(core.multiplicateurContexte(cpN, hCand, core.bucketDe(jourSemaine(14, 40))).m < 0.8);

  // (c) Refus : le jeu refusé pénalise ses similaires (vecteur −1 + similar_games −0.3)
  const seedH = jeu(201, 'Horror Seed', { g: [G.adv], t: [T.horror, T.survival], k: [K.zombie] });
  const refuse = jeu(202, 'Dismissed Horror', { g: [G.adv, G.shoot], t: [T.horror, T.scifi], k: [K.gore], sim: [203] });
  const cA = jeu(203, 'Similar To Dismissed', { g: [G.adv, G.shoot], t: [T.horror, T.scifi], k: [K.gore], r: 86, v: 800 });
  const cB = jeu(204, 'Other Horror', { g: [G.adv], t: [T.horror, T.survival], k: [K.zombie], r: 84, v: 800 });
  const metaR = new Map([[201, seedH], [202, refuse]]);
  const lib = [{ igdbId: 201, name: 'Horror Seed', hours: 30, lastPlayed: now - 3 * J }];
  const avant = core.recommander({ graines: core.construireGraines2({ library: lib, metaParId: metaR, now }), metaParId: metaR, candidats: [cA, cB], now, k: 2, reserve: 0, explorer: false });
  const apres = core.recommander({ graines: core.construireGraines2({ library: lib, dismissed: [202], dismissedAt: { 202: now - J }, metaParId: metaR, now }), metaParId: metaR, candidats: [cA, cB, refuse], now, k: 2, reserve: 0, explorer: false });
  const sc = (r, id) => r.items.find((x) => x.id === id)?.score ?? -Infinity;
  assert.ok(sc(apres, 203) < sc(avant, 203) - 0.1, `refus : similaire pénalisé (${sc(avant, 203)} → ${sc(apres, 203)})`);
  assert.ok(!apres.items.some((x) => x.id === 202), 'jeu refusé exclu');
  assert.ok(apres.items.findIndex((x) => x.id === 204) < Math.max(0, apres.items.findIndex((x) => x.id === 203)) || !apres.items.some((x) => x.id === 203), 'similaire au refus passé derrière');

  // (d) Fatigue : 8 impressions sans clic → masqué 30 jours ; un clic remet le compteur à zéro
  const imps = (id, n, depuis = 0) => Array.from({ length: n }, (_, i) => ({ t: now - (depuis + n - i) * 3600e3, k: 'imp', id }));
  const st = core.statsImpressions(imps(13, 8));
  assert.strictEqual(st.get(13).noclick, 8);
  assert.ok(core.fatigue(st.get(13), now).cache, 'caché après 8 impressions');
  assert.ok(!core.fatigue(st.get(13), now + 31 * J).cache, 'réapparaît après 30 j');
  assert.ok(Math.abs(core.fatigue(core.statsImpressions(imps(13, 5)).get(13), now).mult - Math.pow(0.85, 3)) < 1e-9, '0.85^(n−2)');
  const fat = core.recommander({ graines, metaParId, candidats, exclus: new Set([51]), now, k: 8, reserve: 0, evenements: imps(13, 8) });
  assert.ok(!fat.items.some((x) => x.id === 13), 'Dead Space masqué par la fatigue');
  const clic = core.recommander({ graines, metaParId, candidats, exclus: new Set([51]), now, k: 8, reserve: 0, evenements: [...imps(13, 8, 2), { t: now - 3600e3, k: 'det', id: 13 }] });
  assert.ok(clic.items.some((x) => x.id === 13), 'un clic annule la fatigue');

  // (e) Régression logistique en ligne : les clics suivent sg → son poids monte, fraîcheur (sans effet) baisse
  const rngLR = core.rngSeed(42);
  const exemples = [];
  for (let i = 0; i < 4000; i++) {
    const x = { sim: rngLR(), sg: rngLR(), q: rngLR(), pop: rngLR(), fresh: rngLR(), watch: 0, ctx: 0, explore: 0 };
    const pos = Math.floor(rngLR() * 10);
    const y = rngLR() < 1 / (1 + Math.exp(-(-3 + 4 * x.sg)));
    exemples.push({ x, y, w: y ? core.ipsPoids(pos) : 1 });
  }
  const mod = core.majModele(core.modeleInitial(), exemples);
  console.log('poids appris :', core.COMPOSANTES.map((k, i) => `${k}=${mod.w[i].toFixed(2)}`).join(' '));
  assert.ok(mod.w[1] > core.POIDS_MAIN[1] + 0.2, 'poids sg en hausse');
  assert.ok(mod.w[4] < core.POIDS_MAIN[4], 'poids fraîcheur en baisse');
  assert.strictEqual(mod.n, 4000);
  assert.deepStrictEqual(core.poidsEffectifs({ ...mod, n: 150 }, 0), core.POIDS_MAIN, 'poids manuels avant 200 événements');
  assert.strictEqual(core.poidsEffectifs(mod, 0)[1], mod.w[1], 'poids appris après 200');
  assert.ok(Math.abs(core.poidsEffectifs(null, 0.5)[3] - (core.POIDS_MAIN[3] + 0.5)) < 1e-9, 'λpop ajouté au poids de base');
  assert.strictEqual(core.ipsPoids(0), 1); assert.strictEqual(core.ipsPoids(1000), 10);

  // (f) Calibrage de Steck : mélange des genres proche de l'historique (70 % RPG / 30 % réflexion)
  const it = (id, gid, S) => ({ id, S, game: { id, genres: [{ id: gid }], franchises: [], collections: [], devs: [] }, comps: { sim: 0.5 } });
  const poolC = [...Array.from({ length: 20 }, (_, i) => it(300 + i, 12, 1.0 - i * 0.01)), ...Array.from({ length: 10 }, (_, i) => it(400 + i, 9, 0.92 - i * 0.01))];
  const p = new Map([['genre:12', 0.7], ['genre:9', 0.3]]);
  const cal = core.calibrationSteck(poolC, p, 10);
  const topS = core.appliquerRegles(poolC, 10);
  const klDe = (l) => { const q = new Map(); for (const x of l) q.set(`genre:${x.game.genres[0].id}`, (q.get(`genre:${x.game.genres[0].id}`) || 0) + 1); return core.divergenceKL(p, q, l.length); };
  const puzzles = cal.filter((x) => x.game.genres[0].id === 9).length;
  console.log(`calibrage : ${puzzles}/10 réflexion, KL ${klDe(cal).toFixed(3)} (sans : ${klDe(topS).toFixed(3)})`);
  assert.ok(puzzles >= 2 && puzzles <= 4, 'environ 30 % de réflexion');
  assert.ok(klDe(cal) < klDe(topS), 'KL réduite');
  assert.strictEqual(cal[0].id, 300, 'le meilleur reste en tête');

  // (g) Exploration de Thompson : 2 places sur 10 pour des grappes hors top 5 (RNG à graine)
  const poolT = [...Array.from({ length: 30 }, (_, i) => it(500 + i, 1 + (i % 5), 2 - i * 0.02)), ...[20, 21, 22].flatMap((gid, j) => [it(600 + j * 2, gid, 0.3), it(601 + j * 2, gid, 0.25)])];
  const topT = new Set([1, 2, 3, 4, 5].map((g) => `genre:${g}`));
  const listeT = core.appliquerRegles(poolT, 10);
  const expl = core.insererExploration(listeT, poolT, { top: topT, bandit: {}, rng: core.rngSeed(7), now });
  assert.strictEqual(expl.length, 10);
  const idx = expl.map((x, i) => (x.explore ? i : -1)).filter((i) => i >= 0);
  assert.deepStrictEqual(idx, [3, 7], 'places 4 et 8');
  assert.ok(expl.filter((x) => x.explore).every((x) => !topT.has(x.cluster) && x.comps.explore === 1), 'grappes hors top 5');
  assert.notStrictEqual(expl[3].cluster, expl[7].cluster, 'deux grappes différentes');
  assert.deepStrictEqual(core.insererExploration(listeT, poolT, { top: topT, rng: core.rngSeed(7), now }).map((x) => x.id), expl.map((x) => x.id), 'déterministe');
  const banditFort = { 'genre:20': { s: 60, f: 2, t: now }, 'genre:21': { s: 0, f: 60, t: now }, 'genre:22': { s: 0, f: 60, t: now } };
  assert.strictEqual(core.insererExploration(listeT, poolT, { top: topT, bandit: banditFort, rng: core.rngSeed(3), now })[3].cluster, 'genre:20', 'Thompson suit les succès');
  const bt = core.majBeta({}, 'x', 1, 0, now);
  assert.ok(Math.abs(core.betaDecru(bt.x, now + 10 * J).s - Math.pow(0.98, 10)) < 1e-9, 'décroissance ×0.98/jour');

  // Intention de session, conversions
  const vecsI = new Map([[13, core.vecteurChamps(candidats[2], stats)]]);
  const intent = core.intentionSession([{ t: now - 60e3, k: 'view', id: 13 }, { t: now - 30e3, k: 'trl', id: 13 }], vecsI, now);
  assert.ok(intent.poids >= 2 && intent.topId === 13);
  assert.strictEqual(core.intentionSession([{ t: now - 40 * 60e3, k: 'view', id: 13 }], vecsI, now).poids, 0, 'hors fenêtre de 30 min');
  const conv = core.conversions([{ t: now - 5 * J, k: 'imp', id: 77 }], { library: [{ igdbId: 77, added: now - 2 * J }], sessions: [{ igdbId: 77, start: now - J }] }, now);
  assert.deepStrictEqual(conv.map((e) => e.k).sort(), ['dl', 'lau']);
  assert.strictEqual(core.conversions([{ t: now - 5 * J, k: 'imp', id: 77 }, { t: now - J, k: 'dl', id: 77 }, { t: now - J, k: 'lau', id: 77 }], { library: [{ igdbId: 77, added: now - 2 * J }] }, now).length, 0, 'pas de doublon');
  const ses = core.recommander({ graines, metaParId, candidats, exclus: new Set([51]), now, k: 8, reserve: 0, kRangee: 6,
    evenements: [{ t: now - 60e3, k: 'view', id: 42 }, { t: now - 50e3, k: 'trl', id: 42 }] });
  const rIntent = ses.rows.find((r) => r.key === 'intent');
  assert.ok(!rIntent || rIntent.seedName === 'Portal 2', 'rangée « Parce que tu viens de regarder »');
  assert.ok(ses.rows.length <= 3 && ses.rows[0].key === 'main', '≤ 3 rangées, « Pour toi » en tête');

  // ═══ Régression : profil faible (bibliothèque AAA, ~0 h de jeu) ══════════
  // Retour réel : rangée remplie d'indés d'horreur, simulateurs et visual novels au lieu de jeux reconnus.
  const GR = { shoot: { id: 5, name: 'Shooter' }, plat: { id: 8, name: 'Platform' }, puzzle: { id: 9, name: 'Puzzle' }, racing: { id: 10, name: 'Racing' },
    rpg: { id: 12, name: 'Role-playing (RPG)' }, sim: { id: 13, name: 'Simulator' }, fight: { id: 4, name: 'Fighting' }, hack: { id: 25, name: "Hack and slash/Beat 'em up" },
    adv: { id: 31, name: 'Adventure' }, indie: { id: 32, name: 'Indie' }, vn: { id: 34, name: 'Visual Novel' } };
  const TH = { action: { id: 1, name: 'Action' }, fantasy: { id: 17, name: 'Fantasy' }, scifi: { id: 18, name: 'Science fiction' }, horror: { id: 19, name: 'Horror' },
    survival: { id: 21, name: 'Survival' }, hist: { id: 22, name: 'Historical' }, stealth: { id: 23, name: 'Stealth' }, comedy: { id: 27, name: 'Comedy' },
    drama: { id: 31, name: 'Drama' }, sandbox: { id: 33, name: 'Sandbox' }, open: { id: 38, name: 'Open world' }, erotic: { id: 42, name: 'Erotic' },
    mystery: { id: 43, name: 'Mystery' }, romance: { id: 44, name: 'Romance' } };
  const KW = { crime: { id: 801, name: 'crime' }, heist: { id: 802, name: 'heist' }, city: { id: 803, name: 'open world city' }, western: { id: 804, name: 'western' },
    zombies: { id: 805, name: 'zombies' }, postapo: { id: 806, name: 'post-apocalyptic' }, shorror: { id: 807, name: 'survival horror' }, jump: { id: 808, name: 'jump scare' },
    psy: { id: 809, name: 'psychological horror' }, metroid: { id: 810, name: 'metroidvania' }, soulslike: { id: 811, name: 'soulslike' }, drugs: { id: 812, name: 'drugs' },
    bullet: { id: 813, name: 'bullet hell' }, br: { id: 814, name: 'battle royale' } };
  const FP = { id: 1, name: 'First person' }, TP = { id: 2, name: 'Third person' }, SIDE = { id: 4, name: 'Side view' }, ISO = { id: 3, name: 'Bird view / Isometric' };
  const SOLO = { id: 1, name: 'Single player' }, MULTI = { id: 2, name: 'Multiplayer' }, COOP = { id: 3, name: 'Co-operative' };
  const STU = { rnorth: { id: 9001, name: 'Rockstar North' }, rstudios: { id: 9002, name: 'Rockstar Studios' }, rsd: { id: 9003, name: 'Rockstar San Diego' },
    nd: { id: 9004, name: 'Naughty Dog' }, cherry: { id: 9005, name: 'Team Cherry' }, toby: { id: 9006, name: 'Toby Fox' }, epic: { id: 9007, name: 'Epic Games' },
    cdpr: { id: 9008, name: 'CD Projekt RED' }, ubi: { id: 9009, name: 'Ubisoft Montreal' }, sms: { id: 9010, name: 'Santa Monica Studio' }, sucker: { id: 9011, name: 'Sucker Punch' },
    from: { id: 9012, name: 'FromSoftware' }, supergiant: { id: 9013, name: 'Supergiant Games' }, moon: { id: 9014, name: 'Moon Studios' }, mmg: { id: 9015, name: 'Maddy Makes Games' },
    hangar: { id: 9016, name: 'Hangar 13' }, uf: { id: 9017, name: 'United Front Games' }, capcom: { id: 9018, name: 'Capcom' }, bend: { id: 9019, name: 'Bend Studio' },
    motion: { id: 9020, name: 'Motion Twin' }, indie: { id: 9021, name: 'Petit studio' }, respawn: { id: 9022, name: 'Respawn' }, asobo: { id: 9023, name: 'Asobo' } };
  const jeuR = (id, name, o = {}) => core.normaliserJeu({
    id, name, cover: o.cover === null ? undefined : { url: `//images.igdb.com/t_thumb/${id}.jpg` }, first_release_date: o.date || an(2018),
    total_rating: o.r ?? 0, total_rating_count: o.v ?? 0, hypes: o.hypes || 0,
    genres: o.g || [], themes: o.t || [], keywords: o.k || [], player_perspectives: o.p || [TP], game_modes: o.m || [SOLO],
    involved_companies: (o.dev || []).map((c) => ({ developer: true, company: c })),
    franchises: o.f || [], collections: o.c || [], similar_games: o.sim || [], platforms: [6], game_type: o.type ?? 0
  });
  // Bibliothèque du joueur (métadonnées de type IGDB)
  const ID = { gta6: 1001, gta5: 1020, gta5e: 1021, rdr2: 1022, tlou: 1009, silk: 1030, delta: 1040, fort: 1050, rob: 1060 };
  const C = { cyber: 2001, w3: 2002, mafia: 2003, mafia3: 2004, wd2: 2005, sleep: 2006, unch: 2007, tlou2: 2008, gow: 2009, ghost: 2010, rdr: 2011, gta4: 2012,
    hk: 2013, ori: 2014, celeste: 2015, elden: 2016, hades: 2017, undertale: 2018, deadcells: 2019, days: 2020, re2: 2021, dspace: 2022, apex: 2023, plague: 2024,
    stay: 3001, outlast: 3002, dds2: 3003, summer: 3004, wwh: 3005, pacify: 3006, fears: 3007, gates: 3008, mortuary: 3009, phasmo: 3010, hunie: 3011,
    carmech: 3012, dlc: 3013, ultimate: 3014, nocover: 3015, darkhouse: 3016, motel: 3017, asylum: 3018, cabin: 3019, slender: 3020 };
  const simGTA = [C.wd2, C.sleep, C.mafia3, C.mafia, C.cyber, C.gta4, C.dds2];
  const libR = {
    [ID.gta6]: jeuR(ID.gta6, 'Grand Theft Auto VI', { g: [GR.shoot, GR.racing, GR.adv], t: [TH.action, TH.open, TH.sandbox], k: [KW.crime, KW.city], p: [TP, FP], m: [SOLO, MULTI], dev: [STU.rnorth], f: [50], c: [60], sim: [ID.gta5, C.cyber, C.sleep, C.wd2], date: an(2026) }),
    [ID.gta5]: jeuR(ID.gta5, 'Grand Theft Auto V', { g: [GR.shoot, GR.racing, GR.adv], t: [TH.action, TH.comedy, TH.sandbox, TH.open], k: [KW.crime, KW.heist, KW.city], p: [TP, FP], m: [SOLO, MULTI], dev: [STU.rnorth], f: [50], c: [60], sim: simGTA, r: 92, v: 4500, date: an(2013) }),
    [ID.gta5e]: jeuR(ID.gta5e, 'Grand Theft Auto V Enhanced', { g: [GR.shoot, GR.racing, GR.adv], t: [TH.action, TH.comedy, TH.sandbox, TH.open], k: [KW.crime, KW.heist, KW.city], p: [TP, FP], m: [SOLO, MULTI], dev: [STU.rnorth], f: [50], c: [60], sim: simGTA, r: 90, v: 300, date: an(2025), type: 9 }),
    [ID.rdr2]: jeuR(ID.rdr2, 'Red Dead Redemption 2', { g: [GR.shoot, GR.adv], t: [TH.action, TH.drama, TH.sandbox, TH.open], k: [KW.western, KW.crime], p: [TP, FP], m: [SOLO, MULTI], dev: [STU.rstudios, STU.rnorth], f: [51], c: [61], sim: [C.w3, C.ghost, C.days, C.rdr, C.mafia], r: 94, v: 4000 }),
    [ID.tlou]: jeuR(ID.tlou, 'The Last of Us Part I', { g: [GR.shoot, GR.adv], t: [TH.action, TH.horror, TH.survival, TH.drama], k: [KW.zombies, KW.postapo, KW.shorror], dev: [STU.nd], f: [52], c: [62], sim: [C.unch, C.tlou2, C.gow, C.days, C.plague, C.re2], r: 89, v: 600, date: an(2022), type: 8 }),
    [ID.silk]: jeuR(ID.silk, 'Hollow Knight: Silksong', { g: [GR.plat, GR.adv, GR.indie], t: [TH.action, TH.fantasy], k: [KW.metroid, KW.soulslike], p: [SIDE], dev: [STU.cherry], c: [63], sim: [C.hk, C.ori, C.celeste, C.deadcells], r: 91, v: 400, date: an(2025) }),
    [ID.delta]: jeuR(ID.delta, 'Deltarune', { g: [GR.rpg, GR.adv, GR.indie], t: [TH.fantasy, TH.comedy], k: [KW.bullet], p: [ISO], dev: [STU.toby], sim: [C.undertale, C.summer], r: 92, v: 500, date: an(2021) }),
    [ID.fort]: jeuR(ID.fort, 'Fortnite', { g: [GR.shoot, GR.adv], t: [TH.action, TH.survival, TH.sandbox], k: [KW.br], m: [MULTI, COOP], dev: [STU.epic], sim: [C.apex], r: 75, v: 1500, date: an(2017) }),
    [ID.rob]: jeuR(ID.rob, 'ROB RUN', { g: [GR.plat, GR.indie], t: [TH.action], p: [SIDE], dev: [STU.indie], r: 0, v: 1, date: an(2024) })
  };
  const aaa = [
    jeuR(C.cyber, 'Cyberpunk 2077', { g: [GR.rpg, GR.shoot, GR.adv], t: [TH.action, TH.scifi, TH.open], k: [KW.crime, KW.city], p: [FP], dev: [STU.cdpr], sim: [ID.gta5, C.w3], r: 86, v: 3500, date: an(2020) }),
    jeuR(C.w3, 'The Witcher 3: Wild Hunt', { g: [GR.rpg, GR.adv], t: [TH.action, TH.fantasy, TH.open], dev: [STU.cdpr], sim: [ID.rdr2, C.elden], r: 93, v: 5000, date: an(2015) }),
    jeuR(C.mafia, 'Mafia: Definitive Edition', { g: [GR.shoot, GR.racing, GR.adv], t: [TH.action, TH.hist, TH.drama, TH.open], k: [KW.crime], dev: [STU.hangar], f: [53], sim: [ID.gta5, C.mafia3], r: 81, v: 900, date: an(2020), type: 8 }),
    jeuR(C.mafia3, 'Mafia III', { g: [GR.shoot, GR.adv], t: [TH.action, TH.open], k: [KW.crime], dev: [STU.hangar], f: [53], sim: [ID.gta5], r: 69, v: 1100, date: an(2016) }),
    jeuR(C.wd2, 'Watch Dogs 2', { g: [GR.shoot, GR.racing, GR.adv], t: [TH.action, TH.scifi, TH.sandbox, TH.open], k: [KW.city, KW.crime], dev: [STU.ubi], f: [54], sim: [ID.gta5], r: 79, v: 1500, date: an(2016) }),
    jeuR(C.sleep, 'Sleeping Dogs', { g: [GR.fight, GR.shoot, GR.racing, GR.adv], t: [TH.action, TH.open], k: [KW.crime, KW.city], dev: [STU.uf], sim: [ID.gta5], r: 82, v: 1300, date: an(2012) }),
    jeuR(C.unch, 'Uncharted 4: A Thief\'s End', { g: [GR.shoot, GR.plat, GR.adv], t: [TH.action], dev: [STU.nd], f: [55], sim: [ID.tlou], r: 92, v: 2500, date: an(2016) }),
    jeuR(C.tlou2, 'The Last of Us Part II', { g: [GR.shoot, GR.adv], t: [TH.action, TH.horror, TH.survival, TH.drama], k: [KW.zombies, KW.postapo, KW.shorror], dev: [STU.nd], f: [52], c: [62], sim: [ID.tlou], r: 92, v: 2800, date: an(2020) }),
    jeuR(C.gow, 'God of War', { g: [GR.hack, GR.adv], t: [TH.action, TH.fantasy], dev: [STU.sms], sim: [ID.tlou, C.unch], r: 94, v: 3500, date: an(2018) }),
    jeuR(C.ghost, 'Ghost of Tsushima', { g: [GR.hack, GR.adv], t: [TH.action, TH.hist, TH.stealth, TH.open], dev: [STU.sucker], sim: [ID.rdr2], r: 90, v: 2000, date: an(2020) }),
    jeuR(C.rdr, 'Red Dead Redemption', { g: [GR.shoot, GR.adv], t: [TH.action, TH.open, TH.sandbox], k: [KW.western], dev: [STU.rsd], f: [51], c: [61], sim: [ID.rdr2], r: 93, v: 2500, date: an(2010) }),
    jeuR(C.gta4, 'Grand Theft Auto IV', { g: [GR.shoot, GR.racing, GR.adv], t: [TH.action, TH.open, TH.sandbox], k: [KW.crime, KW.city], dev: [STU.rnorth], f: [50], c: [60], sim: [ID.gta5], r: 90, v: 2500, date: an(2008) }),
    jeuR(C.hk, 'Hollow Knight', { g: [GR.plat, GR.adv, GR.indie], t: [TH.action, TH.fantasy], k: [KW.metroid, KW.soulslike], p: [SIDE], dev: [STU.cherry], c: [63], sim: [ID.silk, C.ori], r: 90, v: 3200, date: an(2017) }),
    jeuR(C.ori, 'Ori and the Will of the Wisps', { g: [GR.plat, GR.adv, GR.indie], t: [TH.action, TH.fantasy], k: [KW.metroid], p: [SIDE], dev: [STU.moon], sim: [C.hk], r: 90, v: 1500, date: an(2020) }),
    jeuR(C.celeste, 'Celeste', { g: [GR.plat, GR.indie], t: [TH.action], p: [SIDE], dev: [STU.mmg], sim: [C.hk], r: 92, v: 2000, date: an(2018) }),
    jeuR(C.elden, 'Elden Ring', { g: [GR.rpg, GR.adv], t: [TH.action, TH.fantasy, TH.open], k: [KW.soulslike], dev: [STU.from], sim: [C.w3, C.hk], r: 95, v: 3500, date: an(2022) }),
    jeuR(C.hades, 'Hades', { g: [GR.hack, GR.rpg, GR.indie], t: [TH.action, TH.fantasy], p: [ISO], dev: [STU.supergiant], sim: [C.deadcells], r: 93, v: 2500, date: an(2020) }),
    jeuR(C.undertale, 'Undertale', { g: [GR.rpg, GR.adv, GR.indie], t: [TH.fantasy, TH.comedy], k: [KW.bullet], p: [ISO], dev: [STU.toby], sim: [ID.delta], r: 90, v: 3000, date: an(2015) }),
    jeuR(C.deadcells, 'Dead Cells', { g: [GR.plat, GR.hack, GR.indie], t: [TH.action, TH.fantasy], k: [KW.metroid], p: [SIDE], dev: [STU.motion], sim: [C.hk], r: 88, v: 1500, date: an(2018) }),
    jeuR(C.days, 'Days Gone', { g: [GR.shoot, GR.adv], t: [TH.action, TH.horror, TH.survival, TH.open], k: [KW.zombies, KW.postapo], dev: [STU.bend], sim: [ID.tlou], r: 79, v: 1200, date: an(2019) }),
    jeuR(C.re2, 'Resident Evil 2', { g: [GR.shoot, GR.adv], t: [TH.action, TH.horror, TH.survival], k: [KW.zombies, KW.shorror], dev: [STU.capcom], sim: [ID.tlou], r: 91, v: 2500, date: an(2019), type: 8 }),
    jeuR(C.dspace, 'Dead Space', { g: [GR.shoot, GR.adv], t: [TH.action, TH.horror, TH.scifi, TH.survival], k: [KW.shorror], p: [TP], r: 89, v: 900, date: an(2023), type: 8 }),
    jeuR(C.apex, 'Apex Legends', { g: [GR.shoot], t: [TH.action, TH.scifi], k: [KW.br], p: [FP], m: [MULTI], dev: [STU.respawn], sim: [ID.fort], r: 85, v: 1500, date: an(2019) }),
    jeuR(C.plague, 'A Plague Tale: Innocence', { g: [GR.adv], t: [TH.action, TH.horror, TH.drama, TH.stealth], dev: [STU.asobo], sim: [ID.tlou], r: 82, v: 1200, date: an(2019) })
  ];
  const niche = [
    jeuR(C.stay, 'Stay Out of the House', { g: [GR.adv, GR.indie], t: [TH.horror, TH.survival, TH.stealth], k: [KW.shorror, KW.jump, KW.psy], p: [FP], dev: [STU.indie], r: 70, v: 25, date: an(2022) }),
    jeuR(C.outlast, 'The Outlast Trials', { g: [GR.shoot, GR.adv], t: [TH.horror, TH.survival], k: [KW.shorror, KW.psy, KW.jump], p: [FP], m: [MULTI, COOP], r: 74, v: 110, date: an(2024) }),
    jeuR(C.dds2, 'Drug Dealer Simulator 2', { g: [GR.sim, GR.indie], t: [TH.action, TH.sandbox, TH.open], k: [KW.crime, KW.drugs], p: [FP], r: 72, v: 30, date: an(2024) }),
    jeuR(C.summer, 'Everlasting Summer', { g: [GR.vn, GR.adv, GR.indie], t: [TH.romance, TH.drama], p: [{ id: 5, name: 'Text' }], r: 78, v: 90, date: an(2014) }),
    jeuR(C.wwh, 'We Were Here Together', { g: [GR.puzzle, GR.adv, GR.indie], t: [TH.mystery], p: [FP], m: [COOP], r: 80, v: 70, date: an(2019) }),
    jeuR(C.pacify, 'Pacify', { g: [GR.adv, GR.indie], t: [TH.horror], k: [KW.jump, KW.psy], p: [FP], m: [COOP], r: 65, v: 35, date: an(2019) }),
    jeuR(C.fears, 'Fears to Fathom', { g: [GR.adv, GR.indie], t: [TH.horror], k: [KW.psy, KW.jump], p: [FP], r: 74, v: 60, date: an(2021) }),
    jeuR(C.gates, 'Night at the Gates of Hell', { g: [GR.shoot, GR.indie], t: [TH.horror, TH.survival], k: [KW.zombies, KW.shorror], p: [FP], r: 68, v: 15, date: an(2022) }),
    jeuR(C.mortuary, 'The Mortuary Assistant', { g: [GR.sim, GR.adv, GR.indie], t: [TH.horror], k: [KW.psy, KW.jump], p: [FP], r: 75, v: 150, date: an(2022) }),
    jeuR(C.phasmo, 'Phasmophobia', { g: [GR.adv, GR.indie], t: [TH.horror], k: [KW.psy], p: [FP], m: [MULTI, COOP], r: 82, v: 500, date: an(2020) }),
    jeuR(C.hunie, 'HuniePop', { g: [GR.puzzle, GR.indie], t: [TH.comedy, TH.erotic, TH.romance], r: 76, v: 300, date: an(2015) }),
    jeuR(C.carmech, 'Car Mechanic Simulator 2021', { g: [GR.sim, GR.racing, GR.indie], p: [FP], r: 76, v: 90, date: an(2021) }),
    jeuR(C.dlc, 'GTA Online: Criminal Enterprise Starter Pack', { g: [GR.shoot, GR.adv], t: [TH.action, TH.open], dev: [STU.rnorth], f: [50], r: 60, v: 100, date: an(2020), type: 1 }),
    jeuR(C.ultimate, 'Red Dead Redemption 2: Ultimate Edition', { g: [GR.shoot, GR.adv], t: [TH.action, TH.open], dev: [STU.rstudios], f: [51], r: 95, v: 200, date: an(2019) }),
    jeuR(C.nocover, 'Mafia II: Classic', { g: [GR.shoot, GR.adv], t: [TH.action, TH.open], f: [53], r: 82, v: 900, date: an(2010), cover: null }),
    jeuR(C.darkhouse, 'Dark House Escape', { g: [GR.adv, GR.indie], t: [TH.horror, TH.survival], k: [KW.shorror, KW.zombies], p: [FP], r: 72, v: 45, date: an(2023) }),
    jeuR(C.motel, 'Midnight Motel', { g: [GR.adv, GR.indie], t: [TH.horror, TH.mystery], k: [KW.psy], p: [FP], r: 71, v: 50, date: an(2023) }),
    jeuR(C.asylum, 'Abandoned Asylum', { g: [GR.adv, GR.indie], t: [TH.horror], k: [KW.jump, KW.shorror], p: [FP], r: 69, v: 40, date: an(2024) }),
    jeuR(C.cabin, 'Cabin in the Pines', { g: [GR.adv, GR.indie], t: [TH.horror, TH.survival], k: [KW.shorror, KW.postapo], p: [FP], r: 73, v: 55, date: an(2023) }),
    jeuR(C.slender, 'Forest Stalker', { g: [GR.adv, GR.indie], t: [TH.horror], k: [KW.jump], p: [FP], r: 66, v: 80, date: an(2021) })
  ];
  const catalogueR = [...aaa, ...niche];
  const parIdR = new Map(catalogueR.map((g) => [g.id, g]));
  const metaLib = new Map(Object.values(libR).map((g) => [g.id, g]));
  const grR = core.construireGraines2({
    library: [ID.gta6, ID.rdr2, ID.silk, ID.delta, ID.fort, ID.rob].map((id, i) => ({ igdbId: id, name: libR[id].name, hours: 0, added: now - (30 + 40 * i) * J })),
    steam: [{ igdbId: ID.gta5, minutes: 7, lastPlayed: now - 400 * J }, { igdbId: ID.gta5e, minutes: 3, lastPlayed: now - 20 * J }, { igdbId: ID.tlou, minutes: 1, lastPlayed: now - 200 * J }],
    watch: [{ id: ID.gta6, name: 'Grand Theft Auto VI' }],
    names: Object.fromEntries(Object.values(libR).map((g) => [g.id, g.name])), metaParId: metaLib, now
  });
  assert.ok(core.profilFaible(grR), 'quelques minutes de jeu : profil faible');
  for (const id of Object.values(ID)) {
    const s = grR.find((x) => x.id === id);
    assert.ok(s && s.weight >= 0.45 && s.weight <= 1, `possédé / en liste = signal fort (${libR[id].name} ${s?.weight})`);
  }
  assert.ok(grR.find((x) => x.id === ID.gta6).weight >= 0.7, 'liste ≥ 0.7');
  const recoR = core.recommander({ graines: grR, metaParId: metaLib, candidats: catalogueR, catalogue: catalogueR, now, k: 10, reserve: 0 });
  const top10 = recoR.items.slice(0, 10);
  const metaDe = (x) => parIdR.get(x.id);
  console.log('profil faible, top 10 :\n  ' + top10.map((x, i) => `${i + 1}. ${x.name} (${metaDe(x).rating}/${metaDe(x).ratingCount})${x.explore ? ' [Découverte]' : ''} — ${x.reason.type}${x.reason.seedName ? ':' + x.reason.seedName : ''}`).join('\n  '));
  assert.strictEqual(top10.length, 10);
  const acclames = top10.filter((x) => metaDe(x).ratingCount >= 80 && metaDe(x).rating >= 80);
  assert.ok(acclames.length >= 6, `≥ 6 jeux reconnus dans le top 10 (${acclames.length})`);
  assert.ok(top10.every((x) => !(metaDe(x).themes || []).some((t) => t.id === 42)), 'aucun thème érotique');
  const nbHorreur = top10.filter((x) => metaDe(x).themes.some((t) => t.id === 19)).length;
  assert.ok(nbHorreur <= 3, `≤ 35 % d'horreur (${nbHorreur}/10)`);
  const rangR = (id) => { const i = recoR.items.findIndex((x) => x.id === id); return i < 0 ? Infinity : i; };
  const gtaLike = [C.wd2, C.sleep, C.mafia, C.cyber, C.gta4];
  assert.ok(Math.min(...gtaLike.map(rangR)) < rangR(C.dds2), 'monde ouvert type GTA avant Drug Dealer Simulator 2');
  assert.ok(gtaLike.filter((id) => rangR(id) < 10).length >= 2, '≥ 2 mondes ouverts type GTA dans le top 10');
  for (const id of [C.dds2, C.hunie, C.summer, C.carmech, C.dlc, C.ultimate, C.nocover, C.stay, C.pacify, C.gates, C.mafia3])
    assert.ok(!recoR.items.some((x) => x.id === id), `exclu ou sous le plancher : ${parIdR.get(id).name}`);
  // Possédé mais < 2 h (Silksong, GTA V, RDR2) : préquelles permises
  for (const id of [C.gta4, C.rdr, C.hk]) assert.ok(recoR.items.some((x) => x.id === id), `préquelle permise (série peu jouée) : ${parIdR.get(id).name}`);
  assert.ok(recoR.items.some((x) => x.id === C.tlou2), 'TLOU Part II permis (Part I possédé est un remake)');
  const nbExplo = top10.filter((x) => x.explore).length;
  assert.ok(nbExplo <= 2, '≤ 2 places Découverte sur 10');
  for (const x of top10.filter((y) => y.explore)) assert.ok(core.qualiteOk(metaDe(x), 'explo', now), `Découverte bien notée : ${x.name}`);
  const parPossede = top10.filter((x) => ['similar', 'studio', 'series'].includes(x.reason.type) || (x.reason.type === 'seed' && ['owned', 'watch'].includes(x.reason.kind)));
  assert.ok(parPossede.length >= 6, `raisons tirées de la bibliothèque (${parPossede.length}/10)`);
  assert.ok(top10.some((x) => x.reason.type === 'similar' || x.reason.type === 'studio' || x.reason.type === 'series'), 'raison « similaire / même studio / même série »');
  // Plafond de grappe : l'historique concentré lève la limite
  assert.strictEqual(core.limiteGrappe(new Map([['theme:19', 1]]), 'theme:19', 10), Infinity);
  assert.strictEqual(core.limiteGrappe(new Map(), 'theme:19', 10), 3);
  assert.strictEqual(core.exclusionDure(parIdR.get(C.summer), { vn: true }), '', 'visual novel permis si affinité');

  // ═══ Régression : profil Steam réel (logiciel en tête, ancienne entrée de série, raisons génériques) ═══
  const QD = { id: 9101, name: 'Quantic Dream' }, VALVE = { id: 9102, name: 'Valve' }, TOBY = { id: 9103, name: 'Toby Fox' }, HAKITA = { id: 9104, name: 'Arsi "Hakita" Patala' };
  const TACT = { id: 24, name: 'Tactical' }, STRAT = { id: 15, name: 'Strategy' }, THRILL = { id: 20, name: 'Thriller' };
  const S = { we: 5001, ut: 5002, detroit: 5003, supermarket: 5004, backrooms: 5006, ddlc: 5007, cs2: 5008, ultrakill: 5009 };
  const metaS = new Map([
    jeuR(S.we, 'Wallpaper Engine', { g: [], t: [], r: 0, v: 0, date: an(2018) }),
    jeuR(S.ut, 'Undertale', { g: [GR.rpg, GR.adv, GR.indie], t: [TH.fantasy, TH.comedy], p: [ISO], dev: [TOBY], c: [70], sim: [5506], r: 90, v: 3000, date: an(2015) }),
    jeuR(S.detroit, 'Detroit: Become Human', { g: [GR.adv], t: [TH.scifi, TH.drama, THRILL], p: [TP], dev: [QD], sim: [5505, 5504], r: 85, v: 2000, date: an(2018) }),
    jeuR(S.supermarket, 'Supermarket Together', { g: [GR.sim, GR.indie], t: [TH.comedy], p: [FP], m: [MULTI, COOP], r: 80, v: 60, date: an(2024) }),
    jeuR(S.backrooms, 'Escape the Backrooms', { g: [GR.adv, GR.indie], t: [TH.horror], p: [FP], m: [MULTI, COOP], r: 75, v: 100, date: an(2023) }),
    jeuR(S.ddlc, 'Doki Doki Literature Club!', { g: [GR.vn, GR.indie], t: [TH.horror, TH.romance], p: [{ id: 5, name: 'Text' }], r: 85, v: 1200, date: an(2017) }),
    jeuR(S.cs2, 'Counter-Strike 2', { g: [GR.shoot, TACT], t: [TH.action], p: [FP], m: [MULTI], dev: [VALVE], f: [80], sim: [5507], r: 82, v: 900, date: an(2023) }),
    jeuR(S.ultrakill, 'ULTRAKILL', { g: [GR.shoot, GR.indie], t: [TH.action, TH.scifi], p: [FP], dev: [HAKITA], sim: [5508], r: 92, v: 800, date: an(2020) })
  ].map((g) => [g.id, g]));
  const candS = [
    jeuR(5501, 'Counter-Strike: Global Offensive', { g: [GR.shoot, TACT], t: [TH.action], p: [FP], m: [MULTI], dev: [VALVE], f: [80], sim: [S.cs2], r: 87, v: 3000, date: an(2012) }),
    jeuR(5502, 'Counter-Strike: Source', { g: [GR.shoot, TACT], t: [TH.action], p: [FP], m: [MULTI], dev: [VALVE], f: [80], r: 88, v: 1000, date: an(2004) }),
    jeuR(5503, 'Indigo Prophecy', { g: [GR.adv], t: [THRILL, TH.drama], p: [TP], dev: [QD], r: 78, v: 500, date: an(2005) }),
    jeuR(5504, 'Heavy Rain', { g: [GR.adv], t: [THRILL, TH.drama], p: [TP], dev: [QD], sim: [S.detroit], r: 82, v: 1500, date: an(2010) }),
    jeuR(5505, 'Life is Strange', { g: [GR.adv], t: [TH.drama, TH.scifi], p: [TP], sim: [S.detroit], r: 84, v: 2000, date: an(2015) }),
    jeuR(5506, 'Deltarune', { g: [GR.rpg, GR.adv, GR.indie], t: [TH.fantasy, TH.comedy], p: [ISO], dev: [TOBY], c: [70], sim: [S.ut], r: 92, v: 500, date: an(2021) }),
    jeuR(5507, 'Valorant', { g: [GR.shoot, TACT], t: [TH.action, TH.scifi], p: [FP], m: [MULTI], sim: [S.cs2], r: 80, v: 800, date: an(2020) }),
    jeuR(5508, 'DOOM Eternal', { g: [GR.shoot], t: [TH.action, TH.scifi, TH.horror], p: [FP], sim: [S.ultrakill], r: 89, v: 1500, date: an(2020) }),
    jeuR(5509, 'Lively Wallpaper', { g: [], t: [], r: 80, v: 200, date: an(2021) }),
    jeuR(5510, 'Undertale Soundtrack', { g: [{ id: 7, name: 'Music' }], dev: [TOBY], r: 95, v: 300, date: an(2015) }),
    jeuR(5511, 'Medieval II: Total War', { g: [STRAT], t: [TH.hist], p: [ISO], r: 88, v: 800, date: an(2006) }),
    jeuR(5512, 'Portal 2', { g: [GR.puzzle, GR.shoot], t: [TH.scifi, TH.comedy], p: [FP], m: [SOLO, COOP], dev: [VALVE], r: 95, v: 5000, date: an(2011) }),
    jeuR(5513, 'Outer Wilds', { g: [GR.puzzle, GR.adv], t: [TH.scifi, TH.mystery], p: [FP], r: 92, v: 1500, date: an(2019) })
  ];
  const minutes = { [S.we]: 62, [S.ut]: 36, [S.detroit]: 29, [S.supermarket]: 18, [S.backrooms]: 17, [S.ddlc]: 12, [S.cs2]: 11, [S.ultrakill]: 11 };
  const grS = core.construireGraines2({
    steam: Object.entries(minutes).map(([id, h], i) => ({ igdbId: Number(id), minutes: h * 60, lastPlayed: now - (5 + 10 * i) * J })),
    names: Object.fromEntries([...metaS.values()].map((g) => [g.id, g.name])), metaParId: metaS, now
  });
  assert.ok(!grS.some((s) => s.id === S.we), 'logiciel (Wallpaper Engine) : pas une graine');
  assert.ok(!core.profilFaible(grS), 'profil Steam riche');
  const cS = core.preparer({ graines: grS, metaParId: metaS, candidats: candS, catalogue: candS, now, exclus: new Set(Object.keys(minutes).map(Number)) });
  core.scorerTout(cS);
  const idsS = new Set(cS.notes.map((x) => x.id));
  for (const id of [5501, 5502]) assert.ok(!idsS.has(id), `ancienne entrée d'une série jouée exclue (${candS.find((g) => g.id === id).name})`);
  assert.ok(idsS.has(5506), 'entrée plus récente d\'une série jouée permise (Deltarune)');
  for (const id of [5509, 5510]) assert.ok(!idsS.has(id), 'logiciel / bande-son exclu');
  const raisonS = (id) => core.raison2(cS.notes.find((x) => x.id === id), cS);
  const rIndigo = raisonS(5503), rHeavy = raisonS(5504), rLis = raisonS(5505), rDoom = raisonS(5508), rPortal = raisonS(5512);
  console.log('raisons Steam :', [[5503, rIndigo], [5504, rHeavy], [5505, rLis], [5508, rDoom], [5512, rPortal]].map(([id, r]) => `${candS.find((g) => g.id === id).name} → ${r.type}${r.seedName ? ':' + r.seedName : ''}${r.share ? ' ' + r.share : ''}`).join(' | '));
  assert.ok(rIndigo.type === 'studio' && rIndigo.seedName === 'Detroit: Become Human', 'Indigo Prophecy : du même studio que Detroit');
  assert.ok(rHeavy.type === 'studio' && rHeavy.seedName === 'Detroit: Become Human', 'Heavy Rain : du même studio que Detroit');
  assert.ok(rLis.type === 'seed' && rLis.kind === 'played' && rLis.hours === 29 && rLis.seedName === 'Detroit: Become Human', 'Life is Strange : parce que tu as joué 29 h à Detroit');
  assert.ok(rDoom.type === 'seed' && rDoom.seedName === 'ULTRAKILL', 'DOOM Eternal : ULTRAKILL');
  assert.ok(rPortal.type === 'tastes' || (rPortal.type === 'studio' && rPortal.seedName === 'Counter-Strike 2'), 'Portal 2 : lien diffus → goûts (ou studio de CS2)');
  const recoS = core.composer(cS, { k: 8, reserve: 0 });
  assert.ok(!recoS.items.some((x) => [5501, 5502, 5509, 5510].includes(x.id)), 'rangée sans CS:GO / CS:Source / logiciels');

  console.log('reco-core tests passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
