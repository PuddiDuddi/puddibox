#!/bin/bash
# install <version>: at image build, as root.
# start: before each session, as root.
set -euo pipefail
case "$1" in
  install)
    case "$(uname -m)" in x86_64|aarch64) arch=$(uname -m) ;; *) echo "no Codex for $(uname -m)" >&2; exit 1 ;; esac
    base=https://github.com/openai/codex/releases/download/rust-v$2
    file=codex-package-$arch-unknown-linux-musl.tar.gz
    cd "$(mktemp -d)"
    curl -fsSL -O "$base/$file" -O "$base/codex-package_SHA256SUMS"
    grep -E " [*]?$file\$" codex-package_SHA256SUMS | sha256sum -c -
    mkdir -p /opt/codex && tar xzf "$file" -C /opt/codex --no-same-owner && chmod -R a+rX /opt/codex
    rm -rf "$PWD"
    ln -s /opt/codex/bin/codex /usr/local/bin/codex
    codex --version
    ;;
  start)
    # The system config of Codex. Written by root, so the agent cannot change it, but the user's own
    # config.toml in the volume still adds to it. The container is the sandbox: the one of Codex
    # (bubblewrap) needs user namespaces, which the agent does not get here. Without it Codex does not
    # ask before commands ("asks": false in codex.json).
    mkdir -p /etc/codex
    # Web search of Codex runs at OpenAI. A requirement, unlike a setting, cannot be
    # overridden by the config.toml of the user or by arguments.
    web=${PUDDIBOX_WEB_TOOLS:-0}
    [ "$web" = 1 ] || echo 'allowed_web_search_modes = ["disabled"]' > /etc/codex/requirements.toml
    {
      echo 'model_provider = "puddibox"'
      [ "$web" = 1 ] || echo 'web_search = "disabled"'
      echo 'sandbox_mode = "danger-full-access"'
      echo 'approval_policy = "on-request"'
      echo 'check_for_update_on_startup = false'
      echo "developer_instructions = $(jq -rn 'env.PUDDIBOX_INSTRUCTIONS // "" | tojson')"
      echo '[analytics]'
      echo 'enabled = false'
      echo '[model_providers.puddibox]'
      echo 'name = "OpenAI"'
      echo "base_url = $(jq -rn 'env.PUDDIBOX_API_URL // "" | tojson')"
      echo 'env_key = "PUDDIBOX_API_KEY"'
      echo 'wire_api = "responses"'
      echo '[projects."/workspace"]'
      echo 'trust_level = "trusted"'
    } > /etc/codex/config.toml
    ;;
esac
