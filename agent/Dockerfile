# Agent sandbox image: Debian + git + display tools + the chosen agents (Claude Code, Codex, ...).
# Build: .\Build-ClaudeSandbox.ps1
#
# Two stages: "base" (Debian) and "final" (agents, start checks). An extra image from
# agent/images/<name>/Dockerfile adds its tools between them: Build-ClaudeSandbox.ps1 builds
# "base", then the tools on top of it, then "final" with TOOLS_IMAGE set to the result.
# No language is in "base": every language is a kit of an extra image.
#
# Agents are installed at build time and do not update themselves at runtime (the container
# filesystem is discarded after every session). To update them, rebuild the image.
#
# Pin the image to a digest for reproducible builds: debian:trixie-slim@sha256:<digest>
ARG BASE_IMAGE=debian:trixie-slim
# What "final" starts from: the "base" stage below, or an image with extra tools built on it.
ARG TOOLS_IMAGE=base
FROM ${BASE_IMAGE} AS base

ENV DEBIAN_FRONTEND=noninteractive
# Time of the last full update (Build-ClaudeSandbox.ps1 -Update). A new value runs everything below
# again, and the extra images follow because their base changes.
ARG REFRESH=""
RUN echo "packages from ${REFRESH:-an unknown time}"

# util-linux provides setpriv (privilege drop), tini is PID 1.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git ripgrep tini bash less procps jq util-linux openssh-client \
 && rm -rf /var/lib/apt/lists/*

# Virtual display for programs with windows, in every image and for every language (gui-ctl).
# Xvnc is the X server and lets the extension show the display; without a window manager
# (openbox) focus and dialogs misbehave. Then the X11, xcb, OpenGL and font libraries that most
# toolkits load at run time, and software OpenGL. What only one toolkit needs (GTK, Electron,
# Java, ...) belongs in an extra image, see agent/images.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      tigervnc-standalone-server openbox xdotool scrot socat x11-utils xauth \
      fonts-dejavu-core libfontconfig1 libdbus-1-3 \
      libgl1 libegl1 libgl1-mesa-dri libxcursor1 libxi6 libxrandr2 libxinerama1 libxss1 libxtst6 \
      libxkbcommon-x11-0 libxcb-cursor0 libxcb-icccm4 libxcb-image0 libxcb-keysyms1 libxcb-randr0 \
      libxcb-render-util0 libxcb-shape0 libxcb-sync1 libxcb-xfixes0 libxcb-xinerama0 libxcb-xkb1 \
 && rm -rf /var/lib/apt/lists/*

RUN useradd -m -u 1000 -s /bin/bash claude

# Where the Python kit (uv) puts its interpreters. Nothing is installed here.
ENV UV_PYTHON_INSTALL_DIR=/opt/uv-python \
    UV_PYTHON_BIN_DIR=/usr/local/bin

# What every image has; "final" compares with it to list what an extra image added (image-info).
RUN mkdir -p /usr/local/share/puddibox && cd /usr/local/share/puddibox \
 && apt-mark showmanual | LC_ALL=C sort > base-packages \
 && ls /usr/local/bin | LC_ALL=C sort > base-programs

FROM ${TOOLS_IMAGE} AS final
# The tools image may end as another user; the build and the start checks need root.
USER root
RUN cd /usr/local/share/puddibox \
 && apt-mark showmanual | LC_ALL=C sort | LC_ALL=C comm -13 base-packages - > added-packages \
 && ls /usr/local/bin | LC_ALL=C sort | LC_ALL=C comm -13 base-programs - > added-programs

# The agents, from agent/providers. Build-ClaudeSandbox.ps1 passes exact versions, for example
# "claude=2.1.352 codex=0.180.0", so a new release invalidates the build cache from here on.
# Declared here, not at the top, so the layers above stay cached.
ARG AGENTS
COPY providers /usr/local/share/puddibox/providers
RUN set -eu; cd /usr/local/share/puddibox/providers; sed -i 's/\r$//' *; chmod 0755 *.sh; \
    [ -n "$AGENTS" ] || { echo "AGENTS is empty; use Build-ClaudeSandbox.ps1" >&2; exit 1; }; \
    for a in $AGENTS; do ./"${a%%=*}".sh install "${a#*=}"; done; \
    echo "$AGENTS" | tr ' ' '\n' > ../agents

# Runtime environment. The variables of an agent are in its .json; the launcher sets them.
# PYTHONDONTWRITEBYTECODE: no .pyc files in the shared project folder. Windows Python would
# load a .pyc whose header matches the source, so any .pyc after a session is suspicious.
ENV HOME=/home/claude \
    PATH=/home/claude/.local/bin:${PATH} \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_PYTHON_DOWNLOADS=never \
    UV_LINK_MODE=copy \
    UV_CACHE_DIR=/home/claude/.cache/uv

# The workspace bind mount shows every file as root:root, so git would refuse the repo
# ("dubious ownership") without this.
RUN git config --system --add safe.directory /workspace

# /run/puddibox-gui: display socket and test frames (gui-ctl), only for user claude.
# /run/puddibox-ask, -tools: questions of ask-install, ask-domain and ask-commit (claude) and the answers (root).
# /tmp/.X11-unix: an X server that does not run as root cannot create it.
RUN mkdir -p /workspace /home/claude/.cache/uv \
 && jq -r .configDir /usr/local/share/puddibox/providers/*.json | xargs -d '\n' mkdir -p \
 && find /home/claude ! -user claude -exec chown -h claude:claude {} + \
 && install -d -o claude -g claude -m 0700 /run/puddibox-gui \
 && install -d -o claude -g claude -m 0700 /run/puddibox-ask \
 && install -d -m 0755 /run/puddibox-tools \
 && install -d -m 1777 /tmp/.X11-unix

COPY entrypoint.sh check-egress.sh winrun gui-ctl tools-ctl image-info /usr/local/bin/
RUN cd /usr/local/bin \
 && sed -i 's/\r$//' entrypoint.sh check-egress.sh winrun gui-ctl tools-ctl image-info \
 && chmod 0755 entrypoint.sh check-egress.sh winrun gui-ctl tools-ctl image-info \
 && ln -s gui-ctl gui-run && ln -s gui-ctl gui-shot && ln -s tools-ctl ask-install && ln -s tools-ctl ask-commit && ln -s tools-ctl ask-domain

# Build gates: fail the build early if something essential is missing.
RUN set -eu; \
    for c in setpriv tini git curl rg timeout getent jq winrun gui-run gui-shot ask-install ask-commit ask-domain Xvnc openbox xdotool scrot socat; do \
      command -v "$c" >/dev/null || { echo "missing tool: $c" >&2; exit 1; }; \
    done; \
    winrun --help 2>/dev/null; \
    su claude -s /bin/bash -c 'gui-ctl status' | jq -e '.supported'; \
    test -r /proc/sys/kernel/random/uuid; \
    find /home/claude ! -user claude -exec chown -h claude:claude {} +

WORKDIR /workspace
# Starts as root only to verify the sandbox and fix volume ownership, then drops to "claude".
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
CMD ["bash"]
