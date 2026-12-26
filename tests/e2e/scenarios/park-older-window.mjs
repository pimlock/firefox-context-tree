// Parking a window that is older than its context asks first when saved tabs that aren't open in it would be lost, and
// names them: with the sidebar's button, also with Ask before parking off, with Archive context…, and in the palette with
// its key and with Switch. Cancel changes nothing (#423). At 200 px and with large text nothing is cut off. Works with
// --locale pl.
export default async function parkOlderWindow(ctx) {
  const {assert} = ctx;
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const control = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
  const message = (key, ...args) => control.evaluate((name, values) => window.t(name, ...values), key, args);
  const lossText = count => control.evaluate(n => window.tp("parkDropsTabs", n), count);
  const native = windowId => control.evaluate(id => browser.tabs.query({windowId: id}), windowId);
  const windowIds = () => control.evaluate(async () => (await browser.windows.getAll()).map(({id}) => id));
  const record = async contextId => (await ctx.call(control, "context.get", {contextId})).tabs.map(tab => tab.title);
  const LATER = [
    "Trains",
    "A very long title of a page about the night ferry across the bay",
    "Weather",
    "Food",
    "Maps",
    "Beach",
  ];

  // A context with `later` tabs that were opened in a window that is gone, and the older window without them.
  const older = async (name, later) => {
    const first = await control.evaluate(
      async urls => (await browser.windows.create({url: urls})).id,
      ["Hotels", "Lakes"].map(title => ctx.pageUrl(title)),
    );
    await until("the pages load", async () =>
      (await native(first)).every(tab => tab.title && tab.status === "complete" && tab.url !== "about:blank"),
    );
    const {id} = await ctx.call(control, "context.bind", {windowId: first, name});
    await ctx.call(control, "context.park", {windowId: first});
    const {windowId: newer} = await ctx.call(control, "context.open", {contextId: id});
    await control.evaluate(
      async (windowId, urls) => {
        for (const url of urls) await browser.tabs.create({windowId, url, active: false});
      },
      newer,
      later.map(title => ctx.pageUrl(title)),
    );
    await until("they are saved", async () => {
      const titles = await record(id);
      return later.every(title => titles.includes(title));
    });
    await ctx.call(control, "context.park", {windowId: newer});
    const before = await windowIds();
    await control.evaluate(async () => {
      const closed = (await browser.sessions.getRecentlyClosed()).filter(item => item.window);
      await browser.sessions.restore(closed[1].window.sessionId);
    });
    let windowId;
    await until("the older window is back", async () => {
      windowId = (await windowIds()).find(item => !before.includes(item));
      return windowId !== undefined && (await native(windowId)).length === 2;
    });
    await control.evaluate(win => browser.windows.update(win, {focused: true}), windowId);
    await ctx.settle(1500);
    return {id, name, windowId, titles: await record(id)};
  };
  const setAsking = value => control.evaluate(asks => browser.storage.local.set({"askBeforeParking.v1": asks}), value);
  const isCut = page =>
    page.evaluate(() => {
      const dialog = document.querySelector("dialog:modal");
      const box = dialog.getBoundingClientRect();
      const buttons = [...dialog.querySelectorAll("button")].map(button => button.getBoundingClientRect());
      return (
        dialog.scrollWidth > dialog.clientWidth ||
        box.right > innerWidth ||
        box.bottom > innerHeight ||
        buttons.some(button => button.right > box.right || button.bottom > box.bottom)
      );
    });
  const textZoom = async (page, value) => {
    const tabId = await page.evaluate(async () => (await browser.tabs.getCurrent()).id);
    await ctx.inFirefox(`{
      const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const tab = ExtensionParent.apiManager.global.tabTracker.getTab(${tabId});
      tab.linkedBrowser.browsingContext.textZoom = ${value};
    }`);
    await ctx.settle();
  };
  const changesNothing = async context => {
    await ctx.settle(500);
    assert.ok((await windowIds()).includes(context.windowId), "the window stays");
    const now = await record(context.id);
    for (const title of context.titles) assert.ok(now.includes(title), `${title} is still saved`);
  };

  // The sidebar's Park button, with the keyboard.
  const trip = await older("Trip", LATER);
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 200, height: 640});
  await sidebar.waitForFunction(() => !document.querySelector("#older-window").hidden);
  const park = async () => {
    await sidebar.focus("#park");
    await sidebar.keyboard.press("Enter");
    await sidebar.waitForSelector("#park-dialog[open]");
  };
  await park();
  const spoken = await sidebar.evaluate(() => {
    const dialog = document.querySelector("#park-dialog");
    const ids = dialog.getAttribute("aria-describedby").split(" ");
    return ids.map(id => document.getElementById(id).innerText).join(" ");
  });
  assert.ok(spoken.includes(await lossText(LATER.length)), spoken);
  for (const title of LATER.slice(0, 5)) assert.ok(spoken.includes(title), title);
  assert.ok(!spoken.includes(LATER[5]), "the sixth is only counted");
  assert.match(await ctx.focused(sidebar), /value=cancel|Cancel|Anuluj/);
  assert.equal(await isCut(sidebar), false, "200 px");
  for (const scheme of ["light", "dark"]) {
    await ctx.colorScheme(sidebar, scheme);
    await ctx.shot(sidebar, `sidebar-200-${scheme}`);
  }
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForSelector("#park-dialog:not([open])");
  assert.match(await ctx.focused(sidebar), /#park/);
  await changesNothing(trip);

  // Without Ask before parking, the question still comes, about these tabs only. Escape cancels it.
  await setAsking(false);
  await park();
  assert.equal(await sidebar.$eval("#park-description", node => node.checkVisibility()), false);
  await ctx.shot(sidebar, "sidebar-200-not-asking");
  await textZoom(sidebar, 2);
  assert.equal(await sidebar.evaluate(() => document.querySelector("#park-dialog").scrollWidth <= 200), true);
  await ctx.shot(sidebar, "sidebar-200-large-text");
  await textZoom(sidebar, 1);
  await sidebar.keyboard.press("Escape");
  await sidebar.waitForSelector("#park-dialog:not([open])");
  await changesNothing(trip);

  // Archive context… says it in its own question.
  await sidebar.evaluate(() => window.showArchiveDialog());
  await sidebar.waitForSelector("#archive-dialog[open]");
  assert.ok((await ctx.text(sidebar, "#archive-loss")).includes(await lossText(LATER.length)));
  assert.equal(await isCut(sidebar), false, "the archive question at 200 px");
  await ctx.shot(sidebar, "sidebar-200-archive");
  await sidebar.click("#cancel-archive");
  await changesNothing(trip);

  // Yes parks it, with what the window has.
  await park();
  await sidebar.keyboard.press("Tab");
  await sidebar.keyboard.press("Enter");
  await until("the window closed", async () => !(await windowIds()).includes(trip.windowId));
  const left = await record(trip.id);
  for (const title of LATER) assert.ok(!left.includes(title), `${title} is gone`);
  assert.ok(left.includes("Hotels"));

  // The palette: its park key, then Switch.
  await ctx.refocus(control);
  const garden = await older("Garden", ["Seeds"]);
  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await ctx.paletteLoaded(palette);
  const asks = async label => {
    await palette.waitForSelector("#park-dialog[open]");
    const text = await ctx.text(palette, "#park-dialog");
    assert.ok(text.includes(await lossText(1)) && text.includes("Seeds"), text);
    assert.equal((await ctx.text(palette, "#park-confirm")).trim(), label);
  };
  await palette.keyboard.type("@Garden");
  await ctx.settle(300);
  await palette.keyboard.down("Shift");
  await palette.keyboard.press("Delete");
  await palette.keyboard.up("Shift");
  await asks(await message("parkContext"));
  await palette.keyboard.press("Escape");
  await palette.waitForSelector("#park-dialog:not([open])");
  await changesNothing(garden);

  await palette.$eval("#search", input => input.select());
  await palette.keyboard.type("Trip");
  await ctx.settle(300);
  const switches = async () => {
    await palette.keyboard.down("Control");
    await palette.keyboard.press("Enter");
    await palette.keyboard.up("Control");
  };
  await switches();
  await asks(await message("paletteSwitch"));
  for (const scheme of ["light", "dark"]) {
    await ctx.colorScheme(palette, scheme);
    await ctx.shot(palette, `palette-switch-${scheme}`);
  }
  await palette.keyboard.press("Enter");
  await palette.waitForSelector("#park-dialog:not([open])");
  await changesNothing(garden);
  assert.match(await ctx.focused(palette), /#search/);
  await switches();
  await asks(await message("paletteSwitch"));
  await palette.keyboard.press("Tab");
  await palette.keyboard.press("Enter");
  await until("the window closed", async () => !(await windowIds()).includes(garden.windowId));
  assert.ok(!(await record(garden.id)).includes("Seeds"));
  await until("Trip is open", async () =>
    (await ctx.call(control, "context.list")).some(context => context.id === trip.id && context.windowId !== null),
  );
  assert.deepEqual(ctx.consoleErrors, []);
}
