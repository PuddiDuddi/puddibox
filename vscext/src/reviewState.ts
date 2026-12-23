import * as vscode from 'vscode';
import { LastReview, ReviewChange } from './types';

// Alerts the user marked as checked, per project and review. Kept in globalState (not in the
// project, which the agent can write). Only the newest review of a project is remembered.
const KEY = 'puddibox.reviewDone';

type Store = Record<string, { at: string; paths: string[] }>;

export function isChange(c: unknown): c is ReviewChange {
  const o = c as ReviewChange;
  return !!o && (o.change === 'added' || o.change === 'removed' || o.change === 'changed')
    && typeof o.path === 'string' && o.path.length > 0 && o.path.length < 1024;
}

function done(ctx: vscode.ExtensionContext, project: string, at: string): Set<string> {
  const e = ctx.globalState.get<Store>(KEY, {})[project.toLowerCase()];
  return new Set(e && e.at === at && Array.isArray(e.paths) ? e.paths : []);
}

/**
 * Alerts of the last review that are still open. Removed entries are never alerts: deleting a
 * hook or a link cannot make Windows run anything.
 */
export function openAlerts(ctx: vscode.ExtensionContext, project: string, r: LastReview | null | undefined): ReviewChange[] {
  if (!r || typeof r.at !== 'string' || !Array.isArray(r.changes)) return [];
  const checked = done(ctx, project, r.at);
  return r.changes.filter(isChange).filter((c) => c.change !== 'removed' && !checked.has(c.path));
}

export async function markChecked(ctx: vscode.ExtensionContext, project: string, at: string, path: string): Promise<void> {
  const all = { ...ctx.globalState.get<Store>(KEY, {}) };
  const key = project.toLowerCase();
  const paths = all[key] && all[key].at === at ? [...all[key].paths] : [];
  if (!paths.includes(path)) paths.push(path);
  all[key] = { at, paths };
  await ctx.globalState.update(KEY, all);
}
