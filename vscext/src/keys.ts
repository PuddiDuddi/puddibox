import * as vscode from 'vscode';
import { getProjectStatus } from './launcher';
import { chosenProvider } from './provider';

// The launcher asks for the key in a terminal of its own, so the extension has to find out when it
// was saved: from the exit of the VS Code terminal, or (Windows Terminal) from the launcher status.

const POLL_MS = 4000;
const GIVE_UP_MS = 5 * 60_000;

const listeners = new Set<(stored: boolean) => void>();
export function onKeyChange(fn: (stored: boolean) => void): { dispose(): void } {
  listeners.add(fn);
  return { dispose: () => void listeners.delete(fn) };
}

let stop: () => void = () => {};
export const stopKeyWatch = (): void => stop();

/** Runs `launch` and tells the user when the key is stored (want) or removed (!want). */
export async function watchKey(project: string, want: boolean, launch: () => Promise<{ terminal?: vscode.Terminal } | undefined>): Promise<void> {
  stop();
  const before = (await getProjectStatus(project, true))?.tokenStored;
  const launched = await launch();
  if (!launched) return;
  let done = false;
  let asking = false;
  let poll: NodeJS.Timeout | undefined;
  let closed: vscode.Disposable | undefined;
  const end = (): void => {
    done = true;
    clearInterval(poll);
    clearTimeout(giveUp);
    closed?.dispose();
  };
  const confirm = async (): Promise<void> => {
    if (done) return;
    end();
    const st = await getProjectStatus(project, true);
    const name = (st && chosenProvider(st)?.name) || 'the agent';
    for (const f of listeners) f(want);
    void vscode.window.showInformationMessage(want ? `puddibox: Key stored for ${name}.` : `puddibox: Key removed for ${name}.`);
  };
  const giveUp = setTimeout(end, GIVE_UP_MS);
  stop = end;
  if (launched.terminal) {
    closed = vscode.window.onDidCloseTerminal((t) => {
      if (t !== launched.terminal) return;
      if (t.exitStatus?.code === 0) void confirm();
      else {
        end();
        void getProjectStatus(project, true);
      }
    });
  }
  // A replaced key does not change the status, so there is nothing to wait for.
  if (before !== want) {
    poll = setInterval(() => {
      if (asking) return;
      asking = true;
      void getProjectStatus(project, true).then((st) => {
        asking = false;
        if (!done && st?.tokenStored === want) return confirm();
      });
    }, POLL_MS);
  }
}
