'use strict';
// Posts as folders (index.html + post.json), renames (= slug change), trash, link updates,
// against a fake WordPress REST API.
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { WpClient, SiteRepo, findCategory } = require('../src/core');

let origin = '';
const db = {
  pages: [
    { id: 1, slug: 'home', parent: 0, title: 'Home', status: 'publish', content: '<p>Home <a href="/about/">About</a> <a href="/services/oil/">Oil</a></p>' },
    { id: 2, slug: 'about', parent: 0, title: 'About', status: 'publish', content: '<h1>About</h1>' },
    { id: 3, slug: 'services', parent: 0, title: 'Services', status: 'publish', content: '<h1>Services</h1>' },
    { id: 4, slug: 'oil', parent: 3, title: 'Oil', status: 'publish', content: '<h1>Oil</h1>' },
    { id: 5, slug: 'old-promo', parent: 0, title: 'Old promo', status: 'draft', content: '<h1>Old promo</h1>' },
  ],
  posts: [
    { id: 10, slug: 'velocity', title: 'Polaris adds Velocity', status: 'publish', date: '2019-02-01T00:00:00', excerpt: '', categories: [1], featured_media: 100, content: '<!-- wp:paragraph -->\n<p>Velocity</p>\n<!-- /wp:paragraph -->' },
    { id: 11, slug: 'draft-post', title: 'Draft post', status: 'draft', date: '2026-12-01T10:00:00', excerpt: '', categories: [], featured_media: 0, content: '<p>Draft</p>' },
  ],
};
const categories = [{ id: 1, slug: 'news', name: 'News' }, { id: 2, slug: 'tips', name: 'Tips' }];
const media = [
  { id: 100, slug: 'velocity', source_url: () => `${origin}/wp-content/uploads/2026/12/velocity.webp` },
  { id: 101, slug: 'new-post-featured', source_url: () => `${origin}/wp-content/uploads/2026/12/new-post-featured.webp` },
];
let nextId = 50;
const linkOf = (kind, p) => {
  if (kind === 'posts') return `${origin}/blog/${p.slug}/`;
  const chain = [];
  for (let cur = p; cur; cur = db.pages.find(x => x.id === cur.parent)) chain.unshift(cur.slug);
  return `${origin}/${chain.join('/')}/`;
};
const view = (kind, p) => ({
  ...p, title: { raw: p.title, rendered: p.title }, content: { raw: p.content }, link: linkOf(kind, p),
  modified_gmt: p.modified || '2026-12-01T00:00:00', ...(kind === 'posts' ? { excerpt: { raw: p.excerpt } } : {}),
});
const uniqueSlug = (kind, p) => {
  const taken = s => db[kind].some(x => x !== p && x.status !== 'trash' && x.slug === s && (kind === 'posts' || x.parent === p.parent));
  let s = p.slug;
  for (let n = 2; taken(s); n++) s = `${p.slug}-${n}`;
  p.slug = s;
};

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (c, d) => { res.writeHead(c, { 'Content-Type': 'application/json', 'X-WP-TotalPages': '1', 'X-WP-Total': String(Array.isArray(d) ? d.length : 1) }); res.end(JSON.stringify(d)); };
  let body = '';
  req.on('data', c => (body += c)).on('end', () => {
    const r = u.pathname.replace(/^\/wp-json\//, '');
    if (u.pathname === '/wp-json/') return json(200, {});
    if (r === 'wp/v2/settings') return json(200, { page_on_front: 1, page_for_posts: 0, default_category: 1 });
    if (r === 'wp/v2/categories' && req.method === 'POST') {
      const b = JSON.parse(body);
      const slug = b.slug || b.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const hit = categories.find(c => c.slug === slug || c.name === b.name);
      if (hit) return json(400, { code: 'term_exists', message: 'A term with the name provided already exists.', data: { status: 400, term_id: hit.id } });
      const c = { id: nextId++, slug, name: b.name };
      categories.push(c);
      return json(201, c);
    }
    if (r === 'wp/v2/categories') return json(200, categories);
    if (r === 'wp/v2/media') {
      const include = (u.searchParams.get('include') || '').split(',').filter(Boolean).map(Number);
      const slug = u.searchParams.get('slug');
      const search = u.searchParams.get('search');
      const list = media.filter(m => (include.length ? include.includes(m.id) : true) && (slug ? m.slug === slug : true) && (search ? m.slug.includes(search) : true));
      return json(200, list.map(m => ({ id: m.id, slug: m.slug, source_url: m.source_url() })));
    }
    const m = /^wp\/v2\/(pages|posts)(?:\/(\d+))?$/.exec(r);
    if (!m) return json(404, { code: 'rest_no_route', message: 'No route' });
    const kind = m[1];
    const id = m[2] && Number(m[2]);
    if (!id && req.method === 'GET') {
      const slug = u.searchParams.get('slug');
      return json(200, db[kind].filter(p => p.status !== 'trash' && (!slug || p.slug === slug)).map(p => view(kind, p)));
    }
    if (!id && req.method === 'POST') {
      const b = JSON.parse(body);
      const p = { id: nextId++, parent: 0, excerpt: '', categories: [], featured_media: 0, date: '2026-12-18T09:00:00', ...b };
      if (kind === 'posts' && p.status !== 'draft') uniqueSlug(kind, p);
      db[kind].push(p);
      return json(201, view(kind, p));
    }
    const p = db[kind].find(x => x.id === id);
    if (!p || p.status === 'trash') return json(404, { code: 'rest_post_invalid_id', message: 'Invalid post ID.' });
    if (req.method === 'GET') return json(200, view(kind, p));
    if (req.method === 'DELETE') { p.status = 'trash'; return json(200, view(kind, p)); }
    const b = JSON.parse(body);
    Object.assign(p, b);
    if (b.slug) uniqueSlug(kind, p);
    p.modified = new Date(Date.now() + nextId++ * 1000).toISOString().slice(0, 19);
    return json(200, view(kind, p));
  });
});

