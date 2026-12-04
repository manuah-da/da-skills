'use strict';
// Contact Form 7 forms as files, against a fake CF7 REST API (partial updates like the real plugin).
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { WpClient, SiteRepo } = require('../src/core');

const forms = {
  49: { id: 49, slug: 'financing', title: 'Financing', locale: 'en_US', hash: 'ed47af6', properties: {
    form: '<div class="form-wrapper">\n[text* your-name]\n[submit "Send"]\n</div>',
    mail: { subject: 'New lead', sender: 'site <wordpress@x.com>', recipient: 'sales@x.com', body: 'From: [your-name]', additional_headers: '', attachments: '', use_html: false, exclude_blank: false },
    mail_2: { active: false, subject: '', sender: '', recipient: '', body: '', additional_headers: '', attachments: '', use_html: false, exclude_blank: false },
    messages: { mail_sent_ok: 'Thank you.', validation_error: 'Errors.' },
    additional_settings: '',
  } },
  50: { id: 50, slug: 'contact-us', title: 'Contact Us', locale: 'en_US', properties: { form: '[email* your-email]', mail: { subject: 'Hi', recipient: 'a@x.com', body: 'x' }, mail_2: { active: false }, messages: { mail_sent_ok: 'Ok' }, additional_settings: 'skip_mail: on' } },
};
const posts = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (c, d) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
  let body = '';
  req.on('data', c => (body += c)).on('end', () => {
    if (u.pathname === '/wp-json/') return json(200, {});
    if (u.pathname === '/wp-json/contact-form-7/v1/contact-forms' && req.method === 'POST') {
      const b = JSON.parse(body);
      if (b.context !== 'save') return json(200, { id: null, title: b.title }); // dry run, like the real plugin
      const id = 60 + Object.keys(forms).length;
      forms[id] = { id, slug: b.title.toLowerCase().split(' ').join('-'), title: b.title, locale: 'en_US', properties: {
        form: b.form || '', mail: b.mail || { subject: 'default', recipient: '[_site_admin_email]', body: '' }, mail_2: b.mail_2 || { active: false },
        messages: b.messages || { mail_sent_ok: 'Thank you for your message. It has been sent.' }, additional_settings: b.additional_settings || '' } };
      if (/Noid/.test(b.title)) return json(201, { result: 'ok' }); // response without id
      return json(201, { id, title: b.title, config_errors: {} });
    }
    if (u.pathname === '/wp-json/contact-form-7/v1/contact-forms') return json(200, Object.values(forms).map(({ id, slug, title, locale }) => ({ id, slug, title, locale })));
    const m = /^\/wp-json\/contact-form-7\/v1\/contact-forms\/(\d+)$/.exec(u.pathname);
    const f = m && forms[m[1]];
    if (!f) return json(404, { code: 'wpcf7_not_found', message: 'The requested contact form was not found.' });
    const wrap = x => ({ ...x, properties: { ...x.properties, form: { content: x.properties.form, fields: [] }, additional_settings: { content: x.properties.additional_settings, settings: [] } } });
    if (req.method === 'GET') return json(200, wrap(f));
    const b = JSON.parse(body);
    if (b.context !== 'save') return json(200, { id: f.id, config_errors: {} }); // dry run: nothing stored
    delete b.context;
    posts.push(Object.keys(b));
    for (const k of Object.keys(b)) if (k in f.properties) f.properties[k] = b[k]; // partial update
    const errs = /bad@/.test(JSON.stringify(f.properties.mail)) ? { 'mail.recipient': [{ message: 'Invalid mailbox syntax is used.' }] } : {};
    json(200, { id: f.id, title: f.title, config_errors: errs });
  });
});

