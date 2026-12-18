'use strict';
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const { createPreviewServer } = require('./preview');
const { planMedia, webpTargets, inMediaFolder, splitMediaFolder, MEDIA_DIR, converterHtml, MAX_WIDTH, WEBP_QUALITY, mb } = require('./optimize');
const { isPostType, findCategory, slugify, postAssetRefs, replaceAssetRefs, folderKey, hostBase, MIME, LOCAL_ONLY_MSG, planLatest, siteFolder, decodeEntities, siteLabel, isMediaFile, mediaSlug, altFromName, WpClient, SiteRepo, normalizeSite, folderNameForSite, checkInlineScripts, norm, DEFAULT_TYPES, TEMPLATE_TYPES } = require('./core');

const sites = new Map(); // root folder -> SiteView
const remoteDocs = new Map(); // wpsync-remote uri -> content
let ctx, out, baseProvider;

const labels = new Map(); // normalized site URL -> "Site Name › Stg"
const host = site => labels.get(normalizeSite(site)) || new URL(site).host;

// Saves the site's public name into .wpsync/config.json the first time (no credentials, read-only).
async function ensureSiteName(repo) {
  const cfg = repo.loadConfig();
  if (!cfg || cfg.name) return;
  try {
    const name = decodeEntities((await new WpClient(cfg.site, '', '').siteInfo()).name);
    if (name) repo.saveConfig({ ...repo.loadConfig(), name });
  } catch (e) { log(`No se pudo leer el nombre de ${cfg.site}: ${e.message}`); }
}
const secretKey = site => `wpsync:${normalizeSite(site)}`;
const log = msg => out.appendLine(`[${new Date().toLocaleTimeString()}] ${msg}`);

// ---------- credentials ----------

async function askCredentials(site, user) {
  const u = await vscode.window.showInputBox({ title: `WP Sync · ${host(site)}`, prompt: 'Usuario de WordPress (nombre de usuario o email)', value: user || '', ignoreFocusOut: true });
  if (!u) return null;
  const p = await vscode.window.showInputBox({ title: `WP Sync · ${host(site)}`, prompt: 'Contraseña de aplicación (Usuarios → Perfil → Contraseñas de aplicación)', password: true, ignoreFocusOut: true });
  if (!p) return null;
  return { user: u.trim(), password: p.trim() };
}

async function getClient(site) {
  let creds = null;
  try { creds = JSON.parse((await ctx.secrets.get(secretKey(site))) || 'null'); } catch { /* ask again */ }
  if (!creds) {
    creds = await askCredentials(site);
    if (!creds) return null;
    await ctx.secrets.store(secretKey(site), JSON.stringify(creds));
  }
  return new WpClient(site, creds.user, creds.password);
}

async function showError(e, view) {
  log(`ERROR ${e.stack || e.message}`);
  const actions = e.status === 401 || e.status === 403 ? ['Cambiar credenciales', 'Ver registro'] : ['Ver registro'];
  const pick = await vscode.window.showErrorMessage(`WP Sync: ${e.message}`, ...actions);
  if (pick === 'Ver registro') out.show();
  if (pick === 'Cambiar credenciales' && view) await updateCredentials(view);
}

async function updateCredentials(view) {
  const site = view.repo.loadConfig().site;
  const creds = await askCredentials(site);
  if (!creds) return;
  try { await new WpClient(site, creds.user, creds.password).me(); }
  catch (e) { return showError(e); }
  await ctx.secrets.store(secretKey(site), JSON.stringify(creds));
  vscode.window.showInformationMessage(`WP Sync: credenciales guardadas para ${host(site)}.`);
}

// ---------- source control view per site ----------

const ICONS = { modified: 'diff-modified', added: 'diff-added', deleted: 'diff-removed', renamed: 'diff-renamed' };
const labelOf = c => (c.movedTo ? `Movido a ${c.movedTo}: cambiar de carpeta no se sube (regrésalo o hazlo en el admin)`
  : c.movedFrom ? `Movido desde ${c.movedFrom}: cambiar de carpeta no se sube (regrésalo o hazlo en el admin)`
  : c.kind === 'deleted' ? (c.trashable ? 'Borrado: al subir va a la papelera del sitio' : 'Borrado localmente (esto no se borra en el sitio; Descartar lo recupera)')
  : c.kind === 'renamed' ? `Renombrado: al subir cambia el slug (antes ${c.from})`
    : c.kind === 'added' ? 'Nuevo (al subir eliges borrador o publicado)' : 'Modificado');

