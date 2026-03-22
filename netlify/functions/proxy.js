// netlify/functions/proxy.js
// Fonction serverless Netlify — proxy HTTP côté serveur
// Appelée par le navigateur via /.netlify/functions/proxy?url=...

const https = require('https');
const http  = require('http');
const url   = require('url');

exports.handler = async (event) => {
  const headers = {
    'Access-Control-Allow-Origin':  '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers, body: '' };
  }

  // ── GET /proxy?url=... → fetch une page web ──
  if (event.httpMethod === 'GET') {
    const targetUrl = event.queryStringParameters?.url;
    if (!targetUrl) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'Paramètre url manquant' }) };
    }

    try {
      const content = await fetchUrl(targetUrl);
      return {
        statusCode: 200,
        headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' },
        body: content,
      };
    } catch (e) {
      return {
        statusCode: 502,
        headers,
        body: JSON.stringify({ error: e.message }),
      };
    }
  }

  // ── POST /proxy → proxy vers l'API Anthropic ──
  if (event.httpMethod === 'POST') {
    try {
      const { targetUrl, headers: extraHeaders, payload } = JSON.parse(event.body || '{}');
      if (!targetUrl) throw new Error('targetUrl manquant');

      const result = await postJson(targetUrl, extraHeaders || {}, payload);
      return {
        statusCode: result.status,
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: result.body,
      };
    } catch (e) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ error: e.message }),
      };
    }
  }

  return { statusCode: 405, headers, body: 'Method not allowed' };
};

// ── Fetch GET ──
function fetchUrl(targetUrl, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) return reject(new Error('Trop de redirections'));

    const parsed = url.parse(targetUrl);
    const lib    = parsed.protocol === 'https:' ? https : http;

    const options = {
      hostname: parsed.hostname,
      path:     parsed.path || '/',
      method:   'GET',
      timeout:  12000,
      headers:  {
        'User-Agent':      'Mozilla/5.0 (compatible; AOWatch/4.0)',
        'Accept':          'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'fr-FR,fr;q=0.9',
        'Accept-Encoding': 'identity',
      },
    };

    const req = lib.request(options, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        const loc = res.headers['location'];
        if (!loc) return reject(new Error('Redirection sans Location'));
        const newUrl = loc.startsWith('http') ? loc : `${parsed.protocol}//${parsed.host}${loc}`;
        return resolve(fetchUrl(newUrl, redirectCount + 1));
      }
      if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode}`));

      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    });

    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
    req.on('error', reject);
    req.end();
  });
}

// ── Proxy POST (API Claude) ──
function postJson(targetUrl, extraHeaders, payload) {
  return new Promise((resolve, reject) => {
    const parsed   = url.parse(targetUrl);
    const lib      = parsed.protocol === 'https:' ? https : http;
    const postData = JSON.stringify(payload);

    const options = {
      hostname: parsed.hostname,
      path:     parsed.path || '/',
      method:   'POST',
      timeout:  30000,
      headers:  {
        'Content-Type':   'application/json',
        'Content-Length': Buffer.byteLength(postData),
        ...extraHeaders,
      },
    };

    const req = lib.request(options, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf-8') }));
    });

    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout API')); });
    req.on('error', reject);
    req.write(postData);
    req.end();
  });
}
