'use strict';
// Live preview of a local page inside the real site theme.
// A small local server per site:
//   /__wpsync/?file=<rel>        wrapper (toolbar: desktop / tablet / mobile, auto-reload)
//   /__wpsync/page?file=<rel>    a published page of the site with its content replaced by the local file
//   /__wpsync/media/<rel>        local media files (images not uploaded yet)
//   /__wpsync/events             server-sent events: "reload"
//   anything else                proxied (GET/POST, no credentials) to the site, so theme CSS/JS/fonts work
// Nothing is ever written to the site.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TEXT_TYPES = /text\/html|text\/css|javascript|json|xml|svg/;
const MEDIA_TYPES = { '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.avif': 'image/avif', '.mp4': 'video/mp4', '.webm': 'video/webm' };

// ---------- HTML helpers (no dependencies) ----------

// Index just after the matching closing tag of the element opening at `start` (same tag name).
function matchingClose(html, start, tag = 'div') {
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
  re.lastIndex = start;
  let depth = 0, m;
  while ((m = re.exec(html))) {
    if (m[0].endsWith('/>')) continue;
    depth += m[1] ? -1 : 1;
    if (depth === 0) return { innerEnd: m.index, end: re.lastIndex };
  }
  return null;
}

// Where the theme prints the page content: OceanWP "entry" (itemprop=text), then common classes.
function findContentBox(html) {
  const tests = [
    /<div\b[^>]*\bitemprop=["']text["'][^>]*>/i,
    /<div\b[^>]*\bclass=["'][^"']*\bentry-content\b[^"']*["'][^>]*>/i,
    /<div\b[^>]*\bclass=["'](?:[^"']*\s)?entry(?:\s[^"']*)?["'][^>]*>/i,
  ];
  for (const re of tests) {
    const m = re.exec(html);
    if (!m) continue;
    const close = matchingClose(html, m.index);
    if (close) return { innerStart: m.index + m[0].length, innerEnd: close.innerEnd };
  }
  return null;
}

function addClasses(tag, add) {
  return tag.replace(/\bclass=(["'])([^"']*)\1/, (all, q, cls) => {
    const have = new Set(cls.split(/\s+/).filter(Boolean));
    const extra = add.filter(c => !have.has(c));
    return extra.length ? `class=${q}${cls} ${extra.join(' ')}${q}` : all;
  });
}

// Block markup -> roughly what WordPress renders: layout classes, group inner containers,
// shortcodes as placeholders, local media for images not uploaded yet.
const shortcodeList = body => body.trim().split(/\n+/).map(s => s.trim()).filter(Boolean);
const shortcodesIn = markup => [...String(markup).matchAll(/<!--\s*wp:shortcode\s*-->([\s\S]*?)<!--\s*\/wp:shortcode\s*-->/g)].flatMap(m => shortcodeList(m[1]));

// The rendered CF7 form inside a page (the .wpcf7 wrapper div).
function extractCf7(html) {
  const m = /<div\b[^>]*\bclass=["'](?:[^"']*\s)?wpcf7(?:\s[^"']*)?["'][^>]*>/.exec(html);
  if (!m) return null;
  const close = matchingClose(html, m.index);
  return close ? html.slice(m.index, close.end) : null;
}

function renderLocal(markup, { template = '', mediaUrl = () => null, shortcodes = new Map() } = {}) {
  let html = String(markup);
  const colsContainer = (/wp-container-core-columns-is-layout-[\w-]+/.exec(template) || [])[0];
  const innerContainers = /wp-block-group__inner-container/.test(template);

  // Shortcode blocks: real output when known (e.g. a CF7 form taken from a published page), else a placeholder.
  html = html.replace(/<!--\s*wp:shortcode\s*-->([\s\S]*?)<!--\s*\/wp:shortcode\s*-->/g, (all, body) => {
    return shortcodeList(body).map(c => shortcodes.get(c) || `<div class="wpsync-shortcode" style="margin:16px 0;padding:22px;border:2px dashed #9aa4b2;border-radius:10px;background:#f6f8fb;color:#4a5566;font:600 14px/1.4 system-ui,sans-serif;text-align:center">Aquí va el shortcode<br><code style="font-size:13px;color:#1f2937">${c.replace(/</g, '&lt;')}</code><br><span style="font-weight:400;font-size:12px">(se ve al subir la página)</span></div>`).join('\n');
  });

  // Classes the server adds to paragraphs (newer WordPress) and button rows.
  if (/\bwp-block-paragraph\b/.test(template)) html = html.replace(/(<!--\s*wp:paragraph\b[^>]*-->\s*)<p\b([^>]*)>/g, (all, c, attrs) => c + (/\bclass=/.test(attrs) ? addClasses(`<p${attrs}>`, ['wp-block-paragraph']) : `<p class="wp-block-paragraph"${attrs}>`));
  html = html.replace(/<div\b[^>]*\bclass=["'](?:[^"']*\s)?wp-block-buttons(?:\s[^"']*)?["'][^>]*>/g, t => addClasses(t, ['is-layout-flex', 'wp-block-buttons-is-layout-flex']));

  // Layout classes the server adds.
  html = html.replace(/<div\b[^>]*\bclass=["'][^"']*\bwp-block-columns\b[^"']*["'][^>]*>/g, t => addClasses(t, ['is-layout-flex', ...(colsContainer ? [colsContainer] : []), 'wp-block-columns-is-layout-flex']));
  html = html.replace(/<div\b[^>]*\bclass=["'](?:[^"']*\s)?wp-block-column(?:\s[^"']*)?["'][^>]*>/g, t => addClasses(t, ['is-layout-flow', 'wp-block-column-is-layout-flow']));

  // Classic themes wrap group content in .wp-block-group__inner-container (innermost groups first).
  if (innerContainers) {
    const starts = [];
    const re = /<div\b[^>]*\bclass=["'](?:[^"']*\s)?wp-block-group(?:\s[^"']*)?["'][^>]*>/g;
    let m;
    while ((m = re.exec(html))) starts.push(m.index);
    for (const s of starts.reverse()) {
      const open = /^<div\b[^>]*>/.exec(html.slice(s))[0];
      const close = matchingClose(html, s);
      if (!close) continue;
      const inner = html.slice(s + open.length, close.innerEnd);
      if (/^\s*<div class="wp-block-group__inner-container/.test(inner)) continue;
      html = html.slice(0, s) + open + '<div class="wp-block-group__inner-container is-layout-constrained wp-block-group-is-layout-constrained">' + inner + '</div>' + html.slice(close.innerEnd);
    }
  }

  // Images/videos that only exist locally (not uploaded yet).
  html = html.replace(/((?:https?:)?\/\/[^"'\s)]*?)?\/wp-content\/uploads\/\d{4}\/\d{2}\/([^"'\s)?#]+)/g, (all, origin, file) => mediaUrl(decodeURIComponent(file)) || all);
  return html;
}

// ---------- wrapper page ----------

function wrapperHtml(file, title) {
  const q = encodeURIComponent(file);
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Vista previa · ${title}</title>
<style>
  :root { color-scheme: light; }
  body { margin: 0; font: 13px/1.3 system-ui, sans-serif; background: #e9ecf1; color: #1f2937; }
  .bar { position: sticky; top: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; background: #fff; border-bottom: 1px solid #d5dae1; }
  .bar b { margin-right: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 50vw; }
  button { padding: 7px 12px; border: 1px solid #64748b; border-radius: 6px; background: #fff; color: #0f172a; cursor: pointer; font: 600 13px/1.2 system-ui, sans-serif; }
  button:hover { background: #e2e8f0; border-color: #334155; }
  button:focus-visible { outline: 3px solid #93c5fd; outline-offset: 1px; }
  button[aria-pressed="true"], button[aria-pressed="true"]:hover { background: #1d4ed8; border-color: #1d4ed8; color: #fff; }
  .note { width: 100%; font-size: 12px; opacity: .75; }
  .stage { padding: 16px; }
  .frame { margin: 0 auto; transform-origin: top left; box-shadow: 0 6px 24px rgba(0,0,0,.18); background: #fff; }
  iframe { display: block; border: 0; width: 100%; background: #fff; }
  .status { font-size: 12px; opacity: .8; }
</style></head><body>
<div class="bar">
  <b title="${title}">${title}</b>
  <button data-w="320">320</button><button data-w="576">576</button><button data-w="768">768</button><button data-w="992">992</button><button data-w="1200">1200</button><button data-w="1530">1530</button>
  <button id="reload" title="Recargar">⟳</button><span class="status" id="status"></span>
  <span class="note">Vista previa local: tu archivo dentro del tema del sitio. Los formularios CF7 se toman de una página publicada que los use; otros shortcodes salen como recuadro. No se guarda nada en el sitio.</span>
</div>
<div class="stage"><div class="frame" id="frame"><iframe id="view" src="/__wpsync/page?file=${q}"></iframe></div></div>
<script>
  const frame = document.getElementById('frame'), view = document.getElementById('view'), status = document.getElementById('status');
  let width = [320, 576, 768, 992, 1200, 1530].includes(Number(localStorage.getItem('wpsync-w'))) ? Number(localStorage.getItem('wpsync-w')) : 1200, scrollY = 0;
  function layout() {
    const avail = document.querySelector('.stage').clientWidth - 32;
    const scale = Math.min(1, avail / width);
    const h = Math.max(400, (window.innerHeight - 110) / scale);
    frame.style.width = width + 'px'; view.style.height = h + 'px';
    frame.style.transform = scale < 1 ? 'scale(' + scale + ')' : '';
    frame.style.marginBottom = scale < 1 ? (-(1 - scale) * h) + 'px' : '0';
    frame.style.marginLeft = scale < 1 ? '0' : 'auto';
    document.querySelectorAll('button[data-w]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.w) === width)));
    status.textContent = scale < 1 ? 'zoom ' + Math.round(scale * 100) + '%' : '';
  }
  document.querySelectorAll('button[data-w]').forEach(b => b.onclick = () => { width = Number(b.dataset.w); localStorage.setItem('wpsync-w', width); layout(); });
  function reload() { try { scrollY = view.contentWindow.scrollY; } catch (e) {} view.src = '/__wpsync/page?file=${q}&t=' + Date.now(); }
  view.addEventListener('load', () => { try { view.contentWindow.scrollTo(0, scrollY); } catch (e) {} });
  document.getElementById('reload').onclick = reload;
  window.addEventListener('resize', layout);
  layout();
  const es = new EventSource('/__wpsync/events?file=${q}');
  es.onmessage = e => { if (e.data === 'reload') reload(); };
</script></body></html>`;
}

// ---------- server ----------

/**
 * opts.site        https://example.com
 * opts.getText(rel)        current text of the local file (unsaved editor text included)
 * opts.templateFor(rel)    path of a published page to use as the frame, e.g. "/contact-us/"
 * opts.mediaRootFor(rel)  folder searched for local media (by file name); or opts.mediaRoot
 */
function createPreviewServer(opts) {
  const site = String(opts.site).replace(/\/+$/, '');
  const siteHost = new URL(site).host;
  const clients = new Set();
  const cache = new Map(); // template html (60 s)
  let origin = '';

  const toLocal = text => text
    .split(site).join(origin)
    .split(site.replace(/\//g, '\\/')).join(origin.replace(/\//g, '\\/'))
    .split('//' + siteHost).join(origin.replace(/^https?:/, ''));

  const mediaIndex = (root) => {
    const map = new Map();
    const walk = dir => {
      let list;
      try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const d of list) {
        if (d.name.startsWith('.') || d.name === 'node_modules') continue;
        const full = path.join(dir, d.name);
        if (d.isDirectory()) walk(full);
        else if (MEDIA_TYPES[path.extname(d.name).toLowerCase()] && !map.has(d.name.toLowerCase())) map.set(d.name.toLowerCase(), full);
      }
    };
    if (root) walk(root);
    return map;
  };

  // Retries transient network errors (many parallel asset requests can get a reset).
  async function fetchSite(p, init = {}) {
    let last;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await fetch(site + p, { redirect: 'manual', ...init, headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', ...(init.headers || {}) }, signal: AbortSignal.timeout(30000) });
      } catch (e) {
        last = e;
        if (init.body) break; // never resend a POST
        await new Promise(r => setTimeout(r, 300 * (attempt + 1)));
      }
    }
    const cause = last && last.cause ? ` (${last.cause.code || last.cause.message})` : '';
    throw new Error(`${last ? last.message : 'error'}${cause}: ${site}${p}`);
  }

  async function templateHtml(p) {
    const hit = cache.get(p);
    if (hit && Date.now() - hit.t < 60000) return hit.html;
    const r = await fetchSite(p, { headers: { Accept: 'text/html' } });
    if (!r.ok) throw new Error(`No se pudo leer ${site}${p} (HTTP ${r.status})`);
    const html = await r.text();
    cache.set(p, { t: Date.now(), html });
    return html;
  }

  async function composePage(rel) {
    const text = await opts.getText(rel);
    if (text == null) throw new Error(`No se encontró ${rel}`);
    const tplPath = await opts.templateFor(rel);
    const tpl = await templateHtml(tplPath);
    const box = findContentBox(tpl);
    if (!box) throw new Error(`No encontré dónde va el contenido en ${tplPath} (tema no reconocido)`);
    const mediaRoot = opts.mediaRootFor ? await opts.mediaRootFor(rel) : opts.mediaRoot;
    const media = mediaIndex(mediaRoot);
    // Real output for shortcodes that already render on a published page (CF7 forms).
    const shortcodes = new Map();
    for (const code of new Set(shortcodesIn(text))) {
      if (!/^\[contact-form-7\b/.test(code) || !opts.shortcodeSource) continue;
      try {
        const src = await opts.shortcodeSource(code);
        const form = src && extractCf7(await templateHtml(src));
        if (form) shortcodes.set(code, form);
      } catch { /* keep the placeholder */ }
    }
    const content = renderLocal(text, { template: tpl, shortcodes, mediaUrl: name => (media.has(name.toLowerCase()) ? `/__wpsync/media/${encodeURIComponent(name)}?file=${encodeURIComponent(rel)}` : null) });
    let html = tpl.slice(0, box.innerStart) + '\n' + content + '\n' + tpl.slice(box.innerEnd);
    html = html.replace(/<title>[^<]*<\/title>/i, `<title>Vista previa · ${rel}</title>`);
    return toLocal(html);
  }

  const errorPage = (msg) => `<!doctype html><meta charset="utf-8"><body style="font:15px system-ui;padding:40px;color:#7f1d1d;background:#fff5f5"><h2>No se pudo generar la vista previa</h2><p>${String(msg).replace(/</g, '&lt;')}</p></body>`;

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    try {
      if (u.pathname === '/__wpsync/' || u.pathname === '/__wpsync') {
        const file = u.searchParams.get('file') || '';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(wrapperHtml(file, `${siteHost} · ${path.basename(file)}`));
      }
      if (u.pathname === '/__wpsync/page') {
        let body, code = 200;
        try { body = await composePage(u.searchParams.get('file') || ''); } catch (e) { body = errorPage(e.message); code = 500; }
        res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(body);
      }
      if (u.pathname === '/__wpsync/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write('retry: 1000\n\n');
        const client = { res, file: u.searchParams.get('file') || '' };
        clients.add(client);
        req.on('close', () => clients.delete(client));
        return;
      }
      if (u.pathname.startsWith('/__wpsync/media/')) {
        const name = decodeURIComponent(u.pathname.slice('/__wpsync/media/'.length)).toLowerCase();
        const key = u.searchParams.get('file') || '';
        const full = mediaIndex(opts.mediaRootFor ? await opts.mediaRootFor(key) : opts.mediaRoot).get(name);
        if (!full) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': MEDIA_TYPES[path.extname(full).toLowerCase()], 'Cache-Control': 'no-store' });
        return fs.createReadStream(full).pipe(res);
      }

      // Proxy to the site (anonymous visitor: no cookies, no credentials).
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const headers = { Accept: req.headers.accept || '*/*' };
      if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
      const r = await fetchSite(u.pathname + u.search, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
      const out = {};
      for (const h of ['content-type', 'cache-control', 'last-modified', 'etag']) if (r.headers.get(h)) out[h] = r.headers.get(h);
      if (r.headers.get('location')) out.location = toLocal(r.headers.get('location'));
      const type = r.headers.get('content-type') || '';
      if (TEXT_TYPES.test(type)) {
        res.writeHead(r.status, out);
        return res.end(toLocal(await r.text()));
      }
      res.writeHead(r.status, out);
      return res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`WP Sync preview: ${e.message}`);
    }
  });

  return {
    async listen() {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      origin = `http://127.0.0.1:${server.address().port}`;
      return origin;
    },
    get origin() { return origin; },
    urlFor: rel => `${origin}/__wpsync/?file=${encodeURIComponent(rel)}`,
    // Tell open previews of `rel` (or all, if omitted) to reload.
    notify(rel) { for (const c of clients) if (!rel || c.file === rel) c.res.write('data: reload\n\n'); },
    clearCache() { cache.clear(); },
    close() { for (const c of clients) c.res.end(); clients.clear(); server.close(); },
  };
}

module.exports = { createPreviewServer, renderLocal, extractCf7, shortcodesIn, findContentBox, matchingClose };
