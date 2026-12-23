# Claude Code sandbox image: Debian + git + uv (with preinstalled Pythons) + Claude Code (native).
# Build: wslc build -t claude-sandbox:local agent
#
# Two stages: "base" (Debian, uv, Pythons) and "final" (Claude Code, start checks). An extra image
# from agent/images/<name>/Dockerfile adds its tools between them: Build-ClaudeSandbox.ps1 builds
# "base", then the tools on top of it, then "final" with TOOLS_IMAGE set to the result.
#
# Claude Code is installed at build time and auto-update is disabled at runtime
# (the container filesystem is discarded after every session). To update Claude Code,
# rebuild the image: .\Build-ClaudeSandbox.ps1
#
# Pin the images to digests for reproducible builds, for example
#   ARG UV_IMAGE=ghcr.io/astral-sh/uv:0.9.0@sha256:<digest>
ARG BASE_IMAGE=debian:bookworm-slim
ARG UV_IMAGE=ghcr.io/astral-sh/uv:latest
# What "final" starts from: the "base" stage below, or an image with extra tools built on it.
ARG TOOLS_IMAGE=base
FROM ${UV_IMAGE} AS uv
FROM ${BASE_IMAGE} AS base

ARG PYTHON_VERSIONS="3.12 3.13"
# Gets the plain "python" and "python3" commands; must be one of PYTHON_VERSIONS.
ARG DEFAULT_PYTHON="3.12"
ENV DEBIAN_FRONTEND=noninteractive

# util-linux provides setpriv (privilege drop), tini is PID 1.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git ripgrep tini bash less procps jq util-linux openssh-client \
 && rm -rf /var/lib/apt/lists/*

COPY --from=uv /uv /uvx /usr/local/bin/

RUN useradd -m -u 1000 -s /bin/bash claude

# Python interpreters are downloaded now, at build time, because GitHub (where uv downloads
# Python from) is not on the runtime allowlist. Add versions via --build-arg PYTHON_VERSIONS.
# UV_PYTHON_BIN_DIR puts python3.12, python3.13, ... (and python/python3 for DEFAULT_PYTHON)
# on PATH for every user, so plain "python3 script.py" works too.
ENV UV_PYTHON_INSTALL_DIR=/opt/uv-python \
    UV_PYTHON_BIN_DIR=/usr/local/bin
RUN uv python install ${PYTHON_VERSIONS} \
 && uv python install --default ${DEFAULT_PYTHON} \
 && chmod -R a+rX /opt/uv-python

FROM ${TOOLS_IMAGE} AS final
# The tools image may end as another user; the build and the start checks need root.
USER root

# Claude Code, native installer, as the unprivileged user.
# Build-ClaudeSandbox.ps1 passes the exact version, so a new release invalidates the build cache
# from here on. Declared here, not at the top, so the layers above stay cached.
# Empty = the installer's default channel; or "stable", "latest", or a version such as "2.1.0".
ARG CLAUDE_CODE_VERSION=""
RUN su claude -s /bin/bash -c "curl -fsSL https://claude.ai/install.sh | bash -s -- ${CLAUDE_CODE_VERSION}"

# Runtime environment.
# PYTHONDONTWRITEBYTECODE: no .pyc files in the shared project folder. Windows Python would
# load a .pyc whose header matches the source, so any .pyc after a session is suspicious.
ENV HOME=/home/claude \
    PATH=/home/claude/.local/bin:${PATH} \
    CLAUDE_CONFIG_DIR=/home/claude/.claude \
    DISABLE_AUTOUPDATER=1 \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_PYTHON_DOWNLOADS=never \
    UV_LINK_MODE=copy \
    UV_CACHE_DIR=/home/claude/.cache/uv

# The workspace bind mount shows every file as root:root, so git would refuse the repo
# ("dubious ownership") without this.
RUN git config --system --add safe.directory /workspace

RUN mkdir -p /workspace /home/claude/.claude /home/claude/.cache/uv \
 && chown -R claude:claude /home/claude

COPY entrypoint.sh check-egress.sh winrun /usr/local/bin/
RUN sed -i 's/\r$//' /usr/local/bin/entrypoint.sh /usr/local/bin/check-egress.sh /usr/local/bin/winrun \
 && chmod 0755 /usr/local/bin/entrypoint.sh /usr/local/bin/check-egress.sh /usr/local/bin/winrun

# Build gates: fail the build early if something essential is missing.
RUN set -eu; \
    for c in setpriv tini git curl rg uv timeout getent jq winrun; do \
      command -v "$c" >/dev/null || { echo "missing tool: $c" >&2; exit 1; }; \
    done; \
    winrun --help 2>/dev/null; \
    test -r /proc/sys/kernel/random/uuid; \
    su claude -s /bin/bash -c 'export PATH=/home/claude/.local/bin:$PATH; claude --version'; \
    su claude -s /bin/bash -c 'python3 --version && python --version'; \
    su claude -s /bin/bash -c 'uv python list --only-installed'; \
    # "claude --version" leaves a config backup. A new config volume gets a copy of it, and
    # Claude then warns at the first start that .claude.json is missing.
    rm -rf /home/claude/.claude/backups /home/claude/.claude/.claude.json; \
    chown -R claude:claude /home/claude

WORKDIR /workspace
# Starts as root only to verify the sandbox and fix volume ownership, then drops to "claude".
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
CMD ["claude"]
