'use strict';
// WordPress <-> local folder sync, no VS Code dependency (so it can be tested with plain Node).
//
// Layout of a site folder:
//   <root>/pages/about-us.html, <root>/pages/parts/child.html, <root>/posts/..., <root>/templates/...
//   <root>/.wpsync/config.json   { site, types: [...] }            (no credentials)
//   <root>/.wpsync/state.json    { items: { "pages/x.html": { type, id, modified, ... } } }
//   <root>/.wpsync/base/...      copy of each file as it was on the site at the last pull/push
const fs = require('node:fs');
const path = require('node:path');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// REST calls identify honestly: some Cloudflare setups block a "Chrome" UA that isn't a real browser (403).
const API_UA = 'WP-Sync/1.0 (WordPress REST client)';
const RATE_LIMIT_MSG = 'El sitio está limitando las peticiones (HTTP 429 Too Many Requests). Espera unos minutos y vuelve a intentar.';
const RATE_LIMIT_RETRIES = 2;
// Retry-After (seconds) if the server sends it, else 5s then 10s; never more than 15s per wait.
const retryDelay = (res, attempt) => {
  const header = res.headers.get('retry-after');
  const after = header === null ? NaN : Number(header);
  const secs = Number.isFinite(after) && after >= 0 ? after : 5 * (attempt + 1);
  return Math.min(secs, 15) * 1000;
};
const META_DIR = '.wpsync';
const EXCLUDED_TYPES = new Set(['attachment', 'nav_menu_item', 'wp_global_styles', 'wp_font_family', 'wp_font_face']);
const TEMPLATE_TYPES = new Set(['wp_template', 'wp_template_part']);
const DEFAULT_TYPES = ['page', 'post', 'wp_block', 'wp_template', 'wp_template_part', 'widget', 'nav_menu', 'wpcf7_contact_form', 'custom_css'];
// Pseudo-types that are not post types.
const WIDGETS_TYPE = { slug: 'widget', name: 'Widgets', restBase: 'widgets', ns: 'wp/v2', hierarchical: false, kind: 'widgets' };
const CF7_TYPE = { slug: 'wpcf7_contact_form', name: 'Formularios (Contact Form 7)', restBase: 'forms', ns: 'contact-form-7/v1', hierarchical: false, kind: 'cf7' };
// Each form = one folder; each property = one file.
const CF7_PARTS = [
  ['form', 'form.html', 'text'],
  ['mail', 'mail.json', 'json'],
  ['mail_2', 'mail-2.json', 'json'],
  ['messages', 'messages.json', 'json'],
  ['additional_settings', 'settings.txt', 'text'],
];
const MENUS_TYPE = { slug: 'nav_menu', name: 'Menús (Apariencia → Menús)', restBase: 'menus', ns: 'wp/v2', hierarchical: false, kind: 'menus' };
const LOCAL_ONLY_MSG = 'Los cambios en el CSS adicional son solo locales. Para actualizar el sitio hazlo desde Appearance > Customize > Additional CSS.';
const CSS_TYPE = { slug: 'custom_css', name: 'CSS adicional (cambios solo locales)', restBase: 'css', ns: '', hierarchical: false, kind: 'customcss' };
const STATUSES = 'publish,future,draft,pending,private';
const FIELDS = 'id,slug,status,parent,title,modified,modified_gmt,content,link,type';
// Posts live in folders: posts/<slug>/index.html (content) + posts/<slug>/post.json (title, date, categories…).
const POST_FIELDS = FIELDS + ',date,excerpt,categories,featured_media';
const POST_META = 'post.json';
const POST_STATUSES = ['draft', 'publish', 'pending', 'private', 'future'];
const isPostType = type => !!type && type.slug === 'post' && !type.kind;
// Local images of a post folder (assets/foo.webp), as written in index.html or post.json.
const ASSET_REF = /^(?:\.\/)?assets\/[^"'\s?#]+$/i;

const MIME = {
  '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.bmp': 'image/bmp',
  // documents (types WordPress accepts by default)
  '.pdf': 'application/pdf', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.csv': 'text/csv', '.txt': 'text/plain', '.zip': 'application/zip',
};
const isMediaFile = f => !!MIME[path.extname(f).toLowerCase()];
// Same rules WordPress uses for an attachment slug from a file name (close enough for lookups).
const mediaSlug = f => path.basename(f, path.extname(f)).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
const altFromName = f => path.basename(f, path.extname(f)).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();

const norm = s => String(s ?? '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
// Content comparison that ignores the "_ayuda" header of menu files (so updating the help text is never a change).
function cmp(s) {
  const t = norm(s);
  if (!/^\{\s*"_ayuda"/.test(t)) return t;
  try { const o = JSON.parse(t); delete o._ayuda; return JSON.stringify(o); } catch { return t; }
}
const same = (a, b) => cmp(a) === cmp(b);


function normalizeSite(url) {
  let s = String(url || '').trim();
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  const u = new URL(s);
  return (u.origin + u.pathname).replace(/\/+$/, '').replace(/\/wp-admin.*$/, '').replace(/\/wp-json.*$/, '');
}

function folderNameForSite(site) {
  const labels = new URL(site).hostname.split('.').filter(l => l !== 'www');
  return 'wp-' + (labels[0] || 'site').replace(/[^\w-]/g, '-');
}

// Hosting/temporary domains: a site living on one of these has no real domain yet -> staging.
const HOSTING_DOMAINS = ['wpenginepowered.com', 'wpengine.com', 'kinsta.cloud', 'kinsta.com', 'flywheelsites.com', 'flywheelstaging.com', 'pantheonsite.io', 'wpcomstaging.com', 'cloudwaysapps.com', 'myftpupload.com', 'instawp.xyz', 'localwp.com'];

// 'Stg' for hosting domains, localhost and stg/staging/dev hostnames; 'Prd' for a real domain (tudominio.com).
function envOf(site) {
  const h = new URL(site).hostname.toLowerCase();
  if (HOSTING_DOMAINS.some(d => h === d || h.endsWith('.' + d))) return 'Stg';
  if (h === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(h) || /\.(local|test|localhost)$/.test(h)) return 'Stg';
  if (/(^|[.-])(stg|staging|dev|develop|test)([.-]|$)/.test(h) || /(stg|staging)$/.test(h.split('.')[0])) return 'Stg';
  return 'Prd';
}

// "trailerbossstg.wpenginepowered.com" and "www.trailerboss.com" -> "trailerboss" (same site, other env).
function hostBase(site) {
  const first = new URL(site).hostname.toLowerCase().split('.').filter(l => l !== 'www')[0] || 'site';
  return first.replace(/[-_]?(stg|staging|dev|develop|test|prd|prod|production|live)$/, '').replace(/^(stg|staging|dev|test)[-_]/, '') || first;
}

// Same site with or without "www.": trailerboss.com == www.trailerboss.com, but not evil.com.
const sameSite = (a, b) => String(a).toLowerCase().replace(/^www\./, '') === String(b).toLowerCase().replace(/^www\./, '');

// Same folder whatever the spacing/case: "Trailer Boss" == "trailerboss" == "trailer-boss".
const folderKey = name => String(name).toLowerCase().replace(/[^a-z0-9]/g, '');

// Folder for a site: "<Site Name>/prd" or "<Site Name>/stg".
function siteFolder(name, site) {
  let base = decodeEntities(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim();
  if (!base || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base)) base = hostBase(site);
  return [base, envOf(site).toLowerCase()];
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .trim();
}

// "Hopf Outdoor Power › Stg" (name/env can be overridden in .wpsync/config.json).
const siteLabel = cfg => `${cfg.name || new URL(cfg.site).host} › ${cfg.env || envOf(cfg.site)}`;

const isCreatable = type => !type.kind && !TEMPLATE_TYPES.has(type.slug) && type.slug !== 'wp_navigation';
const titleOf = item => (item.title && typeof item.title === 'object' ? (item.title.raw ?? item.title.rendered) : item.title) || '';

class WpError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}

class WpClient {
  constructor(site, user, password) {
    this.site = normalizeSite(site);
    this.auth = 'Basic ' + Buffer.from(`${user}:${String(password).replace(/\s+/g, '')}`).toString('base64');
    this.restMode = null; // 'pretty' (/wp-json/) or 'query' (?rest_route=)
    this.ua = API_UA;
    this.hasCreds = !!user;
  }

  url(route, query) {
    const qs = new URLSearchParams(query || {}).toString();
    if (this.restMode === 'query') return `${this.site}/?rest_route=/${route}${qs ? '&' + qs : ''}`;
    return `${this.site}/wp-json/${route}${qs ? '?' + qs : ''}`;
  }

  async detect() {
    if (this.restMode) return;
    const start = new URL(this.site);
    let rateLimited = false;
    let foreign = null;
    probe: for (const ua of [API_UA, UA]) for (const mode of ['pretty', 'query']) {
      this.restMode = mode;
      this.ua = ua;
      try {
        // Credentials go along: some sites hide every route from guests (404 rest_no_route).
        // fetch itself drops them if the request is redirected to another origin.
        const r = await fetch(this.url(''), { headers: { 'User-Agent': ua, Accept: 'application/json', Authorization: this.auth }, signal: AbortSignal.timeout(20000) });
        if (r.status === 429) rateLimited = true;
        if (!(r.headers.get('content-type') || '').includes('json')) continue;
        const end = new URL(r.url);
        if (end.host !== start.host) {
          // Only the same site with or without "www." (trailerboss.com -> www.trailerboss.com):
          // the password must never follow a redirect to another domain.
          if (!sameSite(end.hostname, start.hostname)) { foreign = end.host; break probe; }
          // Talk to that host directly, otherwise the Authorization header is dropped on the redirect.
          this.site = normalizeSite(`${start.protocol}//${end.host}${start.pathname}`);
        }
        return; // any JSON answer means WordPress REST is there (even 401/404 for hidden routes)
      } catch { /* try the next mode */ }
    }
    this.restMode = null;
    this.ua = API_UA;
    if (foreign) throw new WpError(`${this.site} redirige a otro dominio (${foreign}). Por seguridad no se envía la contraseña ahí: si ese es el sitio correcto, conéctate directamente a ${foreign}.`, 0, 'foreign_redirect');
    if (rateLimited) throw new WpError(RATE_LIMIT_MSG, 429, 'rate_limited');
    throw new WpError(`No se encontró la API REST de WordPress en ${this.site}`);
  }

  // `body` is sent as JSON; `raw` (Buffer) is sent as-is with `headers` (used for media uploads).
  async request(route, { method = 'GET', query, body, raw, headers: extra } = {}) {
    await this.detect();
    const headers = { Authorization: this.auth, 'User-Agent': this.ua, Accept: 'application/json', ...(extra || {}) };
    if (body) headers['Content-Type'] = 'application/json';
    let res;
    for (let attempt = 0; ; attempt++) {
      res = await fetch(this.url(route, query), { method, headers, body: raw || (body ? JSON.stringify(body) : undefined) });
      if (res.status !== 429) break;
      if (attempt >= RATE_LIMIT_RETRIES) throw new WpError(`${method} ${route}: ${RATE_LIMIT_MSG}`, 429, 'rate_limited');
      await res.arrayBuffer().catch(() => {});
      await new Promise(r => setTimeout(r, retryDelay(res, attempt)));
    }
    const text = (await res.text()).replace(/^﻿/, '');
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (!res.ok) {
      const msg = (data && data.message) || text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || res.statusText;
      throw new WpError(`${method} ${route}: HTTP ${res.status} ${msg}`, res.status, data && data.code);
    }
    if (data === null && text) throw new WpError(`${method} ${route}: la respuesta no es JSON`, res.status);
    return { data, headers: res.headers };
  }

  // Site info: { name, description, url, home }. Credentials go along when we have them
  // (some sites hide even the REST index from guests).
  async siteInfo() {
    await this.detect();
    const headers = { 'User-Agent': this.ua, Accept: 'application/json' };
    if (this.hasCreds) headers.Authorization = this.auth;
    const r = await fetch(this.url('', { _fields: 'name,description,url,home' }), { headers, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return {};
    try { return JSON.parse((await r.text()).replace(/^﻿/, '')); } catch { return {}; }
  }

  async me() {
    return (await this.request('wp/v2/users/me', { query: { context: 'edit', _fields: 'id,name,roles' } })).data;
  }

  async listTypes() {
    const { data } = await this.request('wp/v2/types', { query: { context: 'edit' } });
    return Object.values(data)
      .filter(t => t.rest_base && !EXCLUDED_TYPES.has(t.slug))
      .map(t => ({ slug: t.slug, name: t.name, restBase: t.rest_base, ns: t.rest_namespace || 'wp/v2', hierarchical: !!t.hierarchical }))
      .concat([WIDGETS_TYPE, MENUS_TYPE, CF7_TYPE, CSS_TYPE]);
  }

  // ---- widgets (editable) ----
  // Block widgets -> widgets/<area>/<id>.html (their block markup); classic widgets -> .json (their settings).
  // Widgets whose settings WordPress does not expose over REST are skipped.
  widgetItem(w) {
    const raw = w && w.instance && w.instance.raw;
    if (!raw || typeof raw !== 'object') return null;
    const isBlock = w.id_base === 'block' && typeof raw.content === 'string';
    const format = isBlock ? 'html' : 'json';
    return {
      id: w.id, slug: w.id, status: null, title: w.id_base,
      content: { raw: isBlock ? raw.content : JSON.stringify(raw, null, 2) + '\n' },
      _rel: `widgets/${safeSegment(w.sidebar) || 'sin-area'}/${safeSegment(w.id)}.${format}`,
      _entry: { sidebar: w.sidebar, idBase: w.id_base, format },
    };
  }

  async listWidgets() {
    const { data } = await this.request('wp/v2/widgets', { query: { context: 'edit', per_page: 100 } });
    return data.map(w => this.widgetItem(w)).filter(Boolean);
  }

  async saveWidget(entry, text) {
    let raw;
    if (entry.format === 'html') raw = { content: text };
    else {
      try { raw = JSON.parse(text); } catch (e) { throw new WpError(`El JSON del widget no es válido: ${e.message}`); }
    }
    const { data } = await this.request(`wp/v2/widgets/${entry.id}`, { method: 'POST', body: { instance: { raw } } });
    const item = this.widgetItem(data);
    if (!item) throw new WpError('WordPress no devolvió el widget guardado');
    return item;
  }

  // ---- Contact Form 7 forms, editable ----
  async getForm(id) {
    return (await this.request(`contact-form-7/v1/contact-forms/${id}`)).data;
  }

  formParts(f) {
    const props = f.properties || {};
    const folder = `forms/${safeSegment(f.slug) || 'form-' + f.id}`;
    // The REST API wraps "form" and "additional_settings" as { content, fields|settings }.
    const textOf = v => (v && typeof v === 'object' ? String(v.content ?? '') : String(v ?? ''));
    return CF7_PARTS.filter(([key]) => props[key] !== undefined).map(([key, file, format]) => ({
      id: `${f.id}:${key}`, slug: f.slug, status: null, title: f.title,
      content: { raw: format === 'json' ? JSON.stringify(props[key], null, 2) + '\n' : textOf(props[key]) },
      _rel: `${folder}/${file}`,
      _entry: { formId: f.id, part: key, format, hash: f.hash || null },
    }));
  }

  async listForms() {
    const out = [];
    for (let offset = 0; ; offset += 100) {
      const { data } = await this.request('contact-form-7/v1/contact-forms', { query: { per_page: 100, offset } });
      for (const f of data) out.push(...this.formParts(await this.getForm(f.id)));
      if (data.length < 100) break;
    }
    return out;
  }

  // Updates only the edited property of the form (CF7 keeps the others as they are).
  async saveFormPart(entry, text) {
    const value = formValue(entry.part, entry.format, text);
    const partOf = async () => this.formParts(await this.getForm(entry.formId)).find(i => i._entry.part === entry.part);
    const before = await partOf();
    // context "save": without it CF7 only validates (dry run) and stores nothing.
    const { data } = await this.request(`contact-form-7/v1/contact-forms/${entry.formId}`, { method: 'POST', body: { context: 'save', [entry.part]: value } });
    const errors = data && data.config_errors && Object.keys(data.config_errors).length ? data.config_errors : null;
    const item = await partOf();
    if (!item) throw new WpError('Contact Form 7 no devolvió el formulario guardado');
    const sent = entry.format === 'json' ? JSON.stringify(value, null, 2) + '\n' : text;
    if (before && same(item.content.raw, before.content.raw) && !same(sent, before.content.raw)) {
      throw new WpError(`Contact Form 7 respondió pero no guardó el cambio (${entry.part}). No se marcó como subido.`);
    }
    if (errors) item._warnings = cf7Warnings(errors);
    return item;
  }

  // Creates a new form from forms/<folder>/form.html (+ any sibling part files). Returns all its parts.
  async createForm(title, files) {
    const body = { context: 'save', title };
    for (const [key, file, format] of CF7_PARTS) if (files[file] != null) body[key] = formValue(key, format, files[file]);
    // A form with this title already there (e.g. an earlier attempt that did create it): link to it instead of duplicating.
    const before = await this.formSummaries();
    const existing = before.filter(f => f.title === title);
    if (existing.length) {
      const id = Math.max(...existing.map(f => f.id));
      return { id, parts: this.formParts(await this.getForm(id)), warnings: [], linked: true };
    }
    const { data } = await this.request('contact-form-7/v1/contact-forms', { method: 'POST', body });
    let id = data && (data.id || (data.contact_form && data.contact_form.id));
    if (!id) {
      const known = new Set(before.map(f => f.id));
      const fresh = (await this.formSummaries()).filter(f => !known.has(f.id) && f.title === title);
      id = fresh.length ? Math.max(...fresh.map(f => f.id)) : null;
    }
    if (!id) throw new WpError(`Contact Form 7 no devolvió el formulario creado (respuesta: ${JSON.stringify(data).slice(0, 300)})`);
    const parts = this.formParts(await this.getForm(id));
    const errs = data && data.config_errors;
    return { id, parts, warnings: errs && Object.keys(errs).length ? cf7Warnings(errs) : [] };
  }

  async formSummaries() {
    const out = [];
    for (let offset = 0; ; offset += 100) {
      const { data } = await this.request('contact-form-7/v1/contact-forms', { query: { per_page: 100, offset } });
      out.push(...data.map(f => ({ id: Number(f.id), title: f.title })));
      if (data.length < 100) break;
    }
    return out;
  }

  // ---- classic menus (Appearance → Menus), editable ----
  async menuItems(menuId) {
    const out = [];
    for (let page = 1; ; page++) {
      const res = await this.request('wp/v2/menu-items', { query: { context: 'edit', per_page: 100, page, ...(menuId ? { menus: menuId } : {}), _fields: MENU_ITEM_FIELDS } });
      out.push(...res.data);
      if (page >= Number(res.headers.get('x-wp-totalpages') || 1) || !res.data.length) break;
    }
    return out;
  }

  menuFile(menu, items) {
    return { id: menu.id, slug: menu.slug, status: null, title: menu.name, content: { raw: serializeMenu(menu, items) }, _rel: `menus/${safeSegment(menu.slug) || 'menu-' + menu.id}.json`, _entry: { format: 'menu' } };
  }

  async listMenus() {
    const { data: menus } = await this.request('wp/v2/menus', { query: { context: 'edit', per_page: 100 } });
    const all = menus.length ? await this.menuItems() : [];
    return menus.map(m => this.menuFile(m, all.filter(i => [].concat(i.menus).includes(m.id))));
  }

  async getMenu(id) {
    const { data: menu } = await this.request(`wp/v2/menus/${id}`, { query: { context: 'edit' } });
    return this.menuFile(menu, await this.menuItems(id));
  }

  // Applies the local menu file to WordPress: creates new items, updates changed ones, deletes removed ones.
  async saveMenu(entry, text) {
    const menuId = entry.id;
    const local = parseMenu(text); // validates before touching anything
    const { data: menu } = await this.request(`wp/v2/menus/${menuId}`, { query: { context: 'edit' } });
    const remote = await this.menuItems(menuId);
    const byId = new Map(remote.map(i => [i.id, i]));
    for (const n of local.flat) if (n.id != null && !byId.has(n.id)) throw new WpError(`El elemento con "id": ${n.id} no existe en este menú. Para crear uno nuevo, quítale el "id".`);

    const menuChanges = {};
    if (local.name && local.name !== menu.name) menuChanges.name = local.name;
    if (local.locations && JSON.stringify([...local.locations].sort()) !== JSON.stringify([...(menu.locations || [])].sort())) menuChanges.locations = local.locations;
    if (Object.keys(menuChanges).length) await this.request(`wp/v2/menus/${menuId}`, { method: 'POST', body: menuChanges });

    // 1) create new items (parents come first in the flattened order, so their new ids are known)
    const newId = new Map();
    const parentOf = n => (n.parent == null ? 0 : (n.parent.id ?? newId.get(n.parent)));
    for (const n of local.flat) {
      if (n.id != null) continue;
      const { data } = await this.request('wp/v2/menu-items', { method: 'POST', body: { ...itemFields(n), parent: parentOf(n), menu_order: n.order, menus: menuId, status: 'publish' } });
      newId.set(n, data.id);
    }
    // 2) update existing items whose content, parent or position changed
    for (const n of local.flat) {
      if (n.id == null) continue;
      const want = { ...itemFields(n), parent: parentOf(n), menu_order: n.order };
      const cur = byId.get(n.id);
      const have = { ...itemFields(fromRemote(cur)), parent: cur.parent || 0, menu_order: cur.menu_order };
      if (JSON.stringify(want) !== JSON.stringify(have)) await this.request(`wp/v2/menu-items/${n.id}`, { method: 'POST', body: want });
    }
    // 3) delete items no longer in the file
    const keep = new Set(local.flat.map(n => n.id).filter(id => id != null));
    for (const i of remote) if (!keep.has(i.id)) await this.request(`wp/v2/menu-items/${i.id}`, { method: 'DELETE', query: { force: true } });

    return this.getMenu(menuId);
  }

  // ---- Additional CSS (Customizer, read-only) ----
  // Not in the REST API: read it from <style id="wp-custom-css"> in the public home page.
  async customCss() {
    const r = await fetch(`${this.site}/?wpsync=${Date.now()}`, { headers: { 'User-Agent': UA, Accept: 'text/html' }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new WpError(`Página de inicio: HTTP ${r.status}`, r.status);
    const m = /<style\b[^>]*\bid=["']wp-custom-css["'][^>]*>([\s\S]*?)<\/style>/i.exec(await r.text());
    if (!m) return [];
    const css = prettyCss(m[1]); // the theme prints it minified; this copy is only for reading
    return [{ id: 'custom-css', slug: 'additional', status: null, title: 'CSS adicional', link: this.site + '/', content: { raw: css }, _rel: 'css/additional.css', _entry: { readOnly: true } }];
  }

  // Lists with all statuses; some custom types reject the status param, so retry without it.
  async listPage(type, query) {
    const route = `${type.ns}/${type.restBase}`;
    if (TEMPLATE_TYPES.has(type.slug)) {
      const res = await this.request(route, { query: { context: 'edit', _fields: query._fields } });
      return { ...res, totalPages: 1, total: res.data.length };
    }
    let res;
    try { res = await this.request(route, { query: { context: 'edit', status: STATUSES, ...query } }); }
    catch (e) {
      if (e.status !== 400) throw e;
      res = await this.request(route, { query: { context: 'edit', ...query } });
    }
    return { ...res, totalPages: Number(res.headers.get('x-wp-totalpages') || 1), total: Number(res.headers.get('x-wp-total') ?? res.data.length) };
  }

  async countItems(type) {
    try {
      if (type.kind) return (await this.listItems(type)).length;
      return (await this.listPage(type, { per_page: 1, _fields: 'id' })).total;
    } catch { return null; } // not accessible with these credentials
  }

  // ---- posts: content + post.json ----
  async categories() {
    const out = [];
    for (let page = 1; ; page++) {
      const res = await this.request('wp/v2/categories', { query: { per_page: 100, page, _fields: 'id,slug,name' } });
      out.push(...res.data);
      if (page >= Number(res.headers.get('x-wp-totalpages') || 1) || !res.data.length) break;
    }
    return out;
  }

  // New category (Posts → Categories). If it already exists, returns that one.
  async createCategory(name, slug) {
    try {
      return (await this.request('wp/v2/categories', { method: 'POST', body: { name, ...(slug ? { slug } : {}) } })).data;
    } catch (e) {
      if (e.code === 'term_exists') {
        const c = findCategory(await this.categories(), slug || name);
        if (c) return c;
      }
      if (e.status === 401 || e.status === 403) throw new WpError(`Tu usuario no puede crear categorías (${name}): créala en Entradas → Categorías.`, e.status, e.code);
      throw e;
    }
  }

  // Default category (Settings → Writing), so a post never ends up without one; null if unknown.
  async defaultCategory(cats) {
    try {
      const id = Number((await this.request('wp/v2/settings', { query: { _fields: 'default_category' } })).data.default_category);
      if (id) return id;
    } catch { /* only admins can read settings */ }
    const c = cats.find(x => x.slug === 'uncategorized');
    return c ? c.id : null;
  }

  // Path of an upload on this site (/wp-content/uploads/…); full URL if it lives elsewhere (CDN).
  uploadPath(url) {
    try {
      const u = new URL(url, this.site);
      return sameSite(u.hostname, new URL(this.site).hostname) ? decodeURI(u.pathname) : u.href;
    } catch { return String(url || ''); }
  }

  async mediaPaths(ids) {
    const map = new Map();
    const list = [...new Set(ids.filter(Boolean))];
    for (let i = 0; i < list.length; i += 100) {
      const { data } = await this.request('wp/v2/media', { query: { include: list.slice(i, i + 100).join(','), per_page: 100, _fields: 'id,source_url' } });
      for (const m of data) map.set(m.id, this.uploadPath(m.source_url));
    }
    return map;
  }

  postMetaItem(p, cats, media) {
    const slugOf = new Map(cats.map(c => [c.id, c.slug]));
    const meta = {
      title: titleOf(p),
      status: p.status,
      date: p.date || '',
      excerpt: (p.excerpt && typeof p.excerpt === 'object' ? p.excerpt.raw : p.excerpt) || '',
      categories: (p.categories || []).map(id => slugOf.get(id) || String(id)),
      featured: p.featured_media ? (media.get(p.featured_media) || String(p.featured_media)) : '',
    };
    return {
      id: `${p.id}:meta`, slug: p.slug, status: p.status, title: p.title, link: p.link, modified: p.modified, modified_gmt: p.modified_gmt,
      content: { raw: serializePostMeta(meta) }, _metaOf: p.id, _entry: { part: 'meta', postId: p.id }, _featuredId: p.featured_media || 0,
    };
  }

  async listPosts(type) {
    const posts = [];
    for (let page = 1; ; page++) {
      const res = await this.listPage(type, { per_page: 100, page, _fields: POST_FIELDS });
      posts.push(...res.data);
      if (page >= res.totalPages || !res.data.length) break;
    }
    const cats = posts.some(p => (p.categories || []).length) ? await this.categories() : [];
    const media = await this.mediaPaths(posts.map(p => p.featured_media));
    return posts.flatMap(p => [p, this.postMetaItem(p, cats, media)]);
  }

  async getPostMeta(type, postId) {
    const p = (await this.request(`${type.ns}/${type.restBase}/${postId}`, { query: { context: 'edit', _fields: POST_FIELDS } })).data;
    return this.postMetaItem(p, (p.categories || []).length ? await this.categories() : [], await this.mediaPaths([p.featured_media]));
  }

  // Posts of this type with that slug (any status but trash).
  async postsWithSlug(type, slug) {
    return (await this.listPage(type, { slug, per_page: 100, _fields: 'id,slug,title,status' })).data;
  }

  // slug, slug-2, slug-3…: the first one no post of this type uses.
  async freeSlug(type, slug) {
    for (let n = 1; n < 100; n++) {
      const s = n === 1 ? slug : `${slug}-${n}`;
      if (!(await this.postsWithSlug(type, s)).length) return s;
    }
    throw new WpError(`No hay un slug libre para ${slug}`);
  }

  // Media library id of an upload path (/wp-content/uploads/2026/12/foo.webp).
  async mediaIdFor(ref) {
    if (/^\d+$/.test(String(ref))) return Number(ref);
    const want = this.uploadPath(ref);
    if (!/\/wp-content\/uploads\//.test(want)) throw new WpError(`"featured": ${ref} no es una imagen de la biblioteca (/wp-content/uploads/…).`);
    const file = want.split('/').pop();
    const base = file.replace(/\.\w+$/, '');
    const candidates = [await this.findMedia(mediaSlug(file))].filter(Boolean);
    if (!candidates.some(m => this.uploadPath(m.source_url) === want)) {
      const { data } = await this.request('wp/v2/media', { query: { search: base.replace(/-(scaled|\d+x\d+)$/, ''), per_page: 100, _fields: 'id,slug,source_url' } });
      candidates.push(...data);
    }
    const hit = candidates.find(m => this.uploadPath(m.source_url) === want);
    if (!hit) throw new WpError(`"featured": no encontré ${file} en la biblioteca de medios. Súbela primero (Subir medios) o pon la imagen en assets/ del post.`);
    return hit.id;
  }

  // post.json -> REST fields. `categories` (slugs or names) replaces the file's list; an empty list
  // means the site's default category. `current` keeps an unchanged featured image.
  async postFields(meta, { categories, current } = {}) {
    const f = {};
    if (meta.title != null) f.title = meta.title;
    if (meta.status) f.status = meta.status;
    if (meta.date) f.date = meta.date;
    if (meta.excerpt != null) f.excerpt = meta.excerpt;
    const refs = categories || meta.categories;
    if (refs) {
      const cats = await this.categories();
      const ids = [], missing = [];
      for (const s of refs) {
        const c = findCategory(cats, s);
        if (!c) missing.push(s); else if (!ids.includes(c.id)) ids.push(c.id);
      }
      if (missing.length) throw new WpError(`La categoría no existe en el sitio: ${missing.join(', ')}. Al subir con "Subir" te deja crearla; o cambia "categories" en post.json.`);
      if (!ids.length) { const d = await this.defaultCategory(cats); if (d) ids.push(d); }
      if (ids.length) f.categories = ids;
    }
    if (meta.featured != null) {
      if (!meta.featured) f.featured_media = 0;
      else if (current && current.featured && meta.featured === current.featured) f.featured_media = current.featuredId;
      else f.featured_media = await this.mediaIdFor(meta.featured);
    }
    return f;
  }

  async savePostMeta(type, postId, text) {
    const meta = parsePostMeta(text);
    const before = await this.getPostMeta(type, postId);
    const current = { featured: JSON.parse(before.content.raw).featured, featuredId: before._featuredId };
    await this.request(`${type.ns}/${type.restBase}/${postId}`, { method: 'POST', body: await this.postFields(meta, { current }) });
    return this.getPostMeta(type, postId);
  }

  // Sends one page/post/block to the WordPress trash (never deletes for good).
  async trashItem(type, id) {
    try { await this.request(`${type.ns}/${type.restBase}/${id}`, { method: 'DELETE' }); }
    catch (e) {
      if (e.code === 'rest_trash_not_supported' || e.status === 501) throw new WpError(`${type.name} no tiene papelera en este sitio; bórralo desde el admin.`, e.status, e.code);
      throw e;
    }
  }

  // Front page / posts page ids (needs an administrator; null if not readable).
  async readingPages() {
    try { return (await this.request('wp/v2/settings', { query: { _fields: 'page_on_front,page_for_posts' } })).data || null; }
    catch { return null; }
  }

  async listItems(type) {
    if (type.kind === 'widgets') return this.listWidgets();
    if (type.kind === 'customcss') return this.customCss();
    if (type.kind === 'menus') return this.listMenus();
    if (type.kind === 'cf7') return this.listForms();
    if (isPostType(type)) return this.listPosts(type);
    const out = [];
    for (let page = 1; ; page++) {
      const res = await this.listPage(type, { per_page: 100, page, _fields: FIELDS });
      out.push(...res.data);
      if (page >= res.totalPages || !res.data.length || TEMPLATE_TYPES.has(type.slug)) break;
    }
    return out;
  }

  async getItem(type, id) {
    if (type.kind === 'menus') return this.getMenu(id);
    if (type.kind === 'cf7') {
      const [formId, part] = String(id).split(':');
      return this.formParts(await this.getForm(formId)).find(i => i._entry.part === part) || { content: { raw: '' } };
    }
    if (type.kind === 'widgets') {
      const item = this.widgetItem((await this.request(`wp/v2/widgets/${id}`, { query: { context: 'edit' } })).data);
      return item || { content: { raw: '' } };
    }
    if (isPostType(type) && /:meta$/.test(String(id))) return this.getPostMeta(type, parseInt(id, 10));
    return (await this.request(`${type.ns}/${type.restBase}/${id}`, { query: { context: 'edit', _fields: FIELDS } })).data;
  }

  // Media library item whose slug matches (WordPress derives it from the file name).
  async findMedia(slug) {
    const { data } = await this.request('wp/v2/media', { query: { slug, _fields: 'id,slug,source_url,mime_type' } });
    return data[0] || null;
  }

  async uploadMedia(buffer, filename, { alt = '' } = {}) {
    const mime = MIME[path.extname(filename).toLowerCase()];
    if (!mime) throw new WpError(`${filename}: tipo de archivo no soportado`);
    const { data } = await this.request('wp/v2/media', {
      method: 'POST', raw: buffer,
      headers: { 'Content-Type': mime, 'Content-Disposition': `attachment; filename="${filename.replace(/["\\]/g, '')}"` },
    });
    if (alt && mime.startsWith('image/')) {
      try { await this.request(`wp/v2/media/${data.id}`, { method: 'POST', body: { alt_text: alt } }); } catch { /* alt text is optional */ }
    }
    return data;
  }

  async saveItem(type, id, fields) {
    const route = id == null ? `${type.ns}/${type.restBase}` : `${type.ns}/${type.restBase}/${id}`;
    const { data } = await this.request(route, { method: 'POST', body: fields });
    if (data && data.content && typeof data.content.raw === 'string') return data;
    return this.getItem(type, data.id); // some endpoints answer with the "view" context
  }
}

function safeSegment(s) {
  let v = String(s || '');
  try { v = decodeURIComponent(v); } catch { /* keep as is */ }
  v = v.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/, '').trim();
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(v)) v += '-';
  return v || null;
}

// Inline <script> content with "&" breaks once WordPress texturizes it (&& -> &#038;&#038;).
function checkInlineScripts(content) {
  const issues = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(content))) {
    if (/\bsrc\s*=/.test(m[1]) || /type\s*=\s*["']?application\/(ld\+)?json/i.test(m[1])) continue;
    if (m[2].includes('&')) issues.push(content.slice(0, m.index).split('\n').length);
  }
  return issues; // line numbers of the offending <script> tags
}

function titleFromContent(content) {
  const m = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(content);
  return m ? m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
}

// ---------- post.json ----------
const META_KEYS = ['title', 'status', 'date', 'excerpt', 'categories', 'featured'];
function serializePostMeta(m) {
  const out = {};
  for (const k of META_KEYS) out[k] = m[k] ?? (k === 'categories' ? [] : '');
  return JSON.stringify(out, null, 2) + '\n';
}

// Validates post.json before anything reaches the site. Keys: title, status, date, excerpt, categories, featured, featuredAlt.
function parsePostMeta(text) {
  let m;
  try { m = JSON.parse(text); } catch (e) { throw new WpError(`post.json no es JSON válido: ${e.message}`); }
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new WpError('post.json debe ser un objeto { "title": …, "date": …, "categories": [ … ] }.');
  for (const k of ['title', 'status', 'date', 'excerpt', 'featured', 'featuredAlt']) {
    if (m[k] != null && typeof m[k] !== 'string') throw new WpError(`post.json: "${k}" debe ser texto.`);
  }
  if (m.status && !POST_STATUSES.includes(m.status)) throw new WpError(`post.json: "status" debe ser uno de ${POST_STATUSES.join(', ')}.`);
  if (m.date && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(m.date)) throw new WpError(`post.json: "date" debe tener el formato 2026-01-02T10:00:00 (recibido: ${m.date}).`);
  if (m.categories != null && (!Array.isArray(m.categories) || m.categories.some(c => typeof c !== 'string' || !c.trim()))) throw new WpError('post.json: "categories" debe ser una lista de slugs, por ejemplo ["news"].');
  return m;
}

// A post.json category: its slug, its name (any case) or its id.
function findCategory(cats, ref) {
  const s = String(ref == null ? '' : ref).trim();
  if (!s) return null;
  const low = s.toLowerCase();
  return cats.find(c => c.slug === s)
    || cats.find(c => decodeEntities(c.name || '').toLowerCase() === low)
    || cats.find(c => c.slug === slugify(s))
    || (/^\d+$/.test(s) ? cats.find(c => c.id === Number(s)) : null)
    || null;
}

// Local images a post folder still has to upload: "assets/foo.webp" refs in index.html and post.json.
function postAssetRefs(html, metaText) {
  const refs = new Map(); // ref -> alt
  const re = /<img\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html || ''))) {
    const src = (/\bsrc\s*=\s*["']([^"']+)["']/i.exec(m[0]) || [])[1];
    if (src && ASSET_REF.test(src)) refs.set(src, decodeEntities((/\balt\s*=\s*["']([^"']*)["']/i.exec(m[0]) || [])[1] || ''));
  }
  for (const a of (html || '').matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi)) if (ASSET_REF.test(a[1]) && !refs.has(a[1])) refs.set(a[1], '');
  let featured = null;
  if (metaText) {
    try {
      const meta = JSON.parse(metaText);
      if (meta && typeof meta.featured === 'string' && ASSET_REF.test(meta.featured)) {
        featured = meta.featured;
        refs.set(featured, meta.featuredAlt || refs.get(featured) || meta.title || '');
      }
    } catch { /* validated when uploading */ }
  }
  return { refs, featured };
}

// Replaces local asset refs (src="assets/x.webp", "featured": "assets/x.webp") with uploaded paths.
function replaceAssetRefs(text, map) {
  let out = text;
  for (const [ref, url] of map) {
    const esc = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`(["'])${esc}\\1`, 'g'), (_, q) => `${q}${url}${q}`);
  }
  return out;
}

