// Chrome has its own errors for a native host it cannot start. Settings shows the "not installed" help for both, with
// Chrome's manifest folder, and connects once the host is registered.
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

  writeFileSync(ctx.hostManifest, JSON.stringify(registration));
  await settings.click("#bridge-connect");
  await waitForState("connected");
  await ctx.shot(settings, "connected");
  assert.deepEqual(ctx.consoleErrors, []);
}
