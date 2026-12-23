// What the Chrome build says about the native host: the commands and the manifest folder of the browser that runs it.
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import vm from "node:vm";
import {chromeMessages} from "../../chrome/build.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const read = file => readFileSync(join(ROOT, file), "utf8");
const messagesOf = locale => JSON.parse(read(`extension/_locales/${locale}/messages.json`));

// Chromium has no brand of its own besides Chromium; the made-up one changes with the version.
const CHROMIUM = ["Chromium", "Not;A=Brand"];
const CHROME = ["Google Chrome", "Not_A Brand", "Chromium"];

function hostCommands(file, platform, brands) {
  const userAgentData = brands && {brands: brands.map(brand => ({brand, version: "140"}))};
  const context = vm.createContext({navigator: {platform, userAgentData}});
  vm.runInContext(read(file), context);
  return {
    ...vm.runInContext(
      "({install: HOST_INSTALL, update: HOST_UPDATE, setup: HOST_SETUP, doctor: HOST_DOCTOR, pair: HOST_PAIR, alfred: HOST_PAIR_ALFRED, manifest: HOST_MANIFEST})",
      context,
    ),
  };
}

// https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging#native-messaging-host-location
test("the Chrome build installs the host as Firefox's does, but registers, sets up and names the browser that is running", () => {
  const rust = read("native-rs/src/browser.rs");
  for (const [platform, brands, browser, manifest] of [
    ["Linux x86_64", CHROME, "chrome", "~/.config/google-chrome/NativeMessagingHosts/context_tree.json"],
    ["Linux x86_64", CHROMIUM, "chromium", "~/.config/chromium/NativeMessagingHosts/context_tree.json"],
    [
      "MacIntel",
      CHROME,
      "chrome",
      "~/Library/Application Support/Google/Chrome/NativeMessagingHosts/context_tree.json",
    ],
    ["MacIntel", CHROMIUM, "chromium", "~/Library/Application Support/Chromium/NativeMessagingHosts/context_tree.json"],
  ]) {
    const firefox = hostCommands("extension/host-commands.js", platform);
    assert.deepEqual(hostCommands("chrome/host-commands.js", platform, brands), {
      ...firefox,
      // Homebrew registers nothing, so only the script needs the browser.
      install: firefox.install.replace(/\| sh$/, `| sh -s -- --browser ${browser}`),
      update: firefox.update.replace(/\| sh$/, `| sh -s -- --browser ${browser}`),
      setup: `${firefox.setup} --browser ${browser}`,
      doctor: `${firefox.doctor} --browser ${browser}`,
      manifest,
    });
    assert.ok(read("chrome/README.md").includes(manifest), manifest);
    assert.ok(read("chrome/README.md").includes(`context-tree setup --browser ${browser}`), browser);
    assert.ok(rust.includes(`" --browser ${browser}"`), browser);
    const folder = manifest.replace(/^~\/(\.config|Library\/Application Support)\/|\/context_tree\.json$/g, "");
    assert.ok(rust.includes(`"${folder}"`), `setup writes to ${folder}`);
  }
});

test("a browser with a brand of its own, or with none to read, counts as Chrome", () => {
  for (const brands of [["Brave", ...CHROMIUM], ["Chromium", "Microsoft Edge", "Not A(Brand"], [], undefined]) {
    assert.match(
      hostCommands("chrome/host-commands.js", "Linux x86_64", brands).setup,
      /--browser chrome$/,
      `${brands}`,
    );
  }
  for (const madeUp of ["Not_A Brand", "Not/A)Brand", " Not A;Brand", "Not(A:Brand"]) {
    const {setup} = hostCommands("chrome/host-commands.js", "Linux x86_64", [madeUp, "Chromium"]);
    assert.match(setup, /--browser chromium$/, madeUp);
  }
});

// Released hosts up to 0.27.0 reject the option. The palette shows an error without the help that Settings has below it.
test("every text that gives a command with --browser says which context-tree has the option", () => {
  for (const locale of readdirSync(join(ROOT, "extension/_locales"))) {
    const chrome = chromeMessages(messagesOf(locale), locale);
    const giving = Object.keys(chrome).filter(key => /\$(SETUP|DOCTOR)\$/.test(chrome[key].message));
    assert.deepEqual(
      giving.sort(),
      ["error_hostAlreadyRunning", "error_hostDidNotStart", "error_hostNotFound", "error_hostOutdated"],
      locale,
    );
    for (const key of [...giving, "bridgeCheckHelp"]) assert.match(chrome[key].message, /0\.27\.0/, `${locale} ${key}`);
  }
});

test("every language gets Chrome's text for the host, with only the placeholders the message has", () => {
  const keys = {};
  for (const locale of readdirSync(join(ROOT, "extension/_locales"))) {
    const messages = messagesOf(locale);
    const chrome = chromeMessages(messages, locale);
    const changed = Object.keys(chrome).filter(key => chrome[key].message !== messages[key]?.message);
    keys[locale] = changed.sort();
    assert.deepEqual(Object.keys(chrome), Object.keys(messages), "it adds no messages");
    for (const key of changed) {
      assert.doesNotMatch(chrome[key].message, /Firefox|allowed_extensions/, key);
      for (const [, name] of chrome[key].message.matchAll(/\$(\w+)\$/g)) {
        assert.ok(chrome[key].placeholders?.[name.toLowerCase()], `${locale} ${key} $${name}$`);
      }
    }
    // The rest of the help for a host that does not connect is Firefox's, so it may not name Firefox.
    for (const key of [
      "bridgeUpdateHostHelp",
      "error_hostAlreadyRunning",
      "error_hostFolderNotPrivate",
      "error_hostNotASocket",
      "error_hostNoPermission",
      "error_hostFileError",
      "bridgeCheckHelp",
      "bridgeStateFailed",
      "error_hostDidNotStart",
      "error_hostOutdated",
    ]) {
      assert.doesNotMatch(chrome[key].message, /Firefo/, `${locale} ${key}`);
    }
    assert.match(chrome.error_hostNotFound.message, /chrome-extension:\/\/\$EXTENSION\$\/.*allowed_origins/);
  }
  assert.deepEqual(keys.pl, keys.en);
  assert.throws(() => chromeMessages(messagesOf("en"), "xx"), /no Chrome text for xx/);
  assert.throws(() => chromeMessages({}, "en"), /not in extension/);
});
