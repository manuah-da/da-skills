#!/usr/bin/env node
// WordPress Posts importer. No third-party dependencies or stored credentials.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const args = Object.fromEntries(process.argv.slice(2).filter(arg => arg.startsWith('--')).map(arg => {
  const [key, ...value] = arg.slice(2).split('=');
  return [key, value.length ? value.join('=') : true];
}));
const execute = args.execute === true;
const configPath = path.resolve(__dirname, args.config || 'site/config.json');
const configDir = path.dirname(configPath);
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const site = String(config.siteUrl || '').replace(/\/+$/, '');
const siteUrl = new URL(site);
if (siteUrl.protocol !== 'https:' || siteUrl.search || siteUrl.hash) throw new Error('siteUrl must be an HTTPS site URL');
const apiBase = `${site}/wp-json/wp/v2/`;
const contentDir = path.resolve(configDir, config.contentDir || 'posts');
const manifestPath = path.resolve(configDir, config.manifest || 'manifest.json');
const checkpointPath = path.resolve(configDir, config.checkpoint || '.upload-state.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const categorySlugs = config.categorySlugs || [];
const status = config.newStatus || 'draft';
const existingMode = config.existingMode || 'skip';
const mediaPrefix = String(config.mediaPrefix || 'import').toLowerCase().replace(/[^a-z0-9-]+/g, '-');
// Hosts like WP Engine can take minutes to answer an upload while they build the image sizes.
const requestTimeout = Number(config.requestTimeoutMs) || 120000;
const uploadTimeout = Number(config.uploadTimeoutMs) || 300000;

if (!Array.isArray(manifest) || !manifest.length) throw new Error('manifest must contain at least one post');
if (!Array.isArray(categorySlugs) || !categorySlugs.length || categorySlugs.some(slug => typeof slug !== 'string' || !slug)) {
  throw new Error('categorySlugs must contain existing WordPress category slugs');
}
if (!['draft', 'publish'].includes(status)) throw new Error('newStatus must be draft or publish');
if (!['skip', 'update'].includes(existingMode)) throw new Error('existingMode must be skip or update');

function within(base, relative, label) {
  const resolved = path.resolve(base, relative);
  if (resolved !== base && !resolved.startsWith(`${base}${path.sep}`)) throw new Error(`${label} escapes ${base}`);
  return resolved;
}

const slugSet = new Set();
let imageCount = 0;
for (const item of manifest) {
  if (!item || typeof item.slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.slug)) throw new Error(`Invalid post slug: ${item?.slug}`);
  if (slugSet.has(item.slug)) throw new Error(`Duplicate manifest slug: ${item.slug}`);
  slugSet.add(item.slug);
  if (typeof item.title !== 'string' || !item.title.trim()) throw new Error(`${item.slug}: missing title`);
  if (item.categories && (!Array.isArray(item.categories) || item.categories.some(slug => typeof slug !== 'string'))) {
    throw new Error(`${item.slug}: categories must be an array of WordPress slugs`);
  }
  const articleDir = within(contentDir, item.slug, 'Article directory');
  const htmlFile = within(articleDir, item.htmlFile || 'index.html', 'HTML file');
  const html = fs.readFileSync(htmlFile, 'utf8');
  if (!html.includes('<!-- wp:')) throw new Error(`${item.slug}: HTML has no Gutenberg blocks`);
  if (!Array.isArray(item.images)) throw new Error(`${item.slug}: images must be an array`);
  const imageFiles = new Set();
  for (const image of item.images) {
    if (!image.file || !/\.webp$/i.test(image.file)) throw new Error(`${item.slug}: image must be a local WebP file`);
    if (imageFiles.has(image.file)) throw new Error(`${item.slug}: duplicate image ${image.file}`);
    imageFiles.add(image.file);
    const file = within(articleDir, image.file, 'Image file');
    const signature = fs.readFileSync(file).subarray(0, 12);
    if (signature.toString('ascii', 0, 4) !== 'RIFF' || signature.toString('ascii', 8, 12) !== 'WEBP') {
      throw new Error(`${item.slug}: invalid WebP ${image.file}`);
    }
    imageCount++;
  }
  if (item.featuredImage && !imageFiles.has(item.featuredImage)) throw new Error(`${item.slug}: featuredImage is not in images`);
  for (const match of html.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
    if (!imageFiles.has(match[1])) throw new Error(`${item.slug}: image src not mapped in manifest: ${match[1]}`);
  }
}
if (args.only && !slugSet.has(args.only)) throw new Error(`Unknown post slug: ${args.only}`);
const selected = args.only ? manifest.filter(item => item.slug === args.only) : manifest;

