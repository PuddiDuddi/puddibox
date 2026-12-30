import { spawn, execFile } from 'child_process';
import { createInterface } from 'readline';
import * as net from 'net';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';

export function script(file: string, args: string[], line: (s: string) => void, timeout = 900000) {
  const c = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, ...args],
    { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let cancelled = false;
  function cancel() {
    if (!c.pid || c.exitCode !== null || cancelled) return;
    cancelled = true;
    execFile(
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
      ['/pid', String(c.pid), '/t', '/f'],
      { windowsHide: true, shell: false },
      (e) => {
        if (e) c.kill();
      },
    );
  }
  const timer = setTimeout(cancel, timeout);
  const done = new Promise<number>((resolve, reject) => {
    c.on('error', reject);
    for (const stream of [c.stdout, c.stderr]) {
      const lines = createInterface({ input: stream });
      lines.on('line', (s) => {
        if (s.length > 4194304) {
          cancel();
          return;
        }
        line(s);
      });
    }
    c.on('close', (code) => {
      if (cancelled) reject(Error('Cancelled'));
      else resolve(code ?? 1);
    });
  }).finally(() => clearTimeout(timer));
  return { cancel, done };
}
// A per-user pipe is released by Windows even if the extension host crashes.
export function buildLock() {
  const name = crypto.createHash('sha256').update(os.homedir()).digest('hex').slice(0, 20);
  return new Promise<net.Server>((resolve, reject) => {
    const server = net.createServer((s) => s.destroy());
    server.once('error', () => reject(Error('Another window is building an image.')));
    server.listen('\\\\.\\pipe\\puddibox-build-' + name, () => resolve(server));
  });
}
