# Chromium on Linux for the Chrome spike: the e2e harness runs here, headed under Xvfb so the real side panel exists.
# Debian has Chromium for arm64 and x86_64; Google Chrome ships only for x86_64 Linux.

FROM rust:slim-trixie AS native
WORKDIR /src
COPY native-rs/ native-rs/
COPY api/ api/
COPY .agents/ .agents/
RUN cd native-rs && cargo build --release --locked && strip target/release/context-tree

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates chromium dbus dbus-x11 fonts-dejavu-core fonts-liberation fonts-noto-color-emoji \
      librsvg2-bin maim nodejs npm openbox x11-utils xauth xdotool xvfb \
    && rm -rf /var/lib/apt/lists/*
COPY --from=native /src/native-rs/target/release/context-tree /usr/local/bin/context-tree
RUN useradd --create-home agent && install -d -o agent -g agent /work /home/agent/.npm
USER agent
WORKDIR /work
ENV CHROME_BIN=/usr/bin/chromium LANG=C.UTF-8
