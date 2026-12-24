// Settings names the commands that install, update, check and pair the native host on this platform, and copies them
// exactly. Once a host has said which command starts it, `doctor` and `pair` use that one, and it works when pasted.
// Outside macOS, neither Settings nor the palette mentions Alfred.
// Shows Linux's commands in the VM. For the macOS ones, run it with
//   --pref general.platform.override=MacIntel
import {execFileSync} from "node:child_process";
import {chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";

const SCRIPT = "curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh";
const EXPECTED = {
  linux: {
    notInstalled: SCRIPT,
    hostOutdated: SCRIPT,
    setup: "~/.local/bin/context-tree setup",
    doctor: "~/.local/bin/context-tree doctor",
    alfred: false,
    pairHelp: {en: /^Run this in a terminal/, pl: /^Uruchom to polecenie/},
    absent: /brew|Library|`context-tree/,
  },
  mac: {
    notInstalled: "brew install pimlock/tap/context-tree",
    hostOutdated: "brew upgrade context-tree",
    setup: "context-tree setup",
    doctor: "context-tree doctor",
    alfred: true,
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

// A host with a long path that cannot use its socket folder, as native-rs/src/host.rs reports it.
const LONG_PATH = `/home/me/${"a-long-folder-name-without-a-space/".repeat(5)}.context-tree`;
const LONG_PROGRAM = `~/'${"a long folder/".repeat(8)}context-tree'`;
const STOPPING_HOST = `#!/usr/bin/env python3
import json, struct, sys
def send(message):
    data = json.dumps(message).encode()
    sys.stdout.buffer.write(struct.pack("=I", len(data)) + data)
    sys.stdout.buffer.flush()
send({"type": "hello", "protocols": [3], "hostVersion": "1.0.0", "program": ${JSON.stringify(LONG_PROGRAM)}})
size = struct.unpack("=I", sys.stdin.buffer.read(4))[0]
sys.stdin.buffer.read(size)
send({"type": "error", "error": "An English sentence.", "code": "fileError", "details": {"path": "${LONG_PATH}", "errno": 13}})
sys.stdin.buffer.read()
`;

// A host that starts but never says hello, so the extension gives up on it after 6 seconds.
const SILENT_HOST = "#!/usr/bin/env python3\nimport sys\nsys.stdin.buffer.read()\n";

export default async function hostCommands(ctx) {
  const {assert, log} = ctx;
  const manifest = ctx.hostManifest;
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
  // Pairing shows once the host is connected. This one is in a folder with a space in the user's home folder.
  await waitForState(settings, "off");
  const home = join(ctx.bridgeDir, "home");
  const installed = join(home, "my tools/context-tree");
  mkdirSync(join(home, "my tools"), {recursive: true});
  copyFileSync(registration.path, installed);
  chmodSync(installed, 0o755);
  writeFileSync(manifest, JSON.stringify({...registration, path: installed}));
  const program = "~/'my tools/context-tree'";
  await reconnect();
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
  const pairing = await copies("#pair-commands");
  log("pair", pairing);
  assert.deepEqual(pairing, [`${program} pair`, ...(expected.alfred ? [`${program} pair alfred`] : [])]);
  const env = {...process.env, HOME: home, CONTEXT_TREE_SOCKET: join(ctx.bridgeDir, "api.sock"), PATH: "/usr/bin:/bin"};
  const pasted = execFileSync("sh", ["-c", `${pairing[0]} --no-wait --name Pasted`], {env, encoding: "utf8"});
  log("pasted", pasted);
  assert.match(pasted, /^Pairing code: /);
  const reject = "#client-pairings .actions button:not(.primary)";
  await settings.waitForSelector(reject);
  await settings.click(reject);
  await settings.waitForFunction(selector => !document.querySelector(selector), {}, reject);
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
  await ctx.paletteLoaded(palette);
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

  // A host that says where it is, then stops.
  const host = join(ctx.bridgeDir, "old-host.py");
  writeFileSync(host, STOPPING_HOST);
  chmodSync(host, 0o755);
  writeFileSync(manifest, JSON.stringify({...registration, path: host}));
  await reconnect();
  await waitForState(settings, "failed");
  const stopped = await ctx.text(settings, "#bridge-state");
  log("stopped", stopped);
  assert.ok(stopped.includes(LONG_PATH), stopped);
  assert.deepEqual(await copies("#bridge-commands"), [`${LONG_PROGRAM} doctor`]);
  assert.equal(await fits(settings), true, "nothing is cut off or overflows");
  await ctx.shot(settings, "stopped");
  const small = await ctx.openExtensionPage("options.html#tools", {width: 420, height: 900});
  await waitForState(small, "failed");
  assert.equal(await fits(small), true, "a long path wraps in a narrow window");
  await ctx.shot(small, "stopped-narrow");
  await small.close();
  await ctx.refocus(settings);

  // It does not say where it is, so the default command is back.
  writeFileSync(host, OLD_HOST);
  await reconnect();
  await waitForState(settings, "hostOutdated");
  await check("hostOutdated");
  await ctx.colorScheme(settings, "light");
  await ctx.shot(settings, "hostOutdated-light");
  await ctx.colorScheme(settings, "dark");

  // A host that is too new: updating the extension is the only help, and nothing empty is above Try again.
  writeFileSync(host, OLD_HOST.replace("[2]", "[4]"));
  await reconnect();
  await waitForState(settings, "extensionOutdated");
  const help = await settings.$eval("#bridge-help", block => ({
    shown: [...block.children].filter(item => item.checkVisibility()).map(item => item.id),
    space: block.querySelector("#bridge-connect").getBoundingClientRect().top - block.getBoundingClientRect().top,
    padding: Number.parseFloat(getComputedStyle(block).paddingTop),
  }));
  log("extensionOutdated", help);
  assert.deepEqual(help.shown, ["bridge-connect"]);
  assert.ok(help.space <= help.padding + 1, JSON.stringify(help));
  await ctx.shot(settings, "extensionOutdated");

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
  // It says once that there is no host.
  const notFound = await settings.evaluate(() => browser.i18n.getMessage("error_hostNotFound").split(".")[0]);
  assert.ok(error.startsWith(notFound), error);

  assert.deepEqual(ctx.consoleErrors, []);
}