const slugify = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
const titleKey = s => decodeEntities(String(s || '')).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

class SiteRepo {
  constructor(root) {
    this.root = root;
    this.meta = path.join(root, META_DIR);
  }

  static isSite(root) { return fs.existsSync(path.join(root, META_DIR, 'config.json')); }

  readJson(name, fallback) {
    try { return JSON.parse(fs.readFileSync(path.join(this.meta, name), 'utf8')); } catch { return fallback; }
  }
  writeJson(name, data) {
    fs.mkdirSync(this.meta, { recursive: true });
    fs.writeFileSync(path.join(this.meta, name), JSON.stringify(data, null, 2));
  }
  loadConfig() { return this.readJson('config.json', null); }
  saveConfig(cfg) { this.writeJson('config.json', cfg); }
  loadState() { return this.readJson('state.json', { items: {} }); }
  saveState(state) { this.writeJson('state.json', state); }

  init(cfg) {
    const prev = this.loadConfig() || {};
    const name = cfg.name || prev.name;
    const env = cfg.env || prev.env;
    this.saveConfig({ site: normalizeSite(cfg.site), ...(name ? { name } : {}), ...(env ? { env } : {}), types: cfg.types });
    if (!fs.existsSync(path.join(this.meta, 'state.json'))) this.saveState({ items: {} });
  }

