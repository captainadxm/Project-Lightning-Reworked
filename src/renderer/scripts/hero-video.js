/**
 * Lecteur de bandes-annonces ([design], module ajouté).
 *  - Steam : la fiche ne fournit plus de MP4, seulement du DASH (segments fMP4, H.264 + AAC).
 *    Mini-lecteur Media Source Extensions : manifeste statique, SegmentTemplate à durée fixe.
 *    Vidéo et audio dans deux SourceBuffers, chargés en avance d'au plus 30 s.
 *  - IGDB : vidéo YouTube, lue dans un iframe youtube-nocookie.
 * Aucune bibliothèque externe.
 */

const AVANCE_S = 30;

function parseDuree(iso) {
    const m = String(iso || '').match(/PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?/);
    return m ? (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) : 0;
}

/** Lit le manifeste et choisit la meilleure représentation vidéo (≤ hauteur d'écran) et l'audio. */
async function lireManifeste(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`manifeste ${r.status}`);
    const xml = new DOMParser().parseFromString(await r.text(), 'application/xml');
    const mpd = xml.querySelector('MPD');
    const duree = parseDuree(mpd?.getAttribute('mediaPresentationDuration'));
    const base = url.slice(0, url.lastIndexOf('/') + 1);
    const hauteurEcran = Math.round(window.screen.height * (window.devicePixelRatio || 1));
    const pistes = {};
    for (const set of xml.querySelectorAll('AdaptationSet')) {
        const type = set.getAttribute('contentType') || (set.getAttribute('mimeType') || '').split('/')[0];
        const reps = [...set.querySelectorAll('Representation')].map((rep) => ({
            id: rep.getAttribute('id'),
            mime: rep.getAttribute('mimeType') || set.getAttribute('mimeType'),
            codecs: rep.getAttribute('codecs') || set.getAttribute('codecs'),
            bande: Number(rep.getAttribute('bandwidth') || 0),
            hauteur: Number(rep.getAttribute('height') || 0),
            tpl: rep.querySelector('SegmentTemplate') || set.querySelector('SegmentTemplate')
        })).filter((x) => x.tpl && window.MediaSource?.isTypeSupported(`${x.mime}; codecs="${x.codecs}"`));
        if (!reps.length) continue;
        let choix;
        if (type === 'video') {
            const ok = reps.filter((x) => !x.hauteur || x.hauteur <= Math.max(1080, hauteurEcran)).sort((a, b) => b.bande - a.bande);
            choix = ok[0] || reps.sort((a, b) => a.bande - b.bande)[0];
        } else {
            choix = reps.sort((a, b) => b.bande - a.bande)[0];
        }
        const tpl = choix.tpl;
        const echelle = Number(tpl.getAttribute('timescale') || 1);
        const dureeSeg = Number(tpl.getAttribute('duration') || 0) / echelle;
        const debut = Number(tpl.getAttribute('startNumber') || 1);
        const remplacer = (s, n) => s.replace(/\$RepresentationID\$/g, choix.id).replace(/\$Number(%0(\d+)d)?\$/g, (_, _f, w) => String(n).padStart(Number(w || 0), '0'));
        const nb = Math.max(1, Math.ceil(duree / dureeSeg));
        pistes[type] = {
            type: `${choix.mime}; codecs="${choix.codecs}"`,
            init: base + remplacer(tpl.getAttribute('initialization'), 0),
            segments: Array.from({ length: nb }, (_, i) => base + remplacer(tpl.getAttribute('media'), debut + i)),
            dureeSeg, hauteur: choix.hauteur
        };
    }
    if (!pistes.video) throw new Error('aucune piste vidéo lisible');
    return { duree, pistes };
}

function ajouter(sb, data) {
    return new Promise((res, rej) => {
        const fin = () => { sb.removeEventListener('updateend', fin); sb.removeEventListener('error', err); res(); };
        const err = () => { sb.removeEventListener('updateend', fin); sb.removeEventListener('error', err); rej(new Error('append')); };
        sb.addEventListener('updateend', fin); sb.addEventListener('error', err);
        sb.appendBuffer(data);
    });
}

/**
 * Lance la lecture DASH dans un <video>. Renvoie une fonction d'arrêt.
 * @param {HTMLVideoElement} video
 */
export async function lireDash(video, url, { onInfo } = {}) {
    const { duree, pistes } = await lireManifeste(url);
    const ms = new MediaSource();
    let arrete = false;
    video.src = URL.createObjectURL(ms);
    await new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
    ms.duration = duree;
    onInfo?.({ hauteur: pistes.video.hauteur, duree });

    const flux = Object.values(pistes).map((p) => ({ ...p, sb: ms.addSourceBuffer(p.type), suivant: 0, enCours: false }));
    const charger = async (f) => {
        if (f.enCours || arrete) return;
        f.enCours = true;
        try {
            if (f.suivant === 0 && !f.initFait) { await ajouter(f.sb, await (await fetch(f.init)).arrayBuffer()); f.initFait = true; }
            while (!arrete && f.suivant < f.segments.length && f.suivant * f.dureeSeg < video.currentTime + AVANCE_S) {
                const data = await (await fetch(f.segments[f.suivant])).arrayBuffer();
                if (arrete) break;
                await ajouter(f.sb, data);
                f.suivant++;
            }
            if (flux.every((x) => x.suivant >= x.segments.length) && ms.readyState === 'open' && flux.every((x) => !x.sb.updating)) ms.endOfStream();
        } finally { f.enCours = false; }
    };
    const pompe = () => flux.forEach((f) => charger(f).catch((e) => console.warn('[bande-annonce]', e)));
    video.addEventListener('timeupdate', pompe);
    // Saut dans la vidéo : on repart du segment correspondant.
    video.addEventListener('seeking', () => {
        for (const f of flux) {
            const n = Math.floor(video.currentTime / f.dureeSeg);
            if (n < f.suivant - Math.ceil(AVANCE_S / f.dureeSeg) - 1 || n > f.suivant) f.suivant = Math.max(0, n);
        }
        pompe();
    });
    pompe();
    return () => {
        arrete = true;
        video.removeEventListener('timeupdate', pompe);
        try { video.pause(); } catch {}
        video.removeAttribute('src');
        video.load();
    };
}

/** URL d'intégration YouTube sans cookie, avec lecture automatique et son. */
export function urlYoutube(id) {
    return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0&modestbranding=1&playsinline=1`;
}
