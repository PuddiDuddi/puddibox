import * as fs from 'fs';
import * as vscode from 'vscode';
import { STANDARD_IMAGE, dockerfile, setAgentImage } from './agentImage';
import { getExtraDomains, saveDomains } from './allowlist';
import { kitDomains } from './kits';
import { parseRecipe } from './recipes';

/** Registries that the kits of this image need. */
export function imageDomains(name: string): string[] {
  try {
    return name === STANDARD_IMAGE ? [] : kitDomains(parseRecipe(fs.readFileSync(dockerfile(name), 'utf8')));
  } catch {
    return [];
  }
}

/** For notifications, which cut long text anyway. */
const few = (list: string[]): string => (list.length > 6 ? `${list.slice(0, 5).join(', ')} and ${list.length - 5} more` : list.join(', '));

// Kit domains that a project got once. One that the user removed later is not in its allowlist any more
// but still here, so it does not come back with every build or start.
const GRANTED = 'puddibox.grantedDomains';

/** Opens the registries that the project has not got yet. Returns the domains added now. */
export function grantDomains(ctx: vscode.ExtensionContext, project: string, id: string, name: string, again = false): string[] {
  const all = ctx.globalState.get<Record<string, string[]>>(GRANTED, {});
  const had = all[id] ?? [];
  const wanted = imageDomains(name).filter((d) => again || !had.includes(d));
  if (!wanted.length) return [];
  const before = getExtraDomains(ctx, project, id);
  const added = wanted.filter((d) => !before.includes(d));
  try {
    if (added.length) saveDomains(ctx, project, id, before, [...before, ...added]);
  } catch (e) {
    void vscode.window.showWarningMessage(`puddibox: add these domains on the Network page of puddibox: ${few(added)}. ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
  void ctx.globalState.update(GRANTED, { ...all, [id]: [...new Set([...had, ...wanted])] });
  if (added.length) void vscode.window.showInformationMessage(`puddibox: this project can now reach ${few(added)}. Change it on the Network page of puddibox.`);
  return added;
}

/** Selects the image for the project and opens the registries of its kits for this project only. */
export async function useImage(ctx: vscode.ExtensionContext, project: string, id: string | undefined, name: string, chosenNow = true): Promise<void> {
  await setAgentImage(ctx, project, name);
  if (!id || !grantDomains(ctx, project, id, name, chosenNow).length) return;
  const r = await vscode.commands.executeCommand<{ ok: boolean; text: string }>('puddibox.applyAllowlist', id);
  if (r && !r.ok) void vscode.window.showErrorMessage(`puddibox: ${r.text}`);
}
