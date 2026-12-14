#!/usr/bin/env node
/*
 * Saca las reviews de la página de reviews de un sitio DX1 / DNN (ul.testimonial-list,
 * paginada con ?page=N) y deja listo el script de consola para subirlas.
 *
 *   node scrape-dx1.cjs --url=https://www.sitio.com/About/Reviews --out="<Sitio>\stg\_reviews"
 *
 * Genera en --out:
 *   reviews.json           [{ name, text, rating }] en el orden del sitio (la más nueva primero)
 *   pegar-en-consola.js    upload-console.js con REVIEWS ya lleno (DRY_RUN = true)
 * Solo lee páginas públicas; nunca escribe en WordPress.
 */
const fs = require('fs');
const path = require('path');

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)=?(.*)$/);
  return m ? [m[1], m[2]] : [a, ''];
}));
if (!args.url || !args.out) {
  console.error('Uso: node scrape-dx1.cjs --url=<página de reviews> --out=<carpeta>');
  process.exit(1);
}
const MAX_PAGES = Number(args['max-pages'] || 50);

const decode = (s) => s
  .replace(/<br\s*\/?>/gi, ' ')
  .replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ')
  .replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ')
  .trim();

function parse(html) {
  const out = [];
  for (const m of html.matchAll(/<blockquote class="testimonial">([\s\S]*?)<\/blockquote>/g)) {
    const block = m[1];
    const text = (block.match(/<p class="testimonial-text">([\s\S]*?)<\/p>/) || [])[1] || '';
    const rating = (block.match(/data-rating-value="([\d.]+)"/) || [])[1] || '';
    const name = (block.match(/<span class="customer-name">([\s\S]*?)<\/span>/) || [])[1] || '';
    let t = decode(text);
    if (t.startsWith('"') && t.endsWith('"') && t.length > 1) t = t.slice(1, -1).trim();
    out.push({ name: decode(name), text: t, rating: rating === '' ? '' : Number(rating) });
  }
  return out;
}

(async () => {
  const all = [];
  const seen = new Set();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = new URL(args.url);
    url.searchParams.set('page', String(page));
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) {
      console.error(`Página ${page}: HTTP ${res.status}`);
      break;
    }
    const found = parse(await res.text());
    const fresh = found.filter((r) => {
      const key = `${r.name}|${r.text}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    console.log(`Página ${page}: ${found.length} reviews (${fresh.length} nuevas)`);
    if (!fresh.length) break; // sin más páginas: DX1 repite la última
    all.push(...fresh);
    await new Promise((ok) => setTimeout(ok, 500));
  }

  const keep = [];
  for (const r of all) {
    let why = '';
    if (!r.text) why = 'sin texto';
    else if (/^test\b/i.test(r.name)) why = 'parece de prueba';
    else if (r.rating === '') why = 'sin rating';
    if (why) console.log(`  Saltada (${why}): ${r.name || '(sin nombre)'}`);
    else keep.push(r);
  }

  fs.mkdirSync(args.out, { recursive: true });
  fs.writeFileSync(path.join(args.out, 'reviews.json'), JSON.stringify(keep, null, 2));
  const template = fs.readFileSync(path.join(__dirname, 'upload-console.js'), 'utf8');
  const filled = template.replace(
    /const REVIEWS = \[[\s\S]*?\n  \];/,
    `const REVIEWS = ${JSON.stringify(keep, null, 2).replace(/\n/g, '\n  ')};`,
  );
  if (filled === template) throw new Error('No encontré "const REVIEWS = [ ... ];" en upload-console.js');
  fs.writeFileSync(path.join(args.out, 'pegar-en-consola.js'), filled);

  console.log(`\n${keep.length} reviews listas, ${all.length - keep.length} saltadas.`);
  console.log(`Abre ${path.join(args.out, 'pegar-en-consola.js')}, cópialo completo y pégalo en la consola de la página con [customer-review-form].`);
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
