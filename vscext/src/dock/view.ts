import {runtime} from './runtime'
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { listAgentImages } from '../agentImage';
import { useImage } from '../useImage';
import { openChanges, undoChange, watchChanges } from '../gitChanges';
import { getExtraDomains, saveDomains } from '../allowlist';
import { sessionDomains, setSessionDomains } from '../sessionDomains';
import { currentProjectPath, getProjectStatus, onDidRefreshStatus } from '../launcher';
import { SessionWatcher } from '../types';
import { removeLeftProxies } from '../sessions';
import { resetDependencies, setEnvFiles } from '../projectOptions';
import { REVIEW_ACTIONS, ReviewAction, act as reviewAct, editReview, loadReview, registerReview, reviewLater } from '../review';
import { refusal } from '../maintenance';
import { runWslc } from '../wslc';
import { markChecked } from '../reviewState';
import { runLauncher, sessionTerminal } from '../terminal';
import { access, WSB_MODES, WsbMode, getWsbMode, setWsbMode } from '../wsbMode';
import { isLocalFolder } from '../home';
import { onKeyChange } from '../keys';
import { settingsPage } from '../settings';
import { renameSession, sessionName } from '../names';
import { setProvider } from '../provider';
import { isStarting } from '../starting';
import { VOLUME_KINDS, VolumeKind, buildDockState, changePath, entryKind, getShownReview, invalidateImages, isPlainPath, isRootGit, wsbLogPath } from './data';

export const DOCK_VIEW_ID = 'puddibox.dock';

const VOLUME_LOSS: Record<VolumeKind, string> = {
  config: 'the agent settings and conversation history of this project',
  venv: 'the Linux .venv of this project',
  uvCache: 'the uv cache of this project',
};

/**
 * The only messages the webview may send. Each maps to a fixed handler; arguments are checked
 * against the current state, never used as a command name, path or shell text.
 */
type Action =
  | 'start' | 'startBypass' | 'continue' | 'resume' | 'undo' | 'allowDomain' | 'allowSession' | 'closeDomain' | 'openItem' | 'shell' | 'stop' | 'stopOther' | 'removeProxies' | 'openOther' | 'rename' | 'setProvider' | 'refresh' | 'showTerminal'
  | 'setToken' | 'removeToken' | 'rebuildImages' | 'updateImages' | 'editAllowlist' | 'editImage' | 'newImage' | 'preview' | 'openBrowser' | 'removeVolume'
  | 'alertShow' | 'alertDelete' | 'alertOk' | 'reviewChanges' | 'openChange' | 'openScm' | 'openSettings' | 'setWsbMode' | 'setAgentImage' | 'setInternet' | 'openWsbLog' | 'testWsb' | 'envFiles' | 'resetDependencies';

const SIMPLE: Partial<Record<Action, string>> = {
  start: 'puddibox.start',
  startBypass: 'puddibox.startBypass',
  shell: 'puddibox.shell',
  continue: 'puddibox.continue',
  resume: 'puddibox.resume',
  stop: 'puddibox.stop',
  refresh: 'puddibox.refresh',
  setToken: 'puddibox.setToken',
  removeToken: 'puddibox.removeToken',
  rebuildImages: 'puddibox.rebuildImages',
  updateImages: 'puddibox.updateImages',
  editAllowlist: 'puddibox.editAllowlist',
  editImage: 'puddibox.editImage',
  newImage: 'puddibox.newImage',
  preview: 'puddibox.preview',
  reviewChanges: 'puddibox.reviewChanges',
};

let view: vscode.WebviewView | undefined;
/** Where the state is shown: the side bar, and the puddibox page of a project. */
export interface Screen {
  visible: boolean;
  post: (m: object) => void;
  /** Set for the puddibox page. */
  page?: { project: string };
}
const screens = new Set<Screen>();
const visibleScreens = (): Screen[] => [...screens].filter((s) => s.visible);
let onDockMessage: (msg: unknown, reply?: (m: object) => void) => Promise<void> = async () => {};

/** Adds a screen; returns the function that removes it. */
export function addScreen(s: Screen): () => void {
  screens.add(s);
  return () => screens.delete(s);
}
/** A message of the page; `reply` answers that screen only. */
export function dockMessage(msg: unknown, reply?: (m: object) => void): Promise<void> {
  return onDockMessage(msg, reply);
}

