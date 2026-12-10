'use strict';
// Rooktest: node test.js
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs'), os = require('os'), path = require('path');
const b = require('./build.js');

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'acier-dist-'));
const rates = JSON.parse(fs.readFileSync(path.join(__dirname, 'data/rates.json'), 'utf8'));

// validatie van tarieven
assert.deepStrictEqual(b.validateRates(rates), rates);
for (const breek of [r => { r.groups[0].tabs[0].rows[0].values[0] = 99; }, r => { r.groups[0].tabs[0].rows[0].values.pop(); }, r => { r.updated = '1-12-2026'; }, r => { r.groups[0].title = ''; }, r => { r.groups[0].tabs[0].rows[0].values[0] = '5,26'; }]) {
  const kopie = JSON.parse(JSON.stringify(rates)); breek(kopie);
  assert.throws(() => b.validateRates(kopie));
}
const xss = JSON.parse(JSON.stringify(rates)); xss.groups[0].title = '<script>alert(1)</script>';
assert(!b.renderRates(xss).includes('<script>alert(1)'));

// basispad
assert.strictEqual(b.withBase('<a href="/contact/"><img src="/a.png" srcset="/a.png 1x, /b.png 2x"><a href="//x.nl/"><a href="https://x.nl/">', '/r'),
  '<a href="/r/contact/"><img src="/r/a.png" srcset="/r/a.png 1x, /r/b.png 2x"><a href="//x.nl/"><a href="https://x.nl/">');
assert.strictEqual(b.cssWithBase("a{background:url('/assets/x.svg')}b{background:url(//x.nl/y)}", '/r'), "a{background:url('/r/assets/x.svg')}b{background:url(//x.nl/y)}");

// zonder wachtwoord wordt er niet gebouwd
assert.throws(() => b.build({ outDir: out }), /SITE_PASSWORD/);
assert.throws(() => b.build({ outDir: out, password: 'kort' }), /12 tekens/);

// versleutelde bouw: geen leesbare inhoud, wel te ontsleutelen met het wachtwoord
const pw = 'een-lang-testwachtwoord';
const r = b.build({ outDir: out, password: pw, base: '/acier-financieringen', repo: 'eigenaar/repo' });
assert(r.encrypted && r.pages >= 29);
const open = rel => {
  const html = fs.readFileSync(path.join(out, rel), 'utf8');
  assert(!/Acier|Achmea|5,26%/.test(html), rel + ' bevat leesbare inhoud');
  assert(html.includes('noindex'));
  const data = Buffer.from(html.match(/DATA="([^"]+)"/)[1], 'base64');
  const salt = Buffer.from(html.match(/SALT="([^"]+)"/)[1], 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', crypto.pbkdf2Sync(pw, salt, b.PBKDF2_ITERATIONS, 32, 'sha256'), data.subarray(0, 12));
  d.setAuthTag(data.subarray(-16));
  return Buffer.concat([d.update(data.subarray(12, -16)), d.final()]).toString('utf8');
};
const tarieven = open('onze-rentetarieven/index.html');
assert(tarieven.includes('5,26%') && tarieven.includes('01-12-2026') && !tarieven.includes('<!--RATES-->'));
assert(tarieven.includes('href="/acier-financieringen/assets/css/rates.css"'));
assert(open('index.html').includes('href="/acier-financieringen/beheer/"'));
assert(open('beheer/index.html').includes("REPO = 'eigenaar/repo'"));
assert(fs.readFileSync(path.join(out, 'robots.txt'), 'utf8').includes('Disallow: /'));
for (const f of fs.readdirSync(out, { recursive: true }).filter(f => String(f).endsWith('.html')))
  assert(!/Achmea/.test(fs.readFileSync(path.join(out, String(f)), 'utf8')), f + ' is niet versleuteld');
fs.rmSync(out, { recursive: true, force: true });
console.log('Alle tests geslaagd');
