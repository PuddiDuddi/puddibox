import { ChildProcess, execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { Readable, Writable } from 'stream';
import * as vscode from 'vscode';
import { SessionInfo, SessionWatcher } from './types';
import { runWslc } from './wslc';

// Preview of a web server that runs in the sandbox. Two parts:
//  1. A small forwarder container: one port of the agent container on 127.0.0.1 of Windows.
//  2. A browser with a temporary profile that can reach only that port. A page from the agent runs
//     outside the sandbox; in a normal browser it could send the project anywhere on the internet.

interface Preview { id: string; port: number; container: string; browser: ChildProcess; profile: string }

let current: Preview | undefined;
let busy = false;

/** Port of the sandbox server shown now for this session, if any. */
export function previewPort(sessionId: string): number | undefined {
  return current?.id === sessionId ? current.port : undefined;
}

/** Ports that listen on all interfaces, and those only on loopback, from /proc/net/tcp{,6}. */
export function parseListeners(text: string): { open: number[]; loopback: number[] } {
  const open = new Set<number>();
  const loopback = new Set<number>();
  for (const m of text.matchAll(/^\s*\d+:\s+([0-9A-F]+):([0-9A-F]{4})\s+[0-9A-F]+:[0-9A-F]{4}\s+0A\s/gm)) {
    const port = parseInt(m[2], 16);
    // 127.x.x.x (little endian), Docker DNS included, or ::1.
    if (/^.{6}7F$/.test(m[1]) || m[1] === '00000000000000000000000001000000') loopback.add(port);
    else open.add(port);
  }
  return { open: [...open].sort((a, b) => a - b), loopback: [...loopback].filter((p) => !open.has(p)) };
}

/**
 * Flags that leave the browser one reachable address: 127.0.0.1:<port>. With a proxy the browser
 * looks up no names itself. Not --host-resolver-rules: Chromium shows a warning bar for it.
 */
export function browserArgs(port: number, profile: string): string[] {
  return [
    `--user-data-dir=${profile}`,
    // Everything goes to a proxy that does not exist (port 1), also loopback, except our port.
    '--proxy-server=http://127.0.0.1:1',
    `--proxy-bypass-list=<-loopback>;127.0.0.1:${port}`,
    '--disable-quic',
    // guard() needs it. The browser exits when the pipe closes, so it never runs unguarded.
    '--remote-debugging-pipe',
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    '--disable-background-mode', '--disable-background-networking', '--disable-component-update',
  ];
}

/**
 * A new profile whose DNS goes only to a server that does not exist (port 1), without a fallback to
 * the DNS of Windows. WebRTC looks up names past the proxy; this stops it also if NO_UDP fails.
 */
export function makeProfile(): string {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), PROFILE_PREFIX));
  const dns = { mode: 'secure', templates: 'https://127.0.0.1:1/dns-query' };
  fs.writeFileSync(path.join(profile, 'Local State'), JSON.stringify({ dns_over_https: dns }));
  return profile;
}

// WebRTC sends UDP past the proxy, and no flag or profile setting stops it (tested with Edge).
const NO_UDP = `for (const n of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceTransport', 'WebTransport']) {
  try { delete globalThis[n]; } catch {}
  try { Object.defineProperty(globalThis, n, { value: undefined, writable: false, configurable: false }); } catch {}
}`;

/**
 * Drives the browser over its debugging pipe: every page, frame and popup starts paused, loses the
 * UDP interfaces, and only then runs. Opens the url when this is in place. Rejects on any failure.
 */
export function guard(child: ChildProcess, url: string): Promise<void> {
  const out = child.stdio[3] as Writable;
  const input = child.stdio[4] as Readable;
  let next = 0;
  const waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
  const send = (method: string, params: object = {}, sessionId?: string): Promise<unknown> => new Promise((ok, fail) => {
    const id = ++next;
    waiting.set(id, { ok, fail });
    out.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
  const AUTO = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
  return new Promise((resolve, reject) => {
    let opened = false;
    const stop = (e: unknown): void => { child.kill(); reject(e instanceof Error ? e : new Error(String(e))); };
    const timer = setTimeout(() => stop('the browser did not answer'), 20000);
    const attach = async (sessionId: string, type: string): Promise<void> => {
      if (type === 'page' || type === 'iframe') {
        await send('Page.enable', {}, sessionId);
        await send('Page.addScriptToEvaluateOnNewDocument', { source: NO_UDP, runImmediately: true }, sessionId);
        await send('Target.setAutoAttach', AUTO, sessionId);
      }
      await send('Runtime.runIfWaitingForDebugger', {}, sessionId);
      if (type === 'page' && !opened) {
        opened = true;
        await send('Page.navigate', { url }, sessionId);
        clearTimeout(timer);
        resolve();
      }
    };
    let buf = '';
    input.setEncoding('utf8');
    input.on('data', (d: string) => {
      const parts = (buf + d).split('\0');
      buf = parts.pop() ?? '';
      for (const p of parts) {
        const m = JSON.parse(p) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: { sessionId: string; targetInfo: { type: string } } };
        if (m.id !== undefined) {
          const w = waiting.get(m.id);
          waiting.delete(m.id);
          if (m.error) w?.fail(new Error(m.error.message));
          else w?.ok(m.result);
        } else if (m.method === 'Target.attachedToTarget' && m.params) {
          // A target that closes meanwhile fails here; it stays paused, so nothing runs in it.
          attach(m.params.sessionId, m.params.targetInfo.type).catch((e) => { if (!opened) stop(e); });
        }
      }
    });
    input.on('error', () => undefined);
    out.on('error', () => undefined);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('exit', () => { clearTimeout(timer); reject(new Error('the browser closed')); });
    send('Target.setAutoAttach', AUTO).catch(stop);
  });
}

interface Browser { exe: string; policy: string }

/** ProgId prefix of the http handler, program, policy key. All are Chromium: guard() needs its protocol. */
const BROWSERS = [
  ['MSEdge', 'Microsoft\\Edge\\Application\\msedge.exe', 'Microsoft\\Edge'],
  ['Chrome', 'Google\\Chrome\\Application\\chrome.exe', 'Google\\Chrome'],
  ['Brave', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe', 'BraveSoftware\\Brave'],
];

function regQuery(args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile('reg.exe', ['query', ...args], { windowsHide: true, timeout: 5000 }, (_e, stdout) => resolve(String(stdout)));
  });
}

