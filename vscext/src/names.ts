import * as vscode from 'vscode';

// Names that the user gives to sessions. A project has one session at a time, so the name belongs to
// the project id and stays for its next sessions. Kept outside the project, like all our settings.
const KEY = 'puddibox.sessionNames';

/** Goes into window titles, where wt.exe reads ";" as a separator. */
export const validName = (v: string): boolean => /^[^\x00-\x1f\x7f;"]{1,40}$/.test(v) && !!v.trim();

export function sessionName(ctx: vscode.ExtensionContext, id: string, fallback: string): string {
  const v = ctx.globalState.get<Record<string, string>>(KEY, {})[id];
  return typeof v === 'string' && validName(v) ? v : fallback;
}

/** Asks for a name. An empty one brings the folder name back. */
export async function renameSession(ctx: vscode.ExtensionContext, id: string, folder: string): Promise<void> {
  const v = await vscode.window.showInputBox({
    title: 'Name of this session',
    prompt: `Leave it empty to use the folder name (${folder}).`,
    value: sessionName(ctx, id, ''),
    validateInput: (t) => (!t.trim() || validName(t.trim()) ? null : 'Up to 40 characters, without ; and "'),
  });
  if (v === undefined) return;
  const all = { ...ctx.globalState.get<Record<string, string>>(KEY, {}) };
  if (v.trim()) all[id] = v.trim();
  else delete all[id];
  await ctx.globalState.update(KEY, all);
}
