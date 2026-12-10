'use strict';
// Rooktest: node test.js
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs'), os = require('os'), path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acier-'));
fs.copyFileSync(path.join(__dirname, 'data/rates.json'), path.join(tmp, 'rates.json'));
process.env.DATA_DIR = tmp;
process.env.SESSION_SECRET = 'test';
process.env.ENTRA_TENANT_ID = 'tenant-1'; process.env.ENTRA_CLIENT_ID = 'client-1';
process.env.ENTRA_CLIENT_SECRET = 'x'; process.env.ENTRA_ALLOWED_USERS = 'a@b.nl';
const s = require('./server.js');
s.cfg.adminHash = s.hashPassword('een-lang-testwachtwoord');
const http = require('http');

(async () => {
  assert(s.verifyPassword('een-lang-testwachtwoord', s.cfg.adminHash));
  assert(!s.verifyPassword('fout', s.cfg.adminHash));
  assert.strictEqual(s.unseal(s.seal({ exp: Date.now() - 1 })), null);
  assert.strictEqual(s.unseal(s.seal({ exp: Date.now() + 1e4 }) + 'x'), null);

  // id_token-validatie met een lokaal sleutelpaar
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1' };
  const mk = (claims, key = privateKey) => {
    const now = Math.floor(Date.now() / 1000);
    const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1' })).toString('base64url');
    const p = Buffer.from(JSON.stringify({ aud: 'client-1', tid: 'tenant-1', iss: 'https://login.microsoftonline.com/tenant-1/v2.0', exp: now + 300, nbf: now - 5, nonce: 'n', ...claims })).toString('base64url');
    return `${h}.${p}.${crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key).toString('base64url')}`;
  };
  assert.strictEqual(s.verifyIdToken(mk({ email: 'a@b.nl' }), [jwk], { nonce: 'n' }).email, 'a@b.nl');
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  for (const bad of [mk({}, other), mk({ aud: 'x' }), mk({ tid: 'x' }), mk({ nonce: 'x' }), mk({ exp: 1 })])
    assert.throws(() => s.verifyIdToken(bad, [jwk], { nonce: 'n' }));

  const srv = http.createServer((q, r) => s.handle(q, r).catch(e => { console.error(e); r.end(); })).listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'acier-beheer' };
  const rates = await (await fetch(base + '/api/rates')).json();
  let page = await (await fetch(base + '/onze-rentetarieven/')).text();
  assert(page.includes('5,26%') && page.includes('01-12-2026') && !page.includes('<!--RATES-->'));
  assert.strictEqual((await fetch(base + '/')).status, 200);
  assert.strictEqual((await fetch(base + '/..%2fserver.js')).status, 403);
  assert.strictEqual((await fetch(base + '/%2e%2e/%2e%2e/etc/passwd')).status, 404);

  rates.groups[0].tabs[0].rows[0].values[0] = 9.99; rates.updated = '2027-01-02';
  const put = (cookie, h = H, body = rates) => fetch(base + '/api/admin/rates', { method: 'PUT', headers: { ...h, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  assert.strictEqual((await put()).status, 401);
  assert.strictEqual((await fetch(base + '/api/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ username: 'beheer', password: 'fout' }) })).status, 401);
  const login = await fetch(base + '/api/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ username: 'beheer', password: 'een-lang-testwachtwoord' }) });
  assert.strictEqual(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.strictEqual((await put(cookie, { 'Content-Type': 'application/json' })).status, 403); // CSRF-header ontbreekt
  assert.strictEqual((await put(cookie, { ...H, Origin: 'https://kwaad.example' })).status, 403);
  const bad = JSON.parse(JSON.stringify(rates)); bad.groups[0].tabs[0].rows[0].values[0] = 99;
  assert.strictEqual((await put(cookie, H, bad)).status, 400);
  bad.groups[0].tabs[0].rows[0].values[0] = 1; bad.groups[0].title = '<script>alert(1)</script>';
  assert.strictEqual((await put(cookie, H, bad)).status, 200);
  assert(!(await (await fetch(base + '/onze-rentetarieven/')).text()).includes('<script>alert(1)'));
  assert.strictEqual((await put(cookie)).status, 200);
  page = await (await fetch(base + '/onze-rentetarieven/')).text();
  assert(page.includes('9,99%') && page.includes('02-01-2027'));
  const hist = await (await fetch(base + '/api/admin/history', { headers: { cookie } })).json();
  assert.strictEqual(hist.length, 2); assert.strictEqual(hist[0].user, 'beheer');
  for (let i = 0; i < 5; i++) await fetch(base + '/api/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ username: 'beheer', password: 'fout' }) });
  assert.strictEqual((await fetch(base + '/api/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ username: 'beheer', password: 'een-lang-testwachtwoord' }) })).status, 429);
  const ms = await fetch(base + '/api/auth/microsoft', { redirect: 'manual' });
  assert(ms.headers.get('location').startsWith('https://login.microsoftonline.com/tenant-1/oauth2/v2.0/authorize?'));

  // testomgeving: alles achter Basic-wachtwoord, noindex
  s.cfg.stagingHash = s.hashPassword('test-omgeving-wachtwoord');
  const basic = pw => ({ Authorization: 'Basic ' + Buffer.from('test:' + pw).toString('base64'), 'X-Forwarded-For': '9.9.9.9' });
  s.cfg.secure = true; // X-Forwarded-For telt mee, zodat de eerdere blokkade van dit IP niet stoort
  for (const u of ['/', '/api/rates', '/assets/css/website.css', '/beheer/']) assert.strictEqual((await fetch(base + u, { headers: { 'X-Forwarded-For': '9.9.9.9' } })).status, 401);
  assert.strictEqual((await fetch(base + '/', { headers: basic('fout') })).status, 401);
  const ok = await fetch(base + '/', { headers: basic('test-omgeving-wachtwoord') });
  assert.strictEqual(ok.status, 200);
  assert(ok.headers.get('x-robots-tag').includes('noindex'));
  assert((await ok.text()).includes('<meta name="robots" content="noindex'));
  assert((await (await fetch(base + '/robots.txt', { headers: basic('test-omgeving-wachtwoord') })).text()).includes('Disallow: /'));
  srv.close();
  console.log('Alle tests geslaagd');
})().catch(e => { console.error(e); process.exit(1); });
