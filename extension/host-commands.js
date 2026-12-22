"use strict";

// The commands that install, update, check and pair the native host, and where Firefox looks for its manifest, on this
// platform. They match docs/src/content/docs/integrations/cli-and-read-only.mdx: Homebrew on macOS, the install script on Linux, where
// running it again updates the host. The script installs to ~/.local/bin, which the shell that ran it may not have on
// its PATH. chrome/host-commands.js takes this file's place in the Chrome build.
const HOST_ON_LINUX = typeof navigator !== "undefined" && /^Linux/.test(navigator.platform ?? "");
const HOST_ON_MAC = typeof navigator !== "undefined" && /^Mac/.test(navigator.platform ?? "");
const HOST_INSTALL_SCRIPT = "curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh";
const HOST_INSTALL = HOST_ON_LINUX ? HOST_INSTALL_SCRIPT : "brew install pimlock/tap/context-tree";
const HOST_UPDATE = HOST_ON_LINUX ? HOST_INSTALL_SCRIPT : "brew upgrade context-tree";
const HOST_PROGRAM = HOST_ON_LINUX ? "~/.local/bin/context-tree" : "context-tree";
const HOST_SETUP = `${HOST_PROGRAM} setup`;
const HOST_DOCTOR = `${HOST_PROGRAM} doctor`;
const HOST_PAIR = `${HOST_PROGRAM} pair`;
// Alfred runs only on macOS, so elsewhere there is no command for it, and no text mentions it.
const HOST_PAIR_ALFRED = HOST_ON_MAC ? `${HOST_PAIR} alfred` : "";
const HOST_MANIFEST = HOST_ON_LINUX
  ? "~/.mozilla/native-messaging-hosts/context_tree.json"
  : "~/Library/Application Support/Mozilla/NativeMessagingHosts/context_tree.json";
