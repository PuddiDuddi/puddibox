import { spawn } from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';
import { ChangedPath, changedPaths, gitPath, headCommit, openReview, readDiff } from './gitChanges';
import { Commit, Shown, commit, committedSince, identify, identifyBytes, notShown, snapshot, undoCommit } from './gitCommit';
import { currentProjectPath } from './launcher';
import { Proposal, Remark, checkProposal, readProposal, remarksText, takes } from './proposal';
import { wslcPath } from './wslc';

// The one review of a project: everything that differs from the last commit. A commit ends it. A proposal
// of the agent (ask-commit) only chooses files and fills in the title, and it waits for the answer. It is
// kept, so it can be committed after the session. The page shows the files; notes on single lines can be
// added in the diff of VS Code.

interface Review {
  project: string;
  /** Undefined: the agent proposed nothing. */
  proposal?: Proposal;
  /** What the user chose per file. Without an entry: what the proposal names, or everything. */
  picked: Map<string, boolean>;
  /** Comments on whole files, from the page. */
  comments: Map<string, string>;
  title?: string;
  /** The last commit when the proposal came, as far as known. Empty: there was none. */
  base?: string;
  /** What a commit would have held when each file was shown. */
  seen?: Shown;
}
/** For the side bar and the page. */
export interface ReviewState {
  /** Of the proposal; empty without one. */
  id: string;
  title: string;
  body: string;
  /** The last commit. Another one makes the shown differences old. */
  head: string;
  /** The user moved it to the low priority items. */
  later: boolean;
  total: number;
  /** The first MAX_FILES files. */
  files: { kind: ChangedPath['kind']; path: string; stamp: string; in: boolean; comment?: string }[];
  /** Files of the commit, also those that are not in the list. */
  chosen: number;
  /** Notes on single lines, made in the diff of VS Code. */
  lineNotes: number;
}

/** Files listed in the page. */
const MAX_FILES = 500;
const KEY = 'puddibox.commit:';
/** The `base` of the kept proposal. */
const BASE = 'puddibox.commitBase:';
const LATER = 'puddibox.later:';
const TOOLS = '/usr/local/bin/tools-ctl';
let ctx: vscode.ExtensionContext;
let changed: () => void = () => {};
let review: Review | undefined;
/** The running session that asked, for the answer. */
let agent: { project: string; container: string } | undefined;
let controller: vscode.CommentController | undefined;
const threads = new Set<vscode.CommentThread>();
let busy = false;

const stored = (project: string): string => KEY + project.toLowerCase();

function clearNotes(): void {
  for (const t of threads) t.dispose();
  threads.clear();
}

function show(next: Review | undefined): void {
  if (review?.proposal?.id !== next?.proposal?.id || review?.project !== next?.project) clearNotes();
  review = next;
  void vscode.commands.executeCommand('setContext', 'puddibox.review', !!next?.proposal);
  if (!next) {
    controller?.dispose();
    controller = undefined;
  } else if (next.proposal) noteLines();
}

/** Lets the user add notes to lines in the diff of VS Code. */
function noteLines(): void {
  if (controller) return;
  controller = vscode.comments.createCommentController('puddibox.review', 'puddibox review');
  controller.options = { prompt: 'Note for the agent', placeHolder: 'What should the agent change here?' };
  controller.commentingRangeProvider = {
    provideCommentingRanges: (doc) => {
      const rel = review && relOf(review.project, doc.uri);
      return rel && review && inReview(review, rel) ? [new vscode.Range(0, 0, Math.max(0, doc.lineCount - 1), 0)] : [];
    },
  };
}

function relOf(project: string, uri: vscode.Uri): string | undefined {
  if (uri.scheme !== 'file') return undefined;
  const rel = path.relative(project, uri.fsPath).replace(/\\/g, '/');
  return !rel || rel.startsWith('../') || path.isAbsolute(rel) ? undefined : rel;
}

const inReview = (r: Review, file: string): boolean => r.picked.get(file) ?? (!r.proposal || takes(r.proposal, file));

const fresh = (project: string, proposal?: Proposal): Review => ({ project, proposal, picked: new Map(), comments: new Map() });

