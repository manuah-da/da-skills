'use strict';
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const { createPreviewServer } = require('./preview');
const { planMedia, webpTargets, inMediaFolder, MEDIA_DIR, converterHtml, MAX_WIDTH, WEBP_QUALITY, mb } = require('./optimize');
const { folderKey, hostBase, MIME, LOCAL_ONLY_MSG, planLatest, siteFolder, decodeEntities, siteLabel, isMediaFile, mediaSlug, altFromName, WpClient, SiteRepo, normalizeSite, folderNameForSite, checkInlineScripts, norm, DEFAULT_TYPES, TEMPLATE_TYPES } = require('./core');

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

const ICONS = { modified: 'diff-modified', added: 'diff-added', deleted: 'diff-removed' };
const LABELS = { modified: 'Modificado', added: 'Nuevo (se crea como borrador)', deleted: 'Borrado localmente (no se borra en el sitio)' };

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
    this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**/*.{html,json,css}'));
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
      const base = uri.with({ scheme: 'wpsync-base' });
      const command = c.kind === 'modified'
        ? { command: 'vscode.diff', title: 'Ver cambios', arguments: [base, uri, `${path.basename(c.rel)} (sitio ↔ local)`] }
        : { command: 'vscode.open', title: 'Abrir', arguments: [c.kind === 'deleted' ? base : uri] };
      return { resourceUri: uri, contextValue: c.kind, command, decorations: { iconPath: new vscode.ThemeIcon(ICONS[c.kind]), tooltip: `${LABELS[c.kind]} · ${c.rel}`, strikeThrough: c.kind === 'deleted', faded: c.kind === 'deleted' } };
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
  if (report.moved.length) lines.push(`${report.moved.length} movidos (cambió el slug)`);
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
  const asked = rels;
  rels = (rels || [...status.keys()]).filter(r => status.has(r) && status.get(r).kind !== 'deleted');
  if (rels.some(localOnly)) {
    if (asked && rels.every(localOnly)) return showLocalOnlyNotice(view);
    rels = rels.filter(r => !localOnly(r)); // "Subir todo" skips the local-only Additional CSS
  }
  if (!rels.length) return vscode.window.showInformationMessage('WP Sync: no hay cambios para subir.');

  const created = rels.filter(r => status.get(r).kind === 'added' && !r.startsWith('forms/'));
  const ampFiles = rels.filter(r => checkInlineScripts(view.repo.readLocal(r) || '').length);
  if (confirm) {
    let msg = `¿Subir ${rels.length} archivo(s) a ${host(view.site)}?`;
    if (created.length) msg += ` ${created.length} se crearán como borrador.`;
    if (ampFiles.length) msg += `\n\nAviso: ${ampFiles.join(', ')} tiene(n) "&" dentro de un <script>; WordPress lo convierte en &#038; y el script puede fallar.`;
    if (!await vscode.window.showWarningMessage(msg, { modal: true, detail: rels.join('\n') }, 'Subir')) return;
  }

  const client = await getClient(view.site);
  if (!client) return;
  const done = [], skipped = [], normalized = [], warnings = [];
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Subiendo a ${host(view.site)}` }, async p => {
    for (const rel of rels) {
      p.report({ message: rel });
      try {
        let res = await view.repo.pushOne(client, rel);
        if (res.result === 'conflict') {
          const pick = await vscode.window.showWarningMessage(`${rel} cambió en el sitio desde la última vez que lo trajiste.`, { modal: true, detail: 'Sobrescribir reemplaza la versión del sitio por la tuya. Ver diferencias abre el sitio contra tu archivo (luego puedes copiar lo que falte y volver a subir).' }, 'Ver diferencias', 'Sobrescribir el sitio');
          if (pick === 'Sobrescribir el sitio') res = await view.repo.pushOne(client, rel, { force: true });
          else {
            if (pick === 'Ver diferencias') await openRemoteDiff(view, rel, res.remote);
            skipped.push(`${rel} (conflicto)`);
            continue;
          }
        }
        if (res.result === 'skipped') { skipped.push(`${rel}: ${res.message}`); continue; }
        done.push(res.result !== 'created' ? rel
          : res.entry.formId ? `${res.rel} (formulario nuevo, id ${res.entry.formId})` : `${rel} (borrador nuevo, id ${res.entry.id})`);
        if (res.normalized) normalized.push(rel);
        for (const w of res.warnings || []) warnings.push(`${rel}: ${w}`);
        log(`${res.result} ${rel} → ${res.entry.link || res.entry.id}`);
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
    log(`Contact Form 7 reporta problemas de configuración:\n  ${warnings.join('\n  ')}`);
    vscode.window.showWarningMessage(`WP Sync: el formulario se guardó, pero Contact Form 7 reporta ${warnings.length} problema(s) de configuración: ${warnings.join('; ')}`, 'Ver registro')
      .then(pick => { if (pick) out.show(); });
  }
  let msg = `WP Sync: ${done.length} subido(s)`;
  if (normalized.length) msg += `. WordPress ajustó el contenido de ${normalized.join(', ')} y se actualizó tu archivo`;
  if (skipped.length) {
    if (await vscode.window.showWarningMessage(`${msg}. ${skipped.length} sin subir: ${skipped.join('; ')}`, 'Ver registro')) out.show();
  } else vscode.window.showInformationMessage(`${msg}.`);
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

async function cmdDiscard(arg, all) {
  const view = await resolveView(arg);
  if (!view) return;
  const rels = selectedFiles(arg, all).map(f => view.repo.relOf(f)).filter(Boolean);
  if (!rels.length) return;
  const untracked = rels.filter(r => !view.repo.isTracked(r));
  const msg = `¿Descartar los cambios locales de ${rels.length} archivo(s)? Se restaura la versión del sitio.` + (untracked.length ? ` ${untracked.length} archivo(s) nuevos se BORRARÁN: ${untracked.join(', ')}` : '');
  if (!await vscode.window.showWarningMessage(msg, { modal: true }, 'Descartar')) return;
  for (const r of rels) view.repo.discard(r);
  view.refresh();
}

async function cmdOpen(arg, admin) {
  const view = await resolveView(arg);
  if (!view) return;
  const file = selectedFiles(arg)[0];
  const entry = file && view.repo.entryOf(view.repo.relOf(file));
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
        : `${view.site}/wp-admin/post.php?post=${entry.id}&action=edit`;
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

  const plan = planMedia(files);
  const targets = webpTargets(plan.convert, f => fs.existsSync(f)); // hero.png -> hero.webp (or hero-1.webp if taken)
  const total = plan.convert.length + plan.upload.length;
  let detail = '';
  if (plan.convert.length) detail += `Se convierten a WebP (máx. ${MAX_WIDTH}px de ancho; el original va a la Papelera):\n${plan.convert.map(f => '  ' + path.basename(f) + (targets.get(f) === f ? '' : ` → ${path.basename(targets.get(f))}`)).join('\n')}\n\n`;
  if (plan.upload.length) detail += `Se suben tal cual:\n${plan.upload.map(f => '  ' + path.basename(f)).join('\n')}\n\n`;
  if (plan.blocked.length) detail += `NO se suben:\n${plan.blocked.map(b => `  ${path.basename(b.file)}: ${b.reason}`).join('\n')}\n\n`;
  detail += 'Los archivos que ya estén en la biblioteca (mismo nombre) no se suben de nuevo.';
  if ([...plan.convert, ...plan.upload].some(f => inMediaFolder(f, view.root))) detail += `\n\nDespués, los archivos de ${MEDIA_DIR}/ que queden en la biblioteca (subidos o que ya estaban) van a la Papelera.`;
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
