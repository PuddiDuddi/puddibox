import * as vscode from 'vscode';
import { script } from './jobs';
import { getProjectStatus, launcherPath } from './launcher';
import { ProjectStatus, SessionWatcher } from './types';

// What the launcher keeps per project for .env files and for the folders that are separate from Windows
// (packages, build output). An older launcher has neither.

export interface Dependencies {
  state: 'idle' | /** A session runs. */ 'busy' | 'resetting';
  /** Folders with a volume of their own, without .venv. */
  folders: number;
  /** Folders that the user added with the launcher. */
  extra: string[];
}

/** Projects for which the launcher is writing something right now. */
const running = new Map<string, 'env' | 'reset'>();
const now = (st: ProjectStatus): 'env' | 'reset' | undefined => running.get(st.project.toLowerCase());
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Whether the next session sees the .env files. Undefined with an older launcher. */
export function envFiles(st: ProjectStatus): 'hidden' | 'shown' | 'saving' | undefined {
  if (!st.features?.includes('envFiles')) return undefined;
  return now(st) === 'env' ? 'saving' : st.envFiles === 'shown' ? 'shown' : 'hidden';
}

/** Undefined with an older launcher. */
export function dependencies(st: ProjectStatus, busy: boolean): Dependencies | undefined {
  if (!st.features?.includes('resetDependencies')) return undefined;
  return { state: now(st) === 'reset' ? 'resetting' : busy ? 'busy' : 'idle', folders: texts(st.volumes.isolated).length, extra: texts(st.isolatedExtra).slice(0, 100) };
}

/** Runs the launcher for the project, one at a time. Returns an error text, or undefined when done. */
async function launch(st: ProjectStatus, project: string, what: 'env' | 'reset', args: string[], timeout: number, changed: () => void): Promise<string | undefined> {
  const key = st.project.toLowerCase();
  if (running.has(key)) return undefined;
  const lines: string[] = [];
  let code = 1;
  running.set(key, what);
  changed();
  try {
    code = await script(launcherPath(), ['-Path', project, ...args], (l) => lines.push(l.slice(-500)), timeout).done;
  } catch (e) {
    lines.push(String(e));
  } finally {
    await getProjectStatus(project, true);
    running.delete(key);
    changed();
  }
  return code ? lines.filter((l) => l.trim()).slice(0, 3).join(' ') || 'the launcher failed' : undefined;
}

/** The launcher stores the choice. */
export async function setEnvFiles(project: string, choice: 'show' | 'hide', changed: () => void): Promise<string | undefined> {
  const st = await getProjectStatus(project);
  if (!st?.features?.includes('envFiles')) return undefined;
  return launch(st, project, 'env', ['-SetEnvFiles', choice], 30000, changed);
}

/** Asks, then the launcher deletes the volumes. It refuses by itself while a session runs. */
export async function resetDependencies(project: string, watcher: SessionWatcher, changed: () => void): Promise<string | undefined> {
  await watcher.refresh();
  const st = await getProjectStatus(project, true);
  if (!st?.features?.includes('resetDependencies') || now(st)) return undefined;
  if (watcher.sessions.some((s) => s.running && s.id === st.id)) {
    changed();
    return 'stop the running session of this project first';
  }
  const names = [st.volumes.venv, st.volumes.uvCache, ...texts(st.volumes.isolated)];
  const list = names.slice(0, 20).join('\n') + (names.length > 20 ? `\nand ${names.length - 20} more` : '');
  const ok = await vscode.window.showWarningMessage('Reset dependencies?', {
    modal: true,
    detail: `This deletes the packages and the build output of the sandbox. The next session has to install them again.\n\nConversations and agent settings stay, and the folders on Windows are not changed.\n\nVolumes:\n${list}`,
  }, 'Reset');
  return ok === 'Reset' ? launch(st, project, 'reset', ['-ResetDependencies'], 300000, changed) : undefined;
}