class SiteView {
  constructor(root) {
    this.root = root;
    this.repo = new SiteRepo(root);
    const cfg = this.repo.loadConfig();
    labels.set(normalizeSite(cfg.site), siteLabel(cfg));
    this.sc = vscode.scm.createSourceControl('wpsync', host(cfg.site), vscode.Uri.file(root));
    this.sc.inputBox.visible = false;
    this.sc.quickDiffProvider = {
      provideOriginalResource: uri => (uri.scheme === 'file' && this.repo.isTracked(this.repo.relOf(uri.fsPath))) ? uri.with({ scheme: 'wpsync-base' }) : undefined,
    };
    this.changes = this.sc.createResourceGroup('changes', 'Cambios');
    this.added = this.sc.createResourceGroup('added', 'Nuevos');
    this.added.hideWhenEmpty = true;
    this.sc.statusBarCommands = [
      { command: 'wpsync.pull', title: '$(cloud-download) Traer', tooltip: `Traer cambios de ${host(cfg.site)}`, arguments: [root] },
      { command: 'wpsync.push', title: '$(cloud-upload) Subir', tooltip: `Subir cambios a ${host(cfg.site)}`, arguments: [root] },
    ];
    this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**/*')); // also folders (a deleted post folder)
    const later = () => this.scheduleRefresh();
    this.watcher.onDidChange(later); this.watcher.onDidCreate(later); this.watcher.onDidDelete(later);
    this.refresh();
  }

  get site() { return (this.repo.loadConfig() || {}).site || ''; }

  scheduleRefresh() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), 300);
  }

  refresh() {
    let list = [];
    try { list = this.repo.status(); } catch (e) { log(`No se pudo leer el estado de ${this.root}: ${e.message}`); }
    const toState = c => {
      const uri = vscode.Uri.file(this.repo.abs(c.rel));
      const base = vscode.Uri.file(this.repo.abs(c.from || c.rel)).with({ scheme: 'wpsync-base' });
      const command = c.kind === 'modified' || c.kind === 'renamed'
        ? { command: 'vscode.diff', title: 'Ver cambios', arguments: [base, uri, `${path.basename(c.rel)} (sitio ↔ local)`] }
        : { command: 'vscode.open', title: 'Abrir', arguments: [c.kind === 'deleted' ? base : uri] };
      return { resourceUri: uri, contextValue: c.kind, command, decorations: { iconPath: new vscode.ThemeIcon(ICONS[c.kind]), tooltip: `${labelOf(c)} · ${c.rel}`, strikeThrough: c.kind === 'deleted', faded: c.kind === 'deleted' } };
    };
    this.changes.resourceStates = list.filter(c => c.kind !== 'added').map(toState);
    this.added.resourceStates = list.filter(c => c.kind === 'added').map(toState);
    this.sc.count = list.length;
    this.list = list;
    return list;
  }

  fireBaseChanges() {
    for (const c of this.repo.status()) baseProvider.fire(vscode.Uri.file(this.repo.abs(c.rel)).with({ scheme: 'wpsync-base' }));
  }

  dispose() { this.watcher.dispose(); this.sc.dispose(); clearTimeout(this.timer); }
}

class BaseContentProvider {
  constructor() { this.emitter = new vscode.EventEmitter(); this.onDidChange = this.emitter.event; }
  fire(uri) { this.emitter.fire(uri); }
  provideTextDocumentContent(uri) {
    const file = uri.with({ scheme: 'file' }).fsPath;
    const view = viewForFile(file);
    return view ? view.repo.readBase(view.repo.relOf(file)) ?? '' : '';
  }
}

function addSite(root) {
  root = path.resolve(root);
  if (sites.has(root) || !SiteRepo.isSite(root)) return sites.get(root);
  const view = new SiteView(root);
  sites.set(root, view);
  vscode.commands.executeCommand('setContext', 'wpsync.hasSite', true);
  return view;
}

// Forget sites whose folder was moved or deleted while VS Code was open.
function pruneSites() {
  for (const [root, view] of sites) {
    if (SiteRepo.isSite(root)) continue;
    view.dispose();
    sites.delete(root);
  }
  vscode.commands.executeCommand('setContext', 'wpsync.hasSite', sites.size > 0);
}

// A file outside every site folder (e.g. "Water Werks/media/x.jpg" next to "Water Werks/stg"):
// the site in the closest parent folder, if there is only one.
function nearbyView(file) {
  for (let dir = path.dirname(path.resolve(file)); ; dir = path.dirname(dir)) {
    const near = [...sites.values()].filter(v => v.root.startsWith(dir + path.sep));
    if (near.length === 1) return near[0];
    if (near.length > 1 || path.dirname(dir) === dir) return null;
  }
}

async function discoverSites() {
  pruneSites();
  const roots = (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath);
  const found = await vscode.workspace.findFiles('**/.wpsync/config.json', '**/node_modules/**', 100);
  roots.push(...found.map(uri => path.dirname(path.dirname(uri.fsPath))));
  const fresh = [...new Set(roots.map(r => path.resolve(r)))].filter(r => !sites.has(r) && SiteRepo.isSite(r));
  await Promise.all(fresh.map(r => ensureSiteName(new SiteRepo(r)))); // names before the panel labels are created
  for (const r of fresh) addSite(r);
}

function viewForFile(file) {
  let best = null;
  for (const v of sites.values()) {
    const rel = v.repo.relOf(file);
    if (rel && !rel.startsWith('.wpsync') && (!best || v.root.length > best.root.length)) best = v;
  }
  return best;
}

// Commands get: a root string, a SourceControl, a resource group, resource state(s), a Uri, or nothing.
async function resolveView(arg) {
  pruneSites();
  if (typeof arg === 'string' && sites.has(arg)) return sites.get(arg);
  for (const v of sites.values()) {
    if (arg && (arg === v.sc || arg === v.changes || arg === v.added || (arg.rootUri && v.root === path.resolve(arg.rootUri.fsPath)))) return v;
  }
  const uri = arg && (arg.resourceUri || (arg instanceof vscode.Uri ? arg : null));
  const file = uri ? uri.fsPath : vscode.window.activeTextEditor?.document.uri.fsPath;
  const v = file && viewForFile(file);
  if (v) return v;
  if (sites.size === 1) return [...sites.values()][0];
  if (!sites.size) {
    const pick = await vscode.window.showInformationMessage('WP Sync: no hay ningún sitio conectado en esta carpeta.', 'Conectar sitio');
    if (pick) vscode.commands.executeCommand('wpsync.connect');
    return null;
  }
  const pick = await vscode.window.showQuickPick([...sites.values()].map(s => ({ label: host(s.site), description: s.root, view: s })), { placeHolder: 'Elige el sitio' });
  return pick && pick.view;
}

// Files a command applies to: selected resource states, explorer selection, or the active editor.
function selectedFiles(arg, all) {
  const items = Array.isArray(all) && all.length ? all : arg ? [arg] : [];
  const files = items.map(i => (i.resourceUri || (i instanceof vscode.Uri ? i : null))).filter(Boolean).map(u => u.fsPath);
  if (!files.length && vscode.window.activeTextEditor) files.push(vscode.window.activeTextEditor.document.uri.fsPath);
  return files;
}

// ---------- commands ----------

async function cmdConnect() {
  const ws = vscode.workspace.workspaceFolders?.[0];
  if (!ws) return vscode.window.showErrorMessage('WP Sync: abre primero una carpeta (Archivo → Abrir carpeta).');
  const siteIn = await vscode.window.showInputBox({
    title: 'WP Sync · Conectar sitio', prompt: 'URL del sitio WordPress', placeHolder: 'https://misitio.wpenginepowered.com', ignoreFocusOut: true,
    validateInput: v => { try { normalizeSite(v); return v.trim() ? null : 'Escribe la URL'; } catch { return 'URL no válida'; } },
  });
  if (!siteIn) return;
  const site = normalizeSite(siteIn);
  const creds = await askCredentials(site);
  if (!creds) return;
  const client = new WpClient(site, creds.user, creds.password);

  let me, types;
  try {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Conectando con ${host(site)}…` }, async () => {
      me = await client.me();
      types = await client.listTypes();
      const counts = await Promise.all(types.map(t => client.countItems(t)));
      types = types.map((t, i) => ({ ...t, count: counts[i] })).filter(t => t.count !== null);
    });
  } catch (e) { return showError(e); }
  log(`Conectado a ${site} como ${me.name} (${(me.roles || []).join(', ')})`);

  const picks = await vscode.window.showQuickPick(
    types.map(t => ({ label: t.name, description: `${t.restBase} · ${t.count} elementos`, picked: DEFAULT_TYPES.includes(t.slug) && t.count > 0, type: t })),
    { title: `Conectado como ${me.name}. ¿Qué quieres traer?`, canPickMany: true, ignoreFocusOut: true },
  );
  if (!picks || !picks.length) return;

  // Folder = "<Site Name>/prd" (own domain) or "<Site Name>/stg" (hosting/staging domain).
  let name = '';
  try { name = decodeEntities((await client.siteInfo()).name); } catch { /* falls back to the host */ }
  let [base, env] = siteFolder(name, site);
  // stg and prd of the same site share one parent folder: reuse an existing one with the same name.
  try {
    const twin = fs.readdirSync(ws.uri.fsPath, { withFileTypes: true }).find(d => d.isDirectory() && [folderKey(base), folderKey(hostBase(site))].includes(folderKey(d.name)));
    if (twin) base = twin.name;
  } catch { /* new workspace */ }
  let folder = path.join(base, env);
  let root = path.join(ws.uri.fsPath, folder);
  let existing = new SiteRepo(root).loadConfig();
  if (existing && normalizeSite(existing.site) !== site) {
    // Another site with the same name and environment already lives there.
    folder = path.join(base, `${env}-${new URL(site).hostname.split('.')[0]}`);
    root = path.join(ws.uri.fsPath, folder);
    existing = new SiteRepo(root).loadConfig();
    if (existing && normalizeSite(existing.site) !== site) return vscode.window.showErrorMessage(`WP Sync: ${folder} ya está conectada a ${existing.site}.`);
  }
  if (!existing && fs.existsSync(root) && fs.readdirSync(root).length) {
    const ok = await vscode.window.showWarningMessage(`La carpeta ${folder} ya tiene archivos. Los archivos .html que coincidan con páginas del sitio no se sobrescriben (se guardan con otro nombre). ¿Continuar?`, { modal: true }, 'Continuar');
    if (!ok) return;
  }
  log(`Carpeta de ${site}: ${folder}`);
  const repo = new SiteRepo(root);
  repo.init({ site, name, types: picks.map(p => { const { count, ...t } = p.type; return t; }) });
  await ctx.secrets.store(secretKey(site), JSON.stringify(creds));
  const view = addSite(root);
  await pull(view, client);
}

