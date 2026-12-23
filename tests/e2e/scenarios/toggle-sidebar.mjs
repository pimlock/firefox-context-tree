// The harness cannot press manifest shortcuts or send input to the toolbar popup. This runs the Toggle sidebar
// command from the palette page in a tab, where key presses and clicks count as user actions, and checks the
// sidebar Firefox really opened. Works with --locale pl too.
export default async function toggleSidebar(ctx) {
  const {assert, log} = ctx;
  await ctx.openTab(ctx.pageUrl("Alpha page"));

  const options = await ctx.openExtensionPage("options.html#shortcuts", {width: 900, height: 700});
  const message = key => options.evaluate(name => browser.i18n.getMessage(name), key);
  const label = await message("commandToggleSidebar");
  const firstWindow = await options.evaluate(async () => (await browser.windows.getCurrent()).id);
  const isOpen = windowId => options.evaluate(id => browser.sidebarAction.isOpen({windowId: id}), windowId);
  const becomes = async (windowId, expected) => {
    for (let attempt = 0; attempt < 50 && (await isOpen(windowId)) !== expected; attempt++) await ctx.settle(100);
    assert.equal(await isOpen(windowId), expected);
  };

  const mac = await options.evaluate(async () => (await browser.runtime.getPlatformInfo()).os === "mac");
  const row = ".shortcut-settings[data-command=_execute_sidebar_action]";
  const shown = async expected => {
    await options.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await options.waitForFunction(
      (selector, text) => {
        const output = document.querySelector(`${selector} output`);
        return (output.querySelector(".keys")?.ariaLabel ?? output.textContent) === text;
      },
      {timeout: 5000},
      row,
      expected,
    );
  };

  // Opens the palette on Commands in the focused window and highlights Toggle sidebar.
  const findCommand = async () => {
    const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
    await palette.waitForSelector("#scopes [aria-selected=true]");
    await palette.type("#search", label);
    await ctx.settle();
    assert.equal(await palette.$eval("#results [aria-selected=true] .label", node => node.textContent), label);
    assert.match(await ctx.focused(palette), /^input#search/);
    return palette;
  };
  const key = palette => palette.$eval("#results [aria-selected=true] .meta", meta => meta.textContent);
  // Running the command closes the page, which can reject the input call that triggered it.
  const paletteTabs = () =>
    options.evaluate(async () => {
      const tabs = await browser.tabs.query({});
      return tabs.filter(tab => tab.url.startsWith(browser.runtime.getURL("contexts.html"))).length;
    });
  const closes = async run => {
    assert.equal(await paletteTabs(), 1);
    await run().catch(() => {});
    for (let attempt = 0; attempt < 50 && (await paletteTabs()); attempt++) await ctx.settle(100);
    assert.equal(await paletteTabs(), 0, "the palette closes after the command");
  };

  const installed = await options.evaluate(() => browser.commands.getAll());
  log("commands after install", installed);
  assert.deepEqual(
    installed.find(({name}) => name === "_execute_sidebar_action"),
    {name: "_execute_sidebar_action", description: label, shortcut: mac ? "MacCtrl+Command+S" : "Alt+Shift+S"},
  );
  const byDefault = mac ? "Control Command S" : "Alt Shift S";
  await shown(byDefault);
  await options.evaluate(() => browser.commands.update({name: "_execute_sidebar_action", shortcut: ""}));
  await shown(await message("optionsNotAssigned"));
  await options.$eval(row, element => element.scrollIntoView({block: "center"}));
  await ctx.shot(options, "settings-not-assigned");

  const before = await isOpen(firstWindow);
  log("sidebar open at start", before);
  let palette = await findCommand();
  assert.equal(await key(palette), "");
  await ctx.shot(palette, "command-without-key");
  await closes(() => palette.keyboard.press("Enter"));
  await becomes(firstWindow, !before);

  await ctx.refocus(options);
  await options.evaluate(() => browser.commands.update({name: "_execute_sidebar_action", shortcut: "Alt+Shift+Comma"}));
  await shown(mac ? "Option Shift ," : "Alt Shift ,");
  await ctx.shot(options, "settings-assigned");

  palette = await findCommand();
  assert.equal(await key(palette), mac ? "⌥⇧," : "AltShift,");
  await ctx.shot(palette, "command-with-key");
  await closes(() => palette.click("#results [aria-selected=true]"));
  await becomes(firstWindow, before);
  assert.equal((await ctx.call(options, "palette.usage"))["toggle-sidebar"].count, 2);

  // Only the window with the palette changes.
  const secondWindow = await options.evaluate(
    async url => (await browser.windows.create({url})).id,
    ctx.pageUrl("Second window"),
  );
  await ctx.settle(1000);
  const states = {[firstWindow]: await isOpen(firstWindow), [secondWindow]: await isOpen(secondWindow)};
  palette = await findCommand();
  const paletteWindow = await palette.evaluate(async () => (await browser.windows.getCurrent()).id);
  const other = paletteWindow === firstWindow ? secondWindow : firstWindow;
  log("two windows", {firstWindow, secondWindow, paletteWindow, states});
  await closes(() => palette.keyboard.press("Enter"));
  await becomes(paletteWindow, !states[paletteWindow]);
  assert.equal(await isOpen(other), states[other]);

  await ctx.refocus(options);
  await options.evaluate(() => browser.commands.reset("_execute_sidebar_action"));
  await shown(byDefault);

  assert.deepEqual(ctx.consoleErrors, []);
}
