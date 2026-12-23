// The harness cannot press manifest shortcuts. This checks the palette's default key as Firefox installed it and
// as Settings shows it. Where a source key toggles nothing, the palette keeps it from Firefox (Ctrl+B is the
// bookmarks sidebar on Windows and Linux, Command/Ctrl+J searches or shows downloads). In All, source keys still toggle
// sources, also with their earlier keys.
export default async function paletteShortcuts(ctx) {
  const {assert, log} = ctx;
  await ctx.openTab(ctx.pageUrl("Alpha page"));

  const options = await ctx.openExtensionPage("options.html#shortcuts", {width: 900, height: 700});
  const platform = await options.evaluate(async () => (await browser.runtime.getPlatformInfo()).os);
  const installed = await options.evaluate(() => browser.commands.getAll());
  log("platform", platform);
  log("commands after install", installed);
  const failures = [];
  const palette = installed.find(({name}) => name === "open-command-palette");
  const expectedKey = platform === "mac" ? "MacCtrl+Command+K" : "Alt+K";
  if (palette.shortcut !== expectedKey) failures.push(`palette key is ${palette.shortcut}, not ${expectedKey}`);

  const row = ".shortcut-settings[data-command=open-command-palette]";
  await options.waitForSelector(`${row} .keys`);
  const shown = await options.$eval(`${row} .keys`, keys => keys.ariaLabel);
  log("settings shows", shown);
  const expectedLabel = platform === "mac" ? "Control Command K" : "Alt K";
  if (shown !== expectedLabel) failures.push(`Settings shows ${shown}, not ${expectedLabel}`);
  await ctx.shot(options, "settings-palette-key");

  const mac = platform === "mac";
  await options.evaluate(
    closed =>
      browser.storage.local.set({"searchShortcuts.v1": {bookmarks: "Control+B", saved: "Control+Shift+1", closed}}),
    mac ? "Meta+J" : "Control+J",
  );
  const page = await ctx.openExtensionPage("contexts.html", {width: 780, height: 580});
  await page.waitForSelector("#scopes [aria-selected=true]");
  await page.evaluate(() => {
    window.lastKey = null;
    window.addEventListener("keydown", event => {
      window.lastKey = {key: event.key, ctrlKey: event.ctrlKey, defaultPrevented: event.defaultPrevented};
    });
  });
  const scope = () => page.$eval("#scopes [aria-selected=true]", tab => tab.dataset.scope);
  const pressed = id => page.$eval(`#toggle-${id}`, button => button.getAttribute("aria-pressed"));
  const chord = async (...keys) => {
    for (const key of keys) await page.keyboard.down(key);
    for (const key of keys.reverse()) await page.keyboard.up(key);
    await ctx.settle();
    return page.evaluate(() => window.lastKey);
  };

  assert.equal(await scope(), "contexts");
  const onContexts = await chord(mac ? "Meta" : "Control", "b");
  log("Command/Ctrl+B on Contexts", onContexts);
  if (!onContexts.defaultPrevented) failures.push("Command/Ctrl+B on Contexts reaches Firefox");
  assert.equal(await scope(), "contexts");
  assert.equal(await pressed("bookmarks"), "false");
  log("focus after Ctrl+B", await ctx.focused(page));
  assert.match(await ctx.focused(page), /^input#search/);
  await ctx.shot(page, "contexts-after-ctrl-b");

  await page.keyboard.type(">");
  await ctx.settle();
  assert.equal(await scope(), "commands");
  const onCommands = await chord(mac ? "Meta" : "Control", "j");
  log("Command/Ctrl+J (closed tabs key) on Commands", onCommands);
  if (!onCommands.defaultPrevented) failures.push("Command/Ctrl+J on Commands reaches Firefox");
  assert.equal(await pressed("closed"), "false");

  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await ctx.settle();
  assert.equal(await scope(), "all");
  assert.equal(await pressed("saved"), "false");
  const onAll = await chord("Control", "Shift", "Digit1");
  log("Ctrl+Shift+1 on All", onAll);
  assert.equal(onAll.defaultPrevented, true);
  assert.equal(await pressed("saved"), "true");
  assert.match(await ctx.focused(page), /^input#search/);
  await ctx.shot(page, "all-after-ctrl-shift-1");
  await chord(mac ? "Meta" : "Control", "p");
  assert.equal(await pressed("saved"), "false", "the new key turns it off again");

  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