async function pull(view, client) {
  client = client || await getClient(view.site);
  if (!client) return;
  const dirty = vscode.workspace.textDocuments.filter(d => d.isDirty && viewForFile(d.uri.fsPath) === view);
  if (dirty.length) {
    const pick = await vscode.window.showWarningMessage(`Hay ${dirty.length} archivo(s) sin guardar. Guárdalos antes de traer cambios.`, { modal: true }, 'Guardar y traer');
    if (!pick) return;
    for (const d of dirty) await d.save();
  }
  const before = new Map();
  for (const rel of Object.keys(view.repo.loadState().items)) before.set(rel, view.repo.readLocal(rel));
  let report;
  try {
    report = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Trayendo ${host(view.site)}`, cancellable: false }, p => view.repo.pull(client, msg => p.report({ message: msg })));
  } catch (e) { return showError(e, view); }
  view.refresh();
  view.fireBaseChanges();

  const lines = [];
  if (report.added.length) lines.push(`${report.added.length} nuevos`);
  if (report.updated.length) lines.push(`${report.updated.length} actualizados`);
  if (report.moved.length) lines.push(`${report.moved.length} movidos (cambió el slug o la carpeta)`);
  if (report.linked.length) lines.push(`${report.linked.length} posts locales ligados al post del sitio con ese slug (tu versión quedó en Cambios)`);
  if (report.removed.length) lines.push(`${report.removed.length} quitados (ya no están en el sitio)`);
  if (report.keptLocal.length) lines.push(`${report.keptLocal.length} con cambios locales conservados`);
  log(`Traer ${view.site}: ${JSON.stringify(report, null, 1)}`);
  const summary = lines.length ? lines.join(', ') : 'todo estaba al día';
  if (report.conflicts.length || report.keptRemoved.length || report.errors.length) {
    const parts = [];
    if (report.conflicts.length) parts.push(`${report.conflicts.length} archivo(s) cambiaron en el sitio y también aquí; se conservó tu versión: ${report.conflicts.join(', ')}. Al subirlos te preguntará qué hacer.`);
    if (report.keptRemoved.length) parts.push(`${report.keptRemoved.length} archivo(s) ya no existen en el sitio pero tenían cambios locales; ahora aparecen como Nuevos: ${report.keptRemoved.join(', ')}`);
    if (report.errors.length) parts.push(`Errores: ${report.errors.join('; ')}`);
    const pick = await vscode.window.showWarningMessage(`WP Sync: ${summary}. ${parts.join(' ')}`, 'Ver registro');
    if (pick) out.show();
  } else {
    const changed = [...report.updated, ...report.added];
    const pick = await vscode.window.showInformationMessage(`WP Sync (${host(view.site)}): ${summary}.`, ...(changed.length ? ['Ver qué cambió'] : []));
    if (pick) await showPulledChanges(view, changed, before);
  }
}

// After "Traer": pick a file that came from the site and see it before ↔ after.
async function showPulledChanges(view, rels, before) {
  for (;;) {
    const pick = await vscode.window.showQuickPick(rels.map(rel => ({ label: rel, description: before.get(rel) == null ? 'nuevo' : 'actualizado', rel })), { placeHolder: 'Archivos que cambiaron en el sitio (Esc para cerrar)' });
    if (!pick) return;
    const old = before.get(pick.rel);
    if (old == null) { await vscode.window.showTextDocument(vscode.Uri.file(view.repo.abs(pick.rel)), { preview: true }); continue; }
    const uri = vscode.Uri.from({ scheme: 'wpsync-remote', path: '/' + pick.rel, query: 'before-' + Date.now() });
    remoteDocs.set(uri.toString(), old);
    await vscode.commands.executeCommand('vscode.diff', uri, vscode.Uri.file(view.repo.abs(pick.rel)), `${path.basename(pick.rel)} (antes ↔ lo que trajo del sitio)`);
  }
}

// Right-click a folder → "Traer cambios del sitio": the site it belongs to, or every site inside it
// (e.g. "Water Werks Boat Sales" with stg/ and prd/).
async function cmdPullFolder(arg) {
  pruneSites();
  const uri = arg && (arg.resourceUri || (arg instanceof vscode.Uri ? arg : null));
  if (!uri) { const v = await resolveView(arg); if (v) await pull(v); return; }
  const folder = path.resolve(uri.fsPath);
  const owner = [...sites.values()].find(v => v.root === folder) || viewForFile(folder);
  const views = owner ? [owner] : [...sites.values()].filter(v => v.root.startsWith(folder + path.sep));
  if (!views.length) return vscode.window.showInformationMessage('WP Sync: esta carpeta no tiene ningún sitio conectado.');
  for (const v of views) await pull(v);
}

async function push(view, rels, { confirm = true } = {}) {
  for (const d of vscode.workspace.textDocuments) if (d.isDirty && viewForFile(d.uri.fsPath) === view) await d.save();
  const status = new Map(view.refresh().map(c => [c.rel, c]));
  const localOnly = r => !!(status.get(r) && status.get(r).entry && status.get(r).entry.readOnly);
  // post.json of a new or renamed post goes up with its index.html
  const owner = r => (status.has(r) || !/\/post\.json$/.test(r) ? r : r.replace(/post\.json$/, 'index.html'));
  const asked = rels;
  rels = [...new Set((rels || [...status.keys()]).map(owner))].filter(r => status.has(r));
  if (!confirm) rels = rels.filter(r => status.get(r).kind !== 'deleted'); // saving never sends anything to the trash
  if (rels.some(localOnly)) {
    if (asked && rels.every(localOnly)) return showLocalOnlyNotice(view);
    rels = rels.filter(r => !localOnly(r)); // "Subir todo" skips the local-only Additional CSS
  }
  const kind = r => status.get(r).kind;
  const keep = rels.filter(r => kind(r) === 'deleted' && !status.get(r).trashable); // forms, menus… are not deleted from here
  rels = rels.filter(r => !keep.includes(r));
  if (!rels.length) {
    if (keep.length) return vscode.window.showInformationMessage(`WP Sync: ${keep.join(', ')} no se borra desde aquí (se borra en el admin). Usa Descartar para recuperar el archivo.`);
    return vscode.window.showInformationMessage('WP Sync: no hay cambios para subir.');
  }

  const cfg = view.repo.loadConfig();
  const typeOf = slug => cfg.types.find(t => t.slug === slug);
  const postType = cfg.types.find(isPostType);
  const postsDir = postType ? view.repo.folderOf(postType) : null;
  const isPost = r => !!postsDir && r.startsWith(postsDir + '/');
  let toTrash = rels.filter(r => kind(r) === 'deleted').sort((a, b) => b.split('/').length - a.split('/').length); // children first
  const renamed = rels.filter(r => kind(r) === 'renamed');
  const modified = rels.filter(r => kind(r) === 'modified');
  const moved = rels.filter(r => status.get(r).movedFrom); // another parent folder: not supported
  rels = rels.filter(r => !moved.includes(r));
  if (!rels.length) return vscode.window.showWarningMessage(`WP Sync: ${moved.map(r => `${r} (movido desde ${status.get(r).movedFrom})`).join(', ')}: cambiar de carpeta (de página padre) no se sube. Regrésalo a su carpeta y hazlo en el admin.`);
  const created = rels.filter(r => kind(r) === 'added');
  const newItems = created.filter(r => !r.startsWith('forms/') && status.get(r).type.slug !== 'wp_block');
  const newPosts = newItems.filter(isPost);
  const drafts = [...modified, ...renamed].filter(r => view.repo.canPublish(status.get(r).entry, typeOf(status.get(r).entry.type)));
  const ampFiles = rels.filter(r => kind(r) !== 'deleted' && checkInlineScripts(view.repo.readLocal(r) || '').length);
  // Post folders with images still in assets/: they go to the media library first.
  const postDirs = [...new Set(rels.filter(r => isPost(r) && kind(r) !== 'deleted' && r.split('/').length === 3).map(r => path.posix.dirname(r)))];
  const withAssets = postDirs.map(dir => ({ dir, refs: postAssetRefs(view.repo.readLocal(`${dir}/index.html`), view.repo.readLocal(`${dir}/post.json`)).refs })).filter(a => a.refs.size);
  // post.json of live posts that go up with this upload (edited, or moved along with a renamed folder)
  const metaRels = [
    ...modified.filter(r => isPost(r) && /\/post\.json$/.test(r)),
    ...renamed.filter(r => isPost(r) && r.split('/').length === 3).map(postJsonOf).filter(r => view.repo.readLocal(r) !== null),
  ];

  const opts = { status: null, categories: null, publish: false };
  let client = null;
  let newCats = [];
  const catChanges = [];
  if (confirm) {
    // Borrador o publicado: for new pages/posts and for drafts being uploaded.
    if (newItems.length || drafts.length) {
      const what = [newItems.length ? `${newItems.length} nuevo(s)` : '', drafts.length ? `${drafts.length} en borrador` : ''].filter(Boolean).join(', ');
      const pick = await vscode.window.showQuickPick([
        { label: '$(edit) Borrador', value: 'draft', detail: 'Los nuevos se crean como borrador; los borradores siguen así.' },
        { label: '$(globe) Publicado', value: 'publish', detail: 'Se publican los nuevos y los que estaban en borrador.' },
      ], { title: `WP Sync · ¿Borrador o publicado? (${what})`, placeHolder: [...newItems, ...drafts].join(', '), ignoreFocusOut: true });
      if (!pick) return;
      opts.status = pick.value;
      opts.publish = pick.value === 'publish';
    }
    if (newPosts.length || metaRels.length) {
      client = await getClient(view.site);
      if (!client) return;
      let cats;
      try { cats = await client.categories(); } catch (e) { return showError(e, view); }
      const names = new Map();
      if (newPosts.length) {
        const picked = await askPostCategories(view, cats, newPosts, names);
        if (picked === undefined) return;
        opts.categories = picked;
      }
      const label = list => list.map(s => catLabel(cats, s)).join(', ') || 'la del sitio por defecto';
      for (const r of metaRels.filter(x => modified.includes(x))) {
        const was = postJsonCats(view.repo.readBase(r)), now = postJsonCats(view.repo.readLocal(r));
        if (label(was) !== label(now)) catChanges.push(`${path.posix.dirname(r)}: ${label(was)} → ${label(now)}`);
      }
      const refs = [
        ...(opts.categories || newPosts.filter(r => r.split('/').length === 3).flatMap(r => postJsonCats(view.repo.readLocal(postJsonOf(r))))),
        ...metaRels.flatMap(r => postJsonCats(view.repo.readLocal(r))),
      ];
      newCats = await newCategories(cats, refs, names);
      if (newCats === undefined) return;
    }
    const sec = (title, list) => (list.length ? `${title}\n${list.map(x => '  ' + x).join('\n')}\n\n` : '');
    const stateWord = opts.status === 'publish' ? 'publicados' : 'como borrador';
    let detail = sec('Cambios:', modified)
      + sec('Renombrados (cambia el slug y la URL):', renamed.map(r => `${status.get(r).from} → ${r}`))
      + sec(opts.status ? `Nuevos (${stateWord}):` : 'Nuevos:', created)
      + (newPosts.length ? `Categoría de los posts nuevos: ${opts.categories === null ? 'la de cada post.json' : opts.categories.join(', ') || 'la del sitio por defecto'}\n\n` : '')
      + sec('Categorías nuevas (se crean en el sitio antes de subir):', newCats.map(c => `${c.name} (${c.slug})`))
      + sec('Cambian de categoría:', catChanges)
      + sec('Se publican (estaban en borrador):', opts.publish ? drafts : [])
      + sec('Imágenes de assets/ que se suben a la biblioteca (WebP; luego van a la Papelera de Windows):', withAssets.map(a => `${a.dir}: ${a.refs.size}`))
      + sec('A la PAPELERA del sitio (se restauran en WordPress → Papelera):', toTrash)
      + sec('No se borran desde aquí (se borran en el admin):', keep.filter(r => !status.get(r).movedTo))
      + sec('No se suben (movidos a otra carpeta; cambiar de página padre se hace en el admin):', moved.map(r => `${status.get(r).movedFrom} → ${r}`));
    if (ampFiles.length) detail += `Aviso: ${ampFiles.join(', ')} tiene(n) "&" dentro de un <script>; WordPress lo convierte en &#038; y el script puede fallar.`;
    const others = rels.length - toTrash.length;
    const buttons = !toTrash.length ? ['Subir'] : others ? ['Subir y mandar a la papelera', 'Subir sin borrar'] : ['Mandar a la papelera'];
    const msg = !toTrash.length ? `¿Subir ${rels.length} cambio(s) a ${host(view.site)}?`
      : others ? `¿Subir ${others} cambio(s) y mandar ${toTrash.length} a la papelera de ${host(view.site)}?`
        : `¿Mandar ${toTrash.length} a la papelera de ${host(view.site)}?`;
    const pick = await vscode.window.showWarningMessage(msg, { modal: true, detail: detail.trim() }, ...buttons);
    if (!pick) return;
    if (pick === 'Subir sin borrar') { rels = rels.filter(r => !toTrash.includes(r)); toTrash = []; }
  }

  client = client || await getClient(view.site);
  if (!client) return;
  const done = [], normalized = [], warnings = [], relinks = [], trashed = [];
  const skipped = [...keep.map(r => (status.get(r).movedTo ? `${r}: movido a ${status.get(r).movedTo}; cambiar de carpeta no se sube` : `${r}: no se borra desde aquí`)), ...moved.map(r => `${r}: movido desde ${status.get(r).movedFrom}; cambiar de carpeta no se sube`)];
  const failedDirs = new Set();
  const madeCats = [];
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Subiendo a ${host(view.site)}` }, async p => {
    for (const c of newCats) {
      p.report({ message: `categoría ${c.name}` });
      try { const made = await client.createCategory(c.name, c.slug); madeCats.push(made.name || c.name); log(`categoría creada: ${made.name || c.name} (${made.slug}, id ${made.id})`); }
      catch (e) { skipped.push(`categoría ${c.name}: ${e.message}`); log(`ERROR categoría ${c.name}: ${e.message}`); }
    }
    for (const a of withAssets) {
      p.report({ message: `${a.dir}: imágenes` });
      try { const n = await uploadPostAssets(view, client, a.dir); log(`${a.dir}: ${n} imagen(es) en la biblioteca`); }
      catch (e) { failedDirs.add(a.dir); skipped.push(`${a.dir}: imágenes (${e.message})`); log(`ERROR ${a.dir}: ${e.message}`); }
    }
    const order = [...renamed, ...modified, ...created.sort(), ...toTrash].filter(r => !failedDirs.has(path.posix.dirname(r)));
    for (const rel of order) {
      p.report({ message: rel });
      const o = { status: opts.status, publish: opts.publish, categories: newPosts.includes(rel) ? opts.categories : null };
      try {
        let res = await view.repo.pushOne(client, rel, o);
        if (res.result === 'conflict') {
          const pick = await vscode.window.showWarningMessage(`${rel} cambió en el sitio desde la última vez que lo trajiste.`, { modal: true, detail: 'Sobrescribir reemplaza la versión del sitio por la tuya. Ver diferencias abre el sitio contra tu archivo (luego puedes copiar lo que falte y volver a subir).' }, 'Ver diferencias', 'Sobrescribir el sitio');
          if (pick === 'Sobrescribir el sitio') res = await view.repo.pushOne(client, rel, { ...o, force: true });
          else {
            if (pick === 'Ver diferencias') await openRemoteDiff(view, rel, res.remote);
            skipped.push(`${rel} (conflicto)`);
            continue;
          }
        }
        if (res.result === 'skipped') { skipped.push(`${rel}: ${res.message}`); continue; }
        if (res.result === 'trashed') { trashed.push(rel); log(`papelera ${rel} (id ${res.entry.id})`); continue; }
        if (res.result === 'renamed') {
          done.push(`${res.from} → ${res.rel}`);
          if (res.movedChildren) log(`Páginas hijas movidas: ${res.movedChildren}`);
          if (res.oldLink && res.newLink && res.oldLink !== res.newLink) relinks.push({ oldLink: res.oldLink, newLink: res.newLink, children: !!(typeOf(res.entry.type) || {}).hierarchical });
        } else if (res.result === 'created') {
          const st = res.entry.status === 'publish' ? 'publicado' : res.entry.status === 'future' ? 'programado' : 'borrador';
          done.push(res.entry.formId ? `${res.rel} (formulario nuevo, id ${res.entry.formId})` : `${res.rel || rel} (${st}, id ${res.entry.id}${res.slugChanged ? `, slug ${res.slugChanged}` : ''})`);
        } else done.push(rel);
        if (res.normalized && res.result !== 'created') normalized.push(res.rel || rel);
        for (const w of res.warnings || []) warnings.push(`${rel}: ${w}`);
        log(`${res.result} ${res.rel || rel} → ${res.entry.link || res.entry.id}`);
      } catch (e) {
        skipped.push(`${rel}: ${e.message}`);
        log(`ERROR ${rel}: ${e.message}`);
        if (e.status === 401 || e.status === 403) { await showError(e, view); break; }
      }
    }
  });
  view.refresh();
  view.fireBaseChanges();
  if (skipped.length) log(`No subidos:\n  ${skipped.join('\n  ')}`);
  if (warnings.length) {
    log(`Avisos:\n  ${warnings.join('\n  ')}`);
    vscode.window.showWarningMessage(`WP Sync: se subió, pero hay ${warnings.length} aviso(s): ${warnings.join('; ')}`, 'Ver registro')
      .then(pick => { if (pick) out.show(); });
  }
  let msg = `WP Sync: ${done.length} subido(s)`;
  if (trashed.length) msg += `, ${trashed.length} a la papelera del sitio`;
  if (madeCats.length) msg += `; categoría(s) nueva(s): ${madeCats.join(', ')}`;
  if (normalized.length) msg += `. WordPress ajustó el contenido de ${normalized.join(', ')} y se actualizó tu archivo`;
  if (skipped.length) {
    if (await vscode.window.showWarningMessage(`${msg}. ${skipped.length} sin subir: ${skipped.join('; ')}`, 'Ver registro')) out.show();
  } else vscode.window.showInformationMessage(`${msg}.`);
  if (relinks.length) await offerRelink(view, relinks);
}

// After a slug change: local files that still link to the old URL can be updated (they stay in Cambios to upload).
async function offerRelink(view, relinks) {
  const hits = new Map();
  for (const r of relinks) for (const h of view.repo.relink(r.oldLink, null, r)) hits.set(h.rel, (hits.get(h.rel) || 0) + h.count);
  if (!hits.size) return;
  const urls = relinks.map(r => `${new URL(r.oldLink).pathname} → ${new URL(r.newLink).pathname}`).join('\n');
  const pick = await vscode.window.showWarningMessage(`${hits.size} archivo(s) tienen links a la URL vieja. ¿Actualizarlos?`, { modal: true, detail: `${urls}\n\n${[...hits].map(([rel, n]) => `  ${rel} (${n})`).join('\n')}\n\nSolo cambian tus archivos locales: quedan en Cambios para que los subas.` }, 'Actualizar links');
  if (!pick) return;
  for (const r of relinks) view.repo.relink(r.oldLink, r.newLink, r);
  view.refresh();
  log(`Links actualizados:\n  ${urls.split('\n').join('\n  ')}\n  en ${[...hits.keys()].join(', ')}`);
  vscode.window.showInformationMessage(`WP Sync: links actualizados en ${hits.size} archivo(s). Revísalos en Cambios y súbelos.`);
}

const isSlug = s => /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(s);
const titleFromSlug = s => s.split(/[-_]/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
const catLabel = (cats, ref) => { const c = findCategory(cats, ref); return c ? c.slug : ref; };
// "categories" of a post.json (local or base copy), [] if it can't be read.
function postJsonCats(text) {
  try {
    const c = JSON.parse(text || '{}').categories;
    return Array.isArray(c) ? c.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()) : [];
  } catch { return []; }
}
const postJsonOf = rel => `${path.posix.dirname(rel)}/post.json`;

// Category for the new posts of one upload: the site's categories, with the ones in post.json checked;
// the ones that don't exist yet are listed too (created when uploading), plus "Crear categoría nueva…".
// Returns refs (slugs/names), null (= each post.json) or undefined (cancelled). `names`: slug → name typed here.
async function askPostCategories(view, cats, rels, names) {
  const wanted = rels.map(rel => (rel.split('/').length === 3 ? postJsonCats(view.repo.readLocal(postJsonOf(rel))) : []));
  const all = [...new Set(wanted.flat())];
  const missing = all.filter(s => !findCategory(cats, s));
  const checked = new Set(all.map(s => findCategory(cats, s)).filter(Boolean).map(c => c.id));
  if (new Set(wanted.map(w => w.map(s => catLabel(cats, s)).sort().join(','))).size > 1) {
    const how = await vscode.window.showQuickPick([
      { label: 'Usar la de cada post.json', value: 'each', detail: missing.length ? `No existen en el sitio: ${missing.join(', ')} (te pide su nombre y se crean al subir)` : '' },
      { label: 'Elegir una para todos', value: 'pick' },
    ], { title: `WP Sync · Los ${rels.length} posts nuevos traen categorías distintas`, ignoreFocusOut: true });
    if (!how) return undefined;
    if (how.value === 'each') return null;
  }
  const NEW = '\u0000new';
  const picks = await vscode.window.showQuickPick([
    ...cats.map(c => ({ label: decodeEntities(c.name || c.slug), description: c.slug, picked: checked.has(c.id), ref: c.slug })),
    ...missing.map(s => ({ label: isSlug(s) ? titleFromSlug(s) : s, description: `${s} · no existe: se crea al subir`, picked: true, ref: s })),
    { label: '$(add) Crear categoría nueva…', ref: NEW, alwaysShow: true },
  ], { title: `WP Sync · Categoría de ${rels.length} post(s) nuevo(s)`, placeHolder: 'Marca una o varias (ninguna = la categoría por defecto del sitio)', canPickMany: true, ignoreFocusOut: true });
  if (!picks) return undefined;
  const out = picks.filter(p => p.ref !== NEW).map(p => p.ref);
  if (picks.some(p => p.ref === NEW)) {
    const name = await vscode.window.showInputBox({ title: 'WP Sync · Categoría nueva', prompt: 'Nombre como se verá en el sitio (se crea al subir)', ignoreFocusOut: true, validateInput: v => (slugify(v) ? null : 'Escribe un nombre') });
    if (name === undefined) return undefined;
    const slug = slugify(name);
    if (!findCategory(cats, slug)) names.set(slug, name.trim());
    out.push(slug);
  }
  return out;
}

// Categories used by this upload that don't exist on the site: asks the name of each one (Esc = cancel
// the upload). Returns [{ name, slug }] to create before the posts go up, or undefined.
async function newCategories(cats, refs, names) {
  const out = [];
  for (const ref of new Set(refs)) {
    if (findCategory(cats, ref)) continue;
    const slug = isSlug(ref) ? ref : slugify(ref);
    if (!slug || out.some(c => c.slug === slug)) continue;
    let name = names.get(slug);
    if (!name) {
      name = await vscode.window.showInputBox({
        title: `WP Sync · La categoría "${ref}" no existe en el sitio`,
        prompt: `Se crea al subir (slug ${slug}). Nombre como se verá en el sitio; Esc = cancelar la subida.`,
        value: isSlug(ref) ? titleFromSlug(ref) : ref, ignoreFocusOut: true, validateInput: v => (v.trim() ? null : 'Escribe un nombre'),
      });
      if (name === undefined) return undefined;
    }
    out.push({ name: name.trim(), slug });
  }
  return out;
}

// Images of one post folder (assets/…, used in index.html or as "featured" in post.json) go to the media
// library as WebP named <slug>-<file>; the files then point at the uploaded paths. Returns how many.
async function uploadPostAssets(view, client, dir) {
  const repo = view.repo;
  const htmlRel = `${dir}/index.html`, metaRel = `${dir}/post.json`;
  const html = repo.readLocal(htmlRel) || '';
  const metaText = repo.readLocal(metaRel);
  const { refs } = postAssetRefs(html, metaText);
  const items = [...refs].map(([ref, alt]) => ({ ref, alt, file: path.join(repo.abs(dir), ...ref.replace(/^\.\//, '').split('/')) }));
  const missing = items.filter(i => !fs.existsSync(i.file));
  if (missing.length) throw new Error(`faltan ${missing.map(i => i.ref).join(', ')}`);
  const files = [...new Set(items.map(i => i.file))];
  const plan = planMedia(files.map(file => ({ file, size: fs.statSync(file).size })));
  if (plan.blocked.length) throw new Error(plan.blocked.map(b => `${path.basename(b.file)}: ${b.reason}`).join('; '));
  const converted = await convertImages(plan.convert, webpTargets(plan.convert, f => fs.existsSync(f)));
  const slug = path.posix.basename(dir);
  const map = new Map();
  const uploaded = [];
  for (const i of items) {
    const out = converted.has(i.file) ? converted.get(i.file).out : i.file;
    const name = `${slug}-${path.basename(out)}`;
    const existing = await client.findMedia(mediaSlug(name)); // a rerun reuses what already went up
    const data = existing || await client.uploadMedia(fs.readFileSync(out), name, { alt: i.alt || altFromName(name) });
    map.set(i.ref, client.uploadPath(data.source_url));
    uploaded.push(out);
    log(`${existing ? 'existe ' : 'subido '} ${dir}/${i.ref} → ${data.source_url}`);
  }
  repo.writeLocal(htmlRel, replaceAssetRefs(html, map));
  if (metaText !== null) repo.writeLocal(metaRel, replaceAssetRefs(metaText, map));
  for (const f of new Set(uploaded)) {
    try { await vscode.workspace.fs.delete(vscode.Uri.file(f), { useTrash: true }); } catch (e) { log(`No se pudo mandar a la Papelera ${f}: ${e.message}`); }
  }
  try { fs.rmdirSync(path.join(repo.abs(dir), 'assets')); } catch { /* not empty */ }
  return map.size;
}

async function openRemoteDiff(view, rel, remote) {
  const uri = vscode.Uri.from({ scheme: 'wpsync-remote', path: '/' + rel, query: String(Date.now()) });
  remoteDocs.set(uri.toString(), remote);
  await vscode.commands.executeCommand('vscode.diff', uri, vscode.Uri.file(view.repo.abs(rel)), `${path.basename(rel)} (versión actual del sitio ↔ local)`);
}

async function cmdPushFiles(arg, all) {
  const files = selectedFiles(arg, all);
  const view = await resolveView(arg);
  if (!view) return;
  const rels = files.map(f => view.repo.relOf(f)).filter(Boolean);
  if (!rels.length) return vscode.window.showInformationMessage('WP Sync: ese archivo no pertenece a un sitio conectado.');
  await push(view, rels);
}

// Right-click a folder → "Subir carpeta al sitio": every change inside it (posts/ = all new and edited posts).
async function cmdPushFolder(arg) {
  pruneSites();
  const uri = arg && (arg.resourceUri || (arg instanceof vscode.Uri ? arg : null));
  if (!uri) { const v = await resolveView(arg); if (v) await push(v, null); return; }
  const folder = path.resolve(uri.fsPath);
  const own = [...sites.values()].find(v => v.root === folder);
  const view = own || viewForFile(folder);
  if (!view) {
    const inside = [...sites.values()].filter(v => v.root.startsWith(folder + path.sep));
    if (!inside.length) return vscode.window.showInformationMessage('WP Sync: esta carpeta no tiene ningún sitio conectado.');
    for (const v of inside) await push(v, null);
    return;
  }
  const rel = own ? '' : view.repo.relOf(folder);
  const within = r => !rel || r === rel || r.startsWith(rel + '/');
  const rels = view.refresh().filter(c => within(c.rel) || (c.from && within(c.from))).map(c => c.rel);
  if (!rels.length) return vscode.window.showInformationMessage(`WP Sync: no hay cambios en ${rel || host(view.site)}.`);
  await push(view, rels);
}

async function cmdDiscard(arg, all) {
  const view = await resolveView(arg);
  if (!view) return;
  const rels = selectedFiles(arg, all).map(f => view.repo.relOf(f)).filter(Boolean);
  if (!rels.length) return;
  const renamed = new Set(view.refresh().filter(c => c.kind === 'renamed').map(c => c.rel));
  const untracked = rels.filter(r => !view.repo.isTracked(r) && !renamed.has(r));
  const back = rels.filter(r => renamed.has(r));
  const msg = `¿Descartar los cambios locales de ${rels.length} archivo(s)? Se restaura la versión del sitio.`
    + (back.length ? ` ${back.length} renombrado(s) vuelven a su nombre anterior.` : '')
    + (untracked.length ? ` ${untracked.length} archivo(s) nuevos se BORRARÁN: ${untracked.join(', ')}` : '');
  if (!await vscode.window.showWarningMessage(msg, { modal: true }, 'Descartar')) return;
  for (const r of rels) view.repo.discard(r);
  view.refresh();
}

async function cmdOpen(arg, admin) {
  const view = await resolveView(arg);
  if (!view) return;
  const file = selectedFiles(arg)[0];
  const rel = file && view.repo.relOf(file);
  const entry = rel && (view.repo.entryOf(rel) || ((view.list || []).find(c => c.rel === rel && c.kind === 'renamed') || {}).entry);
  if (!entry) return vscode.window.showInformationMessage('WP Sync: ese archivo todavía no existe en el sitio (súbelo primero).');
  let url = entry.link;
  if (admin || !url) {
    const admin = {
      nav_menu: `nav-menus.php?action=edit&menu=${entry.id}`,
      widget: 'widgets.php',
      custom_css: 'customize.php',
      wpcf7_contact_form: `admin.php?page=wpcf7&post=${entry.formId}&action=edit`,
    }[entry.type];
    url = admin ? `${view.site}/wp-admin/${admin}`
      : TEMPLATE_TYPES.has(entry.type)
        ? `${view.site}/wp-admin/site-editor.php?postType=${entry.type}&postId=${encodeURIComponent(entry.id)}&canvas=edit`
        : `${view.site}/wp-admin/post.php?post=${entry.postId || entry.id}&action=edit`;
  }
  vscode.env.openExternal(vscode.Uri.parse(url));
}

// ---------- live preview ----------
const previewServers = new Map(); // site -> server
const previewSiteFor = new Map(); // file outside a site folder -> chosen site view
const previewOpen = new Set(); // files with an open preview

// Published page used as the frame: the file's own page if it is live, else a regular internal page.
function templatePathFor(view, file) {
  const state = view.repo.loadState();
  const toPath = link => { try { return new URL(link).pathname; } catch { return null; } };
  const own = state.items[view.repo.relOf(file) || ''];
  if (own && own.status === 'publish' && own.link && own.type === 'page') return toPath(own.link);
  const pages = Object.values(state.items).filter(e => e.type === 'page' && e.status === 'publish' && e.link);
  for (const slug of ['contact-us', 'contact', 'about-us', 'financing', 'parts-request', 'service']) {
    const hit = pages.find(e => toPath(e.link) === `/${slug}/`);
    if (hit) return toPath(hit.link);
  }
  return pages.length ? toPath(pages[0].link) : '/';
}

async function previewServerFor(view) {
  const site = view.site;
  if (previewServers.has(site)) return previewServers.get(site);
  const server = createPreviewServer({
    site,
    getText: async file => {
      const doc = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && path.resolve(d.uri.fsPath) === path.resolve(file));
      if (doc) return doc.getText(); // includes unsaved edits
      try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
    },
    templateFor: async file => templatePathFor(view, file),
    mediaRootFor: async file => (viewForFile(file) ? view.root : path.dirname(file)),
    // A published page that already renders this CF7 form (same id), to show the real form.
    shortcodeSource: async code => {
      const id = (/\bid=["']?([\w-]+)/.exec(code) || [])[1];
      if (!id) return null;
      const re = new RegExp(`\\[contact-form-7\\b[^\\]]*\\bid=["']?${id.replace(/[^\w-]/g, '')}\\b`);
      for (const [rel, e] of Object.entries(view.repo.loadState().items)) {
        if (e.status !== 'publish' || !e.link) continue;
        const base = view.repo.readBase(rel);
        if (base && re.test(base)) { try { return new URL(e.link).pathname; } catch { /* skip */ } }
      }
      return null;
    },
  });
  await server.listen();
  previewServers.set(site, server);
  log(`Vista previa de ${site} en ${server.origin}`);
  return server;
}

