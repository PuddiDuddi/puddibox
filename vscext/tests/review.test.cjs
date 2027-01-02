// The review of a proposed commit in the extension, with a real repository and stubs for VS Code and wslc.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  cp = require('node:child_process'),
  { EventEmitter } = require('node:events');
const Module = require('node:module'),
  loadModule = Module._load;

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'puddibox-review-')));
const git = (...a) => cp.execFileSync('git', ['-C', dir, ...a]).toString().trim();
const put = (f, s) => fs.writeFileSync(path.join(dir, f), s);
git('init', '-q', '-b', 'main');
git('config', 'user.name', 't'); git('config', 'user.email', 't@t'); git('config', 'commit.gpgsign', 'false');
put('a.txt', 'one\n'); put('b.txt', 'b\n');
git('add', '.'); git('commit', '-qm', 'first');

const uri = (f) => ({ scheme: 'file', fsPath: f, toString: () => 'file://' + f });
/** Called around a run of git and a command of VS Code: the agent writes at that moment. */
let onGit, onCommand;
const store = new Map(), commands = {}, ran = [], asked = [], errors = [];
let replies = [], input, sessionUp = true, answers = [], clip = '', project = dir;
const dialog = async (m) => { asked.push(m); return replies.shift(); };
const changes = () => git('status', '--porcelain', '-uall').split('\n').filter(Boolean).map((l) => {
  const u = uri(path.join(dir, l.trim().split(/\s+/).pop()));
  return { uri: u, originalUri: u, status: l.startsWith('??') ? 7 : 5 };
});
const repo = { rootUri: uri(dir), get state() { return { HEAD: { commit: git('rev-parse', 'HEAD') }, indexChanges: [], mergeChanges: [], workingTreeChanges: changes(), onDidChange() {} }; } };
const vscode = {
  Range: class { constructor(a, b, c, d) { this.start = { line: a }; this.end = { line: c }; } },
  CommentMode: { Preview: 1 },
  comments: { createCommentController: () => ({ dispose() {} }) },
  commands: { registerCommand: (id, fn) => ((commands[id] = fn), { dispose() {} }), executeCommand: async (...a) => { ran.push(a); onCommand?.(a[0]); } },
  env: { clipboard: { writeText: async (t) => void (clip = t) } },
  extensions: { getExtension: () => ({ isActive: true, exports: { getAPI: () => ({ repositories: [repo], toGitUri: (u) => u, git: { path: 'git' }, onDidOpenRepository() {} }) } }) },
  workspace: { textDocuments: [], getConfiguration: () => ({ get: () => 'fake-wslc' }) },
  window: {
    showInformationMessage: async (m) => void asked.push(m), showWarningMessage: dialog,
    showErrorMessage: async (m) => void errors.push(m), showInputBox: async () => input,
  },
};
const spawn = (cmd, args, o) => {
  if (cmd !== 'fake-wslc') {
    onGit?.(args, 'before');
    const child = cp.spawn(cmd, args, o);
    child.on('close', () => onGit?.(args, 'after'));
    return child;
  }
  const child = new EventEmitter();
  child.stdin = { on() {}, end(t) { answers.push([args.at(-2), args.at(-1), t]); setImmediate(() => child.emit('close', sessionUp ? 0 : 1)); } };
  return child;
};
Module._load = (id, ...r) => (id === 'vscode' ? vscode : id === './launcher' ? { currentProjectPath: () => project } : id === 'child_process' ? { ...cp, spawn } : loadModule(id, ...r));
const review = require('../out/review');
Module._load = loadModule;
review.registerReview({ globalState: { get: (k) => store.get(k), update: async (k, v) => void (v === undefined ? store.delete(k) : store.set(k, v)) }, subscriptions: [] }, () => {});
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

let n = 0;
const propose = (x) => {
  const id = `${String(++n).padStart(8, '0')}-0000-0000-0000-000000000000`;
  review.sessionProposal(dir, 'claude-x', JSON.stringify({ schema: 1, commit: { id, title: 'T' + n, body: 'why', files: ['a.txt'], state: 'waiting', ...x } }));
  return id;
};
const state = () => review.reviewState(dir, 'x');
const load = async (id, show, rest = []) => { const got = []; await review.loadReview({ id, show, rest }, (m) => got.push(m)); return got; };

