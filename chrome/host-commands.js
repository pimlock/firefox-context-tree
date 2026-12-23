"use strict";

// Takes the place of extension/host-commands.js in the Chrome build. The install script, `setup`
// and `doctor` need the browser, and the manifest is in that browser's folder, from
// https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging#native-messaging-host-location
// Any browser that is not plain Chromium counts as Google Chrome, also those that read another folder.
const HOST_IS_CHROMIUM = (() => {
  const brands = (globalThis.navigator?.userAgentData?.brands ?? []).map(({brand}) => brand);
  // Browsers add a made-up brand such as "Not;A=Brand", which changes between versions.
  return brands.includes("Chromium") && brands.every(brand => brand === "Chromium" || /^ ?Not[^a-z]/i.test(brand));
})();
const HOST_ON_LINUX = typeof navigator !== "undefined" && /^Linux/.test(navigator.platform ?? "");
const HOST_ON_MAC = typeof navigator !== "undefined" && /^Mac/.test(navigator.platform ?? "");
const HOST_BROWSER = HOST_IS_CHROMIUM ? "chromium" : "chrome";
const HOST_INSTALL_SCRIPT = `curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh -s -- --browser ${HOST_BROWSER}`;
const HOST_INSTALL = HOST_ON_LINUX ? HOST_INSTALL_SCRIPT : "brew install pimlock/tap/context-tree";
const HOST_UPDATE = HOST_ON_LINUX ? HOST_INSTALL_SCRIPT : "brew upgrade context-tree";
const HOST_PROGRAM = HOST_ON_LINUX ? "~/.local/bin/context-tree" : "context-tree";
const HOST_SETUP = `${HOST_PROGRAM} setup --browser ${HOST_BROWSER}`;
const HOST_DOCTOR = `${HOST_PROGRAM} doctor --browser ${HOST_BROWSER}`;
const HOST_PAIR = `${HOST_PROGRAM} pair`;
const HOST_PAIR_ALFRED = HOST_ON_MAC ? `${HOST_PAIR} alfred` : "";
const HOST_MANIFEST = HOST_ON_LINUX
  ? `~/.config/${HOST_IS_CHROMIUM ? "chromium" : "google-chrome"}/NativeMessagingHosts/context_tree.json`
  : `~/Library/Application Support/${HOST_IS_CHROMIUM ? "Chromium" : "Google/Chrome"}/NativeMessagingHosts/context_tree.json`;
