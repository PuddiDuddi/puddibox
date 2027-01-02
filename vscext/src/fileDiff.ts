import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// The diff of one file for the puddibox page, and "Undo this file". Names and contents come from the
// agent. git is used only to read objects (cat-file, ls-tree): no diff, no textconv, no filters, no
// hooks, so nothing that a repository configures runs. Links are never followed.

/** Largest file that is compared in the page. */
export const MAX_DIFF_BYTES = 512 * 1024;
const MAX_UNDO_BYTES = 64 * 1024 * 1024;
const MAX_LINES = 1500;
const MAX_WIDTH = 1000;
const MAX_EDITS = 1500;
const CONTEXT = 3;

export interface DiffLine { t: ' ' | '+' | '-' | '@'; a?: number; b?: number; s: string }
export interface FileDiff {
  status: 'ok' | 'binary' | 'large' | 'link' | 'folder' | 'missing' | 'unavailable';
  note?: string;
  lines: DiffLine[];
  /** Lines left out at the end. */
  more: number;
  /** All added and removed lines, also those left out. Absent when nothing was compared. */
  plus?: number;
  minus?: number;
}
/** The bytes that a diff shows; absent when it does not show the text. A deleted file has none. */
export interface ShownDiff { diff: FileDiff; data?: Buffer }

type Read = { status: 'ok'; data: Buffer } | { status: 'large' | 'link' | 'folder' | 'missing' };

/** Parts of a path inside the project, or undefined for anything that could leave it. */
export function parts(rel: string): string[] | undefined {
  const p = rel.replace(/\/$/, '').split('/');
  const bad = (x: string): boolean => !x || x === '.' || x === '..' || /[\\\x00]/.test(x) || (process.platform === 'win32' && x.includes(':'));
  return p.some(bad) ? undefined : p;
}

function inside(root: string, full: string): boolean {
  return full.toLowerCase().startsWith(root.toLowerCase().replace(/[\\/]$/, '') + path.sep);
}

/** What is at a path of the project, walking it part by part so that no link or junction is followed. */
function locate(project: string, rel: string): { full: string; stat?: fs.Stats; blocked?: 'link' | 'missing' } {
  const p = parts(rel);
  const root = fs.realpathSync(project);
  if (!p) return { full: root, blocked: 'missing' };
  let full = root;
  for (let i = 0; i < p.length; i++) {
    full = path.join(full, p[i]);
    let stat: fs.Stats;
    try { stat = fs.lstatSync(full); } catch { return { full: path.join(root, ...p), blocked: 'missing' }; }
    if (stat.isSymbolicLink()) return { full, blocked: 'link' };
    if (i === p.length - 1) return { full, stat };
    if (!stat.isDirectory()) return { full: path.join(root, ...p), blocked: 'missing' };
  }
  return { full, blocked: 'missing' };
}

export function readInside(project: string, rel: string, max = MAX_DIFF_BYTES): Read {
  const at = locate(project, rel);
  if (!at.stat) return { status: at.blocked ?? 'missing' };
  if (at.stat.isDirectory()) return { status: 'folder' };
  if (!at.stat.isFile()) return { status: 'link' };
  let fd: number | undefined;
  try {
    fd = fs.openSync(at.full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const open = fs.fstatSync(fd);
    // A folder above can be swapped for a link between the check and the open.
    const now = fs.lstatSync(at.full);
    if (!inside(fs.realpathSync(project), fs.realpathSync(at.full)) || open.ino !== now.ino || open.dev !== now.dev || !open.isFile()) return { status: 'link' };
    if (open.size > max) return { status: 'large' };
    const data = Buffer.alloc(open.size);
    let n = 0;
    while (n < data.length) {
      const got = fs.readSync(fd, data, n, data.length - n, n);
      if (!got) break;
      n += got;
    }
    return { status: 'ok', data: data.subarray(0, n) };
  } catch {
    return { status: 'missing' };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function git(gitPath: string, project: string, args: string[], maxBuffer: number): Promise<Buffer | undefined> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1' };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return new Promise((resolve) => {
    execFile(
      gitPath,
      ['-c', 'core.fsmonitor=false', '-c', 'protocol.allow=never', '--literal-pathspecs', '-C', project, ...args],
      // Never the project as the working folder: Windows would look there for git.exe first.
      { cwd: os.tmpdir(), env, encoding: 'buffer', shell: false, windowsHide: true, maxBuffer, timeout: 10000 },
      (err, stdout) => resolve(err ? undefined : stdout),
    );
  });
}