/** The review of the open project; reads a kept proposal after a reload or a change of the folder. */
function current(): Review | undefined {
  const project = currentProjectPath();
  if (!project) return undefined;
  // For another folder of this window the notes start anew only when it is used.
  if (review?.project !== project) {
    const next = fresh(project, checkProposal(ctx.globalState.get(stored(project))));
    const kept = ctx.globalState.get<{ id: string; head: string }>(BASE + project.toLowerCase());
    if (next.proposal && kept?.id === next.proposal.id) next.base = kept.head;
    show(next);
  }
  return review;
}

async function drop(r: Review): Promise<void> {
  if (r.proposal) {
    await ctx.globalState.update(stored(r.project), undefined);
    await ctx.globalState.update(BASE + r.project.toLowerCase(), undefined);
  }
  if (review === r) show(undefined);
}
async function finish(r: Review): Promise<void> {
  await drop(r);
  changed();
}

async function setBase(r: Review, head: string): Promise<void> {
  r.base = head;
  await ctx.globalState.update(BASE + r.project.toLowerCase(), { id: r.proposal?.id, head });
}

/** Ends a proposal that the user committed elsewhere, for example in Source Control. True when it did. */
async function committedElsewhere(r: Review, left: number): Promise<boolean> {
  const p = r.proposal;
  const head = p && !busy ? await headCommit(r.project) : undefined;
  if (!p || head === undefined || review !== r || r.base === head) return false;
  if (r.base === undefined) {
    await setBase(r, head);
    return false;
  }
  if (left || !head || notes(r).length) return false;
  try {
    const files = await committedSince(await need(), r.project, r.base, head);
    if (busy || review !== r) return false;
    if (!files.some((f) => takes(p, f))) {
      // Another branch, for example. Only commits after this one count.
      await setBase(r, head);
      return false;
    }
  } catch {
    return false;
  }
  void answer(r, 'committed', `${head.slice(0, 8)} (by hand)`);
  await drop(r);
  return true;
}

/** From the poll of the running session: the output of "tools-ctl status". */
export function sessionProposal(project: string, container: string, status: string): void {
  agent = { project, container };
  const p = readProposal(status);
  if (!p || project !== currentProjectPath() || current()?.proposal?.id === p.id || answered.has(p.id)) return;
  void ctx.globalState.update(stored(project), p);
  show(fresh(project, p));
  changed();
  void vscode.window.showInformationMessage(`The agent proposes a commit: ${p.title}`, 'Review').then((pick) => {
    if (pick && review?.proposal?.id === p.id) void vscode.commands.executeCommand('puddibox.images', { item: 'review' });
  });
}

/** Answered here; the container may still show the question for a moment, or miss the answer. */
const answered = new Set<string>();

/** Tells the waiting ask-commit. False when that session is gone. */
function answer(r: Review, kind: 'committed' | 'changes' | 'refused', text: string): Promise<boolean> {
  if (!r.proposal) return Promise.resolve(false);
  answered.add(r.proposal.id);
  if (!agent || agent.project !== r.project) return Promise.resolve(false);
  const args = ['exec', '-i', '-u', '0', agent.container, TOOLS, 'answer', r.proposal.id, kind];
  return new Promise((resolve) => {
    const child = spawn(wslcPath(), args, { shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    const timer = setTimeout(() => child.kill(), 15000);
    child.stdin.on('error', () => {});
    child.on('error', () => { clearTimeout(timer); resolve(false); });
    child.on('close', (code) => { clearTimeout(timer); resolve(code === 0); });
    child.stdin.end(text);
  });
}

async function filesOf(r: Review): Promise<{ mine: ChangedPath[]; all: ChangedPath[] }> {
  const all = (await changedPaths(r.project)) ?? [];
  return { all, mine: all.filter((c) => inReview(r, c.path)) };
}
/** With the old names, so that a rename is one commit. */
const gitPaths = (files: ChangedPath[]): string[] => [...new Set(files.flatMap((f) => (f.from ? [f.path, f.from] : [f.path])))];

/** `since`: the last session; "Later" holds until the next one ends. Undefined without changes. */
export async function reviewState(project: string, since = ''): Promise<ReviewState | undefined> {
  const r = current();
  if (!r || r.project !== project) return undefined;
  const { mine, all } = await filesOf(r);
  if (await committedElsewhere(r, mine.length)) return reviewState(project, since);
  if (!all.length && !r.proposal) return undefined;
  return {
    id: r.proposal?.id ?? '', title: r.title ?? r.proposal?.title ?? '', body: r.proposal?.body ?? '',
    head: (await headCommit(project)) ?? '',
    later: !r.proposal && ctx.globalState.get(LATER + project.toLowerCase()) === `at ${since}`,
    total: all.length,
    files: all.slice(0, MAX_FILES).map((f) => ({ kind: f.kind, path: f.path, stamp: f.stamp, in: inReview(r, f.path), comment: r.comments.get(f.path) })),
    chosen: mine.length,
    lineNotes: lineNotes(r).length,
  };
}

/** Moves changes without a proposal to the low priority items. */
export async function reviewLater(since = ''): Promise<void> {
  const r = current();
  if (!r || r.proposal) return;
  await ctx.globalState.update(LATER + r.project.toLowerCase(), `at ${since}`);
  changed();
}

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, MAX_FILES) : []);