  abs(rel) { return path.join(this.root, ...rel.split('/')); }
  baseAbs(rel) { return path.join(this.meta, 'base', ...rel.split('/')); }
  relOf(file) {
    const rel = path.relative(this.root, file);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return rel.split(path.sep).join('/');
  }
  isTracked(rel) { return !!(rel && this.loadState().items[rel]); }
  entryOf(rel) { return rel ? this.loadState().items[rel] || null : null; }

  static read(file) { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } }
  static write(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { fs.chmodSync(file, 0o644); } catch { /* new file */ } // read-only copies (css) are refreshed too
    fs.writeFileSync(file, content);
  }
  // Deletes one file, then any folders it leaves empty, never going above `stop`.
  static remove(file, stop) {
    try { fs.chmodSync(file, 0o644); } catch { /* missing */ }
    try { fs.unlinkSync(file); } catch { return; }
    for (let dir = path.dirname(file); dir.startsWith(stop + path.sep); dir = path.dirname(dir)) {
      try { if (fs.readdirSync(dir).length) break; fs.rmdirSync(dir); } catch { break; }
    }
  }
  readLocal(rel) { return SiteRepo.read(this.abs(rel)); }
  readBase(rel) { return SiteRepo.read(this.baseAbs(rel)); }
  writeLocal(rel, c) { SiteRepo.write(this.abs(rel), c); }
  writeBase(rel, c) { SiteRepo.write(this.baseAbs(rel), c); }
  removeLocal(rel) { SiteRepo.remove(this.abs(rel), this.root); }
  removeBase(rel) { SiteRepo.remove(this.baseAbs(rel), path.join(this.meta, 'base')); }

  folderOf(type) { return safeSegment(type.restBase) || type.slug; }

  // Local changes: modified / deleted tracked files, new files in the type folders, and renames
  // (a tracked file that is gone + a new file of the same kind: renamed in VS Code, or same content).
  status() {
    const cfg = this.loadConfig();
    const state = this.loadState();
    const types = new Map(cfg.types.map(t => [t.slug, t]));
    const out = [];
    for (const [rel, entry] of Object.entries(state.items)) {
      const local = this.readLocal(rel);
      if (local === null) out.push({ rel, kind: 'deleted', entry, trashable: this.isTrashable(entry, types.get(entry.type)) });
      else if (!same(local, this.readBase(rel))) out.push({ rel, kind: 'modified', entry });
    }
    for (const type of cfg.types.filter(isCreatable)) {
      const walk = dir => {
        let names;
        try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const d of names) {
          if (d.name.startsWith('.')) continue;
          const full = path.join(dir, d.name);
          if (d.isDirectory()) walk(full);
          else if (/\.html$/i.test(d.name)) {
            const rel = this.relOf(full);
            if (!state.items[rel] && this.isNewItemPath(type, rel)) out.push({ rel, kind: 'added', type });
          }
        }
      };
      walk(path.join(this.root, this.folderOf(type)));
    }
    // New Contact Form 7 forms: forms/<folder>/form.html not yet linked to a form.
    const cf7 = cfg.types.find(t => t.kind === 'cf7');
    if (cf7) {
      let dirs = [];
      try { dirs = fs.readdirSync(path.join(this.root, 'forms'), { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.')); } catch {}
      for (const d of dirs) {
        const rel = `forms/${d.name}/form.html`;
        if (!state.items[rel] && fs.existsSync(this.abs(rel))) out.push({ rel, kind: 'added', type: cf7 });
      }
    }
    // Renames: the gone file + the new one become one "renamed" change (pushing it changes the slug).
    const hints = state.renames || {};
    const gone = out.filter(c => c.kind === 'deleted' && c.trashable);
    for (const a of out.filter(c => c.kind === 'added' && isCreatable(c.type))) {
      const fits = d => !d.paired && d.entry.type === a.type.slug && this.renameFits(d.rel, a.rel, a.type);
      const hinted = hints[a.rel] ? gone.find(x => x.rel === hints[a.rel] && !x.paired && x.entry.type === a.type.slug) : null;
      if (hinted && !this.renameFits(hinted.rel, a.rel, a.type)) {
        // Moved to another folder (another parent page): not a slug change, and not a delete + new either.
        hinted.trashable = false;
        hinted.movedTo = a.rel;
        a.movedFrom = hinted.rel;
        continue;
      }
      let d = hinted;
      if (!d) {
        const text = this.readLocal(a.rel);
        const twins = gone.filter(x => fits(x) && same(text, this.readBase(x.rel)));
        if (twins.length === 1) d = twins[0];
      }
      if (!d) continue;
      d.paired = true;
      Object.assign(a, { kind: 'renamed', from: d.rel, entry: d.entry });
    }
    // post.json of a post folder that is gone or renamed goes with its index.html.
    const covered = new Set(out.filter(c => c.paired).map(c => c.rel).concat(out.filter(c => c.kind === 'deleted' && c.trashable).map(c => c.rel)));
    return out
      .filter(c => !c.paired && !(c.kind === 'deleted' && c.entry.part === 'meta' && covered.has(c.rel.replace(/[^/]+$/, 'index.html'))))
      .sort((a, b) => a.rel.localeCompare(b.rel));
  }

  // pages/x.html, pages/a/b.html… ; posts: posts/x.html or posts/x/index.html (a post folder).
  isNewItemPath(type, rel) {
    const parts = rel.split('/');
    if (isPostType(type)) return parts.length === 2 || (parts.length === 3 && parts[2] === 'index.html');
    return true;
  }

  isTrashable(entry, type) { return !!type && isCreatable(type) && entry.part !== 'meta' && !entry.readOnly; }

  // A rename only changes the slug: same folder (a page keeps its parent page).
  renameFits(from, to, type) {
    if (from === to) return false;
    if (isPostType(type)) return true;
    return path.posix.dirname(from) === path.posix.dirname(to);
  }

  slugOfRel(rel, type) {
    const parts = rel.split('/');
    if (isPostType(type) && parts.length === 3 && parts[2] === 'index.html') return parts[1];
    return parts[parts.length - 1].replace(/\.html$/i, '');
  }

  relWithSlug(rel, slug, type) {
    const parts = rel.split('/');
    if (isPostType(type) && parts.length === 3 && parts[2] === 'index.html') return `${parts[0]}/${slug}/index.html`;
    return `${parts.slice(0, -1).join('/')}/${slug}.html`;
  }

  // The tracked file a new file was renamed from (null if it is really new).
  renameSource(rel) {
    const state = this.loadState();
    if (!Object.keys(state.items).some(r => !fs.existsSync(this.abs(r)))) return null; // nothing gone, nothing renamed
    const c = this.status().find(x => x.rel === rel && x.kind === 'renamed');
    return c ? c.from : null;
  }

  // Called when VS Code renames/moves a file or folder of the site: remembers where tracked files went,
  // so a rename with edits is still recognized (renames done elsewhere are matched by content).
  recordRename(oldFile, newFile) {
    const o = this.relOf(oldFile), n = this.relOf(newFile);
    if (!o || !n || o.startsWith(META_DIR) || n.startsWith(META_DIR)) return false;
    const state = this.loadState();
    const before = state.renames || {};
    const hints = {};
    const under = r => r === o || r.startsWith(o + '/');
    const moved = r => n + r.slice(o.length);
    let changed = false;
    for (const [k, v] of Object.entries(before)) {
      if (under(k)) { hints[moved(k)] = v; changed = true; } else hints[k] = v; // renamed again
    }
    for (const r of Object.keys(state.items)) if (under(r)) { hints[moved(r)] = r; changed = true; }
    for (const [k, v] of Object.entries(hints)) if (k === v) delete hints[k]; // renamed back
    if (!changed) return false;
    state.renames = hints;
    this.saveState(state);
    return true;
  }

  // Assigns <folder>/<route>.html to every item, avoiding paths owned by something else.
  // Posts: <folder>/<slug>/index.html + post.json. A local post folder with that slug that is not linked
  // yet is the same post (pull links it instead of making a second copy).
  computePaths(type, items, state, used) {
    const byId = new Map(items.map(i => [i.id, i]));
    const owner = new Map(Object.entries(state.items).map(([rel, e]) => [rel, `${e.type}:${e.id}`]));
    const segment = i => safeSegment(i.slug) || `${i.status || 'item'}-${String(i.id).replace(/[^\w-]/g, '-')}`;
    const post = isPostType(type);
    const paths = new Map();
    for (const item of items) {
      const key = `${type.slug}:${item.id}`;
      const ownedByOther = (rel, k = key) => used.has(rel) || (owner.has(rel) && owner.get(rel) !== k);
      let rel;
      if (item._metaOf != null) {
        const content = paths.get(item._metaOf);
        rel = content ? content.replace(/[^/]+$/, POST_META) : `${this.folderOf(type)}/${segment(item)}--${item._metaOf}/${POST_META}`;
      } else if (post) {
        const dir = `${this.folderOf(type)}/${segment(item)}`;
        rel = `${dir}/index.html`;
        if (ownedByOther(rel) || ownedByOther(`${dir}/${POST_META}`, `${key}:meta`)) rel = `${dir}--${item.id}/index.html`;
      } else {
        const parts = [];
        const seen = new Set();
        for (let cur = item; cur && !seen.has(cur.id); cur = type.hierarchical ? byId.get(cur.parent) : null) {
          seen.add(cur.id);
          parts.unshift(segment(cur));
        }
        rel = item._rel || `${this.folderOf(type)}/${parts.join('/')}.html`;
        if (ownedByOther(rel) || (!owner.has(rel) && fs.existsSync(this.abs(rel)))) rel = rel.replace(/(\.\w+)$/, `--${String(item.id).replace(/[^\w-]/g, '-')}$1`);
      }
      used.add(rel);
      paths.set(item.id, rel);
    }
    return paths;
  }

  async pull(client, progress = () => {}) {
    const cfg = this.loadConfig();
    const state = this.loadState();
    const byKey = new Map(Object.entries(state.items).map(([rel, e]) => [`${e.type}:${e.id}`, rel]));
    const next = {};
    const seen = new Set();
    const used = new Set();
    const toRemove = [];
    const report = { added: [], updated: [], unchanged: 0, keptLocal: [], conflicts: [], moved: [], removed: [], keptRemoved: [], linked: [], errors: [] };

    for (const type of cfg.types) {
      progress(`Descargando ${type.name}…`);
      let items;
      try { items = (await client.listItems(type)).filter(i => i.content && typeof i.content.raw === 'string'); }
      catch (e) {
        report.errors.push(`${type.name}: ${e.message}`);
        for (const [rel, e2] of Object.entries(state.items)) if (e2.type === type.slug) { next[rel] = e2; seen.add(`${e2.type}:${e2.id}`); used.add(rel); }
        continue;
      }
      const paths = this.computePaths(type, items, state, used);
      for (const item of items) {
        const key = `${type.slug}:${item.id}`;
        seen.add(key);
        const rel = paths.get(item.id);
        const oldRel = byKey.get(key);
        const remote = norm(item.content.raw);
        const entry = { type: type.slug, id: item.id, status: item.status || null, title: titleOf(item), link: item.link || null, parent: item.parent || 0, modified: item.modified_gmt || item.modified || null, ...(item._entry || {}) };

        if (!oldRel) {
          // A local post folder with this slug, not linked yet: it is this post. Keep the local text
          // (it shows up as a change against the site) instead of making a second copy.
          const existing = isPostType(type) ? this.readLocal(rel) : null;
          if (existing !== null && !same(existing, remote)) { this.writeBase(rel, remote); report.linked.push(rel); }
          else { this.writeLocal(rel, remote); this.writeBase(rel, remote); report.added.push(rel); }
          next[rel] = entry;
          continue;
        }
        const base = norm(this.readBase(oldRel));
        const localRaw = this.readLocal(oldRel);
        const local = localRaw === null ? null : norm(localRaw);
        const localChanged = local !== null && !same(local, base);
        const remoteChanged = !same(remote, base);
        const moving = oldRel !== rel;

        // Deleted here and unchanged there: the deletion (or rename) waits for Subir.
        if (local === null && !remoteChanged) { next[oldRel] = entry; continue; }

        if (!localChanged || same(local, remote)) {
          this.writeLocal(rel, remote); this.writeBase(rel, remote);
          if (remoteChanged || local === null) report.updated.push(rel); else report.unchanged++;
        } else if (!remoteChanged) {
          if (moving) { this.writeLocal(rel, local); this.writeBase(rel, base); }
          report.keptLocal.push(rel);
        } else {
          // Both sides changed: keep the local file and the old base so a push detects the conflict.
          if (moving) { this.writeLocal(rel, local); this.writeBase(rel, base); }
          entry.modified = state.items[oldRel].modified;
          report.conflicts.push(rel);
        }
        if (moving) { report.moved.push(`${oldRel} → ${rel}`); toRemove.push(oldRel); }
        next[rel] = entry;
      }
    }

    // Old paths of moved items (only if nothing else took them).
    for (const rel of toRemove) if (!next[rel]) { this.removeLocal(rel); this.removeBase(rel); }

    // Items no longer on the site (deleted/trashed) or whose type is no longer synced.
    for (const [rel, e] of Object.entries(state.items)) {
      if (seen.has(`${e.type}:${e.id}`) || next[rel]) continue;
      const local = this.readLocal(rel);
      if (local === null || same(local, this.readBase(rel))) { this.removeLocal(rel); report.removed.push(rel); }
      else report.keptRemoved.push(rel);
      this.removeBase(rel);
    }

    // Pending renames whose old file is still gone and whose new file is still there.
    const renames = {};
    for (const [n, o] of Object.entries(state.renames || {})) if (next[o] && this.readLocal(o) === null && this.readLocal(n) !== null) renames[n] = o;
    this.saveState({ items: next, pulledAt: new Date().toISOString(), ...(Object.keys(renames).length ? { renames } : {}) });
    // Local-only copies (Additional CSS) stay editable (older versions marked them read-only).
    for (const [rel, e] of Object.entries(next)) if (e.readOnly) { try { fs.chmodSync(this.abs(rel), 0o644); } catch { /* ignore */ } }
    return report;
  }

  // Uploads one file. Returns { result: 'pushed'|'created'|'renamed'|'trashed'|'conflict'|'skipped', ... }.
  // Options chosen when uploading: `status` ('draft'|'publish') for new pages/posts, `categories` (slugs)
  // for new posts, `publish` to publish existing drafts that are uploaded.
  async pushOne(client, rel, { force = false, status = null, categories = null, publish = false } = {}) {
    const cfg = this.loadConfig();
    const state = this.loadState();
    const entry = state.items[rel];
    const localRaw = this.readLocal(rel);
    if (localRaw === null) {
      if (entry) return this.trashOne(client, rel);
      return { result: 'skipped', message: 'El archivo no existe localmente.' };
    }
    const local = norm(localRaw);

    if (entry) {
      const type = cfg.types.find(t => t.slug === entry.type);
      if (!type) return { result: 'skipped', message: `El tipo ${entry.type} ya no se sincroniza.` };
      if (entry.readOnly) return { result: 'skipped', message: LOCAL_ONLY_MSG };
      const base = norm(this.readBase(rel));
      if (same(local, base)) return { result: 'skipped', message: 'Sin cambios.' };
      const current = await client.getItem(type, entry.id);
      const remote = norm(current.content && current.content.raw);
      if (!same(remote, base) && !same(remote, local) && !force) return { result: 'conflict', remote, entry };
      const publishing = publish && this.canPublish(entry, type);
      const saved = type.kind === 'widgets' ? await client.saveWidget(entry, local)
        : type.kind === 'menus' ? await client.saveMenu(entry, local)
        : type.kind === 'cf7' ? await client.saveFormPart(entry, local)
        : entry.part === 'meta' ? await client.savePostMeta(type, entry.postId, local)
          : await client.saveItem(type, entry.id, { content: local, ...(publishing ? { status: 'publish' } : {}) });
      const res = this.afterSave(state, rel, entry, saved, local, 'pushed');
      if (publishing && isPostType(type)) await this.refreshPostMeta(client, type, entry.id, rel);
      return res;
    }

    const from = this.renameSource(rel);
    if (from) return this.renameOne(client, from, rel, { force, publish });
    const moved = this.status().find(x => x.rel === rel && x.movedFrom);
    if (moved) return { result: 'skipped', message: `Lo moviste desde ${moved.movedFrom}: cambiar de carpeta (de página padre) no se hace desde aquí. Regrésalo a su carpeta y cámbialo en el admin.` };

    const parts = rel.split('/');
    const cf7 = cfg.types.find(t => t.kind === 'cf7');
    if (cf7 && parts.length === 3 && parts[0] === 'forms') {
      if (parts[2] !== 'form.html') return { result: 'skipped', message: 'Para crear un formulario sube su form.html (las demás partes se mandan con él).' };
      return this.createForm(client, state, parts[1]);
    }
    const type = cfg.types.find(t => this.folderOf(t) === parts[0]);
    if (!type || !isCreatable(type)) return { result: 'skipped', message: 'Solo se pueden crear archivos nuevos dentro de una carpeta de páginas, entradas o bloques.' };
    if (isPostType(type)) return this.createPost(client, rel, { status, categories });
    const slug = parts[parts.length - 1].replace(/\.html$/i, '');
    let parent = 0;
    if (parts.length > 2) {
      if (!type.hierarchical) return { result: 'skipped', message: `${type.name} no admite subcarpetas.` };
      const parentEntry = state.items[parts.slice(0, -1).join('/') + '.html'];
      if (!parentEntry) return { result: 'skipped', message: 'Sube primero la página padre (el .html con el nombre de la carpeta).' };
      parent = parentEntry.id;
    }
    const title = titleFromContent(local) || slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    const fields = { title, content: local, status: type.slug === 'wp_block' ? 'publish' : status || 'draft' };
    if (type.slug !== 'wp_block') fields.slug = slug;
    if (parent) fields.parent = parent;
    const saved = await client.saveItem(type, null, fields);
    return this.afterSave(state, rel, { type: type.slug, id: saved.id }, saved, local, 'created');
  }

  // New post from posts/<slug>/index.html + post.json (or a single posts/<slug>.html).
  // A post already on the site with the same slug and title is not created again; another one with
  // that slug gets <slug>-2, -3… The folder ends up named after the final slug.
  async createPost(client, rel, { status, categories } = {}) {
    const cfg = this.loadConfig();
    const state = this.loadState();
    const type = cfg.types.find(isPostType);
    const folder = this.folderOf(type);
    const parts = rel.split('/');
    const flat = parts.length === 2;
    if (!flat && parts.length !== 3) return { result: 'skipped', message: `Un post nuevo va en ${folder}/<slug>/index.html, con su post.json al lado.` };
    const dir = flat ? null : `${parts[0]}/${parts[1]}`;
    const htmlRel = flat ? rel : `${dir}/index.html`;
    const metaRel = flat ? null : `${dir}/${POST_META}`;
    if (state.items[htmlRel] || (metaRel && state.items[metaRel])) return { result: 'skipped', message: 'Esta carpeta ya está ligada a un post del sitio; sube su index.html o post.json.' };
    const html = this.readLocal(htmlRel);
    if (html === null) return { result: 'skipped', message: 'Falta index.html en la carpeta del post.' };
    const metaText = metaRel ? this.readLocal(metaRel) : null;
    const meta = metaText !== null ? parsePostMeta(metaText) : {};
    const pending = postAssetRefs(html, metaText);
    if (pending.refs.size) return { result: 'skipped', message: `Tiene imágenes de assets/ sin subir: ${[...pending.refs.keys()].join(', ')}.` };
    const slug0 = slugify(flat ? parts[1].replace(/\.html$/i, '') : parts[1]);
    if (!slug0) return { result: 'skipped', message: 'El nombre de la carpeta no sirve como slug.' };
    const title = meta.title || titleFromContent(html) || slug0.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

    const withSlug = await client.postsWithSlug(type, slug0);
    const twin = withSlug.find(p => titleKey(titleOf(p)) === titleKey(title));
    if (twin) return { result: 'skipped', message: `Ya está en el sitio (id ${twin.id}, mismo slug y título); no se creó otro. Usa Traer para ligar esta carpeta con ese post.` };
    const slug = withSlug.length ? await client.freeSlug(type, slug0) : slug0;
    const fields = await client.postFields({ ...meta, title, status: status || meta.status || 'draft' }, { categories });
    Object.assign(fields, { slug, content: norm(html) });
    const saved = await client.saveItem(type, null, fields);

    const finalSlug = saved.slug || slug;
    let target = `${folder}/${safeSegment(finalSlug) || finalSlug}`;
    const busy = t => t !== dir && (fs.existsSync(this.abs(t)) || Object.keys(state.items).some(r => r.startsWith(t + '/')));
    if (busy(target)) target = `${folder}/${finalSlug}--${saved.id}`;
    if (flat) this.removeLocal(htmlRel);
    else if (target !== dir) fs.renameSync(this.abs(dir), this.abs(target));
    const metaItem = await client.getPostMeta(type, saved.id);
    const newHtml = `${target}/index.html`, newMeta = `${target}/${POST_META}`;
    const raw = norm(saved.content && saved.content.raw), mraw = norm(metaItem.content.raw);
    this.writeLocal(newHtml, raw); this.writeBase(newHtml, raw);
    this.writeLocal(newMeta, mraw); this.writeBase(newMeta, mraw);
    const common = { type: type.slug, status: saved.status || null, title: titleOf(saved), link: saved.link || null, parent: 0, modified: saved.modified_gmt || saved.modified || null };
    state.items[newHtml] = { ...common, id: saved.id };
    state.items[newMeta] = { ...common, id: `${saved.id}:meta`, part: 'meta', postId: saved.id };
    this.saveState(state);
    return { result: 'created', rel: newHtml, entry: state.items[newHtml], normalized: true, slug: finalSlug, slugChanged: finalSlug !== slug0 ? `${slug0} → ${finalSlug}` : null, warnings: [] };
  }

  // Renamed file (or post folder) = new slug for the same page/post. Children of a page move with it.
  async renameOne(client, from, rel, { force = false, publish = false } = {}) {
    const cfg = this.loadConfig();
    const state = this.loadState();
    const entry = state.items[from];
    const type = entry && cfg.types.find(t => t.slug === entry.type);
    if (!type) return { result: 'skipped', message: 'No se encontró el archivo original de este renombre.' };
    const local = norm(this.readLocal(rel));
    const base = norm(this.readBase(from));
    const current = await client.getItem(type, entry.id);
    const remote = norm(current.content && current.content.raw);
    if (!same(remote, base) && !same(remote, local) && !force) return { result: 'conflict', remote, entry };
    const slug = slugify(this.slugOfRel(rel, type));
    if (!slug) return { result: 'skipped', message: 'El nombre nuevo no sirve como slug.' };
    const fields = { slug };
    if (!same(local, base)) fields.content = local;
    if (publish && this.canPublish(entry, type)) fields.status = 'publish';
    const saved = await client.saveItem(type, entry.id, fields);

    // WordPress may adjust the slug (already taken → -2): the file follows it.
    let target = rel;
    if (saved.slug && saved.slug !== this.slugOfRel(rel, type)) {
      const alt = this.relWithSlug(rel, saved.slug, type);
      const folderOf = r => (isPostType(type) && /\/index\.html$/.test(r) ? r.replace(/\/index\.html$/, '') : r);
      if (!fs.existsSync(this.abs(folderOf(alt)))) { fs.renameSync(this.abs(folderOf(rel)), this.abs(folderOf(alt))); target = alt; }
    }
    delete state.items[from];
    this.removeBase(from);
    let metaTo = null;
    const metaFrom = from.replace(/[^/]+$/, POST_META);
    if (isPostType(type) && /\/index\.html$/.test(from) && state.items[metaFrom]) {
      metaTo = target.replace(/[^/]+$/, POST_META);
      const metaBase = this.readBase(metaFrom);
      state.items[metaTo] = state.items[metaFrom];
      delete state.items[metaFrom];
      this.removeBase(metaFrom);
      this.writeBase(metaTo, metaBase ?? '');
    }
    if (state.renames) for (const k of Object.keys(state.renames)) if ([from, metaFrom].includes(state.renames[k])) delete state.renames[k];
    const oldLink = entry.link;
    const res = this.afterSave(state, target, entry, saved, local, 'renamed');
    const moved = type.hierarchical ? this.moveChildren(from.replace(/\.html$/i, ''), target.replace(/\.html$/i, '')) : null;
    const warnings = [...res.warnings];
    if (metaTo && this.readLocal(metaTo) !== null && !same(this.readLocal(metaTo), this.readBase(metaTo))) {
      const m = await this.pushOne(client, metaTo, { force });
      if (m.result !== 'pushed') warnings.push(`${metaTo}: ${m.message || m.result}`);
    } else if (metaTo) await this.refreshPostMeta(client, type, entry.id, target);
    return { ...res, rel: target, from, oldLink, newLink: res.entry.link, movedChildren: moved, warnings };
  }

  // pages/old/ (child pages) → pages/new/ after the parent's slug changed.
  moveChildren(oldDir, newDir) {
    if (oldDir === newDir || !fs.existsSync(this.abs(oldDir)) || fs.existsSync(this.abs(newDir))) return null;
    fs.renameSync(this.abs(oldDir), this.abs(newDir));
    if (fs.existsSync(this.baseAbs(oldDir))) {
      fs.mkdirSync(path.dirname(this.baseAbs(newDir)), { recursive: true });
      fs.renameSync(this.baseAbs(oldDir), this.baseAbs(newDir));
    }
    const state = this.loadState();
    const items = {};
    for (const [r, e] of Object.entries(state.items)) items[r.startsWith(oldDir + '/') ? newDir + r.slice(oldDir.length) : r] = e;
    state.items = items;
    this.saveState(state);
    return `${oldDir}/ → ${newDir}/`;
  }

  // Draft / pending page or post that "Publicar" applies to.
  canPublish(entry, type) { return !!type && isCreatable(type) && type.slug !== 'wp_block' && entry.part !== 'meta' && ['draft', 'pending'].includes(entry.status); }

  // After the post itself changed on the site (published, slug): its post.json follows, unless edited here.
  async refreshPostMeta(client, type, postId, htmlRel) {
    const metaRel = htmlRel.replace(/[^/]+$/, POST_META);
    const state = this.loadState();
    const entry = state.items[metaRel];
    if (!entry || !/\/index\.html$/.test(htmlRel)) return;
    const local = this.readLocal(metaRel);
    if (local !== null && !same(local, this.readBase(metaRel))) return;
    const item = await client.getPostMeta(type, postId);
    const raw = norm(item.content.raw);
    this.writeLocal(metaRel, raw); this.writeBase(metaRel, raw);
    state.items[metaRel] = { ...entry, status: item.status || entry.status, link: item.link || entry.link, modified: item.modified_gmt || item.modified || entry.modified };
    this.saveState(state);
  }

  // Deleted locally → WordPress trash (restorable there). Only pages, posts and blocks.
  async trashOne(client, rel) {
    const cfg = this.loadConfig();
    const state = this.loadState();
    const entry = state.items[rel];
    if (!entry) return { result: 'skipped', message: 'No está ligado a nada del sitio.' };
    const type = cfg.types.find(t => t.slug === entry.type);
    if (entry.part === 'meta') return { result: 'skipped', message: 'Falta post.json. Para mandar el post a la papelera borra su carpeta completa; para recuperar post.json usa Descartar.' };
    if (!this.isTrashable(entry, type)) return { result: 'skipped', message: 'Esto no se borra desde aquí (formularios, menús, widgets, plantillas y CSS se borran en el admin). Usa Descartar para recuperar el archivo.' };
    const moved = state.renames && Object.values(state.renames).includes(rel) ? this.status().find(x => x.rel === rel && x.movedTo) : null;
    if (moved) return { result: 'skipped', message: `Lo moviste a ${moved.movedTo}: cambiar de carpeta (de página padre) no se hace desde aquí. Regrésalo a su carpeta y cámbialo en el admin.` };
    const kids = Object.entries(state.items).filter(([, e]) => e.type === entry.type && e.parent === entry.id && e.part !== 'meta');
    if (kids.length) return { result: 'skipped', message: `Tiene páginas hijas (${kids.map(k => k[0]).join(', ')}). Bórralas primero o cámbialas de padre en el admin.` };
    const reading = await client.readingPages();
    const home = normalizeSite(cfg.site) + '/';
    if ((reading && [reading.page_on_front, reading.page_for_posts].includes(entry.id)) || (entry.link && entry.link.replace(/\/?$/, '/') === home)) {
      return { result: 'skipped', message: 'Es la página de inicio o la del blog (Ajustes → Lectura); no se manda a la papelera.' };
    }
    const current = await client.getItem(type, entry.id);
    if (!same(norm(current.content && current.content.raw), norm(this.readBase(rel)))) {
      return { result: 'skipped', message: 'Cambió en el sitio desde que lo trajiste. Usa Descartar (trae la versión del sitio) y revisa antes de borrarlo.' };
    }
    await client.trashItem(type, entry.id);
    delete state.items[rel];
    this.removeBase(rel);
    const metaRel = rel.replace(/[^/]+$/, POST_META);
    if (isPostType(type) && /\/index\.html$/.test(rel) && state.items[metaRel]) {
      const m = this.readLocal(metaRel);
      if (m !== null && same(m, this.readBase(metaRel))) this.removeLocal(metaRel);
      delete state.items[metaRel];
      this.removeBase(metaRel);
    }
    if (state.renames) for (const k of Object.keys(state.renames)) if ([rel, metaRel].includes(state.renames[k])) delete state.renames[k];
    this.saveState(state);
    return { result: 'trashed', entry };
  }

  // Local .html/.json files that link to oldUrl (exact path; with `children`, also the paths under it).
  // With newUrl, rewrites those links. Returns [{ rel, count }].
  relink(oldUrl, newUrl = null, { children = false } = {}) {
    let from, to = null, host;
    try {
      const u = new URL(oldUrl);
      from = decodeURI(u.pathname).replace(/\/+$/, '');
      host = u.host.replace(/^www\./, '');
      if (newUrl) to = decodeURI(new URL(newUrl).pathname).replace(/\/+$/, '');
    } catch { return []; }
    if (!from || from === to) return []; // home page
    const end = children ? '(?=[/"\'#?\\s)<]|$)' : '(?=/?(?:["\'#?\\s)<]|$))';
    const re = new RegExp(`(["'(=\\s](?:https?://(?:www\\.)?${escRe(host)})?)${escRe(from)}${end}`, 'g');
    const hits = [];
    const walk = dir => {
      let list;
      try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const d of list) {
        if (d.name.startsWith('.') || d.name === 'node_modules' || d.name === 'media') continue;
        const full = path.join(dir, d.name);
        if (d.isDirectory()) { walk(full); continue; }
        if (!/\.(html|json)$/i.test(d.name)) continue;
        const text = fs.readFileSync(full, 'utf8');
        const found = text.match(re);
        if (!found) continue;
        hits.push({ rel: this.relOf(full), count: found.length });
        if (to !== null) fs.writeFileSync(full, text.replace(re, (_, pre) => pre + to));
      }
    };
    walk(this.root);
    return hits;
  }

  async createForm(client, state, folder) {
    const files = {};
    for (const [, file] of CF7_PARTS) {
      const rel = `forms/${folder}/${file}`;
      if (state.items[rel]) continue;
      const text = this.readLocal(rel);
      if (text !== null) files[file] = norm(text);
    }
    const title = folder.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    const created = await client.createForm(title, files);
    if (created.linked) {
      // Already on the site: send the local parts as edits so the site matches the files.
      for (const p of created.parts) {
        const file = p._rel.split('/').pop();
        if (files[file] != null && !same(files[file], p.content.raw)) {
          const saved = await client.saveFormPart(p._entry ? { ...p._entry } : p, files[file]);
          p.content = saved.content;
          created.warnings.push(...(saved._warnings || []));
        }
      }
    }
    // Track every part; the folder follows the slug WordPress gave the form.
    for (const [, file] of CF7_PARTS) {
      const old = `forms/${folder}/${file}`;
      if (!created.parts.some(p => p._rel === old) && files[file] != null) this.removeLocal(old);
    }
    let formRel = null;
    for (const p of created.parts) {
      const raw = norm(p.content.raw);
      this.writeLocal(p._rel, raw); this.writeBase(p._rel, raw);
      state.items[p._rel] = { type: 'wpcf7_contact_form', id: p.id, status: null, title: p.title, link: null, parent: 0, modified: null, ...p._entry };
      if (p._entry.part === 'form') formRel = p._rel;
    }
    this.saveState(state);
    return { result: 'created', normalized: true, entry: state.items[formRel], rel: formRel, warnings: created.warnings };
  }

  afterSave(state, rel, entry, saved, local, result) {
    const savedRaw = norm(saved.content && saved.content.raw);
    const normalized = savedRaw !== local; // WordPress changed something (e.g. filtered HTML)
    this.writeBase(rel, savedRaw);
    if (normalized) this.writeLocal(rel, savedRaw);
    state.items[rel] = { ...entry, status: saved.status || entry.status || null, title: titleOf(saved) || entry.title || '', link: saved.link || entry.link || null, parent: saved.parent || entry.parent || 0, modified: saved.modified_gmt || saved.modified || null };
    this.saveState(state);
    return { result, normalized, entry: state.items[rel], warnings: saved._warnings || [] };
  }

  // After an upload: points every reference to /wp-content/uploads/YYYY/MM/<filename> in the site's
  // .html files at the real uploaded path (WordPress picks the month folder and may rename duplicates).
  fixUploadPaths(filename, newPath) {
    const esc = filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:https?://[^"'\\s()]*?)?/wp-content/uploads/\\d{4}/\\d{2}/${esc}(?![\\w.-])`, 'g');
    const changed = [];
    const walk = dir => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const d of entries) {
        if (d.name.startsWith('.')) continue;
        const full = path.join(dir, d.name);
        if (d.isDirectory()) { walk(full); continue; }
        if (!/\.html$/i.test(d.name)) continue;
        const text = fs.readFileSync(full, 'utf8');
        const next = text.replace(re, m => (m === newPath ? m : newPath));
        if (next !== text) { fs.writeFileSync(full, next); changed.push(this.relOf(full)); }
      }
    };
    walk(this.root);
    return changed;
  }

  // Restores a tracked file to the site version, or deletes a new (untracked) file.
  // A renamed file goes back to its old name (site version); a new file is deleted.
  discard(rel) {
    const entry = this.entryOf(rel);
    if (entry) return this.writeLocal(rel, this.readBase(rel) ?? '');
    const from = this.renameSource(rel);
    if (!from) return this.removeLocal(rel);
    const state = this.loadState();
    this.writeLocal(from, this.readBase(from) ?? '');
    this.removeLocal(rel);
    const metaFrom = from.replace(/[^/]+$/, POST_META), metaNew = rel.replace(/[^/]+$/, POST_META);
    if (/\/index\.html$/.test(from) && state.items[metaFrom]) {
      if (this.readLocal(metaFrom) === null) this.writeLocal(metaFrom, this.readBase(metaFrom) ?? '');
      if (/\/index\.html$/.test(rel) && !state.items[metaNew]) this.removeLocal(metaNew);
    }
    if (state.renames) {
      delete state.renames[rel]; delete state.renames[metaNew];
      this.saveState(state);
    }
  }
}