async function cmdPreview(arg, external) {
  const uri = (arg && (arg.resourceUri || (arg instanceof vscode.Uri ? arg : null))) || vscode.window.activeTextEditor?.document.uri;
  if (!uri || uri.scheme !== 'file' || !/\.html?$/i.test(uri.fsPath)) return vscode.window.showInformationMessage('WP Sync: abre un archivo .html para previsualizarlo.');
  const file = path.resolve(uri.fsPath);
  let view = viewForFile(file) || previewSiteFor.get(file);
  if (!view) {
    if (!sites.size) return resolveView(null); // offers to connect a site
    view = sites.size === 1 ? [...sites.values()][0] : (await vscode.window.showQuickPick([...sites.values()].map(s => ({ label: host(s.site), description: s.root, view: s })), { placeHolder: `¿Con el tema de qué sitio previsualizar ${path.basename(file)}?` }))?.view;
    if (!view) return;
    previewSiteFor.set(file, view);
  }
  const server = await previewServerFor(view);
  const url = server.urlFor(file);
  previewOpen.add(file);
  if (!external) {
    try { await vscode.commands.executeCommand('simpleBrowser.api.open', vscode.Uri.parse(url), { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }); return; } catch { /* fall back */ }
    try { await vscode.commands.executeCommand('simpleBrowser.show', url); return; } catch { /* fall back */ }
  }
  vscode.env.openExternal(vscode.Uri.parse(url));
}

