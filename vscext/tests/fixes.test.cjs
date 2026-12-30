// Start, attach shell, open internet and build behaviour. VS Code, the launcher and the build are stubbed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module'),
  os = require('node:os'),
  fs = require('node:fs'),
  path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'puddibox-fixes-'));
os.homedir = () => home;
const kit = path.join(home, 'kit');
for (const n of ['one', 'two']) {
  fs.mkdirSync(path.join(kit, 'agent', 'images', n), { recursive: true });
  fs.writeFileSync(path.join(kit, 'agent', 'images', n, 'Dockerfile'), 'ARG BASE_IMAGE\nFROM ${BASE_IMAGE}\n');
}
const commands = {},
  launched = [],
  internet = [],
  posted = [],
  builds = [];
let features = [],
  answer,
  receive,
  project = path.join(home, 'proj');
const nothing = () => ({ dispose() {} });
const state = {};
const ctx = { subscriptions: [], extensionUri: 'ext', globalState: { get: (k, d) => state[k] ?? d, update: async (k, v) => { state[k] = v; } } };
const watcher = { sessions: [], onDidChange: nothing, refresh: async () => {} };
const vscode = {
  EventEmitter: class { event = nothing; fire() {} },
  StatusBarAlignment: {},
  ViewColumn: {},
  ProgressLocation: {},
  Uri: { joinPath: (...a) => a.join('/') },
  workspace: {
    workspaceFolders: undefined,
    textDocuments: [],
    getConfiguration: () => ({ get: (k, d) => d }),
    onDidSaveTextDocument: nothing,
  },
  window: {
    showInformationMessage: async () => answer,
    showWarningMessage: async () => answer,
    showErrorMessage: async (m) => { throw Error(m); },
    withProgress: (o, f) => f(),
    onDidCloseTerminal: nothing,
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    createWebviewPanel: () => ({
      webview: { asWebviewUri: String, onDidReceiveMessage: (f) => (receive = f), postMessage: (m) => posted.push(m) },
      onDidDispose: nothing,
      onDidChangeViewState: nothing,
      reveal() {},
      dispose() {},
    }),
  },
  commands: { registerCommand: (n, f) => ((commands[n] = f), nothing()), executeCommand: async (n, ...a) => commands[n]?.(...a) },
};
const status = async () => ({
  id: 'proj-1',
  features,
  tokenStored: true,
  containers: { agent: 'claude-proj-1' },
});
const stubs = {
  './allowlist': { getExtraDomains: () => [], saveDomains() {}, openAllowlist() {}, registerAllowlist() {}, onDomainsSaved: () => nothing() },
  './launcher': { currentProjectPath: () => project, getProjectStatus: status, launcherPath: () => path.join(kit, 'claude-box.ps1'), isApiDomain: () => false },
  './terminal': { runLauncher: async (args) => (launched.push(args), {}), buildScriptPath: () => 'build.ps1' },
  './internet': { isInternetOpen: async () => false, setInternet: async (s, open) => void internet.push(open) },
  './dock/view': { refreshDock() {}, isDockVisible: () => false, addScreen: () => () => {}, dockMessage: async () => {} },
  './preview': { registerPreview() {}, openPreview: async () => {}, closePreview: async () => {}, previewPort: () => undefined },
  './jobs': { buildLock: async () => ({ close() {} }), script: (file, args) => (builds.push(args), { cancel() {}, done: Promise.resolve(0) }) },
  './dock/data': { invalidateImages() {}, listImages: async () => new Map() },
};
const load = Module._load;
Module._load = function (id, ...rest) {
  if (id === 'vscode') return vscode;
  return stubs[id] ?? load.call(this, id, ...rest);
};
const { registerCommands } = require('../out/commands');
const { registerStudio } = require('../out/studio');
const { endStart, isStarting } = require('../out/starting');
const { setAgentImage, getAgentImage } = require('../out/agentImage');
Module._load = load;
registerCommands(ctx, watcher);
registerStudio(ctx, watcher);
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test('a double click starts one session', async () => {
  await Promise.all([commands['puddibox.start'](), commands['puddibox.start']()]);
  assert.equal(launched.length, 1);
  assert(isStarting(project));
  endStart(project);
});

test('a shell joins a running session only when the launcher can do that', async () => {
  watcher.sessions.push({ running: true, id: 'proj-1', agentContainer: 'claude-proj-1' });
  launched.length = 0;
  await commands['puddibox.shell']();
  assert.equal(launched.length, 0);
  features = ['attachShell'];
  await commands['puddibox.shell']();
  assert.deepEqual(launched, [['-Path', project, '-Shell']]);
  assert(!isStarting(project));
});

test('all sites are opened only after the question', async () => {
  await commands['puddibox.setInternet'](true);
  assert.deepEqual(internet, []);
  answer = 'Allow all sites';
  await commands['puddibox.setInternet'](true);
  await commands['puddibox.setInternet'](false);
  assert.deepEqual(internet, [true, false]);
  answer = undefined;
});

test('a build keeps the image of the project, except for a new one; Rebuild builds it', async () => {
  watcher.sessions.length = 0;
  await setAgentImage(ctx, project, 'one');
  await commands['puddibox.images']('buildImages');
  receive({ action: 'ready' });
  await wait(30);
  assert.deepEqual(builds, [['-Images', 'one']]);
  receive({ action: 'select', arg: 'two' });
  receive({ action: 'build', arg: { packages: [], commands: '' } });
  await wait(30);
  assert.deepEqual(builds.at(-1), ['-Images', 'two']);
  assert.equal(getAgentImage(ctx, project), 'one');
  vscode.window.showInputBox = async () => 'three';
  receive({ action: 'new' });
  await wait(30);
  receive({ action: 'build', arg: { packages: [], commands: '' } });
  await wait(30);
  assert.equal(getAgentImage(ctx, project), 'three');
});
