import { isApiDomain } from './launcher';
import { sessionDomains } from './sessionDomains';
import { SessionInfo } from './types';
import { runWslc } from './wslc';

/** Drops entries that a ".suffix" entry already covers; squid does not accept both. */
export function reduceDomains(domains: string[]): string[] {
  const all = [...new Set(domains)];
  return all.filter((d) => !all.some((s) => s !== d && s.startsWith('.') && `.${d.replace(/^\./, '')}`.endsWith(s)));
}

// Runs in the egress proxy as its own user. The new list is tested on a copy of the config
// first: squid would exit on a bad one, and the session would lose its network.
const APPLY = `set -eu
list=/run/squid/allowed_domains.txt
[ $# -gt 0 ] || set -- allowlist.invalid
printf '%s\\n' "$@" > $list.new
sed "s#$list#$list.new#" /etc/squid/squid.conf > /run/squid/test.conf
squid -k parse -f /run/squid/test.conf >/dev/null 2>&1 || { echo "squid refused the list" >&2; exit 1; }
cat $list.new > $list
kill -HUP "$(pidof squid)"
sleep 1
pidof squid >/dev/null || { echo "the proxy stopped" >&2; exit 1; }`;

/** Replaces the allowlist of a running session: the list of the project, and what was opened for this session only. Returns an error text, or undefined when done. */
export async function applyLive(s: SessionInfo, project: string[]): Promise<string | undefined> {
  if (!s.egressContainer) return 'the session has no egress proxy';
  const extra = [...project, ...sessionDomains(s)];
  const api = extra.find(isApiDomain);
  if (api) return `${api} would open the API of an agent; remove it from the list`;
  const r = await runWslc(['exec', s.egressContainer, 'sh', '-c', APPLY, 'sh', ...reduceDomains(extra)], { timeoutMs: 20000 });
  return r.code === 0 ? undefined : (r.stderr || r.stdout).trim().slice(0, 300) || 'wslc exec failed';
}
