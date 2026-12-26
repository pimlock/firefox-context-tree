// Settings: Home with the often changed rows, a page per topic, and one search across them. A tool connected over the
// real context-tree binary gets its level on Tools and agents, or everything is approved with one switch.
// Works with --locale pl too.

export default async function settingsPages(ctx) {
  const {assert, log} = ctx;
  const settings = await ctx.openExtensionPage("options.html", {width: 1100, height: 900});
  const visible = selector =>
    settings.$$eval(selector, items => items.filter(item => item.checkVisibility()).map(item => item.id));
  const open = async id => {
    await settings.click(`.settings-nav a[href="#${id}"]`);
    await settings.waitForFunction(pane => !document.getElementById(pane).hidden, {}, id);
    assert.deepEqual(await visible(".pane"), [id]);
  };
  const stored = key => settings.evaluate(async name => (await browser.storage.local.get(name))[name], key);
  const message = (key, ...subs) => settings.evaluate((k, values) => browser.i18n.getMessage(k, values), key, subs);
  const search = async text => {
    await settings.click("#settings-search");
    await settings.keyboard.press("Escape");
    await settings.type("#settings-search", text);
  };

  await settings.evaluate(() => browser.runtime.sendMessage({bridge: "disconnect"}));
  await settings.waitForSelector('#settings-main[data-bridge="off"]');
  assert.deepEqual(await visible(".pane"), ["home"]);
  assert.deepEqual(await visible("#home-often .row"), [
    "density-row",
    "show-tab-age-row",
    "ask-before-parking-row",
    "search-bookmarks-row",
  ]);
  assert.deepEqual(await visible("#requests"), [], "nothing waits for an answer");
  assert.deepEqual(await visible(".needs-connection"), [], "no tool settings while the connection is off");
  await ctx.shot(settings, "home");

  // A row on Home is the same control as on its own page.
  await settings.select("#density", "compact");
  await settings.click("#show-tab-age-row strong");
  await settings.waitForFunction(
    async () => (await browser.storage.local.get("sidebarShowTabAge.v1"))["sidebarShowTabAge.v1"] === false,
  );
  assert.equal(await stored("sidebarDensity.v1"), "compact");
  await open("appearance");
  assert.equal(await settings.$eval("#density", select => select.value), "compact");
  assert.equal(await settings.$eval("#show-tab-age", input => input.checked), false);
  await ctx.shot(settings, "appearance");
  await open("tabs");
  await ctx.shot(settings, "tabs");

  // The tab's title names the page, also after going back and forward.
  const pageTitle = async key => message("optionsOpenPageTitle", await message(key));
  const titled = async (id, title) => {
    await settings.waitForFunction(pane => !document.getElementById(pane).hidden, {}, id);
    assert.equal(await settings.title(), title);
  };
  await titled("tabs", await pageTitle("optionsTabsAndContexts"));
  await settings.evaluate(() => history.back());
  await titled("appearance", await pageTitle("optionsAppearance"));
  await settings.evaluate(() => history.forward());
  await titled("tabs", await pageTitle("optionsTabsAndContexts"));
  await open("home");
  await titled("home", await message("optionsPageTitle"));

  // Shortcuts are recorded by pressing them, with the keyboard only.
  await open("search");
  await settings.focus("#shortcut-saved");
  await settings.keyboard.press("Enter");
  assert.match(await ctx.focused(settings), /^button#shortcut-saved/);
  await ctx.shot(settings, "search-recording");
  await settings.keyboard.down("Control");
  await settings.keyboard.press("9");
  await settings.keyboard.up("Control");
  await settings.waitForSelector("#shortcut-saved .key");
  await settings.waitForFunction(() => !document.querySelector("#search-shortcuts-reset").hidden);
  assert.equal((await stored("searchShortcuts.v2")).saved, "Control+9");
  assert.match(await ctx.focused(settings), /^button#shortcut-saved/, "focus stays on the shortcut");
  await settings.click("#search-shortcuts-reset");
  await settings.waitForFunction(() => document.querySelector("#search-shortcuts-reset").hidden);
  await settings.waitForFunction(() => document.activeElement.id === "shortcut-bookmarks");
  await open("shortcuts");
  await settings.waitForSelector(".shortcut-settings .key");
  await ctx.shot(settings, "shortcuts");

  // Search shows matching rows from every page, under the page's name.
  await search(await message("optionsTabDividersDescription"));
  assert.deepEqual(await visible(".pane"), ["appearance"]);
  assert.deepEqual(await visible(".pane [data-search]"), ["tab-dividers-row"]);
  await ctx.shot(settings, "search-results");
  await search((await message("optionsTools")).split(" ").at(-1));
  assert.deepEqual(await visible(".pane"), ["tools"]);
  await search((await message("optionsShortcutsKeywords")).split(" ")[0]);
  assert.ok((await visible(".pane")).includes("shortcuts"));
  const eventLog = await message("commandActionEventLog");
  await search(eventLog);
  assert.equal(await ctx.text(settings, "#activity-results"), eventLog);
  await search("zzz");
  assert.deepEqual(await visible(".pane"), []);
  assert.equal(await ctx.text(settings, "#settings-empty"), await message("optionsNoMatches"));
  await settings.keyboard.press("Escape");
  assert.deepEqual(await visible(".pane"), ["shortcuts"], "Esc goes back to the page");

  // Tools and agents.
  await open("tools");
  await settings.click("#bridge-enabled");
  await settings.waitForSelector('#settings-main[data-bridge="connected"]');
  assert.match(await ctx.focused(settings), /^input#bridge-enabled/);
  await ctx.shot(settings, "tools-empty");
  const pairing = await ctx.bridge("pair", "--write", "--no-wait", "--name", "Command line");
  const code = pairing.stdout.match(/[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}/)[0];
  await open("home");
  await settings.waitForFunction(
    text => document.querySelector("#client-pairings").textContent.includes(text),
    {},
    code,
  );
  assert.equal(await settings.$eval(".nav-attention", dot => dot.checkVisibility()), true);
  await ctx.shot(settings, "home-request");
  await settings.click("#client-pairings .client-scopes > label:first-child input");
  await settings.focus("#client-pairings .actions button.primary");
  await settings.keyboard.press("Enter");
  await ctx.answerFirefox(true);
  await settings.waitForFunction(() => !document.querySelector("#client-pairings .client-card"));
  await settings.waitForFunction(() => document.activeElement.id === "home-title");
  await ctx.shot(settings, "home-connected");
  await settings.click("#home-tools-link");
  await settings.waitForSelector("#client-list .segmented");

  const pressed = () => settings.$eval("#client-list [aria-pressed=true]", button => button.textContent);
  const choose = async index => {
    const button = `#client-list .segmented button:nth-child(${index})`;
    await settings.click(button);
    await settings.waitForSelector(`${button}[aria-pressed=true]`);
  };
  assert.equal(await pressed(), await message("accessAsk"));
  await settings.click("#client-list summary");
  await ctx.shot(settings, "tool-details");
  const [, , notes] = await settings.$$("#client-list .client-access > div:last-child input");
  await notes.click();
  await settings.waitForFunction(
    text => document.querySelector("#client-list summary").textContent.includes(text),
    {},
    await message("clientSkips", await message("actionCapabilityNotes")),
  );
  assert.equal(await settings.$eval("#client-list details", details => details.open), true);
  await choose(3);
  const focused = await ctx.focused(settings);
  log("focus after choosing a level", focused);
  assert.ok(focused.includes(await message("accessAuto")), "focus stays on the level");
  await ctx.shot(settings, "tool-does-not-ask");
  await choose(1);

  await settings.click("#approve-everything");
  await settings.waitForSelector("#client-list .client-summary");
  assert.equal(await settings.$eval("#approve-everything", input => input.checked), true);
  await ctx.shot(settings, "approve-everything");
  await ctx.colorScheme(settings, "light");
  await ctx.shot(settings, "approve-everything-light");
  await settings.click("#approve-everything");
  await settings.waitForSelector("#client-list .segmented");
  assert.equal(await pressed(), await message("accessRead"), "the tool's own level is kept");
  await ctx.shot(settings, "tools-light");

  // The palette's command leads to the switch, which takes the focus once it is ready.
  const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
  await ctx.paletteLoaded(palette);
  await palette.type("#search", await palette.evaluate(() => browser.i18n.getMessage("commandAutoApprove")));
  await palette.waitForFunction(() => document.querySelectorAll("#results [role=option]").length === 1);
  await palette.keyboard.press("Enter").catch(() => {});
  const linked = await ctx.openedPage(ctx.url("options.html#approve-everything"));
  await linked.waitForFunction(() => document.activeElement.id === "approve-everything");
  await linked.close();
  await ctx.refocus(settings);

  await settings.click("#bridge-enabled");
  await settings.waitForSelector('#settings-main[data-bridge="off"]');
  assert.deepEqual(await visible(".needs-connection"), []);

  const narrow = await ctx.openExtensionPage("options.html#tools", {width: 420, height: 900});
  await narrow.waitForSelector("#bridge-enabled:not(:disabled)");
  assert.equal(await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await ctx.shot(narrow, "narrow");

  assert.deepEqual(ctx.consoleErrors, []);
}
