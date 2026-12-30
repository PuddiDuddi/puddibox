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

export function ageOf(text: string | undefined, now = Date.now()): Updated {
  const at = Date.parse((text ?? '').trim());
  // A time in the future (clock changed) counts as not known.
  if (!Number.isFinite(at) || at > now + DAY) return { due: true };
  const days = Math.max(0, Math.floor((now - at) / DAY));
  return { days, due: days >= REMIND_DAYS };
}

/** Undefined before the first build: there is nothing to update then. */
export function lastUpdate(): Updated | undefined {
  let text: string | undefined;
  try { text = fs.readFileSync(path.join(dir, 'updated.txt'), 'utf8'); } catch { /* never updated */ }
  return text === undefined && !readContents('local') ? undefined : ageOf(text);
}

export const updatedText = (u: Updated): string =>
  u.days === undefined ? 'Not updated yet' : u.days === 0 ? 'Updated today' : `Updated ${u.days} day${u.days === 1 ? '' : 's'} ago`;

/** Reminds once a day while an update is due. The file makes all VS Code windows share one reminder. */
export function registerReminder(ctx: vscode.ExtensionContext): void {
  const mark = path.join(dir, 'reminded.txt');
  async function check(): Promise<void> {
    if (!vscode.window.state.focused) return;
    const u = lastUpdate();
    if (!u?.due) return;
    try { if (Date.now() - fs.statSync(mark).mtimeMs < DAY) return; } catch { /* not reminded yet */ }
    try { fs.writeFileSync(mark, new Date().toISOString()); } catch { return; }
    const pick = await vscode.window.showInformationMessage(
      u.days === undefined
        ? 'puddibox: the programs in your images have not been updated yet.'
        : `puddibox: the programs in your images were last updated ${u.days} days ago. An update brings security fixes.`,
      'Update everything', 'Remind me tomorrow');
    if (pick === 'Update everything') await vscode.commands.executeCommand('puddibox.updateImages');
  }
  const run = (): void => { void check().catch(() => undefined); };
  const first = setTimeout(run, 60_000), timer = setInterval(run, 3_600_000);
  ctx.subscriptions.push({ dispose: () => { clearTimeout(first); clearInterval(timer); } });
}
