// Findings of the check after a session that stand for a folder: Show, Delete and Keep in src/dock/view.ts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const Module = require('node:module'),
  load = Module._load;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puddibox-alerts-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const ran = [], asked = [], kept = [], removed = [];
let refusals = [], provider;
/** Any import that the test does not use. */
const anything = () => new Proxy(function () {}, { get: (t, k) => (k === 'then' || k === Symbol.toPrimitive ? undefined : anything()), apply: () => anything(), construct: () => anything() });
/** The rest of a part of VS Code only registers listeners. */
const rest = (o) => new Proxy(o, { get: (t, k) => t[k] ?? (() => ({ dispose() {} })) });
const vscode = {
  workspace: rest({}),
  Uri: { file: (f) => f, joinPath: (...a) => ({ path: a.join('/'), with: () => 'res:' + a.join('/') }) },
  commands: { executeCommand: async (...a) => void ran.push(a), registerCommand: () => ({ dispose() {} }) },
  window: rest({
    registerWebviewViewProvider: (id, p) => ((provider = p), { dispose() {} }),
    showWarningMessage: async (m, o, button) => { asked.push(o?.detail ?? m); return button; },
    showInformationMessage: async () => undefined,
  }),
};
const from = (real) => (id, ...r) => (id === 'vscode' ? vscode : /^\.\.?\/(?!out\/)/.test(id) ? real[id] ?? anything() : load(id, ...r));
Module._load = from({});
const reviewStore = require('../out/reviewState');
let listed = [], tracked = [];
Module._load = from({
  '../reviewState': reviewStore,
  '../gitChanges': { changedPaths: async () => listed.map((p) => ({ path: p })), gitPath: async () => 'git' },
  '../gitCommit': { trackedPaths: async (g, p, paths) => paths.filter((x) => tracked.includes(x)) },
});
const { changePath, entryKind, isPlainPath, isRootGit, lastCheck, outsideGit } = require('../out/dock/data');
const changes = [
  { change: 'changed', path: 'dist', detail: '12 new, 3 changed' },
  { change: 'added', path: 'cache/x', detail: '4 new' },
  { change: 'added', path: '.', detail: '1 new' },
  { change: 'added', path: 'cache/evil.exe.', detail: '' },
  { change: 'added', path: 'cache/' + 'long/'.repeat(60) + 'x.exe', detail: '' },
];
Module._load = from({
  './data': { changePath, entryKind, isPlainPath, isRootGit, VOLUME_KINDS: ['venv'], getShownReview: () => ({ project: dir, review: { at: 'now' }, changes }) },
  '../launcher': { currentProjectPath: () => dir, getProjectStatus: async () => ({ id: 'p', volumes: { venv: 'claude-venv-p' } }), onDidRefreshStatus: () => ({ dispose() {} }) },
  '../starting': { isStarting: () => false },
  '../maintenance': { refusal: async () => refusals.shift() },
  '../wslc': { runWslc: async (a) => (removed.push(a.join(' ')), { code: 0, stdout: '', stderr: '' }) },
  '../reviewState': { markChecked: async (c, p, at, paths) => void kept.push(...paths) },
});
const view = require('../out/dock/view');
Module._load = load;
const subscriptions = [];
test.after(() => subscriptions.forEach((d) => d.dispose()));
view.registerDock({ subscriptions, extensionUri: 'x', extension: { packageJSON: { version: '1' } }, globalState: { get() {} } }, { sessions: [], refresh: async () => {}, onDidChange: () => ({ dispose() {} }) });
const click = (action, arg) => view.dockMessage({ type: 'action', action, arg });

test('a folder finding is shown in Explorer; only a new folder can be deleted, never the project', async () => {
  for (const d of ['dist', 'cache/x']) { fs.mkdirSync(path.join(dir, d), { recursive: true }); fs.writeFileSync(path.join(dir, d, 'f.js'), '1'); }
  for (const p of ['dist', '.', '../x', 'other']) await click('alertShow', p);
  assert.deepEqual(ran, [['revealFileInOS', path.join(dir, 'dist')], ['revealFileInOS', dir]]);
  for (const p of ['dist', '.', 'other']) await click('alertDelete', p);
  assert.deepEqual(asked, []);
  assert.ok(fs.existsSync(path.join(dir, 'dist/f.js')));
  await click('alertDelete', 'cache/x');
  assert.match(asked[0], /everything in it, also what you added since/);
  assert.ok(!fs.existsSync(path.join(dir, 'cache/x')) && fs.existsSync(path.join(dir, 'cache')));
  assert.deepEqual(kept, ['cache/x']);
});

