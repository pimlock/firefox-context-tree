// What the Chrome build says about the native host: Chrome's own manifest folder, and nothing that only works for Firefox.
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import vm from "node:vm";
import {chromeMessages} from "../../chrome/build.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const read = file => readFileSync(join(ROOT, file), "utf8");
const messagesOf = locale => JSON.parse(read(`extension/_locales/${locale}/messages.json`));

function hostCommands(file, platform) {
  const context = vm.createContext({navigator: {platform}});
  vm.runInContext(read(file), context);
  return {
    ...vm.runInContext(
      "({install: HOST_INSTALL, update: HOST_UPDATE, setup: HOST_SETUP, doctor: HOST_DOCTOR, pair: HOST_PAIR, alfred: HOST_PAIR_ALFRED, manifest: HOST_MANIFEST})",
      context,
    ),
  };
}

// https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging#native-messaging-host-location
test("the Chrome build installs the host as Firefox's does, but names Chrome's manifest and no setup or doctor", () => {
  for (const [platform, manifest] of [
    ["Linux x86_64", "~/.config/google-chrome/NativeMessagingHosts/context_tree.json"],
    ["MacIntel", "~/Library/Application Support/Google/Chrome/NativeMessagingHosts/context_tree.json"],
  ]) {
    const {install, update, pair, alfred} = hostCommands("extension/host-commands.js", platform);
    assert.deepEqual(hostCommands("chrome/host-commands.js", platform), {
      install,
      update,
      setup: "",
      doctor: "",
      pair,
      alfred,
      manifest,
    });
    assert.ok(read("chrome/README.md").includes(manifest), manifest);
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
      assert.doesNotMatch(chrome[key].message, /Firefox connects|Firefox could not|allowed_extensions|doctor/, key);
      for (const [, name] of chrome[key].message.matchAll(/\$(\w+)\$/g)) {
        assert.ok(chrome[key].placeholders?.[name.toLowerCase()], `${locale} ${key} $${name}$`);
      }
    }
    for (const key of ["error_hostDidNotStart", "bridgeCheckHelp"]) {
      assert.ok(changed.includes(key), `${locale} ${key} names doctor, which checks only Firefox`);
    }
    // Firefox's host and every Chrome profile's share one lock, and the reply does not say who holds it.
    assert.match(
      chrome.bridgeStateAnotherHost.message,
      {en: /another browser or profile/, pl: /innej przeglądarki lub innego profilu/}[locale],
    );
    assert.doesNotMatch(chrome.bridgeStateAnotherHost.message, /Firefo/);
    assert.match(chrome.error_hostNotFound.message, /chrome-extension:\/\/\$EXTENSION\$\/.*allowed_origins/);
  }
  assert.deepEqual(keys.pl, keys.en);
  assert.throws(() => chromeMessages(messagesOf("en"), "xx"), /no Chrome text for xx/);
  assert.throws(() => chromeMessages({}, "en"), /not in extension/);
});
