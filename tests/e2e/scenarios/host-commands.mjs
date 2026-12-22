// Settings names the commands that install and update the native host on this platform, and copies them exactly.
// Shows this computer's commands. For the Linux ones on a Mac, run it with
//   --pref general.platform.override="Linux x86_64"
import {chmodSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";

const SCRIPT = "curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh";
const EXPECTED = {
  linux: {notInstalled: SCRIPT, hostOutdated: SCRIPT, absent: /brew|Library/},
  mac: {
    notInstalled: "brew install pimlock/tap/context-tree",
    hostOutdated: "brew upgrade context-tree",
    absent: /curl|\.mozilla/,
  },
};

// A host that speaks only protocol 2, which this extension no longer accepts from a host that lists its protocols.
const OLD_HOST = `#!/usr/bin/env python3
import json, struct, sys
hello = json.dumps({"type": "hello", "protocols": [2], "hostVersion": "0.0.1"}).encode()
sys.stdout.buffer.write(struct.pack("=I", len(hello)) + hello)
sys.stdout.buffer.flush()
sys.stdin.buffer.read()
`;

export default async function hostCommands(ctx) {
  const {assert, log} = ctx;
  const manifest = join(
    ctx.bridgeDir,
    "home/Library/Application Support/Mozilla/NativeMessagingHosts/context_tree.json",
  );
  const registration = JSON.parse(readFileSync(manifest, "utf8"));
  const settings = await ctx.openExtensionPage("options.html#tools", {width: 1200, height: 900});
  const platform = await settings.evaluate(() => navigator.platform);
  const expected = platform.startsWith("Linux") ? EXPECTED.linux : EXPECTED.mac;
  log("platform", platform);

  const waitForState = (page, state) =>
    page.waitForFunction(value => document.querySelector("#settings-main").dataset.bridge === value, {}, state);
  const fits = page =>
    page.evaluate(() => {
      const card = document.querySelector("#bridge-help").getBoundingClientRect();
      const parts = [...document.querySelectorAll("#bridge-state, #bridge-commands .command *")];
      return (
        document.documentElement.scrollWidth <= innerWidth &&
        parts.every(part => {
          const {left, right} = part.getBoundingClientRect();
          return left >= card.left && right <= card.right && part.scrollWidth <= part.clientWidth + 1;
        })
      );
    });

  async function check(state) {
    const commands = await settings.$$eval("#bridge-commands code", items => items.map(item => item.textContent));
    const message = await ctx.text(settings, "#bridge-state");
    log(state, {commands, message});
    assert.deepEqual(commands, [expected[state], "context-tree setup"]);
    assert.doesNotMatch(message, expected.absent);
    assert.ok(message.includes(expected[state]), "the explanation names the same command");
    assert.equal(await fits(settings), true, "nothing is cut off or overflows");
    await ctx.shot(settings, state);

    // Keyboard only: from the switch to the first Copy button.
    await settings.focus("#bridge-enabled");
    await ctx.tab(settings);
    const copy = () => settings.evaluate(() => document.activeElement === document.querySelector(".command button"));
    assert.equal(await copy(), true, await ctx.focused(settings));
    await settings.evaluate(() => {
      const {clipboard} = navigator;
      window.copied = [];
      const write = Clipboard.prototype.writeText;
      clipboard.writeText = text => write.call(clipboard, text).then(() => window.copied.push(text));
    });
    await settings.keyboard.press("Enter");
    await settings.waitForFunction(() => window.copied.length === 1);
    assert.deepEqual(await settings.evaluate(() => window.copied), [expected[state]]);
    log("focus after copying", await ctx.focused(settings));
    assert.equal(await copy(), true, "focus stays on the button");
    await ctx.shot(settings, `${state}-copied`);

    const narrow = await ctx.openExtensionPage("options.html#tools", {width: 420, height: 900});
    await waitForState(narrow, state);
    assert.equal(await fits(narrow), true, "nothing is cut off or overflows in a narrow window");
    await ctx.shot(narrow, `${state}-narrow`);
    await narrow.close();
    await ctx.refocus(settings);
  }

  // Turn the connection off and on, so Firefox looks the host up again.
  const reconnect = async () => {
    await settings.evaluate(() => browser.runtime.sendMessage({bridge: "disconnect"}));
    await waitForState(settings, "off");
    await settings.click("#bridge-enabled");
  };

  const host = join(ctx.bridgeDir, "old-host.py");
  writeFileSync(host, OLD_HOST);
  chmodSync(host, 0o755);
  writeFileSync(manifest, JSON.stringify({...registration, path: host}));
  await reconnect();
  await waitForState(settings, "hostOutdated");
  await check("hostOutdated");
  await ctx.colorScheme(settings, "light");
  await ctx.shot(settings, "hostOutdated-light");
  await ctx.colorScheme(settings, "dark");

  rmSync(manifest);
  await reconnect();
  await waitForState(settings, "notInstalled");
  // Each automatic retry redraws the commands, so let the pending one finish without another.
  await settings.evaluate(() => browser.storage.local.set({"bridge.v1": {enabled: false}}));
  await settings.waitForFunction(async () => {
    const {bridge} = await browser.runtime.sendMessage({bridge: "status"});
    return bridge.state === "notInstalled" && !bridge.retryAt;
  });
  await check("notInstalled");

  assert.deepEqual(ctx.consoleErrors, []);
}
