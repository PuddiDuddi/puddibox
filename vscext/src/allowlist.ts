import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

// Extra egress domains per project: %USERPROFILE%\puddibox\allowlist\<id>.txt, one per line.
// Outside the project, so the agent cannot write it. The launcher gets them as -AllowDomain.
const DIR = path.join(os.homedir(), 'puddibox', 'allowlist');
// Up to 0.4.1 the list was in globalState; it is read until the file exists.
const OLD_KEY = 'puddibox.allowlist';

/** Same rule as the egress proxy: a host name or ".suffix", no IP, no port, no scheme. */
export const DOMAIN_RE = /^\.?(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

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

/** Opens the list in an editor. The first time it creates the file with the domains set so far. */
export async function openAllowlist(ctx: vscode.ExtensionContext, projectPath: string, id: string): Promise<void> {
  const file = fileFor(id);
  if (!file) return;
  if (!fs.existsSync(file)) {
    const text = [
      `# Extra domains for ${projectPath}`,
      '# One per line. "example.com" is that host only, ".example.com" also every subdomain.',
      '# Each domain is a new way for data to leave the sandbox. Applies on save, also to a running session.',
      '',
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
