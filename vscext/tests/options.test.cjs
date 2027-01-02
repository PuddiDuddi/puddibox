// .env files, and the folders that are separate from Windows: what an old and a new launcher report, and what a click does.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module'),
  load = Module._load;

const runs = [], asked = [];
let status, code = 0, output = [], pick;
const stubs = {
  vscode: { window: { showWarningMessage: async (...a) => { asked.push(a); return pick; } } },
  './launcher': { launcherPath: () => 'box.ps1', getProjectStatus: async (p, force) => { if (force) runs.push('read'); return status; } },
  './jobs': { script: (file, args, line) => { runs.push([file, ...args]); output.forEach(line); return { done: code === 'throw' ? Promise.reject(Error('no powershell')) : Promise.resolve(code) }; } },
};
Module._load = (id, ...r) => stubs[id] ?? load(id, ...r);
const { envFiles, setEnvFiles, dependencies, resetDependencies } = require('../out/projectOptions');
const old = { id: 'p', project: 'D:\\P', features: ['gui'], volumes: { config: 'the-config', venv: 'v', uvCache: 'u' } };
const now = (x, isolated = []) => ({ ...old, features: ['envFiles', 'isolated', 'resetDependencies'], volumes: { ...old.volumes, isolated }, ...x });
Module._load = load;

test('an older launcher has neither, and nothing but "shown" means visible', () => {
  assert.equal(envFiles(old), undefined);
  assert.equal(dependencies(old, false), undefined);
  assert.deepEqual([now({ envFiles: 'shown' }), now({ envFiles: 'hidden' }), now({}), now({ envFiles: 1 })].map(envFiles), ['shown', 'hidden', 'hidden', 'hidden']);
  assert.deepEqual(dependencies(now({ isolatedExtra: ['gen', 7] }, ['a', 'b']), false), { state: 'idle', folders: 2, extra: ['gen'] });
  assert.deepEqual(dependencies(now({ isolatedExtra: null }, null), true), { state: 'busy', folders: 0, extra: [] });
});

test('a choice runs the launcher once, shows that it is saved, and reports a failure', async () => {
  status = old;
  assert.equal(await setEnvFiles('D:\\P', 'show', () => assert.fail()), undefined);
  assert.deepEqual(runs, []);
  status = now({ envFiles: 'hidden' });
  const seen = [];
  const first = setEnvFiles('D:\\P', 'show', () => seen.push(envFiles(status)));
  await setEnvFiles('D:\\P', 'hide', () => assert.fail());
  assert.equal(await first, undefined);
  assert.deepEqual(runs, [['box.ps1', '-Path', 'D:\\P', '-SetEnvFiles', 'show'], 'read']);
  assert.deepEqual(seen, ['saving', 'hidden']);
  code = 1; output = ['', 'no access'];
  assert.equal(await setEnvFiles('D:\\P', 'show', () => {}), 'no access');
  code = 'throw'; output = [];
  assert.match(await setEnvFiles('D:\\P', 'show', () => {}), /no powershell/);
  assert.equal(envFiles(status), 'hidden');
});

test('reset asks, names what goes and what stays, and runs the launcher only after a yes', async () => {
  const watcher = { sessions: [{ id: 'p', running: true }], refresh: async () => {} };
  const reset = (changed = () => {}) => resetDependencies('D:\\P', watcher, changed);
  const ran = () => runs.filter((r) => r !== 'read');
  runs.length = 0; code = 0;
  status = old;
  assert.equal(await reset(), undefined);
  status = now({}, Array.from({ length: 30 }, (_, i) => 'iso-' + i));
  assert.match(await reset(), /stop the running session/);
  assert.equal(asked.length, 0);
  watcher.sessions = [{ id: 'another', running: true }];
  assert.equal(await reset(), undefined);
  assert.deepEqual(ran(), []);
  const { detail, modal } = asked[0][1];
  assert.ok(modal && /Conversations and agent settings stay/.test(detail) && /\nv\nu\niso-0\n/.test(detail) && /and 12 more/.test(detail));
  assert.doesNotMatch(detail, /the-config/);
  pick = 'Reset';
  const seen = [];
  assert.equal(await reset(() => seen.push(dependencies(status, false).state)), undefined);
  assert.deepEqual(ran(), [['box.ps1', '-Path', 'D:\\P', '-ResetDependencies']]);
  assert.deepEqual(seen, ['resetting', 'idle']);
  code = 1; output = ['WARNING: iso-3 was not removed', '', 'in use'];
  assert.equal(await reset(), 'WARNING: iso-3 was not removed in use');
});