// ---------- classic menus <-> JSON ----------
const MENU_ITEM_FIELDS = 'id,title,url,attr_title,description,type,object,object_id,parent,menu_order,target,classes,xfn,menus,status';
// Value sent to CF7 for one part; validates before anything reaches the site.
function formValue(part, format, text) {
  if (/^\s*\[object Object\]\s*$/.test(text)) throw new WpError(`El archivo (${part}) dice "[object Object]" (lo trajo mal una versión anterior). Usa Descartar y luego Traer para recuperarlo.`);
  if (format !== 'json') return text;
  try { return JSON.parse(text); } catch (e) { throw new WpError(`El JSON (${part}) no es válido: ${e.message}`); }
}
const cf7Warnings = errors => Object.entries(errors).map(([k, v]) => `${k}: ${[].concat(v).map(x => x.message || x).join('; ')}`);

const MENU_HELP = [
  'ORDEN: el de arriba va primero. Corta y pega un bloque { } para moverlo.',
  'SUBMENU: ponlo dentro de "children": [ ] del elemento padre.',
  'NUEVO LINK: { "title": "Texto", "url": "/ruta/" } SIN "id" (WordPress lo asigna al subir).',
  'NUEVA PAGINA: { "title": "", "object": "page", "object_id": 123 } (titulo vacio = el de la pagina).',
  'QUITAR: borra su bloque. No cambies ni copies los "id" que ya existen.',
  'OPCIONAL: "target": "_blank" (pestana nueva), "classes": "mi-clase".',
  'SUBIR: guarda y en WP Sync -> Subir este archivo.',
];

