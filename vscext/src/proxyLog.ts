import { DOMAIN_RE } from './domains';

// The access log of the egress proxy (squid, native format; newer images add the bytes sent). The agent chooses the host names in it,
// so only lines of exactly this shape count, and only names that the allowlist itself would accept.

const LINE = /^(\d{1,10})\.\d{3}\s+\d+\s+\S+\s+([A-Z_]+)\/\d{3}\s+\d+\s+(?:CONNECT\s+([^\s/]+):443|[A-Z]+\s+http:\/\/([^\s/:@]+)(?::80)?\/\S*)\s+\S+\s+\S+\s+\S+(?:\s+(\d{1,15}))?\s*$/;
const MAX_NAMES = 300;
/** How far back the graphs go. */
export const GRAPH_MINUTES = 60;
/** Count per minute; the minutes are counted since 1970, so the same log always gives the same value. */
export type Minutes = [number, number][];

export function addMinute(list: Map<number, number>, minute: number, n: number): void {
  list.set(minute, (list.get(minute) ?? 0) + n);
}
/** The last hour before `now` (ms), oldest first. */
export function lastHour(list: Map<number, number>, now: number): Minutes {
  const end = Math.floor(now / 60000);
  return [...list].filter(([m]) => m > end - GRAPH_MINUTES && m <= end).sort((a, b) => a[0] - b[0]);
}

export interface ProxyLog {
  /** Denied HTTPS connections per host. */
  denied: Map<string, number>;
  allowed: Map<string, number>;
  /** Connections per minute of each host, allowed and denied. */
  flow: Map<string, Map<number, number>>;
  /** Bytes that the sandbox sent to each allowed host, per minute in which the connection ended. Empty with an older image. */
  sent: Map<string, Map<number, number>>;
}

export function parseProxyLog(text: string): ProxyLog {
  const log: ProxyLog = { denied: new Map(), allowed: new Map(), flow: new Map(), sent: new Map() };
  for (const line of text.split('\n')) {
    const m = LINE.exec(line);
    if (!m) continue;
    const denied = m[2].includes('DENIED');
    // Plain HTTP gets out only while all public sites are open. Denied, it says nothing about the allowlist.
    if (denied && !m[3]) continue;
    const host = (m[3] ?? m[4]).toLowerCase();
    // A leading dot would mean "every subdomain": never take that from the log.
    if (host.startsWith('.') || !DOMAIN_RE.test(host)) continue;
    const map = denied ? log.denied : log.allowed;
    const n = map.get(host);
    if (n === undefined && map.size >= MAX_NAMES) continue;
    map.set(host, (n ?? 0) + 1);
    let flow = log.flow.get(host);
    if (!flow) log.flow.set(host, (flow = new Map()));
    const minute = Math.floor(Number(m[1]) / 60);
    addMinute(flow, minute, 1);
    if (denied || m[5] === undefined) continue;
    let sent = log.sent.get(host);
    if (!sent) log.sent.set(host, (sent = new Map()));
    addMinute(sent, minute, Number(m[5]));
  }
  return log;
}
