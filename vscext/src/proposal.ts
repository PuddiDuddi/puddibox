// A commit that the agent proposes with ask-commit. All of it is text from the agent.

export interface Proposal {
  id: string;
  title: string;
  body: string;
  /** Files or folders relative to the project; empty means all changes. */
  files: string[];
}

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Control characters, and marks that make text read differently. */
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
const clean = (s: string): string => s.replace(/\r\n?/g, '\n').replace(HIDDEN, '');

export function checkProposal(v: unknown): Proposal | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const { id, title, body, files } = v as Record<string, unknown>;
  if (typeof id !== 'string' || !ID.test(id) || typeof title !== 'string' || typeof body !== 'string' || !Array.isArray(files)) return undefined;
  const t = clean(title).replace(/\s+/g, ' ').trim();
  if (!t || t.length > 200 || body.length > 10000 || files.length > 2000) return undefined;
  if (!files.every((f) => typeof f === 'string' && !!f && f.length <= 1024 && !f.startsWith('/') && !f.split('/').includes('..'))) return undefined;
  return { id, title: t, body: clean(body).trim(), files };
}

/** The open proposal in the output of "tools-ctl status". */
export function readProposal(text: string): Proposal | undefined {
  try {
    const c = JSON.parse(text).commit;
    return c?.state === 'waiting' ? checkProposal(c) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a proposal takes this changed file. */
export const takes = (p: Proposal, file: string): boolean =>
  !p.files.length || p.files.some((f) => f === '.' || f === file || file.startsWith(f.replace(/\/$/, '') + '/'));

/** Without a line: about the whole file. */
export interface Remark { path: string; line?: number; code: string; text: string }

/** The answer that ask-commit prints for the agent. */
export function remarksText(general: string, remarks: readonly Remark[]): string {
  const parts = general.trim() ? [general.trim()] : [];
  for (const r of remarks) parts.push(`${r.path}${r.line === undefined ? '' : `:${r.line}`}\n${r.code.trim() ? `  > ${r.code.trim().slice(0, 200)}\n` : ''}  ${r.text.trim().replace(/\n/g, '\n  ')}`);
  return parts.join('\n\n').slice(0, 60000);
}
