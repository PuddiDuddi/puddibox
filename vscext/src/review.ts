import { spawn } from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';
import { ChangedPath, changedPaths, gitPath, openReview } from './gitChanges';
import { Commit, Snapshot, commit, differences, snapshot, undoCommit } from './gitCommit';
import { currentProjectPath } from './launcher';
import { Proposal, Remark, checkProposal, readProposal, remarksText, takes } from './proposal';
import { wslcPath } from './wslc';

// The review of a commit that the agent proposed (ask-commit): a diff of its files in VS Code, notes
// on lines, then Commit or "Send notes". The proposal is kept, so it can be committed after the session.

interface Review {
  project: string;
  proposal: Proposal;
  /** Chosen by the user; undefined: what the agent named. */
  picked?: string[];
  title?: string;
  /** The files as they were when the diff was opened. */
  seen?: Snapshot;
}
export interface ReviewState { id: string; title: string; body: string; files: number; left: number; notes: number; opened: boolean }

const KEY = 'puddibox.commit:';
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
  if (review?.proposal.id !== next?.proposal.id || review?.project !== next?.project) clearNotes();
  review = next;
  void vscode.commands.executeCommand('setContext', 'puddibox.review', !!next);
  if (next && !controller) {
    controller = vscode.comments.createCommentController('puddibox.review', 'puddibox review');
    controller.options = { prompt: 'Note for the agent', placeHolder: 'What should the agent change here?' };
    controller.commentingRangeProvider = {
      provideCommentingRanges: (doc) => {
        const rel = review && relOf(review.project, doc.uri);
        return rel && review && inReview(review, rel) ? [new vscode.Range(0, 0, Math.max(0, doc.lineCount - 1), 0)] : [];
      },
    };
  } else if (!next) {
    controller?.dispose();
    controller = undefined;
  }
}

function relOf(project: string, uri: vscode.Uri): string | undefined {
  if (uri.scheme !== 'file') return undefined;
  const rel = path.relative(project, uri.fsPath).replace(/\\/g, '/');
  return !rel || rel.startsWith('../') || path.isAbsolute(rel) ? undefined : rel;
}

const inReview = (r: Review, file: string): boolean => (r.picked ? r.picked.includes(file) : takes(r.proposal, file));

/** The review of the open project; reads the kept one after a reload or a change of the folder. */
function current(): Review | undefined {
  const project = currentProjectPath();
  if (!project) return undefined;
  if (review?.project !== project) {
    const kept = checkProposal(ctx.globalState.get(stored(project)));
    // Without one, the notes for another folder of this window stay.
    if (!kept) return undefined;
    show({ project, proposal: kept });
  }
  return review;
}

async function finish(r: Review): Promise<void> {
  await ctx.globalState.update(stored(r.project), undefined);
  if (review === r) show(undefined);
  changed();
}

/** From the poll of the running session: the output of "tools-ctl status". */
export function sessionProposal(project: string, container: string, status: string): void {
  agent = { project, container };
  const p = readProposal(status);
  if (!p || project !== currentProjectPath() || current()?.proposal.id === p.id || answered.has(p.id)) return;
  void ctx.globalState.update(stored(project), p);
  show({ project, proposal: p });
  changed();
  void vscode.window.showInformationMessage(`The agent proposes a commit: ${p.title}`, 'Review').then((pick) => {
    if (pick && review?.proposal.id === p.id) void act('reviewOpen');
  });
}

/** Answered here; the container may still show the question for a moment, or miss the answer. */
const answered = new Set<string>();

