// A host that answers 429 Too Many Requests (WP Engine / Cloudflare rate limit) must not be reported
// as "no REST API", and a single 429 during a request is retried.
const assert = require('node:assert/strict');
const http = require('node:http');
const { WpClient } = require('../src/core');

const json = (res, status, body, extra) => { res.writeHead(status, { 'content-type': 'application/json', ...(extra || {}) }); res.end(JSON.stringify(body)); };
const tooMany = res => { res.writeHead(429, { 'content-type': 'text/html', 'retry-after': '0' }); res.end('<h1>429 Too Many Requests</h1>'); };

// 1) always rate limited → clear message
const limited = http.createServer((req, res) => tooMany(res));

// 2) REST works, but the first call to /wp/v2/pages answers 429 once
let pagesHits = 0;
const flaky = http.createServer((req, res) => {
  if (req.url.includes('wp/v2/pages')) {
    pagesHits++;
    if (pagesHits === 1) return tooMany(res);
    return json(res, 200, [{ id: 1 }]);
  }
  return json(res, 200, { name: 'Site', routes: {} });
});

limited.listen(0, () => flaky.listen(0, async () => {
  try {
    const a = new WpClient(`http://127.0.0.1:${limited.address().port}`, 'u', 'p');
    await assert.rejects(a.me(), err => /429/.test(err.message) && !/No se encontró la API REST/.test(err.message));

    const b = new WpClient(`http://127.0.0.1:${flaky.address().port}`, 'u', 'p');
    const { data } = await b.request('wp/v2/pages');
    assert.deepEqual(data, [{ id: 1 }]);
    assert.equal(pagesHits, 2, 'retried once after the 429');
    console.log('All rate-limit tests passed');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { limited.close(); flaky.close(); }
}));