test('a name that Windows reads as another one is never opened or deleted', async () => {
  const at = path.join(dir, 'cache');
  fs.mkdirSync(at, { recursive: true });
  for (const f of ['evil.exe', 'evil.exe.']) fs.writeFileSync(path.join(at, f), f);
  const deep = changes.at(-1).path;
  fs.mkdirSync(path.dirname(path.join(dir, deep)), { recursive: true });
  fs.writeFileSync(path.join(dir, deep), '1');
  ran.length = asked.length = 0;
  for (const p of ['cache/evil.exe.', deep]) { await click('alertDelete', p); await click('alertShow', p); }
  assert.deepEqual(asked, []);
  assert.ok(fs.existsSync(path.join(at, 'evil.exe')) && fs.existsSync(path.join(dir, deep)));
  assert.deepEqual(ran[0], ['revealFileInOS', at]);
  assert.ok(ran[1][0] === 'revealFileInOS' && ran[1][1].startsWith(path.join(at, 'long')) && ran[1][1].length <= 248);
  for (const p of ['a.exe ', 'a./b', 'x:y', 'NUL', 'com1.txt', 'a?']) assert.equal(isPlainPath(dir, p), false, p);
  for (const p of ['.', '.env', 'a b/c.d', '.github/x', 'console', '..x/y']) assert.equal(isPlainPath(dir, p), true, p);
});

test('findings stay: a folder with a repository of its own, and names that cannot be looked up', async () => {
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'done.js'), '1');
  const data = {}, ctx = { globalState: { get: (k, d) => data[k] ?? d, update: async (k, v) => void (data[k] = v) } };
  const c = (p, x) => ({ change: 'changed', path: p, detail: '1 changed: index.js', ...x });
  const long = 'n/' + 'x'.repeat(1500);
  tracked = ['sub', 'done.js', 'gone. '];
  listed = ['listed.js', 'odd.'];
  const r = { schema: 1, at: '1', kind: 'session', changes: [c('sub', { inGit: true }), c('done.js', { inGit: true }), c('listed.js'), c('gone.js'), c('gone. '), c('odd.'), c(long)] };
  fs.writeFileSync(path.join(dir, 'listed.js'), '1');
  assert.deepEqual((await outsideGit(ctx, dir, r)).map((x) => x.path), ['sub', 'gone. ', 'odd.', long]);
  const s = await lastCheck(ctx, dir, r);
  assert.deepEqual(s.alerts.items.map((x) => [x.entry, x.canDelete]), [['dir', false], ['odd', false], ['odd', false], ['odd', false]]);
  assert.equal(s.alerts.items[0].detail, '1 changed: index.js');
  assert.equal(s.incomplete, undefined);
  const added = await lastCheck(ctx, dir, { ...r, at: '2', changes: [c('sub', { change: 'added' }), c('odd.', { change: 'added' })] });
  assert.deepEqual(added.alerts.items.map((x) => x.canDelete), [true, false]);
});

test('a check that was not complete is shown on its own, until it is dismissed', async () => {
  const data = {}, ctx = { globalState: { get: (k, d) => data[k] ?? d, update: async (k, v) => void (data[k] = v) } };
  listed = [];
  const r = { schema: 1, at: '1', kind: 'session', changes: [], incomplete: 'too many files' };
  const s = await lastCheck(ctx, dir, r);
  assert.deepEqual([s.incomplete, s.alerts, s.lastSession.flagged], ['too many files', undefined, 0]);
  assert.equal((await outsideGit(ctx, dir, r)).length, 1, 'the status bar counts it');
  await reviewStore.carryOver(ctx, dir, '1', await outsideGit(ctx, dir, r));
  const next = { ...r, at: '2', incomplete: '' };
  assert.equal((await lastCheck(ctx, dir, next)).incomplete, 'too many files');
  await reviewStore.markChecked(ctx, dir, '2', [reviewStore.INCOMPLETE]);
  assert.equal((await lastCheck(ctx, dir, next)).incomplete, undefined);
});

test('a volume of this project is removed only if nothing runs, before and after the question', async () => {
  asked.length = 0;
  refusals = ['it runs'];
  await click('removeVolume', 'venv');
  assert.deepEqual([asked, removed], [['puddibox: nothing was deleted, it runs.'], []]);
  refusals = [undefined, 'it started'];
  await click('removeVolume', 'venv');
  assert.match(asked.at(-1), /it started/);
  assert.deepEqual(removed, []);
  await click('removeVolume', 'venv');
  assert.deepEqual(removed, ['volume rm claude-venv-p']);
});

test('the side bar runs only its own scripts and loads nothing from elsewhere', () => {
  const webview = { cspSource: 'res:', asWebviewUri: (u) => u, onDidReceiveMessage: () => ({ dispose() {} }), postMessage: async () => true };
  provider.resolveWebviewView({ webview, visible: false, onDidDispose: () => ({ dispose() {} }), onDidChangeVisibility: () => ({ dispose() {} }) });
  const nonce = /script-src 'nonce-([^']{20,})'/.exec(webview.html)[1];
  const csp = /Content-Security-Policy" content="([^"]*)"/.exec(webview.html)[1];
  assert.equal(csp, `default-src 'none'; style-src res:; font-src res:; img-src blob: res:; script-src 'nonce-${nonce}'`);
  const scripts = webview.html.match(/<script[^>]*>/g);
  assert.ok(scripts.length && scripts.every((s) => s.includes(`nonce="${nonce}"`) && s.includes('src="res:')));
});
