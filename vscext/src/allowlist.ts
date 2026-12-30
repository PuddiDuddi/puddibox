import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { dataDir } from './home';
import { DOMAIN_RE } from './domains';

// Extra egress domains per project: %USERPROFILE%\puddibox\allowlist\<id>.txt, one per line.
// Outside the project, so the agent cannot write it. The launcher gets them as -AllowDomain.
const DIR = path.join(dataDir, 'allowlist');
// Up to 0.4.1 the list was in globalState; it is read until the file exists.
const OLD_KEY = 'puddibox.allowlist';

const listeners = new Set<() => void>();
/** Fires after the page or a dock button saved a list. */
export function onDomainsSaved(fn: () => void): { dispose(): void } {
  listeners.add(fn);
  return { dispose: () => void listeners.delete(fn) };
}

interface Line { text: string; line: number; start: number; ok: boolean }

/** Domains in the text; "#" starts a comment, commas and spaces also separate. */
function parse(text: string): Line[] {
  const out: Line[] = [];
  text.split(/\r?\n/).forEach((raw, line) => {
    for (const m of raw.replace(/#.*$/, '').matchAll(/[^\s,]+/g)) {
      const t = m[0].toLowerCase();
      out.push({ text: t, line, start: m.index ?? 0, ok: DOMAIN_RE.test(t) });
    }
  });
  return out;
}

function fileFor(id: string): string | undefined {
  // The id comes from the launcher; it must stay a plain file name.
  return /^[a-z0-9][a-z0-9_.-]{0,60}$/.test(id) && !id.includes('..') ? path.join(DIR, `${id}.txt`) : undefined;
}

export function getExtraDomains(ctx: vscode.ExtensionContext, projectPath: string, id: string): string[] {
  const file = fileFor(id);
  if (file) {
    try {
      return [...new Set(parse(fs.readFileSync(file, 'utf8')).filter((d) => d.ok).map((d) => d.text))];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return [];
    }
  }
  const all = ctx.globalState.get<Record<string, string[]>>(OLD_KEY, {});
  return (all[projectPath.toLowerCase()] ?? []).filter((d) => DOMAIN_RE.test(d));
}

const header = (projectPath: string): string[] => [
  `# Extra domains for ${projectPath}`,
  '# One per line. "example.com" is that host only, ".example.com" also every subdomain.',
  '# Each domain is a new way for data to leave the sandbox. Applies on save, also to a running session.',
  '',
];

/** The text with exactly these domains. Comments, order and entries that are not domains stay. */
export function mergeDomains(text: string, domains: string[]): string {
  const left = new Set(domains);
  const out: string[] = [];
  for (const raw of text.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n')) {
    const at = raw.indexOf('#');
    const body = at < 0 ? raw : raw.slice(0, at);
    const all = body.match(/[^\s,]+/g) ?? [];
    const keep = all.filter((t) => {
      const d = t.toLowerCase();
      return !DOMAIN_RE.test(d) || left.delete(d);
    });
    if (keep.length === all.length) out.push(raw);
    else if (keep.length || at >= 0) out.push([keep.join(' '), at < 0 ? '' : raw.slice(at)].filter(Boolean).join('  '));
  }
  return [...out, ...left, ''].join('\n');
}

/** Writes the list. `before` is what the user saw; a file that changed meanwhile is not overwritten. */
export function saveDomains(ctx: vscode.ExtensionContext, projectPath: string, id: string, before: string[], domains: string[]): void {
  const file = fileFor(id);
  if (!file) throw Error('Unknown project id.');
  if (domains.length > 500 || domains.some((d) => !DOMAIN_RE.test(d))) throw Error('Not a domain. Write a host name such as example.com.');
  if (vscode.workspace.textDocuments.some((d) => d.isDirty && d.uri.fsPath.toLowerCase() === file.toLowerCase())) {
    throw Error('The list is open in an editor with unsaved changes. Save or close it first.');
  }
  if (JSON.stringify(getExtraDomains(ctx, projectPath, id)) !== JSON.stringify(before)) {
    throw Error('The file changed in the meantime. It was loaded again with your changes; check the list and save it.');
  }
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : header(projectPath).join('\n');
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, mergeDomains(text, domains));
  fs.renameSync(tmp, file);
  for (const fn of listeners) fn();
}

/** Opens the list in an editor. The first time it creates the file with the domains set so far. */
export async function openAllowlist(ctx: vscode.ExtensionContext, projectPath: string, id: string): Promise<void> {
  const file = fileFor(id);
  if (!file) return;
  if (!fs.existsSync(file)) {
    const text = [
      ...header(projectPath),
      ...getExtraDomains(ctx, projectPath, id),
      '',
    ].join('\n');
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(file, text, { flag: 'wx' });
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const ed = await vscode.window.showTextDocument(doc, { preview: false });
  const end = doc.lineAt(doc.lineCount - 1).range.end;
  ed.selection = new vscode.Selection(end, end);
}

/** Marks invalid lines while the file is edited; calls onSaved after each save. */
export function registerAllowlist(ctx: vscode.ExtensionContext, onSaved: (id: string) => void): void {
  const diag = vscode.languages.createDiagnosticCollection('puddibox');
  const mine = (d: vscode.TextDocument): boolean => path.dirname(d.uri.fsPath).toLowerCase() === DIR.toLowerCase();
  const check = (d: vscode.TextDocument): void => {
    if (!mine(d)) return;
    diag.set(d.uri, parse(d.getText()).filter((x) => !x.ok).map((x) => new vscode.Diagnostic(
      new vscode.Range(x.line, x.start, x.line, x.start + x.text.length),
      'Not a domain; this entry is ignored. Write a host name without https://, port or path.',
      vscode.DiagnosticSeverity.Error)));
  };
  ctx.subscriptions.push(
    diag,
    vscode.workspace.onDidOpenTextDocument(check),
    vscode.workspace.onDidChangeTextDocument((e) => check(e.document)),
    vscode.workspace.onDidCloseTextDocument((d) => diag.delete(d.uri)),
    vscode.workspace.onDidSaveTextDocument((d) => { if (mine(d)) onSaved(path.basename(d.uri.fsPath, '.txt')); }),
  );
}
