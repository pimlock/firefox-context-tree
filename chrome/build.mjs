// Builds the Chrome (Manifest V3) extension from extension/: node chrome/build.mjs [--out DIR]
// Needs rsvg-convert (librsvg) for the PNG icons Chrome requires.
import {execFileSync} from "node:child_process";
import {cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {parseArgs} from "node:util";
import {runInNewContext} from "node:vm";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = join(ROOT, "extension");
// Fixes the unpacked extension's ID to dlnnjcldaipfcbliieliajbkgbbkhfpb, which the native host manifest allows.
const PUBLIC_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAsvfr/5cq6eJOyL0hR4Z7vDxkld+j9SBzmw9Y1wmrKE6ETwph2R2EbCBqWT7rP67boUBWvxoX3hXveVw3EYch5RYBV+/6AfV/tQGj7u50Puijx7S2Ze9l7i8NQnt4mOZ4W0ufyTlxEPRNEy8LXDVMyh/G3uqKs0sJsDzbkGvC1NBQ9hz+/EDPNMehDHxnnQca5hRB51jRa2YLO6fNTU7FOY4+IpIOiMANvwy/u+mfteVCPG+1IaiHBDrI8iTmAlx5C3QV9iXpKkQHE0L475tuSW7jCt3rg1773s7tzY9LtCesC0WOQBdqpww62PmS4yhf6gCkgbxfti7cTJW/4acLbwIDAQAB";
const ICON_SIZES = [16, 32, 48, 128];
const ACTION_ICON_SIZES = [16, 24, 32];
// Firefox toggles the sidebar itself through _execute_sidebar_action; Chrome needs an ordinary command that
// compat.js answers by opening the side panel.
export const SIDEBAR_COMMAND = "toggle-sidebar";
// Firefox has Alt+Shift+L instead, since its History menu takes Alt+Shift+S on Windows and Linux. Chrome has no menu bar.
const SIDEBAR_KEY = "Alt+Shift+S";
// Chrome takes at most four suggested keys, so this command has none until the user sets one.
export const KEYLESS_COMMAND = "previous-tab";

export function chromeManifest(firefox) {
  const {
    browser_specific_settings: _gecko,
    background,
    sidebar_action,
    browser_action,
    commands,
    manifest_version: _version,
    permissions,
    ...rest
  } = firefox;
  const {_execute_browser_action, _execute_sidebar_action, ...otherCommands} = commands;
  const {browser_style: _style, default_area: _area, default_icon: _icon, ...action} = browser_action;
  return {
    ...rest,
    manifest_version: 3,
    key: PUBLIC_KEY,
    minimum_chrome_version: "127",
    icons: Object.fromEntries(ICON_SIZES.map(size => [size, `icons/icon-${size}.png`])),
    permissions: [...permissions.filter(name => name !== "contextualIdentities"), "sidePanel", "unlimitedStorage"],
    background: {service_worker: "background-sw.js"},
    side_panel: {default_path: sidebar_action.default_panel},
    action: {
      ...action,
      default_icon: Object.fromEntries(ACTION_ICON_SIZES.map(size => [size, `icons/contexts-${size}.png`])),
    },
    commands: {
      _execute_action: _execute_browser_action,
      ...otherCommands,
      [KEYLESS_COMMAND]: {description: commands[KEYLESS_COMMAND].description},
      [SIDEBAR_COMMAND]: {
        ..._execute_sidebar_action,
        suggested_key: {..._execute_sidebar_action.suggested_key, default: SIDEBAR_KEY},
      },
    },
  };
}

export function serviceWorker(scripts) {
  return `"use strict";\nimportScripts(${["compat.js", ...scripts].map(name => JSON.stringify(name)).join(", ")});\n`;
}

// compat.js has to run before the page's own scripts, which are all deferred.
export function withCompat(html) {
  if (!html.includes("<script")) return html;
  return html.replace(/(\s*)<script /, '$1<script src="compat.js"></script>$1<script ');
}

// The locale's messages, with the texts from chrome/messages.json where Firefox's are wrong for Chrome.
export function chromeMessages(messages, locale) {
  const texts = JSON.parse(readFileSync(join(ROOT, "chrome", "messages.json"), "utf8"))[locale];
  if (!texts) throw new Error(`chrome/messages.json has no Chrome text for ${locale}`);
  const changed = {...messages};
  for (const [key, message] of Object.entries(texts)) {
    if (!messages[key]) throw new Error(`chrome/messages.json changes ${key}, which is not in extension/_locales`);
    changed[key] = {...messages[key], message};
  }
  return changed;
}

// errors.js with Chrome's English texts. Tools and the command line get these, not the locale's messages.
export function chromeErrors(source, messages) {
  const table = /(const ERROR_MESSAGES = Object\.freeze\()(\{.*?\n\})(\);\n)/s;
  if (!table.test(source)) throw new Error("extension/errors.js has no ERROR_MESSAGES to change");
  const own = JSON.parse(readFileSync(join(ROOT, "chrome", "messages.json"), "utf8")).en;
  return source.replace(table, (_, start, object, end) => {
    const errors = runInNewContext(`(${object})`);
    for (const code of Object.keys(errors)) {
      const {placeholders} = messages[`error_${code}`] ?? {};
      const text = own[`error_${code}`];
      if (text) errors[code] = text.replace(/\$(\w+)\$/g, (_, name) => placeholders[name.toLowerCase()].content);
    }
    return `${start}${JSON.stringify(errors, null, 2)}${end}`;
  });
}

function renderIcon(svg, size, png) {
  execFileSync("rsvg-convert", ["-w", String(size), "-h", String(size), "-o", png, svg]);
}

function renderIcons(out) {
  for (const size of ICON_SIZES) renderIcon(join(SOURCE, "icon.svg"), size, join(out, `icons/icon-${size}.png`));
  for (const size of ACTION_ICON_SIZES) {
    renderIcon(join(SOURCE, "contexts.svg"), size, join(out, `icons/contexts-${size}.png`));
  }
}

// The build replaces its output folder, so it only ever deletes an empty folder or one it built before.
function clearOutput(out) {
  if (existsSync(out) && readdirSync(out).length && !existsSync(join(out, "background-sw.js"))) {
    throw new Error(`${out} is not empty and not an earlier Chrome build; choose another --out`);
  }
  rmSync(out, {recursive: true, force: true});
}

export function build(out) {
  clearOutput(out);
  cpSync(SOURCE, out, {recursive: true});
  for (const file of ["compat.js", "host-commands.js", "keep-keyboard.js", "menu-keys.js", "site-icons.js"])
    cpSync(join(ROOT, "chrome", file), join(out, file));
  for (const locale of readdirSync(join(out, "_locales"))) {
    const file = join(out, "_locales", locale, "messages.json");
    const messages = chromeMessages(JSON.parse(readFileSync(file, "utf8")), locale);
    writeFileSync(file, `${JSON.stringify(messages, null, 2)}\n`);
  }
  const english = JSON.parse(readFileSync(join(SOURCE, "_locales/en/messages.json"), "utf8"));
  writeFileSync(join(out, "errors.js"), chromeErrors(readFileSync(join(SOURCE, "errors.js"), "utf8"), english));
  const firefox = JSON.parse(readFileSync(join(SOURCE, "manifest.json"), "utf8"));
  writeFileSync(join(out, "manifest.json"), `${JSON.stringify(chromeManifest(firefox), null, 2)}\n`);
  writeFileSync(join(out, "background-sw.js"), serviceWorker(firefox.background.scripts));
  for (const name of readdirSync(out).filter(file => file.endsWith(".html"))) {
    writeFileSync(join(out, name), withCompat(readFileSync(join(out, name), "utf8")));
  }
  mkdirSync(join(out, "icons"));
  renderIcons(out);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const {values} = parseArgs({options: {out: {type: "string", default: join(ROOT, "dist", "chrome")}}});
  console.log(build(resolve(values.out)));
}
