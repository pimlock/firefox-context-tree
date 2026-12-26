"use strict";

// The install and update commands for the native host, per platform: what they are, that they match the docs, and the
// connection errors that name them. tests/test_client_settings.js covers how Settings lists them.

const assert = require("node:assert/strict");
const {readdirSync, readFileSync} = require("node:fs");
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
    run(
      "({install: HOST_INSTALL, update: HOST_UPDATE, setup: HOST_SETUP, doctor: HOST_DOCTOR, pair: HOST_PAIR, alfred: HOST_PAIR_ALFRED, manifest: HOST_MANIFEST})",
    ),
  );
}

test("Linux installs and updates the host with the documented script; other platforms keep Homebrew", () => {
  for (const platform of ["Linux x86_64", "Linux aarch64"]) {
    assert.deepEqual(hostCommands(platform), {
      install: INSTALL_SCRIPT,
      update: INSTALL_SCRIPT,
      setup: "~/.local/bin/context-tree setup",
      doctor: "~/.local/bin/context-tree doctor",
      pair: "~/.local/bin/context-tree pair",
      alfred: "",
      manifest: "~/.mozilla/native-messaging-hosts/context_tree.json",
    });
  }
  for (const platform of ["MacIntel", "Win32", undefined]) {
    assert.deepEqual(hostCommands(platform), {
      install: "brew install pimlock/tap/context-tree",
      update: "brew upgrade context-tree",
      setup: "context-tree setup",
      doctor: "context-tree doctor",
      pair: "context-tree pair",
      // Alfred runs only on macOS.
      alfred: platform === "MacIntel" ? "context-tree pair alfred" : "",
      manifest: "~/Library/Application Support/Mozilla/NativeMessagingHosts/context_tree.json",
    });
  }
});

test("the commands and manifest paths are the ones the docs and the install script give", () => {
  const docs = read("docs/src/content/docs/integrations/cli-and-read-only.mdx");
  const readme = read("README.md");
  for (const platform of ["Linux x86_64", "MacIntel"]) {
    const {install, update, setup, doctor, manifest} = hostCommands(platform);
    for (const text of [docs, readme]) {
      const lines = text.split("\n").map(line => line.trim());
      assert.ok(lines.includes(install), install);
      assert.ok(lines.includes(setup), setup);
    }
    // A copy button takes the whole block, so each platform has its own.
    assert.ok(readme.includes(`\n\`\`\`sh\n${install}\n${setup}\n\`\`\`\n`), platform);
    assert.ok(docs.includes(manifest), manifest);
    assert.ok(docs.split("\n").includes(doctor), doctor);
    if (platform === "MacIntel") assert.ok(docs.includes(`\`${update}\`, or run the install script again`));
  }
  const script = read("scripts/install.sh");
  assert.ok(script.includes(`#   ${INSTALL_SCRIPT}\n`));
  const folder = script.match(/^bin_dir="\$\{CONTEXT_TREE_BIN_DIR:-\$HOME\/(.+)\}"$/m)[1];
  assert.equal(hostCommands("Linux x86_64").setup, `~/${folder}/context-tree setup`);
});

test("outside macOS no message mentions Alfred: each one that does has a text without it, chosen by host-commands.js", () => {
  const mentions = ["commandConnectLocalClientsDetail", "toolsConnectAnotherHelp", "toolsConnectDescription"];
  for (const locale of ["en", "pl"]) {
    const messages = JSON.parse(read(`extension/_locales/${locale}/messages.json`));
    const found = Object.keys(messages).filter(key => /alfred/i.test(messages[key].message));
    assert.deepEqual(found.sort(), mentions, locale);
    for (const key of mentions) assert.ok(messages[`${key}NoAlfred`], `${locale} ${key}NoAlfred`);
  }
  const pages = readdirSync(join(__dirname, "../extension")).filter(file => /\.(html|js)$/.test(file));
  const code = pages.map(file => read(`extension/${file}`)).join("\n");
  for (const key of mentions) {
    const uses = code.split(`"${key}"`).length - 1;
    const choices = code.match(new RegExp(`HOST_PAIR_ALFRED\\s*\\? t\\("${key}"\\)\\s*: t\\("${key}NoAlfred"\\)`, "g"));
    assert.deepEqual([uses, choices?.length], [1, 1], key);
  }
});