// Remote menu item -> the fields kept in the file.
function fromRemote(i) {
  const n = { id: i.id, title: (i.title && typeof i.title === 'object' ? (i.title.raw ?? i.title.rendered) : i.title) || '' };
  if (i.type === 'custom') n.url = i.url || '';
  else { n.type = i.type; n.object = i.object; n.object_id = i.object_id; n.url = i.url || ''; }
  if (i.target) n.target = i.target;
  const classes = [].concat(i.classes || []).filter(Boolean).join(' ');
  if (classes) n.classes = classes;
  if (i.attr_title) n.attr_title = i.attr_title;
  if (i.description) n.description = i.description;
  const xfn = [].concat(i.xfn || []).filter(Boolean).join(' ');
  if (xfn) n.xfn = xfn;
  return n;
}

function serializeMenu(menu, items) {
  const kids = new Map();
  for (const i of [...items].sort((a, b) => a.menu_order - b.menu_order)) {
    const p = items.some(x => x.id === i.parent) ? i.parent : 0; // orphans go to the top level
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(i);
  }
  const tree = i => { const n = fromRemote(i); const c = kids.get(i.id); if (c) n.children = c.map(tree); return n; };
  return JSON.stringify({ _ayuda: MENU_HELP, name: menu.name, locations: menu.locations || [], items: (kids.get(0) || []).map(tree) }, null, 2) + '\n';
}