/** Tells the waiting ask-commit. False when that session is gone. */
function answer(r: Review, kind: 'committed' | 'changes' | 'refused', text: string): Promise<boolean> {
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

/** For the side bar and the page. */
export async function reviewState(project: string): Promise<ReviewState | undefined> {
  const r = current();
  if (!r || r.project !== project) return undefined;
  const { mine, all } = await filesOf(r);
  return {
    id: r.proposal.id, title: r.title ?? r.proposal.title, body: r.proposal.body,
    files: mine.length, left: all.length - mine.length, notes: notes(r).length, opened: !!r.seen,
  };
}

async function need(): Promise<string> {
  const git = await gitPath();
  if (!git) throw Error('Git is not available in VS Code.');
  return git;
}

async function open(r: Review): Promise<void> {
  const { mine } = await filesOf(r);
  if (!mine.length) throw Error('None of the proposed files has changes any more.');
  // First the snapshot: a change after it is noticed at the commit.
  r.seen = await snapshot(await need(), r.project, gitPaths(mine));
  await openReview(r.project, mine.map((f) => f.path), `Review: ${r.title ?? r.proposal.title}`);
  changed();
}

const some = (list: string[]): string => list.slice(0, 8).join('\n') + (list.length > 8 ? `\nand ${list.length - 8} more` : '');

async function accept(r: Review): Promise<void> {
  const git = await need();
  const { mine } = await filesOf(r);
  if (!mine.length) throw Error('None of the proposed files has changes any more.');
  const names = new Set(mine.map((f) => path.join(r.project, f.path).toLowerCase()));
  if (vscode.workspace.textDocuments.some((d) => d.isDirty && d.uri.scheme === 'file' && names.has(d.uri.fsPath.toLowerCase()))) {
    throw Error('A file of this commit has unsaved changes in an editor. Save it first.');
  }
  const paths = gitPaths(mine);
  const now = await snapshot(git, r.project, paths);
  const title = r.title ?? r.proposal.title;
  const other = r.seen && differences(r.seen, now);
  if (!other || other.length) {
    const again = other ? 'Review again' : 'Review';
    const pick = await vscode.window.showWarningMessage(
      other ? 'The files changed after you opened the review.' : `Commit ${mine.length} file(s) without a review?`,
      { modal: true, detail: some(other ?? mine.map((f) => f.path)) }, again, 'Commit anyway');
    if (pick === again) return open(r);
    if (pick !== 'Commit anyway') return;
  }
  const open_ = notes(r).length;
  if (open_) {
    const pick = await vscode.window.showWarningMessage(`${open_} note(s) were not sent to the agent.`,
      { modal: true, detail: 'A commit drops them.' }, 'Commit and drop notes');
    if (!pick) return;
  }
  if (review !== r) throw Error('The agent replaced this proposal meanwhile. Nothing was committed.');
  const done = await commit(git, r.project, paths, r.proposal.body ? `${title}\n\n${r.proposal.body}` : title, now);
  const short = done.id.slice(0, 8);
  await answer(r, 'committed', `${short} ${title}`);
  await finish(r);
  void vscode.window.showInformationMessage(`Committed ${short}: ${title}`, 'Undo commit').then((pick) => (pick ? undo(git, r, done) : undefined));
}

async function undo(git: string, r: Review, done: Commit): Promise<void> {
  try {
    await undoCommit(git, r.project, done);
    // The proposal comes back; the agent was told already and is not asked again.
    await ctx.globalState.update(stored(r.project), r.proposal);
    if (currentProjectPath() === r.project && !review) show(r);
    changed();
  } catch {
    void vscode.window.showErrorMessage('puddibox: the commit was not undone. It is no longer the last one.');
  }
}

function notes(r: Review): Remark[] {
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
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
}

async function sendNotes(r: Review): Promise<void> {
  const list = notes(r);
  const general = await vscode.window.showInputBox({
    title: list.length ? `Send ${list.length} note(s) to the agent` : 'Ask the agent for changes',
    prompt: list.length ? 'A general remark, or leave it empty' : 'What should the agent change?',
    ignoreFocusOut: true,
  });
  if (general === undefined || (!general.trim() && !list.length)) return;
  if (review !== r) throw Error('The agent replaced this proposal meanwhile. Nothing was sent.');
  const text = remarksText(general, list);
  if (await answer(r, 'changes', text)) {
    void vscode.window.showInformationMessage('The agent gets your notes. If it no longer waits, tell it: run ask-commit --wait');
  } else {
    await vscode.env.clipboard.writeText(text);
    void vscode.window.showWarningMessage('The session of this proposal does not run any more. Your notes are in the clipboard; paste them into the next one.');
  }
  await finish(r);
}

async function pickFiles(r: Review): Promise<void> {
  const { all } = await filesOf(r);
  const mark = { added: 'new', changed: 'changed', deleted: 'deleted' };
  const pick = await vscode.window.showQuickPick(
    all.map((f) => ({ label: f.path, description: mark[f.kind] + (f.runs ? ' · runs code' : ''), picked: inReview(r, f.path) })),
    { canPickMany: true, title: 'Files of this commit', ignoreFocusOut: true });
  if (!pick?.length) return;
  r.picked = pick.map((p) => p.label);
  r.seen = undefined; // another set of files is another review
  changed();
}

export type ReviewAction = 'reviewOpen' | 'reviewCommit' | 'reviewNotes' | 'reviewFiles' | 'reviewTitle' | 'reviewDismiss';
export const REVIEW_ACTIONS: readonly string[] = ['reviewOpen', 'reviewCommit', 'reviewNotes', 'reviewFiles', 'reviewTitle', 'reviewDismiss'];

/** `id`: the proposal that the button was drawn for. */
export async function act(action: ReviewAction, id?: string): Promise<void> {
  const r = current();
  if (!r || busy || (id !== undefined && id !== r.proposal.id)) return;
  busy = true;
  try {
    if (action === 'reviewOpen') await open(r);
    else if (action === 'reviewCommit') await accept(r);
    else if (action === 'reviewNotes') await sendNotes(r);
    else if (action === 'reviewFiles') await pickFiles(r);
    else if (action === 'reviewTitle') {
      const t = await vscode.window.showInputBox({ title: 'Title of the commit', value: r.title ?? r.proposal.title, ignoreFocusOut: true });
      if (t?.trim()) r.title = t.trim();
      changed();
    } else {
      const pick = await vscode.window.showWarningMessage('Dismiss this commit?', { modal: true, detail: 'The files stay as they are. The agent is told that you do not want the commit.' }, 'Dismiss');
      if (!pick || review !== r) return;
      await answer(r, 'refused', '');
      await finish(r);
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
