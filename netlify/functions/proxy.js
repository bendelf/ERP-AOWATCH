// AO·Watch — Netlify Function proxy v2
// GET  /.netlify/functions/proxy?url=<encoded>  → fetch page web
// POST /.netlify/functions/proxy                 → proxy API Anthropic

const https = require('https');
const http  = require('http');

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-api-key, anthropic-version',
};

// ── fetch GET avec suivi de redirections ──────────────────────────
function httpGet(rawUrl, hops) {
  hops = hops || 0;
  return new Promise(function(resolve, reject) {
    if (hops > 5) { return reject(new Error('Trop de redirections')); }

    var parsed;
    try { parsed = new URL(rawUrl); }
    catch(e) { return reject(new Error('URL invalide: ' + rawUrl)); }

    var lib = parsed.protocol === 'https:' ? https : http;
    var port = parsed.port ? parseInt(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);

    var options = {
      hostname: parsed.hostname,
      port:     port,
      path:     parsed.pathname + parsed.search,
      method:   'GET',
      timeout:  15000,
      headers: {
        'User-Agent':      'Mozilla/5.0 (compatible; AOWatch/4.0)',
        'Accept':          'text/html,application/xhtml+xml,application/xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'fr-FR,fr;q=0.9',
        'Accept-Encoding': 'identity',
      },
    };

    var req = lib.request(options, function(res) {
      if ([301,302,303,307,308].indexOf(res.statusCode) !== -1) {
        var loc = res.headers['location'];
        if (!loc) { return reject(new Error('Redirection sans Location')); }
        var next = loc.indexOf('http') === 0 ? loc : parsed.protocol + '//' + parsed.host + loc;
        return resolve(httpGet(next, hops + 1));
      }
      if (res.statusCode >= 400) {
        return reject(new Error('HTTP ' + res.statusCode + ' depuis ' + parsed.hostname));
      }
      var chunks = [];
      res.on('data', function(c) { chunks.push(c); });
      res.on('end',  function()  { resolve({ body: Buffer.concat(chunks).toString('utf-8'), contentType: res.headers['content-type'] || '' }); });
      res.on('error', reject);
    });

    req.on('timeout', function() { req.destroy(); reject(new Error('Timeout (15s)')); });
    req.on('error', reject);
    req.end();
  });
}

// ── POST JSON ──────────────────────────────────────────────────────
function httpPost(rawUrl, extraHeaders, payload) {
  return new Promise(function(resolve, reject) {
    var parsed;
    try { parsed = new URL(rawUrl); }
    catch(e) { return reject(new Error('URL invalide')); }

    var lib    = parsed.protocol === 'https:' ? https : http;
    var body   = JSON.stringify(payload);
    var hdrs   = Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, extraHeaders);
    var options = { hostname: parsed.hostname, port: 443, path: parsed.pathname + parsed.search, method: 'POST', timeout: 25000, headers: hdrs };

    var req = lib.request(options, function(res) {
      var chunks = [];
      res.on('data', function(c) { chunks.push(c); });
      res.on('end',  function()  { resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf-8') }); });
      res.on('error', reject);
    });
    req.on('timeout', function() { req.destroy(); reject(new Error('Timeout API')); });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ── Handler ────────────────────────────────────────────────────────
exports.handler = function(event, context, callback) {
  // OPTIONS preflight
  if (event.httpMethod === 'OPTIONS') {
    return callback(null, { statusCode: 204, headers: CORS, body: '' });
  }

  // GET — fetch une URL
  if (event.httpMethod === 'GET') {
    var rawUrl = (event.queryStringParameters || {}).url;
    if (!rawUrl) {
      return callback(null, { statusCode: 400, headers: Object.assign({}, CORS, {'Content-Type':'application/json'}), body: JSON.stringify({ error: 'Paramètre ?url= manquant' }) });
    }
    var targetUrl;
    try { targetUrl = decodeURIComponent(rawUrl); } catch(e) { targetUrl = rawUrl; }

    httpGet(targetUrl).then(function(result) {
      callback(null, { statusCode: 200, headers: Object.assign({}, CORS, {'Content-Type': result.contentType || 'text/plain; charset=utf-8'}), body: result.body });
    }).catch(function(err) {
      console.error('[proxy GET]', err.message, targetUrl);
      callback(null, { statusCode: 502, headers: Object.assign({}, CORS, {'Content-Type':'application/json'}), body: JSON.stringify({ error: err.message }) });
    });
    return;
  }

  // POST — proxy API Anthropic
  if (event.httpMethod === 'POST') {
    var parsed;
    try { parsed = JSON.parse(event.body || '{}'); }
    catch(e) { return callback(null, { statusCode: 400, headers: Object.assign({}, CORS, {'Content-Type':'application/json'}), body: JSON.stringify({ error: 'JSON invalide' }) }); }

    if (!parsed.targetUrl) {
      return callback(null, { statusCode: 400, headers: Object.assign({}, CORS, {'Content-Type':'application/json'}), body: JSON.stringify({ error: 'targetUrl manquant' }) });
    }

    httpPost(parsed.targetUrl, parsed.headers || {}, parsed.payload).then(function(result) {
      callback(null, { statusCode: result.status, headers: Object.assign({}, CORS, {'Content-Type':'application/json'}), body: result.body });
    }).catch(function(err) {
      console.error('[proxy POST]', err.message);
      callback(null, { statusCode: 502, headers: Object.assign({}, CORS, {'Content-Type':'application/json'}), body: JSON.stringify({ error: err.message }) });
    });
    return;
  }

  callback(null, { statusCode: 405, headers: CORS, body: 'Method not allowed' });
};
