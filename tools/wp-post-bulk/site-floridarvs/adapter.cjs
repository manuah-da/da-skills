// Florida RV's LLC (InteractRV WordPress blog at /blog) -> WordPress posts (Gutenberg blocks).
// The old blog is a WordPress multisite with an open REST API, so every post (date, content, featured
// image) comes from config.source.api instead of scraping the listing and its pagination.
const BASE = 'https://www.floridarvsgeorgia.com';
// The featured images are served from this alias; it holds the same files as BASE/blog/.
const UPLOADS_ALIAS = 'https://www.interactcp.com/blog/floridarvsgeorgiacom/';
const MAX_WIDTH = 1600;

const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim();
const normalize = src => (src ? new URL(src.replace(UPLOADS_ALIAS, `${BASE}/blog/`), `${BASE}/blog/`).href : null);
// "photo-1024x683.jpg" and "photo-1.jpg" (same file uploaded again) are the same picture as "photo.jpg"
const imageKey = src => decodeURIComponent(new URL(src).pathname.split('/').pop())
  .replace(/-\d+x\d+(?=\.\w+$)/, '').replace(/-1(?=\.\w+$)/, '');

let postsPromise;
function loadPosts(config) {
  postsPromise ||= (async () => {
    const all = [];
    for (let page = 1; ; page++) {
      const res = await fetch(`${config.source.api}?per_page=100&page=${page}&_embed=wp:featuredmedia`, {
        headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30000)
      });
      if (!res.ok) throw new Error(`${config.source.api}: HTTP ${res.status}`);
      all.push(...await res.json());
      if (page >= Number(res.headers.get('x-wp-totalpages') || 1)) break;
    }
    return new Map(all.map(p => [`${BASE}/blog/${p.slug}/`, p]));
  })();
  return postsPromise;
}

// Largest srcset candidate up to MAX_WIDTH (the old theme often shows the 1024px copy).
function bestSrc($, img) {
  const set = ($(img).attr('srcset') || '').split(',').map(s => s.trim().split(/\s+/))
    .map(([u, w]) => ({ u, w: parseInt(w, 10) || 0 })).filter(c => c.u && c.w && c.w <= MAX_WIDTH)
    .sort((a, b) => b.w - a.w);
  return normalize(set[0]?.u || $(img).attr('src') || $(img).attr('data-src'));
}

async function reachable(url) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30000) });
    return res.ok && /^image\//.test(res.headers.get('content-type') || '');
  } catch { return false; }
}

function mapLink({ href }) {
  if (!href || href.startsWith('#')) return null;
  if (/^(mailto|tel):/i.test(href)) return href;
  const url = new URL(href, BASE);
  if (!/(^|\.)floridarvsgeorgia\.com$/.test(url.host)) return url.href;
  const p = decodeURIComponent(url.pathname).replace(/\/$/, '');
  if (p === '/contact-us') return '/contact-us/';
  if (p === '/new-rvs-for-sale' || p.startsWith('/product/new-')) return '/inventory/?condition=New';
  if (p.startsWith('/product/used-')) return '/inventory/?condition=Pre-Owned';
  // type pages (/product/travel-trailer), model pages (/product-forest-river-rv/salem-fsx), searches
  if (p.startsWith('/product') || p === '/rv-search') return '/inventory/';
  console.warn(`  link kept as text: ${href}`);
  return null;
}

