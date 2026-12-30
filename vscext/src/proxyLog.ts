import { DOMAIN_RE } from './domains';

// The access log of the egress proxy (squid, native format). The agent chooses the host names in it,
// so only lines of exactly this shape count, and only names that the allowlist itself would accept.

const LINE = /^\d+\.\d{3}\s+\d+\s+\S+\s+([A-Z_]+)\/\d{3}\s+\d+\s+CONNECT\s+([^\s/]+):443\s+\S+\s+\S+\s+\S+\s*$/;
const MAX_NAMES = 300;

export interface ProxyLog {
  /** Denied HTTPS connections per host. */
  denied: Map<string, number>;
  allowed: Map<string, number>;
}

export function parseProxyLog(text: string): ProxyLog {
  const log: ProxyLog = { denied: new Map(), allowed: new Map() };
  for (const line of text.split('\n')) {
    const m = LINE.exec(line);
    if (!m) continue;
    const host = m[2].toLowerCase();
    // A leading dot would mean "every subdomain": never take that from the log.
    if (host.startsWith('.') || !DOMAIN_RE.test(host)) continue;
    const map = m[1].includes('DENIED') ? log.denied : log.allowed;
    const n = map.get(host);
    if (n === undefined && map.size >= MAX_NAMES) continue;
    map.set(host, (n ?? 0) + 1);
  }
  return log;
}
