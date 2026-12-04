'use strict';
// Media upload + path fixing against a fake WordPress.  node test/media.test.js
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { WpClient, SiteRepo, mediaSlug, altFromName, isMediaFile } = require('../src/core');

const media = [{ id: 1, slug: 'already-there', source_url: 'http://x/wp-content/uploads/2025/01/already-there.webp' }];
const uploads = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (c, d) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
  if (u.pathname === '/wp-json/') return send(200, {});
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    if (u.pathname === '/wp-json/wp/v2/media' && req.method === 'GET') return send(200, media.filter(m => m.slug === u.searchParams.get('slug')));
    if (u.pathname === '/wp-json/wp/v2/media' && req.method === 'POST') {
      const name = /filename="([^"]+)"/.exec(req.headers['content-disposition'])[1];
      uploads.push({ name, type: req.headers['content-type'], size: body.length });
      const slug = mediaSlug(name);
      const file = media.some(m => m.slug === slug) ? name.replace('.', '-1.') : name; // WP renames duplicates
      const m = { id: 100 + media.length, slug, source_url: `http://x/wp-content/uploads/2026/12/${file}` };
      media.push(m);
      return send(201, m);
    }
    const mm = /^\/wp-json\/wp\/v2\/media\/(\d+)$/.exec(u.pathname);
    if (mm) { const m = media.find(x => x.id === Number(mm[1])); Object.assign(m, JSON.parse(body)); return send(200, m); }
    send(404, { message: 'no' });
  });
});

(async () => {
  await new Promise(r => server.listen(0, r));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wpsync-media-'));
  try {
    assert.equal(mediaSlug('Hopf Parts_Cub Cadet.WEBP'), 'hopf-parts_cub-cadet');
    assert.equal(mediaSlug('briggs & straton logo.png'), 'briggs-straton-logo');
    assert.equal(altFromName('hopf-parts-cub-cadet.webp'), 'hopf parts cub cadet');
    assert.ok(isMediaFile('a.WEBP') && !isMediaFile('a.html'));

    const client = new WpClient(`http://127.0.0.1:${server.address().port}`, 'u', 'p');
    assert.equal((await client.findMedia('already-there')).id, 1);
    assert.equal(await client.findMedia('nope'), null);
    const data = await client.uploadMedia(Buffer.from('RIFFxxxxWEBP'), 'hopf-parts-echo.webp', { alt: 'ECHO' });
    assert.deepEqual(uploads[0], { name: 'hopf-parts-echo.webp', type: 'image/webp', size: 12 });
    assert.equal(media.find(m => m.id === data.id).alt_text, 'ECHO');
    await assert.rejects(client.uploadMedia(Buffer.from('x'), 'a.exe'), /no soportado/);

    // Page references the predicted path; upload landed in 2026/12 -> page is updated.
    const repo = new SiteRepo(root);
    repo.init({ site: 'http://x', types: [] });
    repo.writeLocal('pages/part-finder.html', '<img src="/wp-content/uploads/2026/11/hopf-parts-echo.webp"><img src="https://site.com/wp-content/uploads/2024/03/hopf-parts-echo.webp" alt=""><img src="/wp-content/uploads/2026/11/hopf-parts-echo.webp.bak">');
    repo.writeLocal('pages/other.html', '<img src="/wp-content/uploads/2026/11/other.webp">');
    const changed = repo.fixUploadPaths('hopf-parts-echo.webp', new URL(data.source_url).pathname);
    assert.deepEqual(changed, ['pages/part-finder.html']);
    assert.equal(repo.readLocal('pages/part-finder.html'), '<img src="/wp-content/uploads/2026/12/hopf-parts-echo.webp"><img src="/wp-content/uploads/2026/12/hopf-parts-echo.webp" alt=""><img src="/wp-content/uploads/2026/11/hopf-parts-echo.webp.bak">');
    assert.deepEqual(repo.fixUploadPaths('hopf-parts-echo.webp', '/wp-content/uploads/2026/12/hopf-parts-echo.webp'), []);

    // Duplicate name renamed by WordPress (-1) -> page points at the renamed file.
    const dup = await client.uploadMedia(Buffer.from('x'), 'hopf-parts-echo.webp');
    repo.fixUploadPaths('hopf-parts-echo.webp', new URL(dup.source_url).pathname);
    assert.ok(repo.readLocal('pages/part-finder.html').startsWith('<img src="/wp-content/uploads/2026/12/hopf-parts-echo-1.webp">'));
    console.log('All media tests passed');
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; server.close(); });
