// The harness cannot press manifest shortcuts. This covers what surrounds the key press: the row in Settings,
// the key shown in the palette, and the palette page that openPalette loads for tab search.
export default async function searchTabsShortcut(ctx) {
  const {assert, log} = ctx;
  await ctx.openTab(ctx.pageUrl("Alpha page"));

  const options = await ctx.openExtensionPage("options.html#shortcuts", {width: 900, height: 700});
  const message = key => options.evaluate(name => browser.i18n.getMessage(name), key);
  const notAssigned = await message("optionsNotAssigned");
  const mac = await options.evaluate(async () => (await browser.runtime.getPlatformInfo()).os === "mac");
  const row = ".shortcut-settings[data-command=search-tabs]";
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
  const setKey = shortcut =>
    options.evaluate(value => browser.commands.update({name: "search-tabs", shortcut: value}), shortcut);

  const openPalette = async hash => {
    const palette = await ctx.openExtensionPage(`contexts.html${hash}`, {width: 780, height: 580});
    await palette.waitForSelector("#scopes [aria-selected=true]");
    return palette;
  };
  const scope = palette => palette.$eval("#scopes [aria-selected=true]", tab => tab.dataset.scope);
  const commandKey = async () => {
    const palette = await openPalette("#commands");
    assert.equal(await scope(palette), "commands");
    await palette.type("#search", await message("commandSearchTabs"));
    await ctx.settle();
    const key = await palette.$eval("#results [aria-selected=true] .meta", meta => meta.textContent);
    await ctx.shot(palette, `command-${key ? "with" : "without"}-key`);
    return key;
  };

  const byDefault = mac ? "Control Command L" : "Alt L";
  await shown(byDefault);
  await ctx.refocus(options);
  await setKey("");
  await shown(notAssigned);
  await options.$eval(row, element => element.scrollIntoView({block: "center"}));
  await ctx.shot(options, "settings-not-assigned");
  assert.equal(await commandKey(), "");

  await ctx.refocus(options);
  await setKey("Alt+Shift+Period");
  await shown(mac ? "Option Shift ." : "Alt Shift .");
  await ctx.shot(options, "settings-assigned");
  assert.equal(await commandKey(), mac ? "⌥⇧." : "AltShift.");

  await ctx.refocus(options);
  await assert.rejects(setKey("K"), "Firefox refuses a key without a modifier");
  await shown(mac ? "Option Shift ." : "Alt Shift .");
  await setKey("");
  await shown(notAssigned);
  await setKey("Alt+Shift+K");
  await options.evaluate(() => browser.commands.reset("search-tabs"));
  await shown(byDefault);

  const ordinary = await openPalette("");
  assert.equal(await scope(ordinary), "contexts");

  const palette = await openPalette("#tabs");
  assert.equal(await scope(palette), "tabs");
  assert.match(await ctx.focused(palette), /#search/);
  await palette.waitForSelector("#results [role=option]");
  await ctx.shot(palette, "tab-search");
  await palette.keyboard.type("Alpha");
  await palette.waitForFunction(() => document.querySelectorAll("#results [role=option]").length === 1);
  await palette.keyboard.press("Escape");
  assert.equal(await palette.$eval("#search", input => input.value), "");
  assert.equal(await scope(palette), "tabs");
  await palette.keyboard.press("Backspace");
  assert.equal(await scope(palette), "all");
  log("focus after Backspace", await ctx.focused(palette));
  assert.match(await ctx.focused(palette), /#search/);

  assert.deepEqual(ctx.consoleErrors, []);
}
