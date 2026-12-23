import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

// Uncommitted changes of the project, read from the built-in Git extension. The agent cannot
// commit (.git is read-only in the sandbox), so its work is always in this list.

/** The part of the vscode.git API (version 1) used here. */
interface GitChange { uri: vscode.Uri; originalUri: vscode.Uri; renameUri?: vscode.Uri; status: number }
interface GitRepository {
  rootUri: vscode.Uri;
  state: {
    indexChanges: GitChange[]; workingTreeChanges: GitChange[]; mergeChanges: GitChange[]; untrackedChanges?: GitChange[];
    onDidChange: vscode.Event<void>;
  };
}
interface GitApi {
  repositories: GitRepository[];
  onDidOpenRepository: vscode.Event<GitRepository>;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
}

// Status values of the Git API.
const ADDED = new Set([1, 4, 7, 9]); // INDEX_ADDED, INDEX_COPIED, UNTRACKED, INTENT_TO_ADD
const RENAMED = new Set([3, 10]); // INDEX_RENAMED, INTENT_TO_RENAME

export interface FileChange {
  kind: 'added' | 'changed' | 'deleted';
  /** Relative to the project, "/" separated. */
  path: string;
  /** A tool on Windows or CI runs code from this file (tests, build, install). */
  runs: boolean;
}

interface Entry extends FileChange { uri: vscode.Uri; original: vscode.Uri }

const RUNS_RE = /(^|\/)(conftest\.py|setup\.py|noxfile\.py|pyproject\.toml|setup\.cfg|tox\.ini|package\.json|makefile|dockerfile|\.pre-commit-config\.yaml|\.gitlab-ci\.yml)$|(^|\/)(\.github\/workflows|\.devcontainer|\.husky)\//i;

let api: GitApi | undefined;

async function gitApi(): Promise<GitApi | undefined> {
  if (api) return api;
  const ext = vscode.extensions.getExtension('vscode.git');
  if (!ext) return undefined;
  try {
    const exports = (ext.isActive ? ext.exports : await ext.activate()) as { getAPI(v: 1): GitApi };
    api = exports.getAPI(1);
  } catch { /* git is disabled or missing */ }
  return api;
}

function sameDir(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

async function entries(project: string): Promise<Entry[] | undefined> {
  // Only a repository whose root is the project: a nested one could belong to the agent.
  const repo = (await gitApi())?.repositories.find((r) => sameDir(r.rootUri.fsPath, project));
  if (!repo) return undefined;
  const byPath = new Map<string, Entry>();
  const st = repo.state;
  const inHead = (u: vscode.Uri): boolean => !st.indexChanges.some((c) => ADDED.has(c.status) && sameDir(c.uri.fsPath, u.fsPath));
  for (const c of [...st.indexChanges, ...st.mergeChanges, ...st.workingTreeChanges, ...(st.untrackedChanges ?? [])]) {
    const uri = RENAMED.has(c.status) && c.renameUri ? c.renameUri : c.uri;
    const rel = path.relative(project, uri.fsPath).replace(/\\/g, '/');
    if (!rel || rel.startsWith('../') || path.isAbsolute(rel)) continue;
    const before = byPath.get(rel);
    const isNew = before ? before.kind === 'added' : ADDED.has(c.status) || !inHead(uri);
    let exists = true;
    try { fs.lstatSync(uri.fsPath); } catch { exists = false; }
    if (isNew && !exists) { byPath.delete(rel); continue; }
    byPath.set(rel, {
      kind: !exists ? 'deleted' : isNew ? 'added' : 'changed',
      path: rel,
      runs: exists && RUNS_RE.test(rel),
      uri,
      original: before ? before.original : RENAMED.has(c.status) ? c.originalUri : uri,
    });
  }
  return [...byPath.values()].sort((a, b) => Number(b.runs) - Number(a.runs) || a.path.localeCompare(b.path));
}

/** Undefined when the project is not the root of a git repository that VS Code has open. */
export async function listChanges(project: string): Promise<FileChange[] | undefined> {
  return (await entries(project))?.map(({ kind, path: p, runs }) => ({ kind, path: p, runs }));
}

/** Opens one change, or all of them in one scrollable diff, against the last commit. */
export async function openChanges(project: string, only?: string): Promise<void> {
  const git = await gitApi();
  const all = (await entries(project)) ?? [];
  const list = only === undefined ? all : all.filter((e) => e.path === only);
  if (!git || !list.length) return;
  // A link could point outside the project; the diff would show its target.
  const isLink = (e: Entry): boolean => { try { return fs.lstatSync(e.uri.fsPath).isSymbolicLink(); } catch { return false; } };
  const shown = list.filter((e) => !isLink(e));
  const skipped = list.length - shown.length;
  if (skipped) void vscode.window.showInformationMessage(`puddibox: ${skipped} link(s) not opened. A link can point outside the project.`);
  if (!shown.length) return;
  const head = (e: Entry): vscode.Uri | undefined => (e.kind === 'added' ? undefined : git.toGitUri(e.original, 'HEAD'));
  if (only !== undefined) {
    const e = shown[0];
    const left = head(e);
    if (!left) await vscode.commands.executeCommand('vscode.open', e.uri);
    else if (e.kind === 'deleted') await vscode.commands.executeCommand('vscode.open', left);
    else await vscode.commands.executeCommand('vscode.diff', left, e.uri, `${e.path} (last commit \u2194 now)`);
    return;
  }
  await vscode.commands.executeCommand('vscode.changes', `Changes: ${path.basename(project)}`,
    shown.map((e) => [e.uri, head(e), e.kind === 'deleted' ? undefined : e.uri]));
}

/** Calls fn (debounced) when any open repository changes. */
export function watchChanges(ctx: vscode.ExtensionContext, fn: () => void): void {
  let timer: NodeJS.Timeout | undefined;
  const fire = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(fn, 500);
  };
  ctx.subscriptions.push({ dispose: () => { if (timer) clearTimeout(timer); } });
  void gitApi().then((g) => {
    if (!g) return;
    const watch = (r: GitRepository): void => { ctx.subscriptions.push(r.state.onDidChange(fire)); };
    g.repositories.forEach(watch);
    ctx.subscriptions.push(g.onDidOpenRepository((r) => { watch(r); fire(); }));
    fire();
  });
}
