// When Chrome's host holds the lock that all browsers share, Settings in Firefox and the palette say so once, in the
// page's language, with the PID and what to do, also with an installed host that sends only an English sentence. Settings
// does not blame a Firefox profile, and `doctor` says which browser's host runs. Trying again
// connects once the other host is gone. Also checks the switch's place on the page, which `setup` and `doctor` give.
import {spawn} from "node:child_process";
import {chmodSync, readFileSync, writeFileSync} from "node:fs";
import {join} from "node:path";

// The origin that Chrome passes to the host it starts, as in native-rs/src/protocol.rs.
const CHROME_ORIGIN = "chrome-extension://dlnnjcldaipfcbliieliajbkgbbkhfpb/";

// What a host up to 0.28.0 does while another one holds the lock: it sends only a sentence.
const oldHost = (version, sentence) => `#!/usr/bin/env python3
import json, struct, sys
def send(message):
    data = json.dumps(message).encode()
    sys.stdout.buffer.write(struct.pack("=I", len(data)) + data)
    sys.stdout.buffer.flush()
send({"type": "hello", "protocols": [3], "hostVersion": "${version}"})
size = struct.unpack("=I", sys.stdin.buffer.read(4))[0]
sys.stdin.buffer.read(size)
send({"type": "error", "error": ${JSON.stringify(sentence)}})
sys.stdin.buffer.read()
`;

const SENTENCE_0_24 =
  "Another Context Tree host is already running (PID 4242), probably for another Firefox profile. Close that Firefox window or stop the process, then reconnect. `context-tree doctor` shows details.";
// Hosts 0.25.0 to 0.28.0 give their own path.
const SPACED = "~/'my tools/context-tree'";
const SENTENCE_0_28 = `Another Context Tree host is already running (PID 4243), probably for another browser or profile. Close that browser or profile, or stop the process, then reconnect. \`${SPACED} doctor\` shows details.`;

const MESSAGE = {
  en: (pid, doctor) =>
    `Another Context Tree host is running (PID ${pid}), probably for another browser or profile. Close that browser or profile, or stop the process, then try again. \`${doctor}\` shows details.`,
  pl: (pid, doctor) =>
    `Działa już inny host Context Tree (PID ${pid}), prawdopodobnie dla innej przeglądarki lub innego profilu. Zamknij tę przeglądarkę lub ten profil albo zatrzymaj proces, a następnie spróbuj ponownie. Szczegóły pokaże \`${doctor}\`.`,
};
const RETRYING = {en: /^Trying again at \S+( [AP]M)?$/, pl: /^Ponowna próba o \S+( [AP]M)?$/};

