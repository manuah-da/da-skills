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

  async listItems(type) {
    if (type.kind === 'widgets') return this.listWidgets();
    if (type.kind === 'customcss') return this.customCss();
    if (type.kind === 'menus') return this.listMenus();
    if (type.kind === 'cf7') return this.listForms();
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

  // Local changes: modified / deleted tracked files, and new .html files in the type folders.
  status() {
    const cfg = this.loadConfig();
    const state = this.loadState();
    const out = [];
    for (const [rel, entry] of Object.entries(state.items)) {
      const local = this.readLocal(rel);
      if (local === null) out.push({ rel, kind: 'deleted', entry });
      else if (!same(local, this.readBase(rel))) out.push({ rel, kind: 'modified', entry });
    }
    for (const type of cfg.types.filter(isCreatable)) {
      const folder = this.folderOf(type);
      const walk = dir => {
        let names;
        try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const d of names) {
          if (d.name.startsWith('.')) continue;
          const full = path.join(dir, d.name);
          if (d.isDirectory()) walk(full);
          else if (/\.html$/i.test(d.name)) {
            const rel = this.relOf(full);
            if (!state.items[rel]) out.push({ rel, kind: 'added', type });
          }
        }
      };
      walk(path.join(this.root, folder));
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
    return out.sort((a, b) => a.rel.localeCompare(b.rel));
  }

  // Assigns <folder>/<route>.html to every item, avoiding paths owned by something else.
  computePaths(type, items, state, used) {
    const byId = new Map(items.map(i => [i.id, i]));
    const owner = new Map(Object.entries(state.items).map(([rel, e]) => [rel, `${e.type}:${e.id}`]));
    const segment = i => safeSegment(i.slug) || `${i.status || 'item'}-${String(i.id).replace(/[^\w-]/g, '-')}`;
    const paths = new Map();
    for (const item of items) {
      const parts = [];
      const seen = new Set();
      for (let cur = item; cur && !seen.has(cur.id); cur = type.hierarchical ? byId.get(cur.parent) : null) {
        seen.add(cur.id);
        parts.unshift(segment(cur));
      }
      const key = `${type.slug}:${item.id}`;
      const taken = rel => used.has(rel) || (owner.has(rel) ? owner.get(rel) !== key : fs.existsSync(this.abs(rel)));
      let rel = item._rel || `${this.folderOf(type)}/${parts.join('/')}.html`;
      if (taken(rel)) rel = rel.replace(/(\.\w+)$/, `--${String(item.id).replace(/[^\w-]/g, '-')}$1`);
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
    const report = { added: [], updated: [], unchanged: 0, keptLocal: [], conflicts: [], moved: [], removed: [], keptRemoved: [], errors: [] };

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
          this.writeLocal(rel, remote); this.writeBase(rel, remote);
          next[rel] = entry; report.added.push(rel);
          continue;
        }
        const base = norm(this.readBase(oldRel));
        const localRaw = this.readLocal(oldRel);
        const local = localRaw === null ? null : norm(localRaw);
        const localChanged = local !== null && !same(local, base);
        const remoteChanged = !same(remote, base);
        const moving = oldRel !== rel;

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

    this.saveState({ items: next, pulledAt: new Date().toISOString() });
    // Local-only copies (Additional CSS) stay editable (older versions marked them read-only).
    for (const [rel, e] of Object.entries(next)) if (e.readOnly) { try { fs.chmodSync(this.abs(rel), 0o644); } catch { /* ignore */ } }
    return report;
  }

  // Uploads one file. Returns { result: 'pushed'|'created'|'conflict'|'skipped', ... }.
  async pushOne(client, rel, { force = false } = {}) {
    const cfg = this.loadConfig();
    const state = this.loadState();
    const localRaw = this.readLocal(rel);
    if (localRaw === null) return { result: 'skipped', message: 'El archivo no existe localmente (usa Descartar o Traer para recuperarlo; borrar en el sitio se hace desde el admin).' };
    const local = norm(localRaw);
    const entry = state.items[rel];

    if (entry) {
      const type = cfg.types.find(t => t.slug === entry.type);
      if (!type) return { result: 'skipped', message: `El tipo ${entry.type} ya no se sincroniza.` };
      if (entry.readOnly) return { result: 'skipped', message: LOCAL_ONLY_MSG };
      const base = norm(this.readBase(rel));
      if (same(local, base)) return { result: 'skipped', message: 'Sin cambios.' };
      const current = await client.getItem(type, entry.id);
      const remote = norm(current.content && current.content.raw);
      if (!same(remote, base) && !same(remote, local) && !force) return { result: 'conflict', remote, entry };
      const saved = type.kind === 'widgets' ? await client.saveWidget(entry, local)
        : type.kind === 'menus' ? await client.saveMenu(entry, local)
        : type.kind === 'cf7' ? await client.saveFormPart(entry, local)
          : await client.saveItem(type, entry.id, { content: local });
      return this.afterSave(state, rel, entry, saved, local, 'pushed');
    }

    const parts = rel.split('/');
    const cf7 = cfg.types.find(t => t.kind === 'cf7');
    if (cf7 && parts.length === 3 && parts[0] === 'forms') {
      if (parts[2] !== 'form.html') return { result: 'skipped', message: 'Para crear un formulario sube su form.html (las demás partes se mandan con él).' };
      return this.createForm(client, state, parts[1]);
    }
    const type = cfg.types.find(t => this.folderOf(t) === parts[0]);
    if (!type || !isCreatable(type)) return { result: 'skipped', message: 'Solo se pueden crear archivos nuevos dentro de una carpeta de páginas, entradas o bloques.' };
    const slug = parts[parts.length - 1].replace(/\.html$/i, '');
    let parent = 0;
    if (parts.length > 2) {
      if (!type.hierarchical) return { result: 'skipped', message: `${type.name} no admite subcarpetas.` };
      const parentEntry = state.items[parts.slice(0, -1).join('/') + '.html'];
      if (!parentEntry) return { result: 'skipped', message: 'Sube primero la página padre (el .html con el nombre de la carpeta).' };
      parent = parentEntry.id;
    }
    const title = titleFromContent(local) || slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    const fields = { title, content: local, status: type.slug === 'wp_block' ? 'publish' : 'draft' };
    if (type.slug !== 'wp_block') fields.slug = slug;
    if (parent) fields.parent = parent;
    const saved = await client.saveItem(type, null, fields);
    return this.afterSave(state, rel, { type: type.slug, id: saved.id }, saved, local, 'created');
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
  discard(rel) {
    const entry = this.entryOf(rel);
    if (!entry) return this.removeLocal(rel);
    this.writeLocal(rel, this.readBase(rel) ?? '');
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

module.exports = { hostBase, folderKey, sameSite, LOCAL_ONLY_MSG, serializeMenu, parseMenu, prettyCss, planLatest, swapSiteUrl, siteFolder, envOf, decodeEntities, siteLabel, MIME, isMediaFile, mediaSlug, altFromName, WpClient, WpError, SiteRepo, normalizeSite, folderNameForSite, isCreatable, checkInlineScripts, titleOf, norm, DEFAULT_TYPES, TEMPLATE_TYPES, META_DIR };
