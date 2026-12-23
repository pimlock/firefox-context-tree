# Linux with Chromium for `node tests/e2e/vm.mjs run --browser chrome`, which builds it with tests/ as the context and
# the versions from mise.toml. It shares its base image, the folder /cache and the places for a browser with
# tests/e2e/image. Chromium runs headed under Xvfb, so the real side panel exists. Debian has Chromium for arm64 and
# x86_64; Google Chrome ships only for x86_64 Linux.
ARG NODE_VERSION
ARG RUST_VERSION
FROM node:${NODE_VERSION}-trixie-slim AS node

FROM rust:${RUST_VERSION}-slim-trixie
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates chromium dbus dbus-x11 fonts-dejavu-core fonts-liberation fonts-noto-color-emoji \
      librsvg2-bin maim openbox procps pulseaudio x11-utils xauth xdotool xvfb \
    && rm -rf /var/lib/apt/lists/*

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm

# The same folders and user as in tests/e2e/image, because both kinds of run can be the first to fill the volume /cache.
RUN useradd --create-home agent \
    && install -d -o agent -g agent /cache /cache/firefox /home/agent/repo /home/agent/out
COPY e2e/image/prepare.sh e2e/image/with-firefox.sh /opt/e2e/
COPY chrome/image/prepare-chrome.sh /opt/e2e/

USER agent
WORKDIR /home/agent/repo
ENV CHROME_BIN=/usr/bin/chromium DISPLAY=:0 LANG=C.UTF-8 PULSE_SERVER=unix:/tmp/pulse.sock \
    CARGO_HOME=/cache/cargo CARGO_TARGET_DIR=/cache/target npm_config_cache=/cache/npm \
    npm_config_update_notifier=false
