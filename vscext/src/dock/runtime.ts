import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { execFile } from 'child_process';
import { SessionWatcher } from '../types';
import { currentProjectPath, getProjectStatus, launcherPath } from '../launcher';
import { frameList, validPNG, question } from '../recipes';
import { runWslc, wslcPath } from '../wslc';
import { liveView, panel } from '../panels';
import { runLauncher } from '../terminal';
import { webServers } from '../preview';
import { DomainQuestion, alreadyOpen, domainQuestion, openDomains } from '../domainAsk';
import { sessionProposal } from '../review';

const gui = '/usr/local/bin/gui-ctl',
  tools = '/usr/local/bin/tools-ctl';
/** The frame, null for an image that the dock does not show, or undefined when the call failed. */
function png(agent: string, name: string): Promise<Buffer | null | undefined> {
  return new Promise((resolve) =>
    execFile(
      wslcPath(),
      ['exec', '-u', 'claude', agent, gui, 'frame', name],
      { encoding: 'buffer', shell: false, windowsHide: true, maxBuffer: 4194304, timeout: 6000 },
      (e, b) => resolve(e ? undefined : validPNG(b) ? b : null),
    ),
  );
}
function readQuestion(dir: string) {
  try {
    const file = path.join(dir, 'wsb-ask.json');
    if (fs.statSync(file).size <= 65536) return question(fs.readFileSync(file, 'utf8'), true);
  } catch {}
}
export function runtime(
  ctx: vscode.ExtensionContext,
  watcher: SessionWatcher,
  screen: { visible: () => boolean; post: (data: object) => void },
) {
  let key = '',
    agent = '',
    project = '',
    dir = '',
    watch: fs.FSWatcher | undefined,
    win: ReturnType<typeof question>,
    install: ReturnType<typeof question>,
    site: DomainQuestion | undefined;
  let denied = false,
    busy = false,
    failure = '',
    canInstall = false,
    canGui = false,
    live = false,
    notice = '',
    last = 0,
    polling = false,
    checking = false,
    disposed = false;
  let viewer: vscode.WebviewPanel | undefined,
    viewerKey = '';
  const cache = new Map<string, Buffer>();
  const rejected = new Set<string>();
  let sent = '',
    prior = '',
    installKey = '',
    siteKey = '',
    siteDone = '';
  function post(data: object) {
    screen.post(data);
  }
  function publish() {
    const state = {
      win,
      install: install ? { ...install, token: installKey } : undefined,
      site: site ? { ...site, token: siteKey } : undefined,
      denied,
      busy,
      failure,
      canInstall,
    };
    const now = JSON.stringify(state);
    if (now !== prior) {
      prior = now;
      post({ type: 'questions', state });
    }
    for (const q of [win, install, site])
      if (q && !notice.includes(q.id)) {
        notice = (notice + q.id).slice(-1800);
        void vscode.window
          .showInformationMessage(
            'command' in q ? 'The agent wants to use Windows'
              : 'domains' in q ? `The agent asks to reach ${q.domains.join(', ')}`
                : 'The agent needs a package for this session',
            'Show request',
          )
          .then((p) => {
            if (p) void vscode.commands.executeCommand('puddibox.dock.focus');
          });
      }
  }
  function windows() {
    win = dir ? readQuestion(dir) : undefined;
    publish();
  }
  function reset() {
    watch?.close();
    watch = undefined;
    dir = '';
    agent = '';
    win = install = site = undefined;
    notice = failure = '';
    busy = denied = canInstall = canGui = live = false;
    cache.clear();
    rejected.clear();
    last = 0;
    sent = prior = '';
    post({ type: 'frames', frames: [], live: false });
    publish();
  }
  const sessionKey = (s: { agentContainer: string; startedAt?: Date }) =>
    s.agentContainer + '|' + s.startedAt?.getTime();
  function connected() {
    return (
      agent &&
      project === currentProjectPath() &&
      watcher.sessions.some((s) => s.running && s.agentContainer === agent)
    );
  }
  async function check() {
    if (checking || disposed) return;
    checking = true;
    try {
      // The live view belongs to its session, not to the project that the dock shows.
      if (viewer && !watcher.sessions.some((s) => s.running && sessionKey(s) === viewerKey)) viewer.dispose();
      const p = currentProjectPath() || '';
      const st = p && watcher.sessions.some((s) => s.running) ? await getProjectStatus(p) : null;
      if (disposed || p !== (currentProjectPath() || '')) return;
      // A failed status read says nothing about the session: go on with the container known so far.
      const container = st ? st.containers.agent : p === project ? agent : '';
      const session = container
        ? watcher.sessions.find((s) => s.running && s.agentContainer === container)
        : undefined;
      const id = session ? p + '|' + sessionKey(session) : '';
      if (id !== key) {
        reset();
        key = st ? id : '';
        if (st && session) {
          agent = session.agentContainer;
          project = p;
          canInstall = !!st.features?.includes('install');
          canGui = !!st.features?.includes('gui');
          if (st.features?.includes('windowsSandboxAsk') && st.stateDir && path.isAbsolute(st.stateDir)) {
            dir = st.stateDir;
            windows();
            try {
              watch = fs.watch(dir, (_, n) => {
                if (!n || n === 'wsb-ask.json') windows();
              });
              watch.on('error', () => {
                watch?.close();
                watch = undefined;
              });
            } catch {}
          }
        }
      }
      if (!connected()) return;
      if (!watch || (win && win.expires <= Date.now())) windows();
      if (install && install.expires <= Date.now()) {
        install = undefined;
        failure = '';
      }
      if (site && site.expires <= Date.now()) site = undefined;
      publish();
      if (canInstall && !busy && Date.now() - last >= 5000) {
        last = Date.now();
        const r = await runWslc(['exec', '-u', 'claude', agent, tools, 'status'], { timeoutMs: 4500 });
        if (key !== id || busy) return;
        if (r.code === 0) {
          sessionProposal(project, agent, r.stdout);
          await domainAsked(r.stdout);
          if (key !== id || busy) return;
        }
        const before = JSON.stringify(install);
        try {
          install = r.code === 0 ? question(r.stdout, false) : undefined;
        } catch {
          install = undefined;
        }
        if (before !== JSON.stringify(install)) installKey = randomUUID();
        publish();
      }
    } finally {
      checking = false;
    }
  }
  const session = () => watcher.sessions.find((s) => s.running && s.agentContainer === agent);
  const answerDomain = (q: DomainQuestion, state: string) =>
    runWslc(['exec', '-u', '0', agent, tools, 'state', q.id, state]);
  async function domainAsked(status: string) {
    const q = domainQuestion(status);
    // One that is answered here can stay in the container for a moment.
    if (!q || q.id === siteDone) {
      site = undefined;
      return;
    }
    const s = session();
    if (s && alreadyOpen(ctx, project, s, q.domains)) {
      siteDone = q.id;
      site = undefined;
      await answerDomain(q, 'allowed');
      return;
    }
    if (JSON.stringify(q) === JSON.stringify(site)) return;
    site = q;
    siteKey = randomUUID();
  }
  async function frames() {
    if (polling || !connected() || !canGui || !screen.visible()) return;
    polling = true;
    const id = key;
    try {
      const r = await runWslc(['exec', '-u', 'claude', agent, gui, 'status'], { timeoutMs: 2500 });
      if (key !== id || !screen.visible()) return;
      let state;
      try {
        state = r.code === 0 ? frameList(r.stdout) : undefined;
      } catch {}
      live = !!state?.running;
      const names: string[] = [];
      for (const f of state?.frames ?? []) {
        if (names.length >= 5 || !screen.visible() || key !== id) break;
        if (rejected.has(f.name)) continue;
        if (!cache.has(f.name)) {
          const b = await png(agent, f.name);
          if (key !== id) return;
          if (b === null || (b && b.length !== f.size)) rejected.add(f.name); // frames never change
          if (!b || b.length !== f.size) continue;
          cache.set(f.name, b);
        }
        names.push(f.name);
      }
      if (key !== id) return;
      const token = names.join('|') + live;
      if (token !== sent) {
        sent = token;
        for (const n of cache.keys()) if (!names.includes(n)) cache.delete(n);
        post({
          type: 'frames',
          live,
          frames: names.map((name) => ({ name, bytes: Uint8Array.from(cache.get(name)!).buffer })),
        });
      }
    } finally {
      polling = false;
    }
  }
  function ready() {
    sent = prior = '';
    publish();
    void check().then(frames);
  }
  const a = setInterval(() => void check(), 1000),
    b = setInterval(() => void frames(), 3000);
  ctx.subscriptions.push(watcher.onDidChange(ready), {
    dispose() {
      disposed = true;
      viewer?.dispose();
      clearInterval(a);
      clearInterval(b);
      key = '';
      reset();
    },
  });
  ready();
  function showLive() {
    viewer?.dispose();
    const v = liveView(ctx, agent);
    viewer = v;
    const s = watcher.sessions.find((x) => x.running && x.agentContainer === agent);
    viewerKey = s ? sessionKey(s) : '';
    v.onDidDispose(() => {
      if (viewer === v) viewer = undefined;
    });
  }
  async function handle(action: string, arg?: string) {
    if (!connected()) return;
    const id = key;
    if (action === 'frame' && arg && cache.has(arg)) {
      const p = panel(
        ctx,
        'frame',
        'Sandbox · ' + arg.slice(14, -4),
        '<img id="frame" alt="Sandbox test frame">',
        'frame',
      );
      const bytes = Uint8Array.from(cache.get(arg)!).buffer;
      p.webview.onDidReceiveMessage((m) => {
        if (m?.type === 'ready') void p.webview.postMessage({ bytes });
      });
    }
    if (action === 'live' && live) showLive();
    if (action === 'openServer' && canGui && arg && /^\d{1,5}$/.test(arg)) {
      const w = webServers(agent);
      if (!w || ![...w.open, ...w.loopback].includes(Number(arg))) return;
      const r = await runWslc(['exec', '-u', 'claude', agent, gui, 'open', arg], { timeoutMs: 20000 });
      if (id !== key) return;
      if (!r.code) showLive();
      else {
        const why = r.stderr.trim().split(/\r?\n/).at(-1)?.slice(0, 200);
        const pick =
          r.code === 4
            ? await vscode.window.showInformationMessage('This image has no browser.', 'Open in browser')
            : await vscode.window.showWarningMessage(
                `Port ${arg} could not be opened in the sandbox browser. An older image has to be rebuilt first.` +
                  (why ? ` (${why})` : ''),
                'Open in browser',
              );
        if (pick) await vscode.commands.executeCommand('puddibox.openBrowser', Number(arg));
      }
    }
    if (['allowWin', 'denyWin', 'allowAgain'].includes(action) && dir) {
      const again = action === 'allowAgain' && denied;
      const q = readQuestion(dir);
      if (action === 'allowAgain' && !again) return;
      if (!again && (!q || !win || q.id !== arg || JSON.stringify(q) !== JSON.stringify(win))) return;
      if (again && q) return;
      const tmp = path.join(dir, randomUUID() + '.tmp');
      fs.writeFileSync(
        tmp,
        JSON.stringify({ schema: 1, id: again ? '*' : arg, answer: action === 'denyWin' ? 'no' : 'session' }),
        { flag: 'wx' },
      );
      fs.renameSync(tmp, path.join(dir, 'wsb-answer.json'));
      denied = action === 'denyWin';
      win = undefined;
      publish();
    }
    if (['siteSession', 'siteAlways', 'siteNo'].includes(action)) {
      const q = site,
        s = session();
      if (!q || !s || arg !== siteKey || q.expires <= Date.now()) return;
      siteDone = q.id;
      site = undefined;
      publish();
      const error = action === 'siteNo' ? undefined : await openDomains(ctx, project, s, q.domains, action === 'siteAlways');
      if (error) void vscode.window.showErrorMessage(`puddibox: ${error}`);
      if (id === key) await answerDomain(q, action === 'siteNo' ? 'refused' : error ? 'failed' : 'allowed');
      return;
    }
    if (!canInstall || busy) return;
    if (action === 'rootShell') {
      await runLauncher(['-Path', project, '-RootShell'], 'Sandbox · Root shell');
      return;
    }
    if (action === 'retryShell' && failure) {
      failure = '';
      publish();
      await runLauncher(['-Path', project, '-RootShell'], 'Sandbox · Root shell');
      return;
    }
    const q = install;
    if (!q || !('packages' in q) || q.started || q.expires <= Date.now() || arg !== installKey) return;
    const args = ['-Path', project, '-RequestId', q.id];
    if (action === 'refusePkg') {
      await runWslc(['exec', '-u', '0', agent, tools, 'state', q.id, 'refused']);
    } else if (action === 'pkgShell') await runLauncher([...args, '-RootShell'], 'Sandbox · Root shell');
    else if (action === 'installPkg') {
      busy = true;
      failure = '';
      publish();
      const error = await new Promise<string>((resolve) =>
        execFile(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            launcherPath(),
            ...args,
            '-Install',
            q.packages.join(','),
          ],
          { shell: false, windowsHide: true, timeout: 900000, maxBuffer: 8388608 },
          (e, out, err) => resolve(e ? (err || out || 'Installation failed').slice(-1500) : ''),
        ),
      );
      if (id !== key) return;
      busy = false;
      failure = error;
    } else return;
    if (id === key) {
      install = undefined;
      publish();
    }
  }
  return { ready, handle };
}
