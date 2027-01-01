// Project choice, the images tab without a project, and dropped folders. VS Code is stubbed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module'),
  os = require('node:os'),
  fs = require('node:fs'),
  path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'puddibox-home-'));
os.homedir = () => home;
const cp = require('node:child_process');
cp.execFile = (f, a, o, cb) => cb(Error('stub'), '', '');
const folder = (n) => ({ uri: { scheme: 'file', fsPath: 'C:\\' + n, toString: () => 'file:///' + n } });
const A = folder('a'),
  B = folder('b');
const commands = {},
  messages = [],
  errors = [],
  ran = [];
let receive;
const nothing = () => ({ dispose() {} });
const vscode = {
  EventEmitter: class {
    event = nothing;
    fire() {}
  },
  StatusBarAlignment: {},
  ViewColumn: {},
  Uri: { joinPath: (...a) => a.join('/') },
  workspace: {
    workspaceFolders: undefined,
    textDocuments: [],
    getConfiguration: () => ({ get: (k, d) => (k === 'launcherPath' ? path.join(home, 'kit', 'claude-box.ps1') : d) }),
    getWorkspaceFolder: (u) => [A, B].find((f) => f.uri === u),
    onDidSaveTextDocument: nothing,
  },
  window: {
    activeTextEditor: undefined,
    createTreeView: () => ({ visible: false, onDidChangeVisibility: () => ({ dispose() {} }), dispose() {} }),
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    showErrorMessage: (m) => errors.push(m),
    createWebviewPanel: () => ({
      webview: { asWebviewUri: String, onDidReceiveMessage: (f) => (receive = f), postMessage: (m) => messages.push(m) },
      onDidDispose: nothing,
      onDidChangeViewState: nothing,
      reveal() {},
      dispose() {},
    }),
  },
  commands: { registerCommand: (n, f) => ((commands[n] = f), nothing()), executeCommand: async (n) => (ran.push(n), n === 'puddibox.applyAllowlist' ? { ok: true, text: 'Saved.' } : undefined) },
};
const load = Module._load;
Module._load = function (id, ...rest) {
  return id === 'vscode' ? vscode : load.call(this, id, ...rest);
};
const { currentProjectPath } = require('../out/launcher');
const { registerStudio } = require('../out/studio');
const { mergeDomains, saveDomains, getExtraDomains } = require('../out/allowlist');
const { windowsTools } = require('../out/winTools');
Module._load = load;
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test('a webview or terminal in focus keeps the last project', () => {
  vscode.workspace.workspaceFolders = [A, B];
  assert.equal(currentProjectPath(), A.uri.fsPath);
  vscode.window.activeTextEditor = { document: { uri: B.uri } };
  assert.equal(currentProjectPath(), B.uri.fsPath);
  vscode.window.activeTextEditor = undefined;
  assert.equal(currentProjectPath(), B.uri.fsPath);
  vscode.workspace.workspaceFolders = [A];
  assert.equal(currentProjectPath(), A.uri.fsPath);
  vscode.workspace.workspaceFolders = undefined;
  assert.equal(currentProjectPath(), undefined);
});
test('the images tab opens without a project', async () => {
  registerStudio(
    { subscriptions: [], extensionUri: 'ext', globalState: { get: (k, d) => d } },
    { sessions: [], onDidChange: nothing },
  );
  await commands['puddibox.images']();
  assert.deepEqual(errors, []);
  receive({ action: 'ready' });
  await wait(20);
  const state = messages.find((m) => m.type === 'state');
  assert.equal(state.project, '');
  assert.equal(state.name, 'local');
});
test('saving domains keeps comments and never overwrites a newer file', () => {
  const text = '# mine\r\ngithub.com, .example.com # both\r\nhttps://bad\nold.org\n\n';
  assert.equal(
    mergeDomains(text, ['.example.com', 'new.org']),
    '# mine\n.example.com  # both\nhttps://bad\nnew.org\n',
  );
  assert.equal(mergeDomains(text, ['github.com', '.example.com', 'old.org']), text.replace(/\r/g, '').trimEnd() + '\n');
  const ctx = { globalState: { get: (k, d) => d } },
    get = () => getExtraDomains(ctx, 'C:\\a', 'a-12345678');
  saveDomains(ctx, 'C:\\a', 'a-12345678', [], ['github.com']);
  assert.deepEqual(get(), ['github.com']);
  assert.throws(() => saveDomains(ctx, 'C:\\a', 'a-12345678', [], ['x.org']), /changed/);
  assert.throws(() => saveDomains(ctx, 'C:\\a', 'a-12345678', ['github.com'], ['bad host']), /Not a domain/);
  assert.throws(() => saveDomains(ctx, 'C:\\a', '../x', [], []));
  assert.deepEqual(get(), ['github.com']);
  saveDomains(ctx, 'C:\\a', 'a-12345678', ['github.com'], []);
  assert.deepEqual(get(), []);
});
test('choosing an image opens the registries of its kits for that project', async () => {
  const { useImage } = require('../out/useImage');
  const { writeRecipe } = require('../out/recipes');
  const dir = path.join(home, 'kit', 'agent', 'images', 'js');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Dockerfile'), writeRecipe(undefined, { packages: ['nodejs', 'npm'], commands: '' }));
  const kept = {};
  const ctx = { globalState: { get: (k, d) => kept[k] ?? d, update: async (k, v) => { kept[k] = v; } } },
    get = () => getExtraDomains(ctx, 'C:\\b', 'b-12345678');
  vscode.window.showInformationMessage = () => {};
  await useImage(ctx, 'C:\\b', 'b-12345678', 'js');
  assert.deepEqual(get(), ['registry.npmjs.org']);
  saveDomains(ctx, 'C:\\b', 'b-12345678', get(), []);
  await useImage(ctx, 'C:\\b', 'b-12345678', 'js', false); // a rebuild without a new kit
  await useImage(ctx, 'C:\\b', 'b-12345678', 'local');
  assert.deepEqual(get(), []);
  // A project that had the image before its registries were tracked gets them at the next start.
  const { grantDomains } = require('../out/useImage');
  assert.deepEqual(grantDomains(ctx, 'C:\\b', 'b-12345678', 'js'), []);
  assert.deepEqual(grantDomains(ctx, 'C:\\c', 'c-12345678', 'js'), ['registry.npmjs.org']);
});
test('package names are checked before the build', () => {
  const { checkPackages, searchPackages, setPackages, parseList } = require('../out/packages');
  const { KITS } = require('../out/kits');
  const base = { languages: [{ name: 'Python', version: '3.12' }], tools: [{ name: 'uv', version: '0.14.0' }], base: { packages: ['curl'], programs: ['python3'] } };
  const status = (...n) => checkPackages(n, base).map((v) => v.status).join();
  setPackages(undefined);
  assert.equal(status('uv', 'curl', 'python3', 'node', 'nope'), 'included,included,included,kit,unknown');
  setPackages(new Map([['ffmpeg', 'video tools'], ['ffmpegfs', 'mount'], ['nodejs', 'JavaScript'], ...KITS.flatMap((k) => k.packages).map((p) => [p, ''])]));
  assert.equal(status('uv', 'ffmpeg', 'ffmpe', 'rust'), 'included,ok,missing,kit');
  assert.deepEqual(checkPackages(['ffmpe'], base)[0].similar, ['ffmpeg', 'ffmpegfs']);
  assert.match(checkPackages(['uv'], base)[0].text, /^uv 0\.14\.0 is already in every image$/);
  assert.equal(searchPackages('uv', base)[0].status, 'included');
  assert.equal(searchPackages('video', base)[0].name, 'ffmpeg');
  // A kit must pass its own check.
  for (const k of KITS) assert.ok(checkPackages(k.packages, base).every((v) => v.status === 'ok'), k.id);
  assert.equal(parseList('a\tb\n#end'), undefined);
  assert.equal(parseList(Array.from({ length: 1000 }, (_, i) => 'p' + i + '\tx').join('\n') + '\n#end\n').get('p7'), 'x');
  setPackages(undefined);
});
test('dropped folders keep empty folders', async () => {
  const w = windowsTools(() => {}, false);
  await w.handle('dropStart', 'empty');
  await w.handle('dropDir', []);
  await w.handle('dropEnd');
  await w.handle('dropStart', 'tool');
  for (const d of [[], ['logs'], ['bin']]) await w.handle('dropDir', d);
  await w.handle('chunk', { path: ['bin', 'x.exe'], first: true, data: new ArrayBuffer(3) });
  await assert.rejects(w.handle('dropDir', ['..', 'up']));
  await w.handle('dropEnd');
  const tools = path.join(home, 'puddibox', 'wintools');
  assert.deepEqual(fs.readdirSync(tools).sort(), ['empty', 'tool']);
  assert.deepEqual(fs.readdirSync(path.join(tools, 'tool')).sort(), ['bin', 'logs']);
  assert.equal(fs.statSync(path.join(tools, 'tool', 'bin', 'x.exe')).size, 3);
});
