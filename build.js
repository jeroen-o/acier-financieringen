'use strict';
/*
 * Bouwt de site voor GitHub Pages: public/ + data/rates.json -> dist/
 * Geen dependencies. Gebruik: SITE_PASSWORD=... BASE_PATH=/acier-financieringen node build.js
 *
 * - tarieventabellen worden uit data/rates.json in de pagina gezet;
 * - alle interne links krijgen het basispad van GitHub Pages;
 * - elke pagina wordt versleuteld (AES-256-GCM); de bezoeker ontgrendelt met het wachtwoord.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PBKDF2_ITERATIONS = 600000;

/* ---------- tarieven ---------- */
function validateRates(input) {
  const str = (v, max, what) => {
    if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Error(`Ongeldige ${what}`);
    return v.trim();
  };
  if (!input || typeof input !== 'object') throw new Error('Ongeldige invoer');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.updated) || isNaN(Date.parse(input.updated))) throw new Error('Ongeldige wijzigingsdatum');
  if (!Array.isArray(input.groups) || !input.groups.length || input.groups.length > 20) throw new Error('Ongeldige groepen');
  return {
    updated: input.updated,
    groups: input.groups.map(g => {
      if (!Array.isArray(g.tabs) || g.tabs.length < 1 || g.tabs.length > 2) throw new Error('Een groep heeft 1 of 2 tabbladen');
      return {
        title: str(g.title, 200, 'titel'),
        tabs: g.tabs.map(t => {
          if (!Array.isArray(t.columns) || t.columns.length < 1 || t.columns.length > 8) throw new Error('Ongeldige kolommen');
          if (!Array.isArray(t.rows) || t.rows.length < 1 || t.rows.length > 30) throw new Error('Ongeldige rijen');
          const columns = t.columns.map(c => str(c, 40, 'kolomnaam'));
          return {
            name: str(t.name, 80, 'tabnaam'),
            columns,
            rows: t.rows.map(r => {
              if (!Array.isArray(r.values) || r.values.length !== columns.length) throw new Error('Aantal waarden komt niet overeen met de kolommen');
              return {
                label: str(r.label, 80, 'rijnaam'),
                values: r.values.map(v => {
                  if (v === null) return null;
                  if (typeof v !== 'number' || !isFinite(v) || v < 0 || v > 25) throw new Error('Een rentepercentage moet tussen 0 en 25 liggen (of leeg voor n.v.t.)');
                  return Math.round(v * 100) / 100;
                }),
              };
            }),
          };
        }),
      };
    }),
  };
}

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtPct = v => v === null ? 'n.v.t.' : v.toFixed(2).replace('.', ',') + '%';
const fmtDate = iso => iso.split('-').reverse().join('-');

function renderRates(rates) {
  let n = 0;
  const sections = rates.groups.map((g, gi) => {
    const inputs = g.tabs.map((t, ti) => {
      const id = `tab${++n}`;
      return `<input class="rt-in-${ti + 1}" id="${id}" type="radio" name="tabs${gi + 1}"${ti === 0 ? ' checked' : ''}>
							<label for="${id}"><h2 class="heading-3">${esc(t.name)}</h2></label>`;
    }).join('\n\t\t\t\t\t\t\t');
    const tables = g.tabs.map((t, ti) => `<div class="text-3 rt-c-${ti + 1}">
								<table><caption style="position:absolute;left:-9999px">${esc(g.title)} – ${esc(t.name)}</caption><tbody>
								<tr><td></td>${t.columns.map(c => `<th scope="col">${esc(c)}</th>`).join('')}</tr>
								${t.rows.map(r => `<tr><th scope="row">${esc(r.label)}</th>${r.values.map(v => `<td>${fmtPct(v)}</td>`).join('')}</tr>`).join('\n\t\t\t\t\t\t\t\t')}
								</tbody></table>
							</div>`).join('\n\t\t\t\t\t\t\t');
    return `<section class="rates-group">
			<div class="container">
				<div class="row row-1">
					<div class="col col-1">
						<div class="heading-1 dark">${esc(g.title)}</div>
						<div class="rates-box">
							${inputs}
							${tables}
						</div>
					</div>
				</div>
			</div>
		</section>`;
  }).join('\n\t\t');
  return `${sections}
		<section class="rates-group rates-meta">
			<div class="container">
				<div class="row row-1">
					<div class="col col-1">
						<div class="text-4">
							<p>Tarieven zijn voor het laatst gewijzigd op: ${fmtDate(rates.updated)}</p>
							<p><strong>Disclaimer</strong><br>Wij zorgen ervoor dat de rentes op de website zo actueel en betrouwbaar mogelijk zijn. <br>Zijn de rentes toch (tijdelijk) niet correct en lijdt u daardoor schade?&nbsp;<br>Dan is Acier Financieringen daarvoor niet aansprakelijk.</p>
						</div>
					</div>
				</div>
			</div>
		</section>`;
}

