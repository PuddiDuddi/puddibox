import { SessionInfo } from './types';
import { runWslc } from './wslc';

// Same list as $DefaultDomains in claude-box.ps1.
export const DEFAULT_DOMAINS = ['api.anthropic.com', '.claude.ai', '.claude.com', 'pypi.org', 'files.pythonhosted.org'];

/** Token mode keeps the agent away from the Claude API; the launcher refuses these too. */
const API_RE = /^(\.anthropic\.com|\.?api\.anthropic\.com)$/;

/** Drops entries that a ".suffix" entry already covers; squid does not accept both. */
export function reduceDomains(domains: string[]): string[] {
  const all = [...new Set(domains)];
  return all.filter((d) => !all.some((s) => s !== d && s.startsWith('.') && `.${d.replace(/^\./, '')}`.endsWith(s)));
}

// Runs in the egress proxy as its own user. The new list is tested on a copy of the config
// first: squid would exit on a bad one, and the session would lose its network.
const APPLY = `set -eu
list=/run/squid/allowed_domains.txt
printf '%s\\n' "$@" > $list.new
sed "s#$list#$list.new#" /etc/squid/squid.conf > /run/squid/test.conf
squid -k parse -f /run/squid/test.conf >/dev/null 2>&1 || { echo "squid refused the list" >&2; exit 1; }
cat $list.new > $list
kill -HUP "$(pidof squid)"
sleep 1
pidof squid >/dev/null || { echo "the proxy stopped" >&2; exit 1; }`;

/** Replaces the allowlist of a running session. Returns an error text, or undefined when done. */
export async function applyLive(s: SessionInfo, extra: string[]): Promise<string | undefined> {
  if (!s.egressContainer) return 'the session has no egress proxy';
  const token = s.auth === 'token';
  if (token && extra.some((d) => API_RE.test(d))) return 'token mode keeps api.anthropic.com closed; remove it from the list';
  const base = token ? DEFAULT_DOMAINS.filter((d) => d !== 'api.anthropic.com') : DEFAULT_DOMAINS;
  const r = await runWslc(['exec', s.egressContainer, 'sh', '-c', APPLY, 'sh', ...reduceDomains([...base, ...extra])], { timeoutMs: 20000 });
  return r.code === 0 ? undefined : (r.stderr || r.stdout).trim().slice(0, 300) || 'wslc exec failed';
}