// Fields sent to WordPress for one item (also used to compare with the current item).
function itemFields(n) {
  const custom = !n.object || n.object === 'custom' || n.type === 'custom';
  const f = { title: n.title || '' };
  if (custom) Object.assign(f, { type: 'custom', object: 'custom', url: n.url || '' });
  else Object.assign(f, { type: n.type || (n.object === 'category' || n.object === 'post_tag' ? 'taxonomy' : 'post_type'), object: n.object, object_id: Number(n.object_id) });
  f.target = n.target || '';
  f.classes = String(n.classes || '').split(/\s+/).filter(Boolean);
  f.attr_title = n.attr_title || '';
  f.description = n.description || '';
  f.xfn = String(n.xfn || '').split(/\s+/).filter(Boolean);
  return f;
}

// Parses + validates a menu file. flat = depth-first list with { parent (node|null), order }.
function parseMenu(text) {
  let doc;
  try { doc = JSON.parse(text); } catch (e) { throw new WpError(`El JSON del menú no es válido: ${e.message}`); }
  if (!doc || !Array.isArray(doc.items)) throw new WpError('El menú debe tener una lista "items".');
  const flat = [];
  const seen = new Set();
  const walk = (list, parent, where) => {
    if (!Array.isArray(list)) throw new WpError(`${where}: "children" debe ser una lista.`);
    list.forEach((n, i) => {
      const here = `${where} → elemento ${i + 1}${n && n.title ? ` ("${n.title}")` : ''}`;
      if (!n || typeof n !== 'object') throw new WpError(`${here}: no es un objeto.`);
      if (n.id != null) {
        if (!Number.isInteger(n.id)) throw new WpError(`${here}: "id" debe ser un número.`);
        if (seen.has(n.id)) throw new WpError(`${here}: el "id" ${n.id} está repetido.`);
        seen.add(n.id);
      }
      const custom = !n.object || n.object === 'custom' || n.type === 'custom';
      if (custom && !n.url) throw new WpError(`${here}: un enlace personalizado necesita "url".`);
      if (custom && !n.title) throw new WpError(`${here}: un enlace personalizado necesita "title".`);
      if (!custom && !Number(n.object_id)) throw new WpError(`${here}: falta "object_id" (id de la ${n.object}).`);
      const node = { ...n, parent, order: flat.length + 1 };
      flat.push(node);
      if (n.children) walk(n.children, node, here);
    });
  };
  walk(doc.items, null, 'Menú');
  return { name: doc.name, locations: Array.isArray(doc.locations) ? doc.locations : null, flat };
}

