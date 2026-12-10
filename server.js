'use strict';
/*
 * Acier Financieringen — statische site + beheer van rentetarieven.
 * Geen dependencies, geen build-step: `node server.js`.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const RATES_FILE = path.join(DATA_DIR, 'rates.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.jsonl');

loadEnvFile(path.join(ROOT, '.env'));

const cfg = {
  port: Number(process.env.PORT) || 3000,
  baseUrl: (process.env.BASE_URL || '').replace(/\/$/, ''),
  secure: process.env.NODE_ENV === 'production',
  sessionSecret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  sessionHours: 8,
  adminUser: process.env.ADMIN_USERNAME || 'beheer',
  adminHash: process.env.ADMIN_PASSWORD_HASH || '',
  stagingUser: process.env.STAGING_USERNAME || 'test',
  stagingHash: process.env.STAGING_PASSWORD_HASH || '',
  entra: {
    tenant: process.env.ENTRA_TENANT_ID || '',
    clientId: process.env.ENTRA_CLIENT_ID || '',
    clientSecret: process.env.ENTRA_CLIENT_SECRET || '',
    allowed: (process.env.ENTRA_ALLOWED_USERS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean),
  },
};
const entraEnabled = () => !!(cfg.entra.tenant && cfg.entra.clientId && cfg.entra.clientSecret && cfg.entra.allowed.length);
const passwordEnabled = () => !!cfg.adminHash;

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

/* ---------- wachtwoord (scrypt) ---------- */
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [alg, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const a = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64);
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

/* ---------- ondertekende cookies ---------- */
const b64u = b => Buffer.from(b).toString('base64url');
function seal(obj) {
  const body = b64u(JSON.stringify(obj));
  return `${body}.${crypto.createHmac('sha256', cfg.sessionSecret).update(body).digest('base64url')}`;
}
function unseal(token) {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const want = crypto.createHmac('sha256', cfg.sessionSecret).update(body).digest('base64url');
  if (!safeEqual(sig, want)) return null;
  try {
    const obj = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return obj.exp && obj.exp > Date.now() ? obj : null;
  } catch { return null; }
}
function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function setCookie(res, name, value, maxAgeSec) {
  const c = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (cfg.secure) c.push('Secure');
  res.setHeader('Set-Cookie', [...(res.getHeader('Set-Cookie') || []), c.join('; ')]);
}
const session = req => unseal(cookies(req).acier_session);
function startSession(res, user, method) {
  setCookie(res, 'acier_session', seal({ user, method, exp: Date.now() + cfg.sessionHours * 3600e3 }), cfg.sessionHours * 3600);
}

/* ---------- brute-force-rem ---------- */
const attempts = new Map();
function throttled(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter(t => now - t < 15 * 60e3);
  attempts.set(ip, list);
  return list.length >= 5;
}
const noteFailure = ip => attempts.get(ip).push(Date.now());

/* ---------- testomgeving: hele site achter wachtwoord (HTTP Basic) + noindex ---------- */
const stagingEnabled = () => !!cfg.stagingHash;
const stagingOk = new Set();
function stagingGate(req, res) {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  const header = req.headers.authorization || '';
  const key = crypto.createHash('sha256').update(header).digest('hex');
  if (stagingOk.has(key)) return true;
  const ip = clientIp(req);
  if (throttled(ip)) { res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '900' }); res.end('Te veel pogingen. Probeer het over 15 minuten opnieuw.'); return false; }
  const m = header.match(/^Basic (.+)$/);
  if (m) {
    const raw = Buffer.from(m[1], 'base64').toString('utf8');
    const i = raw.indexOf(':');
    if (i > 0 && safeEqual(raw.slice(0, i), cfg.stagingUser) && verifyPassword(raw.slice(i + 1), cfg.stagingHash)) { stagingOk.add(key); return true; }
    noteFailure(ip);
  }
  res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Testomgeving", charset="UTF-8"', 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end('Deze testomgeving is afgeschermd.');
  return false;
}

/* ---------- tarieven ---------- */
const readRates = () => JSON.parse(fs.readFileSync(RATES_FILE, 'utf8'));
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
function saveRates(rates, user) {
  const tmp = RATES_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(rates, null, 2));
  fs.renameSync(tmp, RATES_FILE);
  fs.appendFileSync(HISTORY_FILE, JSON.stringify({ at: new Date().toISOString(), user, rates }) + '\n');
}
function readHistory(limit = 25) {
  if (!fs.existsSync(HISTORY_FILE)) return [];
  return fs.readFileSync(HISTORY_FILE, 'utf8').split('\n').filter(Boolean).slice(-limit).reverse().map(l => JSON.parse(l));
}

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtPct = v => v === null ? 'n.v.t.' : v.toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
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
								<table><caption class="sr-only" style="position:absolute;left:-9999px">${esc(g.title)} – ${esc(t.name)}</caption><tbody>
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

