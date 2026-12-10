#!/bin/sh
# The container lives as long as Firefox. /extension is copied in before the container starts.
set -eu

profile=/home/agent/profile
mkdir -p "$profile/extensions"
cp /opt/desktop/user.js "$profile/user.js"
python3 -m zipfile -c "$profile/extensions/context-tree@pimlock.github.io.xpi" /extension/.

dbus-daemon --session --address="$DBUS_SESSION_BUS_ADDRESS" --nopidfile --fork
Xvfb :0 -screen 0 "${SCREEN_SIZE:-1280x800}x24" -nolisten tcp &
until xdpyinfo >/dev/null 2>&1; do sleep 0.1; done
openbox &
python3 /opt/desktop/pages.py 2>/dev/null &

if [ -n "${VIEW_PASSWORD:-}" ]; then
  (umask 077 && x11vnc -storepasswd "$VIEW_PASSWORD" /home/agent/.vncpass >/dev/null 2>&1)
  x11vnc -display :0 -localhost -forever -shared -rfbauth /home/agent/.vncpass -quiet >/dev/null 2>&1 &
  websockify --web /usr/share/novnc 6080 localhost:5900 >/dev/null 2>&1 &
fi

exec firefox --profile "$profile"
