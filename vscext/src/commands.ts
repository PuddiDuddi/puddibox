import * as path from 'path';
import * as vscode from 'vscode';
import { STANDARD_IMAGE, editAgentImage, getAgentImage, imageOfFile, imageRef } from './agentImage';
import { getExtraDomains, registerAllowlist } from './allowlist';
import { isDockVisible, refreshDock } from './dock/view';
import { access,getWsbMode } from './wsbMode';
import { isInternetOpen, setInternet } from './internet';
import { sessionName } from './names';
import { agentName, chosenProvider } from './provider';
import { grantDomains } from './useImage';
import { applyLive } from './liveAllowlist';
import { closePreview, openPreview, previewPort, registerPreview } from './preview';
import { currentProjectPath, getProjectStatus, launcherPath } from './launcher';
import { runLauncher } from './terminal';
import { SessionInfo, SessionWatcher } from './types';
import { runWslc } from './wslc';

function norm(p: string): string {
  return path.resolve(p).toLowerCase();
}

function isInside(file: string, folder: string): boolean {
  const f = norm(file);
  const d = norm(folder);
  return f === d || f.startsWith(d.endsWith(path.sep) ? d : d + path.sep);
}

function folderName(p: string): string {
  return path.basename(p) || p;
}

async function runningSessionFor(watcher: SessionWatcher, project: string): Promise<SessionInfo | undefined> {
  const st = await getProjectStatus(project);
  if (!st) return undefined;
  return watcher.sessions.find((s) => s.running && s.agentContainer === st.containers.agent);
}

/** Rule 6: the agent can write the launcher if it lives inside a project folder it can reach. */
async function confirmLauncherSafe(watcher: SessionWatcher, project: string): Promise<boolean> {
  const launcher = launcherPath();
  const folders = new Set<string>([project]);
  for (const s of watcher.sessions) if (s.running && s.projectPath) folders.add(s.projectPath);
  const hit = [...folders].find((f) => isInside(launcher, f));
  if (!hit) return true;
  const pick = await vscode.window.showWarningMessage(
    `puddibox.launcherPath is inside a sandbox project folder (${hit}). The agent can modify the launcher, and the next start would run the modified file with your user rights.`,
    { modal: true },
    'Start anyway'
  );
  return pick === 'Start anyway';
}

type Kind = 'normal' | 'bypass' | 'shell';

async function start(ctx: vscode.ExtensionContext, watcher: SessionWatcher, kind: Kind): Promise<void> {
  const project = currentProjectPath();
  if (!project) {
    void vscode.window.showErrorMessage('puddibox: open a local folder first.');
    return;
  }
  const name = folderName(project);
  if (kind === 'bypass') {
    const pick = await vscode.window.showWarningMessage(
      'Start in bypass permissions mode? The agent runs every command without asking.',
      { modal: true },
      'Start in bypass'
    );
    if (pick !== 'Start in bypass') return;
  }
  if (kind !== 'shell') {
    const running = await runningSessionFor(watcher, project);
    if (running) {
      const pick = await vscode.window.showInformationMessage(
        `A sandbox for "${name}" is already running. The launcher allows only one agent per project.`,
        'Open shell'
      );
      if (pick === 'Open shell') await start(ctx, watcher, 'shell');
      return;
    }
  }
  if (!(await confirmLauncherSafe(watcher, project))) return;
  const args = ['-Path', project];
  if (kind === 'bypass') args.push('-Bypass');
  if (kind === 'shell') args.push('-Shell');
  let st = await getProjectStatus(project);
  // The key may have been stored in a terminal since the last read.
  if (st?.providers && kind !== 'shell' && !st.tokenStored) st = await getProjectStatus(project, true);
  if (st?.providers && kind !== 'shell' && !st.tokenStored) {
    const p = chosenProvider(st);
    const pick = await vscode.window.showInformationMessage(`${p?.name ?? 'The agent'} needs a token or an API key first. It is kept in Windows Credential Manager, and the sandbox never gets it.`, 'Store it');
    if (pick) await vscode.commands.executeCommand('puddibox.setToken');
    return;
  }
  if (st) grantDomains(ctx, project, st.id, getAgentImage(ctx, project));
  const extra = st ? getExtraDomains(ctx, project, st.id) : [];
  if (!st) void vscode.window.showWarningMessage('puddibox: the launcher status failed, so this session starts without the extra domains of the project.');
  if (extra.length) args.push('-AllowDomain', extra.join(','));
  const wsb = getWsbMode(ctx, project);
  if(st?.features?.includes('windowsSandboxAsk')){
 const policy=access(ctx,project)
 if(policy!=='Off'&&st.windowsSandbox?.wsbAvailable)args.push('-WindowsSandbox',wsb==='Gui'?'Gui':'Headless',...(policy==='Ask'?['-WindowsSandboxAsk']:[]))
 }else if(wsb!=='None' && access(ctx,project)==='Always')args.push('-WindowsSandbox',wsb);
  const image = getAgentImage(ctx, project);
  if (image !== STANDARD_IMAGE) args.push('-Image', imageRef(image));
  const shown = st ? sessionName(ctx, st.id, name) : name;
  const agent = st ? agentName(st, st.provider ?? 'claude') : 'Agent';
  const title = kind === 'bypass' ? `${agent} (bypass): ${shown}` : kind === 'shell' ? `Sandbox shell: ${shown}` : `${agent}: ${shown}`;
  await runLauncher(args, title, kind === 'shell' ? undefined : project);
}

