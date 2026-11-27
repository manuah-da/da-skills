'use strict';
// Classic menus as JSON: pull, reorder, nest, add, remove, rename, conflicts, validation.
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { WpClient, SiteRepo, parseMenu } = require('../src/core');

const menus = [{ id: 7, name: 'Primary', slug: 'primary', locations: ['main_menu'] }];
let nextId = 200;
const mk = (id, title, extra) => ({ id, title: { raw: title, rendered: title }, url: '', attr_title: '', description: '', type: 'custom', object: 'custom', object_id: id, parent: 0, menu_order: 0, target: '', classes: [''], xfn: [''], menus: 7, status: 'publish', ...extra });
let items = [
  mk(101, 'Home', { url: '/', menu_order: 1 }),
  mk(102, '', { type: 'post_type', object: 'page', object_id: 45, url: 'http://x/inventory/', menu_order: 2 }),
  mk(103, 'New', { url: '/inventory/new/', parent: 102, menu_order: 3 }),
  mk(104, 'Used', { url: '/inventory/used/', parent: 102, menu_order: 4, target: '_blank' }),
  mk(105, 'Contact', { url: '/contact-us/', menu_order: 5, classes: ['cta', 'btn'] }),
];
const calls = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (c, d, h = {}) => { res.writeHead(c, { 'Content-Type': 'application/json', ...h }); res.end(JSON.stringify(d)); };
  let body = '';
  req.on('data', c => (body += c)).on('end', () => {
    const p = u.pathname.replace('/wp-json/', '');
    if (u.pathname === '/wp-json/') return json(200, {});
    if (req.method !== 'GET') calls.push(`${req.method} ${p}`);
    const b = body ? JSON.parse(body) : {};
    if (p === 'wp/v2/menus') return json(200, menus);
    let m = /^wp\/v2\/menus\/(\d+)$/.exec(p);
    if (m) { const menu = menus.find(x => x.id === +m[1]); if (req.method === 'POST') Object.assign(menu, b); return json(200, menu); }
    if (p === 'wp/v2/menu-items' && req.method === 'GET') {
      const list = items.filter(i => !u.searchParams.get('menus') || i.menus === +u.searchParams.get('menus')).sort((a, c) => a.menu_order - c.menu_order);
      const per = +u.searchParams.get('per_page'), page = +u.searchParams.get('page') || 1;
      return json(200, list.slice((page - 1) * per, page * per), { 'X-WP-TotalPages': Math.ceil(list.length / per) || 1 });
    }
    const norm = x => ({ ...x, title: { raw: x.title, rendered: x.title }, url: x.type === 'custom' ? x.url : `http://x/page-${x.object_id}/` });
    if (p === 'wp/v2/menu-items' && req.method === 'POST') { const it = mk(nextId++, '', norm(b)); items.push(it); return json(201, it); }
    m = /^wp\/v2\/menu-items\/(\d+)$/.exec(p);
    const it = m && items.find(i => i.id === +m[1]);
    if (!it) return json(404, { message: 'no item' });
    if (req.method === 'DELETE') { items = items.filter(i => i !== it); return json(200, { deleted: true }); }
    Object.assign(it, norm({ ...it, ...b, title: b.title ?? it.title.raw })); return json(200, it);
  });
});

(async () => {
  await new Promise(r => server.listen(0, r));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wpsync-menu-'));
  try {
    const client = new WpClient(`http://127.0.0.1:${server.address().port}`, 'u', 'p');
    const repo = new SiteRepo(root);
    repo.init({ site: client.site, types: (await client.listTypes().catch(() => [])).length ? [] : [] });
    repo.saveConfig({ ...repo.loadConfig(), types: [{ slug: 'nav_menu', name: 'Menús', restBase: 'menus', ns: 'wp/v2', kind: 'menus' }] });
    await repo.pull(client);
    const rel = 'menus/primary.json';
    const doc = JSON.parse(repo.readLocal(rel));
    assert.equal(doc.name, 'Primary');
    assert.deepEqual(doc.locations, ['main_menu']);
    assert.deepEqual(doc.items.map(i => i.id), [101, 102, 105]);
    assert.deepEqual(doc.items[1], { id: 102, title: '', type: 'post_type', object: 'page', object_id: 45, url: 'http://x/inventory/', children: [{ id: 103, title: 'New', url: '/inventory/new/' }, { id: 104, title: 'Used', url: '/inventory/used/', target: '_blank' }] });
    assert.equal(doc.items[2].classes, 'cta btn');

    // Edit: move Contact first, put Used at top level, rename New, add a custom link under Inventory,
    // add a page link, delete Home, rename the menu.
    const [home, inv, contact] = doc.items;
    const [newer, used] = inv.children;
    newer.title = 'New Inventory';
    inv.children = [newer, { title: 'Specials', url: '/specials/' }];
    doc.name = 'Main';
    doc.items = [contact, inv, used, { title: '', object: 'page', object_id: 77 }];
    repo.writeLocal(rel, JSON.stringify(doc, null, 2));
    calls.length = 0;
    const res = await repo.pushOne(client, rel);
    assert.equal(res.result, 'pushed');
    assert.equal(menus[0].name, 'Main');
    assert.ok(calls.includes('DELETE wp/v2/menu-items/101'));
    const tree = JSON.parse(repo.readLocal(rel)); // rewritten from WordPress with the new ids
    const shape = list => list.map(i => [i.title || `page ${i.object_id}`, ...(i.children ? [shape(i.children)] : [])]);
    assert.deepEqual(shape(tree.items), [['Contact'], ['page 45', [['New Inventory'], ['Specials']]], ['Used'], ['page 77']]);
    assert.ok(tree.items[1].children[1].id >= 200 && tree.items[3].id >= 200);
    assert.deepEqual(repo.status(), []);

    // Nothing changed -> nothing sent
    calls.length = 0;
    assert.equal((await repo.pushOne(client, rel)).result, 'skipped');
    assert.deepEqual(calls, []);

    // Conflict: someone edits the menu in wp-admin meanwhile
    items.find(i => i.id === 105).title = { raw: 'Contact Us', rendered: 'Contact Us' };
    const d2 = JSON.parse(repo.readLocal(rel)); d2.items[2].title = 'Pre-owned';
    repo.writeLocal(rel, JSON.stringify(d2, null, 2));
    assert.equal((await repo.pushOne(client, rel)).result, 'conflict');
    repo.discard(rel);
    await repo.pull(client);
    assert.equal(JSON.parse(repo.readLocal(rel)).items[0].title, 'Contact Us');

    // Validation happens before anything is sent
    const bad = (mutate, re) => { repo.discard(rel); const d = JSON.parse(repo.readLocal(rel)); mutate(d); repo.writeLocal(rel, JSON.stringify(d)); return assert.rejects(repo.pushOne(client, rel), re); };
    calls.length = 0;
    await bad(d => d.items.push({ title: 'No url' }), /necesita "url"/);
    await bad(d => d.items.push({ id: 999, title: 'x', url: '/x' }), /id": 999 no existe/);
    await bad(d => d.items.push({ ...d.items[0] }), /repetido/);
    await bad(d => { d.items = 'x'; }, /lista "items"/);
    repo.writeLocal(rel, '{ nope');
    await assert.rejects(repo.pushOne(client, rel), /JSON del menú no es válido/);
    assert.deepEqual(calls, []);
    assert.equal(parseMenu('{"items":[{"title":"a","url":"/a","children":[{"title":"b","url":"/b"}]}]}').flat.map(n => n.order).join(), '1,2');
    console.log('All menu tests passed');
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; server.close(); });
