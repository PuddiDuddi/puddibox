// The review of a proposed commit in the extension, with a real repository and stubs for VS Code and wslc.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  cp = require('node:child_process'),
  { EventEmitter } = require('node:events');
const Module = require('node:module'),
  load = Module._load;

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'puddibox-review-')));
const git = (...a) => cp.execFileSync('git', ['-C', dir, ...a]).toString().trim();
const put = (f, s) => fs.writeFileSync(path.join(dir, f), s);
git('init', '-q', '-b', 'main');
git('config', 'user.name', 't'); git('config', 'user.email', 't@t'); git('config', 'commit.gpgsign', 'false');
put('a.txt', 'one\n'); put('b.txt', 'b\n');
git('add', '.'); git('commit', '-qm', 'first');

const uri = (f) => ({ scheme: 'file', fsPath: f, toString: () => 'file://' + f });
const store = new Map(), commands = {}, ran = [], asked = [], errors = [];
let replies = [], input, sessionUp = true, answers = [], clip = '', project = dir;
const dialog = async (m) => { asked.push(m); return replies.shift(); };
const changes = () => git('status', '--porcelain', '-uall').split('\n').filter(Boolean).map((l) => {
  const u = uri(path.join(dir, l.trim().split(/\s+/).pop()));
  return { uri: u, originalUri: u, status: l.startsWith('??') ? 7 : 5 };
});
const repo = { rootUri: uri(dir), get state() { return { indexChanges: [], mergeChanges: [], workingTreeChanges: changes(), onDidChange() {} }; } };
const vscode = {
  Range: class { constructor(a, b, c, d) { this.start = { line: a }; this.end = { line: c }; } },
  CommentMode: { Preview: 1 },
  comments: { createCommentController: () => ({ dispose() {} }) },
  commands: { registerCommand: (id, fn) => ((commands[id] = fn), { dispose() {} }), executeCommand: async (...a) => void ran.push(a) },
  env: { clipboard: { writeText: async (t) => void (clip = t) } },
  extensions: { getExtension: () => ({ isActive: true, exports: { getAPI: () => ({ repositories: [repo], toGitUri: (u) => u, git: { path: 'git' }, onDidOpenRepository() {} }) } }) },
  workspace: { textDocuments: [], getConfiguration: () => ({ get: () => 'fake-wslc' }) },
  window: {
    showInformationMessage: async (m) => void asked.push(m), showWarningMessage: dialog,
    showErrorMessage: async (m) => void errors.push(m), showInputBox: async () => input,
  },
};
const spawn = (cmd, args, o) => {
  if (cmd !== 'fake-wslc') return cp.spawn(cmd, args, o);
  const child = new EventEmitter();
  child.stdin = { on() {}, end(t) { answers.push([args.at(-2), args.at(-1), t]); setImmediate(() => child.emit('close', sessionUp ? 0 : 1)); } };
  return child;
};
Module._load = (id, ...r) => (id === 'vscode' ? vscode : id === './launcher' ? { currentProjectPath: () => project } : id === 'child_process' ? { ...cp, spawn } : load(id, ...r));
const review = require('../out/review');
Module._load = load;
review.registerReview({ globalState: { get: (k) => store.get(k), update: async (k, v) => void (v === undefined ? store.delete(k) : store.set(k, v)) }, subscriptions: [] }, () => {});
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

let n = 0;
const propose = (x) => {
  const id = `${String(++n).padStart(8, '0')}-0000-0000-0000-000000000000`;
  review.sessionProposal(dir, 'claude-x', JSON.stringify({ schema: 1, commit: { id, title: 'T' + n, body: 'why', files: ['a.txt'], state: 'waiting', ...x } }));
  return id;
};
const state = () => review.reviewState(dir);

test('review, then commit without a question', async () => {
  put('a.txt', 'two\n'); put('b.txt', 'mine\n');
  const id = propose();
  assert.deepEqual(await state(), { id, title: 'T1', body: 'why', files: 1, left: 1, notes: 0, opened: false });
  await review.act('reviewOpen', id);
  const shown = ran.find((c) => c[0] === 'vscode.changes');
  assert.equal(shown[1], 'Review: T1');
  assert.deepEqual(shown[2].map((x) => path.basename(x[0].fsPath)), ['a.txt']);
  asked.length = 0;
  await review.act('reviewCommit', 'another id');
  assert.equal(git('log', '--format=%s'), 'first');
  await review.act('reviewCommit', id);
  assert.deepEqual(errors, []);
  assert.equal(git('log', '-1', '--format=%B'), 'T1\n\nwhy');
  assert.equal(git('status', '--porcelain'), 'M b.txt');
  assert.deepEqual(answers.at(-1).slice(0, 2), [id, 'committed']);
  assert.equal(await state(), undefined);
  assert.equal(store.size, 0);
  // The container shows the question a moment longer.
  review.sessionProposal(dir, 'claude-x', JSON.stringify({ commit: { id, title: 'T1', body: '', files: [], state: 'waiting' } }));
  assert.equal(await state(), undefined);
});

test('a change after the review is shown, and nothing is committed unasked', async () => {
  put('a.txt', 'three\n');
  const id = propose();
  await review.act('reviewOpen', id);
  put('a.txt', 'evil\n');
  replies = [undefined];
  await review.act('reviewCommit', id);
  assert.match(asked.at(-1), /changed after you opened/);
  assert.equal(git('log', '-1', '--format=%s'), 'T1');
});

test('notes go to the agent with file, line and code', async () => {
  const id = propose();
  vscode.workspace.textDocuments = [{ uri: uri(path.join(dir, 'a.txt')), isDirty: false, lineCount: 2, lineAt: () => ({ text: 'evil' }) }];
  const thread = { uri: uri(path.join(dir, 'a.txt')), range: new vscode.Range(0, 0, 0, 0), comments: [], dispose() {} };
  commands['puddibox.review.addNote']({ thread, text: 'no' });
  assert.equal((await state()).notes, 1);
  input = 'please';
  await review.act('reviewNotes', id);
  assert.deepEqual(answers.at(-1), [id, 'changes', 'please\n\na.txt:1\n  > evil\n  no']);
  assert.equal(await state(), undefined);
});

test('a proposal outlives its session; notes then go to the clipboard', async () => {
  const id = propose();
  sessionUp = false;
  project = path.join(dir, 'elsewhere');
  assert.equal(await state(), undefined);
  project = dir;
  assert.equal((await state()).id, id);
  input = 'later';
  await review.act('reviewNotes', id);
  assert.equal(clip, 'later');
  const next = propose();
  replies = ['Commit anyway'];
  await review.act('reviewCommit', next);
  assert.match(asked.find((m) => /without a review/.test(m)), /1 file/);
  assert.equal(git('log', '-1', '--format=%s'), 'T' + n);
});