/** The default browser of Windows when it is one of BROWSERS, otherwise the first one installed. */
export async function findBrowser(): Promise<Browser | undefined> {
  const out = await regQuery(['HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice', '/v', 'ProgId']);
  const progId = /ProgId\s+REG_SZ\s+(\S+)/.exec(out)?.[1] ?? '';
  const isDefault = (b: string[]): number => (progId.startsWith(b[0]) ? 0 : 1);
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA];
  for (const [, rel, policy] of [...BROWSERS].sort((a, b) => isDefault(a) - isDefault(b))) {
    for (const r of roots) if (r && fs.existsSync(path.join(r, rel))) return { exe: path.join(r, rel), policy };
  }
  return undefined;
}

/** Group policy wins over the flags above. True when one sets the proxy, the profile or debugging. */
async function policyOverrides(policy: string): Promise<boolean> {
  for (const hive of ['HKLM', 'HKCU']) {
    const out = await regQuery([`${hive}\\Software\\Policies\\${policy}`, '/s']);
    if (/^\s*(Proxy\w*|UserDataDir|RemoteDebugging\w*)\s+REG_/im.test(out) || /\\Proxy\w*\s*$/im.test(out)) return true;
  }
  return false;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

/** Usual ports of web servers. On loopback only these count: other tools listen there too. */
const WEB_PORT = (p: number): boolean => (p >= 3000 && p <= 3010) || p === 4173 || p === 4200 || p === 4321
  || (p >= 5000 && p <= 5010) || (p >= 5173 && p <= 5180) || (p >= 8000 && p <= 8100) || p === 8888;

export interface WebServers { open: number[]; loopback: number[] }

async function readServers(agent: string): Promise<WebServers> {
  const r = await runWslc(['exec', '-u', 'claude', agent, 'cat', '/proc/net/tcp', '/proc/net/tcp6']);
  const l = parseListeners(r.stdout);
  return { open: l.open, loopback: l.loopback.filter(WEB_PORT) };
}

/** Last servers seen per agent container; watchServers() keeps it fresh. */
const seen = new Map<string, WebServers>();

export function webServers(agent: string): WebServers | undefined {
  return seen.get(agent);
}

async function choosePort(agent: string): Promise<number | undefined> {
  const { open, loopback } = await readServers(agent);
  if (open.length === 1) return open[0];
  if (open.length > 1) {
    const pick = await vscode.window.showQuickPick(open.map(String), { placeHolder: 'Port of the server in the sandbox' });
    return pick ? Number(pick) : undefined;
  }
  void vscode.window.showWarningMessage(loopback.length
    ? 'puddibox: the server in the sandbox listens only on localhost there. Ask the agent to start it on 0.0.0.0.'
    : 'puddibox: no web server runs in the sandbox. Ask the agent to start one on 0.0.0.0.');
  return undefined;
}

/** Waits until the server answers through the forwarder; a browser that is early shows an error page. */
export async function waitForServer(port: number, tries = 20): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    const ok = await new Promise<boolean>((resolve) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 1000 }, (res) => { res.destroy(); resolve(true); });
      req.on('timeout', () => req.destroy());
      req.on('error', () => resolve(false));
      req.on('close', () => resolve(false));
    });
    if (ok) return true;
    await new Promise((ok2) => setTimeout(ok2, 250));
  }
  return false;
}