test("the switch that setup, doctor and the docs name is the one in Settings, and the palette has the command", () => {
  const messages = JSON.parse(read("extension/_locales/en/messages.json"));
  const label = messages.toolsConnect.message;
  const page = messages.optionsTools.message;
  const command = messages.commandConnectLocalClients.message;
  const tools = read("extension/options.html").split('<section id="tools"')[1].split("</section>")[0];
  assert.match(tools, /<h1 [^>]*data-i18n="optionsTools"/);
  const row = tools.split("<label").find(part => part.includes('id="bridge-enabled"'));
  assert.ok(row.includes('data-i18n="toolsConnect"'), "the switch's label");
  assert.ok(read("native-rs/src/setup.rs").includes(`turn on “${label}” in Context Tree Settings → ${page}`));

  const docs = join(__dirname, "../docs/src/content/docs");
  const texts = [
    "README.md",
    "scripts/install.sh",
    ...["alfred", "native-rs/src"].flatMap(folder =>
      readdirSync(join(__dirname, "..", folder)).map(file => `${folder}/${file}`),
    ),
    ...readdirSync(docs, {recursive: true})
      // Its table of settings names the commands in a column. test_docs_settings.js checks it.
      .filter(file => file.endsWith(".mdx") && file !== "reference/settings.mdx")
      .map(file => `docs/src/content/docs/${file}`),
  ];
  let named = 0;
  for (const file of texts) {
    for (const line of read(file).split("\n")) {
      if (line.includes(command)) assert.match(line, new RegExp(`palette has \\*\\*${command}\\*\\*`), file);
      const [, control, place] = line.match(/turn on \*\*(Let .+?)\*\* in \*\*(.+?)\*\*/) ?? [];
      if (!control) continue;
      assert.equal(control, label, file);
      assert.match(place, new RegExp(`Settings → ${page}$`), file);
      named++;
    }
  }
  assert.equal(named, 1, "the page about the command");
});

test("setup and doctor say where the switch is, for a Settings page in another language", () => {
  const ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth"];
  const html = read("extension/options.html");
  const nav = html.split('<nav class="settings-nav"')[1].split("</nav>")[0];
  const pages = [...nav.matchAll(/<a href="#([\w-]+)"/g)].map(match => match[1]);
  const tools = html.split('<section id="tools"')[1].split('<section id="review-section"')[0];
  const switches = [...tools.matchAll(/<input id="([\w-]+)"[^>]*role="switch"/g)].map(match => match[1]);
  const [page, control] = [pages.indexOf("tools"), switches.indexOf("bridge-enabled")].map(index => ordinals[index]);
  const place = `If Settings is in another language, the switch is the ${control} one on its ${page} page.`;
  assert.ok(read("native-rs/src/setup.rs").includes(`"${place}"`), place);
  assert.ok(read("tests/bridge_fixture.py").includes(`"${place}"`), place);
});

test("connection errors name the platform's command and manifest, in English and Polish", async () => {
  const errors = async (platform, {protocols, silent} = {}) => {
    const firefox = createFirefox();
    // The host gets 6 seconds to start; a silent one does not need them here.
    const setTimeout = (callback, ms) => globalThis.setTimeout(callback, silent && ms === 6000 ? 0 : ms);
    const h = loadBackground(firefox, {globals: {navigator: {platform}, setTimeout}});
    await h.idle();
    await settle();
    const port = fakePort();
    firefox.browser.runtime.connectNative = () => port;
    const connection = h.call("connectBridge");
    if (protocols) port.onMessage.fire({type: "hello", protocols, hostVersion: "0.1.0"});
    else if (!silent) {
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
    assert.ok(text.includes("`~/.local/bin/context-tree doctor`"), text);
    assert.doesNotMatch(text, /brew|Library|`context-tree/);
  }
  for (const text of await errors("Linux x86_64", {protocols: [2]})) {
    assert.ok(text.includes(`\`${INSTALL_SCRIPT}\``), text);
    assert.ok(text.includes("`~/.local/bin/context-tree setup`"), text);
    assert.doesNotMatch(text, /brew|`context-tree/);
  }
  for (const text of await errors("Linux x86_64", {silent: true})) {
    assert.ok(text.includes("`~/.local/bin/context-tree doctor`"), text);
    assert.doesNotMatch(text, /`context-tree/);
  }
  const [missing] = await errors("MacIntel");
  assert.equal(
    missing,
    'Firefox could not find a Context Tree host for this extension. Install it with `brew install pimlock/tap/context-tree`, then run `context-tree setup`. If it is installed, ~/Library/Application Support/Mozilla/NativeMessagingHosts/context_tree.json must list "context-tree@pimlock.github.io" in allowed_extensions; `context-tree doctor` checks this.',
  );
  const [outdated] = await errors("MacIntel", {protocols: [2]});
  assert.equal(outdated, "Update the local host with `brew upgrade context-tree`, then run `context-tree setup`.");
  const [silent] = await errors("MacIntel", {silent: true});
  assert.equal(silent, "The local host did not start. Run `context-tree doctor` to check the installation.");
});

test("no page or message names a context-tree command except through host-commands.js", () => {
  const extension = join(__dirname, "../extension");
  const files = readdirSync(extension, {recursive: true}).filter(file => /\.(js|html|json)$/.test(file));
  const naming = files.filter(file =>
    /context-tree (setup|doctor|pair)\b/.test(readFileSync(join(extension, file), "utf8")),
  );
  assert.deepEqual(naming, []);
});
