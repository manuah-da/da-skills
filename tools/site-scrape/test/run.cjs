// Offline test: serves a fake dealer site on localhost and scrapes it.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const run = (...a) => new Promise((ok, ko) => execFile(...a, (e, so, se) => e ? ko(new Error(se || e.message)) : ok(so)));

const chrome = body => `<!doctype html><html><head><title>Page | Old Dealer</title><meta name="description" content="Desc"></head><body>
<header><nav><a href="/">Home</a><a href="/service/">Service</a></nav><img src="/logo.png" alt="logo"></header>
<div class="cookie-bar">We use cookies</div>
<main><div class="row"><div class="col">${body}</div></div></main>
<aside class="sidebar">Sidebar ad</aside>
<footer><p>© Old Dealer</p><form action="/newsletter"><input name="email" type="email" placeholder="Email"></form></footer>
<script>var a = 1 && 2;</script></body></html>`;

const contactForm = `<h2>Contact Us</h2><form action="/send">
<label for="n">Full Name *</label><input id="n" name="fullname" required>
<label for="e">Email *</label><input id="e" name="email" type="email" required>
<label for="t">Topic</label><select id="t" name="topic"><option>Select one</option><option>Sales</option><option>Service</option></select>
<fieldset><legend>Contact by</legend><label><input type="radio" name="by" value="Phone"> Phone</label><label><input type="radio" name="by" value="Email"> Email</label></fieldset>
<label for="m">Message</label><textarea id="m" name="msg"></textarea><input type="hidden" name="token" value="x"><button type="submit">Send Message</button></form>`;

const lorem = 'Our team has decades of experience helping customers find the right boat for every adventure on the water. ';
const pages = {
  '/about-us/': chrome(`<h1>About Us</h1><p style="color:red" class="x">${lorem.repeat(3)}<a href="/service/oil-change/">oil change</a> and <a href="/missing-page/">missing</a>.</p>
    <img data-src="/img/team-photo-300x200.jpg" src="data:image/gif;base64,AAAA" srcset="/img/team-photo-300x200.jpg 300w, /img/team-photo.jpg 1200w" alt="Our team">
    <div style="background-image:url('/img/bg.jpg')"><p>${lorem}</p></div>
    <iframe src="https://www.youtube.com/embed/abc"></iframe>${contactForm}`),
  '/service/oil-change/': chrome(`<h1>Oil Change</h1><ul><li>${lorem}</li><li>Call <a href="tel:+15551234">555-1234</a></li></ul><img src="/img/team-photo.jpg" alt="Team again">${contactForm}`),
  // empty wrappers (crashed the cleanup) and line breaks between text lines
  '/sold/': chrome(`<h1>Sold</h1><div class="grid"><span class="badge"></span></div><div></div><br><br>
    <p>${lorem}</p><p>123 Main St<br>Dublin, GA<br>(555) 123-4567<br><br><br>Open daily</p>`),
};
const img = Buffer.from('89504e470d0a1a0a', 'hex');

const server = http.createServer((req, res) => {
  if (pages[req.url]) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(pages[req.url]); }
  if (req.url.startsWith('/img/') || req.url === '/logo.png') { res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end(img); }
  res.writeHead(404); res.end();
}).listen(0, async () => {
  const base = `http://localhost:${server.address().port}`;
  const out = path.join(__dirname, 'out');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'urls.txt'), `# test\n${base}/about-us/\n${base}/service/oil-change/\n${base}/about-us/\n${base}/sold/\n`);
  try {
    await run(process.execPath, [path.join(__dirname, '..', 'scrape.cjs'), `--urls=${path.join(out, 'urls.txt')}`, `--out=${path.join(out, 'scrape')}`, '--delay=0']);
    const S = path.join(out, 'scrape');
    const about = fs.readFileSync(path.join(S, 'pages/about-us/content.html'), 'utf8');
    const aboutJson = JSON.parse(fs.readFileSync(path.join(S, 'pages/about-us/page.json'), 'utf8'));
    const child = JSON.parse(fs.readFileSync(path.join(S, 'pages/service/oil-change/page.json'), 'utf8'));

    // header/footer/sidebar/cookies/scripts gone; layout wrappers and attributes stripped
    for (const bad of ['logo', 'cookies', 'Sidebar', 'Old Dealer</p>', '<script', 'class=', 'style=', '<div', 'newsletter']) assert.ok(!about.includes(bad), `content still has ${bad}`);
    assert.equal(aboutJson.h1, 'About Us');
    assert.equal(aboutJson.description, 'Desc');
    // largest srcset image downloaded once, shared between pages, linked locally
    assert.ok(about.includes('src="media/team-photo.jpg"'), about);
    const media = JSON.parse(fs.readFileSync(path.join(S, 'media.json'), 'utf8'));
    assert.equal(Object.keys(media).length, 2, JSON.stringify(media));
    assert.deepEqual(media[`${base}/img/team-photo.jpg`].pages, ['about-us', 'oil-change']);
    assert.ok(about.includes('[[BACKGROUND media/bg.jpg]]'));
    assert.ok(about.includes('[[EMBED video https://www.youtube.com/embed/abc]]'));
    // links: internal become relative paths
    assert.ok(about.includes('href="/service/oil-change/"'));
    assert.ok(child.links.some(l => l.href === 'tel:+15551234'));
    // form described, replaced by a marker, hidden field ignored
    assert.ok(about.includes('[[FORM form-1]]'));
    const f = aboutJson.forms[0];
    assert.equal(f.heading, 'Contact Us');
    assert.equal(f.submit, 'Send Message');
    assert.deepEqual(f.fields.map(x => [x.type, x.name, x.label, x.required]), [
      ['text', 'fullname', 'Full Name', true], ['email', 'email', 'Email', true], ['select', 'topic', 'Topic', false],
      ['radio', 'by', 'Contact by', false], ['textarea', 'msg', 'Message', false]]);
    assert.deepEqual(f.fields[2].options, ['Sales', 'Service']);
    assert.deepEqual(f.fields[3].options, ['Phone', 'Email']);
    // same form on two pages → one entry in the catalog
    const forms = JSON.parse(fs.readFileSync(path.join(S, 'forms.json'), 'utf8'));
    assert.equal(forms.length, 1);
    assert.deepEqual(forms[0].pages.map(p => p.page), ['about-us', 'service/oil-change']);
    // child page keeps its parent path
    assert.equal(child.parent, 'service');
    // empty wrappers don't crash the page; each address line keeps its break, repeated breaks collapse
    const sold = fs.readFileSync(path.join(S, 'pages/sold/content.html'), 'utf8').replace(/\s+/g, '');
    assert.ok(sold.includes('123MainSt<br>Dublin,GA<br>(555)123-4567<br>Opendaily'), sold);
    const inv = fs.readFileSync(path.join(S, 'inventario.md'), 'utf8');
    assert.doesNotMatch(inv, /ERROR/);
    assert.match(inv, /Páginas: 3 de 3/);
    assert.match(inv, /- \/missing-page/);
    console.log('All site-scrape tests passed');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { server.close(); }
});
