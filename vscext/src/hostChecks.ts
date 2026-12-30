import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runWslc } from './wslc';

// The host settings of the README ("make once"), read for the setup list. Nothing is written.
// undefined: could not be read.

export interface HostChecks { safeBare?: boolean; noCwdExe?: boolean; loopback?: boolean }

function run(exe: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(exe, args, { cwd: os.tmpdir(), shell: false, windowsHide: true, timeout: 8000 }, (e, out) => {
      const code = e ? (e as NodeJS.ErrnoException).code : 0;
      resolve({ code: typeof code === 'number' ? code : e ? -1 : 0, out: String(out) });
    });
  });
}

/** hostLoopback: none under "session:" of the wslc settings file. */
export function loopbackClosed(text: string): boolean {
  let session = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line) && !line.startsWith('#')) session = /^session:\s*(#.*)?$/.test(line);
    else if (session && /^\s+hostLoopback:\s*['"]?none['"]?\s*(#.*)?$/i.test(line)) return true;
  }
  return false;
}

async function noCwdExe(): Promise<boolean | undefined> {
  if (process.env.NoDefaultCurrentDirectoryInExePath !== undefined) return true;
  if (process.platform !== 'win32') return undefined;
  // setx does not reach a VS Code that already runs.
  const reg = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
  for (const key of ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment']) {
    if ((await run(reg, ['query', key, '/v', 'NoDefaultCurrentDirectoryInExePath'])).code === 0) return true;
  }
  return false;
}

export async function hostChecks(gitPath: string | undefined): Promise<HostChecks> {
  const res: HostChecks = {};
  if (gitPath) {
    const r = await run(gitPath, ['config', '--global', '--get', 'safe.bareRepository']);
    // Exit code 1: not set.
    if (r.code === 0 || r.code === 1) res.safeBare = r.out.trim() === 'explicit';
  }
  res.noCwdExe = await noCwdExe();
  const info = await runWslc(['info']);
  const file = /^\s*Settings file:\s*(.+?)\s*$/m.exec(info.stdout)?.[1];
  if (file && path.isAbsolute(file)) {
    try {
      res.loopback = loopbackClosed(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') res.loopback = false;
    }
  }
  return res;
}
