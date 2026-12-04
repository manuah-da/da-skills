// planLatest: newest version wins across stg/prd, local edits are respected, links are rewritten.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { SiteRepo, planLatest, swapSiteUrl } = require('../src/core');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wpsync-latest-'));
const mk = (env, site, items) => {
  const repo = new SiteRepo(path.join(tmp, 'Hopf', env));
  repo.init({ site, name: 'Hopf', types: [] });
  const state = { items: {} };
  for (const [rel, id, modified, content] of items) { state.items[rel] = { type: 'page', id, modified }; repo.writeBase(rel, content); repo.writeLocal(rel, content); }
  repo.saveState(state);
  return repo;
};
try {
  const STG = 'https://hopfoutdoorstg.wpenginepowered.com', PRD = 'https://www.hopfoutdoor.com';
  const stg = mk('stg', STG, [
    ['pages/a.html', 1, '2026-11-26T10:00:00', `<a href="${STG}/parts/">new on stg</a>`], // stg newer
    ['pages/b.html', 2, '2026-01-01T00:00:00', 'old b'],                                  // prd newer
    ['pages/c.html', 3, '2026-01-01T00:00:00', 'old c'],                                  // prd newer but local edit
    ['pages/d.html', 4, '2026-05-05T00:00:00', 'same'],                                   // identical
    ['pages/e.html', 5, '2026-02-02T00:00:00', 'e stg'],                                  // tie, different
    ['pages/only-stg.html', 6, '2026-01-01T00:00:00', 'x'],
  ]);
  const prd = mk('prd', PRD, [
    ['pages/a.html', 91, '2026-03-01T00:00:00', 'old a'],
    ['pages/b.html', 92, '2026-11-20T00:00:00', `{"url":"https:\/\/www.hopfoutdoor.com\/x"} new b`],
    ['pages/c.html', 93, '2026-11-20T00:00:00', 'new c'],
    ['pages/d.html', 94, '2026-01-01T00:00:00', 'same'],
    ['pages/e.html', 95, '2026-02-02T00:00:00', 'e prd'],
  ]);
  stg.writeLocal('pages/c.html', 'my local edit');

  const { plan, onlyIn, keptLocal, ties } = planLatest([stg, prd]);
  const sum = plan.map(p => [p.rel, p.toSite === PRD ? 'to prd' : 'to stg', p.content]);
  assert.deepEqual(sum, [
    ['pages/a.html', 'to prd', '<a href="https://www.hopfoutdoor.com/parts/">new on stg</a>'],
    ['pages/b.html', 'to stg', '{"url":"https:\/\/hopfoutdoorstg.wpenginepowered.com\/x"} new b'],
  ]);
  assert.deepEqual(keptLocal.map(k => k.rel), ['pages/c.html']);
  assert.deepEqual(ties, ['pages/e.html']);
  assert.deepEqual(onlyIn.map(o => o.rel), ['pages/only-stg.html']);
  assert.equal(swapSiteUrl('http://a.com/x https://a.com', 'https://a.com', 'https://b.com'), 'https://b.com/x https://b.com');
  console.log('All latest tests passed');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
