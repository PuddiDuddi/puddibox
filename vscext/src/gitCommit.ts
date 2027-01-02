import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Commits files of the project without `git commit`: hooks can start tools that run code of the
// agent. The files go into an index of our own, the tree is compared with what the user reviewed,
// and exactly that tree is committed.

export interface Snapshot {
  /** Empty before the first commit. */
  head: string;
  /** Per path what the commit would hold: "mode object", or "deleted". Files without a change are not in it. */
  files: Map<string, string>;
}
export interface Commit { id: string; /** Empty for the first commit. */ parent: string; paths: string[] }

interface Out { code: number; out: string; err: string }
type Run = (args: string[], opts?: { input?: string | Buffer; index?: string; ok?: number[] }) => Promise<Out>;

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

/** Whether a path is in the project, but not in its .git, which the agent cannot write. */
function ofProject(project: string, file: string): boolean {
  const rel = path.relative(path.resolve(project), file);
  return !!rel && !path.isAbsolute(rel) && !/^\.\.([\\/]|$)/.test(rel) && !/^\.git([\\/]|$)/i.test(rel);
}
/** A path as Git for Windows writes it: "~/x", "/c/x". */
function gitWord(base: string, word: string): string {
  let w = word.replace(/^~(?=[\\/])/, () => os.homedir());
  if (process.platform === 'win32') w = w.replace(/^\/([a-z])(?=\/|$)/i, '$1:');
  else w = w.replace(/\\/g, '/');
  return path.resolve(base, w);
}
const isFile = (full: string): boolean => { try { return fs.statSync(full).isFile(); } catch { return false; } };
/** Whether a command of the git settings runs or reads a file of the project. */
function usesProject(project: string, text: string): boolean {
  // Filters start in the project folder.
  const command = text.replace(/\$\(git rev-parse --show-toplevel\)|`git rev-parse --show-toplevel`|\$PWD\b|\$\{PWD\}/g, '.');
  // The whole path first: it can have spaces.
  const flat = (x: string): string => (process.platform === 'win32' ? x.replace(/\\+/g, '/').replace(/(^|[\s"'=])\/([a-z])\//gi, '$1$2:/').toLowerCase() : x);
  const root = flat(path.resolve(project)) + '/';
  if (flat(command).split(root).slice(1).some((rest) => !/^\.git\//i.test(rest))) return true;
  return command.split(/[\s;|&()<>]+/).flatMap((w, i) => {
    const plain = w.replace(/["']/g, '');
    return plain ? [[plain, i] as const, ...(plain.includes('=') ? [[plain.slice(plain.indexOf('=') + 1), i + 1] as const] : [])] : [];
  }).some(([w, i]) => {
    const slash = /[\\/]/.test(w);
    // The first word without a folder is looked up in PATH.
    if (!w || (!i && !slash)) return false;
    const full = gitWord(project, w);
    if (!ofProject(project, full)) return false;
    // Also a file that is not there at this moment; but "s/a/b/" of a sed command is no path.
    const top = path.join(path.resolve(project), path.relative(path.resolve(project), full).split(path.sep)[0]);
    return slash ? fs.existsSync(top) : isFile(full);
  });
}
/**
 * "git add" and "git hash-object" run the filter programs of the git settings. One that is in the project, or
 * is named by a settings file there, is code that the agent can write. Such a settings file is refused also
 * without a filter: it can name a program for signing.
 */
async function refuseOwnFilters(run: Run, project: string): Promise<void> {
  const raw = (await run(['config', '--list', '--show-origin', '-z'])).out.split('\0');
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const at = raw[i + 1].indexOf('\n');
    const key = at < 0 ? raw[i + 1] : raw[i + 1].slice(0, at), value = at < 0 ? '' : raw[i + 1].slice(at + 1);
    const origin = raw[i].startsWith('file:') ? gitWord(project, raw[i].slice(5)) : undefined;
    if (/^filter\..*\.(clean|process|smudge)$/is.test(key) && (usesProject(project, value) || (origin && ofProject(project, origin)))) {
      throw Error(`Git is set to run a program of this project (${key}). The agent can change it, so the review does not use it. Move the program out of the project.`);
    }
    if (/^include(if\..*)?\.path$/is.test(key) && value && ofProject(project, gitWord(origin ? path.dirname(origin) : project, value))) {
      throw Error(`Git reads settings from a file of this project (${value}). The agent can change it, so the review does not use it. Move the file out of the project.`);
    }
  }
}

/** The last commit; empty on a branch without one, as after `git init`. */
async function lastCommit(run: Run): Promise<string> {
  const head = await run(['rev-parse', '--verify', '-q', 'HEAD^{commit}'], { ok: [0, 1] });
  if (!head.code) return head.out.trim();
  // A branch that names a commit which git cannot read is damaged, not new.
  if (!(await run(['rev-parse', '--verify', '-q', 'HEAD'], { ok: [0, 1] })).code) throw Error('Git cannot read the last commit of this repository.');
  return '';
}

async function take(run: Run, project: string, tmp: string, paths: readonly string[]): Promise<Snapshot & { index: string }> {
  await refuseOwnFilters(run, project);
  const index = path.join(tmp, 'index');
  const id = await lastCommit(run);
  await run(['read-tree', id || '--empty'], { index });
  if (paths.length) await run(['add', '-A', ...FROM_STDIN], { index, input: list(paths) });
  // Before the first commit: compared with the empty tree.
  const base = id || (await run(['hash-object', '-t', 'tree', '--stdin'])).out.trim();
  const raw = (await run(['diff-index', '--cached', '--raw', '--no-renames', '--no-abbrev', '-z', base], { index })).out.split('\0');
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
    const { head, files } = await take(run, project, tmp, paths);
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
    const now = await take(run, project, tmp, paths);
    if (now.head !== expected.head || differences(now, expected).length) throw Error('The files changed at this moment. Nothing was committed; look at them again.');
    if (!now.files.size) throw Error('These files have no changes to commit.');
    const tree = (await run(['write-tree'], { index: now.index })).out.trim();
    const sign = (await run(['config', '--type=bool', '--get', 'commit.gpgsign'], { ok: [0, 1] })).out.trim() === 'true';
    const id = (await run(['commit-tree', tree, ...(now.head ? ['-p', now.head] : []), ...(sign ? ['-S'] : []), '-F', '-'], { input: message.trim() + '\n' })).out.trim();
    await run(['update-ref', '-m', `commit: ${message.split('\n')[0]}`, 'HEAD', id, now.head || '0'.repeat(id.length)]);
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
    await run(['update-ref', '-m', 'puddibox: undo commit', ...(c.parent ? ['HEAD', c.parent] : ['-d', 'HEAD']), c.id]);
    await refresh(run, c.paths);
  });
}

/** The files in the commits made on top of `base` (empty: all commits). None if `head` does not contain `base`. */
export function committedSince(gitPath: string, project: string, base: string, head: string): Promise<string[]> {
  return withGit(gitPath, project, async (run) => {
    if (base && (await run(['merge-base', '--is-ancestor', base, head], { ok: [0, 1] })).code) return [];
    const args = base ? ['diff-tree', '-r', '--name-only', '--no-renames', '-z', base, head] : ['ls-tree', '-r', '--name-only', '--full-tree', '-z', head];
    return (await run(args)).out.split('\0').filter(Boolean);
  });
}

/** Larger files are not read for a view. They count as not shown. */
const MAX_SHOWN = 64 * 1024 * 1024;

export interface Shown { head: string; /** Per path the object that git would store, or "deleted". */ files: Map<string, string> }

/**
 * What a commit would hold, for files that are about to be shown. Writes nothing into the repository.
 * A link, and a name or a size that is not handled here, is not in the answer.
 */
export function identify(gitPath: string, project: string, paths: readonly string[]): Promise<Shown> {
  return withGit(gitPath, project, async (run) => {
    const head = await lastCommit(run);
    const files = new Map<string, string>();
    const plain: string[] = [];
    for (const p of paths) {
      try {
        const st = fs.lstatSync(path.join(project, p));
        if (st.isFile() && st.size <= MAX_SHOWN && !/^"|[\r\n]/.test(p)) plain.push(p);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') files.set(p, 'deleted');
      }
    }
    if (plain.length) {
      await refuseOwnFilters(run, project);
      const ids = (await run(['hash-object', '--stdin-paths'], { input: plain.join('\n') + '\n' })).out.trim().split('\n');
      if (ids.length === plain.length) plain.forEach((p, i) => files.set(p, ids[i].trim()));
    }
    return { head, files };
  });
}

/** The objects that git would store for these bytes, so that the answer is about what was shown and not about the file now. */
export function identifyBytes(gitPath: string, project: string, shown: ReadonlyMap<string, Buffer>): Promise<Map<string, string>> {
  return withGit(gitPath, project, async (run) => {
    const files = new Map<string, string>();
    if (shown.size) await refuseOwnFilters(run, project);
    for (const [p, input] of shown) files.set(p, (await run(['hash-object', '--stdin', `--path=${p}`], { input })).out.trim());
    return files;
  });
}

/** Files that the commit would change and that were not shown as they are now. */
export function notShown(shown: Shown | undefined, now: Snapshot): string[] {
  const same = (p: string, v: string): boolean => {
    const [mode, object] = v.split(' ');
    return shown?.head === now.head && shown.files.get(p) === (v === 'deleted' ? v : object) && !/^1[26]0000$/.test(mode);
  };
  return [...now.files].filter(([p, v]) => !same(p, v)).map(([p]) => p).sort();
}

/** The paths that are in the index, which only the user writes. */
export function trackedPaths(gitPath: string, project: string, paths: readonly string[]): Promise<string[]> {
  return withGit(gitPath, project, async (run) => {
    const all = new Set((await run(['ls-files', '-z'])).out.split('\0'));
    return paths.filter((p) => all.has(p));
  });
}
