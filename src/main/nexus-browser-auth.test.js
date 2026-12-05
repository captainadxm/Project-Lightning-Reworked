// [rework] Fenêtre Nexus : UA, hôtes de captcha / connexion, permissions. node --test src/main/nexus-browser-auth.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const nav = require('./nexus-browser');

test('UA : Chrome de la même version majeure que le Chromium embarqué, sans Electron ni nom d’app', () => {
    const ua = nav.uaChrome('144.0.7559.60', 'win32');
    assert.equal(ua, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36');
    assert.doesNotMatch(ua, /electron|lightning|project/i);
});

test('captcha et connexion tierce autorisés dans la fenêtre, le reste non', () => {
    for (const u of [
        'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/x',
        'https://www.google.com/recaptcha/api2/anchor?k=x', 'https://www.recaptcha.net/recaptcha/api.js',
        'https://accounts.google.com/o/oauth2/v2/auth?x', 'https://steamcommunity.com/openid/login', 'https://appleid.apple.com/auth/authorize'
    ]) assert.equal(nav.hostAuth(u), true, u);
    for (const u of ['http://challenges.cloudflare.com/x', 'https://evil-google.com/', 'https://google.com.evil.io/', 'https://example.com/', 'javascript:alert(1)'])
        assert.equal(nav.hostAuth(u), false, u);
    // le site Nexus lui-même reste géré par hostPermitido
    assert.equal(nav.hostPermitido('https://users.nexusmods.com/auth/sign_in'), true);
});

test('permissions : stockage pour les captchas, rien de sensible', () => {
    for (const p of ['storage-access', 'top-level-storage-access', 'clipboard-sanitized-write', 'fullscreen']) assert.equal(nav.permisoOk(p), true, p);
    for (const p of ['media', 'geolocation', 'notifications', 'openExternal', 'midi', 'hid']) assert.equal(nav.permisoOk(p), false, p);
});
