/**
 * Upscaling des images trop petites pour l'écran ([design], module ajouté).
 * Méthode : rééchantillonnage Lanczos-3 séparable (2 passes), puis RCAS, la passe de netteté
 * de FSR 1 (AMD FidelityFX, licence MIT), qui rend le contour perdu par l'agrandissement et
 * atténue le flou de compression. Tout se fait sur le GPU (WebGL2), une fois par image et par session.
 *
 * Ce n'est pas une IA générative : rien n'est inventé dans l'image, elle est agrandie proprement.
 * Ne s'applique que si l'image est plus petite que sa taille d'affichage réelle (pixels physiques).
 */

const cache = new Map();
const LIMITE = 3840;          // largeur maximale produite
const SEUIL = 1.05;           // en dessous de ×1,05, l'image d'origine suffit
const NETTETE = 0.25;         // RCAS en « stops » : 0 = maximum, 0,25 = net sans halo

const VS = `#version 300 es
in vec2 p; out vec2 uv;
void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

// Lanczos-3 sur un axe : 6 échantillons par pixel produit.
const FS_LANCZOS = `#version 300 es
precision highp float;
uniform sampler2D src; uniform vec2 dir; uniform float scale; uniform ivec2 srcSize;
in vec2 uv; out vec4 o;
const float PI = 3.141592653589793;
float L(float x){ x = abs(x); if (x < 1e-5) return 1.0; if (x >= 3.0) return 0.0; float a = PI * x; return 3.0 * sin(a) * sin(a / 3.0) / (a * a); }
void main(){
  ivec2 op = ivec2(gl_FragCoord.xy);
  float along = dot(vec2(op), dir) + 0.5;
  float s = along / scale - 0.5;
  float base = floor(s);
  vec3 acc = vec3(0.0); float w = 0.0;
  for (int i = -2; i <= 3; i++) {
    float idx = base + float(i);
    float k = L(s - idx);
    ivec2 sp = dir.x > 0.5 ? ivec2(int(clamp(idx, 0.0, float(srcSize.x - 1))), op.y)
                           : ivec2(op.x, int(clamp(idx, 0.0, float(srcSize.y - 1))));
    acc += texelFetch(src, sp, 0).rgb * k; w += k;
  }
  o = vec4(clamp(acc / w, 0.0, 1.0), 1.0);
}`;

// RCAS (FSR 1) : netteté adaptative au contraste local, sans dépasser l'enveloppe min/max (pas de halo).
const FS_RCAS = `#version 300 es
precision highp float;
uniform sampler2D src; uniform float sharp; uniform ivec2 size;
in vec2 uv; out vec4 o;
vec3 at(ivec2 p){ return texelFetch(src, clamp(p, ivec2(0), size - 1), 0).rgb; }
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 b = at(p + ivec2(0, 1)), d = at(p + ivec2(-1, 0)), e = at(p), f = at(p + ivec2(1, 0)), h = at(p + ivec2(0, -1));
  vec3 mn4 = min(min(b, d), min(f, h)), mx4 = max(max(b, d), max(f, h));
  vec3 hitMin = min(mn4, e) / (4.0 * max(mx4, e) + 1e-5);
  vec3 hitMax = (1.0 - max(mx4, e)) / (4.0 * min(mn4, e) - 4.0 - 1e-5);
  vec3 lobeRGB = max(-hitMin, hitMax);
  float lobe = max(-0.1875, min(max(lobeRGB.r, max(lobeRGB.g, lobeRGB.b)), 0.0)) * sharp;
  o = vec4(clamp((lobe * (b + d + f + h) + e) / (4.0 * lobe + 1.0), 0.0, 1.0), 1.0);
}`;

function programa(gl, fs) {
    const mk = (t, s) => { const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh); if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh)); return sh; };
    const pr = gl.createProgram();
    gl.attachShader(pr, mk(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, mk(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(pr, 0, 'p'); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
    return pr;
}

function textura(gl, w, h, data = null) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (data) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, data);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return t;
}

function cargarImagen(url) {
    return new Promise((res, rej) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';           // CDN Steam et IGDB : Access-Control-Allow-Origin: *
        img.decoding = 'async';
        img.onload = () => res(img);
        img.onerror = () => rej(new Error('image illisible'));
        img.src = url;
    });
}

function agrandir(img, W, H) {
    const w = img.naturalWidth, h = img.naturalHeight;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, premultipliedAlpha: false, antialias: false });
    if (!gl) throw new Error('WebGL2 indisponible');
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    if (W > max || H > max || w > max || h > max) throw new Error('image trop grande pour le GPU');

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);

    const pL = programa(gl, FS_LANCZOS), pR = programa(gl, FS_RCAS);
    const tSrc = textura(gl, w, h, img);
    const tMid = textura(gl, W, h), tUp = textura(gl, W, H);
    const fbo = gl.createFramebuffer();
    const pasada = (prog, entrada, salida, ow, oh, setU) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, salida ? fbo : null);
        if (salida) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, salida, 0);
        gl.viewport(0, 0, ow, oh);
        gl.useProgram(prog);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, entrada);
        gl.uniform1i(gl.getUniformLocation(prog, 'src'), 0);
        setU(prog);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    // 1. horizontal, 2. vertical, 3. RCAS vers l'écran du canvas
    pasada(pL, tSrc, tMid, W, h, (p) => { gl.uniform2f(gl.getUniformLocation(p, 'dir'), 1, 0); gl.uniform1f(gl.getUniformLocation(p, 'scale'), W / w); gl.uniform2i(gl.getUniformLocation(p, 'srcSize'), w, h); });
    pasada(pL, tMid, tUp, W, H, (p) => { gl.uniform2f(gl.getUniformLocation(p, 'dir'), 0, 1); gl.uniform1f(gl.getUniformLocation(p, 'scale'), H / h); gl.uniform2i(gl.getUniformLocation(p, 'srcSize'), W, h); });
    pasada(pR, tUp, null, W, H, (p) => { gl.uniform1f(gl.getUniformLocation(p, 'sharp'), Math.pow(2, -NETTETE)); gl.uniform2i(gl.getUniformLocation(p, 'size'), W, H); });

    return new Promise((res, rej) => canvas.toBlob((b) => {
        [tSrc, tMid, tUp].forEach((t) => gl.deleteTexture(t));
        gl.deleteFramebuffer(fbo); gl.deleteBuffer(buf);
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        b ? res(b) : rej(new Error('encodage impossible'));
    }, 'image/jpeg', 0.93));
}

/**
 * Renvoie une image adaptée à une zone d'affichage (en pixels CSS), recadrée façon « cover ».
 * @returns {Promise<{url: string, escala: number, metodo: 'original'|'lanczos3+rcas', ancho: number, alto: number}>}
 */
export function imagenNitida(url, anchoCss, altoCss) {
    if (!url) return Promise.resolve({ url, escala: 1, metodo: 'original', ancho: 0, alto: 0 });
    const dpr = window.devicePixelRatio || 1;
    const clave = `${url}|${Math.round(anchoCss * dpr)}x${Math.round(altoCss * dpr)}`;
    if (cache.has(clave)) return cache.get(clave);
    const p = (async () => {
        const img = await cargarImagen(url);
        const w = img.naturalWidth, h = img.naturalHeight;
        const escala = Math.max((anchoCss * dpr) / w, (altoCss * dpr) / h);
        if (!(escala > SEUIL)) return { url, escala, metodo: 'original', ancho: w, alto: h };
        const f = Math.min(escala, LIMITE / w);
        const W = Math.round(w * f), H = Math.round(h * f);
        try {
            const blob = await agrandir(img, W, H);
            return { url: URL.createObjectURL(blob), escala: f, metodo: 'lanczos3+rcas', ancho: W, alto: H, origen: { ancho: w, alto: h } };
        } catch (e) {
            console.warn('[upscale] image laissée telle quelle :', e?.message || e);
            return { url, escala, metodo: 'original', ancho: w, alto: h };
        }
    })().catch(() => ({ url, escala: 1, metodo: 'original', ancho: 0, alto: 0 }));
    cache.set(clave, p);
    return p;
}
