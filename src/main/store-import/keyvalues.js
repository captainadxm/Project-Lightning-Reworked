// Parseur KeyValues de Valve (format texte des .vdf / .acf).
// Vrai parseur à pile : chaînes entre guillemets avec échappements, jetons nus,
// blocs imbriqués { }, commentaires //, conditions [$WIN32] ignorées.
// Lecture seule : ce module ne fait que transformer du texte en objet.
'use strict';

class KeyValuesError extends Error {
    constructor(message, line) {
        super(`${message} (ligne ${line})`);
        this.name = 'KeyValuesError';
        this.line = line;
    }
}

function tokenize(text) {
    const tokens = [];
    let i = 0;
    let line = 1;
    const n = text.length;
    if (text.charCodeAt(0) === 0xfeff) i = 1; // BOM

    while (i < n) {
        const c = text[i];
        if (c === '\n') { line++; i++; continue; }
        if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
        if (c === '/' && text[i + 1] === '/') {
            while (i < n && text[i] !== '\n') i++;
            continue;
        }
        if (c === '{' || c === '}') { tokens.push({ t: c, line }); i++; continue; }
        if (c === '[') {
            // Condition de plateforme : [$WIN32] … ignorée.
            const end = text.indexOf(']', i);
            if (end === -1) throw new KeyValuesError('Condition non fermée', line);
            i = end + 1;
            continue;
        }
        if (c === '"') {
            let out = '';
            i++;
            const startLine = line;
            while (true) {
                if (i >= n) throw new KeyValuesError('Chaîne non fermée', startLine);
                const ch = text[i];
                if (ch === '"') { i++; break; }
                if (ch === '\\' && i + 1 < n) {
                    const nx = text[i + 1];
                    if (nx === 'n') out += '\n';
                    else if (nx === 't') out += '\t';
                    else if (nx === '\\' || nx === '"') out += nx;
                    else out += '\\' + nx;
                    i += 2;
                    continue;
                }
                if (ch === '\n') line++;
                out += ch;
                i++;
            }
            tokens.push({ t: 's', v: out, line: startLine });
            continue;
        }
        // Jeton nu (sans guillemets) : jusqu'au prochain blanc, guillemet ou accolade.
        let start = i;
        while (i < n && !/[\s"{}]/.test(text[i])) i++;
        tokens.push({ t: 's', v: text.slice(start, i), line });
    }
    return tokens;
}

/**
 * Transforme un texte KeyValues en objet imbriqué.
 * Les clés en double gardent la première valeur (comportement de Steam pour ces fichiers).
 */
function parseKeyValues(text) {
    const tokens = tokenize(String(text || ''));
    const root = {};
    const stack = [root];
    let i = 0;

    while (i < tokens.length) {
        const tok = tokens[i];
        const current = stack[stack.length - 1];

        if (tok.t === '}') {
            if (stack.length === 1) throw new KeyValuesError('Accolade fermante en trop', tok.line);
            stack.pop();
            i++;
            continue;
        }
        if (tok.t !== 's') throw new KeyValuesError('Clé attendue', tok.line);

        const key = tok.v;
        const next = tokens[i + 1];
        if (!next) throw new KeyValuesError(`Valeur manquante pour « ${key} »`, tok.line);

        if (next.t === '{') {
            const child = {};
            if (!Object.prototype.hasOwnProperty.call(current, key)) current[key] = child;
            stack.push(child);
            i += 2;
            continue;
        }
        if (next.t === 's') {
            if (!Object.prototype.hasOwnProperty.call(current, key)) current[key] = next.v;
            i += 2;
            continue;
        }
        throw new KeyValuesError(`Valeur inattendue pour « ${key} »`, next.line);
    }
    if (stack.length !== 1) throw new KeyValuesError('Bloc non fermé', tokens[tokens.length - 1]?.line || 0);
    return root;
}

/** Accès insensible à la casse (les clés Valve n'ont pas de casse garantie). */
function kvGet(obj, key) {
    if (!obj || typeof obj !== 'object') return undefined;
    if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
    const low = String(key).toLowerCase();
    for (const k of Object.keys(obj)) if (k.toLowerCase() === low) return obj[k];
    return undefined;
}

module.exports = { parseKeyValues, kvGet, KeyValuesError };
