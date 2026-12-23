// Settings → Shortcuts says which keys open a Firefox menu instead in Firefox's language (#345), at 1100 and 420 px, to
// a screen reader through the button's description, and in Settings' search. The harness has only an English Firefox, so
// the scenario changes the language Firefox reports, and Firefox's menus stay English. Works with --locale pl too.
export default async function menuKeysHint(ctx) {
  const {assert, log} = ctx;
  await ctx.openTab(ctx.pageUrl("Alpha page"));
  const setLanguage = language =>
    ctx.inFirefox(`{
      Services.locale.availableLocales = ["en-US", "${language}"];
      Services.locale.requestedLocales = ["${language}"];
      Services.locale.appLocaleAsBCP47;
    }`);
  // Opens Settings in a Firefox in this language, and returns the hint once the keys have loaded.
  const openSettings = async (language, width = 1100) => {
    assert.equal(await setLanguage(language), language);
    const page = await ctx.openExtensionPage("options.html#shortcuts", {width, height: 900});
    await page.waitForFunction(() => document.querySelector("[data-command=search-tabs] output .keys"));
    assert.equal(await page.evaluate(() => browser.i18n.getUILanguage()), language);
    return page;
  };
  const hint = page => page.$eval("#menu-keys-hint", item => (item.checkVisibility() ? item.textContent : ""));
  const expected = (page, key, keys) =>
    page.evaluate((key, keys) => browser.i18n.getMessage(key, ["", keys]), key, keys);

  for (const language of ["en-US", "es-MX", "pl"]) {
    const page = await openSettings(language);
    assert.equal(await hint(page), "", language);
    assert.equal(await page.$eval("#edit", button => button.getAttribute("aria-describedby")), null);
    await page.close();
  }

  const spain = await openSettings("es-ES");
  assert.equal(await hint(spain), await expected(spain, "optionsMenuKeys_one", "Alt+U"));
  await ctx.shot(spain, "one-key");
  await spain.close();

  const page = await openSettings("de");
  const both = await hint(page);
  log("German", both);
  assert.match(both, /Alt\+L \S+ Alt\+Shift\+L/);
  await ctx.shot(page, "two-keys");
  await ctx.colorScheme(page, "light");
  await ctx.shot(page, "two-keys-light");

  // Assistive technology reads the hint with the button that changes the keys.
  await page.focus("#shortcuts-title");
  assert.match((await ctx.tab(page))[0], /^button#edit/);
  const described = await ctx.inFirefox(`(async () => {
    const service = Cc["@mozilla.org/accessibilityService;1"].getService(Ci.nsIAccessibilityService);
    const actor = Services.wm.getMostRecentBrowserWindow().gBrowser.selectedBrowser;
    for (let i = 0; i < 50; i++) {
      const root = service.getAccessibleFor(actor);
      const find = node => {
        if (node.id === "edit") return node;
        for (let child = node.firstChild; child; child = child.nextSibling) {
          const found = find(child);
          if (found) return found;
        }
        return null;
      };
      const button = root && find(root);
      if (button) return button.description;
      await new Promise(done => setTimeout(done, 100));
    }
    return "no button";
  })()`);
  log("the button's accessible description", described);
  assert.equal(described, both);

  // Settings' search finds the hint by its words, and shows the button with it.
  await page.type("#settings-search", "menu alt+l");
  await ctx.settle();
  const found = await page.$$eval("#shortcuts [data-search]", rows =>
    rows.filter(row => row.checkVisibility()).map(row => row.querySelector("button")?.id),
  );
  assert.deepEqual(found, ["edit"]);
  await ctx.shot(page, "search");
  await page.keyboard.press("Escape");

  // Each changed key leaves the hint when the user comes back from Firefox's page.
  const change = async (name, shortcut) => {
    await page.evaluate((name, shortcut) => browser.commands.update({name, shortcut}), name, shortcut);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await ctx.settle();
  };
  await change("_execute_sidebar_action", "Alt+Shift+Period");
  assert.equal(await hint(page), await expected(page, "optionsMenuKeys_one", "Alt+L"));
  await change("search-tabs", "Alt+Shift+Comma");
  assert.equal(await hint(page), "");
  assert.equal(await page.$eval("#edit", button => button.getAttribute("aria-describedby")), null);
  await page.evaluate(() =>
    Promise.all(["search-tabs", "_execute_sidebar_action"].map(name => browser.commands.reset(name))),
  );
  await page.close();

  // Afrikaans has the most keys: the longest hint, at the narrowest width.
  const narrow = await openSettings("af", 420);
  assert.match(await hint(narrow), /Alt\+K, Alt\+L, Alt\+Shift\+L.* Alt\+U/);
  const overflow = await narrow.evaluate(() => ({
    page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    hint: document.querySelector("#menu-keys-hint").scrollWidth - document.querySelector("#menu-keys-hint").clientWidth,
  }));
  assert.deepEqual(overflow, {page: 0, hint: 0});
  await narrow.$eval("#edit", button => button.scrollIntoView({block: "center"}));
  await ctx.shot(narrow, "narrow");
  await setLanguage("en-US");

  assert.deepEqual(ctx.consoleErrors, []);
}
