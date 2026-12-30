import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Settings that the launcher needs too, so they are in a file and not in VS Code settings.
// The file has a fixed place; lib/settings.ps1 reads the same one.
export const DEFAULT_HOME = path.join(os.homedir(), 'puddibox');
const file = path.join(DEFAULT_HOME, 'settings.json');

export function readSettings(): Record<string, unknown> {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw Error(`${file} cannot be read: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function writeSettings(change: Record<string, unknown>): void {
  const all = { ...readSettings(), ...change };
  for (const k of Object.keys(all)) if (all[k] === undefined) delete all[k];
  fs.mkdirSync(DEFAULT_HOME, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

/** Same rule as lib/settings.ps1: a full path on a local drive. */
export const isLocalFolder = (p: unknown): p is string =>
  typeof p === 'string' && /^[A-Za-z]:\\[^<>:"|?*\r\n]*$/.test(p) && !p.split('\\').includes('..');

function load(): string {
  try {
    const d = readSettings().dataDir;
    return isLocalFolder(d) ? path.normalize(d) : DEFAULT_HOME;
  } catch {
    return DEFAULT_HOME;
  }
}
/** Session state, allowlists and Windows tools. Read once: a change asks for a window reload. */
export const dataDir = load();
