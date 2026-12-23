// "Go to previous tab" (#165): its key in Settings and the palette, and where it goes: back and forth in one window,
// past closed, hidden, moved and never viewed tabs, to an unloaded tab, after the extension restarts, and in a context
// that was parked and reopened. The key is not pressed: the scenario runs what Firefox runs for it. Works with
// --locale pl too.
const EXTENSION_ID = "context-tree@pimlock.github.io";
const TAB = id =>
  `ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs")
    .ExtensionParent.apiManager.global.tabTracker.getTab(${id})`;

export default async function previousTab(ctx) {
  const {assert, log} = ctx;
  let control = await ctx.openExtensionPage("options.html#shortcuts", {width: 900, height: 700});
  const message = key => control.evaluate(name => browser.i18n.getMessage(name), key);
  const label = await message("commandPreviousTab");
  const firstWindow = await control.evaluate(async () => (await browser.windows.getCurrent()).id);

  const row = ".shortcut-settings[data-command=previous-tab]";
  const shown = async expected => {
    await control.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await control.waitForFunction(
      (selector, text) => {
        const output = document.querySelector(`${selector} output`);
        return (output.querySelector(".keys")?.ariaLabel ?? output.textContent) === text;
      },
      {timeout: 5000},
      row,
      expected,
    );
  };
  assert.equal(await ctx.text(control, `${row} > span`), label);
  await shown("Alt U");
  await ctx.shot(control, "settings-default");
  await control.evaluate(() => browser.commands.update({name: "previous-tab", shortcut: ""}));
  await shown(await message("optionsNotAssigned"));
  await control.evaluate(() => browser.commands.update({name: "previous-tab", shortcut: "Alt+Shift+Period"}));
  await shown("Alt Shift .");
  await ctx.shot(control, "settings-set");

  // A window of its own, driven from the Settings page in the first one.
  const openWindow = async titles => {
    const opened = await control.evaluate(
      async urls => {
        const {id, tabs} = await browser.windows.create({url: urls});
        return {id, tabs: tabs.map(tab => tab.id)};
      },
      titles.map(title => ctx.pageUrl(title)),
    );
    await ctx.settle(1200);
    return opened;
  };
  const focus = async id => {
    await control.evaluate(id => browser.windows.update(id, {focused: true}), id);
    await ctx.settle(400);
  };
  const view = async id => {
    await control.evaluate(id => browser.tabs.update(id, {active: true}), id);
    await ctx.settle(150);
  };
  const activeIn = windowId =>
    control.evaluate(async windowId => (await browser.tabs.query({windowId, active: true}))[0].id, windowId);
  const press = () =>
    ctx.inFirefox(`{
      const win = Services.wm.getMostRecentBrowserWindow();
      const keys = [...win.document.querySelectorAll("keyset[id^=ext-keyset-id] key")];
      const key = keys.find(key => key.getAttribute("modifiers") === "alt,shift" && key.getAttribute("keycode") === "VK_PERIOD"
        || key.getAttribute("modifiers") === "alt,shift" && key.getAttribute("key") === ".");
      if (!key) throw new Error("The key is not registered: " + keys.map(key => key.outerHTML).join());
      key.doCommand();
      1;
    }`);
  const goesTo = async (windowId, expected, what, run = press) => {
    await run();
    for (let i = 0; i < 40 && (await activeIn(windowId)) !== expected; i++) await ctx.settle(50);
    assert.equal(await activeIn(windowId), expected, what);
    await ctx.settle(250);
  };
  const staysOn = async (windowId, expected, what) => {
    await press();
    await ctx.settle(600);
    assert.equal(await activeIn(windowId), expected, what);
  };

  const main = await openWindow(["Alpha page", "Beta page", "Gamma page", "Delta page"]);
  const [alpha, beta, gamma, delta] = main.tabs;
  for (const id of [alpha, beta, gamma, delta]) await view(id);

  await goesTo(main.id, gamma, "goes to the tab viewed before");
  await goesTo(main.id, delta, "pressed again, it returns");
  await press();
  await press();
  await ctx.settle(800);
  assert.equal(await activeIn(main.id), delta, "two quick presses return too");

  await control.evaluate(id => browser.tabs.remove(id), gamma);
  await goesTo(main.id, beta, "a closed tab is skipped");

  // Viewed last: Beta, Delta, Alpha.
  await ctx.inFirefox(`{ const tab = ${TAB(delta)}; tab.documentGlobal.gBrowser.hideTab(tab); 1; }`);
  assert.equal(await control.evaluate(async id => (await browser.tabs.get(id)).hidden, delta), true);
  await goesTo(main.id, alpha, "a hidden tab is skipped");
  await ctx.inFirefox(`{ const tab = ${TAB(delta)}; tab.documentGlobal.gBrowser.showTab(tab); 1; }`);

  await control.evaluate(id => browser.tabs.discard(id), beta);
  assert.equal(await control.evaluate(async id => (await browser.tabs.get(id)).discarded, beta), true);
  await goesTo(main.id, beta, "an unloaded tab is shown");
  assert.equal(await control.evaluate(async id => (await browser.tabs.get(id)).discarded, beta), false);

  const background = await control.evaluate(
    async (windowId, url) => (await browser.tabs.create({windowId, url, active: false})).id,
    main.id,
    ctx.pageUrl("Opened in the background"),
  );
  await ctx.settle(400);
  await goesTo(main.id, alpha, "a tab that was never viewed is skipped");
  await view(background);
  await goesTo(main.id, alpha, "once viewed, that tab has a tab before it");

  // Another window: viewed later, but not where the key was pressed.
  const other = await openWindow(["Other one", "Other two"]);
  await view(other.tabs[1]);
  await focus(main.id);
  await goesTo(main.id, background, "it stays in the window");
  assert.equal(await activeIn(other.id), other.tabs[1], "the other window keeps its tab");
  await control.evaluate((tabId, windowId) => browser.tabs.move(tabId, {windowId, index: -1}), alpha, other.id);
  await ctx.settle(500);
  await goesTo(main.id, beta, "a tab moved to another window is skipped");
  await view(delta);

  // The real toolbar palette, over the same window.
  await control.evaluate(id => browser.browserAction.openPopup({windowId: id}), main.id);
  await ctx.paletteLoaded(control, {popup: true});
  await control.waitForFunction(
    () => browser.extension.getViews({type: "popup"})[0]?.document.querySelector("#results [role=option]"),
    {timeout: 10000},
  );
  const inPalette = (fn, ...args) =>
    control.evaluate(
      (source, values) => {
        const [popup] = browser.extension.getViews({type: "popup"});
        return new popup.Function("args", `return (${source})(...args)`)(values);
      },
      fn.toString(),
      args,
    );
  await inPalette(text => {
    const search = document.querySelector("#search");
    search.value = `>${text}`;
    search.dispatchEvent(new Event("input"));
  }, label);
  await control.evaluate(
    () => new Promise(done => browser.extension.getViews({type: "popup"})[0].requestAnimationFrame(() => done())),
  );
  await ctx.settle();
  assert.equal(
    await inPalette(() => document.querySelector("#results [aria-selected=true] .label").textContent),
    label,
  );
  await goesTo(main.id, beta, "the palette's command goes to the same tab", () =>
    inPalette(() => {
      const enter = {key: "Enter", bubbles: true, cancelable: true};
      document.querySelector("#search").dispatchEvent(new KeyboardEvent("keydown", enter));
    }),
  );
  const popups = await control.evaluate(() => browser.extension.getViews({type: "popup"}).length);
  assert.equal(popups, 0, "the palette closes");

  // Parked and reopened, every tab has another browser ID.
  await ctx.call(control, "context.bind", {windowId: main.id, name: "Trip"});
  await focus(firstWindow);
  await ctx.call(control, "context.park", {windowId: main.id});
  const trip = (await ctx.call(control, "context.list")).find(context => context.name === "Trip");
  assert.equal(trip.windowId, null);
  const {windowId: reopened} = await ctx.call(control, "context.open", {contextId: trip.id});
  await ctx.settle(1500);
  const titled = async (windowId, url) =>
    control.evaluate(
      async (windowId, url) => {
        const tabs = await browser.tabs.query({windowId});
        return tabs.find(tab => tab.url === url).id;
      },
      windowId,
      url,
    );
  const again = {
    beta: await titled(reopened, ctx.pageUrl("Beta page")),
    delta: await titled(reopened, ctx.pageUrl("Delta page")),
  };
  assert.equal(await activeIn(reopened), again.beta);
  await goesTo(reopened, again.delta, "a reopened context goes to the tab viewed before it was parked");

  // The stored times outlive the background. The window in front gets the next Settings page.
  await focus(firstWindow);
  await ctx.flushConsoleErrors();
  await ctx.inFirefox(`(async () => {
    const {AddonManager} = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
    const addon = await AddonManager.getAddonByID("${EXTENSION_ID}");
    await addon.disable();
    await addon.enable();
    return 1;
  })()`);
  await ctx.settle(1500);
  control = await ctx.openExtensionPage("options.html#shortcuts", {width: 900, height: 700});
  assert.notEqual(await control.evaluate(async () => (await browser.windows.getCurrent()).id), reopened);
  await focus(reopened);
  await goesTo(reopened, again.beta, "it still works after the extension restarts");

  // A window with nothing to go back to: the key does nothing, and the palette says why.
  const alone = await openWindow(["Lonely page"]);
  await staysOn(alone.id, alone.tabs[0], "nothing to go back to");
  const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
  await ctx.paletteLoaded(palette);
  await control.evaluate(id => browser.tabs.remove(id), alone.tabs[0]);
  await ctx.settle(300);
  await palette.type("#search", label);
  await ctx.settle();
  assert.equal(await palette.$eval("#results [aria-selected=true] .meta", meta => meta.textContent), "AltShift.");
  await ctx.shot(palette, "command");
  await palette.keyboard.press("Enter");
  const nothing = await message("error_noPreviousTab");
  await palette.waitForFunction(text => document.querySelector("#status").textContent === text, {}, nothing);
  assert.match(await ctx.focused(palette), /^input#search/);
  await ctx.shot(palette, "nothing-to-go-back-to");
  await ctx.colorScheme(palette, "light");
  await ctx.shot(palette, "nothing-to-go-back-to-light");
  log("message", nothing);

  assert.deepEqual(ctx.consoleErrors, []);
}
