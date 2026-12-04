#!/usr/bin/env node
// Scrapes a list of URLs into clean, AI-ready material: content without header/footer,
// images downloaded once, forms described as JSON and grouped across pages.
// It only reads public pages. It never writes to WordPress.
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');

const args = Object.fromEntries(process.argv.slice(2).map(a => {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  return m ? [m[1], m[2] ?? true] : [a, true];
}));
const URLS_FILE = path.resolve(args.urls || 'urls.txt');
const OUT = path.resolve(args.out || 'scrape');
const CONTENT = args.content || '';            // CSS selector of the main content (optional)
const REMOVE = args.remove ? String(args.remove) : ''; // extra selectors to drop
const DELAY = Number(args.delay ?? 400);
const ONLY = args.only ? String(args.only) : '';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
// --html=export.json: page HTML already saved from a normal browser ([{url, html}]), for sites that
// block scripts. Images are still downloaded from their URLs.
const HTML_EXPORT = args.html ? new Map(JSON.parse(fs.readFileSync(path.resolve(String(args.html)), 'utf8')).map(p => [p.url, p.html])) : null;

const CONTENT_CANDIDATES = ['main', '[role=main]', '#main-content', '#content', '.entry-content', '.page-content', 'article', '#main', '.main'];
const ALWAYS_REMOVE = ['script', 'style', 'noscript', 'template', 'link', 'meta', 'nav', '[aria-hidden=true]', '[class*=cookie]', '[id*=cookie]', '[class*=consent]', '.skip-link', '.screen-reader-text', '.sr-only', 'button[aria-label*=menu i]'];
const CHROME = ['header', 'footer', 'aside', '[role=banner]', '[role=contentinfo]', '[role=navigation]', '.sidebar', '#sidebar', '.breadcrumb', '.breadcrumbs'];
const KEEP_ATTRS = new Set(['href', 'src', 'alt', 'title', 'colspan', 'rowspan', 'target', 'width', 'height', 'datetime', 'start', 'type']);
const UNWRAP = new Set(['div', 'span', 'section', 'article', 'font', 'center', 'main', 'figure-wrapper']);

const warnings = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const kebab = s => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

async function get(url, asBuffer) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: asBuffer ? '*/*' : 'text/html,*/*' }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return asBuffer ? { buf: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') || '', finalUrl: res.url } : { html: await res.text(), finalUrl: res.url };
    } catch (e) {
      if (attempt >= 3) throw new Error(`${url}: ${e.message}`);
      await sleep(1000 * attempt);
    }
  }
}

function slugOf(url) {
  const parts = new URL(url).pathname.split('/').filter(Boolean).map(p => kebab(decodeURIComponent(p).replace(/\.(html?|php|aspx?)$/i, '')));
  if (!parts.length) return { slug: 'home', parent: '' };
  return { slug: parts.at(-1) || 'home', parent: parts.slice(0, -1).join('/') };
}

// ---------- media (shared across pages, downloaded once) ----------
const mediaDir = path.join(OUT, 'media');
const mediaIndexFile = path.join(OUT, 'media.json');
const media = fs.existsSync(mediaIndexFile) ? JSON.parse(fs.readFileSync(mediaIndexFile, 'utf8')) : {}; // url -> {file, alt, pages}
const EXT_BY_TYPE = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/svg+xml': '.svg', 'image/avif': '.avif', 'application/pdf': '.pdf', 'video/mp4': '.mp4' };

async function download(src, pageUrl, alt, slug) {
  if (!src || /^data:/i.test(src)) return null;
  let abs;
  try { abs = new URL(src, pageUrl).href; } catch { return null; }
  if (media[abs]) {
    if (!media[abs].pages.includes(slug)) media[abs].pages.push(slug);
    if (!media[abs].alt && alt) media[abs].alt = alt;
    return media[abs].file;
  }
  try {
    const { buf, type } = await get(abs, true);
    let base = path.basename(new URL(abs).pathname);
    let ext = path.extname(base).toLowerCase();
    if (!ext || ext.length > 5) ext = EXT_BY_TYPE[type.split(';')[0].trim()] || '.jpg';
    base = kebab(base.replace(/\.[^.]+$/, '')).replace(/-\d+x\d+$/, '') || 'image';
    let file = base + ext, n = 2;
    const used = new Set(Object.values(media).map(m => m.file));
    while (used.has(file)) file = `${base}-${n++}${ext}`;
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.writeFileSync(path.join(mediaDir, file), buf);
    media[abs] = { file, alt: alt || '', bytes: buf.length, pages: [slug] };
    return file;
  } catch (e) {
    warnings.push(`${slug}: no se pudo bajar ${abs} (${e.message})`);
    return null;
  }
}

