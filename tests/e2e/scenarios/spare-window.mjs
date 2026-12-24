// Parking Firefox's last window leaves a blank one, so that Firefox stays open. Opening a context from the palette closes
// it again, unless it is in use, or tabs were closed in it that the user may want back (#117).
export default async function spareWindow(ctx) {
  const {assert} = ctx;
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  // A popup window is not one of Firefox's normal windows, so the last of those can be parked from it.
  const popup = async (opener, path) => {
    const url = await opener.evaluate(async page => {
      const address = browser.runtime.getURL(page);
      await browser.windows.create({type: "popup", url: address, width: 900, height: 600});
      return address;
    }, path);
    return ctx.openedPage(url);
  };
  const first = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
  const home = await first.evaluate(async () => (await browser.windows.getCurrent()).id);
  const control = await popup(first, "options.html#tabs");
  const windows = () =>
    control.evaluate(async () => {
      const list = await browser.windows.getAll({populate: true, windowTypes: ["normal"]});
      return Promise.all(
        list.map(async win => ({
          id: win.id,
          tabs: win.tabs.map(tab => tab.url),
          contextId: (await browser.sessions.getWindowValue(win.id, "context")) ?? null,
        })),
      );
    });
  const openFromPalette = async (path, name) => {
    const palette = await popup(control, path);
    await ctx.paletteLoaded(palette);
    await palette.focus("#search");
    await palette.keyboard.type(`@${name}`);
    await ctx.settle(400);
    await palette.keyboard.press("Enter");
  };
  const {id} = await ctx.call(control, "context.bind", {windowId: home, name: "Only"});

  await ctx.call(control, "context.park", {windowId: home});
  await until("the spare window", async () => (await windows()).length === 1);
  assert.deepEqual((await windows())[0].tabs, ["about:blank"]);
  await openFromPalette("contexts.html", "Only");
  await until("only the context's window", async () => {
    const list = await windows();
    return list.length === 1 && list[0].contextId === id;
  });

  // Once more, with a page opened in the spare window.
  await ctx.call(control, "context.park", {windowId: (await windows())[0].id});
  await until("the spare window", async () => (await windows()).length === 1 && !(await windows())[0].contextId);
  const [spare] = await windows();
  await control.evaluate(
    async (windowId, url) => {
      const [tab] = await browser.tabs.query({windowId});
      await browser.tabs.update(tab.id, {url});
    },
    spare.id,
    ctx.pageUrl("In use"),
  );
  await until("its page", async () => (await windows())[0].tabs[0] !== "about:blank");
  await openFromPalette("contexts.html#again", "Only");
  await until("both windows", async () => (await windows()).some(win => win.contextId === id));
  await ctx.settle(1000);
  assert.deepEqual(
    (await windows()).map(win => win.contextId),
    [null, id],
  );

  // Pages that were opened and closed in the spare window can still be reopened. Its blank tab is still the first one.
  await control.evaluate(id => browser.windows.remove(id), spare.id);
  await until("only the context's window", async () => (await windows()).length === 1);
  await ctx.call(control, "context.park", {windowId: (await windows())[0].id});
  await until("the spare window", async () => (await windows()).length === 1 && !(await windows())[0].contextId);
  const [browsed] = await windows();
  await control.evaluate(
    async (windowId, url) => {
      const tab = await browser.tabs.create({windowId, url, active: false});
      window.read = tab.id;
    },
    browsed.id,
    ctx.pageUrl("Read and closed"),
  );
  await until("the page", async () => (await windows())[0].tabs.some(url => url.includes("read-and-closed")));
  await ctx.settle(1000);
  await control.evaluate(() => browser.tabs.remove(window.read));
  await ctx.settle(500);
  assert.deepEqual((await windows())[0].tabs, ["about:blank"]);
  await openFromPalette("contexts.html#third", "Only");
  await until("the context's window", async () => (await windows()).some(win => win.contextId === id));
  await ctx.settle(1000);
  assert.ok((await windows()).some(win => win.id === browsed.id));
  await ctx.call(control, "tab.closed.restore", {windowId: browsed.id, latest: true});
  await until("the page is back", async () => {
    const win = (await windows()).find(item => item.id === browsed.id);
    return win.tabs.some(url => url.includes("read-and-closed"));
  });
  assert.deepEqual(ctx.consoleErrors, []);
}
