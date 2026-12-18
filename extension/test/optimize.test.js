// Media rules: which files are converted, uploaded as they are, or blocked.
const assert = require('node:assert/strict');
const path = require('node:path');
const { planMedia, webpName, webpTargets, inMediaFolder, splitMediaFolder, MAX_VIDEO_BYTES } = require('../src/optimize');
const { isMediaFile } = require('../src/core');

const MB = 1024 * 1024;
const p = planMedia([
  { file: 'media/hero.png', size: 3 * MB },
  { file: 'media/photo.JPG', size: 2 * MB },
  { file: 'media/already.webp', size: MB },
  { file: 'media/anim.gif', size: MB },
  { file: 'media/logo.svg', size: 1000 },
  { file: 'media/brochure.pdf', size: 20 * MB },
  { file: 'media/promo.mp4', size: 9 * MB },
  { file: 'media/huge.mp4', size: MAX_VIDEO_BYTES + 1 },
  { file: 'media/clip.mov', size: 50 * MB },
]);
assert.deepEqual(p.convert, ['media/hero.png', 'media/photo.JPG', 'media/already.webp']);
assert.deepEqual(p.upload, ['media/anim.gif', 'media/logo.svg', 'media/brochure.pdf', 'media/promo.mp4']);
assert.deepEqual(p.blocked.map(b => b.file), ['media/huge.mp4', 'media/clip.mov']);
assert.match(p.blocked[1].reason, /50\.0 MB.*10\.0 MB/);
assert.equal(webpName(path.join('media', 'hero.png')), path.join('media', 'hero.webp'));
assert.equal(webpName(path.join('media', 'photo.WEBP')), path.join('media', 'photo.WEBP'), 'a WebP stays in place');

// Converted images never land on top of another file.
const m = f => path.join('media', f);
const onDisk = new Set([m('logo.webp'), m('banner.webp'), m('banner-1.webp')].map(f => f.toLowerCase()));
const t = webpTargets([m('hero.png'), m('hero.jpg'), m('logo.png'), m('Banner.PNG'), m('wide.webp'), m('wide.png')], f => onDisk.has(f.toLowerCase()));
assert.equal(t.get(m('hero.png')), m('hero.webp'));
assert.equal(t.get(m('hero.jpg')), m('hero-1.webp'), 'hero.webp already taken by hero.png');
assert.equal(t.get(m('logo.png')), m('logo-1.webp'), 'logo.webp already exists in the folder');
assert.equal(t.get(m('Banner.PNG')), m('Banner-2.webp'), 'banner.webp and banner-1.webp exist (any case)');
assert.equal(t.get(m('wide.webp')), m('wide.webp'), 'a WebP is resized in place');
assert.equal(t.get(m('wide.png')), m('wide-1.webp'), 'wide.webp is part of the batch');
// Only files in the site's media/ folder (or the shared <Site>/media/) are deleted after uploading.
const site = path.resolve('Water Werks', 'stg');
assert.ok(inMediaFolder(path.join(site, 'media', 'hero.webp'), site));
assert.ok(inMediaFolder(path.join(site, 'MEDIA', 'promo', 'clip.mp4'), site), 'any case, subfolders too');
assert.ok(inMediaFolder(path.resolve('Water Werks', 'media', 'logo.svg'), site), 'shared by stg and prd');
assert.ok(!inMediaFolder(path.join(site, 'media'), site), 'the media folder itself stays');
assert.ok(!inMediaFolder(path.join(site, 'forms', 'contacto', 'settings.txt'), site), 'site files are never deleted');
assert.ok(!inMediaFolder(path.join(site, 'pages', 'media.html'), site));
assert.ok(!inMediaFolder(path.join(site, 'media-old', 'a.png'), site));
assert.ok(!inMediaFolder(path.resolve('Downloads', 'media', 'a.png'), site), "another site's or anyone else's media folder");

// Subir medios only takes what is in media/: a post's assets/, pages or Downloads are left out
{
  const files = ['media/hero.png', 'media/promo/clip.mp4', 'posts/spring/assets/featured.jpg', 'pages/logo.png'].map(r => ({ file: path.join(site, ...r.split('/')), size: 1 }));
  files.push({ file: path.resolve('Downloads', 'flyer.pdf'), size: 1 });
  const { inside, outside } = splitMediaFolder(files, site);
  assert.deepEqual(inside.map(f => path.basename(f.file)), ['hero.png', 'clip.mp4']);
  assert.deepEqual(outside.map(f => path.basename(f.file)), ['featured.jpg', 'logo.png', 'flyer.pdf']);
}

for (const f of ['a.pdf','a.docx', 'a.xlsx', 'a.pptx', 'a.csv', 'a.zip', 'a.mov']) assert.ok(isMediaFile(f), f);
assert.ok(!isMediaFile('a.exe'));
console.log('All optimize tests passed');
