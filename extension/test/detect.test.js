// Site like rivermarine.com: apex redirects to www, Cloudflare blocks a fake "Chrome" UA,
// and every REST route is hidden from guests (404 rest_no_route).
// Fake host names (rivermarine.test, www.rivermarine.test, ...) point at local servers through a fetch
// wrapper that follows redirects like the real one (Authorization is dropped on another origin).
const assert = require('node:assert/strict');
const http = require('node:http');
const { WpClient, sameSite } = require('../src/core');

const AUTH = 'Basic ' + Buffer.from('editor:abcd1234').toString('base64');
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=UTF-8' }); res.end(JSON.stringify(body)); };
const redirectTo = origin => (req, res) => { res.writeHead(301, { location: origin + req.url }); res.end(); };

const HOSTS = {}; // fake host name -> real local origin
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  let current = new URL(String(url));
  const headers = { ...(opts.headers || {}) };
  for (let hops = 0; hops < 5; hops++) {
    const real = HOSTS[current.hostname] ? HOSTS[current.hostname] + current.pathname + current.search : current.href;
    const res = await realFetch(real, { ...opts, headers, redirect: 'manual' });
    const location = res.headers.get('location');
    if (res.status < 300 || res.status > 399 || !location) {
      const finalUrl = current.href;
      return new Proxy(res, { get: (t, k) => (k === 'url' ? finalUrl : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
    }
    const next = new URL(location, current);
    if (next.origin !== current.origin) delete headers.Authorization;
    current = next;
  }
  throw new Error('too many redirects');
};

const servers = [];
const serve = handler => new Promise(r => {
  const s = http.createServer(handler);
  servers.push(s);
  s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`));
});

(async () => {
  try {
    HOSTS['www.rivermarine.test'] = await serve((req, res) => {
      if (/Chrome/.test(req.headers['user-agent'] || '')) { res.writeHead(403, { 'content-type': 'text/html' }); return res.end('<title>Attention Required! | Cloudflare</title>'); }
      if (req.headers.authorization !== AUTH) return json(res, 404, { code: 'rest_no_route', message: 'No route was found matching the URL and request method.' });
      if (req.url.startsWith('/wp-json/wp/v2/users/me')) return json(res, 200, { id: 7, name: 'Editor', roles: ['editor'] });
      if (req.url.startsWith('/wp-json/')) return json(res, 200, { name: 'River Marine', routes: {} });
      res.writeHead(404); res.end();
    });
    HOSTS['rivermarine.test'] = await serve(redirectTo('http://www.rivermarine.test'));

    const client = new WpClient('http://rivermarine.test', 'editor', 'abcd 1234');
    const me = await client.me();
    assert.equal(me.name, 'Editor');
    assert.equal(client.site, 'http://www.rivermarine.test', 'talks to the www host directly');
    assert.match(client.ua, /^WP-Sync/);
    assert.equal((await client.siteInfo()).name, 'River Marine', 'site name read with credentials');

    // a redirect to another domain is refused, and the password never reaches it
    let foreignAuth = 0;
    HOSTS['otro-sitio.test'] = await serve((req, res) => { if (req.headers.authorization) foreignAuth++; json(res, 200, { name: 'Otro', routes: {} }); });
    HOSTS['movido.test'] = await serve(redirectTo('http://otro-sitio.test'));
    const moved = new WpClient('http://movido.test', 'editor', 'abcd 1234');
    await assert.rejects(moved.me(), e => e.code === 'foreign_redirect' && /redirige a otro dominio \(otro-sitio\.test\)/.test(e.message));
    assert.equal(foreignAuth, 0, 'no credentials sent to the other domain');
    assert.equal(moved.site, 'http://movido.test');

    // a host with no WordPress at all still fails clearly
    const none = await serve((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<h1>hi</h1>'); });
    await assert.rejects(new WpClient(none, 'a', 'b').me(), /No se encontró la API REST/);
    console.log('All detect tests passed');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { for (const s of servers) { s.closeAllConnections(); s.close(); } }
})();

assert.ok(sameSite('rivermarine.com', 'www.rivermarine.com'));
assert.ok(sameSite('WWW.RiverMarine.com', 'rivermarine.com'));
assert.ok(!sameSite('rivermarine.com', 'evil.com'));
assert.ok(!sameSite('rivermarine.com', 'rivermarine.com.evil.com'));
assert.ok(!sameSite('shop.rivermarine.com', 'rivermarine.com'));

// stg and prd of the same site land in one parent folder
const { siteFolder, folderKey, hostBase } = require('../src/core');
assert.deepEqual(siteFolder('', 'https://rivermarinestg.wpenginepowered.com'), ['rivermarine', 'stg']);
assert.deepEqual(siteFolder('', 'https://www.rivermarine.com'), ['rivermarine', 'prd']);
assert.deepEqual(siteFolder('River Marine', 'https://www.rivermarine.com'), ['River Marine', 'prd']);
assert.equal(folderKey('River Marine'), folderKey(hostBase('https://rivermarine-stg.wpengine.com')));
