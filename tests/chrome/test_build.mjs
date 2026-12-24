import assert from "node:assert/strict";
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";

const ROOT = join(import.meta.dirname, "..", "..");
const firefox = JSON.parse(readFileSync(join(ROOT, "extension/manifest.json"), "utf8"));
const load = () => import("../../chrome/build.mjs");

test("the Chrome manifest is Manifest V3 with a side panel, an action and a fixed ID", async () => {
  const {chromeManifest} = await load();
  const manifest = chromeManifest(firefox);
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.browser_specific_settings, undefined);
  assert.equal(manifest.sidebar_action, undefined);
  assert.equal(manifest.browser_action, undefined);
  assert.deepEqual(manifest.background, {service_worker: "background-sw.js"});
  assert.deepEqual(manifest.side_panel, {default_path: "sidebar.html"});
  assert.equal(manifest.action.default_popup, "contexts.html");
  assert.match(manifest.key, /^MIIBIjAN/);
  assert.ok(manifest.permissions.includes("sidePanel"));
  assert.ok(!manifest.permissions.includes("contextualIdentities"));
  assert.ok(Object.values(manifest.icons).every(icon => icon.endsWith(".png")));
  assert.deepEqual(Object.keys(manifest.commands).sort(), [
    "_execute_action",
    "open-command-palette",
    "previous-tab",
    "search-tabs",
    "toggle-sidebar",
  ]);
  assert.equal(manifest.commands._execute_action.suggested_key.default, "Alt+J");
});

test("the sidebar's Firefox shortcut becomes a Chrome command with a key on every platform", async () => {
  const {chromeManifest, SIDEBAR_COMMAND} = await load();
  const commands = chromeManifest(firefox).commands;
  assert.equal(commands[SIDEBAR_COMMAND].description, firefox.commands._execute_sidebar_action.description);
  assert.deepEqual(commands[SIDEBAR_COMMAND].suggested_key, {default: "Alt+Shift+S", mac: "MacCtrl+Command+S"});
});

test("Chrome's four suggested keys leave Go to previous tab without one, and Settings says so", async () => {
  const {chromeManifest, chromeMessages} = await load();
  const commands = chromeManifest(firefox).commands;
  const suggested = Object.keys(commands).filter(name => commands[name].suggested_key);
  assert.deepEqual(suggested.sort(), ["_execute_action", "open-command-palette", "search-tabs", "toggle-sidebar"]);
  assert.deepEqual(commands["previous-tab"], {description: firefox.commands["previous-tab"].description});
  for (const locale of ["en", "pl"]) {
    const messages = JSON.parse(readFileSync(join(ROOT, `extension/_locales/${locale}/messages.json`), "utf8"));
    const {optionsKeyboardShortcutsDescription: text, commandPreviousTab: name} = chromeMessages(messages, locale);
    assert.ok(text.message.includes(name.message), text.message);
  }
});

test("an outdated extension is updated on Chrome's extensions page, not in Firefox's add-ons manager", async () => {
  const {chromeMessages} = await load();
  for (const locale of ["en", "pl"]) {
    const messages = JSON.parse(readFileSync(join(ROOT, `extension/_locales/${locale}/messages.json`), "utf8"));
    const {message} = chromeMessages(messages, locale).error_extensionOutdated;
    assert.match(message, /Chrome.*chrome:\/\/extensions/);
    assert.doesNotMatch(message, /Firefox|Firefoks/);
  }
});

test("Reopen closed tab speaks of no window, as Chrome's covers all of them", async () => {
  const {chromeMessages} = await load();
  for (const locale of ["en", "pl"]) {
    const messages = JSON.parse(readFileSync(join(ROOT, `extension/_locales/${locale}/messages.json`), "utf8"));
    const {error_noClosedTab, commandReopenClosedTabDetail} = chromeMessages(messages, locale);
    for (const {message} of [error_noClosedTab, commandReopenClosedTabDetail])
      assert.doesNotMatch(message, /window|okn/);
  }
});

test("the service worker loads the compatibility layer, then the Firefox background scripts in order", async () => {
  const {serviceWorker} = await load();
  const imported = JSON.parse(`[${serviceWorker(firefox.background.scripts).match(/importScripts\((.*)\);/)[1]}]`);
  assert.deepEqual(imported, ["compat.js", ...firefox.background.scripts]);
});

test("every page loads the compatibility layer before its own scripts", async () => {
  const {withCompat} = await load();
  const html = withCompat(readFileSync(join(ROOT, "extension/sidebar.html"), "utf8"));
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(match => match[1]);
  assert.equal(scripts[0], "compat.js");
  assert.equal(scripts.filter(name => name === "compat.js").length, 1);
  assert.match(html, /<script src="compat.js"><\/script>/, "not deferred, so it runs before the deferred scripts");
  assert.equal(withCompat("<p>no scripts</p>"), "<p>no scripts</p>");
});

test("the build refuses to delete a folder it did not build", async () => {
  const {build} = await load();
  const folder = mkdtempSync(join(tmpdir(), "chrome-out-"));
  writeFileSync(join(folder, "notes.txt"), "keep me");
  try {
    assert.throws(() => build(folder), /not an earlier Chrome build/);
    assert.ok(existsSync(join(folder, "notes.txt")));
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
});
