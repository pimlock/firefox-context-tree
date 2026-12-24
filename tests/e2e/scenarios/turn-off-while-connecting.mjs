// Turning the connection off in Settings wins over a start, a failed attempt and a retry that are in progress, also with
// the keyboard and in quick succession, and turning it on again right after connects (#378).
import {chmodSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";

// A host that starts but never says hello, so an attempt lasts 6 seconds.
const SILENT_HOST = "#!/usr/bin/env python3\nimport sys\nsys.stdin.buffer.read()\n";

export default async function turnOffWhileConnecting(ctx) {
  const {assert, log} = ctx;
  const registration = JSON.parse(readFileSync(ctx.hostManifest, "utf8"));
  const settings = await ctx.openExtensionPage("options.html#tools", {width: 1200, height: 900});
  const waitForState = state =>
    settings.waitForFunction(value => document.querySelector("#settings-main").dataset.bridge === value, {}, state);
  const stored = () =>
    settings.evaluate(async () => (await browser.storage.local.get("bridge.v1"))["bridge.v1"]?.enabled);
  const status = () =>
    settings.evaluate(async () => (await browser.runtime.sendMessage({bridge: "status"})).bridge.state);
  // Off, and still off once the attempt's own time and the first retries are over.
  const staysOff = async (what, ms) => {
    await waitForState("off");
    await ctx.settle(ms);
    const now = {
      state: await status(),
      stored: await stored(),
      checked: await settings.$eval("#bridge-enabled", input => input.checked),
      shown: await settings.$eval("#bridge-state", item => item.checkVisibility()),
      error: await ctx.text(settings, "#bridge-status"),
    };
    log(what, now);
    assert.deepEqual(now, {state: "off", stored: false, checked: false, shown: false, error: ""}, what);
    assert.match(await ctx.focused(settings), /^input#bridge-enabled/);
  };
  const press = () => settings.keyboard.press("Space");
  const useSilentHost = () => {
    const host = join(ctx.bridgeDir, "silent-host.py");
    writeFileSync(host, SILENT_HOST);
    chmodSync(host, 0o755);
    writeFileSync(ctx.hostManifest, JSON.stringify({...registration, path: host}));
  };

  await waitForState("off");
  await settings.focus("#bridge-enabled");
  await press();
  await waitForState("connected");
  await press();
  await staysOff("connected, then off", 0);

  useSilentHost();
  await press();
  await waitForState("starting");
  await press();
  await staysOff("off during a start", 7000);
  await ctx.shot(settings, "off-during-a-start");

  rmSync(ctx.hostManifest);
  await press();
  await waitForState("notInstalled");
  await press();
  await staysOff("off before a retry", 3000);

  // As many presses as a user can make while each attempt fails at once. An even number ends with off.
  for (let round = 0; round < 10; round++) {
    await press();
    await press();
  }
  await staysOff("off after quick presses", 3000);

  writeFileSync(ctx.hostManifest, JSON.stringify(registration));
  await press();
  await press();
  await press();
  await waitForState("connected");
  assert.equal(await stored(), true);
  assert.match(await ctx.focused(settings), /^input#bridge-enabled/);
  await ctx.shot(settings, "on-again");
  assert.deepEqual(ctx.consoleErrors, []);
}
