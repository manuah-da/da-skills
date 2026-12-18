#!/usr/bin/env node
// Site-specific discovery and extraction belong in site/adapter.cjs.
// Output: one folder per post (index.html + post.json + assets/), the layout WP Sync uploads.
// With "contentDir" pointing at the posts/ folder of a WP Sync site, posts land right there.
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const sharp = require('sharp');

const configArg = process.argv.find(arg => arg.startsWith('--config='));
const configPath = path.resolve(__dirname, configArg ? configArg.slice(9) : 'site/config.json');
const siteDir = path.dirname(configPath);
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const adapter = require(path.resolve(siteDir, config.adapter || 'adapter.cjs'));
const postsDir = path.resolve(siteDir, config.contentDir || 'posts');
const manifestPath = path.resolve(siteDir, config.manifest || 'manifest.json');
// Posts already linked to the site (WP Sync state next to contentDir) are never overwritten.
const linked = (() => {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(path.dirname(postsDir), '.wpsync', 'state.json'), 'utf8'));
    const folder = path.basename(postsDir);
    return new Set(Object.keys(state.items || {}).filter(rel => rel.startsWith(folder + '/')).map(rel => rel.split('/')[1].replace(/\.html$/, '')));
  } catch { return new Set(); }
})();
const escapeHtml = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cleanText = value => String(value ?? '').replace(/\s+/g, ' ').trim();

async function defaultFetchHtml(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WPPostBulk/1.0)' },
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.text();
}
const fetchHtml = adapter.fetchHtml
  ? url => adapter.fetchHtml({ url, defaultFetchHtml, config })
  : defaultFetchHtml;

function mappedLink(href, text, articleUrl) {
  if (!href) return null;
  if (typeof adapter.mapLink !== 'function') throw new Error('adapter.cjs must export mapLink');
  return adapter.mapLink({ href, text, articleUrl, config }) || null;
}