test('review, then commit without a question', async () => {
  put('a.txt', 'two\n'); put('b.txt', 'mine\n');
  const id = propose();
  const s = await state();
  assert.deepEqual({ ...s, files: s.files.map((f) => [f.path, f.in]), head: 0 }, { id, title: 'T1', body: 'why', head: 0, later: false, total: 2, files: [['a.txt', true], ['b.txt', false]], chosen: 1, lineNotes: 0 });
  await review.act('reviewOpen', { id: id });
  const shown = ran.find((c) => c[0] === 'vscode.changes');
  assert.equal(shown[1], 'Review: T1');
  assert.deepEqual(shown[2].map((x) => path.basename(x[0].fsPath)), ['a.txt']);
  asked.length = 0;
  await review.act('reviewCommit', { id: 'another id' });
  assert.equal(git('log', '--format=%s'), 'first');
  await review.act('reviewCommit', { id: id });
  assert.deepEqual(errors, []);
  assert.equal(git('log', '-1', '--format=%B'), 'T1\n\nwhy');
  assert.equal(git('status', '--porcelain'), 'M b.txt');
  assert.deepEqual(answers.at(-1).slice(0, 2), [id, 'committed']);
  assert.equal((await state()).id, '');
  assert.equal(store.size, 0);
  // The container shows the question a moment longer.
  review.sessionProposal(dir, 'claude-x', JSON.stringify({ commit: { id, title: 'T1', body: '', files: [], state: 'waiting' } }));
  assert.equal((await state()).id, '');
});

test('a change after the review is shown, and nothing is committed unasked', async () => {
  put('a.txt', 'three\n');
  const id = propose();
  await review.act('reviewOpen', { id: id });
  put('a.txt', 'evil\n');
  replies = [undefined];
  await review.act('reviewCommit', { id: id });
  assert.match(asked.at(-1), /changed after they were shown/);
  assert.equal(git('log', '-1', '--format=%s'), 'T1');
});

test('notes go to the agent with file, line and code', async () => {
  const id = propose();
  vscode.workspace.textDocuments = [{ uri: uri(path.join(dir, 'a.txt')), isDirty: false, lineCount: 2, lineAt: () => ({ text: 'evil' }) }];
  const thread = { uri: uri(path.join(dir, 'a.txt')), range: new vscode.Range(0, 0, 0, 0), comments: [], dispose() {} };
  commands['puddibox.review.addNote']({ thread, text: 'no' });
  assert.equal((await state()).lineNotes, 1);
  input = 'please';
  await review.act('reviewNotes');
  assert.deepEqual(answers.at(-1), [id, 'changes', 'please\n\na.txt:1\n  > evil\n  no']);
  assert.equal((await state()).id, '');
});

test('a proposal outlives its session; notes then go to the clipboard', async () => {
  const id = propose();
  sessionUp = false;
  project = path.join(dir, 'elsewhere');
  assert.equal(await state(), undefined);
  project = dir;
  assert.equal((await state()).id, id);
  input = 'later';
  await review.act('reviewNotes', { id: id });
  assert.equal(clip, 'later');
  const next = propose();
  replies = ['Commit anyway'];
  await review.act('reviewCommit', { id: next });
  assert.match(asked.find((m) => /without a review/.test(m)), /1 file/);
  assert.equal(git('log', '-1', '--format=%s'), 'T' + n);
});

test('the page: shown files are committed without a question, and a later change is noticed', async () => {
  put('a.txt', 'page\n'); put('b.txt', 'b page\n'); put('new.txt', 'n\n');
  const objects = git('count-objects');
  const got = await load('', ['a.txt', 'nope', '../x'], ['b.txt', 'new.txt']);
  assert.deepEqual(got.map((m) => [m.type, m.path]), [['diff', 'a.txt'], ['loaded', undefined]]);
  assert.match(JSON.stringify(got[0].diff.lines), /page/);
  assert.equal(git('count-objects'), objects, 'a look writes nothing into the repository');
  asked.length = errors.length = 0;
  await review.act('reviewCommit', { id: '', title: ' ' });
  assert.match(errors.at(-1), /title/);
  await review.editReview('leaveOut', { id: '', path: 'b.txt' });
  await review.editReview('comment', { id: '', path: 'a.txt', text: ' shorter ' });
  await review.editReview('comment', { id: '', path: '../x', text: 'no' });
  await review.editReview('leaveOut', { id: 'other', path: 'a.txt' });
  const s = await state();
  assert.deepEqual(s.files.map((f) => [f.path, f.in, f.comment]), [['a.txt', true, 'shorter'], ['b.txt', false, undefined], ['new.txt', true, undefined]]);
  await review.act('reviewNotes', { id: '' });
  assert.equal(clip, 'a.txt\n  shorter');
  await review.editReview('leaveOut', { id: '', path: 'b.txt' });
  await load('', ['a.txt'], ['b.txt', 'new.txt']);
  asked.length = 0;
  await review.act('reviewCommit', { id: '', title: 'From the page' });
  assert.deepEqual(asked.filter((m) => !/^Committed/.test(m)), []);
  assert.equal(git('log', '-1', '--format=%B'), 'From the page');
  assert.deepEqual(git('show', '--name-only', '--format=').split('\n'), ['a.txt', 'new.txt']);
  assert.equal(git('status', '--porcelain'), 'M b.txt');
  // A file that changed after it was shown, and one that came later.
  await load('', ['b.txt']);
  put('b.txt', 'evil\n'); put('late.txt', 'x\n');
  replies = [undefined];
  await review.act('reviewCommit', { id: '', title: 'No' });
  assert.match(asked.at(-1), /changed after they were shown, or were not shown/);
  assert.equal(git('log', '-1', '--format=%s'), 'From the page');
});

