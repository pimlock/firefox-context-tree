// Archive context… when two windows show the same context (#466): the question says that both close. The newer window's
// pages and every tab of both are archived, from whichever window it is asked, and restored they open in one window. A
// page that keeps a window open stops it: everything is saved, and one sentence says so. Works with --locale pl.
export default async function archiveTwoWindows(ctx) {
  const {assert} = ctx;
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const control = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
  const message = (key, ...args) => control.evaluate((name, values) => window.t(name, values), key, args);
  const native = windowId => control.evaluate(id => browser.tabs.query({windowId: id}), windowId);
  const windowIds = () => control.evaluate(async () => (await browser.windows.getAll()).map(({id}) => id));
  const record = async id => (await ctx.call(control, "context.get", {contextId: id})).tabs.map(tab => tab.title);
  const archived = async name => (await ctx.call(control, "archive.list")).find(context => context.name === name);
  const open = (windowId, title) =>
    control.evaluate(
      (id, url) => browser.tabs.create({windowId: id, url, active: false}).then(tab => tab.id),
      windowId,
      ctx.pageUrl(title),
    );

  const twoWindows = async name => {
    const first = await control.evaluate(
      async urls => (await browser.windows.create({url: urls})).id,
      ["Hotels", "Trains"].map(title => ctx.pageUrl(`${name} ${title}`)),
    );
    await until("the pages load", async () =>
      (await native(first)).every(tab => tab.status === "complete" && tab.title.startsWith(name)),
    );
    const {id} = await ctx.call(control, "context.bind", {windowId: first, name});
    await ctx.call(control, "context.park", {windowId: first});
    const {windowId: newer} = await ctx.call(control, "context.open", {contextId: id});
    await until("two tabs", async () => (await native(newer)).length === 2);
    const [, trains] = await native(newer);
    await control.evaluate(
      (tabId, url) => browser.tabs.update(tabId, {url}),
      trains.id,
      ctx.pageUrl(`${name} Trains later`),
    );
    await open(newer, `${name} Weather`);
    await until("they are saved", async () => {
      const titles = await record(id);
      return titles.includes(`${name} Weather`) && titles.includes(`${name} Trains later`);
    });
    const before = await windowIds();
    await control.evaluate(async () => {
      const {window} = (await browser.sessions.getRecentlyClosed()).find(item => item.window);
      await browser.sessions.restore(window.sessionId);
    });
    let older;
    await until("the older window is back", async () => {
      older = (await windowIds()).find(windowId => !before.includes(windowId));
      return older !== undefined && (await native(older)).length === 2;
    });
    await open(older, `${name} Food`);
    await until("its new tab is saved", async () => (await record(id)).includes(`${name} Food`));
    return {id, older, newer};
  };
  const sidebarIn = async (windowId, name) => {
    await control.evaluate(id => browser.windows.update(id, {focused: true}), windowId);
    await ctx.settle(500);
    const page = await ctx.openExtensionPage("sidebar.html", {width: 200, height: 640});
    await page.waitForFunction(expected => document.querySelector("#context-name").textContent === expected, {}, name);
    return page;
  };
  const hint = await message("archiveHintBoth");

  // From the older window, with the sidebar's question and the keyboard.
  const trip = await twoWindows("Trip");
  const sidebar = await sidebarIn(trip.older, "Trip");
  await sidebar.evaluate(() => window.showArchiveDialog());
  await sidebar.waitForSelector("#archive-dialog[open]");
  assert.equal(await ctx.text(sidebar, "#archive-hint"), hint);
  assert.equal(
    await sidebar.$eval("#archive-loss", box => box.hidden),
    true,
    "nothing is lost, so nothing else is asked",
  );
  for (const scheme of ["light", "dark"]) {
    await ctx.colorScheme(sidebar, scheme);
    await ctx.shot(sidebar, `sidebar-200-${scheme}`);
  }
  await sidebar.keyboard.type("Next summer");
  await sidebar.keyboard.down("Control");
  await sidebar.keyboard.press("Enter").catch(() => {});
  await until("both windows closed", async () => {
    const ids = await windowIds();
    return !ids.includes(trip.older) && !ids.includes(trip.newer);
  });
  await until("it is archived", async () => Boolean(await archived("Trip")));
  const {note, tabs} = await archived("Trip");
  const pages = tabs.map(tab => tab.title).filter(title => title.startsWith("Trip"));
  assert.equal(note, "Next summer");
  assert.deepEqual(pages.sort(), ["Trip Food", "Trip Hotels", "Trip Trains later", "Trip Weather"]);
  await ctx.refocus(control);
  await control.keyboard.up("Control").catch(() => {});
  await ctx.call(control, "archive.restore", {contextId: trip.id});
  const {windowId: again} = await ctx.call(control, "context.open", {contextId: trip.id});
  await until("one window with every tab", async () => (await native(again)).length === tabs.length);
  await ctx.call(control, "context.park", {windowId: again});

  // The palette says the same.
  const garden = await twoWindows("Garden");
  await control.evaluate(id => browser.windows.update(id, {focused: true}), garden.newer);
  await ctx.settle(500);
  const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
  await ctx.paletteLoaded(palette);
  await palette.keyboard.type(await message("archiveMenu"));
  await ctx.settle(300);
  await palette.keyboard.press("Enter");
  await palette.waitForSelector("#note");
  assert.ok((await ctx.text(palette, "#preview")).includes(hint));
  await ctx.shot(palette, "palette");
  await palette.close();

  // A page in the older window asks before it closes, and the user stays.
  const url = ctx.pageUrl("Garden Draft");
  await control.evaluate((windowId, address) => browser.tabs.create({windowId, url: address}), garden.older, url);
  await until("the draft is saved", async () => (await record(garden.id)).includes("Garden Draft"));
  const draft = (await ctx.browser.pages()).find(page => page.url() === url);
  draft.on("dialog", dialog => void dialog.dismiss());
  await draft.evaluate(() => {
    document.body.append(Object.assign(document.createElement("textarea"), {id: "draft"}));
    window.addEventListener("beforeunload", event => event.preventDefault());
  });
  await draft.click("#draft");
  await draft.keyboard.type("Unsent");
  const inNewer = await sidebarIn(garden.newer, "Garden");
  await inNewer.evaluate(() => window.showArchiveDialog());
  await inNewer.waitForSelector("#archive-dialog[open]");
  await inNewer.click("#archive-confirm");
  const expected = await message("error_windowNotArchived", "Garden Draft");
  await until("it says why", async () => (await ctx.text(inNewer, "#status")) === expected);
  await ctx.shot(inNewer, "stays-open");
  assert.equal(await archived("Garden"), undefined, "nothing is archived");
  const ids = await windowIds();
  assert.ok(ids.includes(garden.older) && ids.includes(garden.newer), "no window closed");
  const saved = await record(garden.id);
  for (const title of ["Hotels", "Trains later", "Weather", "Food", "Draft"]) {
    assert.ok(saved.includes(`Garden ${title}`), `${title} is saved`);
  }
  assert.deepEqual(ctx.consoleErrors, []);
}
