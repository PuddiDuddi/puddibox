# description: Chromium + Playwright, ffmpeg, ImageMagick, OpenCV, Node.js
#
# Extra tools for web projects: a real browser for screenshots, animations and WebGL (in
# software, no GPU), plus image and audio processing.
#
# Build: .\Build-ClaudeSandbox.ps1 -Images web        Result: claude-sandbox:web
#
# This file is only the tools layer between the "base" and "final" stages of agent/Dockerfile.
# The final stage adds the agents, the start checks and the drop to user "claude", so there is
# no USER or ENTRYPOINT here, and an agent update does not download Chromium again.
ARG BASE_IMAGE=claude-sandbox:base
FROM ${BASE_IMAGE}

# libatomic1: the Node.js that Playwright bundles does not start without it.
# nodejs is for syntax checks; npm is left out, its registry is not on the allowlist.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      file libatomic1 ffmpeg webp imagemagick nodejs \
      fonts-liberation fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/*

# puddibox:commands (edited in VS Code)
RUN curl -fsSL https://astral.sh/uv/install.sh | env UV_UNMANAGED_INSTALL=/usr/local/bin sh
RUN uv python install 3.12 3.13 && uv python install --default 3.12 && chmod -R a+rX /opt/uv-python
# puddibox:end

# Browsers are downloaded now: the Playwright download servers are closed at runtime.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright

# Installed into the default Python, so plain "python3 script.py" finds them. The project .venv
# (uv run) does not see them. Bytecode is compiled here, because user claude cannot write it.
# --python: with --system uv may pick another installed version than "python3".
RUN uv pip install --python "$(command -v python3)" --break-system-packages --no-cache --compile-bytecode \
      playwright pillow numpy scipy opencv-python-headless \
 && python3 -m playwright install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/* \
 && chmod -R a+rX /opt/ms-playwright /opt/uv-python

# Build gates.
RUN set -eu; \
    for c in ffmpeg cwebp convert node file; do \
      command -v "$c" >/dev/null || { echo "missing tool: $c" >&2; exit 1; }; \
    done; \
    python3 -c 'import cv2, numpy, PIL, scipy, playwright.sync_api'