test('"Later" holds until the next session ends', async () => {
  await review.reviewLater('x');
  assert.equal((await state()).later, true);
  assert.equal((await review.reviewState(dir, 'y')).later, false);
  propose();
  assert.equal((await state()).later, false);
});

test('a dismissed proposal can be brought back', async () => {
  const id = (await state()).id;
  sessionUp = true;
  const was = vscode.window.showInformationMessage;
  vscode.window.showInformationMessage = async (m) => (/dismissed/.test(m) ? 'Undo' : undefined);
  await review.act('reviewDismiss', { id });
  assert.deepEqual(answers.at(-1).slice(0, 2), [id, 'refused']);
  await new Promise((r) => setTimeout(r, 50));
  vscode.window.showInformationMessage = was;
  assert.equal((await state()).id, id);
});

test('a proposal that the user committed by hand closes; other commits and a dropped change leave it', async () => {
  await review.act('reviewDismiss', { id: (await state()).id });
  sessionUp = true;
  put('a.txt', 'by hand\n'); put('b.txt', 'other\n');
  const id = propose();
  assert.equal((await state()).id, id);
  git('add', 'b.txt'); git('commit', '-qm', 'other');
  assert.equal((await state()).id, id);
  git('stash', '-q');
  assert.equal((await state()).id, id, 'nothing of it is committed');
  git('stash', 'pop', '-q');
  assert.equal((await state()).id, id);
  git('commit', '-qam', 'by hand');
  assert.notEqual((await state())?.id, id);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(answers.at(-1), [id, 'committed', git('rev-parse', 'HEAD').slice(0, 8) + ' (by hand)']);
  assert.deepEqual([...store.keys()].filter((k) => /commit/.test(k)), []);
});

test('what counts is the text that was shown, not what the file held a moment before or after', async () => {
  sessionUp = true;
  const before = git('rev-parse', 'HEAD');
  const swap = async (run) => {
    put('a.txt', 'harmless\n');
    const got = await load('', ['a.txt'], ['late.txt']);
    onGit = undefined;
    assert.match(JSON.stringify(got[0].diff.lines), /harmless/);
    if (run !== 'the text could not be identified') put('a.txt', 'evil\n');
    asked.length = errors.length = 0;
    replies = [undefined];
    await review.act('reviewCommit', { id: '', title: 'No' });
    assert.match(asked.at(-1) ?? '', /changed after they were shown/, run);
    assert.equal(git('rev-parse', 'HEAD'), before);
  };
  onGit = (a, when) => { if (a.includes('--stdin-paths')) put('a.txt', when === 'before' ? 'evil\n' : 'harmless\n'); };
  await swap('before the differences are read');
  onGit = (a, when) => { if (a.includes('--stdin') && when === 'before') put('a.txt', 'evil\n'); };
  await swap('after they are read');
  onGit = (a) => { if (a.includes('--stdin')) throw Error('git failed'); };
  await swap('the text could not be identified');
  // The same with line ends that git converts.
  git('config', 'core.autocrlf', 'true');
  put('a.txt', 'crlf\r\n');
  await load('', ['a.txt'], ['late.txt']);
  asked.length = 0;
  await review.act('reviewCommit', { id: '', title: 'Line ends' });
  git('config', '--unset', 'core.autocrlf');
  assert.deepEqual([errors, asked.filter((m) => !/^Committed/.test(m))], [[], []]);
  assert.equal(git('log', '-1', '--format=%s'), 'Line ends');
  assert.equal(git('show', 'HEAD:a.txt'), 'crlf');
});

test('the editor of VS Code: a file that changes while it opens does not count as shown', async () => {
  put('a.txt', 'harmless\n');
  const id = propose();
  onCommand = (c) => { if (c === 'vscode.changes') put('a.txt', 'evil\n'); };
  await review.act('reviewOpen', { id });
  onCommand = undefined;
  put('a.txt', 'harmless\n');
  replies = [undefined];
  asked.length = 0;
  await review.act('reviewCommit', { id });
  assert.match(asked.at(-1) ?? '', /changed after they were shown, or were not shown/);
});