function bestSrc($img) {
  const lazy = $img.attr('data-src') || $img.attr('data-lazy-src') || $img.attr('data-original');
  const set = $img.attr('srcset') || $img.attr('data-srcset');
  if (set) {
    const best = set.split(',').map(s => s.trim().split(/\s+/)).map(([u, w]) => ({ u, w: parseInt(w) || 0 })).sort((a, b) => b.w - a.w)[0];
    if (best && best.u) return best.u;
  }
  return lazy || $img.attr('src');
}

// ---------- forms ----------
function describeForm($, form) {
  const $f = $(form);
  const fields = [];
  const labelFor = el => {
    const id = $(el).attr('id');
    let t = id ? clean($f.find(`label[for="${id}"]`).first().text()) : '';
    if (!t) t = clean($(el).closest('label').clone().children('input,select,textarea').remove().end().text());
    if (!t) t = $(el).attr('aria-label') || $(el).attr('placeholder') || '';
    return clean(t).replace(/\s*\*$/, '');
  };
  const seenGroups = new Set();
  $f.find('input, select, textarea').each((_, el) => {
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? ($(el).attr('type') || 'text').toLowerCase() : tag;
    if (['hidden', 'submit', 'button', 'image', 'reset'].includes(type)) return;
    const name = $(el).attr('name') || $(el).attr('id') || '';
    if (/captcha|honeypot|^_wp|^g-recaptcha|^ak_/i.test(name)) return;
    const rawLabel = clean($(el).attr('id') ? $f.find(`label[for="${$(el).attr('id')}"]`).text() : '');
    const required = $(el).is('[required],[aria-required=true]') || /\*/.test(rawLabel) || /required/i.test($(el).attr('class') || '');
    if (type === 'radio' || type === 'checkbox') {
      if (seenGroups.has(name)) return;
      seenGroups.add(name);
      const group = $f.find(`input[name="${name}"]`);
      const options = group.map((_, o) => labelFor(o) || $(o).attr('value')).get();
      const legend = clean($(el).closest('fieldset').find('legend').first().text()) || clean($(el).closest('[class*=field], li, p, div').first().find('label, .label, legend').first().text());
      fields.push({ type, name, label: legend.replace(/\s*\*$/, '') || name, required, options });
      return;
    }
    const field = { type, name, label: labelFor(el) || name, required };
    if (tag === 'select') field.options = $(el).find('option').map((_, o) => clean($(o).text())).get().filter(o => o && !/^(select|choose|--)/i.test(o));
    fields.push(field);
  });
  const submit = clean($f.find('[type=submit], button:not([type]), button[type=submit]').first().text() || $f.find('input[type=submit]').attr('value')) || 'Submit';
  const heading = clean($f.prevAll('h1,h2,h3,h4').first().text() || $f.find('h2,h3,h4').first().text());
  return { heading, action: $f.attr('action') || '', submit, fields };
}

// ---------- cleanup ----------
function simplify($, root) {
  root.find('*').each((_, el) => {
    for (const a of Object.keys(el.attribs || {})) if (!KEEP_ATTRS.has(a)) $(el).removeAttr(a);
  });
  // unwrap layout-only wrappers (deepest first)
  let changed = true;
  while (changed) {
    changed = false;
    root.find('*').toArray().reverse().forEach(el => {
      if (!UNWRAP.has(el.tagName.toLowerCase())) return;
      // cheerio's replaceWith() with nothing leaves the next sibling's .prev undefined → later selectors crash
      if (el.children && el.children.length) $(el).replaceWith($(el).contents()); else $(el).remove();
      changed = true;
    });
  }
  root.find('p, h1, h2, h3, h4, h5, h6, li, a, strong, em, b, i').each((_, el) => {
    if (!clean($(el).text()) && !$(el).find('img, iframe, video').length) $(el).remove();
  });
  // collapse <br><br> into one; not `br + br`, which skips text and would join "line 1<br>line 2<br>line 3"
  root.find('br').toArray().forEach(el => {
    let prev = el.prev;
    while (prev && prev.type === 'text' && !prev.data.trim()) prev = prev.prev;
    if (prev && prev.type === 'tag' && prev.name === 'br') $(el).remove();
  });
}