(async () => {
  await new Promise(r => server.listen(0, r));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wpsync-cf7-'));
  try {
    const client = new WpClient(`http://127.0.0.1:${server.address().port}`, 'u', 'p');
    const repo = new SiteRepo(root);
    repo.init({ site: client.site, types: [{ slug: 'wpcf7_contact_form', name: 'Formularios', restBase: 'forms', ns: 'contact-form-7/v1', kind: 'cf7' }] });
    const r = await repo.pull(client);
    assert.deepEqual(r.added.sort(), [
      'forms/contact-us/form.html', 'forms/contact-us/mail-2.json', 'forms/contact-us/mail.json', 'forms/contact-us/messages.json', 'forms/contact-us/settings.txt',
      'forms/financing/form.html', 'forms/financing/mail-2.json', 'forms/financing/mail.json', 'forms/financing/messages.json', 'forms/financing/settings.txt',
    ]);
    assert.equal(repo.readLocal('forms/financing/form.html'), forms[49].properties.form);
    assert.equal(JSON.parse(repo.readLocal('forms/financing/mail.json')).recipient, 'sales@x.com');
    assert.equal(repo.readLocal('forms/contact-us/settings.txt'), 'skip_mail: on');
    assert.equal(repo.entryOf('forms/financing/form.html').hash, 'ed47af6');

    // edit the form markup -> only "form" is sent
    repo.writeLocal('forms/financing/form.html', '<div class="form-wrapper">\n[text* your-name]\n[tel* your-phone]\n[submit "Send"]\n</div>');
    let p = await repo.pushOne(client, 'forms/financing/form.html');
    assert.equal(p.result, 'pushed');
    assert.deepEqual(posts.at(-1), ['form']);
    assert.ok(forms[49].properties.form.includes('[tel* your-phone]'));
    assert.equal(forms[49].properties.mail.recipient, 'sales@x.com'); // untouched
    assert.deepEqual(repo.status(), []);

    // edit mail recipient -> config warning is reported
    const mail = JSON.parse(repo.readLocal('forms/financing/mail.json'));
    mail.recipient = 'bad@';
    repo.writeLocal('forms/financing/mail.json', JSON.stringify(mail, null, 2));
    p = await repo.pushOne(client, 'forms/financing/mail.json');
    assert.equal(p.result, 'pushed');
    assert.deepEqual(posts.at(-1), ['mail']);
    assert.match(p.warnings[0], /Invalid mailbox/);

    // invalid JSON never reaches the site
    const before = posts.length;
    repo.writeLocal('forms/financing/messages.json', '{ "mail_sent_ok": ');
    await assert.rejects(repo.pushOne(client, 'forms/financing/messages.json'), /JSON \(messages\) no es válido/);
    assert.equal(posts.length, before);
    repo.discard('forms/financing/messages.json');

    // conflict: edited in wp-admin meanwhile
    forms[50].properties.form = '[email* your-email]\n[textarea your-message]';
    repo.writeLocal('forms/contact-us/form.html', '[email* your-email]\n[text your-name]');
    assert.equal((await repo.pushOne(client, 'forms/contact-us/form.html')).result, 'conflict');
    repo.discard('forms/contact-us/form.html');
    await repo.pull(client);
    assert.equal(repo.readLocal('forms/contact-us/form.html'), '[email* your-email]\n[textarea your-message]');
    // a file broken by an older version is never sent
    repo.writeLocal('forms/financing/form.html', '[object Object]');
    await assert.rejects(repo.pushOne(client, 'forms/financing/form.html'), /object Object/);
    repo.discard('forms/financing/form.html');

    // create a new form from a folder: form.html + optional mail.json
    repo.writeLocal('forms/test-form/form.html', '<div class="form-wrapper">[text* first-name][email* your-email][submit "Send"]</div>');
    repo.writeLocal('forms/test-form/mail.json', JSON.stringify({ subject: 'Test', recipient: 'me@x.com', body: '[first-name]' }));
    assert.deepEqual(repo.status().map(c => [c.rel, c.kind]), [['forms/test-form/form.html', 'added']]);
    p = await repo.pushOne(client, 'forms/test-form/form.html');
    assert.equal(p.result, 'created');
    const nf = Object.values(forms).find(x => x.title === 'Test Form');
    assert.ok(nf.properties.form.includes('first-name'));
    assert.equal(nf.properties.mail.recipient, 'me@x.com');
    assert.equal(p.entry.formId, nf.id);
    assert.equal(repo.readLocal('forms/test-form/messages.json') !== null, true);
    assert.deepEqual(repo.status(), []);
    repo.writeLocal('forms/test-form/settings.txt', 'demo_mode: on');
    assert.equal((await repo.pushOne(client, 'forms/test-form/settings.txt')).result, 'pushed');
    assert.equal(nf.properties.additional_settings, 'demo_mode: on');
    // create response without id -> found by title
    repo.writeLocal('forms/noid-form/form.html', '[text a]');
    p = await repo.pushOne(client, 'forms/noid-form/form.html');
    assert.equal(p.result, 'created');
    assert.equal(p.entry.formId, Object.values(forms).find(x => x.title === 'Noid Form').id);
    // a form with the same title already exists (earlier attempt) -> linked, local markup sent, no duplicate
    const count = Object.keys(forms).length;
    fs.rmSync(repo.abs('forms/test-form'), { recursive: true, force: true });
    const st = repo.loadState(); for (const k of Object.keys(st.items)) if (k.startsWith('forms/test-form/')) delete st.items[k]; repo.saveState(st);
    repo.writeLocal('forms/test-form/form.html', '[text changed-again]');
    p = await repo.pushOne(client, 'forms/test-form/form.html');
    assert.equal(p.result, 'created');
    assert.equal(Object.keys(forms).length, count);
    assert.equal(nf.properties.form, '[text changed-again]');
    assert.deepEqual(repo.status(), []);
    console.log('All CF7 tests passed');
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; server.close(); });