function isSessionInfo(o: unknown): o is SessionInfo {
  const s = o as SessionInfo;
  return !!s && typeof s.id === 'string' && typeof s.agentContainer === 'string' && typeof s.running === 'boolean';
}

async function stopSession(watcher: SessionWatcher, s: SessionInfo): Promise<void> {
  const label = s.projectPath ? `${folderName(s.projectPath)} (${s.id})` : s.id;
  const pick = await vscode.window.showWarningMessage(
    `Stop the sandbox "${label}" (${s.mode})?`,
    {
      modal: true,
      detail: 'Stop: the agent gets SIGTERM and 10 s to exit, then SIGKILL.\n'
        + 'Kill now: SIGKILL at once, for a session that hangs.\n\n'
        + 'In both cases the launcher window removes the proxies and shows the review of changed files. '
        + 'Do not close that window before it finishes, or the review stays pending until the next start.',
    },
    'Stop',
    'Kill now'
  );
  if (pick !== 'Stop' && pick !== 'Kill now') return;
  const args = pick === 'Stop' ? ['stop', '-t', '10', s.agentContainer] : ['kill', s.agentContainer];
  const r = await runWslc(args, { timeoutMs: 30000 });
  if (r.code !== 0) {
    void vscode.window.showErrorMessage(`puddibox: wslc ${args[0]} failed: ${(r.stderr || r.stdout).trim().slice(0, 500)}`);
  }
  await watcher.refresh();
}

async function stop(watcher: SessionWatcher, arg?: unknown): Promise<void> {
  // From the panel the argument is the tree node; its `session` property holds the SessionInfo.
  const inner = (arg as { session?: unknown } | undefined)?.session;
  let target: SessionInfo | undefined = isSessionInfo(inner) ? inner : isSessionInfo(arg) ? arg : undefined;
  // Re-read the live list: the node can be older than the last refresh.
  if (target) {
    const agent = target.agentContainer;
    target = watcher.sessions.find((s) => s.agentContainer === agent) ?? target;
  }
  if (!target) {
    const project = currentProjectPath();
    if (project) target = await runningSessionFor(watcher, project);
  }
  if (!target || !target.running) {
    void vscode.window.showInformationMessage('puddibox: no running sandbox for this project.');
    return;
  }
  await stopSession(watcher, target);
}

async function showSessions(watcher: SessionWatcher): Promise<void> {
  const sessions = watcher.sessions;
  if (!sessions.length) {
    void vscode.window.showInformationMessage('puddibox: no sandbox sessions.');
    return;
  }
  const items = sessions.map((s) => ({
    label: s.id,
    description: `${s.mode} / ${s.auth} / ${s.running ? 'running' : 'stopped'}`,
    detail: [s.startedAt ? `started ${s.startedAt.toLocaleString()}` : '', s.projectPath ?? ''].filter(Boolean).join('  '),
    session: s,
  }));
  const chosen = await vscode.window.showQuickPick(items, { placeHolder: 'Sandbox sessions' });
  if (!chosen) return;
  const actions = [...(chosen.session.running ? ['Stop'] : []), 'Copy container name'];
  const act = await vscode.window.showQuickPick(actions, { placeHolder: chosen.label });
  if (act === 'Stop') await stopSession(watcher, chosen.session);
  else if (act === 'Copy container name') await vscode.env.clipboard.writeText(chosen.session.agentContainer);
}

/** After the allowlist is saved: give it to the running session of that project. */
async function allowlistSaved(ctx: vscode.ExtensionContext, watcher: SessionWatcher, id: string): Promise<{ ok: boolean; text: string }> {
  refreshDock();
  await watcher.refresh();
  const s = watcher.sessions.find((x) => x.running && x.id.toLowerCase() === id.toLowerCase());
  if (!s) return { ok: true, text: 'Saved. Applies from the next session.' };
  const error = await applyLive(s, getExtraDomains(ctx, '', s.id));
  return error
    ? { ok: false, text: `Saved, but the running session keeps its old allowlist: ${error}` }
    : { ok: true, text: 'Saved and applied to the running session.' };
}

