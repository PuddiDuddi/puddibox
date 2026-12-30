import * as vscode from 'vscode';
import { SessionInfo } from './types';

// Domains that the user opened for one running session only. They belong to that container (name and
// start time), so the next session of the project starts without them.

const KEY = 'puddibox.sessionDomains';
type Store = Record<string, { key: string; domains: string[] }>;
let ctx: vscode.ExtensionContext | undefined;
export const initSessionDomains = (context: vscode.ExtensionContext): void => { ctx = context; };

const keyOf = (s: SessionInfo): string | undefined => s.startedAt && `${s.agentContainer}|${s.startedAt.getTime()}`;

export function sessionDomains(s: SessionInfo): string[] {
  const kept = ctx?.globalState.get<Store>(KEY, {})[s.agentContainer];
  return kept && kept.key === keyOf(s) ? kept.domains : [];
}

export async function setSessionDomains(s: SessionInfo, domains: string[]): Promise<void> {
  const key = keyOf(s);
  if (!ctx || !key) throw Error('The start time of the session is unknown.');
  const all = { ...ctx.globalState.get<Store>(KEY, {}) };
  if (domains.length) all[s.agentContainer] = { key, domains: [...new Set(domains)] };
  else delete all[s.agentContainer];
  await ctx.globalState.update(KEY, all);
}
