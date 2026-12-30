import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Commits files of the project without `git commit`: hooks can start tools that run code of the
// agent. The files go into an index of our own, the tree is compared with what the user reviewed,
// and exactly that tree is committed.

export interface Snapshot {
  head: string;
  /** Per path what the commit would hold: "mode object", or "deleted". Files without a change are not in it. */
  files: Map<string, string>;
}
export interface Commit { id: string; parent: string; paths: string[] }

interface Out { code: number; out: string; err: string }
type Run = (args: string[], opts?: { input?: string; index?: string; ok?: number[] }) => Promise<Out>;

/** Calls fn with a git runner and an own folder, which also serves as the empty hooks folder. */
async function withGit<T>(gitPath: string, project: string, fn: (run: Run, tmp: string) => Promise<T>): Promise<T> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'puddibox-commit-'));
  const hooks = path.join(tmp, 'hooks');
  fs.mkdirSync(hooks);
  const run: Run = (args, opts = {}) => new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_LITERAL_PATHSPECS: '1', GIT_NO_LAZY_FETCH: '1' };
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'GIT_NAMESPACE']) delete env[k];
    if (opts.index) env.GIT_INDEX_FILE = opts.index;
    // Never the project as the working folder: Windows would look there for git.exe first.
    const child = spawn(gitPath, ['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${hooks}`, '-c', 'protocol.allow=never', '-C', project, ...args],
      { cwd: os.tmpdir(), env, shell: false, windowsHide: true });
    const out: Buffer[] = [], err: Buffer[] = [];
    // Long enough for a signing program that asks for a password.
    const timer = setTimeout(() => child.kill(), 120_000);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.stdin.on('error', () => {});
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const r = { code: code ?? -1, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8').trim() };
      if ((opts.ok ?? [0]).includes(r.code)) resolve(r);
      else reject(Error(`git ${args[0]}: ${(r.err || `exit code ${r.code}`).slice(-600)}`));
    });
    child.stdin.end(opts.input ?? '');
  });
  try {
    return await fn(run, tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const list = (paths: readonly string[]): string => paths.map((p) => p + '\0').join('');
const FROM_STDIN = ['--pathspec-from-file=-', '--pathspec-file-nul'];

async function take(run: Run, tmp: string, paths: readonly string[]): Promise<Snapshot & { index: string }> {
  const index = path.join(tmp, 'index');
  const head = await run(['rev-parse', '--verify', '-q', 'HEAD^{commit}'], { ok: [0, 1, 128] });
  if (head.code) throw Error('This repository has no commit yet. Make the first one in Source Control.');
  const id = head.out.trim();
  await run(['read-tree', id], { index });
  if (paths.length) await run(['add', '-A', ...FROM_STDIN], { index, input: list(paths) });
  const raw = (await run(['diff-index', '--cached', '--raw', '--no-renames', '--no-abbrev', '-z', id], { index })).out.split('\0');
  const files = new Map<string, string>();
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [, mode, , object, status] = raw[i].split(' ');
    files.set(raw[i + 1], status === 'D' ? 'deleted' : `${mode} ${object}`);
  }
  return { head: id, files, index };
}

/** What a commit of these files would hold now. */
export function snapshot(gitPath: string, project: string, paths: readonly string[]): Promise<Snapshot> {
  return withGit(gitPath, project, async (run, tmp) => {
    const { head, files } = await take(run, tmp, paths);
    return { head, files };
  });
}

/** Paths that differ between two snapshots. */
export function differences(a: Snapshot, b: Snapshot): string[] {
  return [...new Set([...a.files.keys(), ...b.files.keys()])].filter((p) => a.files.get(p) !== b.files.get(p)).sort();
}

/** Commits exactly `expected`; fails without a change when the files or the last commit are different now. */
export function commit(gitPath: string, project: string, paths: readonly string[], message: string, expected: Snapshot): Promise<Commit> {
  return withGit(gitPath, project, async (run, tmp) => {
    const dir = (await run(['rev-parse', '--absolute-git-dir'])).out.trim();
    if (['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'].some((f) => fs.existsSync(path.join(dir, f)))) {
      throw Error('A merge or rebase is in progress. Finish it in Source Control first.');
    }
    if ((await run(['symbolic-ref', '-q', 'HEAD'], { ok: [0, 1] })).code) throw Error('No branch is checked out. Switch to a branch first.');
    const now = await take(run, tmp, paths);
    if (now.head !== expected.head || differences(now, expected).length) throw Error('The files changed at this moment. Nothing was committed; look at them again.');
    if (!now.files.size) throw Error('These files have no changes to commit.');
    const tree = (await run(['write-tree'], { index: now.index })).out.trim();
    const sign = (await run(['config', '--type=bool', '--get', 'commit.gpgsign'], { ok: [0, 1] })).out.trim() === 'true';
    const id = (await run(['commit-tree', tree, '-p', now.head, ...(sign ? ['-S'] : []), '-F', '-'], { input: message.trim() + '\n' })).out.trim();
    await run(['update-ref', '-m', `commit: ${message.split('\n')[0]}`, 'HEAD', id, now.head]);
    const done = { id, parent: now.head, paths: [...now.files.keys()] };
    await refresh(run, done.paths);
    return done;
  });
}

/** The index of the user follows the new commit for these files; what else is staged stays. */
async function refresh(run: Run, paths: readonly string[]): Promise<void> {
  await run(['reset', '-q', ...FROM_STDIN], { input: list(paths) });
}

/** Takes the commit back while it is still the last one. The files stay as they are. */
export function undoCommit(gitPath: string, project: string, c: Commit): Promise<void> {
  return withGit(gitPath, project, async (run) => {
    await run(['update-ref', '-m', 'puddibox: undo commit', 'HEAD', c.parent, c.id]);
    await refresh(run, c.paths);
  });
}