/**
 * The page is about to show these files. Noted is what was shown: each file is read once, and the bytes of its
 * differences are the ones that count. `rest`: folded files, of which the page shows only the name and says so.
 */
export async function loadReview(arg: unknown, reply: (m: object) => void): Promise<void> {
  const r = current();
  const a = arg as { id?: unknown; show?: unknown; rest?: unknown } | undefined;
  if (!r || !a || a.id !== (r.proposal?.id ?? '')) return;
  const all = (await changedPaths(r.project)) ?? [];
  const pick = (v: unknown): ChangedPath[] => { const n = new Set(names(v)); return all.filter((f) => n.has(f.path)); };
  const shown = pick(a.show), rest = pick(a.rest);
  const paths = gitPaths([...shown, ...rest]);
  let now: Shown | undefined;
  try {
    if (paths.length) now = await identify(await need(), r.project, paths);
  } catch { /* the commit says why it is not possible */ }
  const diffs = new Map<string, Awaited<ReturnType<typeof readDiff>>>();
  for (const f of shown) diffs.set(f.path, await readDiff(r.project, f.path));
  if (now) {
    for (const [p, d] of diffs) {
      // Without the text (binary, too large) the page says so, and what was there before counts.
      if (!d) now.files.delete(p);
      else if (d.deleted) now.files.set(p, 'deleted');
      else if (d.data) now.files.delete(p);
    }
    try {
      const bytes = new Map([...diffs].flatMap(([p, d]) => (d?.data ? [[p, d.data] as const] : [])));
      for (const [p, v] of await identifyBytes(await need(), r.project, bytes)) now.files.set(p, v);
    } catch { /* not in the list, so the commit asks */ }
    if (!r.seen || r.seen.head !== now.head) r.seen = { head: now.head, files: new Map() };
    for (const p of paths) {
      const v = now.files.get(p);
      if (v === undefined) r.seen.files.delete(p);
      else r.seen.files.set(p, v);
    }
  }
  for (const f of shown) {
    reply({ type: 'diff', id: a.id, path: f.path, stamp: f.stamp, diff: diffs.get(f.path)?.diff ?? { status: 'missing', note: 'This file has no changes any more.', lines: [], more: 0 } });
  }
  reply({ type: 'loaded', id: a.id, asked: names(a.show) });
}

/** A click in the page: which files are in the commit, and comments for the agent. */
export async function editReview(kind: unknown, arg: unknown): Promise<void> {
  const r = current();
  const a = arg as { id?: unknown; path?: unknown; text?: unknown } | undefined;
  if (!r || !a || a.id !== (r.proposal?.id ?? '') || typeof a.path !== 'string') return;
  const file = a.path;
  if (!(await changedPaths(r.project))?.some((f) => f.path === file)) return;
  if (kind === 'putIn' || kind === 'leaveOut') r.picked.set(file, kind === 'putIn');
  if (kind === 'leaveOut' || kind === 'uncomment') r.comments.delete(file);
  if (kind === 'comment' && typeof a.text === 'string' && a.text.trim()) r.comments.set(file, a.text.trim().slice(0, 4000));
  changed();
}

