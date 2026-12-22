"use strict";

// The commands that install and update the native host, and where Firefox looks for its manifest, on this platform.
// They match docs/src/content/docs/integrations/cli-and-read-only.mdx: Homebrew on macOS, the install script on Linux,
// where running it again updates the host.
const HOST_ON_LINUX = typeof navigator !== "undefined" && /^Linux/.test(navigator.platform ?? "");
const HOST_INSTALL_SCRIPT = "curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh";
const HOST_INSTALL = HOST_ON_LINUX ? HOST_INSTALL_SCRIPT : "brew install pimlock/tap/context-tree";
const HOST_UPDATE = HOST_ON_LINUX ? HOST_INSTALL_SCRIPT : "brew upgrade context-tree";
const HOST_MANIFEST = HOST_ON_LINUX
  ? "~/.mozilla/native-messaging-hosts/context_tree.json"
  : "~/Library/Application Support/Mozilla/NativeMessagingHosts/context_tree.json";