export function anyScreenVisible(): boolean {
  return visibleScreens().length > 0;
}
let pushFn: (force: boolean) => void = () => {};

export function isDockVisible(): boolean {
  return !!view && view.visible;
}

/** Re-reads the state and redraws the dock (no-op while it is hidden). */
export function refreshDock(force = false): void {
  pushFn(force);
}

export function registerDock(ctx: vscode.ExtensionContext, watcher: SessionWatcher): void {
  const post=(m:object)=>{for(const s of visibleScreens())s.post(m)};const rt=runtime(ctx,watcher,{visible:()=>visibleScreens().length>0,post,
    // With the page on screen the requests are in its queue, else in the side bar.
    show:(item)=>void (visibleScreens().some((s)=>s.page)?vscode.commands.executeCommand('puddibox.images',{item}):vscode.commands.executeCommand('puddibox.dock.focus'))});let seq=0;
  let sessionShown = false;

  async function push(force: boolean): Promise<void> {
    if (!visibleScreens().length) return;
    const my = ++seq;
    try {
      const state = await buildDockState(ctx, watcher, force);
      const shown = visibleScreens();
      state.sidebar = isDockVisible();
      const page = shown.find((s) => !!s.page && s.page.project === (state.project?.path ?? ''))?.page;
      state.wide = !!page;
      if (my !== seq) return;
      sessionShown = !!state.session;
      post({ type: 'state', state });
    } catch (e) {
      if (my === seq) {
        post({ type: 'state', state: { problem: { title: 'Dock failed', detail: String(e), settings: false }, sessions: [], volumes: [], domains: [], images: null } });
      }
    }
  }
  pushFn = (force) => { void push(force); };

  async function onMessage(msg: unknown, reply?: (m: object) => void): Promise<void> {
    if (!msg || typeof msg !== 'object') return;
    const m = msg as { type?: unknown; kind?: unknown; action?: unknown; arg?: unknown };
    if (m.type === 'ready') {rt.ready(); await push(false); return; }
    if (m.type === 'review') return onReview(m.kind, m.arg, reply);
    if (m.type !== 'action' || typeof m.action !== 'string') return;
    const action = m.action as Action;
    const arg = typeof m.arg === 'string' ? m.arg.slice(0, 40000) : undefined;
    if(m.action==='setup'||m.action==='images'||m.action==='createImage'||m.action==='winTools'||m.action==='network'){await vscode.commands.executeCommand('puddibox.images',m.action);return}
 if(m.action==='policy'&&arg&&['Ask','Always','Off'].includes(arg)){
 const project=currentProjectPath();if(project&&(await getProjectStatus(project))?.features?.includes('windowsSandboxAsk')){
 await ctx.globalState.update('puddibox.access:'+project.toLowerCase(),arg);await push(false)}
 return}
 const simple = Object.hasOwn(SIMPLE,action)?SIMPLE[action]:undefined;
    if (simple) {
      await vscode.commands.executeCommand(simple);
      if (action === 'refresh') { invalidateImages(); await push(true); }
      return;
    }
    switch (action) {
      case 'undo': {
        const project = currentProjectPath();
        if (project && arg && (await undoChange(project, arg))) await push(true);
        return;
      }
      case 'allowDomain':
      case 'allowSession':
        if (arg) await allowDomain(arg, action === 'allowSession');
        return;
      case 'closeDomain': {
        // Ends the access that was given for this session only.
        const project = currentProjectPath();
        const st = project ? await getProjectStatus(project) : null;
        const s = st && watcher.sessions.find((x) => x.running && x.agentContainer === st.containers.agent);
        if (!s || !arg || !sessionDomains(s).includes(arg)) return;
        await setSessionDomains(s, sessionDomains(s).filter((d) => d !== arg));
        const r = await vscode.commands.executeCommand<{ ok: boolean; text: string }>('puddibox.applyAllowlist', s.id);
        if (r && !r.ok) void vscode.window.showErrorMessage(`puddibox: ${r.text}`);
        await push(false);
        return;
      }
      case 'openItem':
        // An item of the queue, opened from the side bar.
        if (arg && /^[a-z]{1,20}$/.test(arg)) await vscode.commands.executeCommand('puddibox.images', { item: arg });
        return;
      case 'removeProxies': {
        const error = await removeLeftProxies(watcher);
        if (error) void vscode.window.showErrorMessage(`puddibox: the proxies were not removed: ${error}`);
        await push(false);
        return;
      }
      case 'stopOther': {
        const s = watcher.sessions.find((x) => x.running && x.agentContainer === arg);
        if (s) await vscode.commands.executeCommand('puddibox.stop', s);
        return;
      }
      case 'openOther': {
        const s = watcher.sessions.find((x) => x.running && x.agentContainer === arg);
        if (s && isLocalFolder(s.projectPath) && fs.existsSync(s.projectPath))
          await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(s.projectPath), { forceNewWindow: true });
        return;
      }
      case 'rename': {
        // Without an argument: the session of this project, which may not run yet.
        const s = watcher.sessions.find((x) => x.running && x.agentContainer === arg);
        const project = currentProjectPath();
        const id = s?.id ?? (arg ? undefined : project && (await getProjectStatus(project))?.id);
        const folder = s ? s.projectPath && path.basename(s.projectPath) : project && path.basename(project);
        if (id) await renameSession(ctx, id, folder || id);
        await push(false);
        return;
      }
      case 'setProvider': {
        const project = currentProjectPath();
        if (project && arg) await setProvider(ctx, project, arg);
        await push(false);
        return;
      }
      case 'openBrowser':
        if (arg && /^\d{1,5}$/.test(arg)) await vscode.commands.executeCommand('puddibox.openBrowser', Number(arg));
        return;
      case 'removeVolume':
        if (arg && (VOLUME_KINDS as readonly string[]).includes(arg)) await removeVolume(arg as VolumeKind, watcher);
        return;
      case 'envFiles': {
        const project = currentProjectPath();
        if (!project || (arg !== 'show' && arg !== 'hide')) return;
        const error = await setEnvFiles(project, arg, () => void push(false));
        if (error) void vscode.window.showErrorMessage(`puddibox: the setting was not changed: ${error}`);
        return;
      }
      case 'resetDependencies': {
        const project = currentProjectPath();
        if (!project) return;
        const error = await resetDependencies(project, watcher, () => void push(false));
        if (error) void vscode.window.showErrorMessage(`puddibox: the dependencies were not all reset: ${error}`);
        return;
      }
      case 'alertShow':
        if (arg) await alertShow(arg);
        return;
      case 'alertDelete':
        if (arg && (await alertDelete(arg))) await alertOk(ctx, arg);
        await push(true);
        return;
      case 'alertOk':
        if (arg) await alertOk(ctx, arg);
        await push(true); // a forced status read also updates the status bar item
        return;
      case 'openChange': {
        // openChanges opens only a path that git reports as changed.
        const project = currentProjectPath();
        if (project && arg) await openChanges(project, arg);
        return;
      }
      case 'openScm':
        await vscode.commands.executeCommand('workbench.view.scm');
        return;
      case 'testWsb': {
        const project = currentProjectPath();
        const gui = project && getWsbMode(ctx, project) === 'Gui';
        await runLauncher(['-TestWindowsSandbox', ...(gui ? ['-WindowsSandbox', 'Gui'] : [])], 'puddibox: Windows Sandbox test');
        return;
      }
      case 'showTerminal':
        await showTerminal(ctx);
        return;
      case 'setWsbMode': {
        const project = currentProjectPath();
        if (project && arg && (WSB_MODES as readonly string[]).includes(arg)) {
          const st=await getProjectStatus(project);
          if(st?.features?.includes('windowsSandboxAsk')&&arg==='None')return;
          const key='puddibox.access:'+project.toLowerCase();
          if(st?.features?.includes('windowsSandboxAsk'))await ctx.globalState.update(key,access(ctx,project));
          else await ctx.globalState.update(key,undefined);
          await setWsbMode(ctx, project, arg as WsbMode);
          await push(false);
        }
        return;
      }
      case 'setAgentImage': {
        const project = currentProjectPath();
        if (project && arg && listAgentImages().some((i) => i.name === arg)) {
          await useImage(ctx, project, (await getProjectStatus(project))?.id, arg);
          await push(false);
        }
        return;
      }
      case 'setInternet':
        if (arg === 'open' || arg === 'allowlist') await vscode.commands.executeCommand('puddibox.setInternet', arg === 'open');
        return;
      case 'openWsbLog': {
        const project = currentProjectPath();
        const st = project ? await getProjectStatus(project) : null;
        const log = st ? wsbLogPath(st.id) : undefined;
        if (log) {
          try {
            await vscode.window.showTextDocument(vscode.Uri.file(log), { preview: true });
          } catch {
            void vscode.window.showInformationMessage('puddibox: no Windows Sandbox log yet for this project.');
          }
        }
        return;
      }
      case 'openSettings':
        await vscode.commands.executeCommand('workbench.action.openSettings', 'puddibox');
        return;
      default: await rt.handle(action,arg);return;
    }
  }

  /** The review of the changes, from the page. src/review.ts checks every path against the changes of git. */
  async function onReview(kind: unknown, arg: unknown, reply?: (m: object) => void): Promise<void> {
    if (kind === 'load') return reply && loadReview(arg, reply);
    if (kind === 'later') return reviewLater(getShownReview()?.review.at);
    if (kind === 'keep') {
      const s = getShownReview();
      const names = Array.isArray(arg) ? arg : [];
      const paths = s ? s.changes.filter((c) => names.includes(c.path.replace(/\\/g, '/'))).map((c) => c.path) : [];
      if (!s || !paths.length) return;
      await markChecked(ctx, s.project, s.review.at, paths);
      await push(true); // a forced status read also updates the status bar item
      if (paths.length > 1) {
        void vscode.window.showInformationMessage(`Kept ${paths.length} items.`, 'Undo').then(async (pick) => {
          if (!pick) return;
          await markChecked(ctx, s.project, s.review.at, paths, false);
          await push(true);
        });
      }
      return;
    }
    if (typeof kind === 'string' && REVIEW_ACTIONS.includes(kind)) return reviewAct(kind as ReviewAction, (arg ?? {}) as { id?: unknown });
    await editReview(kind, arg);
  }

  /** Only a host that the proxy of the running session really denied, after a question. */
  async function allowDomain(domain: string, once: boolean): Promise<void> {
    const project = currentProjectPath();
    if (!project) return;
    const denied = async () => (await buildDockState(ctx, watcher)).net?.blocked.some((b) => b.domain === domain);
    if (!(await denied())) return;
    const ok = await vscode.window.showWarningMessage(
      `Allow this ${once ? 'session' : 'project'} to reach ${domain}?`,
      { modal: true, detail: `The agent asked for this name. It can also send data there. ${once ? 'The access ends with the session.' : 'The entry stays for the next sessions, until you remove it.'}` },
      'Allow',
    );
    if (ok !== 'Allow' || project !== currentProjectPath()) return;
    const st = await getProjectStatus(project);
    if (!st || !(await denied())) return;
    if (once) {
      const s = watcher.sessions.find((x) => x.running && x.agentContainer === st.containers.agent);
      if (!s) return;
      await setSessionDomains(s, [...sessionDomains(s), domain]);
    } else {
      const before = getExtraDomains(ctx, project, st.id);
      saveDomains(ctx, project, st.id, before, [...before, domain]);
    }
    const r = await vscode.commands.executeCommand<{ ok: boolean; text: string }>('puddibox.applyAllowlist', st.id);
    if (r && !r.ok) void vscode.window.showErrorMessage(`puddibox: ${r.text}`);
    await push(false);
  }

  onDockMessage = onMessage;
  // The proxy log has no events; read it again while a session of this project is shown.
  const logTimer = setInterval(() => {
    if (sessionShown && visibleScreens().length) void push(false);
  }, 5000);
  registerReview(ctx, () => { void push(false); });
  watchChanges(ctx, () => { void push(false); });

  const provider: vscode.WebviewViewProvider = {
    resolveWebviewView(v) {
      view = v;
      const remove = addScreen({ get visible() { return v.visible; }, post: (m) => { void v.webview.postMessage(m); } });
      const media = vscode.Uri.joinPath(ctx.extensionUri, 'media');
      v.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [media] };
      v.webview.html = html(v.webview, media, String(ctx.extension.packageJSON.version));
      // The settings inside the side bar; src/settings.ts checks every argument.
      const settings = settingsPage(ctx, (m) => { void v.webview.postMessage(m); }, watcher);
      let settingsOpen = false;
      const keys = onKeyChange((stored) => { if (settingsOpen) void settings.keyChanged(stored); });
      const receive = async (msg: any): Promise<void> => {
        if (msg?.type !== 'settings') return onMessage(msg);
        settingsOpen = msg.kind !== 'close';
        await settings.handle(msg.kind, msg.arg);
      };
      v.webview.onDidReceiveMessage((msg) => { void receive(msg).catch((e) => vscode.window.showErrorMessage(`puddibox: ${String(e)}`)); });
      v.onDidChangeVisibility(() => { if(v.visible)rt.ready(); void push(false) });
      v.onDidDispose(() => { remove(); keys.dispose(); if (view === v) view = undefined; void push(false); });
    },
  };

  const recheck: NodeJS.Timeout[] = [];
  ctx.subscriptions.push(
    vscode.window.registerWebviewViewProvider(DOCK_VIEW_ID, provider, { webviewOptions: { retainContextWhenHidden: false } }),
    { dispose: () => { pushFn = () => {}; recheck.forEach(clearTimeout); clearInterval(logTimer); } },
    watcher.onDidChange(() => {
      // After a session ends the launcher still runs the review; read the status again a few times.
      recheck.forEach(clearTimeout);
      recheck.length = 0;
      // The last one shows proxies that nobody removed.
      for (const ms of [5000, 15000, 45000, 62000]) recheck.push(setTimeout(() => { void push(true); }, ms));
      void push(true);
    }),
    onDidRefreshStatus(() => { void push(false); }),
    vscode.window.onDidChangeActiveTextEditor(() => { void push(false); }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { void push(false); }),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('puddibox')) void push(false); }),
    vscode.commands.registerCommand('puddibox.reviewChanges', async () => {
      const project = currentProjectPath();
      if (project) await openChanges(project);
    }),
    vscode.commands.registerCommand('puddibox.toggleDock', async () => {
      if (view && view.visible) await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
      else await vscode.commands.executeCommand(`${DOCK_VIEW_ID}.focus`);
    }),
  );
}

