import * as vscode from 'vscode';

// Windows Sandbox mode per project, kept in the extension's globalState (not in the project,
// which the agent can write). The launcher gets it as -WindowsSandbox.
const KEY = 'puddibox.wsbMode';

export type WsbMode = 'None' | 'Headless' | 'Gui';
export const WSB_MODES: readonly WsbMode[] = ['None', 'Headless', 'Gui'];

export function getWsbMode(ctx: vscode.ExtensionContext, projectPath: string): WsbMode {
  const v = ctx.globalState.get<Record<string, string>>(KEY, {})[projectPath.toLowerCase()];
  return (WSB_MODES as readonly string[]).includes(v ?? '') ? (v as WsbMode) : 'None';
}

export async function setWsbMode(ctx: vscode.ExtensionContext, projectPath: string, mode: WsbMode): Promise<void> {
  const all = { ...ctx.globalState.get<Record<string, string>>(KEY, {}) };
  all[projectPath.toLowerCase()] = mode;
  await ctx.globalState.update(KEY, all);
}

export function access(ctx: vscode.ExtensionContext, project: string) {
  const key = project.toLowerCase(),
    old = ctx.globalState.get<Record<string, string>>(KEY, {})[key];
  return (
    ctx.globalState.get<string>('puddibox.access:' + key) ?? (old === 'None' ? 'Off' : old ? 'Always' : 'Ask')
  );
}
