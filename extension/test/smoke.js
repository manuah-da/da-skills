const Module = require('node:module');
const commands = new Set();
const noop = () => ({ dispose() {} });
const vscode = {
  Uri: { file: p => ({ fsPath: p, scheme: 'file', with() { return this; } }) },
  EventEmitter: class { constructor() { this.event = noop; } fire() {} },
  window: { createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }) },
  workspace: { workspaceFolders: [], findFiles: async () => [], registerTextDocumentContentProvider: noop, onDidSaveTextDocument: noop, onDidChangeWorkspaceFolders: noop, onDidChangeTextDocument: noop, onDidRenameFiles: noop }, ViewColumn: { Beside: -2 },
  commands: { registerCommand: id => { commands.add(id); return { dispose() {} }; }, executeCommand: async () => {} },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, ...a) { return r === 'vscode' ? 'vscode' : orig.call(this, r, ...a); };
require.cache.vscode = { id: 'vscode', filename: 'vscode', loaded: true, exports: vscode };
require('../src/extension').activate({ subscriptions: [], secrets: {} });
const pkg = require('../package.json');
const missing = pkg.contributes.commands.map(c => c.command).filter(c => !commands.has(c));
if (missing.length) { console.error('Not registered:', missing); process.exit(1); }
console.log('Smoke OK:', commands.size, 'commands, version', pkg.version);
