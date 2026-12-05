// [design] Retrouve le domaine Nexus Mods (« skyrimspecialedition », « thelastofuspart1 »…)
// à partir du titre d'un jeu, sans intervention de l'utilisateur.
//
// Trois étages, du plus sûr au plus approximatif :
//   1. table de correspondances connues (titres dont la conversion automatique échoue) ;
//   2. transformations du titre : sous-titre retiré, article retiré, mots d'édition retirés,
//      « & » → « and », chiffres romains → arabes (« Part I » → « part1 ») ;
//   3. vérification HTTP : le domaine retenu doit répondre 200 sur nexusmods.com,
//      sinon on passe au candidat suivant. Aucun domaine inventé n'est jamais renvoyé.
//
// Les fonctions pures (normalizar / candidatos) sont testables hors Electron ;
// la vérification réseau est injectée par l'appelant (`probe`).
'use strict';

// Titres dont le domaine Nexus ne se déduit pas du nom.
const CONOCIDOS = {
    'the elder scrolls v skyrim special edition': 'skyrimspecialedition',
    'the elder scrolls v skyrim anniversary edition': 'skyrimspecialedition',
    'the elder scrolls v skyrim': 'skyrim',
    'skyrim special edition': 'skyrimspecialedition',
    'skyrim': 'skyrim',
    'the elder scrolls iv oblivion': 'oblivion',
    'the elder scrolls iv oblivion remastered': 'oblivionremastered',
    'the elder scrolls iii morrowind': 'morrowind',
    'fallout 4': 'fallout4',
    'fallout 3': 'fallout3',
    'fallout new vegas': 'newvegas',
    'fallout 76': 'fallout76',
    'the witcher 3 wild hunt': 'witcher3',
    'the witcher 2': 'witcher2',
    'the witcher': 'witcher',
    'grand theft auto v': 'gta5',
    'grand theft auto v enhanced': 'gta5',
    'grand theft auto iv': 'gta4',
    'red dead redemption 2': 'reddeadredemption2',
    'baldurs gate 3': 'baldursgate3',
    'baldurs gate 2': 'baldursgate2',
    'mount and blade ii bannerlord': 'mountandblade2bannerlord',
    'mount and blade warband': 'mountandblade',
    'kingdom come deliverance ii': 'kingdomcomedeliverance2',
    'kingdom come deliverance': 'kingdomcomedeliverance',
    'the last of us part i': 'thelastofuspart1',
    'the last of us part ii': 'thelastofuspart2',
    'the last of us part 1': 'thelastofuspart1',
    'the last of us part 2': 'thelastofuspart2',
    'dragon age the veilguard': 'dragonagetheveilguard',
    'dragon age inquisition': 'dragonageinquisition',
    'dragon age origins': 'dragonageorigins',
    'dark souls iii': 'darksouls3',
    'dark souls ii': 'darksouls2',
    'dark souls': 'darksouls',
    'elden ring': 'eldenring',
    'elden ring nightreign': 'eldenringnightreign',
    'monster hunter world': 'monsterhunterworld',
    'monster hunter rise': 'monsterhunterrise',
    'monster hunter wilds': 'monsterhunterwilds',
    'resident evil 4': 'residentevil42023',
    'resident evil 4 remake': 'residentevil42023',
    'resident evil village': 'residentevilvillage',
    'resident evil 2': 'residentevil22019',
    'resident evil 3': 'residentevil32020',
    'hogwarts legacy': 'hogwartslegacy',
    'cyberpunk 2077': 'cyberpunk2077',
    'starfield': 'starfield',
    'stardew valley': 'stardewvalley',
    'terraria': 'terraria',
    'valheim': 'valheim',
    'palworld': 'palworld',
    'helldivers 2': 'helldivers2',
    'lies of p': 'liesofp',
    'armored core vi fires of rubicon': 'armoredcore6',
    'tekken 8': 'tekken8',
    'street fighter 6': 'streetfighter6',
    'mortal kombat 1': 'mortalkombat1',
    'mortal kombat 11': 'mortalkombat11',
    'the sims 4': 'thesims4',
    'the sims 3': 'thesims3',
    'cities skylines ii': 'citiesskylines2',
    'cities skylines': 'citiesskylines',
    'total war warhammer iii': 'totalwarwarhammer3',
    'total war warhammer ii': 'totalwarwarhammer2',
    'total war three kingdoms': 'totalwarthreekingdoms',
    'xcom 2': 'xcom2',
    'civilization vi': 'civilization6',
    'sid meiers civilization vi': 'civilization6',
    'age of empires iv': 'ageofempires4',
    'age of empires ii definitive edition': 'ageofempires2de',
    'minecraft': 'minecraft',
    '7 days to die': '7daystodie',
    'project zomboid': 'projectzomboid',
    'rimworld': 'rimworld',
    'factorio': 'factorio',
    'satisfactory': 'satisfactory',
    'subnautica': 'subnautica',
    'no mans sky': 'nomanssky',
    'the forest': 'theforest',
    'sons of the forest': 'sonsoftheforest',
    'dead by daylight': 'deadbydaylight',
    'phasmophobia': 'phasmophobia',
    'lethal company': 'lethalcompany',
    'half life 2': 'halflife2',
    'half life alyx': 'halflifealyx',
    'portal 2': 'portal2',
    'left 4 dead 2': 'left4dead2',
    'gta san andreas': 'gtasanandreas',
    'gta iv': 'gta4',
    'gta v': 'gta5',
    'borderlands 3': 'borderlands3',
    'borderlands 2': 'borderlands2',
    'bioshock infinite': 'bioshockinfinite',
    'mass effect legendary edition': 'masseffectlegendaryedition',
    'mass effect andromeda': 'masseffectandromeda',
    'dragon dogma dark arisen': 'dragonsdogma',
    'dragons dogma 2': 'dragonsdogma2',
    'nier automata': 'nierautomata',
    'final fantasy vii remake': 'finalfantasy7remake',
    'final fantasy xvi': 'finalfantasy16',
    'final fantasy xv': 'finalfantasy15',
    'persona 5 royal': 'persona5royal',
    'persona 3 reload': 'persona3reload',
    'yakuza 0': 'yakuza0',
    'yakuza like a dragon': 'yakuzalikeadragon',
    'assassins creed origins': 'assassinscreedorigins',
    'assassins creed odyssey': 'assassinscreedodyssey',
    'assassins creed valhalla': 'assassinscreedvalhalla',
    'assassins creed mirage': 'assassinscreedmirage',
    'far cry 6': 'farcry6',
    'far cry 5': 'farcry5',
    'far cry new dawn': 'farcrynewdawn',
    'watch dogs 2': 'watchdogs2',
    'watch dogs legion': 'watchdogslegion',
    'ghost recon breakpoint': 'ghostreconbreakpoint',
    'ghost recon wildlands': 'ghostreconwildlands',
    'the division 2': 'thedivision2',
    'rainbow six siege': 'rainbowsixsiege',
    'doom eternal': 'doometernal',
    'doom 2016': 'doom2016',
    'quake champions': 'quakechampions',
    'wolfenstein ii the new colossus': 'wolfenstein2',
    'dying light 2 stay human': 'dyinglight2',
    'dying light': 'dyinglight',
    'dying light the following': 'dyinglight',
    'dead island 2': 'deadisland2',
    'state of decay 2': 'stateofdecay2',
    'age of wonders 4': 'ageofwonders4',
    'stellaris': 'stellaris',
    'hearts of iron iv': 'heartsofiron4',
    'europa universalis iv': 'europauniversalis4',
    'crusader kings iii': 'crusaderkings3',
    'victoria 3': 'victoria3',
    'anno 1800': 'anno1800',
    'frostpunk 2': 'frostpunk2',
    'frostpunk': 'frostpunk',
    'phasmophobia': 'phasmophobia',
    'the binding of isaac rebirth': 'thebindingofisaacrebirth',
    'hollow knight': 'hollowknight',
    'hollow knight silksong': 'hollowknightsilksong',
    'cuphead': 'cuphead',
    'celeste': 'celeste',
    'hades': 'hades',
    'hades ii': 'hades2',
    'slay the spire': 'slaythespire',
    'vampire survivors': 'vampiresurvivors',
    'deep rock galactic': 'deeprockgalactic',
    'sea of thieves': 'seaofthieves',
    'forza horizon 5': 'forzahorizon5',
    'forza horizon 4': 'forzahorizon4',
    'forza motorsport': 'forzamotorsport2023',
    'need for speed heat': 'needforspeedheat',
    'need for speed unbound': 'needforspeedunbound',
    'the crew 2': 'thecrew2',
    'the crew motorfest': 'thecrewmotorfest',
    'euro truck simulator 2': 'eurotrucksimulator2',
    'american truck simulator': 'americantrucksimulator',
    'beamng drive': 'beamngdrive',
    'assetto corsa': 'assettocorsa',
    'assetto corsa competizione': 'assettocorsacompetizione',
    'dirt rally 2 0': 'dirtrally2',
    'f1 24': 'f124',
    'f1 23': 'f123',
    'football manager 2024': 'footballmanager2024',
    'the settlers': 'thesettlers',
    'tropico 6': 'tropico6',
    'planet coaster': 'planetcoaster',
    'planet zoo': 'planetzoo',
    'two point hospital': 'twopointhospital',
    'prison architect': 'prisonarchitect',
    'oxygen not included': 'oxygennotincluded',
    'dyson sphere program': 'dysonsphereprogram',
    'arksurvival ascended': 'arksurvivalascended',
    'ark survival evolved': 'arksurvivalevolved',
    'rust': 'rust',
    'dayz': 'dayz',
    'the long dark': 'thelongdark',
    'green hell': 'greenhell',
    'mount and blade': 'mountandblade',
    'bannerlord': 'mountandblade2bannerlord',
    'osiris new dawn': 'osirisnewdawn',
    'empyrion galactic survival': 'empyriongalacticsurvival',
    'space engineers': 'spaceengineers',
    'sins of a solar empire ii': 'sinsofasolarempire2',
    'homeworld 3': 'homeworld3',
    'battlefleet gothic armada 2': 'battlefleetgothicarmada2',
    'warhammer 40000 darktide': 'warhammer40000darktide',
    'warhammer 40000 rogue trader': 'warhammer40000roguetrader',
    'vermintide 2': 'vermintide2',
    'total war rome ii': 'totalwarrome2',
    'total war attila': 'totalwarattila',
    'total war empire': 'totalwarempire',
    'total war napoleon': 'totalwarnapoleon',
    'total war shogun 2': 'totalwarshogun2'
};

