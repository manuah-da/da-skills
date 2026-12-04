// Run in the browser DevTools console while on https://anchormarine.com/blogs/blog
// It reads the public blog (listing + pagination + Atom feed + every article) with your
// normal browser session and downloads ONE file: anchor-blog.json.
// Then move that file to tools/wp-post-bulk/site/source/anchor-blog.json
(async () => {
  const parse = html => new DOMParser().parseFromString(html, 'text/html');
  const get = async url => { const r = await fetch(url, { credentials: 'same-origin' }); if (!r.ok) throw new Error(url + ' HTTP ' + r.status); return r.text(); };

  // 1. article paths from the listing (follows ?page=N until no new articles)
  const paths = [];
  for (let page = 1; page < 50; page++) {
    const doc = parse(await get('/blogs/blog' + (page > 1 ? '?page=' + page : '')));
    const found = [...doc.querySelectorAll('a[href*="/blogs/blog/"]')]
      .map(a => new URL(a.getAttribute('href'), location.origin).pathname.replace(/\/$/, ''))
      .filter(p => !p.includes('/tagged/') && p.split('/').length === 4);
    const fresh = found.filter(p => !paths.includes(p));
    if (!fresh.length) break;
    paths.push(...new Set(fresh));
  }

  // 2. original publish dates + summaries from the Atom feed
  const atom = new DOMParser().parseFromString(await get('/blogs/blog.atom'), 'application/xml');
  const feed = {};
  for (const entry of atom.querySelectorAll('entry')) {
    const link = entry.querySelector('link[rel="alternate"]') || entry.querySelector('link');
    const path = new URL(link.getAttribute('href')).pathname.replace(/\/$/, '');
    feed[path] = {
      published: (entry.querySelector('published') || {}).textContent || '',
      summary: (entry.querySelector('summary') || {}).textContent || ''
    };
  }

  // 3. each article: title, category, featured image and the Bloggle content HTML
  const out = [];
  for (const path of paths) {
    const doc = parse(await get(path));
    const root = doc.getElementById('bloggy--article') || doc.querySelector('.article__content');
    out.push({
      url: location.origin + path,
      slug: path.split('/').pop(),
      title: ((doc.querySelector('main h1') || doc.querySelector('h1') || {}).textContent || '').trim(),
      date: (feed[path] || {}).published || ((doc.querySelector('time[datetime]') || {}).getAttribute?.('datetime') || ''),
      summary: (feed[path] || {}).summary || '',
      description: (doc.querySelector('meta[name="description"]') || {}).content || '',
      categories: [...new Set([...doc.querySelectorAll('main a[href*="/blogs/blog/tagged/"]')].map(a => a.textContent.trim()).filter(Boolean))],
      ogImage: (doc.querySelector('meta[property="og:image"]') || {}).content || '',
      html: root ? root.innerHTML : ''
    });
    console.log('ok', path);
  }

  const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'anchor-blog.json';
  a.click();
  console.log('Exported', out.length, 'articles -> anchor-blog.json');
})();
