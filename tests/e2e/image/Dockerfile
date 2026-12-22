# Linux with Firefox for tests/e2e/vm.mjs, which builds it with tests/ as the context and the versions from mise.toml.
# Works with both the classic builder and BuildKit, on arm64 and x86_64.
ARG NODE_VERSION
ARG RUST_VERSION
ARG UV_VERSION
FROM node:${NODE_VERSION}-trixie-slim AS node
FROM ghcr.io/astral-sh/uv:${UV_VERSION} AS uv

FROM rust:${RUST_VERSION}-slim-trixie
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl dbus fontconfig fonts-dejavu-core fonts-inter fonts-liberation fonts-noto-color-emoji \
      libasound2t64 libdbus-glib-1-2 libgtk-3-0t64 libpci3 libpulse0 libxt6t64 procps pulseaudio python3 xz-utils \
    && rm -rf /var/lib/apt/lists/*

# The Firefox build and its SHA-256 are the ones of the desktop image and .github/workflows/perf.yml.
COPY desktop/image/install_firefox.sh desktop/image/firefox.sha256 /tmp/firefox-install/
RUN bash /tmp/firefox-install/install_firefox.sh /opt \
    && rm -rf /tmp/firefox-install \
    && ln -s /opt/firefox/firefox /usr/local/bin/firefox

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
COPY --from=uv /uv /usr/local/bin/uv

# /cache is a volume that all runs share.
RUN useradd --create-home agent \
    && install -d -o agent -g agent /cache /cache/firefox /home/agent/repo /home/agent/out
COPY e2e/image/fonts.conf /etc/fonts/local.conf
COPY e2e/image/prepare.sh e2e/image/with-firefox.sh /opt/e2e/

USER agent
WORKDIR /home/agent/repo
# Docker allows no user namespaces, so Firefox need not try them and warn.
ENV LANG=C.UTF-8 MOZ_CRASHREPORTER_DISABLE=1 MOZ_ASSUME_USER_NS=0 PULSE_SERVER=unix:/tmp/pulse.sock \
    CARGO_HOME=/cache/cargo CARGO_TARGET_DIR=/cache/target npm_config_cache=/cache/npm \
    npm_config_update_notifier=false UV_CACHE_DIR=/cache/uv UV_PYTHON_DOWNLOADS=never