/** A file as the last commit has it. 'missing': not in that commit. */
export async function headFile(gitPath: string, project: string, rel: string, max = MAX_DIFF_BYTES): Promise<Read> {
  if (!parts(rel)) return { status: 'missing' };
  const tree = await git(gitPath, project, ['ls-tree', '-z', '-l', 'HEAD', '--', rel], 65536);
  const m = tree && /^(\d{6}) (\w+) ([0-9a-f]{40,64})\s+(\d+|-)\t/.exec(tree.toString('utf8'));
  if (!m) return { status: 'missing' };
  if (m[1] === '120000') return { status: 'link' };
  if (m[2] !== 'blob') return { status: 'folder' };
  if (Number(m[4]) > max) return { status: 'large' };
  const data = await git(gitPath, project, ['cat-file', 'blob', m[3]], max + 1024);
  return data ? { status: 'ok', data } : { status: 'missing' };
}

const binary = (b: Buffer): boolean => b.subarray(0, 8000).includes(0);

/** Direction marks and other invisible characters can make code read differently; show their codes. */
const visible = (s: string): string =>
  s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
    (c) => `⟨U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`);

function lines(b: Buffer): string[] {
  const out = b.toString('utf8').split('\n');
  if (out[out.length - 1] === '') out.pop();
  return out.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
}

/** Myers, between the common start and end. Too many differences: all old lines out, all new ones in. */
function compare(a: string[], b: string[]): (' ' | '+' | '-')[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end), y = b.slice(start, b.length - end);
  const n = x.length, m = y.length;
  const trace: Int32Array[] = [];
  const max = Math.min(n + m, MAX_EDITS);
  const v = new Int32Array(2 * max + 3);
  const at = max + 1;
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(at - d - 1, at + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let i = k === -d || (k !== d && v[at + k - 1] < v[at + k + 1]) ? v[at + k + 1] : v[at + k - 1] + 1;
      let j = i - k;
      while (i < n && j < m && x[i] === y[j]) { i++; j++; }
      v[at + k] = i;
      if (i >= n && j >= m) { found = d; break; }
    }
  }
  const mid: (' ' | '+' | '-')[] = [];
  if (found < 0) {
    for (let i = 0; i < n; i++) mid.push('-');
    for (let j = 0; j < m; j++) mid.push('+');
  } else {
    let i = n, j = m;
    for (let d = found; d > 0; d--) {
      const old = trace[d], o = d + 1;
      const k = i - j;
      const down = k === -d || (k !== d && old[o + k - 1] < old[o + k + 1]);
      const pk = down ? k + 1 : k - 1;
      const pi = old[o + pk], pj = pi - pk;
      while (i > pi && j > pj && x[i - 1] === y[j - 1]) { mid.push(' '); i--; j--; }
      mid.push(down ? '+' : '-');
      i = pi;
      j = pj;
    }
    while (i > 0 && j > 0) { mid.push(' '); i--; j--; }
    mid.reverse();
  }
  return [...Array<' '>(start).fill(' '), ...mid, ...Array<' '>(end).fill(' ')];
}

/** Changed lines with a few lines around them. */
export function diffLines(before: Buffer, after: Buffer): { lines: DiffLine[]; more: number; plus: number; minus: number } {
  const a = lines(before), b = lines(after);
  const ops = compare(a, b);
  const near = new Uint8Array(ops.length);
  ops.forEach((op, i) => {
    if (op !== ' ') near.fill(1, Math.max(0, i - CONTEXT), i + CONTEXT + 1);
  });
  const out: DiffLine[] = [];
  let i = 0, j = 0, more = 0, gap = true;
  ops.forEach((op, k) => {
    const text = op === '+' ? b[j] : a[i];
    if (near[k]) {
      if (out.length >= MAX_LINES) more++;
      else {
        if (gap) out.push({ t: '@', s: `line ${j + 1}` });
        out.push({
          t: op,
          a: op === '+' ? undefined : i + 1,
          b: op === '-' ? undefined : j + 1,
          s: visible(text.length > MAX_WIDTH ? text.slice(0, MAX_WIDTH) + ' …' : text),
        });
      }
      gap = false;
    } else gap = true;
    if (op !== '+') i++;
    if (op !== '-') j++;
  });
  return { lines: out, more, plus: ops.filter((x) => x === '+').length, minus: ops.filter((x) => x === '-').length };
}

