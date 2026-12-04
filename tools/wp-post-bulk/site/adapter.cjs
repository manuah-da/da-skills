// Anchor Marine Group (Shopify + Bloggle) -> WordPress posts (Gutenberg blocks).
// The source blocks bots, so the articles come from source/anchor-blog.json, exported with
// export-from-browser.js (run in a normal browser on https://anchormarine.com/blogs/blog).
const fs = require('node:fs');
const path = require('node:path');

const exportFile = path.join(__dirname, 'source', 'anchor-blog.json');
const articles = JSON.parse(fs.readFileSync(exportFile, 'utf8'));
const byUrl = new Map(articles.map(a => [a.url, a]));

const SHOP_CDN = 'https://cdn.shopify.com/s/files/1/0705/5550/0798/';
const IMAGE_WIDTH = 1600; // Shopify CDN resize; originals are several MB
const SKIP = ['bggle_table-of-content', 'bggle_reco_blog_posts', 'bggle_product-slider'];

const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim();

// Shopify image URL -> full-size CDN URL resized to IMAGE_WIDTH
function imageUrl(src) {
  if (!src) return null;
  const u = new URL(src.replace(/^\/\//, 'https://'), 'https://anchormarine.com');
  let p = u.pathname;
  if (u.host === 'anchormarine.com' && p.startsWith('/cdn/shop/')) return `${SHOP_CDN}${p.slice('/cdn/shop/'.length)}?width=${IMAGE_WIDTH}`;
  if (u.host === 'cdn.shopify.com') return `https://cdn.shopify.com${p.replace(/_\{width\}x/, '')}?width=${IMAGE_WIDTH}`;
  return u.href;
}

function mapLink({ href }) {
  if (!href || href.startsWith('#') || /^(mailto|tel):/i.test(href)) return href && !href.startsWith('#') ? href : null;
  const url = new URL(href, 'https://anchormarine.com');
  if (url.host !== 'anchormarine.com' && url.host !== 'www.anchormarine.com') return url.href;
  const p = url.pathname.replace(/\/$/, '');
  if (p === '/pages/contact') return '/contact-us/';
  if (p === '/pages/service') return '/service/';
  if (p === '/pages/winterization-storage-contact') return '/winterization-storage-contact/'; // page not created yet on the new site
  if (/^\/(collections\/[^/]+\/)?products\//.test(p) || /inventory/.test(p)) return '/inventory';
  if (p.startsWith('/blogs/blog/')) return `/${p.split('/').pop()}/`;
  return null;
}

function convert($, root) {
  const blocks = [];

  function inline(node) {
    if (node.type === 'text') return esc(node.data);
    if (node.type !== 'tag') return '';
    const tag = node.name.toLowerCase();
    if (['svg', 'script', 'style'].includes(tag)) return '';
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
  const plainHeading = el => inlineOf(el).replace(/<\/?strong>/g, '');

  const image = img => {
    const src = imageUrl($(img).attr('data-src') || $(img).attr('src'));
    if (!src) return '';
    return `<!-- wp:image {"sizeSlug":"full","linkDestination":"none"} -->\n<figure class="wp-block-image size-full"><img src="${esc(src)}" alt="${esc(clean($(img).attr('alt')))}"/></figure>\n<!-- /wp:image -->`;
  };
  const heading = (el, level) => {
    const value = plainHeading(el);
    return value ? `<!-- wp:heading {"level":${level}} -->\n<h${level} class="wp-block-heading">${value}</h${level}>\n<!-- /wp:heading -->` : '';
  };
  const paragraph = html => html ? `<!-- wp:paragraph -->\n<p>${html}</p>\n<!-- /wp:paragraph -->` : '';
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

  // generic flow content (p, lists, headings, images, tables, nested divs)
  function flow(el, out) {
    for (const node of el.children || []) {
      if (node.type === 'text') { const t = clean(node.data); if (t) out.push(paragraph(esc(t))); continue; }
      if (node.type !== 'tag') continue;
      const tag = node.name.toLowerCase();
      if (['br', 'svg', 'script', 'style', 'link', 'hr'].includes(tag)) continue;
      if (/^h[1-6]$/.test(tag)) { out.push(heading(node, Math.max(2, Number(tag[1])))); continue; }
      if (tag === 'p') {
        $(node).find('img').each((_, img) => out.push(image(img)));
        const c = $(node).clone(); c.find('img').remove();
        if (clean(c.text())) out.push(paragraph(inlineOf(c[0])));
        continue;
      }
      if (tag === 'ul' || tag === 'ol') { out.push(list(node)); continue; }
      if (tag === 'img') { out.push(image(node)); continue; }
      if (tag === 'table') { out.push(table(node)); continue; }
      flow(node, out); // div/span wrappers
    }
    return out;
  }

  function table(el) {
    const rows = $(el).find('tr').toArray();
    const layout = $(el).find('img, h1, h2, h3, h4').length > 0;
    if (layout) {
      // image | text rows -> one Columns block per row
      return rows.map(tr => {
        const cols = $(tr).children('td,th').toArray().map(td => {
          const inner = flow(td, []).filter(Boolean).join('\n\n');
          return `<!-- wp:column -->\n<div class="wp-block-column">${inner}</div>\n<!-- /wp:column -->`;
        }).join('\n\n');
        return `<!-- wp:columns -->\n<div class="wp-block-columns">${cols}</div>\n<!-- /wp:columns -->`;
      }).join('\n\n');
    }
    // data table: first row becomes the header
    const cell = (td, tagName) => `<${tagName}>${$(td).find('p').length ? $(td).find('p').toArray().map(inlineOf).join('<br>') : inlineOf(td)}</${tagName}>`;
    const head = rows[0] ? `<thead><tr>${$(rows[0]).children('td,th').toArray().map(td => cell(td, 'th')).join('')}</tr></thead>` : '';
    const body = rows.slice(1).map(tr => `<tr>${$(tr).children('td,th').toArray().map(td => cell(td, 'td')).join('')}</tr>`).join('');
    return `<!-- wp:table -->\n<figure class="wp-block-table"><table class="has-fixed-layout">${head}<tbody>${body}</tbody></table></figure>\n<!-- /wp:table -->`;
  }

  for (const el of $(root).children().toArray()) {
    const tag = el.name.toLowerCase();
    const cls = $(el).attr('class') || '';
    if (['script', 'style', 'link'].includes(tag) || SKIP.some(c => cls.includes(c))) continue;
    if (/^h[1-6]$/.test(tag)) { blocks.push(heading(el, Math.max(2, Number(tag[1])))); continue; }
    if (cls.includes('bggle_image')) { $(el).find('img').each((_, img) => blocks.push(image(img))); continue; }
    if (cls.includes('bggle_button')) {
      const a = $(el).find('a').first();
      const href = mapLink({ href: a.attr('href') });
      if (href) blocks.push(`<!-- wp:buttons -->\n<div class="wp-block-buttons"><!-- wp:button -->\n<div class="wp-block-button"><a class="wp-block-button__link wp-element-button" href="${esc(href)}">${esc(clean(a.text()))}</a></div>\n<!-- /wp:button --></div>\n<!-- /wp:buttons -->`);
      continue;
    }
    if (cls.includes('bggle_faq')) {
      $(el).children('div').each((_, item) => {
        const q = clean($(item).children('h1,h2,h3,h4,h5,h6').first().text());
        const answer = $(item).children('div').first();
        if (!q) return;
        const inner = flow(answer[0], []).filter(Boolean).join('\n\n');
        blocks.push(`<!-- wp:details -->\n<details class="wp-block-details"><summary>${esc(q)}</summary>${inner}</details>\n<!-- /wp:details -->`);
      });
      continue;
    }
    if (cls.includes('bggle_summary')) {
      const items = $(el).children('div').toArray()
        .map(item => $(item).find('p').toArray().map(inlineOf).filter(Boolean).join('<br>'))
        .filter(Boolean)
        .map(v => `<!-- wp:list-item -->\n<li>${v}</li>\n<!-- /wp:list-item -->`).join('');
      if (items) blocks.push(`<!-- wp:list -->\n<ul class="wp-block-list">${items}</ul>\n<!-- /wp:list -->`);
      continue;
    }
    flow(el, blocks); // bggle--block text and anything else
  }
  return blocks.filter(Boolean).join('\n\n');
}

module.exports = {
  async fetchHtml({ url }) {
    const a = byUrl.get(url);
    if (!a) throw new Error(`${url}: not in ${path.basename(exportFile)} (re-run export-from-browser.js)`);
    return a.html;
  },
  async discover() {
    return articles.map(a => a.url);
  },
  async extract({ html, url, load }) {
    const a = byUrl.get(url);
    const $ = load(`<div id="src">${html}</div>`);
    const blocksHtml = convert($, $('#src')[0]);
    // every post goes to the "blog" category (config.categorySlugs); Shopify categories are not used
    return {
      slug: a.slug,
      title: a.title,
      blocksHtml,
      excerpt: clean(a.description || load(`<div>${a.summary}</div>`)('div').text()),
      date: a.date ? a.date.slice(0, 19) : undefined, // WordPress local time, e.g. 2025-12-05T00:00:00
      featuredImageUrl: imageUrl(a.ogImage),
      featuredAlt: a.title
    };
  },
  mapLink
};
