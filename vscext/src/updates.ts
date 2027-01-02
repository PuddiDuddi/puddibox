import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { dataDir } from './home';
import { readContents } from './contents';

// A normal build renews only the agents; the rest of an image comes from the build cache. "Update
// everything" (Build-ClaudeSandbox.ps1 -Update) installs it all again and writes the time here.
const dir = path.join(dataDir, 'state', 'images');
const DAY = 86_400_000;
export const REMIND_DAYS = 7;

export interface Updated { /** Full days since the last update; undefined when it is not known. */ days?: number; due: boolean }

export function ageOf(text: string | undefined, now = Date.now(), remind = REMIND_DAYS): Updated {
  const at = Date.parse((text ?? '').trim());
  // A time in the future (clock changed) counts as not known.
  if (!Number.isFinite(at) || at > now + DAY) return { due: true };
  const days = Math.max(0, Math.floor((now - at) / DAY));
  return { days, due: days >= remind };
}

/** Undefined before the first build: there is nothing to update then. */
export function lastUpdate(): Updated | undefined {
  let text: string | undefined;
  try { text = fs.readFileSync(path.join(dir, 'updated.txt'), 'utf8'); } catch { /* never updated */ }
  return text === undefined && !readContents('local') ? undefined : ageOf(text);
}

export const updatedText = (u: Updated): string =>
  u.days === undefined ? 'Not updated yet' : u.days === 0 ? 'Updated today' : `Updated ${u.days} day${u.days === 1 ? '' : 's'} ago`;

export interface Reminder { text: string; button: string; run(): unknown }

/** Asks `due` every hour and shows its reminder at most once a day. The file makes all VS Code windows share it. */
export function remindDaily(ctx: vscode.ExtensionContext, mark: string, due: () => Promise<Reminder | undefined>): void {
  async function check(): Promise<void> {
    if (!vscode.window.state.focused) return;
    const r = await due();
    if (!r) return;
    try { if (Date.now() - fs.statSync(mark).mtimeMs < DAY) return; } catch { /* not reminded yet */ }
    try { fs.writeFileSync(mark, new Date().toISOString()); } catch { return; }
    if ((await vscode.window.showInformationMessage(r.text, r.button, 'Remind me tomorrow')) === r.button) await r.run();
  }
  const run = (): void => { void check().catch(() => undefined); };
  const first = setTimeout(run, 60_000), timer = setInterval(run, 3_600_000);
  ctx.subscriptions.push({ dispose: () => { clearTimeout(first); clearInterval(timer); } });
}

export function registerReminder(ctx: vscode.ExtensionContext): void {
  remindDaily(ctx, path.join(dir, 'reminded.txt'), async () => {
    const u = lastUpdate();
    return u?.due ? {
      text: u.days === undefined
        ? 'puddibox: the programs in your images have not been updated yet.'
        : `puddibox: the programs in your images were last updated ${u.days} days ago. An update brings security fixes.`,
      button: 'Update all',
      run: () => vscode.commands.executeCommand('puddibox.updateImages'),
    } : undefined;
  });
}
