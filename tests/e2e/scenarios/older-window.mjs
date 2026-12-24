// A window that is older than its context says so in the sidebar, also at 200 px, and in the palette's preview of the
// context. The context's current window says nothing, until the older one is parked: then it is the older one (#356).
// Works with --locale pl.
export default async function olderWindow(ctx) {
  const {assert} = ctx;
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const control = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
  const message = key => control.evaluate(name => window.t(name), key);
  const native = windowId => control.evaluate(id => browser.tabs.query({windowId: id}), windowId);
  const line = page => page.$eval("#older-window", node => (node.checkVisibility() ? node.textContent : null));
  const focus = async windowId => {
    await control.evaluate(id => browser.windows.update(id, {focused: true}), windowId);
    await ctx.settle(500);
  };
  const sidebarIn = async windowId => {
    await focus(windowId);
    const page = await ctx.openExtensionPage("sidebar.html", {width: 200, height: 400});
    assert.equal(await page.evaluate(async () => (await browser.windows.getCurrent()).id), windowId);
    await page.waitForFunction(() => document.querySelector("#context-name").textContent === "Trip");
    return page;
  };
  const text = await message("olderWindow");
  const detail = await message("olderWindowDetail");

  const first = await control.evaluate(
    async urls => (await browser.windows.create({url: urls})).id,
    ["Map", "Hotels", "Trains"].map(title => ctx.pageUrl(title)),
  );
  await until("the pages load", async () => (await native(first)).every(tab => tab.title && tab.status === "complete"));
  const {id: contextId} = await ctx.call(control, "context.bind", {windowId: first, name: "Trip"});
  await ctx.call(control, "context.park", {windowId: first});
  const {windowId: current} = await ctx.call(control, "context.open", {contextId});
  await until("three tabs", async () => (await native(current)).length === 3);
  const currentSidebar = await sidebarIn(current);
  assert.equal(await line(currentSidebar), null, "the current window");

  // The first window comes back while the context is open in the newer one.
  const before = await control.evaluate(async () => (await browser.windows.getAll()).map(({id}) => id));
  await control.evaluate(async () => {
    const {window} = (await browser.sessions.getRecentlyClosed()).find(item => item.window);
    await browser.sessions.restore(window.sessionId);
  });
  let older;
  await until("it is back", async () => {
    const ids = await control.evaluate(async () => (await browser.windows.getAll()).map(({id}) => id));
    older = ids.find(id => !before.includes(id));
    return older !== undefined && (await native(older)).length === 3;
  });
  const olderSidebar = await sidebarIn(older);
  await until("the older window says so", async () => (await line(olderSidebar)) === text);
  assert.equal(await olderSidebar.$eval("#older-window", node => node.title), detail);
  const cut = await olderSidebar.evaluate(() => {
    const node = document.querySelector("#older-window");
    return node.scrollWidth > node.clientWidth || document.documentElement.scrollWidth > innerWidth;
  });
  assert.equal(cut, false, "nothing is cut off at 200 px");
  for (const scheme of ["light", "dark"]) {
    await ctx.colorScheme(olderSidebar, scheme);
    await ctx.shot(olderSidebar, `sidebar-200-${scheme}`);
  }
  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await ctx.paletteLoaded(palette);
  await palette.keyboard.type("@Trip");
  await until("the preview says why", async () =>
    palette.$eval("#preview", (node, part) => node.textContent.includes(part), detail),
  );
  for (const scheme of ["light", "dark"]) {
    await ctx.colorScheme(palette, scheme);
    await ctx.shot(palette, `palette-${scheme}`);
  }
  await palette.close();
  assert.equal(await line(currentSidebar), null, "the current window still says nothing");

  // Parking the older window makes the other one the older one. Its sidebar shows that by itself.
  await ctx.call(control, "context.park", {windowId: older});
  await until("the other window says so", async () => (await line(currentSidebar)) === text);
  await focus(current);
  await ctx.call(control, "context.save", {windowId: current});
  await until("a saved window says nothing", async () => (await line(currentSidebar)) === null);
}
