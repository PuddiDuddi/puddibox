// The queue: what the user has to decide, in which order, and where the page goes next.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../media/logic.js');
const file = (path, more) => ({ kind: 'changed', path, stamp: '1', in: true, ...more });
const S = (more) => ({ project: { name: 'p' }, sessions: [], domains: [], images: { state: 'ok', missing: [] }, ...more });
const review = (more) => ({ id: '', title: '', total: 1, chosen: 1, files: [file('a')], later: false, lineNotes: 0, ...more });
const ids = (s, q) => logic.todo(s, q).map((t) => t.id + t.level);

test('requests come first, the one with the least time on top', () => {
  const q = { win: { command: 'ver', expires: 900 }, site: { domains: ['a.org'], expires: 500 } };
  const s = S({ session: { mode: 'normal' }, internetOpen: true, review: review({ id: 'x', title: 'T' }), net: { blocked: [{ domain: 'b.org' }] }, updateDue: 'old' });
  assert.deepEqual(ids(s, q), ['site1', 'win1', 'internet2', 'review3', 'blocked4', 'update4']);
  assert.equal(logic.status(s, q).needs, 4);
  assert.match(logic.status(s, q).text, /all sites open/);
  assert.deepEqual(ids(S({ session: {} }), { busy: true, install: { packages: ['x'] } }), ['install4']);
});

test('one review: no item while the agent works, and low priority for own changes', () => {
  const alerts = { items: [{ path: 'x.exe' }] }, last = { when: 'now' };
  assert.deepEqual(ids(S({ session: {}, review: review() })), []);
  assert.deepEqual(ids(S({ review: review() })), ['review4']);
  assert.deepEqual(ids(S({ review: review(), lastSession: last, alerts })), ['review3']);
  assert.deepEqual(ids(S({ review: review({ later: true }), lastSession: last, alerts })), ['left2', 'review4']);
  assert.deepEqual(ids(S({ lastSession: last, alerts })), ['left2']);
});

test('tests, docs and lock files come last', () => {
  const r = review({ files: ['docs/a.md', 'z.ts', 'package-lock.json', 'a.ts', 'src/x.test.ts'].map((p) => file(p, { in: p !== 'a.ts' })) });
  assert.deepEqual(logic.inCommit(r).map((f) => f.path), ['z.ts', 'docs/a.md', 'package-lock.json', 'src/x.test.ts']);
  assert.deepEqual(logic.outside(r).map((f) => f.path), ['a.ts']);
});

test('a check that was not complete is urgent, with its reason', () => {
  const s = S({ lastSession: { when: 'now' }, incomplete: 'too many files' });
  assert.deepEqual(ids(s), ['incomplete2']);
  assert.equal(logic.todo(s)[0].about, 'too many files');
  assert.equal(logic.status(s).needs, 1);
});
