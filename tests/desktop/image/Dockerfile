FROM debian:trixie-slim

# Works with both the classic builder and BuildKit, on arm64 and x86_64.
ARG FIREFOX_VERSION=163.0b2

RUN apt-get update && apt-get install -y --no-install-recommends \
      at-spi2-core ca-certificates curl dbus dbus-x11 fonts-dejavu-core fonts-liberation fonts-noto-color-emoji \
      gir1.2-atspi-2.0 libasound2t64 libdbus-glib-1-2 libgtk-3-0t64 libpci3 libxt6t64 maim novnc openbox \
      python3 python3-gi websockify x11-utils x11vnc xclip xdotool xvfb xz-utils zip \
    && rm -rf /var/lib/apt/lists/*

RUN set -eu; \
    cd /tmp; \
    base="https://download-installer.cdn.mozilla.net/pub/devedition/releases/${FIREFOX_VERSION}"; \
    file="linux-$(uname -m)/en-US/firefox-${FIREFOX_VERSION}.tar.xz"; \
    curl -fsSL --create-dirs -o "$file" "$base/$file"; \
    curl -fsSL "$base/SHA256SUMS" | grep -F "  $file" > sums; \
    sha256sum -c sums; \
    tar -xJf "$file" -C /opt; \
    rm -rf sums "linux-$(uname -m)"; \
    ln -s /opt/firefox/firefox /usr/local/bin/firefox

RUN useradd --create-home agent && install -d -o agent -g agent /tmp/.X11-unix -m 1777
COPY user.js policies.json pages.py check_build.py ui.py entrypoint.sh /opt/desktop/
RUN install -D -m 644 /opt/desktop/policies.json /opt/firefox/distribution/policies.json \
    && chmod 755 /opt/desktop /opt/desktop/entrypoint.sh && chmod 644 /opt/desktop/*.py /opt/desktop/user.js

USER agent
WORKDIR /home/agent
ENV DISPLAY=:0 LANG=C.UTF-8 GTK_MODULES=gail:atk-bridge GNOME_ACCESSIBILITY=1 \
    DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/session-bus MOZ_CRASHREPORTER_DISABLE=1
ENTRYPOINT ["/opt/desktop/entrypoint.sh"]
