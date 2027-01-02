import * as fs from 'fs';
import * as path from 'path';
import { RunResult, parseLabels } from './wslc';

// The volumes and files that puddibox keeps for all projects, and how the user deletes them. Nothing here is
// ever deleted without a question, and every refusal is checked again directly before the deletion.

const ID = '[a-z0-9][a-z0-9_.-]{0,29}-[0-9a-f]{8}';
const CONFIG = new RegExp(`^([a-z0-9]{1,20})-config-(${ID})$`);
const OTHERS: readonly [VolumeType, RegExp][] = [
  ['isolated', new RegExp(`^claude-iso-(${ID})-[0-9a-f]{8}$`)],
  ['venv', new RegExp(`^claude-venv-(${ID})$`)],
  ['uvCache', new RegExp(`^claude-uv-cache-(${ID})$`)],
];
const STATE_FILE = new RegExp(`^(${ID})\\.(?:([a-z-]{1,40})\\.json|(ignored)\\.bin)$`);
const ALLOWLIST_FILE = new RegExp(`^(${ID})\\.txt$`);

export type VolumeType = 'config' | 'venv' | 'uvCache' | 'isolated';
export type FolderState = 'exists' | 'gone' | /** The drive or the share is missing. */ 'unavailable' | /** No path is known. */ 'unknown';
export interface Volume { name: string; type: VolumeType; /** Bytes; absent when it is not known. */ size?: number; created?: string; /** The isolated folder. */ folder?: string }
export interface DataFile { /** "state/<name>" or "allowlist/<name>" */ key: string; holds: string }
export interface Project {
  id: string;
  name: string;
  path?: string;
  state: FolderState;
  /** ISO time. */
  last?: string;
  /** A container of it runs. Undefined: the containers could not be listed. */
  running?: boolean;
  volumes: Volume[];
  files: DataFile[];
}
export interface Overview { projects: Project[]; /** Why the volumes are missing in the list. */ volumeError?: string }
export interface Result { ok: boolean; text: string }

export interface Deps {
  dataDir: string;
  run(args: string[], opts?: { timeoutMs?: number }): Promise<RunResult>;
  /** Ids of the agents that the launcher knows, and the open project. */
  known(): Promise<{ agents: string[]; current?: { id: string; path: string } }>;
  /** The name that the user gave, else the folder. */
  nameOf(id: string, folder: string): string;
  /** A start of this project is on its way in this window. */
  starting(path: string): boolean;
  /** lstat of a project folder or of its drive. */
  stat(path: string): Promise<unknown>;
  ask(title: string, detail: string, button: string): Promise<boolean>;
}

// ---- Output of wslc -----------------------------------------------------------------------------

const failure = (r: RunResult): string => (r.stderr || r.stdout).trim().slice(0, 300) || 'wslc failed';

/** JSON objects from an array, one object, or one object per line. Undefined when something else is in the text. */
function objects(text: string): Record<string, unknown>[] | undefined {
  const t = text.replace(/^\uFEFF/, '').trim();
  if (!t) return [];
  const isObject = (o: unknown): o is Record<string, unknown> => !!o && typeof o === 'object' && !Array.isArray(o);
  try {
    const all: unknown = JSON.parse(t);
    const list = Array.isArray(all) ? all : [all];
    return list.every(isObject) ? list : undefined;
  } catch { /* one object per line */ }
  const out: Record<string, unknown>[] = [];
  for (const line of t.split(/\r?\n/).filter((l) => l.trim())) {
    try {
      const o: unknown = JSON.parse(line);
      if (!isObject(o)) return undefined;
      out.push(o);
    } catch { return undefined; }
  }
  return out;
}

export interface Container { names: string[]; state: string; networks: string[]; id?: string }