const pretty = html => html
  .replace(/(<\/(?:p|h[1-6]|ul|ol|li|table|thead|tbody|tr|figure|blockquote|dl|dd|dt)>|<img[^>]*>|<br>)\s*/g, '$1\n')
  .replace(/(<(?:ul|ol|table|thead|tbody|tr)>)\s*/g, '$1\n')
  .replace(/\n\s*\n+/g, '\n').trim() + '\n';

// ---------- one page ----------
async function scrapePage(url, index) {
  let html, finalUrl;
  if (HTML_EXPORT) {
    if (!HTML_EXPORT.has(url)) throw new Error('no está en el export de --html');
    html = HTML_EXPORT.get(url); finalUrl = url;
  } else ({ html, finalUrl } = await get(url));
  const $ = cheerio.load(html);
  const { slug, parent } = slugOf(url);
  const host = new URL(finalUrl).host;
  const title = clean($('title').first().text());
  const description = $('meta[name=description]').attr('content') || $('meta[property="og:description"]').attr('content') || '';
  const ogImage = $('meta[property="og:image"]').attr('content') || '';

  $(ALWAYS_REMOVE.join(',')).not('script[type="application/ld+json"]').remove();
  if (REMOVE) $(REMOVE).remove();
  let root = CONTENT ? $(CONTENT).first() : null;
  if (!root || !root.length) {
    // first candidate (in priority order) that holds real text
    root = CONTENT_CANDIDATES.map(s => $(s).first()).find(r => r.length && clean(r.text()).length > 200) || $('body');
  }
  root.find(CHROME.join(',')).filter((_, el) => !$(el).find('h1').length || el.tagName === 'footer').remove();
  if (root.is('body')) $(CHROME.join(',')).remove();

  const h1 = clean(root.find('h1').first().text() || $('h1').first().text()) || title.split(/[|–-]/)[0].trim();

  // forms → JSON + placeholder in content
  const forms = [];
  root.find('form').each((i, form) => {
    const f = describeForm($, form);
    if (!f.fields.length || /search/i.test(f.action) && f.fields.length <= 1) { $(form).remove(); return; }
    const id = `form-${i + 1}`;
    forms.push({ id, ...f });
    $(form).replaceWith(`<p>[[FORM ${id}]]</p>`);
  });

  // iframes / embeds
  const embeds = [];
  root.find('iframe').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('data-src') || '';
    const kind = /youtube|youtu\.be|vimeo/i.test(src) ? 'video' : /google\.[^/]+\/maps|maps\.google/i.test(src) ? 'map' : 'other';
    embeds.push({ kind, src });
    $(el).replaceWith(`<p>[[EMBED ${kind} ${src}]]</p>`);
  });

  // images (img + inline background-image)
  const images = [];
  for (const el of root.find('img').toArray()) {
    const alt = clean($(el).attr('alt'));
    const file = await download(bestSrc($(el)), finalUrl, alt, slug);
    if (!file) { $(el).remove(); continue; }
    images.push({ file, alt });
    $(el).attr('src', `media/${file}`);
    $(el).removeAttr('srcset').removeAttr('data-src').removeAttr('data-srcset').removeAttr('data-lazy-src');
  }
  for (const el of root.find('[style*="background"]').toArray()) {
    const m = /url\((['"]?)([^'")]+)\1\)/.exec($(el).attr('style') || '');
    if (!m) continue;
    const file = await download(m[2], finalUrl, '', slug);
    if (file) { images.push({ file, alt: '', background: true }); $(el).prepend(`<p>[[BACKGROUND media/${file}]]</p>`); }
  }

  // links
  const links = [];
  root.find('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (/^(#|javascript:)/i.test(href)) { $(el).replaceWith($(el).contents()); return; }
    let abs;
    try { abs = new URL(href, finalUrl); } catch { return; }
    const internal = abs.host === host;
    const value = internal ? abs.pathname + abs.search + abs.hash : abs.href;
    if (!/^(mailto|tel):/i.test(href)) $(el).attr('href', value);
    links.push({ text: clean($(el).text()), href: /^(mailto|tel):/i.test(href) ? href : value, internal });
  });

  simplify($, root);
  const content = pretty(root.html() || '');
  const words = clean(root.text()).split(' ').filter(Boolean).length;

  const dir = path.join(OUT, 'pages', parent, slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'content.html'), content);
  const page = { url, finalUrl, slug, parent, title, h1, description, ogImage, words, images, forms, embeds, links };
  fs.writeFileSync(path.join(dir, 'page.json'), JSON.stringify(page, null, 2) + '\n');
  console.log(`${String(index + 1).padStart(3)}  ${(parent ? parent + '/' : '') + slug}  (${words} palabras, ${images.length} img, ${forms.length} form)`);
  return page;
}

