import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { currentProjectPath, getProjectStatus, onDidRefreshStatus } from '../launcher';
import { SessionWatcher } from '../types';
import { runWslc } from '../wslc';
import { markChecked } from '../reviewState';
import { runLauncher } from '../terminal';
import { WSB_MODES, WsbMode, getWsbMode, setWsbMode } from '../wsbMode';
import { VOLUME_KINDS, VolumeKind, buildDockState, changePath, entryKind, getShownReview, invalidateImages, isRootGit, reviewWhen, wsbLogPath } from './data';

export const DOCK_VIEW_ID = 'puddibox.dock';
const REVIEW_SCHEME = 'puddibox-review';

const VOLUME_LOSS: Record<VolumeKind, string> = {
  config: 'the Claude login, settings and conversation history of this project',
  venv: 'the Linux .venv of this project',
  uvCache: 'the uv cache of this project',
};

/**
 * The only messages the webview may send. Each maps to a fixed handler; arguments are checked
 * against the current state, never used as a command name, path or shell text.
 */
type Action =
  | 'start' | 'startBypass' | 'shell' | 'stop' | 'stopOther' | 'refresh' | 'showTerminal'
  | 'setToken' | 'removeToken' | 'rebuildImages' | 'editAllowlist' | 'removeVolume'
  | 'alertShow' | 'alertDelete' | 'alertOk' | 'showReview' | 'openSettings' | 'setWsbMode' | 'openWsbLog' | 'testWsb';

const SIMPLE: Partial<Record<Action, string>> = {
  start: 'puddibox.start',
  startBypass: 'puddibox.startBypass',
  shell: 'puddibox.shell',
  stop: 'puddibox.stop',
  refresh: 'puddibox.refresh',
  setToken: 'puddibox.setToken',
  removeToken: 'puddibox.removeToken',
  rebuildImages: 'puddibox.rebuildImages',
  editAllowlist: 'puddibox.editAllowlist',
  showReview: 'puddibox.showLastReview',
};

let view: vscode.WebviewView | undefined;
let pushFn: (force: boolean) => void = () => {};

/** Re-reads the state and redraws the dock (no-op while it is hidden). */
export function refreshDock(force = false): void {
  pushFn(force);
}

export function registerDock(ctx: vscode.ExtensionContext, watcher: SessionWatcher): void {
  let seq = 0;

  async function push(force: boolean): Promise<void> {
    if (!view || !view.visible) return;
    const my = ++seq;
    try {
      const state = await buildDockState(ctx, watcher, force);
      if (my === seq && view) await view.webview.postMessage({ type: 'state', state });
    } catch (e) {
      if (my === seq && view) {
        await view.webview.postMessage({ type: 'state', state: { problem: { title: 'Dock failed', detail: String(e), settings: false }, others: [], volumes: [], domains: [], images: null } });
      }
    }
  }
  pushFn = (force) => { void push(force); };

  async function onMessage(msg: unknown): Promise<void> {
    if (!msg || typeof msg !== 'object') return;
    const m = msg as { type?: unknown; action?: unknown; arg?: unknown };
    if (m.type === 'ready') { await push(false); return; }
    if (m.type !== 'action' || typeof m.action !== 'string') return;
    const action = m.action as Action;
    const arg = typeof m.arg === 'string' ? m.arg.slice(0, 2048) : undefined;
    const simple = SIMPLE[action];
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
      case 'testWsb': {
        const project = currentProjectPath();
        const gui = project && getWsbMode(ctx, project) === 'Gui';
        await runLauncher(['-TestWindowsSandbox', ...(gui ? ['-WindowsSandbox', 'Gui'] : [])], 'puddibox: Windows Sandbox test');
        return;
      }
      case 'showTerminal':
        showTerminal();
        return;
      case 'setWsbMode': {
        const project = currentProjectPath();
        if (project && arg && (WSB_MODES as readonly string[]).includes(arg)) {
          await setWsbMode(ctx, project, arg as WsbMode);
          await push(false);
        }
        return;
      }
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
      default:
        return;
    }
  }

  const provider: vscode.WebviewViewProvider = {
    resolveWebviewView(v) {
      view = v;
      const media = vscode.Uri.joinPath(ctx.extensionUri, 'media');
      v.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [media] };
      v.webview.html = html(v.webview, media);
      v.webview.onDidReceiveMessage((msg) => { void onMessage(msg).catch((e) => vscode.window.showErrorMessage(`puddibox: ${String(e)}`)); });
      v.onDidChangeVisibility(() => { if (v.visible) void push(false); });
      v.onDidDispose(() => { if (view === v) view = undefined; });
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
    vscode.workspace.registerTextDocumentContentProvider(REVIEW_SCHEME, { provideTextDocumentContent: () => reviewText() }),
    vscode.commands.registerCommand('puddibox.showLastReview', async () => {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(`${REVIEW_SCHEME}:/Last review.txt?${Date.now()}`));
      await vscode.window.showTextDocument(doc, { preview: true });
    }),
    vscode.commands.registerCommand('puddibox.toggleDock', async () => {
      if (view && view.visible) await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
      else await vscode.commands.executeCommand(`${DOCK_VIEW_ID}.focus`);
    }),
  );
}

function html(webview: vscode.Webview, media: vscode.Uri): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'dock.css'));
  const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'dock.js'));
  // No inline script or style, no remote content: everything the dock shows is text from the state.
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
    `img-src ${webview.cspSource}`,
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

function showTerminal(): void {
  const project = currentProjectPath();
  if (!project) return;
  const name = path.basename(project) || project;
  // Titles set in commands.ts: "Claude: x", "Claude (bypass): x", "Sandbox shell: x".
  const term = vscode.window.terminals.find((t) => t.name.endsWith(`: ${name}`));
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

/** Full report as plain text (read-only document). File names come from the agent; plain text only. */
function reviewText(): string {
  const s = getShownReview();
  if (!s) return 'No review yet for this project.\n';
  const mark = { added: '+ added  ', removed: '- removed', changed: '~ changed' } as const;
  const lines = [
    `Last review: ${s.project}`,
    `Time:        ${reviewWhen(s.review)}`,
    `Kind:        ${s.review.kind === 'leftover' ? 'leftover (a previous session ended without a review; includes your own edits)' : `end of session (exit code ${s.review.exitCode})`}`,
    `Changes:     ${s.changes.length}`,
    '',
  ];
  for (const c of s.changes) {
    lines.push(`${mark[c.change]}  ${c.path}${c.detail ? `  ${c.detail}` : ''}`);
    if (c.reason) lines.push(`             ${c.reason}`);
  }
  if (s.changes.length) {
    lines.push('', 'Check each file in the VS Code diff. A nested .git, a .pth or .pyc file, an executable',
      'or a link is suspicious. Do not run tests, uv sync or scripts on Windows before that.');
  } else {
    lines.push('No changes to files that Windows executes or trusts.');
  }
  return lines.join('\n') + '\n';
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
