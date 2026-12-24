// Chrome has its own errors for a native host it cannot start. Settings shows the "not installed" help for both, with
// the commands and the manifest folder of the browser that runs, and connects once `setup` registered the host. When
// another host holds the lock, Settings does not say which browser that host is for, but `doctor` does.
import {spawn} from "node:child_process";
import {chmodSync, existsSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";

const SCRIPT = "curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh -s -- --browser chromium";
const SETUP = "~/.local/bin/context-tree setup --browser chromium";
// Before a host has said which command starts it.
const DOCTOR = "~/.local/bin/context-tree doctor --browser chromium";

const NEWER_HOST = `#!${process.execPath}
const message = Buffer.from(JSON.stringify({type: "hello", protocols: [4], hostVersion: "9.0.0"}));
const length = Buffer.alloc(4);
length.writeUInt32LE(message.length);
process.stdout.write(Buffer.concat([length, message]));
process.stdin.resume();
`;

export default async function hostNotFound(ctx) {
  const {assert, log} = ctx;
  const registration = JSON.parse(readFileSync(ctx.hostManifest, "utf8"));
  const settings = await ctx.openExtensionPage("options.html#tools", {width: 1200, height: 900});
  const waitForState = state =>
    settings.waitForFunction(value => document.querySelector("#settings-main").dataset.bridge === value, {}, state);
  const reconnect = async () => {
    await settings.evaluate(() => browser.runtime.sendMessage({bridge: "disconnect"}));
    await waitForState("off");
    await settings.click("#bridge-enabled");
  };
  const chromeError = () =>
    settings.evaluate(
      () =>
        new Promise(done => {
          // biome-ignore lint/correctness/noUndeclaredVariables: this runs in the Chrome page.
          const {runtime} = chrome;
          runtime.connectNative("context_tree").onDisconnect.addListener(() => done(runtime.lastError?.message));
        }),
    );

  async function check(name, error) {
    const shown = await chromeError();
    log(`${name}: Chrome's error`, shown);
    assert.equal(shown, error);
    await reconnect();
    await waitForState("notInstalled");
    const commands = await settings.$$eval("#bridge-commands code", items => items.map(item => item.textContent));
    const message = await ctx.text(settings, "#bridge-state");
    const help = await ctx.text(settings, "#bridge-help");
    log(name, {commands, message, help});
    assert.deepEqual(commands, [SCRIPT, SETUP]);
    assert.ok(message.includes(`\`${SETUP}\``) && message.includes(`\`${DOCTOR}\``), message);
    assert.match(message, /^Chrome could not find a Context Tree host for this extension\./);
    assert.doesNotMatch(message, /not installed/, "the message is there once");
    assert.match(message, /needs context-tree newer than 0\.27\.0/);
    assert.ok(message.includes("~/.config/chromium/NativeMessagingHosts/context_tree.json"), message);
    assert.ok(message.includes(`"${registration.allowed_origins[0]}" in allowed_origins`), message);
    assert.doesNotMatch(`${message} ${help}`, /Firefox|\.mozilla|google-chrome|allowed_extensions/);
    await ctx.shot(settings, name);
    await settings.setViewport({width: 420, height: 900});
    const cut = await settings.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll("#bridge-state, #bridge-commands .command *")]
        .filter(part => part.scrollWidth > part.clientWidth + 1 && part.clientWidth)
        .map(part => part.textContent.slice(0, 60)),
    );
    await ctx.shot(settings, `${name}-narrow`);
    await settings.setViewport({width: 1200, height: 900});
    assert.deepEqual(cut, [], "nothing is cut off or overflows in a narrow window");
  }

  rmSync(ctx.hostManifest);
  await check("not-found", "Specified native messaging host not found.");
  writeFileSync(
    ctx.hostManifest,
    JSON.stringify({...registration, allowed_origins: [`chrome-extension://${"a".repeat(32)}/`]}),
  );
  await check("forbidden", "Access to the specified native messaging host is forbidden.");

  // A host that starts and stops.
  writeFileSync(ctx.hostManifest, JSON.stringify({...registration, path: "/bin/true"}));
  await reconnect();
  await waitForState("failed");
  const failed = await ctx.text(settings, "#bridge-help");
  log("failed", failed);
  assert.deepEqual(await settings.$$eval("#bridge-commands code", items => items.map(item => item.textContent)), [
    DOCTOR,
  ]);
  assert.match(failed, /If it rejects --browser, update context-tree/);
  assert.doesNotMatch(`${await ctx.text(settings, "#bridge-state")} ${failed}`, /Firefox/);
  await ctx.shot(settings, "failed");

  // A host that speaks only a protocol this extension does not know yet.
  const newer = join(ctx.outDir, "newer-host.mjs");
  writeFileSync(newer, NEWER_HOST);
  chmodSync(newer, 0o755);
  writeFileSync(ctx.hostManifest, JSON.stringify({...registration, path: newer}));
  await reconnect();
  await waitForState("extensionOutdated");
  const outdated = await ctx.text(settings, "#bridge-state");
  log("extension outdated", outdated);
  await ctx.shot(settings, "extension-outdated");
  assert.match(outdated, /Chrome’s extensions page \(chrome:\/\/extensions\)/);
  assert.doesNotMatch(outdated, /Firefox/);

  // A host for another browser: this one was started with Firefox's arguments.
  writeFileSync(ctx.hostManifest, JSON.stringify(registration));
  await settings.evaluate(() => browser.runtime.sendMessage({bridge: "disconnect"}));
  await waitForState("off");
  const other = spawn(registration.path, ["context_tree.json", "context-tree@pimlock.github.io"], {
    // No extension answers behind this host, so `doctor` need not wait 30 seconds for one.
    env: {...process.env, ...ctx.hostEnv, CONTEXT_TREE_TIMEOUT_MS: "500"},
    stdio: ["pipe", "pipe", "inherit"],
  });
  const closed = new Promise(done => other.once("exit", done));
  try {
    const ready = new Promise((done, fail) => {
      let output = "";
      other.stdout.on("data", data => {
        output += data;
        if (output.includes('"ready"')) done();
      });
      closed.then(() => fail(new Error(`the other host stopped: ${output}`)));
    });
    const accept = Buffer.from(JSON.stringify({type: "accept", protocol: 3, extensionVersion: "1.0.0"}));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(accept.length);
    other.stdin.write(Buffer.concat([length, accept]));
    await ready;
    await settings.click("#bridge-enabled");
    await waitForState("anotherHost");
    const running = `${await ctx.text(settings, "#bridge-state")} ${await ctx.text(settings, "#bridge-help")}`;
    log("another host", running);
    const sentence = `host is running (PID ${other.pid}), probably for another browser or profile.`;
    assert.equal(running.split(sentence).length, 2, `once: ${running}`);
    assert.doesNotMatch(running, /already running/);
    assert.ok(
      running.includes(
        `\`${registration.path} doctor --browser chromium\` (needs context-tree newer than 0.27.0) shows`,
      ),
      running,
    );
    assert.deepEqual(await settings.$$eval("#bridge-commands code", items => items.map(item => item.textContent)), [
      `${registration.path} doctor --browser chromium`,
    ]);
    assert.doesNotMatch(running, /Firefox/);
    const {stdout} = await ctx.bridge("doctor", "--browser", "chromium");
    log("doctor while another browser's host runs", stdout);
    assert.match(stdout, /belongs to Firefox, so Chromium cannot connect/);
    await ctx.shot(settings, "another-host");
  } finally {
    other.stdin.end();
    await closed;
  }

  // The real registration: `setup` writes the file Chromium reads, and `doctor` finds nothing wrong with it.
  await settings.evaluate(() => browser.runtime.sendMessage({bridge: "disconnect"}));
  await waitForState("off");
  rmSync(ctx.hostManifest);
  const setup = await ctx.bridge("setup", "--browser", "chromium", "--no-pair");
  log("setup", setup);
  assert.equal(setup.status, 0, setup.stderr);
  assert.deepEqual(JSON.parse(readFileSync(ctx.hostManifest, "utf8")).allowed_origins, registration.allowed_origins);
  await settings.click("#bridge-enabled");
  await waitForState("connected");
  await ctx.shot(settings, "connected");
  const fits = await ctx.bridge("doctor", "--browser", "chromium");
  log("doctor", fits.stdout);
  assert.equal(fits.status, 0, fits.stdout);
  assert.match(fits.stdout, /Context Tree \S+ in Chromium speaks protocol 3/);
  assert.doesNotMatch(fits.stdout, /Firefox/);
  const firefox = await ctx.bridge("doctor");
  log("doctor for Firefox", firefox.stdout);
  assert.match(firefox.stdout, /belongs to Chromium, so Firefox cannot connect/);
  assert.doesNotMatch(firefox.stdout, /in Firefox/);

  const removed = await ctx.bridge("setup", "--browser", "chromium", "--remove");
  assert.equal(removed.status, 0, removed.stderr);
  assert.equal(existsSync(ctx.hostManifest), false);
  assert.deepEqual(ctx.consoleErrors, []);
}