// Reload open previews while typing (debounced) and on save.
const previewTimers = new Map();
function schedulePreviewReload(file) {
  file = path.resolve(file);
  if (!previewOpen.has(file)) return;
  clearTimeout(previewTimers.get(file));
  previewTimers.set(file, setTimeout(() => { for (const s of previewServers.values()) s.notify(file); }, 500));
}

async function showLocalOnlyNotice(view) {
  const url = `${view.site}/wp-admin/customize.php`;
  const pick = await vscode.window.showWarningMessage(`WP Sync (${host(view.site)}): ${LOCAL_ONLY_MSG} ${url}`, 'Abrir Customize', 'Entendido');
  if (pick === 'Abrir Customize') vscode.env.openExternal(vscode.Uri.parse(url));
}

// Changes what a connected site syncs (e.g. add Widgets / Additional CSS to an existing folder).
async function cmdConfigureTypes(arg) {
  const view = await resolveView(arg);
  if (!view) return;
  const client = await getClient(view.site);
  if (!client) return;
  let types;
  try {
    types = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Leyendo ${host(view.site)}…` }, async () => {
      const list = await client.listTypes();
      const counts = await Promise.all(list.map(t => client.countItems(t)));
      return list.map((t, i) => ({ ...t, count: counts[i] })).filter(t => t.count !== null);
    });
  } catch (e) { return showError(e, view); }
  const current = new Set(view.repo.loadConfig().types.map(t => t.slug));
  const picks = await vscode.window.showQuickPick(
    types.map(t => ({ label: t.name, description: `${t.kind ? t.restBase + '/' : t.restBase} · ${t.count} elemento(s)`, picked: current.has(t.slug), type: t })),
    { title: `¿Qué sincronizar de ${host(view.site)}? (quitar un tipo borra sus copias locales sin cambios)`, canPickMany: true, ignoreFocusOut: true },
  );
  if (!picks || !picks.length) return;
  view.repo.saveConfig({ ...view.repo.loadConfig(), types: picks.map(p => { const { count, ...t } = p.type; return t; }) });
  await pull(view, client);
}

// Pulls every environment of a site (sibling folders: "<Site>/stg", "<Site>/prd") and puts the most
// recently modified version of each page into the environments that are behind. Uploads nothing.
async function cmdPullLatest(arg) {
  const view = await resolveView(arg);
  if (!view) return;
  const group = [...sites.values()].filter(v => path.dirname(v.root) === path.dirname(view.root));
  if (group.length < 2) {
    const pick = await vscode.window.showInformationMessage(`Solo hay un entorno conectado de ${path.basename(path.dirname(view.root))} (${host(view.site)}). Conecta el otro (stg o prd) para comparar versiones.`, 'Traer este', 'Conectar otro');
    if (pick === 'Traer este') await pull(view);
    if (pick === 'Conectar otro') await cmdConnect();
    return;
  }
  for (const d of vscode.workspace.textDocuments) if (d.isDirty && group.includes(viewForFile(d.uri.fsPath))) await d.save();

  const clients = [];
  for (const v of group) { const c = await getClient(v.site); if (!c) return; clients.push(c); }
  const errors = [];
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Trayendo todos los entornos' }, async p => {
    for (const [i, v] of group.entries()) {
      try {
        const r = await v.repo.pull(clients[i], msg => p.report({ message: `${host(v.site)}: ${msg}` }));
        log(`Traer ${v.site}: ${JSON.stringify(r)}`);
        if (r.errors.length) errors.push(...r.errors.map(e => `${host(v.site)}: ${e}`));
      } catch (e) { errors.push(`${host(v.site)}: ${e.message}`); }
    }
  });
  if (errors.length) {
    if (await vscode.window.showErrorMessage(`WP Sync: no se pudo traer todo (${errors.join('; ')}). No se copió nada entre entornos.`, 'Ver registro')) out.show();
    for (const v of group) { v.refresh(); v.fireBaseChanges(); }
    return;
  }

  const { plan, onlyIn, keptLocal, ties } = planLatest(group.map(v => v.repo));
  for (const v of group) { v.refresh(); v.fireBaseChanges(); }
  const when = m => (m ? new Date(/Z$/.test(m) ? m : m + 'Z').toLocaleString() : '?');
  if (onlyIn.length) log(`Solo en un entorno (no se copian):\n  ${onlyIn.map(o => `${o.rel} → ${o.sites.map(host).join(', ')}`).join('\n  ')}`);
  if (keptLocal.length) log(`Con ediciones locales sin subir (no se tocaron):\n  ${keptLocal.map(k => `${k.rel} (${host(k.site)})`).join('\n  ')}`);
  if (ties.length) log(`Misma fecha pero contenido distinto (revisar a mano):\n  ${ties.join('\n  ')}`);

  if (!plan.length) {
    let msg = 'WP Sync: todos los entornos están al día; no hay páginas más nuevas en otro entorno.';
    if (keptLocal.length || ties.length) msg += ` (${keptLocal.length + ties.length} para revisar en el registro)`;
    if (await vscode.window.showInformationMessage(msg, 'Ver registro')) out.show();
    return;
  }
  const detail = plan.map(x => `${x.rel}\n   ${host(x.fromSite)} (${when(x.fromModified)}) → ${host(x.toSite)} (${when(x.toModified)})`).join('\n')
    + '\n\nSolo se actualizan tus archivos locales: quedan en "Cambios" del entorno atrasado para que revises las diferencias y decidas si subirlos.';
  if (!await vscode.window.showWarningMessage(`${plan.length} página(s) tienen una versión más reciente en otro entorno. ¿Traerlas a tu carpeta?`, { modal: true, detail }, 'Traer lo más reciente')) return;
  for (const x of plan) x.to.writeLocal(x.rel, x.content);
  for (const v of group) v.refresh();
  log(`Copiado lo más reciente:\n  ${plan.map(x => `${x.rel}: ${host(x.fromSite)} → ${host(x.toSite)}`).join('\n  ')}`);
  const pick = await vscode.window.showInformationMessage(`WP Sync: ${plan.length} página(s) actualizadas con la versión más reciente. Revísalas en Cambios y súbelas si están bien.`, 'Ver registro');
  if (pick) out.show();
}

const pickSite = async placeHolder => {
  pruneSites();
  if (sites.size <= 1) return [...sites.values()][0] || null;
  return (await vscode.window.showQuickPick([...sites.values()].map(s => ({ label: host(s.site), description: s.root, view: s })), { placeHolder }))?.view;
};

// Converts images to WebP (max MAX_WIDTH wide) in a temporary webview, writing each one where
// `targets` says (see webpTargets). Returns Map(original -> { out, note }).
async function convertImages(list, targets) {
  const done = new Map();
  if (!list.length) return done;
  const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const panel = vscode.window.createWebviewPanel('wpsyncOptimize', 'Optimizando imágenes', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, { enableScripts: true, localResourceRoots: [] });
  // Closing the tab, or a converter that stops answering, cancels instead of waiting forever.
  let closed;
  const whenClosed = new Promise((_, bad) => (closed = bad));
  whenClosed.catch(() => {});
  const onClose = panel.onDidDispose(() => closed(new Error('se cerró la pestaña "Optimizando imágenes"')));
  const within = (promise, ms, what) => {
    let timer;
    return Promise.race([promise, whenClosed, new Promise((_, bad) => { timer = setTimeout(() => bad(new Error(what)), ms); })]).finally(() => clearTimeout(timer));
  };
  try {
    const pending = new Map();
    let ready;
    const isReady = new Promise(r => (ready = r));
    panel.webview.onDidReceiveMessage(m => {
      if (m && m.ready) return ready();
      const p = m && pending.get(m.id);
      if (p) { pending.delete(m.id); p(m); }
    });
    panel.webview.html = converterHtml(nonce);
    await within(isReady, 20000, 'el convertidor de imágenes no respondió');
    let id = 0;
    for (const file of list) {
      const ext = path.extname(file).toLowerCase();
      const mime = MIME[ext];
      const msg = { id: ++id, name: path.basename(file), b64: fs.readFileSync(file).toString('base64'), mime, maxWidth: MAX_WIDTH, quality: WEBP_QUALITY, keepIfSmall: ext === '.webp' };
      const res = await within(new Promise(r => { pending.set(msg.id, r); panel.webview.postMessage(msg); }), 120000, `${path.basename(file)}: el convertidor no respondió`);
      if (!res.ok) throw new Error(`${path.basename(file)}: ${res.error}`);
      if (res.skipped) { done.set(file, { out: file, note: `${res.width}px, ya es WebP` }); continue; }
      const out = targets.get(file);
      const before = fs.statSync(file).size;
      const data = Buffer.from(res.b64, 'base64');
      const trash = () => vscode.workspace.fs.delete(vscode.Uri.file(file), { useTrash: true }); // original goes to the Recycle Bin
      if (out === file) {
        await trash(); // a wider WebP is resized in place: keep the original in the Recycle Bin first
        fs.writeFileSync(out, data);
      } else {
        fs.writeFileSync(out, data, { flag: 'wx' }); // never on top of an existing file
        await trash();
      }
      done.set(file, { out, note: `${res.width}→${res.outWidth}px, ${mb(before)}→${mb(data.length)}` });
    }
  } finally {
    onClose.dispose();
    panel.dispose();
  }
  return done;
}

// Files already in the media library that sit in the site's media/ folder go to the Recycle Bin,
// along with the subfolders they leave empty (media/ itself stays). Returns the files moved.
async function trashUploaded(files, siteRoot) {
  const trashed = [];
  for (const f of new Set(files)) {
    if (!inMediaFolder(f, siteRoot)) continue;
    try {
      await vscode.workspace.fs.delete(vscode.Uri.file(f), { useTrash: true });
      trashed.push(f);
    } catch (e) { log(`No se pudo mandar a la Papelera ${f}: ${e.message}`); continue; }
    for (let dir = path.dirname(f); inMediaFolder(dir, siteRoot); dir = path.dirname(dir)) {
      try { fs.rmdirSync(dir); } catch { break; } // only removes empty folders
    }
  }
  return trashed;
}

// Uploads images, videos and documents (files or whole folders) to the media library of a connected site.
// Images become WebP (max 1920px wide); videos over 10 MB are not uploaded.
async function cmdUploadMedia(arg, all) {
  const items = Array.isArray(all) && all.length ? all : arg ? [arg] : [];
  let paths = items.map(i => i.resourceUri || (i instanceof vscode.Uri ? i : null)).filter(Boolean).map(u => u.fsPath);
  let view = null;
  if (!paths.length) {
    // No selection: open the picker in the site's media/ folder (created if missing).
    if (!sites.size) return resolveView(null); // offers to connect a site
    view = await pickSite('¿A qué sitio subir los archivos?');
    if (!view) return;
    const mediaDir = path.join(view.root, MEDIA_DIR);
    fs.mkdirSync(mediaDir, { recursive: true });
    const picked = await vscode.window.showOpenDialog({ defaultUri: vscode.Uri.file(mediaDir), canSelectMany: true, canSelectFiles: true, canSelectFolders: true, openLabel: 'Subir', title: `Elige archivos o carpetas (pon tus archivos en ${MEDIA_DIR}/)` });
    if (!picked) return;
    paths = picked.map(u => u.fsPath);
  }
  const files = [];
  const add = p => {
    let st;
    try { st = fs.statSync(p); } catch { return; }
    if (st.isDirectory()) { for (const n of fs.readdirSync(p)) if (!n.startsWith('.')) add(path.join(p, n)); }
    else if (isMediaFile(p) && !files.some(f => f.file === p)) files.push({ file: p, size: st.size });
  };
  paths.forEach(add);
  if (!files.length) return vscode.window.showInformationMessage('WP Sync: no hay imágenes, videos ni documentos en la selección.');

  view = view || viewForFile(files[0].file) || nearbyView(files[0].file) || (sites.size ? await pickSite('¿A qué sitio subirlos?') : null);
  if (!view) return sites.size ? undefined : resolveView(null);

  // Only what is inside media/: a post's images (assets/) go up with Subir, the rest is never touched.
  const { inside, outside } = splitMediaFolder(files, view.root);
  const outsideNote = outside.length ? `No se suben (están fuera de ${MEDIA_DIR}/):\n${outside.slice(0, 15).map(f => '  ' + path.relative(path.dirname(view.root), f.file)).join('\n')}${outside.length > 15 ? `\n  … y ${outside.length - 15} más` : ''}\n\n` : '';
  if (!inside.length) {
    return vscode.window.showWarningMessage(`WP Sync: Subir medios solo sube lo que está en ${MEDIA_DIR}/ del sitio.`, { modal: true, detail: `${outsideNote}Pon los archivos en ${path.join(view.root, MEDIA_DIR)} y vuelve a subir. Las imágenes de un post (assets/) se suben con Subir.` });
  }
  const plan = planMedia(inside);
  const targets = webpTargets(plan.convert, f => fs.existsSync(f)); // hero.png -> hero.webp (or hero-1.webp if taken)
  const total = plan.convert.length + plan.upload.length;
  let detail = outsideNote;
  if (plan.convert.length) detail += `Se convierten a WebP (máx. ${MAX_WIDTH}px de ancho; el original va a la Papelera):\n${plan.convert.map(f => '  ' + path.basename(f) + (targets.get(f) === f ? '' : ` → ${path.basename(targets.get(f))}`)).join('\n')}\n\n`;
  if (plan.upload.length) detail += `Se suben tal cual:\n${plan.upload.map(f => '  ' + path.basename(f)).join('\n')}\n\n`;
  if (plan.blocked.length) detail += `NO se suben:\n${plan.blocked.map(b => `  ${path.basename(b.file)}: ${b.reason}`).join('\n')}\n\n`;
  detail += 'Los archivos que ya estén en la biblioteca (mismo nombre) no se suben de nuevo.';
  detail += `\n\nDespués, los archivos de ${MEDIA_DIR}/ que queden en la biblioteca (subidos o que ya estaban) van a la Papelera.`;
  if (!total) return vscode.window.showWarningMessage('WP Sync: nada que subir.', { modal: true, detail });
  if (!await vscode.window.showWarningMessage(`¿Subir ${total} archivo(s) a la biblioteca de medios de ${host(view.site)}?`, { modal: true, detail }, 'Subir')) return;
  const client = await getClient(view.site); // before converting, so a cancelled login changes nothing
  if (!client) return;

  let converted;
  try {
    converted = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Convirtiendo imágenes a WebP' }, () => convertImages(plan.convert, targets));
  } catch (e) {
    log(`ERROR al convertir: ${e.message}`);
    return vscode.window.showErrorMessage(`WP Sync: no se pudieron convertir las imágenes (${e.message}). No se subió nada.`);
  }
  for (const [orig, c] of converted) log(`WebP ${path.basename(orig)} → ${path.basename(c.out)} (${c.note})`);
  const renamed = new Map([...converted].map(([orig, c]) => [c.out, path.basename(orig)])); // uploaded file -> original name used in pages
  const toUpload = [...[...converted.values()].map(c => c.out), ...plan.upload];

  const results = [];
  const failed = [];
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Subiendo medios a ${host(view.site)}` }, async p => {
    for (const f of toUpload) {
      const name = path.basename(f);
      p.report({ message: name, increment: 100 / toUpload.length });
      try {
        const existing = await client.findMedia(mediaSlug(f));
        if (existing) { results.push({ f, url: existing.source_url, status: 'existe' }); continue; }
        const data = await client.uploadMedia(fs.readFileSync(f), name, { alt: altFromName(f) });
        results.push({ f, url: data.source_url, status: 'subido', id: data.id });
      } catch (e) {
        failed.push(`${name}: ${e.message}`);
        log(`ERROR ${name}: ${e.message}`);
        if (e.status === 401 || e.status === 403) { await showError(e, view); break; }
      }
    }
  });

  // Point the pages at the real upload paths (month folder / renamed duplicates).
  const touched = new Set();
  for (const r of results) {
    let pathname;
    try { pathname = new URL(r.url).pathname; } catch { continue; }
    for (const rel of view.repo.fixUploadPaths(path.basename(r.f), pathname)) touched.add(rel);
    // pages that still point at the original (e.g. hero.png) now point at the uploaded WebP
    if (renamed.has(r.f)) for (const rel of view.repo.fixUploadPaths(renamed.get(r.f), pathname)) touched.add(rel);
  }
  const blockedNote = plan.blocked.length ? ` No subidos: ${plan.blocked.map(b => `${path.basename(b.file)} (${b.reason})`).join('; ')}.` : '';
  const trashed = await trashUploaded(results.map(r => r.f), view.root);
  view.refresh();

  for (const r of results) log(`${r.status.padEnd(7)} ${path.basename(r.f)} → ${r.url}`);
  for (const f of trashed) log(`Papelera ${f}`);
  if (results.length) await vscode.env.clipboard.writeText(results.map(r => r.url).join('\n'));
  const up = results.filter(r => r.status === 'subido').length;
  let msg = `WP Sync: ${up} subido(s), ${results.length - up} ya existían. URLs copiadas al portapapeles.`;
  if (touched.size) msg += ` Rutas actualizadas en: ${[...touched].join(', ')}.`;
  if (converted.size) msg += ` ${converted.size} imagen(es) optimizada(s) a WebP.`;
  if (trashed.length) msg += ` ${trashed.length} archivo(s) de ${MEDIA_DIR}/ enviados a la Papelera.`;
  msg += blockedNote;
  if (failed.length) {
    if (await vscode.window.showWarningMessage(`${msg} ${failed.length} con error: ${failed.join('; ')}`, 'Ver registro')) out.show();
  } else if (await vscode.window.showInformationMessage(msg, 'Ver URLs')) out.show();
}

