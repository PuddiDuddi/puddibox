// Stub the extension host boundary. No launcher, network or containers are used.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module'),
  cp = require('node:child_process');
const path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os');
const { setTimeout: wait } = require('node:timers/promises');
const load = Module._load,
  execFile = cp.execFile;
let available = true,
  project = path.resolve('tests'),
  dir,
  packages = ['ffmpeg'],
  calls = [];
let statusFails = false,
  badFrame = false,
  openCode = 0;
const warnings = [],
  opened = [];
const project0 = project;
const fake = {
  EventEmitter: class {},
  workspace: { getConfiguration: () => ({ get: () => 'fake-wslc' }) },
  window: {
    showInformationMessage: async () => undefined,
    showWarningMessage: async (m) => {
      warnings.push(m);
    },
  },
  commands: { executeCommand: async (...a) => void opened.push(a) },
  Uri: { joinPath: (...a) => a.join('/') },
  ViewColumn: { Beside: -2, Active: -1 },
};
const stub = {
  currentProjectPath: () => project,
  launcherPath: () => path.join(project, 'fake.ps1'),
  getProjectStatus: async (p) =>
    statusFails
      ? null
      : {
          features: available ? ['install', 'gui', 'windowsSandboxAsk'] : [],
          containers: { agent: p === project0 ? 'claude-x' : 'claude-none' },
          stateDir: dir,
        },
};
Module._load = function (id, ...args) {
  if (id === 'vscode') return fake;
  if (id === '../launcher') return stub;
  if (id === '../preview') return { webServers: () => ({ open: [3000], loopback: [] }) };
  return load.call(this, id, ...args);
};
const { runtime } = require('../out/dock/runtime');
const { groupSessions, sessionParts, proxyState, removeLeftProxies } = require('../out/sessions');
const { safeChild } = require('../out/localTools');
Module._load = load;
const id = 'de2c9ec1-f04b-4c9b-b9aa-3ee5e5278b60';
const q = { id, reason: 'test', expiresAt: new Date(Date.now() + 120000).toISOString() };
const frame = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);
const name = '1767090000000-login-window.png';
let installFails = false;
function fixture(t, visible) {
  const messages = [],
    ctx = { subscriptions: [], extensionUri: 'ext' };
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puddibox-test-'));
  calls = [];
  cp.execFile = (file, args, opts, cb) => {
    assert.equal(opts.shell, false);
    calls.push([file, ...args]);
    if (installFails && args.includes('-Install')) return cb(Error('x'), '', 'E: no such package');
    if (args.includes('open')) return cb(openCode ? Object.assign(Error('x'), { code: openCode }) : null, '', 'no such file');
    const result = args.includes('/usr/local/bin/tools-ctl')
      ? { schema: 1, request: { ...q, packages, state: 'waiting' } }
      : { schema: 1, supported: true, running: true, frames: [{ name, size: frame.length }] };
    cb(null, args.includes('frame') ? (badFrame ? Buffer.alloc(frame.length) : frame) : JSON.stringify(result), '');
  };
  const watcher = {
    sessions: [{ running: true, agentContainer: 'claude-x' }],
    onDidChange: () => ({ dispose() {} }),
  };
  // Like view.ts: a hidden screen gets nothing.
  const view = { visible, post: (m) => view.visible && messages.push(m) };
  const rt = runtime(ctx, watcher, { visible: () => view.visible, post: view.post });
  t.after(() => {
    ctx.subscriptions.forEach((d) => d.dispose());
    cp.execFile = execFile;
    fs.rmSync(dir, { force: true, recursive: true });
  });
  return { rt, messages, view, watcher };
}
test('fake wslc: hidden dock polls requests, never loads frames, accepts only the rendered package list', async (t) => {
  const { rt, messages } = fixture(t, false);
  await wait(20);
  assert.equal(calls.length, 1);
  assert(calls[0].includes('/usr/local/bin/tools-ctl'));
  assert.equal(messages.length, 0);
  packages = ['changed'];
  await rt.handle('installPkg', id);
  assert.equal(calls.length, 1);
});
test('fake wslc: frame cache, typed answers and Windows file watcher', async (t) => {
  packages = ['curl'];
  const { rt, messages } = fixture(t, true);
  await wait(30);
  const state = messages.findLast((m) => m.type === 'questions').state;
  assert.deepEqual(state.install.packages, ['curl']);
  assert.deepEqual(Buffer.from(messages.findLast((m) => m.type === 'frames').frames[0].bytes), frame);
  rt.ready();
  await wait(30);
  assert.equal(calls.filter((a) => a.includes('frame')).length, 1);
  packages = ['changed'];
  await rt.handle('installPkg', state.install.token);
  assert.equal(calls.at(-1).at(-1), 'curl');
  fs.writeFileSync(path.join(dir, 'wsb-ask.json'), JSON.stringify({ schema: 1, ...q, command: 'ver' }));
  for (let i = 0; i < 40 && !messages.some((m) => m.state?.win); i++) await wait(25);
  await rt.handle('allowWin', id);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'wsb-answer.json'))), { schema: 1, id, answer: 'session' });
});
test('a failed installation is shown until the user dismisses it', async (t) => {
  packages = ['curl'];
  installFails = true;
  t.after(() => (installFails = false));
  const { rt, messages } = fixture(t, true);
  await wait(30);
  const state = () => messages.findLast((m) => m.type === 'questions').state;
  await rt.handle('installPkg', state().install.token);
  assert.match(state().failure, /no such package/);
  await rt.handle('dismissFailure');
  assert.equal(state().failure, '');
});
test('live view and screenshots open in the page; questions survive a failed status read and a project change', async (t) => {
  packages = ['curl'];
  const { rt, messages } = fixture(t, true);
  await wait(30);
  await rt.handle('live');
  await rt.handle('frame', messages.findLast((m) => m.type === 'frames').frames[0].name);
  await rt.handle('frame', 'not-shown.png');
  assert.deepEqual(opened, [['puddibox.images', { screen: 'live' }], ['puddibox.images', { screen: name }]]);
  statusFails = true;
  await wait(1100);
  assert(messages.findLast((m) => m.type === 'questions').state.install);
  statusFails = false;
  project = path.resolve('src');
  await wait(1100);
  assert.equal(messages.findLast((m) => m.type === 'questions').state.install, undefined);
  project = project0;
});
test('a rejected frame is read once; a failed Open tells the user', async (t) => {
  badFrame = true;
  const { rt } = fixture(t, true);
  await wait(30);
  rt.ready();
  await wait(30);
  badFrame = false;
  assert.equal(calls.filter((a) => a.includes('frame')).length, 1);
  openCode = 126;
  const n = warnings.length;
  await rt.handle('openServer', '3000');
  assert.equal(warnings.length, n + 1);
  assert.match(warnings.at(-1), /3000.*rebuilt.*no such file/);
  openCode = 0;
  await rt.handle('openServer', '3000');
  assert.equal(warnings.length, n + 1);
});
test('old launcher never receives new calls', async (t) => {
  available = false;
  fixture(t, true);
  await wait(20);
  assert.equal(calls.length, 0);
});
test('helper containers cannot become the project proxy', () => {
  const container = {
    Names: 'claude-x',
    Image: 'claude-sandbox:local',
    CreatedAt: '',
    Command: '',
    Networks: '',
    State: 'running',
    Labels: 'puddibox.role=agent,puddibox.id=x',
  };
  const session = groupSessions([
    container,
    {
      ...container,
      Names: 'proxy',
      Image: 'claude-egress-proxy:local',
      Labels: 'puddibox.role=install,puddibox.id=x',
    },
  ]);
  assert.equal(session.length, 1);
  assert.equal(session[0].egressContainer, undefined);
});
test('proxies without their agent: starting, stopping or left behind', async () => {
  const at = Date.parse('2027-01-01T20:00:00Z'), sec = 1000;
  const box = (role, n, more) => ({ ID: n.repeat(64), Names: 'box-' + n, Image: 'x', Networks: '', Command: '', CreatedAt: '2027-01-01 20:00:00 +0000 GMT', State: 'running', Labels: `puddibox.role=${role},puddibox.id=x`, ...more });
  const proxies = [box('api', 'a'), box('egress', 'b'), box('preview', 'e')], other = box('agent', 'c', { Labels: 'puddibox.role=agent,puddibox.id=y' }), others = [other, box('egress', 'f', { Labels: 'puddibox.role=egress,puddibox.id=y' })];
  const state = (list, ended, now) => proxyState(sessionParts(list), 'x', ended, at + now * sec);
  assert.equal(state([...proxies, box('agent', 'd')], undefined, 999), undefined);
  assert.equal(state([other], undefined, 999), undefined);
  assert.equal(state(proxies, undefined, 30), 'starting');
  assert.equal(state(proxies, undefined, 130), 'left');
  assert.equal(state(proxies, at + 500 * sec, 510), 'stopping');
  assert.equal(state(proxies, at + 500 * sec, 561), 'left');
  // The end of an earlier session says nothing about proxies that started after it.
  assert.equal(state(proxies, at - 500 * sec, 30), 'starting');
  assert.equal(state(proxies.map((c) => ({ ...c, State: 'exited' })), undefined, 999), undefined);

  const run = (list) => {
    const done = [], gone = new Set(), all = [...list, ...others];
    cp.execFile = (file, args, opts, cb) => { done.push(args.join(' ')); if (args[1] === 'rm') gone.add(args[2]); cb(null, '', ''); };
    const w = { refresh: async () => { w.parts = sessionParts(all.filter((c) => !gone.has(c.ID))); }, parts: [], ended: new Map() };
    return removeLeftProxies(w).then((error) => ({ done, error }));
  };
  const [a, b] = [proxies[0].ID, proxies[1].ID];
  assert.deepEqual(await run(proxies), { done: [`container stop -t 2 ${a}`, `container rm ${a}`, `container stop -t 2 ${b}`, `container rm ${b}`], error: undefined });
  // A session that started meanwhile is not touched, and neither is the one of another project.
  assert.deepEqual((await run([...proxies, box('agent', 'd')])).done, []);
});
test('file imports refuse reserved names, traversal and Windows streams', () => {
  for (const bad of ['..', '.', 'NUL.exe', '_installers', 'file:stream', 'a/b', 'a\\b', 'x.'])
    assert.throws(() => safeChild('dir', bad));
});
