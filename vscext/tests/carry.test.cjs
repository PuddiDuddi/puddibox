const test = require('node:test'),
  assert = require('node:assert/strict');
const Module = require('node:module');
const load = Module._load;
Module._load = function (id, ...rest) {
  return id === 'vscode' ? {} : load.call(this, id, ...rest);
};
const { openAlerts, markChecked, carryOver } = require('../out/reviewState');
Module._load = load;

const item = (path, change = 'added') => ({ change, path, detail: '', reason: 'r', inGit: false });
const report = (at, ...changes) => ({ schema: 1, at, kind: 'session', exitCode: 0, changes });
const setup = () => {
  const data = {};
  const ctx = { globalState: { get: (k, d) => data[k] ?? d, update: async (k, v) => void (data[k] = v) } };
  return { ctx, open: (r) => openAlerts(ctx, 'D:\\p', r).map((c) => c.path) };
};

test('open findings stay in the queue after the next session', async () => {
  const { ctx, open } = setup();
  const one = report('1', item('a.exe'), item('b.exe'));
  await markChecked(ctx, 'D:\\p', '1', ['a.exe']);
  await carryOver(ctx, 'D:\\p', '1', openAlerts(ctx, 'D:\\p', one));
  assert.deepEqual(open(one), ['b.exe']);
  const two = report('2', item('c.exe'));
  assert.deepEqual(open(two), ['c.exe', 'b.exe']);
  // The same file again is one item, and the third session still has both.
  assert.deepEqual(open(report('2', item('b.exe', 'changed'))), ['b.exe']);
  await carryOver(ctx, 'D:\\p', '2', openAlerts(ctx, 'D:\\p', two));
  assert.deepEqual(open(report('3')), ['c.exe', 'b.exe']);
  await markChecked(ctx, 'D:\\p', '3', ['b.exe']);
  assert.deepEqual(open(report('3')), ['c.exe']);
});

test('an item kept while the next session runs does not come back, unless undone', async () => {
  const { ctx, open } = setup();
  const one = report('1', item('a.exe'));
  await carryOver(ctx, 'D:\\p', '1', openAlerts(ctx, 'D:\\p', one));
  await markChecked(ctx, 'D:\\p', '1', ['a.exe']);
  assert.deepEqual(open(report('2')), []);
  await markChecked(ctx, 'D:\\p', '1', ['a.exe'], false);
  assert.deepEqual(open(report('2')), ['a.exe']);
});