async function prepareOne(articleUrl) {
  const html = await fetchHtml(articleUrl);
  const article = await adapter.extract({ html, url: articleUrl, load: cheerio.load, fetchHtml, config });
  if (!article?.bodyHtml && !article?.blocksHtml) throw new Error(`${articleUrl}: missing bodyHtml or blocksHtml`);
  const slug = article.slug || new URL(articleUrl).pathname.split('/').filter(Boolean).at(-1);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error(`Invalid slug: ${slug}`);
  const title = cleanText(article.title);
  if (!title) throw new Error(`${slug}: missing title`);
  if (linked.has(slug)) return { slug, title, sourceUrl: articleUrl, skipped: 'already linked to the site (WP Sync); not overwritten' };
  const articleDir = path.join(postsDir, slug);
  const assetsDir = path.join(articleDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  const assets = new Map();
  let imageNumber = 0;

  async function localImage(source, preferredName, alt = '') {
    if (!source || /^data:/i.test(source)) return null;
    const absolute = new URL(source, articleUrl).href;
    if (assets.has(absolute)) return assets.get(absolute);
    const name = preferredName || `image-${String(++imageNumber).padStart(2, '0')}.webp`;
    const file = path.join(assetsDir, name);
    if (!fs.existsSync(file)) {
      const response = await fetch(absolute, {
        headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30000)
      });
      if (!response.ok) throw new Error(`${absolute}: HTTP ${response.status}`);
      await sharp(Buffer.from(await response.arrayBuffer())).rotate().webp({ quality: 82 }).toFile(file);
    }
    const meta = await sharp(file).metadata();
    const asset = {
      source: absolute, file: `assets/${name}`, alt: cleanText(alt),
      width: meta.width, height: meta.height, bytes: fs.statSync(file).size
    };
    assets.set(absolute, asset);
    return asset;
  }

  const featured = article.featuredImageUrl
    ? await localImage(article.featuredImageUrl, 'featured.webp', article.featuredAlt || '')
    : null;
  const blocks = [];
  let firstParagraph = '';

  if (article.blocksHtml) {
    let content = String(article.blocksHtml);
    if (!content.includes('<!-- wp:')) throw new Error(`${slug}: blocksHtml has no Gutenberg blocks`);
    const sources = [...new Set([...content.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)].map(match => match[1]))];
    for (const source of sources) {
      const asset = await localImage(source);
      if (!asset) throw new Error(`${slug}: unsupported image: ${source}`);
      content = content.replaceAll(`src="${source}"`, `src="${asset.file}"`);
      content = content.replaceAll(`src='${source}'`, `src='${asset.file}'`);
    }
    blocks.push(content.trim());
  } else {
    const $ = cheerio.load(article.bodyHtml);
    function imageSource(node) {
      const src = $(node).attr('src');
      return src && !src.startsWith('data:') ? src : $(node).attr('data-src') || src;
    }
    function inline(node) {
      if (node.type === 'text') return escapeHtml(node.data);
      if (node.type !== 'tag') return '';
      const tag = node.name.toLowerCase();
      const inner = (node.children || []).map(inline).join('');
      if (tag === 'br') return '<br>';
      if (tag === 'a') {
        const href = mappedLink($(node).attr('href'), $(node).text(), articleUrl);
        return href ? `<a href="${escapeHtml(href)}">${inner}</a>` : inner;
      }
      if (['b', 'strong'].includes(tag)) return `<strong>${inner}</strong>`;
      if (['i', 'em'].includes(tag)) return `<em>${inner}</em>`;
      if (['code', 'sup', 'sub', 'u', 's', 'mark'].includes(tag)) return `<${tag}>${inner}</${tag}>`;
      return inner;
    }
    async function addImage(node, caption = '') {
      const asset = await localImage(imageSource(node), null, $(node).attr('alt') || '');
      if (!asset) throw new Error(`${slug}: unsupported content image`);
      const captionHtml = caption ? `<figcaption class="wp-element-caption">${escapeHtml(caption)}</figcaption>` : '';
      blocks.push(`<!-- wp:image {"sizeSlug":"full","linkDestination":"none"} -->\n<figure class="wp-block-image size-full"><img src="${asset.file}" alt="${escapeHtml(asset.alt)}"/>${captionHtml}</figure>\n<!-- /wp:image -->`);
    }
    function list(node) {
      const ordered = node.name === 'ol';
      const tag = ordered ? 'ol' : 'ul';
      const items = $(node).children('li').toArray().map(li => {
        const value = (li.children || []).map(child =>
          child.type === 'tag' && ['ul', 'ol'].includes(child.name) ? list(child) : inline(child)
        ).join('');
        return `<!-- wp:list-item -->\n<li>${value}</li>\n<!-- /wp:list-item -->`;
      }).join('');
      return `<!-- wp:list${ordered ? ' {"ordered":true}' : ''} -->\n<${tag} class="wp-block-list">${items}</${tag}>\n<!-- /wp:list -->`;
    }
    async function add(node) {
      if (node.type !== 'tag') return;
      const tag = node.name.toLowerCase();
      if (['script', 'style', 'noscript', 'hr', 'br'].includes(tag)) return;
      if (/^h[1-6]$/.test(tag)) {
        const level = Math.max(2, Number(tag[1]));
        const value = (node.children || []).map(inline).join('').trim();
        if (cleanText($(node).text())) blocks.push(`<!-- wp:heading {"level":${level}} -->\n<h${level} class="wp-block-heading">${value}</h${level}>\n<!-- /wp:heading -->`);
        return;
      }
      if (tag === 'figure' && $(node).find('img').length) {
        const images = $(node).find('img').toArray();
        for (let i = 0; i < images.length; i++) await addImage(images[i], i === 0 ? cleanText($(node).find('figcaption').first().text()) : '');
        return;
      }
      if (tag === 'p') {
        for (const image of $(node).find('img').toArray()) await addImage(image);
        const clone = $(node).clone();
        clone.find('img').remove();
        if (cleanText(clone.text())) {
          const value = clone.contents().toArray().map(inline).join('').trim();
          blocks.push(`<!-- wp:paragraph -->\n<p>${value}</p>\n<!-- /wp:paragraph -->`);
          if (!firstParagraph) firstParagraph = cleanText(clone.text());
        }
        return;
      }
      if (tag === 'ul' || tag === 'ol') { blocks.push(list(node)); return; }
      if (tag === 'img') { await addImage(node); return; }
      if (tag === 'blockquote') {
        const value = (node.children || []).map(inline).join('').trim();
        if (cleanText($(node).text())) blocks.push(`<!-- wp:quote -->\n<blockquote class="wp-block-quote"><p>${value}</p></blockquote>\n<!-- /wp:quote -->`);
        return;
      }
      if (tag === 'pre') {
        blocks.push(`<!-- wp:preformatted -->\n<pre class="wp-block-preformatted">${escapeHtml($(node).text())}</pre>\n<!-- /wp:preformatted -->`);
        return;
      }
      if (tag === 'table') {
        const clone = $(node).clone();
        clone.find('a').each((_, link) => {
          const href = mappedLink($(link).attr('href'), $(link).text(), articleUrl);
          if (href) $(link).attr('href', href);
          else $(link).replaceWith($(link).contents());
        });
        for (const image of clone.find('img').toArray()) {
          const asset = await localImage(imageSource(image), null, $(image).attr('alt') || '');
          if (!asset) throw new Error(`${slug}: unsupported table image`);
          $(image).attr('src', asset.file);
        }
        clone.find('*').addBack().each((_, element) => {
          for (const name of Object.keys(element.attribs || {})) {
            if (!['href', 'src', 'alt', 'colspan', 'rowspan', 'scope'].includes(name)) $(element).removeAttr(name);
          }
        });
        blocks.push(`<!-- wp:html -->\n${$.html(clone)}\n<!-- /wp:html -->`);
        return;
      }
      if (tag === 'iframe' && $(node).attr('src')) {
        blocks.push(`<!-- wp:html -->\n<iframe src="${escapeHtml($(node).attr('src'))}" loading="lazy" title="Embedded content" allowfullscreen></iframe>\n<!-- /wp:html -->`);
        return;
      }
      const structural = new Set(['p', 'ul', 'ol', 'figure', 'img', 'table', 'iframe', 'blockquote', 'pre', 'div', 'section', 'article', 'main', 'picture', 'dl', 'dt', 'dd']);
      for (let level = 1; level <= 6; level++) structural.add(`h${level}`);
      let pending = [];
      function flush() {
        if (!pending.length) return;
        const value = pending.map(inline).join('').trim();
        if (cleanText(pending.map(child => $(child).text()).join(' '))) {
          blocks.push(`<!-- wp:paragraph -->\n<p>${value}</p>\n<!-- /wp:paragraph -->`);
        }
        pending = [];
      }
      for (const child of node.children || []) {
        if (child.type === 'tag' && structural.has(child.name.toLowerCase())) {
          flush();
          await add(child);
        } else pending.push(child);
      }
      flush();
    }
    for (const node of $('body').contents().toArray()) await add(node);
  }

  if (!blocks.length) throw new Error(`${slug}: no content blocks produced`);
  fs.writeFileSync(path.join(articleDir, 'index.html'), blocks.join('\n\n') + '\n');
  const excerpt = cleanText(article.excerpt || firstParagraph).slice(0, 300);
  // post.json: what WP Sync sends with the post (the status, draft or published, is chosen when uploading).
  const meta = {
    title,
    ...(article.date ? { date: article.date } : {}),
    excerpt,
    categories: article.categories || config.categorySlugs || [],
    featured: featured?.file || '',
    ...(featured?.alt ? { featuredAlt: featured.alt } : {})
  };
  fs.writeFileSync(path.join(articleDir, 'post.json'), JSON.stringify(meta, null, 2) + '\n');
  if (!fs.readdirSync(assetsDir).length) fs.rmdirSync(assetsDir);
  return {
    slug, title, sourceUrl: articleUrl,
    excerpt,
    ...(article.date ? { date: article.date } : {}),
    ...(article.categories ? { categories: article.categories } : {}),
    htmlFile: 'index.html', featuredImage: featured?.file || null,
    images: [...assets.values()], blockCount: blocks.length
  };
}

(async () => {
  const sourceUrls = config.sourceUrls || await adapter.discover({ fetchHtml, load: cheerio.load, config });
  if (!Array.isArray(sourceUrls) || !sourceUrls.length) throw new Error('No source URLs discovered');
  const urls = [...new Set(sourceUrls)];
  const manifest = [];
  for (let i = 0; i < urls.length; i++) {
    const item = await prepareOne(urls[i]);
    manifest.push(item);
    if (item.skipped) console.log(`${i + 1}/${urls.length} ${item.slug}: ${item.skipped}`);
    else console.log(`${i + 1}/${urls.length} ${item.slug}: ${item.blockCount} blocks, ${item.images.length} WebP images`);
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Prepared ${manifest.length} posts in ${postsDir}`);
})().catch(error => { console.error(error.message); process.exitCode = 1; });