// ---------- forms catalog (same form on several pages = one CF7 form) ----------
function catalog(pages) {
  const groups = new Map();
  for (const p of pages) for (const f of p.forms) {
    const sig = f.fields.map(x => `${x.type}:${kebab(x.label)}`).sort().join('|');
    if (!groups.has(sig)) groups.set(sig, { key: `form-${groups.size + 1}`, heading: f.heading, submit: f.submit, fields: f.fields, pages: [] });
    groups.get(sig).pages.push({ page: (p.parent ? p.parent + '/' : '') + p.slug, ref: f.id });
  }
  return [...groups.values()];
}

(async () => {
  if (!fs.existsSync(URLS_FILE)) { console.error(`No existe ${URLS_FILE}. Crea un urls.txt con una URL por línea.`); process.exit(1); }
  let urls = fs.readFileSync(URLS_FILE, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  urls = [...new Set(urls)];
  if (ONLY) urls = urls.filter(u => slugOf(u).slug === ONLY || u === ONLY);
  fs.mkdirSync(OUT, { recursive: true });
  const pages = [];
  for (const [i, url] of urls.entries()) {
    try { pages.push(await scrapePage(url, i)); } catch (e) { warnings.push(`ERROR ${url}: ${e.message}`); console.error(`ERROR ${url}: ${e.message}`); }
    if (i < urls.length - 1) await sleep(DELAY);
  }
  fs.writeFileSync(mediaIndexFile, JSON.stringify(media, null, 2) + '\n');
  const forms = catalog(pages);
  fs.writeFileSync(path.join(OUT, 'forms.json'), JSON.stringify(forms, null, 2) + '\n');

  const known = new Set(pages.map(p => '/' + [p.parent, p.slug].filter(Boolean).join('/')));
  const missingLinks = new Set();
  for (const p of pages) for (const l of p.links) if (l.internal && !/\.(pdf|jpe?g|png|webp|docx?|xlsx?)$/i.test(l.href)) {
    const clean = l.href.split(/[?#]/)[0].replace(/\/$/, '') || '/';
    if (clean !== '/' && !known.has(clean)) missingLinks.add(clean);
  }
  const rows = pages.map(p => `| ${(p.parent ? p.parent + '/' : '') + p.slug} | ${p.h1.replace(/\|/g, '/')} | ${p.words} | ${p.images.length} | ${p.forms.map(f => forms.find(g => g.pages.some(x => x.ref === f.id && x.page === (p.parent ? p.parent + '/' : '') + p.slug)).key).join(', ')} | ${p.embeds.map(e => e.kind).join(', ')} | ${p.url} |`);
  const md = [
    '# Inventario del scrape', '',
    `Páginas: ${pages.length} de ${urls.length} · Imágenes: ${Object.keys(media).length} · Formularios distintos: ${forms.length}`, '',
    '| Página | H1 | Palabras | Img | Forms | Embeds | URL origen |', '|---|---|---|---|---|---|---|', ...rows, '',
    '## Formularios detectados', ...forms.map(f => `- **${f.key}** "${f.heading || 'sin título'}" — ${f.fields.length} campos — en: ${f.pages.map(x => x.page).join(', ')}`), '',
    '## Links internos a páginas que no están en la lista', ...(missingLinks.size ? [...missingLinks].sort().map(l => `- ${l}`) : ['- (ninguno)']), '',
    '## Avisos', ...(warnings.length ? warnings.map(w => `- ${w}`) : ['- (ninguno)']), '',
  ].join('\n');
  fs.writeFileSync(path.join(OUT, 'inventario.md'), md);
  console.log(`\nListo: ${pages.length} página(s), ${Object.keys(media).length} imagen(es), ${forms.length} form(s). Revisa ${path.join(OUT, 'inventario.md')}`);
  if (warnings.length) console.log(`${warnings.length} aviso(s) en el inventario.`);
})();
