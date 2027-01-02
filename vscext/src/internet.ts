import { apiHosts } from './launcher';
import { applyLive } from './liveAllowlist';
import { SessionInfo } from './types';
import { runWslc } from './wslc';

// Open internet for a running session: the egress proxy lets every public site through, not only
// the allowlist. It lives in the proxy container only, so each new session starts closed.
// The agent still has no route of its own, and the Windows host and the local network stay closed.

const MARK = '# puddibox: open internet';

// Root, because squid cannot write its own config. The new config is tested first: squid would
// exit on a bad one. dst checks the resolved address, so a public name for a private IP is denied.
// private_dst has a name of its own: squid.conf of newer images defines to_private already, that of older ones does not.
const OPEN = `set -eu
cd /etc/squid
[ -f closed.conf ] || cp squid.conf closed.conf
{
  grep -v '^http_access ' closed.conf
  cat <<'EOF'
${MARK}
acl web_ports port 80 443
acl private_dst dst 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/3
acl private_dst dst ::/128 ::1/128 64:ff9b::/96 64:ff9b:1::/48 2001::/32 2002::/16 fc00::/7 fe80::/10 ff00::/8
http_access deny !localnet
http_access deny manager
http_access deny !web_ports
http_access deny CONNECT !SSL_ports
http_access deny ip_literal
http_access allow CONNECT allowed_domains !private_dst
EOF
  # APIs of the agents stay closed, one argument each.
  echo "acl agent_api dstdomain -n $*"
  echo 'http_access deny agent_api'
  echo 'http_access deny private_dst'
  echo 'http_access allow all'
} > open.conf
squid -k parse -f open.conf >/dev/null 2>&1 || { echo "squid refused the config" >&2; exit 1; }
cat open.conf > squid.conf
kill -HUP "$(pidof squid)"
sleep 1
pidof squid >/dev/null || { echo "the proxy stopped" >&2; exit 1; }`;

const CLOSE = 'set -eu; cd /etc/squid; [ ! -f closed.conf ] || cat closed.conf > squid.conf';

// The first process of user claude starts after the entrypoint has verified the closed network.
const VERIFIED = '[ -n "$(find /proc -maxdepth 1 -name "[0-9]*" -user claude 2>/dev/null)" ]';

const known = new Map<string, { at: number; open: boolean | undefined }>();
const TTL_MS = 10_000;

/** Whether the internet is open, read from the proxy itself; undefined when that fails. */
export async function isInternetOpen(s: SessionInfo): Promise<boolean | undefined> {
  if (!s.egressContainer) return undefined;
  const k = known.get(s.egressContainer);
  if (k && Date.now() - k.at < TTL_MS) return k.open;
  const r = await runWslc(['exec', s.egressContainer, 'grep', '-c', `^${MARK}`, '/etc/squid/squid.conf']);
  const n = r.stdout.trim();
  const open = n === '1' ? true : n === '0' ? false : undefined;
  known.set(s.egressContainer, { at: Date.now(), open });
  return open;
}

/** Returns an error text, or undefined when done. `extra`: domains of the project allowlist. */
export async function setInternet(s: SessionInfo, open: boolean, extra: string[]): Promise<string | undefined> {
  const c = s.egressContainer;
  if (!c) return 'the session has no egress proxy';
  try {
    const fail = (r: { stdout: string; stderr: string }): string => (r.stderr || r.stdout).trim().slice(0, 300) || 'wslc failed';
    if (open) {
      const v = await runWslc(['exec', s.agentContainer, 'sh', '-c', VERIFIED]);
      if (v.code !== 0) return 'the session is still starting; try again in a few seconds';
      const r = await runWslc(['exec', '-u', '0', c, 'sh', '-c', OPEN, 'sh', ...apiHosts().map((h) => `.${h}`)], { timeoutMs: 20000 });
      return r.code === 0 ? undefined : fail(r);
    }
    // A reload keeps the open connections, so the proxy restarts: that ends them all.
    const r = await runWslc(['exec', '-u', '0', c, 'sh', '-c', CLOSE], { timeoutMs: 20000 });
    if (r.code !== 0) return fail(r);
    const re = await runWslc(['container', 'restart', '-t', '3', c], { timeoutMs: 40000 });
    if (re.code !== 0) return `the proxy did not restart, so the session may have no network: ${fail(re)}`;
    // The restart brings back the domains from the session start; apply the list of now.
    let error: string | undefined;
    for (let i = 0; i < 10; i++) {
      if (!(error = await applyLive(s, extra))) return undefined;
      await new Promise((ok) => setTimeout(ok, 500));
    }
    return `closed, but with the allowlist from the session start: ${error}`;
  } finally {
    known.delete(c);
  }
}