const PAGE = { slug: 'page', name: 'Páginas', restBase: 'pages', ns: 'wp/v2', hierarchical: true };
const POST = { slug: 'post', name: 'Entradas', restBase: 'posts', ns: 'wp/v2', hierarchical: false };

(async () => {
  await new Promise(r => server.listen(0, r));
  origin = `http://127.0.0.1:${server.address().port}`;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wpsync-posts-'));
  try {
    const client = new WpClient(origin, 'u', 'p');
    const repo = new SiteRepo(root);
    repo.init({ site: client.site, types: [PAGE, POST] });
    const kinds = () => repo.status().map(c => `${c.kind} ${c.rel}${c.from ? ' <- ' + c.from : ''}`);

    // ---- pull: posts as folders ----
    let r = await repo.pull(client);
    assert.ok(r.added.includes('posts/velocity/index.html') && r.added.includes('posts/velocity/post.json'), r.added.join());
    assert.ok(r.added.includes('pages/services/oil.html'));
    const meta = JSON.parse(repo.readLocal('posts/velocity/post.json'));
    assert.deepEqual(meta, { title: 'Polaris adds Velocity', status: 'publish', date: '2019-02-01T00:00:00', excerpt: '', categories: ['news'], featured: '/wp-content/uploads/2026/12/velocity.webp' });
    assert.equal(repo.entryOf('posts/velocity/post.json').postId, 10);
    assert.deepEqual(repo.status(), []);

    // ---- post.json edits: categories + date; unchanged featured keeps its id ----
    repo.writeLocal('posts/velocity/post.json', JSON.stringify({ ...meta, categories: ['news', 'tips'], date: '2019-03-05T08:30:00' }, null, 2) + '\n');
    assert.deepEqual(kinds(), ['modified posts/velocity/post.json']);
    let p = await repo.pushOne(client, 'posts/velocity/post.json');
    assert.equal(p.result, 'pushed');
    assert.deepEqual(db.posts[0].categories, [1, 2]);
    assert.equal(db.posts[0].date, '2019-03-05T08:30:00');
    assert.equal(db.posts[0].featured_media, 100);
    assert.deepEqual(repo.status(), []);

    // bad category → nothing sent
    repo.writeLocal('posts/velocity/post.json', JSON.stringify({ ...meta, categories: ['nope'] }, null, 2));
    await assert.rejects(repo.pushOne(client, 'posts/velocity/post.json'), /no existe en el sitio: nope/);
    assert.deepEqual(db.posts[0].categories, [1, 2]);
    repo.discard('posts/velocity/post.json');

    // a category by its name; an empty list → the site's default category (never a post without one)
    assert.equal(findCategory(categories, 'Tips').id, 2);
    assert.equal(findCategory(categories, 'TIPS').id, 2);
    assert.equal(findCategory(categories, '2').id, 2);
    assert.equal(findCategory(categories, 'Nope'), null);
    repo.writeLocal('posts/velocity/post.json', JSON.stringify({ ...meta, categories: ['Tips'] }, null, 2) + '\n');
    p = await repo.pushOne(client, 'posts/velocity/post.json');
    assert.deepEqual(db.posts[0].categories, [2]);
    assert.deepEqual(JSON.parse(repo.readLocal('posts/velocity/post.json')).categories, ['tips']); // the file gets the slug
    repo.writeLocal('posts/velocity/post.json', JSON.stringify({ ...meta, categories: [] }, null, 2) + '\n');
    p = await repo.pushOne(client, 'posts/velocity/post.json');
    assert.deepEqual(db.posts[0].categories, [1]);
    assert.deepEqual(JSON.parse(repo.readLocal('posts/velocity/post.json')).categories, ['news']);

    // a missing category can be created first (what "Subir" offers); creating it twice returns the same one
    const events = await client.createCategory('Events', 'events');
    assert.equal(events.slug, 'events');
    assert.equal((await client.createCategory('Events', 'events')).id, events.id);
    repo.writeLocal('posts/velocity/post.json', JSON.stringify({ ...meta, categories: ['news', 'events'] }, null, 2) + '\n');
    p = await repo.pushOne(client, 'posts/velocity/post.json');
    assert.deepEqual(db.posts[0].categories, [1, events.id]);
    assert.deepEqual(repo.status(), []);

    // ---- editing a draft + "Publicado" publishes it and refreshes its post.json ----
    repo.writeLocal('posts/draft-post/index.html', '<p>Draft, now final</p>');
    p = await repo.pushOne(client, 'posts/draft-post/index.html', { publish: true });
    assert.equal(p.result, 'pushed');
    assert.equal(db.posts[1].status, 'publish');
    assert.equal(JSON.parse(repo.readLocal('posts/draft-post/post.json')).status, 'publish');
    assert.deepEqual(repo.status(), []);

    // ---- new post folder ----
    repo.writeLocal('posts/new-post/index.html', '<!-- wp:paragraph -->\n<p>Brand new</p>\n<!-- /wp:paragraph -->\n');
    repo.writeLocal('posts/new-post/post.json', JSON.stringify({ title: 'Brand new post', date: '2020-01-02T10:00:00', excerpt: 'Short', categories: ['news'], featured: '/wp-content/uploads/2026/12/new-post-featured.webp' }));
    assert.deepEqual(kinds(), ['added posts/new-post/index.html']);
    p = await repo.pushOne(client, 'posts/new-post/index.html', { status: 'publish', categories: ['tips'] });
    assert.equal(p.result, 'created');
    const created = db.posts.find(x => x.slug === 'new-post');
    assert.equal(created.status, 'publish');
    assert.deepEqual(created.categories, [2]); // the category chosen when uploading wins
    assert.equal(created.featured_media, 101);
    assert.equal(created.date, '2020-01-02T10:00:00');
    assert.equal(JSON.parse(repo.readLocal('posts/new-post/post.json')).categories[0], 'tips');
    assert.equal(repo.entryOf('posts/new-post/index.html').id, created.id);
    assert.deepEqual(repo.status(), []);

    // same slug + same title as a live post (e.g. a folder prepared again in another site folder) → not created again
    const before = db.posts.length;
    fs.mkdirSync(path.join(root, 'elsewhere'));
    const twin = new SiteRepo(path.join(root, 'elsewhere'));
    twin.init({ site: client.site, types: [PAGE, POST] });
    twin.writeLocal('posts/velocity/index.html', '<p>Velocity again</p>');
    twin.writeLocal('posts/velocity/post.json', JSON.stringify({ title: 'Polaris adds Velocity' }));
    p = await twin.pushOne(client, 'posts/velocity/index.html', { status: 'publish' });
    assert.equal(p.result, 'skipped');
    assert.match(p.message, /Ya está en el sitio \(id 10/);
    assert.equal(db.posts.length, before);

    // same slug, different post → slug-2 and the folder follows it
    twin.writeLocal('posts/velocity/post.json', JSON.stringify({ title: 'Another Velocity story' }));
    p = await twin.pushOne(client, 'posts/velocity/index.html', { status: 'publish' });
    assert.equal(p.result, 'created');
    assert.equal(p.rel, 'posts/velocity-2/index.html');
    assert.ok(db.posts.some(x => x.slug === 'velocity-2'));
    assert.ok(!fs.existsSync(twin.abs('posts/velocity')));
    assert.ok(twin.readLocal('posts/velocity-2/post.json'));

    // images still in assets/ → not created (the extension uploads them first)
    repo.writeLocal('posts/with-img/index.html', '<figure><img src="assets/image-01.webp" alt="A"/></figure>');
    p = await repo.pushOne(client, 'posts/with-img/index.html', { status: 'draft' });
    assert.equal(p.result, 'skipped');
    assert.match(p.message, /assets\/image-01\.webp/);
    fs.rmSync(repo.abs('posts/with-img'), { recursive: true });

    // ---- rename a page outside VS Code (same content) = slug change; links get updated ----
    fs.renameSync(repo.abs('pages/about.html'), repo.abs('pages/about-us.html'));
    assert.deepEqual(kinds(), ['renamed pages/about-us.html <- pages/about.html']);
    p = await repo.pushOne(client, 'pages/about-us.html');
    assert.equal(p.result, 'renamed');
    assert.equal(db.pages[1].slug, 'about-us');
    assert.equal(repo.entryOf('pages/about-us.html').id, 2);
    assert.equal(repo.entryOf('pages/about.html'), null);
    assert.deepEqual(repo.relink(p.oldLink).map(h => h.rel), ['pages/home.html']);
    repo.relink(p.oldLink, p.newLink);
    assert.match(repo.readLocal('pages/home.html'), /href="\/about-us\/"/);
    assert.deepEqual(kinds(), ['modified pages/home.html']);
    repo.discard('pages/home.html');

    // ---- rename in VS Code + edit: the hint keeps it a rename; children move with the parent ----
    fs.renameSync(repo.abs('pages/services.html'), repo.abs('pages/our-services.html'));
    repo.recordRename(repo.abs('pages/services.html'), repo.abs('pages/our-services.html'));
    repo.writeLocal('pages/our-services.html', '<h1>Our Services</h1>');
    assert.deepEqual(kinds(), ['renamed pages/our-services.html <- pages/services.html']);
    p = await repo.pushOne(client, 'pages/our-services.html');
    assert.equal(p.result, 'renamed');
    assert.equal(db.pages[2].slug, 'our-services');
    assert.equal(db.pages[2].content, '<h1>Our Services</h1>');
    assert.ok(fs.existsSync(repo.abs('pages/our-services/oil.html')));
    assert.equal(repo.entryOf('pages/our-services/oil.html').id, 4);
    assert.deepEqual(repo.relink(p.oldLink, p.newLink, { children: true }).map(h => h.rel), ['pages/home.html']);
    assert.match(repo.readLocal('pages/home.html'), /href="\/our-services\/oil\/"/);
    repo.discard('pages/home.html');
    assert.deepEqual(repo.status(), []);

    // ---- rename a post folder: post.json goes along ----
    fs.renameSync(repo.abs('posts/velocity'), repo.abs('posts/rzr-velocity'));
    assert.deepEqual(kinds(), ['renamed posts/rzr-velocity/index.html <- posts/velocity/index.html']);
    p = await repo.pushOne(client, 'posts/rzr-velocity/index.html');
    assert.equal(p.result, 'renamed');
    assert.equal(db.posts[0].slug, 'rzr-velocity');
    assert.equal(repo.entryOf('posts/rzr-velocity/post.json').postId, 10);
    assert.deepEqual(repo.status(), []);

    // ---- discard a rename: the old name comes back ----
    fs.renameSync(repo.abs('pages/old-promo.html'), repo.abs('pages/promo.html'));
    assert.deepEqual(kinds(), ['renamed pages/promo.html <- pages/old-promo.html']);
    repo.discard('pages/promo.html');
    assert.ok(fs.existsSync(repo.abs('pages/old-promo.html')) && !fs.existsSync(repo.abs('pages/promo.html')));
    assert.deepEqual(repo.status(), []);

    // ---- moved to another folder (another parent page): neither a rename nor delete + new ----
    fs.renameSync(repo.abs('pages/our-services/oil.html'), repo.abs('pages/oil.html'));
    repo.recordRename(repo.abs('pages/our-services/oil.html'), repo.abs('pages/oil.html'));
    const mv = repo.status();
    assert.deepEqual(mv.map(c => `${c.kind} ${c.rel} ${c.movedTo || c.movedFrom}`), ['added pages/oil.html pages/our-services/oil.html', 'deleted pages/our-services/oil.html pages/oil.html']);
    assert.equal((await repo.pushOne(client, 'pages/oil.html')).result, 'skipped');
    assert.equal((await repo.pushOne(client, 'pages/our-services/oil.html')).result, 'skipped');
    assert.equal(db.pages[3].status, 'publish');
    assert.equal(db.pages.length, 5);
    fs.renameSync(repo.abs('pages/oil.html'), repo.abs('pages/our-services/oil.html'));
    repo.recordRename(repo.abs('pages/oil.html'), repo.abs('pages/our-services/oil.html'));
    assert.deepEqual(repo.status(), []);
    assert.equal(repo.loadState().renames && Object.keys(repo.loadState().renames).length, 0);

    // ---- trash ----
    fs.unlinkSync(repo.abs('pages/home.html'));
    p = await repo.pushOne(client, 'pages/home.html');
    assert.equal(p.result, 'skipped'); // front page
    repo.discard('pages/home.html');
    fs.unlinkSync(repo.abs('pages/our-services.html'));
    p = await repo.pushOne(client, 'pages/our-services.html');
    assert.equal(p.result, 'skipped'); // has a child page
    assert.match(p.message, /páginas hijas/);
    repo.discard('pages/our-services.html');

    // pull does not bring back a deletion waiting to be uploaded
    fs.unlinkSync(repo.abs('pages/old-promo.html'));
    r = await repo.pull(client);
    assert.ok(!fs.existsSync(repo.abs('pages/old-promo.html')));
    assert.deepEqual(repo.status().map(c => `${c.kind} ${c.rel} ${c.trashable}`), ['deleted pages/old-promo.html true']);
    p = await repo.pushOne(client, 'pages/old-promo.html');
    assert.equal(p.result, 'trashed');
    assert.equal(db.pages[4].status, 'trash');
    assert.equal(repo.entryOf('pages/old-promo.html'), null);

    // deleting a post folder trashes the post and forgets both files
    fs.rmSync(repo.abs('posts/draft-post'), { recursive: true });
    assert.deepEqual(kinds(), ['deleted posts/draft-post/index.html']);
    p = await repo.pushOne(client, 'posts/draft-post/index.html');
    assert.equal(p.result, 'trashed');
    assert.equal(repo.entryOf('posts/draft-post/post.json'), null);
    assert.deepEqual(repo.status(), []);

    // ---- pull links a local post folder to the live post with that slug (no second copy) ----
    db.posts.push({ id: 30, slug: 'already-live', title: 'Already live', status: 'publish', date: '2018-01-01T00:00:00', excerpt: '', categories: [1], featured_media: 0, content: '<p>Live text</p>' });
    repo.writeLocal('posts/already-live/index.html', '<p>Local text</p>');
    r = await repo.pull(client);
    assert.ok(r.linked.includes('posts/already-live/index.html'));
    assert.ok(!fs.existsSync(repo.abs('posts/already-live--30')));
    assert.equal(repo.readLocal('posts/already-live/index.html'), '<p>Local text</p>');
    assert.deepEqual(kinds(), ['modified posts/already-live/index.html']);
    p = await repo.pushOne(client, 'posts/already-live/index.html');
    assert.equal(p.result, 'pushed');
    assert.equal(db.posts.filter(x => x.slug.startsWith('already-live')).length, 1);

    // ---- old layout posts/<slug>.html moves into its folder on pull ----
    const old = new SiteRepo(path.join(root, 'old'));
    old.init({ site: client.site, types: [POST] });
    old.writeLocal('posts/rzr-velocity.html', db.posts[0].content); old.writeBase('posts/rzr-velocity.html', db.posts[0].content);
    old.saveState({ items: { 'posts/rzr-velocity.html': { type: 'post', id: 10, status: 'publish', title: 'x', link: null, parent: 0, modified: null } } });
    r = await old.pull(client);
    assert.ok(r.moved.includes('posts/rzr-velocity.html → posts/rzr-velocity/index.html'), r.moved.join());
    assert.ok(!fs.existsSync(old.abs('posts/rzr-velocity.html')));
    assert.ok(old.readLocal('posts/rzr-velocity/post.json'));
    assert.deepEqual(old.status(), []);

    console.log('posts OK');
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exit(1); });