console.log(JSON.stringify({ site, destination: 'Posts', posts: manifest.length, selected: selected.length,
  webpFiles: imageCount, categorySlugs, newStatus: status, existingMode, mode: execute ? 'execute' : 'check' }, null, 2));
if (!execute) process.exit(0);
if (!process.env.WP_USER || !process.env.WP_APP_PASSWORD) throw new Error('Set WP_USER and WP_APP_PASSWORD to run --execute');

const credentials = Buffer.from(`${process.env.WP_USER}:${process.env.WP_APP_PASSWORD.replace(/\s/g, '')}`).toString('base64');
const state = fs.existsSync(checkpointPath)
  ? JSON.parse(fs.readFileSync(checkpointPath, 'utf8'))
  : { site, media: {}, posts: {} };
if (state.site !== site) throw new Error('Checkpoint belongs to a different WordPress site');
state.media ||= {};
state.posts ||= {};

function saveState() {
  fs.mkdirSync(path.dirname(checkpointPath), { recursive: true });
  fs.writeFileSync(checkpointPath, JSON.stringify(state, null, 2) + '\n');
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// No answer in time / dropped connection. The server may still have finished the write.
const isTimeout = error => error?.name === 'TimeoutError' || error?.name === 'AbortError' ||
  /aborted due to timeout|fetch failed|ECONNRESET|ETIMEDOUT|socket hang up/i.test(String(error?.message) + String(error?.cause?.code || ''));

// GETs are retried (timeouts and 502/503/504); writes are not, callers check whether they landed.
async function request(route, options = {}, { timeout = requestTimeout } = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const attempts = method === 'GET' ? 3 : 1;
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(new URL(route, apiBase), {
        ...options,
        headers: { Authorization: `Basic ${credentials}`, ...(options.headers || {}) },
        signal: AbortSignal.timeout(timeout)
      });
      const responseText = await response.text();
      if (!response.ok) {
        let reason = responseText.slice(0, 350);
        try { reason = JSON.parse(responseText).message || reason; } catch {}
        const error = new Error(`${method} ${route}: HTTP ${response.status}: ${reason}`);
        error.status = response.status;
        throw error;
      }
      let data;
      try { data = JSON.parse(responseText); } catch { data = responseText; }
      return { data, response };
    } catch (error) {
      const retryable = isTimeout(error) || [502, 503, 504].includes(error.status);
      if (attempt >= attempts || !retryable) throw error;
      console.log(`  retry ${attempt}/${attempts - 1} ${method} ${route.split('?')[0]}: ${error.message}`);
      await sleep(3000 * attempt);
    }
  }
}

// After a write timed out, wait a bit and look for what the server saved.
async function landed(lookup, error, label) {
  if (!isTimeout(error)) throw error;
  console.log(`  ${label}: no answer in time, checking whether WordPress saved it...`);
  for (const wait of [5000, 15000, 30000]) {
    await sleep(wait);
    const found = await lookup();
    if (found) return found;
  }
  throw error;
}

async function allPosts() {
  const query = new URLSearchParams({ per_page: '100', page: '1', context: 'edit', status: 'any', _fields: 'id,slug,status,link' });
  const first = await request(`posts?${query}`);
  const posts = [...first.data];
  const pages = Number(first.response.headers.get('x-wp-totalpages') || 1);
  for (let page = 2; page <= pages; page++) {
    query.set('page', String(page));
    posts.push(...(await request(`posts?${query}`)).data);
  }
  return posts.filter(post => post.status !== 'trash');
}

function mediaKey(item, image) {
  if (image.source) return image.source;
  const file = within(within(contentDir, item.slug, 'Article directory'), image.file, 'Image file');
  return `sha256:${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`;
}