export default async function anotherHost(ctx) {
  const {assert, log} = ctx;
  const home = join(ctx.bridgeDir, "home");
  const manifest = ctx.hostManifest;
  const registration = JSON.parse(readFileSync(manifest, "utf8"));
  const settings = await ctx.openExtensionPage("options.html#tools", {width: 1100, height: 700});
  const waitForState = state =>
    settings.waitForFunction(value => document.querySelector("#settings-main").dataset.bridge === value, {}, state);
  const disconnect = async () => {
    await settings.evaluate(() => browser.runtime.sendMessage({bridge: "disconnect"}));
    await waitForState("off");
  };
  const language = await settings.evaluate(() => document.documentElement.lang);
  const wrong = [];
  const check = async (name, pid, doctor) => {
    await settings.focus("#bridge-enabled");
    await settings.keyboard.press("Space");
    await waitForState("anotherHost");
    const shown = await ctx.text(settings, "#bridge-state");
    log(name, shown);
    await ctx.shot(settings, name);
    const message = MESSAGE[language](pid, doctor);
    const rest = shown.startsWith(message) ? shown.slice(message.length).trim() : null;
    if (rest === null || (rest && !RETRYING[language].test(rest))) wrong.push(`${name}: ${shown}`);
    const commands = await settings.$$eval("#bridge-commands code", items => items.map(item => item.textContent));
    log(`${name}: command`, commands);
    if (commands.join() !== doctor) wrong.push(`${name}: ${commands}`);
    assert.match(await ctx.focused(settings), /^input#bridge-enabled/);

    // The palette's command shows the same, without Settings' help next to it.
    const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 900, height: 600});
    await palette.waitForSelector("#results [role=option]");
    await palette.type("#search", await palette.evaluate(() => browser.i18n.getMessage("commandConnectLocalClients")));
    await ctx.settle();
    await palette.keyboard.press("Enter");
    await palette
      .waitForFunction(text => document.querySelector("#status").textContent.includes(text), {timeout: 8000}, `${pid}`)
      .catch(() => {});
    const status = await ctx.text(palette, "#status");
    log(`${name}: palette`, status);
    await ctx.shot(palette, `${name}-palette`);
    if (status !== message) wrong.push(`${name}, palette: ${status}`);
    await palette.close();
    await ctx.refocus(settings);
  };
  await waitForState("off");
  await settings.click("#bridge-enabled");
  await waitForState("connected");
  const place = await settings.evaluate(() => {
    const pages = [...document.querySelector(".settings-nav").querySelectorAll("a")];
    const visible = [...document.querySelectorAll("#settings-main [role=switch]")].filter(item => item.offsetParent);
    return {page: pages.findIndex(link => link.hash === "#tools") + 1, first: visible[0].id};
  });
  log("the switch", place);
  assert.deepEqual(place, {page: 6, first: "bridge-enabled"}, "the first switch on the sixth page");
  const own = await ctx.bridge("doctor");
  log("doctor with Firefox's own host", own.stdout);
  assert.match(own.stdout, /Context Tree \S+ in Firefox speaks protocol 3/);
  await disconnect();
  const none = await ctx.bridge("doctor");
  log("doctor without a host", none.stdout);
  assert.match(none.stdout, /the switch is the first one on its sixth page\./);

  // The host names its own path, as Firefox starts it without the shell's PATH (native-rs/src/program.rs).
  const doctor = `${registration.path} doctor`;
  const chrome = spawn(registration.path, [CHROME_ORIGIN], {
    env: {
      ...process.env,
      HOME: home,
      CFFIXED_USER_HOME: home,
      CONTEXT_TREE_SOCKET: join(ctx.bridgeDir, "api.sock"),
      // No extension answers behind this host, so `doctor` need not wait 30 seconds for one.
      CONTEXT_TREE_TIMEOUT_MS: "500",
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const closed = new Promise(done => chrome.once("exit", done));
  try {
    const ready = new Promise((done, fail) => {
      let output = "";
      chrome.stdout.on("data", data => {
        output += data;
        if (output.includes('"ready"')) done();
      });
      closed.then(() => fail(new Error(`Chrome's host stopped: ${output}`)));
    });
    const accept = Buffer.from(JSON.stringify({type: "accept", protocol: 3, extensionVersion: "1.0.0"}));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(accept.length);
    chrome.stdin.write(Buffer.concat([length, accept]));
    await ready;
    await check("chrome-host-running", chrome.pid, doctor);
    const other = await ctx.bridge("doctor");
    log("doctor with Chrome's host", other.stdout);
    // Node started this host, so its name is not that of Chrome.
    assert.match(other.stdout, /belongs to a Chromium-based browser, so Firefox cannot connect/);
    assert.doesNotMatch(other.stdout, /in Firefox/);

    await disconnect();
    const old = join(ctx.bridgeDir, "old-host.py");
    writeFileSync(old, oldHost("0.24.0", SENTENCE_0_24));
    chmodSync(old, 0o755);
    writeFileSync(manifest, JSON.stringify({...registration, path: old}));
    // This one does not say where it is, so Settings gives the default command.
    const platform = await settings.evaluate(() => navigator.platform);
    const program = platform.startsWith("Linux") ? "~/.local/bin/context-tree" : "context-tree";
    await check("older-host-installed", 4242, `${program} doctor`);
    await disconnect();
    writeFileSync(old, oldHost("0.28.0", SENTENCE_0_28));
    await check("older-host-in-another-folder", 4243, `${SPACED} doctor`);
  } finally {
    writeFileSync(manifest, JSON.stringify(registration));
    chrome.stdin.end();
    await closed;
  }
  assert.deepEqual(wrong, []);

  await settings.focus("#bridge-connect");
  await settings.keyboard.press("Enter");
  await waitForState("connected");
  assert.match(await ctx.focused(settings), /^input#bridge-enabled/, "the focus moves from the button that went away");
  await ctx.shot(settings, "connected");
  assert.deepEqual(ctx.consoleErrors, []);
}
