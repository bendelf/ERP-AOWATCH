// AO·Watch — Netlify Function proxy
// Route GET  : /.netlify/functions/proxy?url=<encoded_url>  → fetch la page
// Route POST : /.netlify/functions/proxy                     → proxy API Anthropic

const https = require('https');
const http  = require('http');

// ── Helper : fetch GET avec redirections ──────────────────────────
function fetchUrl(targetUrl, hops = 0) {
  return new Promise((resolve, reject) => {
    if (hops > 5) return reject(new Error('Trop de redirections'));

    let parsed;
    try { parsed = new URL(targetUrl); }
    catch(e) { return reject(new Error('URL invalide : ' + targetUrl)); }

    const lib = parsed.protocol === 'https:' ? https : http;
    const options = {
      hostname: parsed.hostname,
      port:     parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path:     parsed.pathname + parsed.search,
      method:   'GET',
      timeout:  12000,
      headers: {
        'User-Agent':      'Mozilla/5.0 (compatible; AOWatch/4.0; +https://github.com)',
        'Accept':          'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
        'Accept-Encoding': 'identity',
        'Cache-Control':   'no-cache',
      },
    };

    const req = lib.request(options, (res) => {
      // Suivre les redirections
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        const loc = res.headers['location'];
        if (!loc) return reject(new Error('Redirection sans Location header'));
        const next = loc.startsWith('http') ? loc : `${parsed.protocol}//${parsed.host}${loc}`;
        return resolve(fetchUrl(next, hops + 1));
      }
      if (res.statusCode >= 400) {
        return reject(new Error(`HTTP ${res.statusCode} depuis ${parsed.hostname}`));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end',  () => resolve(Buffer.concat(chunks).toString('utf-8')));
      res.on('error', reject);
    });

    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout (12s)')); });
    req.on('error', reject);
    req.end();
  });
}

// ── Helper : POST JSON ────────────────────────────────────────────
function postJson(targetUrl, extraHeaders, payload) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(targetUrl); }
    catch(e) { return reject(new Error('URL invalide')); }

    const lib      = parsed.protocol === 'https:' ? https : http;
    const body     = JSON.stringify(payload);
    const options  = {
      hostname: parsed.hostname,
      port:     parsed.port || 443,
      path:     parsed.pathname + parsed.search,
      method:   'POST',
      timeout:  25000,
      headers:  {
        'Content-Type':   'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...extraHeaders,
      },
    };

    const req = lib.request(options, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end',  () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf-8') }));
      res.on('error', reject);
    });

    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout API (25s)')); });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ── CORS headers ─────────────────────────────────────────────────
const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-api-key, anthropic-version',
};

// ── Handler principal ─────────────────────────────────────────────
exports.handler = async function(event, context) {

  // Preflight CORS
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS, body: '' };
  }

  // ── GET : fetch une URL externe ──
  if (event.httpMethod === 'GET') {
    const targetUrl = (event.queryStringParameters || {}).url;
    if (!targetUrl) {
      return {
        statusCode: 400,
        headers: { ...CORS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Paramètre ?url= manquant' }),
      };
    }

    try {
      const content = await fetchUrl(decodeURIComponent(targetUrl));
      return {
        statusCode: 200,
        headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
        body: content,
      };
    } catch (err) {
      console.error('[proxy GET]', err.message, targetUrl);
      return {
        statusCode: 502,
        headers: { ...CORS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: err.message }),
      };
    }
  }

  // ── POST : proxy API Anthropic ──
  if (event.httpMethod === 'POST') {
    let parsed;
    try {
      parsed = JSON.parse(event.body || '{}');
    } catch(e) {
      return { statusCode: 400, headers: { ...CORS, 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'JSON invalide' }) };
    }

    const { targetUrl, headers: extraHeaders = {}, payload } = parsed;
    if (!targetUrl) {
      return { statusCode: 400, headers: { ...CORS, 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'targetUrl manquant' }) };
    }

    try {
      const result = await postJson(targetUrl, extraHeaders, payload);
      return {
        statusCode: result.status,
        headers: { ...CORS, 'Content-Type': 'application/json' },
        body: result.body,
      };
    } catch (err) {
      console.error('[proxy POST]', err.message);
      return {
        statusCode: 502,
        headers: { ...CORS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: err.message }),
      };
    }
  }

  return {
    statusCode: 405,
    headers: CORS,
    body: JSON.stringify({ error: 'Méthode non autorisée' }),
  };
};