async function uploadImage(item, image) {
  const key = mediaKey(item, image);
  let saved = state.media[key];
  if (!saved) {
    const filename = `${mediaPrefix}-${item.slug}-${path.basename(image.file)}`;
    const mediaSlug = filename.replace(/\.webp$/i, '');
    const lookup = async () => (await request(`media?slug=${encodeURIComponent(mediaSlug)}&_fields=id,source_url,alt_text`)).data[0];
    let media = await lookup();
    if (!media) {
      const file = within(within(contentDir, item.slug, 'Article directory'), image.file, 'Image file');
      try {
        media = (await request('media', {
          method: 'POST',
          headers: { 'Content-Type': 'image/webp', 'Content-Disposition': `attachment; filename="${filename}"` },
          body: fs.readFileSync(file)
        }, { timeout: uploadTimeout })).data;
      } catch (error) {
        media = await landed(lookup, error, filename);
      }
    }
    // altDone: false = still to send; older checkpoints have no flag and count as done
    saved = state.media[key] = { id: media.id, url: media.source_url, altDone: !image.alt || Boolean(media.alt_text) };
    saveState();
  }
  if (saved.altDone === false) {
    try {
      await request(`media/${saved.id}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alt_text: image.alt })
      });
      saved.altDone = true;
      saveState();
    } catch (error) {
      if (!isTimeout(error)) throw error;
      console.log(`  media ${saved.id}: alt text not saved (no answer in time); it is retried on the next run`);
    }
  }
  return saved;
}

function contentWithUploadedImages(item) {
  const articleDir = within(contentDir, item.slug, 'Article directory');
  let content = fs.readFileSync(within(articleDir, item.htmlFile || 'index.html', 'HTML file'), 'utf8');
  for (const image of item.images) {
    const uploaded = state.media[mediaKey(item, image)];
    if (!uploaded) throw new Error(`${item.slug}: image not uploaded: ${image.file}`);
    const url = uploaded.url.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    content = content.replaceAll(`src="${image.file}"`, `src="${url}"`);
    content = content.replaceAll(`src='${image.file}'`, `src='${url}'`);
  }
  if ([...content.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)].some(match => !/^https:\/\//.test(match[1]))) {
    throw new Error(`${item.slug}: unresolved local image URL`);
  }
  return content;
}

(async () => {
  const me = (await request('users/me?context=edit&_fields=id,name,roles')).data;
  console.log(`Authenticated as ${me.name} (user ${me.id})`);
  const allCategorySlugs = [...new Set(manifest.flatMap(item => item.categories || categorySlugs))];
  const categoryIds = new Map();
  for (const slug of allCategorySlugs) {
    const terms = (await request(`categories?slug=${encodeURIComponent(slug)}&hide_empty=false&_fields=id,slug`)).data;
    const term = terms.find(value => value.slug === slug);
    if (!term) throw new Error(`Category does not exist on destination: ${slug}`);
    categoryIds.set(slug, term.id);
  }
  const bySlug = new Map();
  for (const post of await allPosts()) {
    if (bySlug.has(post.slug)) throw new Error(`Duplicate WordPress slug: ${post.slug}`);
    bySlug.set(post.slug, post);
  }
  const existing = selected.filter(item => bySlug.has(item.slug)).length;
  console.log(`Preflight: ${existing} existing, ${selected.length - existing} to create`);
  for (let index = 0; index < selected.length; index++) {
    const item = selected[index];
    const current = bySlug.get(item.slug);
    if (current && existingMode === 'skip') {
      for (const image of item.images) {
        if (state.media[mediaKey(item, image)]?.altDone === false) await uploadImage(item, image); // pending alt text
      }
      console.log(`${index + 1}/${selected.length} SKIP ${item.slug} (post ${current.id})`);
      continue;
    }
    for (const image of item.images) await uploadImage(item, image);
    const featured = item.images.find(image => image.file === item.featuredImage);
    const payload = {
      title: item.title, slug: item.slug, content: contentWithUploadedImages(item),
      excerpt: item.excerpt || '',
      categories: [...new Set(item.categories || categorySlugs)].map(slug => categoryIds.get(slug)),
      featured_media: featured ? state.media[mediaKey(item, featured)].id : 0,
      ...(!current ? { status } : {}),
      ...(item.date ? { date: item.date } : {})
    };
    let result;
    try {
      result = (await request(current ? `posts/${current.id}` : 'posts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      })).data;
    } catch (error) {
      if (current) throw error;
      const query = new URLSearchParams({ slug: item.slug, context: 'edit', status: 'any', _fields: 'id,slug,status,link' });
      result = await landed(async () => (await request(`posts?${query}`)).data[0], error, item.slug);
    }
    state.posts[item.slug] = { id: result.id, status: result.status, link: result.link };
    saveState();
    console.log(`${index + 1}/${selected.length} ${current ? 'UPDATE' : 'CREATE'} ${item.slug} -> post ${result.id} (${result.status})`);
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
