import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { dataDir } from './home';
import { currentProjectPath, getProjectStatus } from './launcher';
import { Updated, ageOf, remindDaily } from './updates';

// Windows tools from winget do not update themselves. lib/wintools.ps1 keeps the dates in its index.
const REMIND_DAYS = 30;

/** Age of the last check for updates, else of the oldest installation. Undefined without tools from winget. */
export function toolsAge(index: unknown, now = Date.now()): Updated | undefined {
  const o = index as { tools?: unknown; checkedAt?: unknown } | undefined;
  const tools = (Array.isArray(o?.tools) ? o.tools : []).filter((t) => !!t && typeof t === 'object') as { installedAt?: unknown }[];
  if (!tools.length) return undefined;
  const age = (v: unknown): Updated => ageOf(typeof v === 'string' ? v : undefined, now, REMIND_DAYS);
  const checked = age(o?.checkedAt);
  if (checked.days !== undefined) return checked;
  const known = tools.map((t) => age(t.installedAt)).filter((a) => a.days !== undefined).sort((a, b) => b.days! - a.days!);
  return known[0] ?? { due: true };
}

function read(): Updated | undefined {
  try {
    return toolsAge(JSON.parse(fs.readFileSync(path.join(dataDir, 'state', 'wintools.json'), 'utf8').replace(/^\uFEFF/, '')));
  } catch { return undefined; }
}

/** For the queue. Undefined when nothing is due. An older launcher keeps no dates, so it gets no reminder. */
export function toolsDue(features: readonly string[] | undefined): string | undefined {
  const a = features?.includes('resetDependencies') ? read() : undefined;
  if (!a?.due) return undefined;
  return a.days === undefined ? 'Not checked for updates yet' : `No check for updates for ${a.days} days`;
}

export function registerToolReminder(ctx: vscode.ExtensionContext): void {
  remindDaily(ctx, path.join(dataDir, 'state', 'tools-reminded.txt'), async () => {
    if (!read()?.due) return undefined;
    const text = toolsDue((await getProjectStatus(currentProjectPath() || os.homedir()))?.features);
    return !text ? undefined : {
      text: `puddibox: Windows tools. ${text}.`,
      button: 'Open Settings',
      run: () => vscode.commands.executeCommand('puddibox.images', 'winTools'),
    };
  });
}
