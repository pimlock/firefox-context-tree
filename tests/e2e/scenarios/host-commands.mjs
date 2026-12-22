// Settings names the commands that install, update, check and pair the native host on this platform, and copies them
// exactly. Outside macOS, neither Settings nor the palette mentions Alfred.
// Shows this computer's commands. For the Linux ones on a Mac, run it with
//   --pref general.platform.override="Linux x86_64"
import {chmodSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";

const SCRIPT = "curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh";
const EXPECTED = {
  linux: {
    notInstalled: SCRIPT,
    hostOutdated: SCRIPT,
    setup: "~/.local/bin/context-tree setup",
    doctor: "~/.local/bin/context-tree doctor",
    pair: "~/.local/bin/context-tree pair",
    pairAlfred: [],
    pairHelp: {en: /^Run this in a terminal/, pl: /^Uruchom to polecenie/},
    absent: /brew|Library|`context-tree/,
  },
  mac: {
    notInstalled: "brew install pimlock/tap/context-tree",
    hostOutdated: "brew upgrade context-tree",
    setup: "context-tree setup",
    doctor: "context-tree doctor",
    pair: "context-tree pair",
    pairAlfred: ["context-tree pair alfred"],
    pairHelp: {en: /The second is for Alfred\.$/, pl: /Drugie jest dla Alfreda\.$/},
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

// A host that starts but never says hello, so the extension gives up on it after 6 seconds.
const SILENT_HOST = "#!/usr/bin/env python3\nimport sys\nsys.stdin.buffer.read()\n";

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
    assert.deepEqual(commands, [expected[state], expected.setup]);
    assert.doesNotMatch(message, expected.absent);
    assert.ok(message.includes(expected[state]), "the explanation names the same command");
    assert.ok(message.includes(`\`${expected.setup}\``), "and the same setup command");
    assert.equal(await fits(settings), true, "nothing is cut off or overflows");
    await ctx.shot(settings, state);

    // Keyboard only: from the switch to the first Copy button.
    await settings.focus("#bridge-enabled");
    await ctx.tab(settings);
    const copy = () => settings.evaluate(() => document.activeElement === document.querySelector(".command button"));
    assert.equal(await copy(), true, await ctx.focused(settings));
    await settings.evaluate(() => window.copied.splice(0));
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

  // Keyboard only: presses every Copy button of a list, and returns the commands it shows.
  const copies = async list => {
    const rows = await settings.$$(`${list} .command`);
    const copied = [];
    await settings.evaluate(() => window.copied.splice(0));
    for (const row of rows) {
      await (await row.$("button")).focus();
      await settings.keyboard.press("Enter");
      await settings.waitForFunction(count => window.copied.length === count, {}, copied.length + 1);
      copied.push(await row.$eval("code", code => code.textContent));
    }
    assert.deepEqual(await settings.evaluate(() => window.copied), copied, "Copy takes what is shown");
    return copied;
  };
  // Pairing shows once the host is connected.
  await waitForState(settings, "connected");
  await settings.evaluate(() => {
    const {clipboard} = navigator;
    window.copied = [];
    const write = Clipboard.prototype.writeText;
    clipboard.writeText = text => write.call(clipboard, text).then(() => window.copied.push(text));
  });
  await settings.$eval("#pair-commands", list => {
    list.closest("details").open = true;
    list.scrollIntoView({block: "center"});
  });
  assert.deepEqual(await copies("#pair-commands"), [expected.pair, ...expected.pairAlfred]);
  const pairHelp = await ctx.text(settings, "#pair-help");
  log("pair help", pairHelp);
  assert.match(pairHelp, expected.pairHelp[await settings.evaluate(() => document.documentElement.lang)]);
  const onMac = expected === EXPECTED.mac;
  const whole = await settings.$eval("body", body => body.textContent);
  assert.equal((whole.match(/alfred/gi) ?? []).length, onMac ? 3 : 0, "the switch, the help and the command");
  await ctx.shot(settings, "pair");

  // Settings' search finds the page by the name only where the page mentions it.
  await settings.click("#settings-search");
  await settings.keyboard.type("alfred");
  const found = await settings.$eval("#tools", pane => !pane.hidden);
  log("Settings search for alfred", {found, message: await ctx.text(settings, "#settings-empty")});
  assert.equal(found, onMac);
  assert.equal((await ctx.text(settings, "#settings-empty")) === "", onMac);
  await ctx.shot(settings, "search-alfred");
  await settings.keyboard.press("Escape");

  const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 900, height: 600});
  const command = await palette.evaluate(() => browser.i18n.getMessage("commandConnectLocalClients"));
  const results = async query => {
    await palette.$eval("#search", field => field.select());
    await palette.keyboard.type(query);
    await ctx.settle();
    return ctx.text(palette, "#results");
  };
  const shown = await results(command);
  log("palette", shown);
  assert.ok(shown.includes(command), shown);
  assert.equal(/alfred/i.test(await ctx.text(palette, "body")), onMac);
  await ctx.shot(palette, "palette-connect");
  assert.equal((await results("alfred")).includes(command), onMac);
  await palette.close();
  await ctx.refocus(settings);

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

  writeFileSync(host, SILENT_HOST);
  await reconnect();
  await settings.waitForFunction(() => document.querySelector("#settings-main").dataset.bridge === "failed", {
    timeout: 15000,
  });
  const failed = await ctx.text(settings, "#bridge-state");
  log("failed", failed);
  assert.ok(failed.includes(`\`${expected.doctor}\``), failed);
  assert.deepEqual(await copies("#bridge-commands"), [expected.doctor]);
  assert.equal(await fits(settings), true, "nothing is cut off or overflows");
  await ctx.shot(settings, "failed");

  rmSync(manifest);
  await reconnect();
  await waitForState(settings, "notInstalled");
  await check("notInstalled");
  const error = await ctx.text(settings, "#bridge-state");
  assert.ok(error.includes(`\`${expected.doctor}\``), error);

  assert.deepEqual(ctx.consoleErrors, []);
}
