// Chrome has its own errors for a native host it cannot start. Settings shows the "not installed" help for both, with
// Chrome's manifest folder, and connects once the host is registered. When another host holds the lock, it does not say
// which browser that host is for.
import {spawn} from "node:child_process";
import {readFileSync, rmSync, writeFileSync} from "node:fs";

const SCRIPT = "curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh";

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
    assert.deepEqual(commands, [SCRIPT], "no setup command: it registers only Firefox");
    assert.match(message, /not installed, or Chrome cannot find it/);
    assert.ok(message.includes("~/.config/google-chrome/NativeMessagingHosts/context_tree.json"), message);
    assert.ok(message.includes(`"${registration.allowed_origins[0]}" in allowed_origins`), message);
    assert.doesNotMatch(`${message} ${help}`, /doctor|\.mozilla|allowed_extensions/);
    await ctx.shot(settings, name);
  }

  rmSync(ctx.hostManifest);
  await check("not-found", "Specified native messaging host not found.");
  writeFileSync(
    ctx.hostManifest,
    JSON.stringify({...registration, allowed_origins: [`chrome-extension://${"a".repeat(32)}/`]}),
  );
  await check("forbidden", "Access to the specified native messaging host is forbidden.");

  // A host that starts and stops: `doctor` checks only Firefox, so there is no command to run.
  writeFileSync(ctx.hostManifest, JSON.stringify({...registration, path: "/bin/true"}));
  await reconnect();
  await waitForState("failed");
  const failed = await ctx.text(settings, "#bridge-help");
  log("failed", failed);
  assert.equal(await settings.$$eval("#bridge-commands code", items => items.length), 0);
  assert.match(failed, /manifest you created for Chrome/);
  assert.doesNotMatch(`${await ctx.text(settings, "#bridge-state")} ${failed}`, /doctor|command/);
  await ctx.shot(settings, "failed");

  // A host for another browser: this one was started with Firefox's arguments.
  writeFileSync(ctx.hostManifest, JSON.stringify(registration));
  await settings.evaluate(() => browser.runtime.sendMessage({bridge: "disconnect"}));
  await waitForState("off");
  const other = spawn(registration.path, ["context_tree.json", "context-tree@pimlock.github.io"], {
    env: {...process.env, ...ctx.hostEnv},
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
    assert.match(running, /Another Context Tree host is running, probably for another browser or profile\./);
    assert.ok(
      running.includes(`already running (PID ${other.pid}), probably for another browser or profile.`),
      running,
    );
    assert.doesNotMatch(running, /Firefox|doctor/);
    await ctx.shot(settings, "another-host");
  } finally {
    other.stdin.end();
    await closed;
  }

  await settings.click("#bridge-connect");
  await waitForState("connected");
  await ctx.shot(settings, "connected");
  assert.deepEqual(ctx.consoleErrors, []);
}