/* ---------- Microsoft Entra ID (OpenID Connect, authorization code + PKCE) ---------- */
const authority = () => `https://login.microsoftonline.com/${cfg.entra.tenant}`;
const redirectUri = req => `${cfg.baseUrl || `http://${req.headers.host}`}/api/auth/microsoft/callback`;
let jwksCache = { at: 0, keys: [] };
async function jwks() {
  if (Date.now() - jwksCache.at > 3600e3) {
    const r = await fetch(`${authority()}/discovery/v2.0/keys`);
    if (!r.ok) throw new Error('JWKS ophalen mislukt');
    jwksCache = { at: Date.now(), keys: (await r.json()).keys };
  }
  return jwksCache.keys;
}
function verifyIdToken(token, keys, { nonce, now = Date.now() }) {
  const [h, p, s] = String(token).split('.');
  if (!h || !p || !s) throw new Error('Ongeldig id_token');
  const header = JSON.parse(Buffer.from(h, 'base64url'));
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  if (header.alg !== 'RS256') throw new Error('Onverwacht algoritme');
  const jwk = keys.find(k => k.kid === header.kid);
  if (!jwk) throw new Error('Onbekende sleutel');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(s, 'base64url'));
  if (!ok) throw new Error('Handtekening klopt niet');
  if (claims.aud !== cfg.entra.clientId) throw new Error('Verkeerde audience');
  if (claims.tid !== cfg.entra.tenant || claims.iss !== `${authority()}/v2.0`) throw new Error('Verkeerde tenant');
  if (!(claims.exp * 1000 > now - 60e3) || !(claims.nbf * 1000 < now + 60e3)) throw new Error('Token verlopen');
  if (!nonce || claims.nonce !== nonce) throw new Error('Nonce klopt niet');
  return claims;
}

/* ---------- http-hulpjes ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.pdf': 'application/pdf', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
function redirect(res, to) { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end(); }
function readBody(req, limit = 200e3) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('Te groot')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('Ongeldige JSON')); } });
    req.on('error', reject);
  });
}
const clientIp = req => (cfg.secure && (req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress;
/* CSRF: schrijfacties alleen als JSON, met eigen header en vanaf dezelfde origin. */
function sameOrigin(req) {
  if (req.headers['x-requested-with'] !== 'acier-beheer') return false;
  if (!/^application\/json/.test(req.headers['content-type'] || '')) return false;
  const o = req.headers.origin;
  if (!o) return true;
  try { return new URL(o).host === (cfg.baseUrl ? new URL(cfg.baseUrl).host : req.headers.host); } catch { return false; }
}

