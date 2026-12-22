// While Settings explains a missing native host, the automatic retries leave the focus, "Copied" and a half-typed
// search alone. Once the host is there, the help goes away and the focus moves to the connection's switch.
import {readFileSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";

export default async function connectionRetryKeepsFocus(ctx) {
  const {assert, log} = ctx;
  const manifest = join(
    ctx.bridgeDir,
    "home/Library/Application Support/Mozilla/NativeMessagingHosts/context_tree.json",
  );
  const registration = readFileSync(manifest, "utf8");
  const settings = await ctx.openExtensionPage("options.html#tools", {width: 1200, height: 900});
  const waitForState = state =>
    settings.waitForFunction(value => document.querySelector("#settings-main").dataset.bridge === value, {}, state);
  await waitForState("connected");
  await settings.click("#bridge-enabled");
  await waitForState("off");
  rmSync(manifest);

  await settings.evaluate(() => {
    window.attempts = 0;
    window.hides = 0;
    browser.runtime.onMessage.addListener(message => {
      if (message?.bridgeState?.retryAt) window.attempts++;
    });
    new MutationObserver(() => {
      if (document.querySelector("#bridge-help").hidden) window.hides++;
    }).observe(document.querySelector("#bridge-help"), {attributeFilter: ["hidden"]});
  });
  // Waits for the next automatic retry to fail, and gives Settings a moment to show it.
  const retry = async () => {
    const before = await settings.evaluate(() => window.attempts);
    await settings.waitForFunction(count => window.attempts > count, {timeout: 40000}, before);
    await ctx.settle(100);
  };
  const problems = [];
  const check = (label, actual, expected) => {
    log(label, actual);
    if (actual !== expected) problems.push(`${label}: ${actual}, not ${expected}`);
  };

  // Keyboard only: turn the connection on, then Copy.
  await settings.focus("#bridge-enabled");
  await settings.keyboard.press("Space");
  await waitForState("notInstalled");
  await settings.evaluate(() => (window.hides = 0));
  await ctx.tab(settings);
  await settings.keyboard.press("Enter");
  await settings.waitForFunction(() => document.querySelector(".command button").textContent === "Copied");
  await ctx.shot(settings, "copied");
  await retry();
  check("Copy after a retry", await ctx.focused(settings), 'button "Copied"');
  await ctx.shot(settings, "copied-after-retry");

  // Try again retries at once, and the automatic retries go on after it.
  await settings.focus("#bridge-connect");
  const before = await settings.evaluate(() => window.attempts);
  await settings.keyboard.press("Enter");
  await settings.waitForFunction(count => window.attempts > count, {}, before);
  await ctx.settle(100);
  check("Try again after pressing it", await ctx.focused(settings), 'button#bridge-connect "Try again"');
  await retry();
  check("Try again after a retry", await ctx.focused(settings), 'button#bridge-connect "Try again"');
  await ctx.shot(settings, "try-again-after-retry");

  // A command marked by hand stays marked.
  await settings.evaluate(() => getSelection().selectAllChildren(document.querySelector("#bridge-commands code")));
  const marked = await settings.evaluate(() => getSelection().toString());
  await retry();
  check("marked command after a retry", await settings.evaluate(() => getSelection().toString()), marked);

  // The search field is the page's only text field. Its results hold the help too.
  await settings.focus("#settings-search");
  await settings.keyboard.type("tools");
  await settings.evaluate(() => document.querySelector("#settings-search").setSelectionRange(1, 3));
  await retry();
  check(
    "search field after a retry",
    await settings.evaluate(() => {
      const {id, value, selectionStart, selectionEnd} = document.activeElement;
      return [id, value, selectionStart, selectionEnd].join(" ");
    }),
    "settings-search tools 1 3",
  );
  await settings.keyboard.press("Escape");
  check("times the help was hidden", await settings.evaluate(() => window.hides), 0);

  // The host appears while Copy has the focus.
  await settings.focus("#bridge-enabled");
  await ctx.tab(settings);
  check("Copy before connecting", await ctx.focused(settings), 'button "Copied"');
  writeFileSync(manifest, registration);
  await settings.waitForFunction(() => document.querySelector("#settings-main").dataset.bridge === "connected", {
    timeout: 40000,
  });
  await ctx.settle(100);
  check(
    "focus once connected",
    await settings.evaluate(() => document.activeElement.id || document.activeElement.localName),
    "bridge-enabled",
  );
  await ctx.shot(settings, "connected");

  assert.deepEqual(problems, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