// Readable formatting for minified CSS (read-only copy): one declaration per line, nested indentation.
// Respects strings, comments and parentheses (url(data:...;...)).
function prettyCss(src) {
  let out = '', depth = 0, paren = 0, line = '';
  const pad = () => '  '.repeat(depth);
  const flush = () => { const t = line.trim(); if (t) out += pad() + t + '\n'; line = ''; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '*') { // comment: keep as-is on its own line
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      flush(); out += pad() + src.slice(i, stop).trim() + '\n'; i = stop - 1; continue;
    }
    if (c === '"' || c === "'") { // string
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      line += src.slice(i, j + 1); i = j; continue;
    }
    if (c === '(') paren++;
    if (c === ')') paren = Math.max(0, paren - 1);
    if (paren) { line += c; continue; }
    if (c === '{') { out += pad() + line.trim().replace(/\s+/g, ' ') + ' {\n'; line = ''; depth++; continue; }
    if (c === ';') { line += ';'; flush(); continue; }
    if (c === '}') { flush(); depth = Math.max(0, depth - 1); out += pad() + '}\n'; if (!depth) out += '\n'; continue; }
    if (c === '\n' || c === '\r' || c === '\t') { line += ' '; continue; }
    line += c;
  }
  flush();
  return out.replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

// Rewrites absolute links of one environment to the other (also JSON-escaped ones inside block attributes).
function swapSiteUrl(content, fromSite, toSite) {
  const a = new URL(fromSite), b = new URL(toSite);
  if (a.host === b.host) return content;
  let out = content;
  for (const proto of ['https:', 'http:']) {
    for (const [from, to] of [[`${proto}//${a.host}`, `${b.protocol}//${b.host}`], [`${proto}\\/\\/${a.host}`, `${b.protocol}\\/\\/${b.host}`]]) out = out.split(from).join(to);
  }
  return out;
}