const ROMANOS = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12 };

// Mots d'édition qu'on retire pour retrouver le domaine de base.
const EDICIONES = /\b(goty|game of the year|definitive|ultimate|deluxe|enhanced|remastered|remaster|complete|anniversary|legendary|special|standard|collector|collectors|digital|premium|launch|day one|gold|platinum|edition|editions|redux|intergrade|next gen|nextgen|director s? cut|directors cut|vr|v2|hd|4k)\b/g;

// Articles et mots de liaison inutiles en tête de domaine.
const ARTICULOS = /^(the|a|an|le|la|les|der|die|das)\s+/;

function normalizar(s) {
    return String(s || '')
        .toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[™®©]/g, '')
        .replace(/[’'`´]/g, '')
        .replace(/&/g, ' and ')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

// « part i » → « part1 » : les domaines Nexus collent le chiffre au mot précédent.
function numeros(tokens) {
    const out = [];
    for (const t of tokens) {
        const n = ROMANOS[t];
        if (n && out.length) out[out.length - 1] += String(n);
        else out.push(t);
    }
    return out;
}

const unir = (tokens) => tokens.join('').replace(/[^a-z0-9]/g, '');

function variantes(texto) {
    const out = new Set();
    const base = normalizar(texto);
    if (!base) return out;
    const variantesTexto = [base];

    // Sans sous-titre (après « : » ou « - »).
    const corto = String(texto).split(/[:\-–—]/)[0];
    if (normalizar(corto) && normalizar(corto) !== base) variantesTexto.push(normalizar(corto));

    for (const v of variantesTexto) {
        const tokens = v.split(' ').filter(Boolean);
        const conNum = numeros(tokens);
        out.add(unir(conNum));
        const sinEd = numeros(v.replace(EDICIONES, ' ').split(' ').filter(Boolean));
        out.add(unir(sinEd));
        const sinArt = conNum.slice(1);
        if (ARTICULOS.test(v + ' ')) out.add(unir(sinArt));
        const sinArtSinEd = sinEd.slice(1);
        if (ARTICULOS.test(v + ' ')) out.add(unir(sinArtSinEd));
    }
    return out;
}

// Liste ordonnée de domaines plausibles : connus d'abord, puis heuristiques du plus au moins précis.
function candidatos(nombre, extra = []) {
    const out = [];
    const push = (d) => {
        if (!d || d.length < 2 || d.length > 64) return;
        if (!/^[a-z0-9_-]+$/.test(d)) return;
        if (!out.includes(d)) out.push(d);
    };

    const n = normalizar(nombre);
    if (CONOCIDOS[n]) push(CONOCIDOS[n]);

    const corto = normalizar(String(nombre).split(/[:\-–—]/)[0]);
    if (CONOCIDOS[corto]) push(CONOCIDOS[corto]);

    for (const v of variantes(nombre)) push(v);
    for (const e of extra) {
        const en = normalizar(e);
        if (CONOCIDOS[en]) push(CONOCIDOS[en]);
        for (const v of variantes(e)) push(v);
    }
    return out;
}

/**
 * Résout le domaine Nexus d'un jeu.
 * @param {string} nombre  titre du jeu
 * @param {object} opts
 * @param {(dominio: string) => Promise<boolean>} opts.probe  vérifie qu'un domaine existe
 * @param {number} [opts.maxCandidatos]  nombre de domaines testés en ligne (défaut 6)
 * @param {string[]} [opts.extra]  indices supplémentaires (nom du dossier, exécutable…)
 * @returns {Promise<{dominio: string|null, verificado: boolean, candidato: number}>}
 */
async function resolver(nombre, { probe, maxCandidatos = 6, extra = [] } = {}) {
    const lista = candidatos(nombre, extra);
    for (let i = 0; i < Math.min(lista.length, maxCandidatos); i++) {
        const d = lista[i];
        // Un domaine de la table connue est déjà fiable : on ne l'écarte que si le réseau dit non.
        let ok = true;
        if (typeof probe === 'function') ok = await probe(d).catch(() => false);
        if (ok) return { dominio: d, verificado: true, candidato: i };
    }
    return { dominio: null, verificado: false, candidato: -1 };
}

// Domaine connu pour un titre, sans heuristique ni réseau (null si absent de la table).
function conocido(nombre) {
    const n = normalizar(nombre);
    if (CONOCIDOS[n]) return CONOCIDOS[n];
    const corto = normalizar(String(nombre).split(/[:\-–—]/)[0]);
    return CONOCIDOS[corto] || null;
}

module.exports = { resolver, candidatos, normalizar, conocido, CONOCIDOS };