function html(webview: vscode.Webview, media: vscode.Uri, version: string): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  // The version in the query keeps the webview from reusing files of an older version.
  const query = `v=${encodeURIComponent(version)}`;
  const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'dock.css')).with({ query });
  const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'dock.js')).with({ query });
  const base = webview.asWebviewUri(vscode.Uri.joinPath(media, 'base.css')).with({ query });
  const settings = webview.asWebviewUri(vscode.Uri.joinPath(media, 'settings.js')).with({ query });
  const logic = webview.asWebviewUri(vscode.Uri.joinPath(media, 'logic.js')).with({ query });
  const shared = webview.asWebviewUri(vscode.Uri.joinPath(media, 'shared.js')).with({ query });
  // No inline script or style, no remote content: everything the dock shows is text from the state.
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
    `img-src blob: ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${base}">
<link rel="stylesheet" href="${css}">
</head>
<body>
<main id="root" aria-live="polite"></main>
<script nonce="${nonce}" src="${shared}"></script>
<script nonce="${nonce}" src="${logic}"></script>
<script nonce="${nonce}" src="${settings}"></script>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
}

async function showTerminal(ctx: vscode.ExtensionContext): Promise<void> {
  const project = currentProjectPath();
  if (!project) return;
  const name = path.basename(project) || project;
  // After a window reload only the title is left. Titles set in commands.ts: "Claude Code: x", "Codex (bypass): x", "Sandbox shell: x". The session
  // may have got its name after the start.
  const st = await getProjectStatus(project);
  const names = [st ? sessionName(ctx, st.id, name) : name, name];
  const term = sessionTerminal(project) ?? vscode.window.terminals.find((t) => names.some((n) => t.name.endsWith(`: ${n}`)));
  if (term) term.show();
  else void vscode.window.showInformationMessage('puddibox: the session runs in a Windows Terminal window, not in VS Code.');
}

/** The change of the shown review with this path, and its absolute path inside the project. */
function findAlert(rel: string): { change: string; full: string; detail: string } | undefined {
  const s = getShownReview();
  if (!s) return undefined;
  const c = s.changes.find((x) => x.path.replace(/\\/g, '/') === rel);
  // A finding about files directly in the project folder is ".". It can be shown, never deleted.
  const full = c && (rel === '.' ? path.resolve(s.project) : changePath(s.project, c.path));
  return c && full ? { change: c.change, full, detail: c.detail } : undefined;
}

/** File: the diff against git HEAD (changed) or the file; folder or link: the folder in Explorer. */
async function alertShow(rel: string): Promise<void> {
  const a = findAlert(rel);
  if (!a) return;
  const project = getShownReview()?.project ?? '';
  if (rel !== '.' && !isPlainPath(project, rel)) {
    // Windows would open another path. The nearest folder that it reads right is shown instead.
    let dir = path.dirname(rel);
    while (dir !== '.' && !isPlainPath(project, dir)) dir = path.dirname(dir);
    void vscode.window.showInformationMessage('puddibox: Explorer cannot open this name. The folder above it is shown.');
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.resolve(project, dir)));
    return;
  }
  const kind = entryKind(a.full);
  const uri = vscode.Uri.file(a.full);
  if (kind === 'file') {
    if (a.change === 'changed') {
      try {
        await vscode.commands.executeCommand('git.openChange', uri);
        return;
      } catch { /* no git repository or no change against HEAD */ }
    }
    await vscode.commands.executeCommand('vscode.open', uri);
    return;
  }
  if (kind === 'link') {
    void vscode.window.showInformationMessage(`puddibox: ${rel} is a link${a.detail ? ` (${a.detail})` : ''}. It is not opened.`);
  }
  // Never open a folder or a link target; show where it is.
  await vscode.commands.executeCommand('revealFileInOS', kind === 'dir' ? uri : vscode.Uri.file(path.dirname(a.full)));
}

/** Deletes a new file, folder or link that the agent created. Never follows a link. */
async function alertDelete(rel: string): Promise<boolean> {
  const a = findAlert(rel);
  if (!a || a.change !== 'added' || rel === '.' || isRootGit(rel) || !isPlainPath(getShownReview()?.project ?? '', rel)) return false;
  const kind = entryKind(a.full);
  if (kind === 'missing') return true;
  const what = kind === 'dir' ? 'folder with everything in it, also what you added since' : kind === 'link' ? 'link (not its target)' : 'file';
  const ok = await vscode.window.showWarningMessage(`Delete ${rel}?`, { modal: true, detail: `This deletes the ${what}. The agent created it in a session.` }, 'Delete');
  if (ok !== 'Delete') return false;
  try {
    if (kind === 'link') {
      try { fs.unlinkSync(a.full); } catch { fs.rmdirSync(a.full); }
    } else if (kind === 'dir') {
      // rm does not follow links inside the folder; it removes them.
      fs.rmSync(a.full, { recursive: true });
    } else {
      fs.unlinkSync(a.full);
    }
    return true;
  } catch (e) {
    void vscode.window.showErrorMessage(`puddibox: cannot delete ${rel}: ${String(e)}`);
    return false;
  }
}

async function alertOk(ctx: vscode.ExtensionContext, rel: string): Promise<void> {
  const s = getShownReview();
  if (!s || !s.changes.some((x) => x.path.replace(/\\/g, '/') === rel)) return;
  const orig = s.changes.find((x) => x.path.replace(/\\/g, '/') === rel);
  if (orig) await markChecked(ctx, s.project, s.review.at, [orig.path]);
}

async function removeVolume(kind: VolumeKind, watcher: SessionWatcher): Promise<void> {
  const project = currentProjectPath();
  if (!project) return;
  await watcher.refresh();
  const st = await getProjectStatus(project, true);
  if (!st) {
    void vscode.window.showErrorMessage('puddibox: could not read project status.');
    return;
  }
  const name = st.volumes[kind];
  // Asked again after the question: a session can start meanwhile.
  const refused = async (): Promise<boolean> => {
    const why = isStarting(project) ? 'a session is starting' : await refusal(runWslc, st.id);
    if (why) void vscode.window.showWarningMessage(`puddibox: nothing was deleted, ${why}.`);
    if (why) refreshDock(true);
    return !!why;
  };
  if (await refused()) return;
  const ok = await vscode.window.showWarningMessage(
    `Remove volume ${name}?`,
    { modal: true, detail: `This deletes ${VOLUME_LOSS[kind]}. It cannot be undone.` },
    'Remove'
  );
  if (ok !== 'Remove' || (await refused())) return;
  const r = await runWslc(['volume', 'rm', name], { timeoutMs: 30000 });
  if (r.code !== 0) {
    void vscode.window.showErrorMessage(`puddibox: wslc volume rm failed: ${(r.stderr || r.stdout).trim()}`);
  }
  refreshDock(true);
}
