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
  const line = page =>
    page.$eval("#older-window", node => (node.checkVisibility() ? node.firstElementChild.textContent : null));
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
  const cut = () =>
    olderSidebar.evaluate(() => {
      const node = document.querySelector("#older-window");
      return node.scrollWidth > node.clientWidth || document.documentElement.scrollWidth > innerWidth;
    });
  assert.equal(await cut(), false, "nothing is cut off at 200 px");
  // Screen readers get the explanation as text.
  const spoken = await olderSidebar.evaluate(async () => document.querySelector("#older-window").innerText);
  assert.ok(spoken.includes(text) && spoken.includes(detail), spoken);
  // Text size only, as Firefox's Zoom Text Only does.
  const textZoom = async value => {
    const tabId = await olderSidebar.evaluate(async () => (await browser.tabs.getCurrent()).id);
    await ctx.inFirefox(`{
      const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const tab = ExtensionParent.apiManager.global.tabTracker.getTab(${tabId});
      tab.linkedBrowser.browsingContext.textZoom = ${value};
    }`);
    await ctx.settle();
  };
  await textZoom(2);
  assert.equal(await cut(), false, "nothing is cut off at 200 px with 200% text");
  await ctx.shot(olderSidebar, "sidebar-200-large-text");
  await textZoom(1);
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
  // Each window has the sidebar's own page as a saved tab, which the other one doesn't have.
  const drops = async windowId =>
    (await ctx.call(control, "context.list", {windowId})).find(({id}) => id === contextId).drops.map(tab => tab.id);
  await ctx.call(control, "context.park", {windowId: older, drops: await drops(older)});
  await until("the other window says so", async () => (await line(currentSidebar)) === text);
  await focus(current);
  await ctx.call(control, "context.save", {windowId: current, drops: await drops(current)});
  await until("a saved window says nothing", async () => (await line(currentSidebar)) === null);

  // Data as 0.30.0 leaves them, without names for the context and its window: nothing tells which one is older.
  const updated = await control.evaluate(async url => (await browser.windows.create({url})).id, ctx.pageUrl("Atlas"));
  await until("the page loads", async () => (await native(updated))[0].title === "Atlas");
  const {id: atlas} = await ctx.call(control, "context.bind", {windowId: updated, name: "Atlas"});
  await ctx.settle(1000);
  await control.evaluate(
    async (windowId, id) => {
      await browser.sessions.removeWindowValue(windowId, "contextWindow");
      await browser.windows.remove(windowId);
      await new Promise(resolve => setTimeout(resolve, 500));
      const {"contexts.v1": contexts} = await browser.storage.local.get("contexts.v1");
      delete contexts[id].window;
      await browser.storage.local.set({"contexts.v1": contexts});
      const {window} = (await browser.sessions.getRecentlyClosed()).find(item => item.window);
      await browser.sessions.restore(window.sessionId);
    },
    updated,
    atlas,
  );
  const context = async () => (await ctx.call(control, "context.list")).find(({id}) => id === atlas);
  await until("it is back", async () => (await context()).windowId !== null);
  for (const time of [0, 3000]) {
    await ctx.settle(time);
    assert.equal((await context()).older, false, `${time} ms after an update`);
  }

  // A window that 0.30.0 opened and did not save, after going back to it: the context has a name, the window none.
  await ctx.call(control, "context.save", {windowId: (await context()).windowId});
  await control.evaluate(
    async windowId => {
      await browser.sessions.removeWindowValue(windowId, "contextWindow");
      await browser.windows.remove(windowId);
      await new Promise(resolve => setTimeout(resolve, 500));
      const {window} = (await browser.sessions.getRecentlyClosed()).find(item => item.window);
      await browser.sessions.restore(window.sessionId);
    },
    (await context()).windowId,
  );
  await until("it is back again", async () => (await context()).windowId !== null);
  for (const time of [0, 3000]) {
    await ctx.settle(time);
    assert.equal((await context()).older, false, `${time} ms after going back to 0.30.0 and forward again`);
  }
}
