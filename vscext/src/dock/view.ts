import {runtime} from './runtime'
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { listAgentImages } from '../agentImage';
import { useImage } from '../useImage';
import { openChanges, watchChanges } from '../gitChanges';
import { currentProjectPath, getProjectStatus, onDidRefreshStatus } from '../launcher';
import { SessionWatcher } from '../types';
import { runWslc } from '../wslc';
import { markChecked } from '../reviewState';
import { runLauncher, sessionTerminal } from '../terminal';
import { access, WSB_MODES, WsbMode, getWsbMode, setWsbMode } from '../wsbMode';
import { isLocalFolder } from '../home';
import { renameSession, sessionName } from '../names';
import { setProvider } from '../provider';
import { VOLUME_KINDS, VolumeKind, buildDockState, changePath, entryKind, getShownReview, invalidateImages, isRootGit, wsbLogPath } from './data';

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
  | 'start' | 'startBypass' | 'shell' | 'stop' | 'stopOther' | 'openOther' | 'rename' | 'setProvider' | 'refresh' | 'showTerminal'
  | 'setToken' | 'removeToken' | 'rebuildImages' | 'updateImages' | 'editAllowlist' | 'editImage' | 'newImage' | 'preview' | 'removeVolume'
  | 'alertShow' | 'alertDelete' | 'alertOk' | 'reviewChanges' | 'openChange' | 'openScm' | 'openSettings' | 'setWsbMode' | 'setAgentImage' | 'setInternet' | 'openWsbLog' | 'testWsb';

const SIMPLE: Partial<Record<Action, string>> = {
  start: 'puddibox.start',
  startBypass: 'puddibox.startBypass',
  shell: 'puddibox.shell',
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
/** Where the dock is shown: the side bar, and the Overview page of the full tab. */
export interface Screen { visible: boolean; post: (m: object) => void }
const screens = new Set<Screen>();
const visibleScreens = (): Screen[] => [...screens].filter((s) => s.visible);
let onDockMessage: (msg: unknown) => Promise<void> = async () => {};

/** Adds a screen; returns the function that removes it. */
export function addScreen(s: Screen): () => void {
  screens.add(s);
  return () => screens.delete(s);
}
export function dockMessage(msg: unknown): Promise<void> {
  return onDockMessage(msg);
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
  const post=(m:object)=>{for(const s of visibleScreens())s.post(m)};const rt=runtime(ctx,watcher,{visible:()=>visibleScreens().length>0,post});let seq=0;

  async function push(force: boolean): Promise<void> {
    if (!visibleScreens().length) return;
    const my = ++seq;
    try {
      const state = await buildDockState(ctx, watcher, force);
      if (my === seq) post({ type: 'state', state });
    } catch (e) {
      if (my === seq) {
        post({ type: 'state', state: { problem: { title: 'Dock failed', detail: String(e), settings: false }, sessions: [], volumes: [], domains: [], images: null } });
      }
    }
  }
  pushFn = (force) => { void push(force); };

  async function onMessage(msg: unknown): Promise<void> {
    if (!msg || typeof msg !== 'object') return;
    const m = msg as { type?: unknown; action?: unknown; arg?: unknown };
    if (m.type === 'ready') {rt.ready(); await push(false); return; }
    if (m.type !== 'action' || typeof m.action !== 'string') return;
    const action = m.action as Action;
    const arg = typeof m.arg === 'string' ? m.arg.slice(0, 2048) : undefined;
    if(m.action==='setup'||m.action==='images'||m.action==='createImage'||m.action==='winTools'){await vscode.commands.executeCommand('puddibox.images',m.action);return}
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
      case 'removeVolume':
        if (arg && (VOLUME_KINDS as readonly string[]).includes(arg)) await removeVolume(arg as VolumeKind, watcher);
        return;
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

  onDockMessage = onMessage;
  watchChanges(ctx, () => { void push(false); });

  const provider: vscode.WebviewViewProvider = {
    resolveWebviewView(v) {
      view = v;
      const remove = addScreen({ get visible() { return v.visible; }, post: (m) => { void v.webview.postMessage(m); } });
      const media = vscode.Uri.joinPath(ctx.extensionUri, 'media');
      v.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [media] };
      v.webview.html = html(v.webview, media, String(ctx.extension.packageJSON.version));
      v.webview.onDidReceiveMessage((msg) => { void onMessage(msg).catch((e) => vscode.window.showErrorMessage(`puddibox: ${String(e)}`)); });
      v.onDidChangeVisibility(() => { if(v.visible){rt.ready();void push(false)} });
      v.onDidDispose(() => { remove(); if (view === v) view = undefined; });
    },
  };

  const recheck: NodeJS.Timeout[] = [];
  ctx.subscriptions.push(
    vscode.window.registerWebviewViewProvider(DOCK_VIEW_ID, provider, { webviewOptions: { retainContextWhenHidden: false } }),
    { dispose: () => { pushFn = () => {}; recheck.forEach(clearTimeout); } },
    watcher.onDidChange(() => {
      // After a session ends the launcher still runs the review; read the status again a few times.
      recheck.forEach(clearTimeout);
      recheck.length = 0;
      for (const ms of [5000, 15000, 45000]) recheck.push(setTimeout(() => { void push(true); }, ms));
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
<link rel="stylesheet" href="${css}">
</head>
<body>
<main id="root" aria-live="polite"></main>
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
  const full = c && changePath(s.project, c.path);
  return c && full ? { change: c.change, full, detail: c.detail } : undefined;
}

/** File: the diff against git HEAD (changed) or the file; folder or link: the folder in Explorer. */
async function alertShow(rel: string): Promise<void> {
  const a = findAlert(rel);
  if (!a) return;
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
  if (!a || a.change !== 'added' || isRootGit(rel)) return false;
  const kind = entryKind(a.full);
  if (kind === 'missing') return true;
  const what = kind === 'dir' ? 'folder (with everything in it)' : kind === 'link' ? 'link (not its target)' : 'file';
  const ok = await vscode.window.showWarningMessage(`Delete ${rel}?`, { modal: true, detail: `This deletes the ${what}. The agent created it in the last session.` }, 'Delete');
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
  if (orig) await markChecked(ctx, s.project, s.review.at, orig.path);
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
  if (watcher.sessions.some((s) => s.running && s.id === st.id)) {
    void vscode.window.showWarningMessage('puddibox: stop the running session of this project first.');
    refreshDock(true);
    return;
  }
  const ok = await vscode.window.showWarningMessage(
    `Remove volume ${name}?`,
    { modal: true, detail: `This deletes ${VOLUME_LOSS[kind]}. It cannot be undone.` },
    'Remove'
  );
  if (ok !== 'Remove') return;
  const r = await runWslc(['volume', 'rm', name], { timeoutMs: 30000 });
  if (r.code !== 0) {
    void vscode.window.showErrorMessage(`puddibox: wslc volume rm failed: ${(r.stderr || r.stdout).trim()}`);
  }
  refreshDock(true);
}