/** Opens or closes the internet for the running session of this project. Without a value it toggles. */
async function switchInternet(ctx: vscode.ExtensionContext, watcher: SessionWatcher, value?: boolean, project = currentProjectPath()): Promise<void> {
  const s = project ? await runningSessionFor(watcher, project) : undefined;
  if (!project || !s) {
    void vscode.window.showInformationMessage('puddibox: no running sandbox for this project.');
    return;
  }
  const open = value ?? !(await isInternetOpen(s));
  const error = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: open ? 'puddibox: opening the internet' : 'puddibox: closing the internet' },
    () => setInternet(s, open, getExtraDomains(ctx, project, s.id)));
  if (error) void vscode.window.showErrorMessage(`puddibox: internet: ${error}`);
}

/** After an image Dockerfile is saved: offer the rebuild, which is what makes the edit count. */
async function offerRebuild(file: string): Promise<void> {
  const name = imageOfFile(file);
  if (!name) return;
  refreshDock();
  const pick = await vscode.window.showInformationMessage(`Image "${name}" changed. Rebuild it to use the change in the next session.`, 'Open image');
  if(pick==='Open image') await vscode.commands.executeCommand('puddibox.images',{name});
}

export function registerCommands(ctx: vscode.ExtensionContext, watcher: SessionWatcher): void {
  const reg = (id: string, fn: (...a: unknown[]) => unknown) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));
  reg('puddibox.start', () => start(ctx, watcher, 'normal'));
  reg('puddibox.startBypass', () => start(ctx, watcher, 'bypass'));
  reg('puddibox.shell', () => start(ctx, watcher, 'shell'));
  reg('puddibox.stop', (arg) => stop(watcher, arg));
  reg('puddibox.showSessions', () => showSessions(watcher));
  reg('puddibox.refresh', async () => {
    await watcher.refresh();
    const p = currentProjectPath();
    if (p) await getProjectStatus(p, true);
    refreshDock(true); // lists the images again too
  });
  reg('puddibox.setToken', () => runLauncher(['-SetToken'], 'puddibox: store key'));
  reg('puddibox.removeToken', async () => {
    const pick = await vscode.window.showWarningMessage(
      'Remove the stored key of the chosen agent? No session can start without one.',
      { modal: true },
      'Remove'
    );
    if (pick === 'Remove') await runLauncher(['-RemoveToken'], 'puddibox: remove token');
  });
  reg('puddibox.rebuildImages',async()=>{await vscode.commands.executeCommand('puddibox.images')});
  reg('puddibox.updateImages', () => vscode.commands.executeCommand('puddibox.images', 'updateImages'));
  reg('puddibox.editAllowlist', () => vscode.commands.executeCommand('puddibox.images', 'network'));
  reg('puddibox.editImage', async () => {
    const project = currentProjectPath();
    const image = project ? getAgentImage(ctx, project) : STANDARD_IMAGE;
    if (image !== STANDARD_IMAGE) await editAgentImage(image);
    else await vscode.commands.executeCommand('puddibox.newImage');
  });
  reg('puddibox.preview', async () => {
    const project = currentProjectPath();
    const s = project ? await runningSessionFor(watcher, project) : undefined;
    if (!s) void vscode.window.showInformationMessage('puddibox: no running sandbox for this project.');
    else if (previewPort(s.id)) await closePreview();
    else await openPreview(s, watcher);
  });
  registerPreview(ctx, watcher, async () => {
    const project = currentProjectPath();
    return project && isDockVisible() ? runningSessionFor(watcher, project) : undefined;
  }, () => refreshDock());
  reg('puddibox.newImage',async()=>{await vscode.commands.executeCommand('puddibox.images','createImage')});
  // One at a time, so that the last save wins.
  let saves: Promise<void> = Promise.resolve();
  const inTurn = (fn: () => Promise<void>): Promise<void> => {
    saves = saves.then(fn).catch((e) => { void vscode.window.showErrorMessage(`puddibox: ${String(e)}`); });
    return saves;
  };
  reg('puddibox.setInternet', (v, project) => inTurn(() => switchInternet(ctx, watcher, typeof v === 'boolean' ? v : undefined, typeof project === 'string' ? project : undefined).finally(() => refreshDock())));
  // Internal, for the Network page: applies the saved list and returns the message for the user.
  reg('puddibox.applyAllowlist', async (id) => {
    let result: { ok: boolean; text: string } | undefined;
    if (typeof id === 'string') await inTurn(async () => { result = await allowlistSaved(ctx, watcher, id); });
    return result;
  });
  registerAllowlist(ctx, (id) => { void inTurn(async () => {
    const r = await allowlistSaved(ctx, watcher, id);
    void (r.ok ? vscode.window.showInformationMessage : vscode.window.showErrorMessage)(`puddibox: ${r.text}`);
  }); });
  ctx.subscriptions.push(vscode.workspace.onDidSaveTextDocument((d) => { void offerRebuild(d.uri.fsPath); }));
}
