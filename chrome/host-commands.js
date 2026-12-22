"use strict";

// Takes the place of extension/host-commands.js in the Chrome build. The host installs the same way, but
// `context-tree setup` and `doctor` know only Firefox's registration, so there is no command for either: the user adds
// Chrome's manifest. Its folder is Google Chrome's, from
// https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging#native-messaging-host-location
const HOST_ON_LINUX = typeof navigator !== "undefined" && /^Linux/.test(navigator.platform ?? "");
const HOST_ON_MAC = typeof navigator !== "undefined" && /^Mac/.test(navigator.platform ?? "");
const HOST_INSTALL_SCRIPT = "curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh";
const HOST_INSTALL = HOST_ON_LINUX ? HOST_INSTALL_SCRIPT : "brew install pimlock/tap/context-tree";
const HOST_UPDATE = HOST_ON_LINUX ? HOST_INSTALL_SCRIPT : "brew upgrade context-tree";
const HOST_SETUP = "";
const HOST_DOCTOR = "";
const HOST_PAIR = HOST_ON_LINUX ? "~/.local/bin/context-tree pair" : "context-tree pair";
const HOST_PAIR_ALFRED = HOST_ON_MAC ? `${HOST_PAIR} alfred` : "";
const HOST_MANIFEST = HOST_ON_LINUX
  ? "~/.config/google-chrome/NativeMessagingHosts/context_tree.json"
  : "~/Library/Application Support/Google/Chrome/NativeMessagingHosts/context_tree.json";
