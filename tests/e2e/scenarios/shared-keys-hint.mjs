// Settings → Shortcuts says which commands have the same key (#330), at 1100 and 420 px, to a screen reader through the
// button's description, and in Settings' search. Firefox runs only one of them. A shared key that opens a Firefox menu
// has only the hint about the menu. Works with --locale pl too.
export default async function sharedKeysHint(ctx) {
  const {assert, log} = ctx;
  await ctx.openTab(ctx.pageUrl("Alpha page"));
  const openSettings = async width => {
    const page = await ctx.openExtensionPage("options.html#shortcuts", {width, height: 900});
    await page.waitForFunction(() => document.querySelector("[data-command=search-tabs] output .keys"));
    return page;
  };
  const page = await openSettings(1100);
  const shown = (id, on = page) => on.$eval(`#${id}`, item => (item.checkVisibility() ? item.textContent : ""));
  const describedBy = () => page.$eval("#edit", button => button.getAttribute("aria-describedby"));
  // Sets a key as Firefox's own page does, and comes back to Settings.
  const change = async (name, shortcut) => {
    await page.evaluate((name, shortcut) => browser.commands.update({name, shortcut}), name, shortcut);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await ctx.settle();
  };
  const sentence = (key, ...commands) =>
    page.evaluate(
      (key, commands) => {
        const {getMessage} = browser.i18n;
        const names = commands.map(name => getMessage("optionsSharedKeyCommand", [getMessage(name)]));
        const list = new Intl.ListFormat(document.documentElement.lang).format(names);
        return getMessage("optionsSharedKey", [list, key]);
      },
      key,
      commands,
    );
  const how = await page.evaluate(() =>
    browser.i18n.getMessage("optionsSharedKeyChange", [browser.i18n.getMessage("optionsEditInFirefox")]),
  );

  assert.equal(await shown("shared-keys-hint"), "", "the default keys differ");
  assert.equal(await describedBy(), null);
  await ctx.shot(page, "nothing-shared");

  await change("search-tabs", "Alt+K");
  const two = `${await sentence("Alt+K", "commandOpenPalette", "commandSearchTabs")} ${how}`;
  assert.equal(await shown("shared-keys-hint"), two);
  assert.equal(await describedBy(), "shared-keys-hint");
  await ctx.shot(page, "one-shared-key");
  await ctx.colorScheme(page, "light");
  await ctx.shot(page, "one-shared-key-light");
  await ctx.colorScheme(page, "dark");

  // Settings' search finds the hint by its words, and shows the button with it.
  await page.focus("#shortcuts-title");
  assert.match((await ctx.tab(page))[0], /^button#edit/);
  await page.type("#settings-search", "alt+k");
  await ctx.settle();
  const found = await page.$$eval("#shortcuts [data-search]", rows =>
    rows.filter(row => row.checkVisibility()).map(row => row.querySelector("button")?.id),
  );
  assert.ok(found.includes("edit"), JSON.stringify(found));
  await page.keyboard.press("Escape");

  // The key runs one command, not both. Both only reach the extension as events here.
  await change("open-command-palette", "");
  await change("search-tabs", "Alt+Shift+Y");
  await change("previous-tab", "Alt+Shift+Y");
  await page.evaluate(() => {
    window.ran = [];
    browser.commands.onCommand.addListener(name => window.ran.push(name));
  });
  await ctx.inFirefox(`{
    const win = Services.wm.getMostRecentBrowserWindow();
    const input = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
    if (!input.beginInputTransactionForTests(win)) throw new Error("no input");
    const keys = [["Alt", "AltLeft", 18], ["Shift", "ShiftLeft", 16], ["Y", "KeyY", 89]].map(
      ([key, code, keyCode]) => new win.KeyboardEvent("", {key, code, keyCode}),
    );
    for (const key of keys) input.keydown(key);
    for (const key of keys.reverse()) input.keyup(key);
    1;
  }`);
  await ctx.settle(500);
  const ran = await page.evaluate(() => window.ran);
  log("commands that one press of the shared key ran", ran);
  assert.equal(ran.length, 1);
  await page.evaluate(() => Promise.all(["open-command-palette"].map(name => browser.commands.reset(name))));
  await ctx.refocus(page);

  // One key that opens a menu, and one that does not: each is named once. Alt+H is Help in an English Firefox.
  await change("search-tabs", "Alt+H");
  await change("previous-tab", "Alt+H");
  assert.equal(await shown("shared-keys-hint"), "");
  assert.equal((await shown("menu-keys-hint")).split("Alt+H").length, 2, await shown("menu-keys-hint"));
  assert.equal(await describedBy(), "menu-keys-hint");
  await change("_execute_browser_action", "Alt+K");
  assert.equal(
    await shown("shared-keys-hint"),
    `${await sentence("Alt+K", "commandOpenContexts", "commandOpenPalette")} ${how}`,
  );
  assert.equal(await describedBy(), "menu-keys-hint shared-keys-hint");
  await ctx.shot(page, "menu-key-and-shared-key");

  // Two shared keys at the narrowest width.
  await change("search-tabs", "Alt+Shift+L");
  await change("previous-tab", "Alt+Shift+L");
  const narrow = await openSettings(420);
  const both = await shown("shared-keys-hint", narrow);
  log("two shared keys", both);
  assert.ok(both.includes("Alt+K") && both.includes("Alt+Shift+L"), both);
  assert.equal(await shown("menu-keys-hint", narrow), "");
  assert.deepEqual(
    await narrow.evaluate(() =>
      [document.documentElement, document.querySelector("#shared-keys-hint")].map(
        item => item.scrollWidth - item.clientWidth,
      ),
    ),
    [0, 0],
  );
  await narrow.$eval("#edit", button => button.scrollIntoView({block: "center"}));
  await ctx.shot(narrow, "narrow");
  await narrow.close();

  for (const name of ["_execute_browser_action", "search-tabs", "previous-tab"]) {
    await page.evaluate(name => browser.commands.reset(name), name);
  }
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await ctx.settle();
  assert.equal(await shown("shared-keys-hint"), "", "it goes away with the last shared key");
  assert.equal(await describedBy(), null);
  assert.deepEqual(ctx.consoleErrors, []);
}