/* ---------- basispad ---------- */
function withBase(html, base) {
  if (!base) return html;
  const fix = u => (u.startsWith('/') && !u.startsWith('//') ? base + u : u);
  return html
    .replace(/\b(href|src|action)="([^"]*)"/g, (m, a, u) => `${a}="${fix(u)}"`)
    .replace(/\bsrcset="([^"]*)"/g, (m, v) => `srcset="${v.split(',').map(p => { const t = p.trim().split(/\s+/); t[0] = fix(t[0]); return t.join(' '); }).join(', ')}"`);
}
const cssWithBase = (css, base) => (base ? css.replace(/url\((['"]?)\/(?!\/)/g, `url($1${base}/`) : css);

/* ---------- versleuteling ---------- */
function makeKey(password, salt) { return crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 32, 'sha256'); }
function encrypt(text, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  return Buffer.concat([iv, c.update(text, 'utf8'), c.final(), c.getAuthTag()]).toString('base64');
}
function lockedPage(payload, salt) {
  return `<!DOCTYPE html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex, nofollow, noarchive">
<title>Testomgeving</title>
<style>
body{margin:0;font-family:Arial,Helvetica,sans-serif;background:#f4f4f4;color:#222;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:16px;box-sizing:border-box}
form{background:#fff;border:1px solid #ccc;border-radius:4px;padding:28px;max-width:360px;width:100%;box-sizing:border-box}
h1{font-size:20px;margin:0 0 8px}p{font-size:14px;margin:0 0 16px;color:#444}
label{display:block;font-size:14px;font-weight:bold;margin-bottom:6px}
input{width:100%;box-sizing:border-box;font-size:16px;padding:9px 10px;border:1px solid #777;border-radius:3px}
button{margin-top:16px;font-size:16px;padding:10px 18px;border:0;border-radius:3px;background:#622181;color:#fff;cursor:pointer}
button:disabled{opacity:.6}
input:focus-visible,button:focus-visible{outline:3px solid #14679e;outline-offset:1px}
#fout{color:#b00020;font-size:14px;margin:12px 0 0;min-height:1.2em}
</style>
</head>
<body>
<form id="f" hidden>
<h1>Afgeschermde testomgeving</h1>
<p>Voer het wachtwoord in om deze pagina te bekijken.</p>
<label for="w">Wachtwoord</label>
<input id="w" type="password" autocomplete="current-password" required autofocus>
<button id="b" type="submit">Bekijken</button>
<p id="fout" role="alert"></p>
</form>
<script>
(function(){
var DATA="${payload}",SALT="${salt}",ITER=${PBKDF2_ITERATIONS},SLOT="testomgeving-sleutel-"+SALT;
function bytes(b){var s=atob(b),a=new Uint8Array(s.length);for(var i=0;i<s.length;i++)a[i]=s.charCodeAt(i);return a}
function b64(a){var s="";a=new Uint8Array(a);for(var i=0;i<a.length;i++)s+=String.fromCharCode(a[i]);return btoa(s)}
function show(html){document.open();document.write(html);document.close()}
function open(raw){
  return crypto.subtle.importKey("raw",raw,"AES-GCM",false,["decrypt"]).then(function(k){
    var d=bytes(DATA);return crypto.subtle.decrypt({name:"AES-GCM",iv:d.slice(0,12)},k,d.slice(12));
  }).then(function(p){return new TextDecoder().decode(p)});
}
function derive(pw){
  return crypto.subtle.importKey("raw",new TextEncoder().encode(pw),"PBKDF2",false,["deriveBits"]).then(function(k){
    return crypto.subtle.deriveBits({name:"PBKDF2",salt:bytes(SALT),iterations:ITER,hash:"SHA-256"},k,256);
  });
}
var f=document.getElementById("f"),fout=document.getElementById("fout"),b=document.getElementById("b");
function ask(){f.hidden=false}
f.addEventListener("submit",function(e){
  e.preventDefault();fout.textContent="";b.disabled=true;
  derive(document.getElementById("w").value).then(function(raw){
    return open(raw).then(function(html){try{sessionStorage.setItem(SLOT,b64(raw))}catch(x){}show(html)});
  }).catch(function(){b.disabled=false;fout.textContent="Het wachtwoord is onjuist."});
});
if(!window.crypto||!crypto.subtle){f.hidden=false;fout.textContent="Deze pagina werkt alleen via https in een moderne browser.";return}
var saved=null;try{saved=sessionStorage.getItem(SLOT)}catch(x){}
if(saved)open(bytes(saved)).then(show).catch(ask);else ask();
})();
</script>
</body>
</html>
`;
}

/* ---------- bouwen ---------- */
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

function build({ outDir = path.join(ROOT, 'dist'), base = '', password = '', repo = '', branch = 'main', allowPlain = false } = {}) {
  base = base.replace(/\/+$/, '');
  if (base && !/^\/[\w.\-/]*$/.test(base)) throw new Error('Ongeldig BASE_PATH');
  if (!password && !allowPlain) throw new Error('SITE_PASSWORD ontbreekt. De site wordt niet onversleuteld gepubliceerd (zie README.md).');
  if (password && password.length < 12) throw new Error('SITE_PASSWORD moet minimaal 12 tekens hebben.');
  const rates = validateRates(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/rates.json'), 'utf8')));
  const ratesHtml = renderRates(rates);
  const salt = crypto.createHash('sha256').update(`pages:${repo}`).digest().subarray(0, 16);
  const key = password ? makeKey(password, salt) : null;

  fs.rmSync(outDir, { recursive: true, force: true });
  const src = path.join(ROOT, 'public');
  let pages = 0;
  for (const file of walk(src)) {
    const rel = path.relative(src, file);
    const dest = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (file.endsWith('.html')) {
      let html = fs.readFileSync(file, 'utf8');
      html = html.replace('<!--RATES-->', () => ratesHtml)
        .replace(/__REPO__/g, repo).replace(/__BRANCH__/g, branch)
        .replace('<head>', '<head>\n<meta name="robots" content="noindex, nofollow, noarchive">');
      html = withBase(html, base);
      fs.writeFileSync(dest, key ? lockedPage(encrypt(html, key), salt.toString('base64')) : html);
      pages++;
    } else if (file.endsWith('.css')) {
      fs.writeFileSync(dest, cssWithBase(fs.readFileSync(file, 'utf8'), base));
    } else fs.copyFileSync(file, dest);
  }
  fs.writeFileSync(path.join(outDir, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
  fs.writeFileSync(path.join(outDir, '.nojekyll'), '');
  fs.writeFileSync(path.join(outDir, '404.html'), lockedPage(key ? encrypt(withBase('<!doctype html><html lang="nl"><meta charset="utf-8"><title>Pagina niet gevonden</title><body style="font-family:sans-serif;padding:40px"><h1>Pagina niet gevonden</h1><p><a href="/">Terug naar de homepage</a></p></body></html>', base), key) : '', salt.toString('base64')));
  return { pages, encrypted: !!key };
}

if (require.main === module) {
  try {
    const r = build({
      base: process.env.BASE_PATH || '',
      password: process.env.SITE_PASSWORD || '',
      repo: process.env.GITHUB_REPOSITORY || '',
      branch: process.env.GITHUB_REF_NAME || 'main',
      allowPlain: process.env.PUBLISH_UNENCRYPTED === 'true',
    });
    console.log(`Gebouwd: ${r.pages} pagina's, ${r.encrypted ? 'versleuteld' : 'ONVERSLEUTELD'}.`);
  } catch (e) { console.error('Bouwen mislukt: ' + e.message); process.exit(1); }
}

module.exports = { build, validateRates, renderRates, withBase, cssWithBase, PBKDF2_ITERATIONS };
