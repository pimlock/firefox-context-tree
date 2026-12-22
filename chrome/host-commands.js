"use strict";

// Takes the place of extension/host-commands.js in the Chrome build. The host installs the same way, but
// `context-tree setup` registers it only with Firefox, so there is no setup command: the user adds Chrome's manifest.
// Its folder is Google Chrome's, from
// https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging#native-messaging-host-location
const HOST_ON_LINUX = typeof navigator !== "undefined" && /^Linux/.test(navigator.platform ?? "");
const HOST_INSTALL_SCRIPT = "curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh";
const HOST_INSTALL = HOST_ON_LINUX ? HOST_INSTALL_SCRIPT : "brew install pimlock/tap/context-tree";
const HOST_UPDATE = HOST_ON_LINUX ? HOST_INSTALL_SCRIPT : "brew upgrade context-tree";
const HOST_SETUP = "";
const HOST_MANIFEST = HOST_ON_LINUX
  ? "~/.config/google-chrome/NativeMessagingHosts/context_tree.json"
  : "~/Library/Application Support/Google/Chrome/NativeMessagingHosts/context_tree.json";
