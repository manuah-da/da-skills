// Manual check of the WebP converter page in real Chrome (VS Code webviews are Chromium).
// Usage: PLAYWRIGHT=<path to playwright-core> SHARP=<path to sharp> node test/optimize.live.js
const assert = require('node:assert/strict');
const { converterHtml } = require('../src/optimize');
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright-core');
const sharp = require(process.env.SHARP || 'sharp');

setTimeout(() => { console.error('timeout'); process.exit(1); }, 60000).unref();
(async () => {
  const png = await sharp({ create: { width: 3000, height: 1500, channels: 4, background: { r: 235, g: 33, b: 40, alpha: 0.5 } } }).png().toBuffer();
  const small = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#123456' } }).jpeg().toBuffer();
  const smallWebp = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#123456' } }).webp().toBuffer();
  const b = await chromium.launch({ executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  const page = await b.newPage();
  const shim = '<script>window.__out = []; window.__fakeVscode = { postMessage: m => window.__out.push(m) };</script>';
  await page.setContent(converterHtml('n1').replace(/<meta http-equiv[^>]*>/, shim));
  const run = msg => page.evaluate(m => new Promise(r => {
    const n = window.__out.length;
    window.postMessage(m, '*');
    const t = setInterval(() => { if (window.__out.length > n) { clearInterval(t); r(window.__out[window.__out.length - 1]); } }, 20);
  }), msg);
  const r1 = await run({ id: 1, name: 'big.png', b64: png.toString('base64'), mime: 'image/png', maxWidth: 1920, quality: 0.82 });
  assert.equal(r1.ok, true, r1.error);
  const meta1 = await sharp(Buffer.from(r1.b64, 'base64')).metadata();
  assert.deepEqual([meta1.format, meta1.width, meta1.height, meta1.hasAlpha], ['webp', 1920, 960, true]);
  const r2 = await run({ id: 2, name: 'small.jpg', b64: small.toString('base64'), mime: 'image/jpeg', maxWidth: 1920, quality: 0.82 });
  const meta2 = await sharp(Buffer.from(r2.b64, 'base64')).metadata();
  assert.deepEqual([meta2.format, meta2.width], ['webp', 800]);
  const r3 = await run({ id: 3, name: 'ok.webp', b64: smallWebp.toString('base64'), mime: 'image/webp', maxWidth: 1920, quality: 0.82, keepIfSmall: true });
  assert.equal(r3.skipped, true);
  const r4 = await run({ id: 4, name: 'bad.png', b64: 'AAAA', mime: 'image/png', maxWidth: 1920, quality: 0.82 });
  assert.equal(r4.ok, false);
  console.log(`png ${png.length} B -> webp ${Buffer.from(r1.b64, 'base64').length} B; all converter checks passed`);
  await b.close();
})().catch(e => { console.error(e); process.exitCode = 1; });