function convert($, root) {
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
  const inlineOf = el => (el.children || []).map(inline).join('').replace(/\s+/g, ' ')
    .replace(/(<br>\s*)+$/, '').replace(/^(\s*<br>)+/, '').trim();
  const image = (img, caption = '') => {
    const src = bestSrc($, img);
    if (!src) return '';
    const figcaption = caption ? `<figcaption class="wp-element-caption">${caption}</figcaption>` : '';
    return `<!-- wp:image {"sizeSlug":"full","linkDestination":"none"} -->\n<figure class="wp-block-image size-full"><img src="${esc(src)}" alt="${esc(clean($(img).attr('alt')))}"/>${figcaption}</figure>\n<!-- /wp:image -->`;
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
  const separator = '<!-- wp:separator -->\n<hr class="wp-block-separator has-alpha-channel-opacity"/>\n<!-- /wp:separator -->';

  function flow(el, out) {
    for (const node of el.children || []) {
      if (node.type === 'text') { const t = clean(node.data); if (t) out.push(paragraph(esc(t))); continue; }
      if (node.type !== 'tag') continue;
      const tag = node.name.toLowerCase();
      if (['br', 'svg', 'script', 'style', 'link'].includes(tag)) continue;
      if (tag === 'hr') { out.push(separator); continue; }
      if (/^h[1-6]$/.test(tag)) { out.push(heading(node, Math.max(2, Number(tag[1])))); continue; }
      if (tag === 'figure') {
        const imgs = $(node).find('img').toArray();
        const caption = $(node).children('figcaption')[0];
        imgs.forEach((img, i) => out.push(image(img, i === imgs.length - 1 && caption ? inlineOf(caption) : '')));
        continue;
      }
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
  return flow(root, []).filter(Boolean).join('\n\n');
}

module.exports = {
  async fetchHtml({ url, config }) {
    const post = (await loadPosts(config)).get(url);
    if (!post) throw new Error(`${url}: not in ${config.source.api}`);
    return post.content.rendered;
  },
  async discover({ config }) {
    return [...(await loadPosts(config)).keys()];
  },
  async extract({ html, url, load, config }) {
    const post = (await loadPosts(config)).get(url);
    const $ = load(`<div id="src">${html}</div>`);
    $('#src .hupso-share-buttons, #src script, #src style').remove(); // old share-buttons plugin

    // images hotlinked from elsewhere (Google Docs) can be gone: drop them instead of failing the batch
    for (const img of $('#src img').toArray()) {
      const src = bestSrc($, img);
      if (src && !src.startsWith(`${BASE}/`) && !(await reachable(src))) {
        console.warn(`  ${post.slug}: image removed, not available on the old site either: ${src.slice(0, 90)}…`);
        ($(img).closest('figure').length ? $(img).closest('figure') : $(img)).remove();
      }
    }

    const title = clean(load(`<p>${post.title.rendered}</p>`)('p').text());
    const first = $('#src img').first();
    const firstSrc = first.length ? bestSrc($, first[0]) : null;
    const media = post._embedded?.['wp:featuredmedia']?.[0];
    let featuredImageUrl = null;
    if (media?.source_url) {
      const full = media.media_details || {};
      const sizes = Object.values(full.sizes || {}).filter(s => s.width <= MAX_WIDTH).sort((a, b) => b.width - a.width);
      featuredImageUrl = normalize(full.width > MAX_WIDTH && sizes[0] ? sizes[0].source_url : media.source_url);
    }
    // same picture as the first image of the post → reuse it (one upload instead of two)
    const sameAsFirst = firstSrc && (!featuredImageUrl || imageKey(featuredImageUrl) === imageKey(firstSrc));
    if (sameAsFirst) featuredImageUrl = firstSrc;

    // a manual excerpt only; the automatic one ("… Continued") is left for WordPress to generate
    const excerptHtml = post.excerpt?.rendered || '';
    const excerpt = /Continued<\/a>/.test(excerptHtml) ? '' : clean(load(excerptHtml).text());

    // every post goes to config.categorySlugs ("blog"); the old categories don't exist on the new site
    return {
      slug: post.slug,
      title,
      date: post.date,
      excerpt,
      blocksHtml: convert($, $('#src')[0]),
      featuredImageUrl,
      featuredAlt: clean(media?.alt_text) || (sameAsFirst ? clean(first.attr('alt')) : '') || title
    };
  },
  mapLink
};
