// The AI replaces these selectors and discovery rules for each source website.
const fs = require('node:fs');
const path = require('node:path');
const fixtureDir = path.join(__dirname, 'fixtures');

module.exports = {
  // Offline example. Remove this override when scraping a live HTML site.
  async fetchHtml({ url, defaultFetchHtml }) {
    if (url === 'https://source.example/blog/') return fs.readFileSync(path.join(fixtureDir, 'listing.html'), 'utf8');
    if (url === 'https://source.example/blog/example-post/') return fs.readFileSync(path.join(fixtureDir, 'article.html'), 'utf8');
    return defaultFetchHtml(url);
  },
  async discover({ fetchHtml, load, config }) {
    const $ = load(await fetchHtml(config.source.listingUrl));
    return $('article.post-preview a.post-link').toArray()
      .map(link => new URL($(link).attr('href'), config.source.listingUrl).href);
  },
  async extract({ html, url, load }) {
    const $ = load(html);
    return {
      slug: new URL(url).pathname.split('/').filter(Boolean).at(-1),
      title: $('article h1').first().text().trim(),
      bodyHtml: $('article .post-content').html(),
      excerpt: $('meta[name="description"]').attr('content') || '',
      date: $('article time').attr('datetime') || undefined,
      featuredImageUrl: $('meta[property="og:image"]').attr('content') || null
    };
  },
  mapLink({ href, articleUrl }) {
    const url = new URL(href, articleUrl);
    if (url.pathname.startsWith('/inventory')) return '/inventory';
    if (url.pathname === '/contact/') return '/contact-us/';
    return null;
  }
};
