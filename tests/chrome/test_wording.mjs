// The Chrome build names Firefox only in texts that are about Firefox itself. A new text that names it needs a version for
// Chrome in chrome/messages.json, or, if Chrome never shows it, a reason here.
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import vm from "node:vm";
import {chromeErrors, chromeMessages} from "../../chrome/build.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const read = file => readFileSync(join(ROOT, file), "utf8");
const LOCALES = readdirSync(join(ROOT, "extension/_locales"));
const messagesOf = locale => JSON.parse(read(`extension/_locales/${locale}/messages.json`));
// Also "Firefoksa" and Mozilla's names for its own things.
const FIREFOX = /Firefo(x|ks)|Mozilla|about:addons|add-ons manager|menedżer\w* dodatków/i;

const PERMISSION = "Firefox's own permission to share tab data. Chrome has none, so nothing asks for it";
const CONTAINERS = "containers, which Chrome does not have";
const MENU_KEYS = "keys that Firefox's menus take. chrome/menu-keys.js finds none";
// Texts that Chrome never shows, by message key without its plural form.
const NOT_IN_CHROME = {
  clientFirefoxAsks: PERMISSION,
  clientNotPaired: PERMISSION,
  commandAllowToolDataDetail: PERMISSION,
  dataConsentAllow: PERMISSION,
  dataConsentRefused: PERMISSION,
  dataConsentText: PERMISSION,
  error_dataNotAllowed: PERMISSION,
  containersLost: CONTAINERS,
  error_containerPages: CONTAINERS,
  optionsMenuKeys: MENU_KEYS,
  welcomeTabsTitle: "the step about Firefox's own tab bar, which welcome.js leaves out in Chrome",
};
const withoutForm = key => key.replace(/_(zero|one|two|few|many|other)$/, "");

test("a message of the Chrome build names Firefox only if Chrome never shows it", () => {
  for (const locale of LOCALES) {
    const messages = chromeMessages(messagesOf(locale), locale);
    const naming = Object.keys(messages).filter(key => FIREFOX.test(messages[key].message));
    const missing = naming.filter(key => !Object.hasOwn(NOT_IN_CHROME, withoutForm(key)));
    assert.deepEqual(missing, [], `${locale}: give these a text in chrome/messages.json`);
    const named = new Set(naming.map(withoutForm));
    const stale = Object.keys(NOT_IN_CHROME).filter(key => !named.has(key));
    assert.deepEqual(stale, [], `${locale}: these name Firefox no more`);
  }
});

test("the English errors that tools get are Chrome's too, with the same parameters", () => {
  const load = source => vm.runInNewContext(`${source}; ERROR_MESSAGES`);
  const source = read("extension/errors.js");
  const [firefox, chrome] = [load(source), load(chromeErrors(source, messagesOf("en")))];
  assert.deepEqual(Object.keys(chrome), Object.keys(firefox));
  const naming = Object.keys(chrome).filter(code => FIREFOX.test(chrome[code]));
  assert.deepEqual(
    naming.filter(code => !Object.hasOwn(NOT_IN_CHROME, `error_${code}`)),
    [],
  );
  const parameters = text => [...new Set(text.match(/\$\d/g))];
  for (const code of Object.keys(chrome)) {
    const extra = parameters(chrome[code]).filter(name => !parameters(firefox[code]).includes(name));
    assert.deepEqual(extra, [], code);
    assert.doesNotMatch(chrome[code], /\$[A-Z]/, code);
  }
  assert.equal(chrome.moveFailed, 'Chrome could not move "$1".');
  assert.throws(() => chromeErrors("const OTHER = {};", {}), /no ERROR_MESSAGES/);
});

// The errors above, and the files that chrome/ replaces.
const CHECKED_ELSEWHERE = ["errors.js", "host-commands.js", "menu-keys.js"];

// A name such as askFirefox has no word break before "Firefox", so every match outside of comments is in a text.
const withoutComments = source =>
  source
    .replace(/<!--.*?-->|^\s*\/\*.*?\*\//gms, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\s\/\/ .*$/gm, "");

test("no page or script of the Chrome build has a text of its own that names Firefox", () => {
  const naming = readdirSync(join(ROOT, "extension"))
    .filter(file => /\.(html|js)$/.test(file) && !CHECKED_ELSEWHERE.includes(file))
    .concat("../chrome/compat.js", "../chrome/host-commands.js", "../chrome/menu-keys.js")
    .flatMap(file => {
      const lines = withoutComments(read(join("extension", file))).split("\n");
      return lines.filter(line => /\b(Firefox|Mozilla)\b/.test(line)).map(line => `${file}: ${line.trim()}`);
    });
  assert.deepEqual(naming, []);
});
