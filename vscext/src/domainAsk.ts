import * as vscode from 'vscode';
import { getExtraDomains, saveDomains } from './allowlist';
import { DOMAIN_RE, covers } from './domains';
import { isApiDomain } from './launcher';
import { sessionDomains, setSessionDomains } from './sessionDomains';
import { SessionInfo } from './types';

// "ask-domain" of the agent: the user opens the named hosts for this session or for the project.

export interface DomainQuestion { id: string; domains: string[]; reason: string; expires: number }

/** The open question in the output of "tools-ctl status". All of it is text from the agent. */
export function domainQuestion(raw: string): DomainQuestion | undefined {
  let q: Record<string, unknown> | undefined;
  try { q = JSON.parse(raw)?.domain; } catch { return undefined; }
  if (!q || q.state !== 'waiting' || typeof q.id !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(q.id)) return undefined;
  const { domains, reason, expiresAt } = q;
  if (!Array.isArray(domains) || !domains.length || domains.length > 10) return undefined;
  // Never a ".suffix": it can cover the sites of strangers, so the user writes those.
  if (!domains.every((d) => typeof d === 'string' && !d.startsWith('.') && DOMAIN_RE.test(d) && !isApiDomain(d))) return undefined;
  const expires = typeof expiresAt === 'string' ? Date.parse(expiresAt) : NaN;
  if (typeof reason !== 'string' || reason.length > 200 || !(expires > Date.now())) return undefined;
  return { id: q.id, domains: [...new Set(domains as string[])], reason, expires };
}

/** Whether the session reaches all of them already. */
export function alreadyOpen(ctx: vscode.ExtensionContext, project: string, s: SessionInfo, domains: string[]): boolean {
  const open = [...getExtraDomains(ctx, project, s.id), ...sessionDomains(s)];
  return domains.every((d) => covers(open, d));
}

/** Opens the domains. Returns an error text, or undefined when done. */
export async function openDomains(ctx: vscode.ExtensionContext, project: string, s: SessionInfo, domains: string[], always: boolean): Promise<string | undefined> {
  const apply = (): Thenable<{ ok: boolean; text: string } | undefined> => vscode.commands.executeCommand('puddibox.applyAllowlist', s.id);
  try {
    const before = getExtraDomains(ctx, project, s.id);
    const kept = sessionDomains(s);
    if (always) {
      const fresh = domains.filter((d) => !covers(before, d));
      if (fresh.length) saveDomains(ctx, project, s.id, before, [...before, ...fresh]);
    } else await setSessionDomains(s, [...kept, ...domains]);
    const r = await apply();
    if (r?.ok) return undefined;
    if (!always) await setSessionDomains(s, kept);
    return r?.text ?? 'The allowlist could not be applied.';
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