const timeOf = m => (m ? Date.parse(/Z|[+-]\d\d:?\d\d$/.test(m) ? m : m + 'Z') || 0 : 0);

// For files tracked in several environments (stg/prd of one site, already pulled): copy the most
// recently modified version into the environments whose copy is older. Only plans; nothing is written
// or uploaded. Files with local edits are left alone.
function planLatest(repos) {
  const envs = repos.map(repo => ({ repo, cfg: repo.loadConfig(), state: repo.loadState() }));
  const byRel = new Map();
  for (const e of envs) for (const [rel, entry] of Object.entries(e.state.items)) {
    if (!byRel.has(rel)) byRel.set(rel, []);
    byRel.get(rel).push({ e, entry });
  }
  const plan = [], onlyIn = [], keptLocal = [], ties = [];
  for (const [rel, list] of [...byRel].sort((x, y) => x[0].localeCompare(y[0]))) {
    if (list.some(x => !x.entry.modified)) continue; // widgets / css carry no modification date
    if (list.length < envs.length) onlyIn.push({ rel, sites: list.map(x => x.e.cfg.site) });
    if (list.length < 2) continue;
    const sorted = [...list].sort((x, y) => timeOf(y.entry.modified) - timeOf(x.entry.modified));
    const newest = sorted[0];
    const src = norm(newest.e.repo.readBase(rel));
    for (const x of sorted.slice(1)) {
      const base = norm(x.e.repo.readBase(rel));
      const content = swapSiteUrl(src, newest.e.cfg.site, x.e.cfg.site);
      if (content === base) continue; // already the same
      if (timeOf(x.entry.modified) === timeOf(newest.entry.modified)) { ties.push(rel); continue; }
      const local = x.e.repo.readLocal(rel);
      if (local !== null && norm(local) !== base) { keptLocal.push({ rel, site: x.e.cfg.site }); continue; }
      plan.push({ rel, from: newest.e.repo, to: x.e.repo, fromSite: newest.e.cfg.site, toSite: x.e.cfg.site, content, fromModified: newest.entry.modified, toModified: x.entry.modified });
    }
  }
  return { plan, onlyIn, keptLocal, ties };
}

module.exports = { isPostType, findCategory, postAssetRefs, replaceAssetRefs, parsePostMeta, serializePostMeta, slugify, POST_META, hostBase, folderKey, sameSite, LOCAL_ONLY_MSG, serializeMenu, parseMenu, prettyCss, planLatest, swapSiteUrl, siteFolder, envOf, decodeEntities, siteLabel, MIME, isMediaFile, mediaSlug, altFromName, WpClient, WpError, SiteRepo, normalizeSite, folderNameForSite, isCreatable, checkInlineScripts, titleOf, norm, DEFAULT_TYPES, TEMPLATE_TYPES, META_DIR };
