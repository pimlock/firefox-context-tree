// SPIKE for issue #5. Writes an unpacked Chromium MV3 copy of extension/ for manual probing.
// It is not a supported build: it only aliases `browser` to `chrome` and swaps the manifest,
// so most features fail in the ways listed in docs/adr/0008-chromium-port-feasibility.md.
//
//   node spikes/chromium/make-mv3-package.mjs /tmp/ct-chrome
//   "<Chromium or Chrome for Testing>" --user-data-dir=/tmp/ct-profile \
//     --disable-extensions-except=/tmp/ct-chrome --load-extension=/tmp/ct-chrome
//
// Branded Google Chrome ignores --load-extension; use Chromium or Chrome for Testing,
// or load the folder from chrome://extensions with developer mode on.

import {cpSync, readFileSync, readdirSync, rmSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

const out = process.argv[2];
if (!out) {
  console.error("usage: node spikes/chromium/make-mv3-package.mjs <output directory>");
  process.exit(2);
}
const source = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "extension");
rmSync(out, {recursive: true, force: true});
cpSync(source, out, {recursive: true});

const firefox = JSON.parse(readFileSync(join(source, "manifest.json"), "utf8"));
writeFileSync(join(out, "shim.js"), "\"use strict\";\n// Spike alias only. Chromium MV3 APIs already return promises.\nglobalThis.browser ??= globalThis.chrome;\n");
// Classic scripts keep working in a service worker through importScripts, in manifest order (ADR 0003).
writeFileSync(join(out, "sw.js"), `importScripts(${["shim.js", ...firefox.background.scripts].map(file => JSON.stringify(file)).join(", ")});\n`);
const chromium = {
  manifest_version: 3,
  name: firefox.name,
  version: firefox.version,
  description: firefox.description,
  icons: {48: "icon.svg"},
  permissions: firefox.permissions.filter(permission => permission !== "contextualIdentities").concat("sidePanel"),
  optional_permissions: firefox.optional_permissions,
  incognito: firefox.incognito,
  background: {service_worker: "sw.js"},
  side_panel: {default_path: firefox.sidebar_action.default_panel},
  action: {default_title: firefox.browser_action.default_title, default_popup: firefox.browser_action.default_popup},
  commands: {
    _execute_action: firefox.commands._execute_browser_action,
    "open-command-palette": firefox.commands["open-command-palette"],
  },
  options_ui: firefox.options_ui,
};
writeFileSync(join(out, "manifest.json"), JSON.stringify(chromium, null, 2) + "\n");
for (const page of readdirSync(out).filter(file => file.endsWith(".html"))) {
  const html = readFileSync(join(out, page), "utf8");
  writeFileSync(join(out, page), html.replace("<script ", "<script src=\"shim.js\"></script>\n  <script "));
}
console.log(`Wrote ${out}`);
