import * as vscode from 'vscode';
import { LastReview, ReviewChange } from './types';

// Alerts the user marked as checked, per project and review. Kept in globalState (not in the
// project, which the agent can write). Only the newest review of a project is remembered.
const KEY = 'puddibox.reviewDone';

type Store = Record<string, { at: string; paths: string[] }>;

// The next report of the launcher replaces the last one. What is still open when a session starts is kept
// here, with the time of its report, and stays in the queue until the user decides.
const CARRY = 'puddibox.reviewCarried';
type Carried = Record<string, { at: string; items: (ReviewChange & { kept?: boolean })[] }>;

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
  return allChanges(ctx, project, r).filter((c) => c.change !== 'removed' && !checked.has(c.path));
}

/** The findings of the last check, and the older ones that were open when its session started. */
export function allChanges(ctx: vscode.ExtensionContext, project: string, r: LastReview): ReviewChange[] {
  const now = (Array.isArray(r.changes) ? r.changes : []).filter(isChange);
  const old = ctx.globalState.get<Carried>(CARRY, {})[project.toLowerCase()];
  if (!old || old.at === r.at) return now;
  const names = new Set(now.map((c) => c.path));
  return [...now, ...old.items.filter((c) => !c.kept && !names.has(c.path))];
}

/** Called before a session starts, with the findings that are still open. */
export async function carryOver(ctx: vscode.ExtensionContext, project: string, at: string, open: readonly ReviewChange[]): Promise<void> {
  const all = { ...ctx.globalState.get<Carried>(CARRY, {}) };
  // Without inGit: a later session with a writable .git could commit such a file itself.
  if (open.length) all[project.toLowerCase()] = { at, items: open.map((c) => ({ ...c, inGit: false })) };
  else delete all[project.toLowerCase()];
  await ctx.globalState.update(CARRY, all);
}

/** Adds paths to the checked ones, or takes them out again. */
export async function markChecked(ctx: vscode.ExtensionContext, project: string, at: string, paths: readonly string[], on = true): Promise<void> {
  const all = { ...ctx.globalState.get<Store>(KEY, {}) };
  const now = done(ctx, project, at);
  for (const p of paths) {
    if (on) now.add(p);
    else now.delete(p);
  }
  all[project.toLowerCase()] = { at, paths: [...now] };
  await ctx.globalState.update(KEY, all);
  // Decided while the next session runs: its report must not bring the item back.
  const carried = ctx.globalState.get<Carried>(CARRY, {});
  const old = carried[project.toLowerCase()];
  if (old?.at !== at) return;
  const items = old.items.map((c) => (paths.includes(c.path) ? { ...c, kept: on } : c));
  await ctx.globalState.update(CARRY, { ...carried, [project.toLowerCase()]: { at, items } });
}
