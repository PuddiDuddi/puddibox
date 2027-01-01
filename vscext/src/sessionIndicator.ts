import * as vscode from 'vscode';
import { currentProjectPath, getProjectStatus, launcherPath, onDidRefreshStatus, statusError } from './launcher';
import { outsideGit } from './dock/data';
import { watchChanges } from './gitChanges';
import { ProjectStatus, SessionInfo, SessionWatcher } from './types';

/** Escapes text from containers or paths for a MarkdownString. */
function esc(s: string): string {
  return s.replace(/[\\`*_{}[\]()#+!|<>~&-]/g, '\\$&');
}

export function registerSessionIndicator(ctx: vscode.ExtensionContext, watcher: SessionWatcher): void {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  item.name = 'puddibox sandbox';
  item.command = 'puddibox.toggleDock';
  let status: ProjectStatus | null = null;
  let known = false; // a status lookup has finished at least once
  let seq = 0;
  let current: SessionInfo | undefined;
  /** Open findings of the last check that no commit can hold. */
  let outside = 0;
  let recheck: NodeJS.Timeout[] = [];

  function render(): void {
    if (!known) {
      item.text = '$(vm-outline) sandbox';
      item.backgroundColor = undefined;
      item.tooltip = undefined;
      item.show();
      return;
    }
    const tip = new vscode.MarkdownString(undefined, true);
    tip.isTrusted = false;
    tip.supportThemeIcons = true;
    if (!status) {
      item.text = '$(vm-outline) sandbox ?';
      item.backgroundColor = undefined;
      tip.appendMarkdown(`The launcher could not be run: ${esc(launcherPath())}`);
      const p = currentProjectPath();
      const why = p && statusError(p);
      if (why) tip.appendMarkdown(`\n\n${esc(why)}`);
      item.tooltip = tip;
      item.show();
      return;
    }
    const s = current && current.running ? current : undefined;
    const others = watcher.sessions.filter((x) => x.running && x.id !== status?.id).length;
    let text = '$(vm-outline) sandbox';
    let warn = false;
    if (s) {
      if (s.mode === 'bypass') { text = '$(warning) sandbox: bypass'; warn = true; }
      else if (s.mode === 'shell') text = '$(terminal) sandbox: shell';
      else text = '$(vm-running) sandbox';
    }
    const alerts = s ? 0 : outside;
    if (alerts) { text += ` $(report) ${alerts}`; warn = true; }
    if (others > 0) text += ` +${others}`;
    item.text = text;
    item.backgroundColor = warn ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;

    tip.appendMarkdown(`**Project** ${esc(status.project)}\n\n`);
    tip.appendMarkdown(s
      ? `Session: ${s.mode}, auth: ${s.auth}, container ${esc(s.agentContainer)}\n\n`
      : 'No running session.\n\n');
    if (alerts) tip.appendMarkdown(`$(report) ${alerts} file(s) outside Git that Windows can run. See the dock.\n\n`);
    if (others > 0) tip.appendMarkdown(`${others} other running sandbox(es).\n\n`);
    tip.appendMarkdown('*Click to show or hide the puddibox dock*');
    item.tooltip = tip;
    item.show();
  }

  async function update(force: boolean): Promise<void> {
    const my = ++seq;
    const p = currentProjectPath();
    if (!p) {
      status = null;
      current = undefined;
      known = false;
      item.hide();
      return;
    }
    const st = await getProjectStatus(p, force);
    const open = st?.lastReview ? (await outsideGit(ctx, st.project, st.lastReview)).length : 0;
    if (my !== seq) return;
    status = st;
    outside = open;
    known = true;
    current = st ? watcher.sessions.find((x) => x.id === st.id) : undefined;
    render();
  }

  ctx.subscriptions.push(
    item,
    // After a session ends the launcher still removes the proxies and runs the review, then
    // deletes the review file. Read the status again a few times so "pending review" clears.
    watcher.onDidChange(() => {
      for (const t of recheck) clearTimeout(t);
      recheck = [5000, 15000, 45000].map((ms) => setTimeout(() => { void update(true); }, ms));
      void update(true);
    }),
    { dispose: () => recheck.forEach(clearTimeout) },
    onDidRefreshStatus(() => { void update(false); }),
    vscode.window.onDidChangeActiveTextEditor(() => { void update(false); }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { void update(false); }),
  );
  // Also when the Git extension of VS Code is ready, after the start.
  watchChanges(ctx, () => { void update(false); });
  render();
  void update(false);
}