/** Opens (again) the isolated browser on a server of the session; `wanted` is the port that was clicked. */
export async function openPreview(s: SessionInfo, watcher: SessionWatcher, wanted?: number): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'puddibox: opening the browser…' }, () => show(s, watcher, wanted));
  } catch (e) {
    void vscode.window.showErrorMessage(`puddibox: no preview: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    busy = false;
  }
}

async function show(s: SessionInfo, watcher: SessionWatcher, wanted?: number): Promise<void> {
  const browser = await findBrowser();
  if (!browser) throw new Error('Edge, Chrome or Brave is needed for the preview');
  if (await policyOverrides(browser.policy)) throw new Error('a group policy sets the proxy or profile of the browser, so the preview cannot be isolated');
  if (wanted !== undefined && !(await readServers(s.agentContainer)).open.includes(wanted)) {
    throw new Error(`no server listens on port ${wanted} of the sandbox any more`);
  }
  const port = wanted ?? await choosePort(s.agentContainer);
  if (!port) return;
  await closePreview();
  // A browser window closed just before still has its forwarder, under the same name.
  await cleaning;
  const host = await freePort();
  const container = `claude-preview-${s.id}`;
  await runWslc(['container', 'stop', '-t', '1', container]);
  await runWslc(['container', 'rm', container]);
  // The egress image is Alpine and always present; only its busybox nc runs here.
  const run = await runWslc(['run', '-d', '--rm', '--name', container, '--label', `puddibox.id=${s.id}`, '--label', 'puddibox.role=preview',
    '--cap-drop', 'ALL', '-p', `127.0.0.1:${host}:8000`, '--entrypoint', 'nc', 'claude-egress-proxy:local',
    '-lk', '-p', '8000', '-e', 'nc', s.agentContainer, String(port)], { timeoutMs: 30000 });
  const join = run.code === 0 ? await runWslc(['network', 'connect', `claude-int-${s.id}`, container]) : run;
  if (join.code !== 0) {
    await runWslc(['container', 'stop', '-t', '1', container]);
    throw new Error((join.stderr || join.stdout).trim().slice(0, 300));
  }
  await waitForServer(host);
  const profile = makeProfile();
  const child = spawn(browser.exe, [...browserArgs(host, profile), 'about:blank'], { shell: false, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const p: Preview = { id: s.id, port, container, browser: child, profile };
  current = p;
  child.on('exit', () => { void cleanUp(p); });
  try {
    await guard(child, `http://127.0.0.1:${host}/`);
  } catch (e) {
    await cleanUp(p);
    throw e;
  }
  // The session can end while the preview starts; its end was then reported too early to see p.
  await watcher.refresh();
  if (!watcher.sessions.some((x) => x.running && x.id === s.id)) await closePreview();
  changed();
}

const cleaned = new WeakSet<Preview>();
let cleaning: Promise<void> = Promise.resolve();

function cleanUp(p: Preview): Promise<void> {
  if (cleaned.has(p)) return cleaning;
  cleaned.add(p);
  if (current === p) current = undefined;
  changed();
  cleaning = remove(p);
  return cleaning;
}

async function remove(p: Preview): Promise<void> {
  await runWslc(['container', 'stop', '-t', '1', p.container]);
  try {
    // The browser processes release the files a moment after the exit.
    await fs.promises.rm(p.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch { /* left in the temp folder */ }
}

export async function closePreview(): Promise<void> {
  const p = current;
  if (!p) return;
  p.browser.kill();
  await cleanUp(p);
}

let changed: () => void = () => {};

const PROFILE_PREFIX = 'puddibox-preview-';

/** Profiles that a killed VS Code left behind. A day old, so another window's preview is safe. */
function removeOldProfiles(): void {
  try {
    for (const n of fs.readdirSync(os.tmpdir()).filter((x) => x.startsWith(PROFILE_PREFIX))) {
      const dir = path.join(os.tmpdir(), n);
      if (Date.now() - fs.statSync(dir).mtimeMs > 24 * 3600_000) void fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch { /* only housekeeping */ }
}

/**
 * Closes the preview when its session ends. Looks for web servers in the session that
 * target() returns (undefined: nothing to show now) and calls onChange when they change.
 */
export function registerPreview(ctx: vscode.ExtensionContext, watcher: SessionWatcher, target: () => Promise<SessionInfo | undefined>, onChange: () => void): void {
  removeOldProfiles();
  let looking = false;
  const look = async (): Promise<void> => {
    if (looking) return;
    looking = true;
    try {
      const s = await target();
      if (!s) return;
      const now = await readServers(s.agentContainer);
      if (JSON.stringify(now) === JSON.stringify(seen.get(s.agentContainer) ?? { open: [], loopback: [] })) return;
      seen.set(s.agentContainer, now);
      onChange();
    } finally {
      looking = false;
    }
  };
  const timer = setInterval(() => { void look().catch(() => undefined); }, 5000);
  changed = onChange;
  ctx.subscriptions.push(
    { dispose: () => clearInterval(timer) },
    watcher.onDidChange((list) => {
      for (const a of seen.keys()) if (!list.some((s) => s.running && s.agentContainer === a)) seen.delete(a);
      if (current && !list.some((s) => s.running && s.id === current?.id)) void closePreview();
    }),
    { dispose: () => { changed = () => {}; void closePreview(); } },
  );
}
