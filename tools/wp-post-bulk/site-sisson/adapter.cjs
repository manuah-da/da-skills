// Sisson's Chain Saws & Stoves (ARI platform blog) -> WordPress posts (Gutenberg blocks).
// The source is behind Cloudflare, so the articles come from source/sisson-export.json, exported once
// from a normal browser on https://www.sissonstore.com/blog (fields: url, slug, title, date, html...).
const fs = require('node:fs');
const path = require('node:path');

const exportFile = path.join(__dirname, 'source', 'sisson-export.json');
const articles = JSON.parse(fs.readFileSync(exportFile, 'utf8')).posts;
const byUrl = new Map(articles.map(a => [a.url, a]));

const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim();
const imageUrl = src => (src ? new URL(src, 'https://www.sissonstore.com').href.replace(/\?version=\d+$/, '') : null);

// "November 26, 2026" -> "2026-11-26T00:00:00"
function isoDate(text) {
  const d = new Date(`${clean(text)} 00:00:00 UTC`);
  return isNaN(d) ? undefined : d.toISOString().slice(0, 19);
}

function mapLink({ href }) {
  if (!href || href.startsWith('#')) return null;
  if (/^(mailto|tel):/i.test(href)) return href;
  const url = new URL(href, 'https://www.sissonstore.com');
  if (!/(^|\.)sissonstore\.com$/.test(url.host)) return url.href;
  const p = decodeURIComponent(url.pathname).replace(/\/$/, '');
  if (p.startsWith('/search/inventory')) {
    const brand = p.match(/\/brand\/([^/]+)/);
    return brand ? `/inventory/?make=${encodeURIComponent(brand[1])}` : '/inventory/';
  }
  if (p.startsWith('/blog/') && !p.includes('blog-page')) return `/${p.split('/').pop()}/`;
  if (p === '/contact-us' || p === '/contact') return '/contact-us/';
  return null;
}

function convert($, root) {
  const blocks = [];
  function inline(node) {
    if (node.type === 'text') return esc(node.data);
    if (node.type !== 'tag') return '';
    const tag = node.name.toLowerCase();
    if (['img', 'svg', 'script', 'style'].includes(tag)) return '';
    const inner = (node.children || []).map(inline).join('');
    if (tag === 'br') return '<br>';
    if (tag === 'a') {
      const href = mapLink({ href: $(node).attr('href') });
      return href ? `<a href="${esc(href)}">${inner}</a>` : inner;
    }
    if (['b', 'strong'].includes(tag)) return inner.trim() ? `<strong>${inner}</strong>` : inner;
    if (['i', 'em'].includes(tag)) return inner.trim() ? `<em>${inner}</em>` : inner;
    if (['sup', 'sub', 'u', 's', 'mark', 'code'].includes(tag)) return `<${tag}>${inner}</${tag}>`;
    return inner;
  }
  const inlineOf = el => (el.children || []).map(inline).join('').replace(/\s+/g, ' ').replace(/(<br>\s*)+$/, '').trim();
  const image = img => {
    const src = imageUrl($(img).attr('src') || $(img).attr('data-src'));
    if (!src) return '';
    const alt = esc(clean($(img).attr('alt')));
    const floated = /float:\s*left/i.test($(img).attr('style') || '');
    const width = Number($(img).attr('width')) || 0;
    if (floated && width) {
      return `<!-- wp:image {"width":"${width}px","align":"left","sizeSlug":"full","linkDestination":"none"} -->\n<figure class="wp-block-image alignleft size-full is-resized"><img src="${esc(src)}" alt="${alt}" style="width:${width}px"/></figure>\n<!-- /wp:image -->`;
    }
    return `<!-- wp:image {"sizeSlug":"full","linkDestination":"none"} -->\n<figure class="wp-block-image size-full"><img src="${esc(src)}" alt="${alt}"/></figure>\n<!-- /wp:image -->`;
  };
  const heading = (el, level) => {
    const value = inlineOf(el).replace(/<\/?strong>/g, '');
    return value ? `<!-- wp:heading {"level":${level}} -->\n<h${level} class="wp-block-heading">${value}</h${level}>\n<!-- /wp:heading -->` : '';
  };
  const paragraph = html => (html ? `<!-- wp:paragraph -->\n<p>${html}</p>\n<!-- /wp:paragraph -->` : '');
  const list = el => {
    const ordered = el.name === 'ol';
    const items = $(el).children('li').toArray().map(li => {
      const nested = $(li).children('ul,ol').toArray().map(list).join('');
      const own = $(li).clone(); own.children('ul,ol').remove();
      return `<!-- wp:list-item -->\n<li>${inlineOf(own[0])}${nested}</li>\n<!-- /wp:list-item -->`;
    }).join('');
    const tag = ordered ? 'ol' : 'ul';
    return `<!-- wp:list${ordered ? ' {"ordered":true}' : ''} -->\n<${tag} class="wp-block-list">${items}</${tag}>\n<!-- /wp:list -->`;
  };
  function flow(el, out) {
    for (const node of el.children || []) {
      if (node.type === 'text') { const t = clean(node.data); if (t) out.push(paragraph(esc(t))); continue; }
      if (node.type !== 'tag') continue;
      const tag = node.name.toLowerCase();
      if (['br', 'svg', 'script', 'style', 'link', 'hr'].includes(tag)) continue;
      if (/^h[1-6]$/.test(tag)) { out.push(heading(node, Math.max(2, Number(tag[1])))); continue; }
      if (tag === 'p') {
        $(node).find('img').each((_, img) => out.push(image(img)));
        if (clean($(node).text())) out.push(paragraph(inlineOf(node)));
        continue;
      }
      if (tag === 'ul' || tag === 'ol') { out.push(list(node)); continue; }
      if (tag === 'img') { out.push(image(node)); continue; }
      flow(node, out); // div/span wrappers
    }
    return out;
  }
  flow(root, blocks);
  return blocks.filter(Boolean).join('\n\n');
}

module.exports = {
  async fetchHtml({ url }) {
    const a = byUrl.get(url);
    if (!a) throw new Error(`${url}: not in ${path.basename(exportFile)} (re-run the browser export)`);
    return a.html;
  },
  async discover() {
    return articles.map(a => a.url);
  },
  async extract({ html, url, load }) {
    const a = byUrl.get(url);
    const $ = load(`<div id="src">${html}</div>`);
    const firstImg = $('#src img').first();
    // every post goes to config.categorySlugs ("blog"); the source categories/tags are not used
    return {
      slug: a.slug,
      title: clean(a.title),
      blocksHtml: convert($, $('#src')[0]),
      excerpt: clean(a.description),
      date: isoDate(a.date),
      featuredImageUrl: imageUrl(firstImg.attr('src')) || imageUrl(a.ogImage),
      featuredAlt: clean(firstImg.attr('alt')) || clean(a.title)
    };
  },
  mapLink
};
