import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { launcherPath } from './launcher';

const PS_BASE = ['-NoProfile', '-ExecutionPolicy', 'Bypass'];

function useWindowsTerminal(): boolean {
  return vscode.workspace.getConfiguration('puddibox').get<string>('terminal') !== 'integrated';
}

export function buildScriptPath(): string {
  return path.join(path.dirname(launcherPath()), 'Build-ClaudeSandbox.ps1');
}

async function ensureExists(file: string, what: string): Promise<boolean> {
  if (fs.existsSync(file)) return true;
  const open = 'Open Settings';
  const pick = await vscode.window.showErrorMessage(`puddibox: ${what} not found: ${file}`, open);
  if (pick === open) {
    await vscode.commands.executeCommand('workbench.action.openSettings', 'puddibox.launcherPath');
  }
  return false;
}

/** Terminal of the session per project folder; its title does not follow a rename. */
const terminals = new Map<string, vscode.Terminal>();
export function sessionTerminal(project: string): vscode.Terminal | undefined {
  const t = terminals.get(project.toLowerCase());
  return t && t.exitStatus === undefined ? t : undefined;
}

export interface Launched { /** Set for the VS Code terminal only; a Windows Terminal window cannot be followed. */ terminal?: vscode.Terminal }

function launch(psArgs: string[], title: string, pause: boolean, project?: string): Launched | undefined {
  if (useWindowsTerminal()) {
    // wt.exe reads ';' in argv as a command separator.
    if (psArgs.some((a) => a.includes(';')) || title.includes(';')) {
      void vscode.window.showErrorMessage('puddibox: paths and arguments containing ";" are not supported.');
      return undefined;
    }
    const child = spawn('wt.exe', ['-w', 'new', '--title', title, 'powershell.exe', ...psArgs, ...(pause ? ['-Pause'] : [])], {
      shell: false, detached: true, stdio: 'ignore', windowsHide: false,
    });
    child.on('error', (e) => {
      void vscode.window.showErrorMessage(`puddibox: cannot start wt.exe: ${e.message}`);
    });
    child.unref();
    return {};
  }
  // -Pause here too: a terminal that closes takes the error of the launcher with it.
  const term = vscode.window.createTerminal({ name: title, shellPath: 'powershell.exe', shellArgs: [...psArgs, ...(pause ? ['-Pause'] : [])] });
  if (project) terminals.set(project.toLowerCase(), term);
  term.show();
  return { terminal: term };
}

/** Runs claude-box.ps1 with args in a new Windows Terminal window or the VS Code terminal. */
export async function runLauncher(args: string[], title: string, project?: string): Promise<Launched | undefined> {
  const launcher = launcherPath();
  if (!(await ensureExists(launcher, 'launcher'))) return undefined;
  return launch([...PS_BASE, '-File', launcher, ...args], title, true, project);
}

/** Runs another script from the puddibox folder (Build-ClaudeSandbox.ps1). It has no -Pause. */
export async function runScriptInTerminal(scriptPath: string, args: string[], title: string): Promise<void> {
  if (!(await ensureExists(launcherPath(), 'launcher'))) return;
  if (!(await ensureExists(scriptPath, 'script'))) return;
  const noExit = useWindowsTerminal() ? ['-NoExit'] : [];
  launch([...PS_BASE, ...noExit, '-File', scriptPath, ...args], title, false);
}
