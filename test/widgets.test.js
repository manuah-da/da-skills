// Widgets (editable) + Additional CSS (read-only) against a fake WordPress.
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { WpClient, SiteRepo } = require('../src/core');

const widgets = [
  { id: 'block-2', id_base: 'block', sidebar: 'footer-1', instance: { raw: { content: '<!-- wp:paragraph --><p>Hi</p><!-- /wp:paragraph -->' } } },
  { id: 'nav_menu-3', id_base: 'nav_menu', sidebar: 'sidebar', instance: { raw: { title: 'Menu', nav_menu: 7 } } },
  { id: 'legacy-9', id_base: 'legacy', sidebar: 'sidebar', instance: { encoded: 'x', hash: 'y' } }, // not editable over REST
];
let css = 'body{color:red}\n.a{b:c}';
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (c, d) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
  if (u.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(`<html><head><style id="wp-custom-css">\n\t\t\t${css}\t\t</style></head></html>`); }
  if (u.pathname === '/wp-json/') return json(200, {});
  if (u.pathname === '/wp-json/wp/v2/types') return json(200, {});
  if (u.pathname === '/wp-json/wp/v2/widgets') return json(200, widgets);
  const m = /^\/wp-json\/wp\/v2\/widgets\/(.+)$/.exec(u.pathname);
  const w = m && widgets.find(x => x.id === m[1]);
  if (!w) return json(404, { message: 'no' });
  if (req.method === 'GET') return json(200, w);
  let body = '';
  req.on('data', c => (body += c)).on('end', () => { w.instance.raw = JSON.parse(body).instance.raw; json(200, w); });
});

(async () => {
  await new Promise(r => server.listen(0, r));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wpsync-w-'));
  try {
    const client = new WpClient(`http://127.0.0.1:${server.address().port}`, 'u', 'p');
    const types = (await client.listTypes()).filter(t => !['nav_menu', 'wpcf7_contact_form'].includes(t.slug)); // see menus/cf7 tests
    assert.deepEqual(types.map(t => t.slug), ['widget', 'custom_css']);
    assert.equal(await client.countItems(types[0]), 2);
    const repo = new SiteRepo(root);
    repo.init({ site: client.site, types });
    let r = await repo.pull(client);
    assert.deepEqual(r.added.sort(), ['css/additional.css', 'widgets/footer-1/block-2.html', 'widgets/sidebar/nav_menu-3.json']);
    assert.equal(repo.readLocal('css/additional.css'), 'body {\n  color:red\n}\n\n.a {\n  b:c\n}\n');
    assert.deepEqual(JSON.parse(repo.readLocal('widgets/sidebar/nav_menu-3.json')), { title: 'Menu', nav_menu: 7 });
    // editable locally (changes stay local): edit, see it as a change, push refuses, discard restores
    fs.writeFileSync(repo.abs('css/additional.css'), 'local tweak');
    assert.deepEqual(repo.status().map(c => [c.rel, c.kind]), [['css/additional.css', 'modified']]);
    assert.match((await repo.pushOne(client, 'css/additional.css')).message, /Appearance > Customize > Additional CSS/);
    repo.discard('css/additional.css');
    assert.deepEqual(repo.status(), []);

    // edit + push block widget and classic widget
    repo.writeLocal('widgets/footer-1/block-2.html', '<!-- wp:paragraph --><p>Hello</p><!-- /wp:paragraph -->');
    repo.writeLocal('widgets/sidebar/nav_menu-3.json', '{ "title": "Main menu", "nav_menu": 7 }');
    assert.equal((await repo.pushOne(client, 'widgets/footer-1/block-2.html')).result, 'pushed');
    assert.equal(widgets[0].instance.raw.content, '<!-- wp:paragraph --><p>Hello</p><!-- /wp:paragraph -->');
    const p2 = await repo.pushOne(client, 'widgets/sidebar/nav_menu-3.json');
    assert.equal(p2.result, 'pushed');
    assert.equal(widgets[1].instance.raw.title, 'Main menu');
    assert.equal(p2.normalized, true); // reformatted JSON written back
    assert.deepEqual(repo.status(), []);

    // invalid JSON is rejected before anything is sent
    repo.writeLocal('widgets/sidebar/nav_menu-3.json', '{ broken');
    await assert.rejects(repo.pushOne(client, 'widgets/sidebar/nav_menu-3.json'), /JSON del widget no es válido/);
    repo.discard('widgets/sidebar/nav_menu-3.json');

    // conflict: widget changed in WordPress meanwhile
    widgets[0].instance.raw.content = 'changed in admin';
    repo.writeLocal('widgets/footer-1/block-2.html', 'mine');
    assert.equal((await repo.pushOne(client, 'widgets/footer-1/block-2.html')).result, 'conflict');
    repo.discard('widgets/footer-1/block-2.html');

    // css: never pushed; refreshed on pull (also when the file is read-only); widget moved area -> file moves
    assert.equal((await repo.pushOne(client, 'css/additional.css')).result, 'skipped');
    css = 'body{color:blue}';
    widgets[1].sidebar = 'footer-2';
    r = await repo.pull(client);
    assert.equal(repo.readLocal('css/additional.css'), 'body {\n  color:blue\n}\n');
    assert.ok(r.moved.includes('widgets/sidebar/nav_menu-3.json → widgets/footer-2/nav_menu-3.json'));
    assert.equal(repo.readLocal('widgets/footer-1/block-2.html'), 'changed in admin');
    console.log('All widget/css tests passed');
  } finally {
    server.close();
    for (const f of ['css/additional.css']) { try { fs.chmodSync(path.join(root, f), 0o644); } catch {} }
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; server.close(); });