const without = (status: FileDiff['status'], note: string): FileDiff => ({ status, note, lines: [], more: 0 });

const WHY = {
  large: 'Too large to show here.',
  link: 'This is a link. It is not opened, because a link can point outside the project.',
  folder: 'This is a folder.',
  missing: 'The file is not there any more.',
};

/** `from` is the path in the last commit; undefined for a file that the commit does not have. */
export async function fileDiff(gitPath: string | undefined, project: string, rel: string, from: string | undefined, deleted: boolean): Promise<FileDiff> {
  return (await shownDiff(gitPath, project, rel, from, deleted)).diff;
}

/** The same with the bytes it was made from. The file is read once. */
export async function shownDiff(gitPath: string | undefined, project: string, rel: string, from: string | undefined, deleted: boolean): Promise<ShownDiff> {
  const none = (status: FileDiff['status'], note: string): ShownDiff => ({ diff: without(status, note) });
  const after: Read = deleted ? { status: 'ok', data: Buffer.alloc(0) } : readInside(project, rel);
  if (after.status !== 'ok') return none(after.status, WHY[after.status]);
  let before: Read = { status: 'ok', data: Buffer.alloc(0) };
  let note = from === undefined ? 'New file.' : undefined;
  if (from !== undefined) {
    if (!gitPath) return none('unavailable', 'Git is not available, so there is nothing to compare with.');
    before = await headFile(gitPath, project, from);
    if (before.status === 'missing') {
      before = { status: 'ok', data: Buffer.alloc(0) };
      note = 'Not in the last commit: the whole file is shown.';
    } else if (before.status !== 'ok') return none(before.status, WHY[before.status]);
    else if (deleted) note = 'Deleted.';
    else if (from !== rel) note = `Renamed from ${from}.`;
  }
  if (binary(before.data) || binary(after.data)) return none('binary', 'Binary file.');
  const d = diffLines(before.data, after.data);
  if (!d.lines.length && !note) note = 'No difference in the text (line endings or file mode only).';
  return { diff: { status: 'ok', note, ...d }, data: deleted ? undefined : after.data };
}

/** The folder of a file, created where needed. Refuses links on the way. */
function folderFor(project: string, rel: string): string {
  const p = parts(rel);
  if (!p) throw Error('Not a path in the project.');
  let full = fs.realpathSync(project);
  for (const part of p.slice(0, -1)) {
    full = path.join(full, part);
    try {
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink() || !st.isDirectory()) throw Error(`${part} is a link or a file. Nothing was changed.`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      fs.mkdirSync(full);
    }
  }
  return path.join(full, p[p.length - 1]);
}

/** Writes the file of the last commit back (at `from`), and removes `rel` when it was renamed. */
export async function restoreFile(gitPath: string, project: string, rel: string, from: string): Promise<void> {
  const head = await headFile(gitPath, project, from, MAX_UNDO_BYTES);
  if (head.status !== 'ok') throw Error('The last commit has no plain file that can be written back. Use Source Control.');
  let data = head.data;
  if (data.subarray(0, 40).toString() === 'version https://git-lfs.github.com/spec/') throw Error('This file is in Git LFS. Undo it in Source Control.');
  if (!binary(data) && !data.includes('\r')) {
    // Without filters git gives LF. Keep CRLF where the working copy, or git for new files, uses it.
    const now = readInside(project, rel, MAX_UNDO_BYTES);
    const auto = (await git(gitPath, project, ['config', '--get', 'core.autocrlf'], 1024))?.toString().trim() === 'true';
    if (now.status === 'ok' ? now.data.includes('\r\n') : auto) data = Buffer.from(data.toString('latin1').replace(/\n/g, '\r\n'), 'latin1');
  }
  const target = folderFor(project, from);
  let mode: number | undefined;
  try {
    const st = fs.lstatSync(target);
    if (!st.isFile()) throw Error('A link or a folder is at this path now. Nothing was changed.');
    mode = st.mode;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const tmp = `${target}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, data, { flag: 'wx', mode });
  try {
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  if (from !== rel) {
    const old = locate(project, rel);
    if (old.stat?.isFile()) fs.unlinkSync(old.full);
  }
}

/** Absolute path of a plain file of the project, for deleting a new file. */
export function plainFile(project: string, rel: string): string | undefined {
  const at = locate(project, rel);
  return at.stat?.isFile() ? at.full : undefined;
}
