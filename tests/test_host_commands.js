"use strict";

// The install and update commands for the native host, per platform: what they are, that they match the docs, and the
// connection errors that name them. tests/test_client_settings.js covers how Settings lists them.

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {createFirefox, loadBackground, loadScript, settle} = require("./helpers/firefox");
const {fakeI18n} = require("./helpers/i18n");
const {fakePort} = require("./helpers/native");

const INSTALL_SCRIPT = "curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh";
const read = file => readFileSync(join(__dirname, "..", file), "utf8");

function hostCommands(platform) {
  const {run} = loadScript("host-commands.js", {navigator: {platform}});
  return structuredClone(
    run("({install: HOST_INSTALL, update: HOST_UPDATE, setup: HOST_SETUP, manifest: HOST_MANIFEST})"),
  );
}

test("Linux installs and updates the host with the documented script; other platforms keep Homebrew", () => {
  for (const platform of ["Linux x86_64", "Linux aarch64"]) {
    assert.deepEqual(hostCommands(platform), {
      install: INSTALL_SCRIPT,
      update: INSTALL_SCRIPT,
      setup: "~/.local/bin/context-tree setup",
      manifest: "~/.mozilla/native-messaging-hosts/context_tree.json",
    });
  }
  for (const platform of ["MacIntel", "Win32", undefined]) {
    assert.deepEqual(hostCommands(platform), {
      install: "brew install pimlock/tap/context-tree",
      update: "brew upgrade context-tree",
      setup: "context-tree setup",
      manifest: "~/Library/Application Support/Mozilla/NativeMessagingHosts/context_tree.json",
    });
  }
});

test("the commands and manifest paths are the ones the docs and the install script give", () => {
  const docs = read("docs/src/content/docs/integrations/cli-and-read-only.mdx");
  const readme = read("README.md");
  for (const platform of ["Linux x86_64", "MacIntel"]) {
    const {install, update, setup, manifest} = hostCommands(platform);
    for (const text of [docs, readme]) {
      const lines = text.split("\n").map(line => line.trim());
      assert.ok(lines.includes(install), install);
      assert.ok(lines.includes(setup), setup);
    }
    // A copy button takes the whole block, so each platform has its own.
    assert.ok(readme.includes(`\n\`\`\`sh\n${install}\n${setup}\n\`\`\`\n`), platform);
    assert.ok(docs.includes(manifest), manifest);
    if (platform === "MacIntel") assert.ok(docs.includes(`\`${update}\`, or run the install script again`));
  }
  const script = read("scripts/install.sh");
  assert.ok(script.includes(`#   ${INSTALL_SCRIPT}\n`));
  const folder = script.match(/^bin_dir="\$\{CONTEXT_TREE_BIN_DIR:-\$HOME\/(.+)\}"$/m)[1];
  assert.equal(hostCommands("Linux x86_64").setup, `~/${folder}/context-tree setup`);
});

test("connection errors name the platform's command and manifest, in English and Polish", async () => {
  const errors = async (platform, protocols) => {
    const firefox = createFirefox();
    const h = loadBackground(firefox, {globals: {navigator: {platform}}});
    await h.idle();
    await settle();
    const port = fakePort();
    firefox.browser.runtime.connectNative = () => port;
    const connection = h.call("connectBridge");
    if (protocols) port.onMessage.fire({type: "hello", protocols, hostVersion: "0.1.0"});
    else {
      port.error = {message: "No such native application context_tree"};
      port.onDisconnect.fire(port);
    }
    const reply = structuredClone(await connection);
    // The background's own English text, then what each language's pages show for it.
    return [
      reply.error,
      ...["en", "pl"].map(locale => {
        const page = loadScript([], {browser: {i18n: fakeI18n(locale)}});
        page.sandbox.reply = reply;
        return page.run("replyError(reply)");
      }),
    ];
  };

  for (const text of await errors("Linux x86_64")) {
    assert.ok(text.includes(`\`${INSTALL_SCRIPT}\``), text);
    assert.ok(text.includes("~/.mozilla/native-messaging-hosts/context_tree.json"), text);
    assert.ok(text.includes("`~/.local/bin/context-tree setup`"), text);
    assert.doesNotMatch(text, /brew|Library|`context-tree setup`/);
  }
  for (const text of await errors("Linux x86_64", [2])) {
    assert.ok(text.includes(`\`${INSTALL_SCRIPT}\``), text);
    assert.ok(text.includes("`~/.local/bin/context-tree setup`"), text);
    assert.doesNotMatch(text, /brew|`context-tree setup`/);
  }
  const [missing] = await errors("MacIntel");
  assert.equal(
    missing,
    'Firefox could not find a Context Tree host for this extension. Install it with `brew install pimlock/tap/context-tree`, then run `context-tree setup`. If it is installed, ~/Library/Application Support/Mozilla/NativeMessagingHosts/context_tree.json must list "context-tree@pimlock.github.io" in allowed_extensions; `context-tree doctor` checks this.',
  );
  const [outdated] = await errors("MacIntel", [2]);
  assert.equal(outdated, "Update the local host with `brew upgrade context-tree`, then run `context-tree setup`.");
});
