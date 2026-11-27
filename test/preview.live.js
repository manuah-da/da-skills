'use strict';
// Manual/live check: previews a local page inside a real site theme and screenshots it (read-only).
//   node test/preview.live.js <site> <file.html> <templatePath> <outPrefix>
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(path.join(process.env.PW_DIR || '.', 'node_modules', 'playwright-core'));
const { createPreviewServer, renderLocal, findContentBox } = require('../src/preview');

const [site, file, tpl, out] = process.argv.slice(2);
(async () => {
  // unit checks of the helpers
  const r = renderLocal('<!-- wp:group --><div class="wp-block-group x"><div class="wp-block-columns"><div class="wp-block-column"><p>a</p></div></div></div><!-- /wp:group --><!-- wp:shortcode -->\n[inventory_showroom industry="marine"]\n<!-- /wp:shortcode -->', { template: 'wp-block-group__inner-container wp-container-core-columns-is-layout-abc1' });
  if (!r.includes('<div class="wp-block-group x"><div class="wp-block-group__inner-container')) throw new Error('inner container');
  if (!r.includes('wp-block-columns is-layout-flex wp-container-core-columns-is-layout-abc1')) throw new Error('columns classes');
  if (!r.includes('wp-block-column is-layout-flow')) throw new Error('column classes');
  if (!r.includes('Aquí va el shortcode') || !r.includes('[inventory_showroom industry="marine"]')) throw new Error('shortcode');
  const sample = '<div><div class="entry clr" itemprop="text"><div>x</div></div></div>';
  const box = findContentBox(sample);
  if (sample.slice(box.innerStart, box.innerEnd) !== '<div>x</div>') throw new Error('box');

  let current = fs.readFileSync(file, 'utf8');
  const server = createPreviewServer({ site, getText: async () => current, templateFor: async () => tpl, mediaRootFor: async () => path.dirname(file) });
  const origin = await server.listen();
  const b = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  const p = await b.newPage({ viewport: { width: 1500, height: 1000 } });
  await p.goto(server.urlFor(file), { waitUntil: 'load', timeout: 120000 });
  const frame = p.frames().find(f => f.url().includes('/__wpsync/page'));
  await frame.waitForLoadState('load');
  await p.waitForTimeout(2500);
  const info = await frame.evaluate(() => ({
    title: document.querySelector('h1') && document.querySelector('h1').innerText,
    css: [...document.styleSheets].length,
    brokenImgs: [...document.images].filter(i => i.complete && !i.naturalWidth).map(i => i.src).slice(0, 5),
    placeholders: document.querySelectorAll('.wpsync-shortcode').length,
    header: !!document.querySelector('#site-header, header'),
    footer: !!document.querySelector('footer#footer, footer'),
    fontsOk: document.fonts.status,
  }));
  console.log(origin, JSON.stringify(info));
  await p.screenshot({ path: `${out}-desktop.png` });

  // live reload: change the text, notify, and check the iframe picks it up
  current = current.replace(/<h1([^>]*)>[^<]*<\/h1>/, '<h1$1>Changed Live</h1>');
  server.notify(file);
  await p.waitForTimeout(4000);
  const f2 = p.frames().find(f => f.url().includes('/__wpsync/page'));
  console.log('after reload h1:', await f2.evaluate(() => document.querySelector('h1') && document.querySelector('h1').innerText));

  await p.click('button[data-w="390"]');
  await p.waitForTimeout(1500);
  await p.screenshot({ path: `${out}-mobile.png` });
  await b.close();
  server.close();
})().catch(e => { console.error(e); process.exitCode = 1; });
