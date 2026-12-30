#!/bin/bash
# Root phase: verify the sandbox, fail closed on anything unexpected, then drop privileges.
#
# Env (set by claude-box.ps1):
#   GIT_READONLY=1          /workspace/.git must be read-only
#   VSCODE_READONLY=1       /workspace/.vscode must be read-only
#   AGENT=claude            the agent of this session, a file in agent/providers; empty = shell only
#   PROJECT_DIRS_READONLY   folders in /workspace that must be read-only (.claude .codex)
#   VENV_VOLUME=1           /workspace/.venv must be a volume of its own
#   EGRESS_MODE=proxy       verify proxy-only egress (default); "none" skips the check
#   WINQ=1                  Windows Sandbox queue: /run/winq writable, /run/wsb-out read-only
set -euo pipefail

fail() { echo "sandbox: FAIL, $1" >&2; exit 1; }

# The checks below need root. Starting as another user would skip them, so refuse.
[ "$(id -u)" = "0" ] \
  || fail "the container must start as root (it verifies the sandbox, then drops to user claude)"

[[ "${AGENT:-}" =~ ^[a-z0-9]*$ ]] || fail "bad AGENT"
provider=/usr/local/share/puddibox/providers/${AGENT:-none}.sh
if [ -n "${AGENT:-}" ] && ! grep -q "^$AGENT=" /usr/local/share/puddibox/agents; then
  fail "the agent '$AGENT' is not in this image; rebuild the images"
fi

# 1. .venv must be its own volume. Otherwise the agent would write into the Windows venv
#    on the bind mount, which VS Code later executes on the host.
[ "${VENV_VOLUME:-1}" != 1 ] || awk '$2 == "/workspace/.venv" { found = 1 } END { exit !found }' /proc/mounts \
  || fail "/workspace/.venv is not a separate volume; refusing to start"

# 2. Paths the host executes or trusts must be read-only.
check_ro() {
  local dir="$1"
  [ -d "$dir" ] || fail "$dir is missing (the launcher should mount it)"
  if touch "$dir/.sandbox-rw-probe" 2>/dev/null; then
    rm -f "$dir/.sandbox-rw-probe"
    fail "$dir is writable; it must be mounted read-only"
  fi
}
[ "${GIT_READONLY:-1}" = "1" ] && check_ro /workspace/.git
[ "${VSCODE_READONLY:-1}" = "1" ] && check_ro /workspace/.vscode
for d in ${PROJECT_DIRS_READONLY:-}; do check_ro "/workspace/$d"; done

# 2b. Windows Sandbox queue. The sandbox output must not be writable by the agent: the launcher
#     and the user read it as results of the sandbox, not as agent files.
if [ "${WINQ:-0}" = "1" ]; then
  check_ro /run/wsb-out
  for d in /run/winq /run/winq/req /run/winq/res /run/winq/files; do
    [ -d "$d" ] || fail "$d is missing (the launcher should mount it)"
    touch "$d/.sandbox-rw-probe" 2>/dev/null || fail "$d is not writable"
    rm -f "$d/.sandbox-rw-probe"
  done
fi

# 3. Volumes are created root-owned, and a new volume gets a copy of the image content at its
#    mount point. Hand every file and folder in them to the agent user. Only regular files and
#    folders on the volume itself (-xdev), and -h never follows a link, so a link that the agent
#    plants cannot redirect the chown to a file outside the volume.
rmdir /workspace/.venv/lost+found 2>/dev/null || true
config=""
if [ -n "${AGENT:-}" ]; then
  config=$(jq -r .configDir "${provider%.sh}.json")
  [[ "$config" =~ ^/home/claude/\.[a-z0-9-]+$ ]] || fail "bad configDir of the agent '$AGENT'"
fi
for vol in /workspace/.venv $config "$UV_CACHE_DIR"; do
  [ -d "$vol" ] || continue
  find "$vol" -xdev \( -type f -o -type d \) ! -user claude -exec chown -h claude:claude {} +
done

# 4. Network: the only way out must be the allowlisting proxy.
case "${EGRESS_MODE:-proxy}" in
  proxy) /usr/local/bin/check-egress.sh ;;
  none)  echo "sandbox: WARNING, EGRESS_MODE=none, network isolation NOT verified" >&2 ;;
  *)     fail "unknown EGRESS_MODE '${EGRESS_MODE}'" ;;
esac

# 5. What this agent needs before it starts (config files, onboarding).
[ -z "${AGENT:-}" ] || "$provider" start

# 6. Java does not read HTTPS_PROXY. Its own settings file works for every Java program; the
#    container is thrown away after the session, so nothing has to be undone.
if [[ "${HTTPS_PROXY:-}" =~ ^http://([A-Za-z0-9._-]+):([0-9]+)$ ]]; then
  for f in /etc/java-*-openjdk/net.properties /usr/lib/jvm/*/conf/net.properties; do
    [ -f "$f" ] && ! grep -q '^https.proxyHost=' "$f" || continue
    printf '\n%s.proxyHost=%s\n%s.proxyPort=%s\n' \
      https "${BASH_REMATCH[1]}" https "${BASH_REMATCH[2]}" http "${BASH_REMATCH[1]}" http "${BASH_REMATCH[2]}" >> "$f"
  done
fi

echo "sandbox: checks passed, starting as user claude"

# 7. Drop to the unprivileged user with no capabilities and no way to regain them.
exec setpriv --reuid=claude --regid=claude --init-groups \
     --inh-caps=-all --bounding-set=-all --no-new-privs \
     -- "$@"