/** All containers. Unlike the list for the side bar it throws on anything unclear: a deletion depends on it. */
export async function readContainers(run: Deps['run']): Promise<Container[]> {
  const r = await run(['container', 'list', '--all', '--no-trunc', '--format', 'json']);
  const list = r.code === 0 ? objects(r.stdout) : undefined;
  const texts = (v: unknown): string[] => (typeof v === 'string' ? v.split(',') : Array.isArray(v) ? v.map(String) : []).map((x) => x.trim().replace(/^\//, '')).filter(Boolean);
  const out = list?.map((o) => ({ names: texts(o.Names), state: typeof o.State === 'string' ? o.State.trim().toLowerCase() : '', networks: texts(o.Networks), id: parseLabels(typeof o.Labels === 'string' ? o.Labels : '').id }));
  if (!out || out.some((c) => !c.names.length || !c.state)) throw Error(`the containers could not be listed (${r.code === 0 ? 'unknown answer of wslc' : failure(r)})`);
  return out;
}

/** Whether a container of the project is not clearly stopped: the agent, a proxy or a helper, by label, network or name. */
export const isBusy = (list: readonly Container[], id: string): boolean =>
  list.some((c) => !['exited', 'stopped', 'dead'].includes(c.state)
    && (c.id === id || c.networks.includes(`claude-int-${id}`) || c.names.some((n) => n.toLowerCase().endsWith(`-${id}`))));

/** For one project: why nothing of it may be deleted now, or undefined. */
export async function refusal(run: Deps['run'], id: string): Promise<string | undefined> {
  try {
    return isBusy(await readContainers(run), id) ? 'a container of this project is running; stop the session first' : undefined;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export function classify(name: string, agents: readonly string[]): { id: string; type: VolumeType } | undefined {
  const c = CONFIG.exec(name);
  if (c) return agents.includes(c[1]) ? { id: c[2], type: 'config' } : undefined;
  for (const [type, re] of OTHERS) {
    const m = re.exec(name);
    if (m) return { id: m[1], type };
  }
  return undefined;
}

const UNITS: Record<string, number> = { '': 1, k: 1e3, ki: 1024, m: 1e6, mi: 1024 ** 2, g: 1e9, gi: 1024 ** 3, t: 1e12, ti: 1024 ** 4 };
function bytes(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : undefined;
  const m = typeof v === 'string' ? /^(\d+(?:\.\d+)?)\s*([kmgt]?i?)b?$/i.exec(v.trim()) : null;
  const unit = m && UNITS[m[2].toLowerCase()];
  return m && unit ? Math.round(Number(m[1]) * unit) : undefined;
}

/** Names, and size and time if they are there, from JSON or from a table whose first column is the name. */
export function parseVolumes(text: string): { name: string; size?: number; created?: string }[] {
  const json = objects(text);
  if (!json && /^\s*[[{]/.test(text)) throw Error('unknown answer of wslc');
  if (!json) return text.split(/\r?\n/).map((l) => ({ name: l.trim().split(/\s+/)[0] })).filter((v) => v.name);
  return json.flatMap((o) => {
    const name = o.Name ?? o.name, at = o.CreatedAt ?? o.createdAt ?? o.Created ?? o.created;
    return typeof name === 'string' ? [{ name, size: bytes(o.Size ?? o.size), created: typeof at === 'string' ? at.slice(0, 40) : undefined }] : [];
  });
}

// ---- Projects -----------------------------------------------------------------------------------

/** A full local path or a share. Not a device path, and nothing that leads elsewhere. */
export const isProjectPath = (p: unknown): p is string =>
  typeof p === 'string' && p.length < 1024 && (/^[A-Za-z]:\\[^<>:"|?*\x00-\x1f]*$/.test(p) || /^\\\\[^<>:"|?*\\/\x00-\x1f.][^<>:"|?*\\/\x00-\x1f]*\\[^<>:"|?*\\/\x00-\x1f]+(\\[^<>:"|?*\x00-\x1f]*)?$/.test(p))
  && !p.split(/[\\/]/).some((x) => x === '..' || x === '.');

const STAT_MS = 4000;
export async function folderState(p: string | undefined, stat: Deps['stat']): Promise<FolderState> {
  if (!p) return 'unknown';
  const look = async (f: string): Promise<'there' | 'missing' | 'unclear'> => {
    let timer: NodeJS.Timeout | undefined;
    try {
      // A share that is off can take long to answer.
      const late = new Promise<'unclear'>((resolve) => { timer = setTimeout(() => resolve('unclear'), STAT_MS); });
      return await Promise.race([stat(f).then(() => 'there' as const), late]);
    } catch (e) {
      return ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '') ? 'missing' : 'unclear';
    } finally { clearTimeout(timer); }
  };
  const folder = await look(p);
  if (folder === 'there') return 'exists';
  // Only a folder that is missing on a drive that answers is gone.
  return folder === 'missing' && (await look(path.win32.parse(p).root)) === 'there' ? 'gone' : 'unavailable';
}

function readJson(file: string, max: number): Record<string, unknown> | undefined {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > max) return undefined;
    const o: unknown = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : undefined;
  } catch { return undefined; }
}
const time = (v: unknown): string | undefined => {
  const at = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
};

/** Both are left by a session that was killed, and the check that is still due needs both. */
const isDueCheck = (key: string): boolean => /\.(review\.json|ignored\.bin)$/.test(key);
const HOLDS: Record<string, string> = { 'last-review': 'last check', review: 'check of a session that was killed', ignored: 'check of a session that was killed', project: 'path and last session' };
const TYPES: Record<VolumeType, string> = {
  config: 'conversations and settings of the agent',
  venv: 'Python environment',
  uvCache: 'uv cache',
  isolated: 'packages and build output',
};

/** Plain files directly in the two folders, by project. */
function dataFiles(dataDir: string): Map<string, DataFile[]> {
  const out = new Map<string, DataFile[]>();
  for (const [dir, re] of [['state', STATE_FILE], ['allowlist', ALLOWLIST_FILE]] as const) {
    let names: fs.Dirent[] = [];
    try { names = fs.readdirSync(path.join(dataDir, dir), { withFileTypes: true }); } catch { /* not there yet */ }
    for (const f of names) {
      const m = f.isFile() ? re.exec(f.name) : null;
      if (m) out.set(m[1], [...(out.get(m[1]) ?? []), { key: `${dir}/${f.name}`, holds: dir === 'allowlist' ? 'allowed domains' : HOLDS[m[2] ?? m[3]] ?? 'settings' }]);
    }
  }
  return out;
}

const few = (list: readonly string[], max: number): string => list.slice(0, max).join('\n') + (list.length > max ? `\nand ${list.length - max} more` : '');
const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What of a project goes, in words: one line per kind. */
function losses(volumes: readonly Volume[], files: readonly DataFile[]): string[] {
  const out: string[] = [];
  for (const type of Object.keys(TYPES) as VolumeType[]) {
    const n = volumes.filter((v) => v.type === type).length;
    if (n) out.push(TYPES[type] + (n > 1 ? ` (${count(n, 'volume')})` : ''));
  }
  if (files.length) out.push(`${count(files.length, 'file')}: ${[...new Set(files.map((f) => f.holds))].join(', ')}`);
  if (files.some((f) => isDueCheck(f.key))) out.push('The last session was killed. What it changed was not reported yet, and that check is lost.');
  return out;
}

export function maintenance(d: Deps) {
  /** From "Measure sizes", until the window closes. */
  const sizes = new Map<string, number>();

  async function volumes(agents: readonly string[]): Promise<Map<string, Volume[]>> {
    let r = await d.run(['volume', 'list', '--format', 'json'], { timeoutMs: 30000 });
    if (r.code !== 0) r = await d.run(['volume', 'list'], { timeoutMs: 30000 });
    if (r.code !== 0) throw Error(failure(r));
    const out = new Map<string, Volume[]>();
    for (const v of parseVolumes(r.stdout)) {
      const c = classify(v.name, agents);
      if (c) out.set(c.id, [...(out.get(c.id) ?? []), { ...v, type: c.type, size: sizes.get(v.name) ?? v.size }]);
    }
    return out;
  }

  async function overview(): Promise<Overview> {
    const { agents, current } = await d.known();
    let mine = new Map<string, Volume[]>(), volumeError: string | undefined, containers: Container[] | undefined;
    await Promise.all([
      volumes(agents).then((v) => { mine = v; }, (e) => { volumeError = e instanceof Error ? e.message : String(e); }),
      readContainers(d.run).then((c) => { containers = c; }, () => undefined),
    ]);
    const files = dataFiles(d.dataDir), state = path.join(d.dataDir, 'state');
    const projects = await Promise.all([...new Set([...mine.keys(), ...files.keys()])].map(async (id): Promise<Project> => {
      const info = readJson(path.join(state, `${id}.project.json`), 65536);
      const where = current?.id === id ? current.path : isProjectPath(info?.path) ? info.path : undefined;
      const list = readJson(path.join(state, `${id}.isolated-volumes.json`), 1048576)?.folders;
      const folders = new Map((Array.isArray(list) ? list : []).filter((x) => typeof x?.volume === 'string' && typeof x?.path === 'string').map((x) => [x.volume as string, (x.path as string).slice(0, 300)]));
      const folder = where ? path.win32.basename(where) : '';
      return {
        id,
        name: d.nameOf(id, folder || id.slice(0, -9)),
        path: where,
        state: await folderState(where, d.stat),
        last: time(info?.lastSession) ?? time(readJson(path.join(state, `${id}.last-review.json`), 16777216)?.at),
        running: containers && isBusy(containers, id),
        volumes: (mine.get(id) ?? []).map((v) => ({ ...v, folder: folders.get(v.name) })).sort((a, b) => a.type.localeCompare(b.type) || (a.folder ?? a.name).localeCompare(b.folder ?? b.name)),
        files: files.get(id) ?? [],
      };
    }));
    return { projects: projects.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)), volumeError };
  }

  interface Pick { p: Project; volumes: Volume[]; files: DataFile[] }
  /** What of the request is in the list now. Files stay while the project is there, or may be there. */
  function pick(o: Overview, names: ReadonlySet<string>): Pick[] {
    const chosen = (p: Project, f: DataFile): boolean => names.has(f.key) || (isDueCheck(f.key) && p.files.some((x) => isDueCheck(x.key) && names.has(x.key)));
    return o.projects.map((p) => ({
      p,
      volumes: p.volumes.filter((v) => names.has(v.name)),
      files: p.state === 'gone' || p.state === 'unknown' ? p.files.filter((f) => chosen(p, f)) : [],
    })).filter((x) => x.volumes.length || x.files.length);
  }
  const title = (p: Project): string => (p.state === 'unknown' ? `Unknown project ${p.id}` : p.name) + (p.path ? ` (${p.path})` : '');

  /** `asked`: names of volumes and keys of files, from the page. Undefined when the user said no. */
  async function remove(asked: unknown): Promise<Result | undefined> {
    const names = new Set((Array.isArray(asked) ? asked : []).filter((x): x is string => typeof x === 'string').slice(0, 5000));
    const listed = await overview();
    if (listed.volumeError && [...names].some((n) => !n.includes('/'))) throw Error(`Nothing was deleted: the volumes could not be listed (${listed.volumeError})`);
    const first = pick(listed, names);
    if (!first.length) return { ok: false, text: 'Nothing was deleted. The selected items are not there any more, or may not be deleted.' };
    // The first look. The one that counts comes after the questions.
    const before = await readContainers(d.run).catch((e) => { throw Error(`Nothing was deleted: ${e.message}`); });
    const blocked = first.filter((x) => isBusy(before, x.p.id) || (x.p.path && d.starting(x.p.path)));
    if (blocked.length) return { ok: false, text: `Nothing was deleted. Stop the running session first: ${blocked.map((x) => x.p.name).join(', ')}` };

    const nVolumes = first.reduce((n, x) => n + x.volumes.length, 0), nFiles = first.reduce((n, x) => n + x.files.length, 0);
    const what = [nVolumes ? count(nVolumes, 'volume') : '', nFiles ? count(nFiles, 'file') : ''].filter(Boolean).join(' and ');
    const lines = first.map((x) => `${title(x.p)}\n${losses(x.volumes, x.files).map((l) => `  - ${l}`).join('\n')}`);
    const rest = lines.length > 12 ? `\n\nand ${what.includes('file') ? 'volumes and files' : 'volumes'} of ${lines.length - 12} more projects: ${first.slice(12).map((x) => x.p.name).join(', ').slice(0, 1000)}` : '';
    if (!(await d.ask(`Delete ${what}?`, `This is lost and cannot be undone:\n\n${lines.slice(0, 12).join('\n\n')}${rest}\n\nProject folders are not changed.`, 'Delete'))) return undefined;
    const chats = first.filter((x) => x.volumes.some((v) => v.type === 'config'));
    if (chats.length && !(await d.ask('Delete the conversations too?',
      `All conversations with the agent, and its settings, are lost for:\n\n${few(chats.map((x) => title(x.p)), 30)}\n\nThey are stored nowhere else. With Cancel, nothing of the selection is deleted.`, 'Delete conversations'))) return undefined;

    // The questions can have been open for long.
    const agreed = new Set(first.flatMap((x) => [...x.volumes.map((v) => v.name), ...x.files.map((f) => f.key)]));
    const now = pick(await overview(), agreed);
    let done = 0;
    const errors: string[] = [];
    const mayDelete = async (p: Project): Promise<boolean> => {
      const why = p.path && d.starting(p.path) ? 'a session is starting' : await refusal(d.run, p.id);
      if (why) errors.push(`${p.name}: not deleted, ${why}`);
      return !why;
    };
    for (const { p, volumes: vols, files } of now) {
      if (vols.length) {
        if (!(await mayDelete(p))) continue;
        for (const v of vols) {
          const r = await d.run(['volume', 'rm', v.name], { timeoutMs: 60000 });
          if (r.code === 0) done++;
          else errors.push(`${v.name}: ${failure(r)}`);
          if (r.code === 0) sizes.delete(v.name);
        }
      }
      // Volumes can take a while, so the containers are read again.
      if (!files.length || !(await mayDelete(p))) continue;
      for (const f of files) {
        const full = path.join(d.dataDir, ...f.key.split('/'));
        try {
          if (!fs.lstatSync(full).isFile()) throw Error('not a plain file');
          fs.unlinkSync(full);
          done++;
        } catch (e) { errors.push(`${f.key}: ${e instanceof Error ? e.message : String(e)}`); }
      }
    }
    const missing = agreed.size - now.reduce((n, x) => n + x.volumes.length + x.files.length, 0);
    if (missing) errors.push(`${count(missing, 'item')} changed while the question was open and ${missing === 1 ? 'was' : 'were'} left alone`);
    return { ok: !errors.length, text: [`Deleted ${done} of ${count(agreed.size, 'item')}.`, ...errors].join('\n') };
  }

  /** Reads the sizes with a helper container. Volumes that could not be read keep "unknown". */
  async function measure(): Promise<Result> {
    const all = await overview();
    if (all.volumeError) throw Error(all.volumeError);
    const names = all.projects.flatMap((p) => p.volumes.map((v) => v.name));
    let missing = 0, error = '';
    for (let i = 0; i < names.length; i += 20) {
      const some = names.slice(i, i + 20);
      // A name that is not there any more would be created by -v, so only names of the list of just now.
      const r = await d.run(['run', '--rm', '--user', '0', '--entrypoint', 'du', ...some.flatMap((n, k) => ['-v', `${n}:/v/${k}:ro`]), 'claude-sandbox:local', '-sk', ...some.map((_, k) => `/v/${k}`)], { timeoutMs: 120000 });
      const found = new Map(r.code === 0 ? [...r.stdout.matchAll(/^(\d+)\s+\/v\/(\d+)\s*$/gm)].map((m) => [Number(m[2]), Number(m[1]) * 1024]) : []);
      if (r.code !== 0) error ||= failure(r);
      some.forEach((n, k) => {
        const size = found.get(k);
        if (size === undefined) { sizes.delete(n); missing++; } else sizes.set(n, size);
      });
    }
    return missing ? { ok: false, text: `${count(missing, 'volume')} could not be measured.${error ? `\n${error}` : ''}` } : { ok: true, text: 'Measured.' };
  }

  return { overview, remove, measure };
}
