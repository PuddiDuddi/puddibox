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
  builds = [],
  warned = [];
let features = [],
  answer,
  receive,
  project = path.join(home, 'proj');
let press, page, launcher = path.join(kit, 'claude-box.ps1');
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
    showWarningMessage: async (m) => { warned.push(m); return answer; },
    showErrorMessage: async (m) => { throw Error(m); },
    withProgress: (o, f) => f(),
    onDidCloseTerminal: nothing,
    createTreeView: () => ({ visible: true, onDidChangeVisibility: (f) => ((press = f), nothing()), dispose() {} }),
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    createWebviewPanel: () => (page = {
      visible: true,
      webview: { cspSource: 'res:', asWebviewUri: String, onDidReceiveMessage: (f) => (receive = f), postMessage: (m) => posted.push(m) },
      onDidDispose: (f) => ((page.gone = f), nothing()),
      onDidChangeViewState: nothing,
      reveal() { page.shown = true; },
      dispose() { page.disposed = true; page.gone(); },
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
  './launcher': { currentProjectPath: () => project, getProjectStatus: status, launcherPath: () => launcher, isApiDomain: () => false },
  './terminal': { runLauncher: async (args) => (launched.push(args), {}), buildScriptPath: () => 'build.ps1' },
  './internet': { isInternetOpen: async () => false, setInternet: async (s, open) => void internet.push(open) },
  './dock/view': { refreshDock() {}, isDockVisible: () => false, addScreen: () => () => {}, dockMessage: async () => {} },
  './preview': { registerPreview() {}, openPreview: async () => {}, closePreview: async () => {}, previewPort: () => undefined },
  './jobs': { buildLock: async () => ({ close() {} }), script: (file, args) => (builds.push(args), { cancel() {}, done: Promise.resolve(0) }) },
  './dock/data': { invalidateImages() {}, listImages: async () => new Map(), outsideGit: async () => [] },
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

test('only a launcher that knows -BriefCheck gets it', async () => {
  const before = features;
  for (const [has, wanted] of [[['briefCheck'], true], [[], false]]) {
    features = has;
    launched.length = 0;
    await commands['puddibox.start']();
    endStart(project);
    assert.equal(launched[0].includes('-BriefCheck'), wanted);
  }
  features = before;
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

test('the icon closes the page that is in front, shows one that is covered, and opens a new one', async () => {
  const first = page, asked = () => posted.filter((m) => m.type === 'close').length;
  first.shown = false;
  press();
  await wait(10);
  assert.equal(asked(), 1);
  assert(!first.disposed && !first.shown);
  receive({ action: 'close' });
  await wait(10);
  assert(first.disposed);
  press();
  await wait(30);
  assert.notEqual(page, first);
  page.visible = false;
  page.shown = false;
  press();
  await wait(10);
  assert(page.shown && !page.disposed);
  assert.equal(asked(), 1);
  // A running build is not stopped without a question.
  page.visible = true;
  receive({ action: 'ready' });
  let finish;
  stubs['./jobs'].script = () => ({ cancel() {}, done: new Promise((r) => (finish = r)) });
  receive({ action: 'build', arg: { packages: [], commands: '' } });
  await wait(30);
  if (finish) {
    receive({ action: 'close' });
    await wait(10);
    assert(!page.disposed);
    answer = 'Stop and close';
    receive({ action: 'close' });
    await wait(10);
    assert(page.disposed);
    answer = undefined;
    finish(1);
  } else assert.fail('the build did not start');
});

test('a launcher that the agent can write is started only after a question', async () => {
  const was = launcher, sessions = watcher.sessions.splice(0);
  const other = path.join(home, 'other');
  const go = async (what) => {
    launched.length = warned.length = 0;
    await commands['puddibox.' + what]();
    endStart(project);
    return [launched.length, warned.length];
  };
  answer = undefined;
  assert.deepEqual(await go('start'), [1, 0]);
  launcher = path.join(project, 'kit', 'claude-box.ps1');
  for (const what of ['start', 'startBypass', 'continue', 'resume', 'shell']) assert.deepEqual(await go(what), [0, 1], what);
  assert.match(warned[0], /The agent can modify the launcher/);
  // Also in the project of another running session.
  launcher = path.join(other, 'claude-box.ps1');
  assert.deepEqual(await go('start'), [1, 0]);
  watcher.sessions.push({ running: true, id: 'other-1', agentContainer: 'claude-other-1', projectPath: other });
  assert.deepEqual(await go('start'), [0, 1]);
  answer = 'Start anyway';
  assert.deepEqual(await go('start'), [1, 1]);
  answer = undefined;
  launcher = was;
  watcher.sessions.splice(0, Infinity, ...sessions);
});

test('the page runs only its own scripts and connects to nothing', async () => {
  page = undefined;
  await commands['puddibox.images']();
  const html = page.webview.html;
  const nonce = /script-src 'nonce-([0-9a-f]{32})'/.exec(html)[1];
  const csp = /Content-Security-Policy" content="([^"]*)"/.exec(html)[1];
  assert.equal(csp, `default-src 'none'; script-src 'nonce-${nonce}'; style-src res:; img-src blob: data:; connect-src 'none'; frame-src 'none'`);
  const scripts = html.match(/<script[^>]*>/g);
  assert.ok(scripts.length > 3 && scripts.every((s) => s.includes(`nonce="${nonce}"`) && s.includes('src="')));
});
