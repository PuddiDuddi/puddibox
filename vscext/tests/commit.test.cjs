// Commits that the agent proposes: the text it sends, and the commit made from the reviewed files.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  { execFileSync } = require('node:child_process');
const { snapshot, differences, commit, undoCommit } = require('../out/gitCommit');
const { readProposal, takes, remarksText } = require('../out/proposal');

// Characters with a meaning in patterns of git. Windows does not allow '*' in names.
const special = `src/żółć [x]${process.platform === 'win32' ? '' : ' *'}.txt`;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'puddibox-commit-test-'));
let n = 0;
function repo() {
  const dir = path.join(root, 'r' + n++);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  const git = (...a) => execFileSync('git', ['-C', dir, ...a]).toString().trim();
  const put = (f, s) => fs.writeFileSync(path.join(dir, f), s);
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) git('config', k, v);
  put('a.txt', 'one\n'); put('b.txt', 'b\n'); put('old.txt', 'x\ny\nz\n');
  git('add', '.'); git('commit', '-qm', 'first');
  return { dir, git, put };
}
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('commits only the chosen files, keeps the rest and what is staged', async () => {
  const { dir, git, put } = repo();
  put('a.txt', 'two\n'); put('b.txt', 'staged\n'); put(special, 'new\n'); put('src/other', '1');
  git('add', 'b.txt'); fs.rmSync(path.join(dir, 'old.txt'));
  const files = ['a.txt', special, 'old.txt'];
  const seen = await snapshot('git', dir, files);
  assert.equal(seen.files.get('old.txt'), 'deleted');
  const c = await commit('git', dir, files, '# Title\n\nBody "x"\n$(id)', seen);
  assert.equal(git('log', '-1', '--format=%B'), '# Title\n\nBody "x"\n$(id)');
  assert.deepEqual(git('-c', 'core.quotepath=false', 'show', '--name-only', '--format=').split('\n').sort(), [...files].sort());
  assert.deepEqual(git('status', '--porcelain').split('\n').sort(), ['?? src/other', 'M  b.txt'].sort());
  assert.equal(git('fsck'), '');
  await undoCommit('git', dir, c);
  assert.equal(git('log', '--format=%s'), 'first');
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'two\n');
  assert.match(git('status', '--porcelain'), / ?M a\.txt/);
  await assert.rejects(undoCommit('git', dir, c));
});

test('a file that changed after the review stops the commit', async () => {
  const { dir, git, put } = repo();
  put('a.txt', 'two\n');
  const seen = await snapshot('git', dir, ['a.txt', 'b.txt']);
  put('a.txt', 'evil\n'); put('b.txt', 'evil\n');
  assert.deepEqual(differences(seen, await snapshot('git', dir, ['a.txt', 'b.txt'])), ['a.txt', 'b.txt']);
  await assert.rejects(commit('git', dir, ['a.txt', 'b.txt'], 't', seen), /changed/);
  assert.equal(git('log', '--format=%s'), 'first');
});

test('no hook runs, and no commit during a merge, without a branch or without a change', async () => {
  const { dir, git, put } = repo();
  const mark = path.join(root, 'hook-ran');
  for (const h of ['pre-commit', 'commit-msg', 'post-commit', 'reference-transaction', 'post-index-change', 'prepare-commit-msg'])
    fs.writeFileSync(path.join(dir, '.git/hooks', h), `#!/bin/sh\necho x > '${mark}'\n`, { mode: 0o755 });
  put('a.txt', 'two\n');
  await commit('git', dir, ['a.txt'], 't', await snapshot('git', dir, ['a.txt']));
  assert.ok(!fs.existsSync(mark));
  await assert.rejects(snapshot('git', dir, ['a.txt']).then((s) => commit('git', dir, ['a.txt'], 't', s)), /no changes/);
  put('a.txt', 'three\n');
  const seen = await snapshot('git', dir, ['a.txt']);
  fs.writeFileSync(path.join(dir, '.git/MERGE_HEAD'), git('rev-parse', 'HEAD'));
  await assert.rejects(commit('git', dir, ['a.txt'], 't', seen), /merge/);
  fs.rmSync(path.join(dir, '.git/MERGE_HEAD'));
  git('update-ref', '--no-deref', 'HEAD', 'HEAD'); fs.writeFileSync(path.join(dir, '.git/HEAD'), git('rev-parse', 'HEAD') + '\n');
  await assert.rejects(commit('git', dir, ['a.txt'], 't', seen), /branch/);
});

test('text of the agent is checked, and notes become a readable answer', () => {
  const id = '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12);
  const read = (x, state = 'waiting') => readProposal(JSON.stringify({ schema: 1, commit: { id, title: 't', body: '', files: [], state, ...x } }));
  assert.equal(read({ title: 'a\u202eb\n c' }).title, 'ab c');
  for (const x of [{ id: 'x' }, { title: ' ' }, { title: 1 }, { files: ['../x'] }, { files: ['/x'] }, { files: [1] }, { body: 'x'.repeat(10001) }]) assert.equal(read(x), undefined);
  assert.equal(read({}, 'committed'), undefined);
  assert.equal(readProposal('{"schema":1,"request":null}'), undefined);
  assert.equal(readProposal('nonsense'), undefined);
  const p = read({ files: ['src', 'a.txt'] });
  assert.deepEqual(['src/x', 'src2/x', 'a.txt', 'a.txt2'].map((f) => takes(p, f)), [true, false, true, false]);
  assert.ok(takes(read({}), 'any'));
  assert.equal(remarksText('All good', [{ path: 'a.ts', line: 3, code: '  let x', text: 'why?\nreally' }]), 'All good\n\na.ts:3\n  > let x\n  why?\n  really');
});