function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { res.writeHead(400); return res.end(); }
  let file = path.normalize(path.join(PUBLIC, rel));
  if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  let stat = fs.existsSync(file) ? fs.statSync(file) : null;
  if (stat && stat.isDirectory()) {
    if (!pathname.endsWith('/')) return redirect(res, pathname + '/');
    file = path.join(file, 'index.html');
    stat = fs.existsSync(file) ? fs.statSync(file) : null;
  }
  if (!stat) {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end('<!doctype html><html lang="nl"><meta charset="utf-8"><title>Pagina niet gevonden</title><body style="font-family:sans-serif;padding:40px"><h1>Pagina niet gevonden</h1><p><a href="/">Terug naar de homepage</a></p></body></html>');
  }
  const ext = path.extname(file).toLowerCase();
  const headers = { 'Content-Type': TYPES[ext] || 'application/octet-stream' };
  if (ext === '.html') {
    headers['Cache-Control'] = 'no-cache';
    let html = fs.readFileSync(file, 'utf8');
    if (stagingEnabled()) html = html.replace('<head>', '<head>\n<meta name="robots" content="noindex, nofollow, noarchive">');
    if (html.includes('<!--RATES-->')) html = html.replace('<!--RATES-->', renderRates(readRates()));
    res.writeHead(200, headers);
    return res.end(req.method === 'HEAD' ? undefined : html);
  }
  headers['Cache-Control'] = 'public, max-age=3600';
  headers['Content-Length'] = stat.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (cfg.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');

  if (stagingEnabled()) {
    if (!stagingGate(req, res)) return;
    if (p === '/robots.txt') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('User-agent: *\nDisallow: /\n'); }
  }

  if (!p.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    if (p.startsWith('/beheer')) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    return serveStatic(req, res, p);
  }

  if (p === '/api/rates' && req.method === 'GET') return json(res, 200, readRates());

  if (p === '/api/auth/status' && req.method === 'GET') {
    const s = session(req);
    return json(res, 200, { user: s ? s.user : null, password: passwordEnabled(), microsoft: entraEnabled() });
  }

  if (p === '/api/auth/login' && req.method === 'POST') {
    if (!sameOrigin(req)) return json(res, 403, { error: 'Verzoek geweigerd' });
    if (!passwordEnabled()) return json(res, 400, { error: 'Inloggen met wachtwoord is niet ingesteld' });
    const ip = clientIp(req);
    if (throttled(ip)) return json(res, 429, { error: 'Te veel pogingen. Probeer het over 15 minuten opnieuw.' });
    const body = await readBody(req, 5e3);
    const okUser = safeEqual(String(body.username || '').toLowerCase(), cfg.adminUser.toLowerCase());
    const okPass = verifyPassword(String(body.password || ''), cfg.adminHash);
    if (!okUser || !okPass) { noteFailure(ip); return json(res, 401, { error: 'Gebruikersnaam of wachtwoord onjuist' }); }
    startSession(res, cfg.adminUser, 'wachtwoord');
    return json(res, 200, { user: cfg.adminUser });
  }

  if (p === '/api/auth/logout' && req.method === 'POST') {
    if (!sameOrigin(req)) return json(res, 403, { error: 'Verzoek geweigerd' });
    setCookie(res, 'acier_session', '', 0);
    return json(res, 200, {});
  }

  if (p === '/api/auth/microsoft' && req.method === 'GET') {
    if (!entraEnabled()) return redirect(res, '/beheer/?fout=sso-uit');
    const state = crypto.randomBytes(16).toString('hex');
    const nonce = crypto.randomBytes(16).toString('hex');
    const verifier = crypto.randomBytes(32).toString('base64url');
    setCookie(res, 'acier_oidc', seal({ state, nonce, verifier, exp: Date.now() + 600e3 }), 600);
    const q = new URLSearchParams({
      client_id: cfg.entra.clientId, response_type: 'code', redirect_uri: redirectUri(req), response_mode: 'query',
      scope: 'openid profile email', state, nonce,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    });
    return redirect(res, `${authority()}/oauth2/v2.0/authorize?${q}`);
  }

  if (p === '/api/auth/microsoft/callback' && req.method === 'GET') {
    const tx = unseal(cookies(req).acier_oidc);
    setCookie(res, 'acier_oidc', '', 0);
    try {
      if (!entraEnabled() || !tx || !url.searchParams.get('code') || !safeEqual(url.searchParams.get('state') || '', tx.state)) throw new Error('Ongeldige aanmelding');
      const r = await fetch(`${authority()}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: cfg.entra.clientId, client_secret: cfg.entra.clientSecret, grant_type: 'authorization_code',
          code: url.searchParams.get('code'), redirect_uri: redirectUri(req), code_verifier: tx.verifier,
        }),
      });
      const tok = await r.json();
      if (!r.ok || !tok.id_token) throw new Error('Token-uitwisseling mislukt');
      const claims = verifyIdToken(tok.id_token, await jwks(), { nonce: tx.nonce });
      const who = String(claims.preferred_username || claims.email || '').toLowerCase();
      if (!who || !cfg.entra.allowed.includes(who)) return redirect(res, '/beheer/?fout=geen-toegang');
      startSession(res, who, 'microsoft');
      return redirect(res, '/beheer/');
    } catch (e) {
      console.error('[sso]', e.message);
      return redirect(res, '/beheer/?fout=sso');
    }
  }

  if (p.startsWith('/api/admin/')) {
    const s = session(req);
    if (!s) return json(res, 401, { error: 'Niet ingelogd' });
    if (p === '/api/admin/history' && req.method === 'GET') return json(res, 200, readHistory());
    if (p === '/api/admin/rates' && req.method === 'PUT') {
      if (!sameOrigin(req)) return json(res, 403, { error: 'Verzoek geweigerd' });
      let rates;
      try { rates = validateRates(await readBody(req)); } catch (e) { return json(res, 400, { error: e.message }); }
      saveRates(rates, s.user);
      console.log(`[tarieven] gewijzigd door ${s.user}`);
      return json(res, 200, rates);
    }
  }
  return json(res, 404, { error: 'Niet gevonden' });
}

if (require.main === module) {
  if (process.argv[2] === 'hash') {
    const pw = process.argv[3];
    if (!pw || pw.length < 12) { console.error('Gebruik: node server.js hash "<wachtwoord van minimaal 12 tekens>"'); process.exit(1); }
    console.log(`Hash (voor ADMIN_PASSWORD_HASH of STAGING_PASSWORD_HASH):\n${hashPassword(pw)}`);
    process.exit(0);
  }
  if (!process.env.SESSION_SECRET) console.warn('Let op: SESSION_SECRET ontbreekt; sessies vervallen bij een herstart.');
  if (!passwordEnabled() && !entraEnabled()) console.warn('Let op: geen inlogmethode ingesteld; het beheer is niet bereikbaar. Zie README.md.');
  if (stagingEnabled()) console.log('Testomgeving: hele site achter wachtwoord, noindex actief.');
  http.createServer((req, res) => {
    handle(req, res).catch(e => { console.error(e); if (!res.headersSent) json(res, 500, { error: 'Serverfout' }); else res.end(); });
  }).listen(cfg.port, () => console.log(`Acier Financieringen draait op http://localhost:${cfg.port}`));
}

module.exports = { handle, cfg, hashPassword, verifyPassword, verifyIdToken, validateRates, renderRates, seal, unseal };
