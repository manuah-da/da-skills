'use strict';
// Media rules before uploading: images -> WebP (max width), videos capped by size.
// The conversion runs in a VS Code webview (Chromium canvas), so no native libraries are needed.
const path = require('node:path');

const MAX_WIDTH = 1920;
const WEBP_QUALITY = 0.82;
const MAX_VIDEO_BYTES = 10 * 1024 * 1024;
const CONVERTIBLE = new Set(['.png', '.jpg', '.jpeg', '.bmp', '.webp']); // gif (may be animated), svg, ico, avif stay as they are
const VIDEO = new Set(['.mp4', '.webm', '.mov', '.m4v']);

const mb = n => `${(n / 1024 / 1024).toFixed(1)} MB`;

// Drop folder for files to upload: <site>/<env>/media/ or, shared by stg and prd, <Site>/media/.
const MEDIA_DIR = 'media';
// Files in there are temporary: once they're in WordPress they go to the Recycle Bin, so media/ doesn't pile up.
// Anything elsewhere (pages, forms/<slug>/settings.txt, Downloads...) is never deleted.
function inMediaFolder(file, siteRoot) {
  const f = path.resolve(file).toLowerCase();
  return [path.join(siteRoot, MEDIA_DIR), path.join(path.dirname(siteRoot), MEDIA_DIR)]
    .some(dir => f.startsWith(path.resolve(dir).toLowerCase() + path.sep));
}

// Subir medios only takes what sits in the site's media/ folder (or the one shared by stg and prd);
// anything else (Downloads, a post's assets/, pages…) is left out. files: [{ file, size }].
function splitMediaFolder(files, siteRoot) {
  const inside = [], outside = [];
  for (const f of files) (inMediaFolder(f.file, siteRoot) ? inside : outside).push(f);
  return { inside, outside };
}

// files: [{ file, size }] -> { convert: [file], upload: [file], blocked: [{ file, reason }] }
function planMedia(files) {
  const convert = [], upload = [], blocked = [];
  for (const { file, size } of files) {
    const ext = path.extname(file).toLowerCase();
    if (VIDEO.has(ext) && size > MAX_VIDEO_BYTES) blocked.push({ file, reason: `video de ${mb(size)} (máximo ${mb(MAX_VIDEO_BYTES)})` });
    else if (CONVERTIBLE.has(ext)) convert.push(file);
    else upload.push(file);
  }
  return { convert, upload, blocked };
}

// hero.png -> hero.webp; a .webp (any case) stays where it is.
const webpName = file => path.extname(file).toLowerCase() === '.webp' ? file : path.join(path.dirname(file), path.basename(file, path.extname(file)) + '.webp');

// Where each converted image is written, never on top of another file: hero.png -> hero.webp,
// or hero-1.webp if hero.webp already exists (exists(file)) or another image of the batch takes that name.
function webpTargets(files, exists) {
  const key = f => path.resolve(f).toLowerCase(); // Windows: Hero.webp and hero.webp are the same file
  const taken = new Set(files.map(key));
  const targets = new Map();
  for (const file of files) {
    let out = webpName(file);
    if (out !== file) {
      const base = path.join(path.dirname(file), path.basename(file, path.extname(file)));
      for (let n = 1; taken.has(key(out)) || exists(out); n++) out = `${base}-${n}.webp`;
    }
    taken.add(key(out));
    targets.set(file, out);
  }
  return targets;
}

// Page that converts one image per message: { id, b64, mime, maxWidth, quality, keepIfSmall }
//  -> { id, ok, b64, width, height, outWidth, outHeight, skipped } | { id, ok:false, error }
function converterHtml(nonce) {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src data: blob:;">
<style>body{font:14px system-ui,sans-serif;padding:24px;color:#0f172a;background:#fff}#log{white-space:pre-line;margin-top:12px;color:#334155}</style>
</head><body><h3>WP Sync · optimizando imágenes…</h3><div id="log"></div>
<script nonce="${nonce}">
const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : window.__fakeVscode;
const log = document.getElementById('log');
async function convert(m) {
  const blob = await (await fetch('data:' + m.mime + ';base64,' + m.b64)).blob();
  const bmp = await createImageBitmap(blob);
  const width = bmp.width, height = bmp.height;
  const scale = Math.min(1, m.maxWidth / width);
  if (m.keepIfSmall && scale === 1) return { width, height, outWidth: width, outHeight: height, skipped: true };
  const outWidth = Math.round(width * scale), outHeight = Math.round(height * scale);
  const canvas = new OffscreenCanvas(outWidth, outHeight);
  const g = canvas.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, outWidth, outHeight);
  const out = await canvas.convertToBlob({ type: 'image/webp', quality: m.quality });
  if (out.type !== 'image/webp') throw new Error('este VS Code no puede generar WebP');
  const b64 = await new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = bad; r.readAsDataURL(out); });
  return { b64, width, height, outWidth, outHeight };
}
window.addEventListener('message', async e => {
  const m = e.data;
  if (!m || m.id == null) return;
  try {
    const r = await convert(m);
    log.textContent += m.name + ': ' + r.width + 'x' + r.height + (r.skipped ? ' (sin cambios)' : ' → ' + r.outWidth + 'x' + r.outHeight + ' WebP') + '\\n';
    vscode.postMessage({ id: m.id, ok: true, ...r });
  } catch (err) {
    log.textContent += m.name + ': error ' + (err && err.message || err) + '\\n';
    vscode.postMessage({ id: m.id, ok: false, error: String(err && err.message || err) });
  }
});
vscode.postMessage({ ready: true });
</script></body></html>`;
}

module.exports = { planMedia, webpName, webpTargets, inMediaFolder, splitMediaFolder, MEDIA_DIR, converterHtml, MAX_WIDTH, WEBP_QUALITY, MAX_VIDEO_BYTES, CONVERTIBLE, mb };