async function cmdDisconnect(arg) {
  const view = await resolveView(arg);
  if (!view) return;
  const ok = await vscode.window.showWarningMessage(`¿Olvidar las credenciales de ${host(view.site)}? Los archivos se quedan; la próxima vez que traigas o subas te pedirá la contraseña.`, { modal: true }, 'Olvidar credenciales');
  if (!ok) return;
  await ctx.secrets.delete(secretKey(view.site));
  vscode.window.showInformationMessage('WP Sync: credenciales borradas de VS Code. Revoca también la contraseña de aplicación en WordPress si ya no la usas.');
}

// ---------- activation ----------

function activate(context) {
  ctx = context;
  out = vscode.window.createOutputChannel('WP Sync');
  baseProvider = new BaseContentProvider();
  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, async (...a) => {
    try { await fn(...a); } catch (e) { showError(e); }
  }));

  context.subscriptions.push(
    out,
    vscode.workspace.registerTextDocumentContentProvider('wpsync-base', baseProvider),
    vscode.workspace.registerTextDocumentContentProvider('wpsync-remote', { provideTextDocumentContent: uri => remoteDocs.get(uri.toString()) ?? '' }),
    { dispose: () => { for (const v of sites.values()) v.dispose(); sites.clear(); } },
  );

  reg('wpsync.connect', cmdConnect);
  reg('wpsync.pull', async arg => { const v = await resolveView(arg); if (v) await pull(v); });
  reg('wpsync.pullFolder', cmdPullFolder);
  reg('wpsync.push', async arg => { const v = await resolveView(arg); if (v) await push(v, arg === v.added ? v.added.resourceStates.map(s => v.repo.relOf(s.resourceUri.fsPath)) : arg === v.changes ? v.changes.resourceStates.map(s => v.repo.relOf(s.resourceUri.fsPath)) : null); });
  reg('wpsync.pushFile', cmdPushFiles);
  reg('wpsync.pushFolder', cmdPushFolder);
  reg('wpsync.discard', cmdDiscard);
  reg('wpsync.refresh', async () => { await discoverSites(); for (const v of sites.values()) v.refresh(); });
  reg('wpsync.openOnSite', arg => cmdOpen(arg, false));
  reg('wpsync.openInAdmin', arg => cmdOpen(arg, true));
  reg('wpsync.updateCredentials', async arg => { const v = await resolveView(arg); if (v) await updateCredentials(v); });
  reg('wpsync.disconnect', cmdDisconnect);
  reg('wpsync.uploadMedia', cmdUploadMedia);
  reg('wpsync.pullLatest', cmdPullLatest);
  reg('wpsync.configureTypes', cmdConfigureTypes);
  reg('wpsync.preview', arg => cmdPreview(arg, false));
  reg('wpsync.previewExternal', arg => cmdPreview(arg, true));
  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument(e => { if (e.contentChanges.length) schedulePreviewReload(e.document.uri.fsPath); }),
    vscode.workspace.onDidSaveTextDocument(d => schedulePreviewReload(d.uri.fsPath)),
    { dispose: () => { for (const s of previewServers.values()) s.close(); previewServers.clear(); } },
  );
  reg('wpsync.showLog', () => out.show());

  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(async doc => {
    const view = viewForFile(doc.uri.fsPath);
    if (!view) return;
    view.scheduleRefresh();
    if (!vscode.workspace.getConfiguration('wpsync').get('pushOnSave')) return;
    const rel = view.repo.relOf(doc.uri.fsPath);
    if (!view.repo.isTracked(rel) || norm(doc.getText()) === norm(view.repo.readBase(rel))) return;
    await push(view, [rel], { confirm: false });
  }));
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => discoverSites()));
  // A page/post renamed in VS Code: remember it, so it uploads as a slug change even if it was also edited.
  context.subscriptions.push(vscode.workspace.onDidRenameFiles(e => {
    for (const f of e.files) {
      const view = viewForFile(f.oldUri.fsPath);
      if (!view || view !== viewForFile(f.newUri.fsPath)) continue;
      try { view.repo.recordRename(f.oldUri.fsPath, f.newUri.fsPath); } catch (err) { log(`No se pudo registrar el renombre de ${f.oldUri.fsPath}: ${err.message}`); }
      view.scheduleRefresh();
    }
  }));

  // First edit of a local-only file (Additional CSS): explain where the real change has to be made.
  const warned = new Set();
  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(e => {
    if (!e.contentChanges.length || e.document.uri.scheme !== 'file') return;
    const file = e.document.uri.fsPath;
    if (warned.has(file)) return;
    const view = viewForFile(file);
    const entry = view && view.repo.entryOf(view.repo.relOf(file));
    if (!entry || !entry.readOnly) return;
    warned.add(file);
    showLocalOnlyNotice(view);
  }));

  discoverSites().catch(e => log(`No se pudieron buscar sitios: ${e.message}`));
}

function deactivate() {}

module.exports = { activate, deactivate };
