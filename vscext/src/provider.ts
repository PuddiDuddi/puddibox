import * as vscode from 'vscode';
import { listAgentImages, getAgentImage } from './agentImage';
import { readContents } from './contents';
import { readSettings, writeSettings } from './home';
import { getProjectStatus } from './launcher';
import { Provider, ProjectStatus } from './types';

// The chosen agent (Claude Code, Codex, ...) is in settings.json, because the launcher and the build
// script read it too. "agents" lists every agent that the images get.

/** Name to show. The id is a label of the session, so an unknown one is shown as it is. */
export const agentName = (st: ProjectStatus | null | undefined, id: string): string =>
  st?.providers?.find((p) => p.id === id)?.name ?? (id === 'claude' ? 'Claude Code' : id);

export const chosenProvider = (st: ProjectStatus): Provider | undefined => st.providers?.find((p) => p.id === st.provider);

/** False only when the last build says that the agent is not in the image. */
export function agentInImage(image: string, id: string): boolean {
  const c = readContents(image);
  return !c || c.agents.some((a) => a.name === id);
}

export async function setProvider(ctx: vscode.ExtensionContext, project: string, id: string): Promise<void> {
  const st = await getProjectStatus(project);
  const p = st?.providers?.find((x) => x.id === id);
  if (!st || !p || st.provider === id) return;
  const known = readSettings().agents;
  const agents = [...new Set([...(Array.isArray(known) ? known : [st.provider]), id])].filter((a) => st.providers?.some((x) => x.id === a));
  writeSettings({ provider: id, agents });
  await getProjectStatus(project, true);
  if (agentInImage(getAgentImage(ctx, project, listAgentImages()), id)) return;
  // Not awaited: the page shows the new agent at once, whatever happens to the message.
  void vscode.window.showInformationMessage(`${p.name} is not in your images yet. They have to be rebuilt once.`, 'Rebuild now').then((go) => {
    if (go) void vscode.commands.executeCommand('puddibox.rebuildImages');
  });
}
