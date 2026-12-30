#!/bin/bash
# install <version>: at image build, as root.
# start: before each session, as root.
set -euo pipefail
case "$1" in
  install)
    su claude -s /bin/bash -c "curl -fsSL https://claude.ai/install.sh | bash -s -- $2"
    su claude -s /bin/bash -c '/home/claude/.local/bin/claude --version'
    # "claude --version" leaves a config backup. A new config volume gets a copy of it, and
    # Claude then warns at the first start that .claude.json is missing.
    rm -rf /home/claude/.claude/backups /home/claude/.claude/.claude.json
    ;;
  start)
    # The web search of Claude runs at Anthropic, and the API proxy blocks it unless the user
    # allowed web tools. Managed settings take the tool away, so the agent does not try.
    # (WebFetch runs in the container and follows the allowlist.)
    if [ "${PUDDIBOX_WEB_TOOLS:-0}" != 1 ]; then
      mkdir -p /etc/claude-code
      echo '{"permissions":{"deny":["WebSearch"]}}' > /etc/claude-code/managed-settings.json
    fi
    # Mark onboarding as done. It tests the connection to api.anthropic.com directly, which is
    # closed, and then asks for a login although a token is set. Runs as claude, because the agent
    # controls this volume and could plant a link there for root to follow.
    setpriv --reuid=claude --regid=claude --init-groups --no-new-privs -- bash -c '
      f=$CLAUDE_CONFIG_DIR/.claude.json
      [ -e "$f" ] || echo "{}" > "$f"
      jq -e ".hasCompletedOnboarding == true" "$f" >/dev/null 2>&1 && exit 0
      new=$(jq ".hasCompletedOnboarding = true" "$f") && [ -n "$new" ] && printf "%s\n" "$new" > "$f" \
        || echo "sandbox: WARNING, cannot update $f" >&2' || true
    ;;
esac