async function need(): Promise<string> {
  const git = await gitPath();
  if (!git) throw Error('Git is not available in VS Code.');
  return git;
}

const EMPTY = 'No file with changes is in this commit.';

async function open(r: Review): Promise<void> {
  const { mine } = await filesOf(r);
  if (!mine.length) throw Error(EMPTY);
  noteLines();
  // VS Code reads the files itself. Only what is the same before and after counts as shown.
  const git = await need(), paths = gitPaths(mine);
  const before = await identify(git, r.project, paths);
  await openReview(r.project, mine.map((f) => f.path), `Review: ${r.title || r.proposal?.title || path.basename(r.project)}`);
  const after = await identify(git, r.project, paths);
  r.seen = { head: before.head, files: new Map([...before.files].filter(([p, v]) => after.files.get(p) === v)) };
  changed();
}

const some = (list: string[]): string => list.slice(0, 8).join('\n') + (list.length > 8 ? `\nand ${list.length - 8} more` : '');

async function accept(r: Review): Promise<void> {
  const git = await need();
  const { mine } = await filesOf(r);
  if (!mine.length) throw Error(EMPTY);
  const title = (r.title ?? r.proposal?.title ?? '').trim();
  if (!title) throw Error('The commit needs a title.');
  const open = new Set(mine.map((f) => path.join(r.project, f.path).toLowerCase()));
  if (vscode.workspace.textDocuments.some((d) => d.isDirty && d.uri.scheme === 'file' && open.has(d.uri.fsPath.toLowerCase()))) {
    throw Error('A file of this commit has unsaved changes in an editor. Save it first.');
  }
  const paths = gitPaths(mine);
  const now = await snapshot(git, r.project, paths);
  const other = notShown(r.seen, now);
  if (other.length) {
    const pick = await vscode.window.showWarningMessage(
      r.seen ? 'These files changed after they were shown, or were not shown.' : `Commit ${mine.length} file(s) without a review?`,
      { modal: true, detail: some(other) }, 'Review', 'Commit anyway');
    if (pick === 'Review') {
      r.seen = undefined;
      return void vscode.commands.executeCommand('puddibox.images', { item: 'review', reload: true });
    }
    if (pick !== 'Commit anyway') return;
  }
  const open_ = notes(r).length;
  if (open_) {
    const pick = await vscode.window.showWarningMessage(`${open_} comment(s) were not sent to the agent.`,
      { modal: true, detail: 'A commit drops them.' }, 'Commit and drop comments');
    if (!pick) return;
  }
  if (review !== r) throw Error('The agent replaced this proposal meanwhile. Nothing was committed.');
  const done = await commit(git, r.project, paths, r.proposal?.body ? `${title}\n\n${r.proposal.body}` : title, now);
  const short = done.id.slice(0, 8);
  await answer(r, 'committed', `${short} ${title}`);
  await finish(r);
  void vscode.window.showInformationMessage(`Committed ${short}: ${title}`, 'Undo commit').then((pick) => (pick ? undo(git, r, done) : undefined));
}

/** The review comes back. The agent was answered already and is not asked again. */
async function restore(r: Review): Promise<void> {
  if (r.proposal) await ctx.globalState.update(stored(r.project), r.proposal);
  r.seen = undefined;
  // The Git extension can still report the commit that was undone.
  r.base = undefined;
  if (currentProjectPath() === r.project && !review?.proposal) show(r);
  changed();
}

async function undo(git: string, r: Review, done: Commit): Promise<void> {
  try {
    await undoCommit(git, r.project, done);
    await restore(r);
  } catch {
    void vscode.window.showErrorMessage('puddibox: the commit was not undone. It is no longer the last one.');
  }
}

const notes = (r: Review): Remark[] => [...[...r.comments].map(([p, text]) => ({ path: p, code: '', text })), ...lineNotes(r)];

function lineNotes(r: Review): Remark[] {
  const out: Remark[] = [];
  for (const t of threads) {
    const rel = relOf(r.project, t.uri);
    if (!rel) continue;
    const line = t.range?.start.line ?? 0;
    const end = t.range?.end.line ?? line;
    let code = '';
    try {
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === t.uri.toString());
      code = doc && line < doc.lineCount ? doc.lineAt(line).text : '';
    } catch { /* the line is gone */ }
    for (const c of t.comments) out.push({ path: rel, line: line + 1, code: end > line ? `${code} (to line ${end + 1})` : code, text: typeof c.body === 'string' ? c.body : c.body.value });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path) || (a.line ?? 0) - (b.line ?? 0));
}

/** `ask`: also a general remark, from the command in the diff of VS Code. */
async function sendNotes(r: Review, ask: boolean): Promise<void> {
  const list = notes(r);
  const general = !ask && list.length ? '' : await vscode.window.showInputBox({
    title: list.length ? `Send ${list.length} note(s) to the agent` : 'Ask the agent for changes',
    prompt: list.length ? 'A general remark, or leave it empty' : 'What should the agent change?',
    ignoreFocusOut: true,
  });
  if (general === undefined || (!general.trim() && !list.length)) return;
  if (review !== r) throw Error('The agent replaced this proposal meanwhile. Nothing was sent.');
  const text = remarksText(general, list);
  if (await answer(r, 'changes', text)) {
    void vscode.window.showInformationMessage('Comments sent. If the agent no longer waits, tell it: run ask-commit --wait');
  } else {
    await vscode.env.clipboard.writeText(text);
    void vscode.window.showInformationMessage(r.proposal
      ? 'The session of this proposal does not run any more. The comments are in the clipboard; paste them into the next one.'
      : 'The comments are in the clipboard. Paste them into a session.');
  }
  await finish(r);
}

export type ReviewAction = 'reviewOpen' | 'reviewCommit' | 'reviewNotes' | 'reviewDismiss';
export const REVIEW_ACTIONS: readonly string[] = ['reviewOpen', 'reviewCommit', 'reviewNotes', 'reviewDismiss'];

/** `from`: what the page showed: the proposal (empty without one) and the title. Undefined for a command. */
export async function act(action: ReviewAction, from?: { id?: unknown; title?: unknown }): Promise<void> {
  const r = current();
  if (!r || busy || (from && from.id !== (r.proposal?.id ?? ''))) return;
  busy = true;
  try {
    if (typeof from?.title === 'string') r.title = from.title.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (action === 'reviewOpen') await open(r);
    else if (action === 'reviewCommit') await accept(r);
    else if (action === 'reviewNotes') await sendNotes(r, !from);
    else if (r.proposal) {
      await answer(r, 'refused', '');
      await finish(r);
      void vscode.window.showInformationMessage('Proposal dismissed. No file was changed.', 'Undo').then((pick) => (pick ? restore(r) : undefined));
    }
  } catch (e) {
    void vscode.window.showErrorMessage(`puddibox: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    busy = false;
  }
}

export function registerReview(context: vscode.ExtensionContext, onChange: () => void): void {
  ctx = context;
  changed = onChange;
  const reg = (id: string, fn: (...a: never[]) => unknown): vscode.Disposable => vscode.commands.registerCommand(id, fn);
  context.subscriptions.push(
    reg('puddibox.review.open', () => act('reviewOpen')),
    reg('puddibox.review.commit', () => act('reviewCommit')),
    reg('puddibox.review.notes', () => act('reviewNotes')),
    reg('puddibox.review.addNote', (reply: vscode.CommentReply) => {
      if (!reply.text.trim()) return;
      reply.thread.comments = [...reply.thread.comments, { author: { name: 'You' }, body: reply.text, mode: vscode.CommentMode.Preview }];
      reply.thread.label = 'Note for the agent';
      reply.thread.contextValue = 'puddibox';
      threads.add(reply.thread);
      changed();
    }),
    reg('puddibox.review.deleteNote', (thread: vscode.CommentThread) => {
      threads.delete(thread);
      thread.dispose();
      changed();
    }),
    { dispose: () => { clearNotes(); controller?.dispose(); controller = undefined; } },
  );
}
