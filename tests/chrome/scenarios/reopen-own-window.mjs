// Reopen closed tab in Chrome brings back only tabs of the window that asks, as in Firefox, although Chrome does not say
// in which window a tab closed. A tab of another open window is left to that one, also when both closed at once.
export default async function reopenOwnWindow(ctx) {
  const {assert} = ctx;
  const page = await ctx.openExtensionPage("analytics.html");
  const tabs = id => page.evaluate(windowId => browser.tabs.query({windowId}), id);
  const titles = async id => (await tabs(id)).map(tab => tab.title).join(", ");
  const until = async (check, expected) => {
    let shown;
    for (let attempt = 0; attempt < 50; attempt++) {
      shown = await check();
      if (shown === expected) return;
      await ctx.settle(100);
    }
    assert.equal(shown, expected);
  };
  const open = async names => {
    const id = await page.evaluate(
      async url => (await browser.windows.create({url})).id,
      names.map(name => ctx.pageUrl(name)),
    );
    await until(() => titles(id), names.join(", "));
    return id;
  };
  const close = async (...closing) => {
    const ids = await Promise.all(
      closing.map(async ([id, title]) => (await tabs(id)).find(tab => tab.title === title).id),
    );
    await page.evaluate(list => browser.tabs.remove(list), ids);
    await ctx.settle(500);
  };
  const ask = async (label, windowId) => {
    const reply = await page.evaluate(
      id => browser.runtime.sendMessage({v: 1, method: "tab.closed.restore", params: {windowId: id, latest: true}}),
      windowId,
    );
    await ctx.settle(500);
    ctx.log(label, {reply, work: await titles(work), home: await titles(home)});
    return reply;
  };

  const work = await open(["Mail", "Invoice", "News", "Draft"]);
  const home = await open(["Recipes", "Garden", "Shopping"]);
  await close([work, "Invoice"]);
  await close([home, "Garden"]);

  assert.deepEqual((await ask("Work asks", work)).result, {windowId: work});
  await until(() => titles(work), "Mail, Invoice, News, Draft");
  await until(() => titles(home), "Recipes, Shopping");
  assert.equal((await ask("Work asks, with only Home's tab closed", work)).code, "noClosedTab");
  await until(() => titles(home), "Recipes, Shopping");

  // The same from the palette, which says so in the words of Firefox's command.
  await page.evaluate(id => browser.windows.update(id, {focused: true}), work);
  await ctx.settle();
  const opened = ctx.browser.waitForTarget(target => target.url() === ctx.url("contexts.html#commands"));
  ctx.xkey("alt+k");
  const palette = await (await opened).asPage();
  await ctx.paletteLoaded(palette);
  await palette.keyboard.type("Reopen closed tab");
  await ctx.settle();
  assert.match(await ctx.text(palette, "body"), /the last tab closed in this window/);
  await palette.keyboard.press("Enter");
  await ctx.settle();
  ctx.screen("nothing-of-this-window");
  assert.match(await ctx.text(palette, "body"), /No closed tab to reopen in this window\./);
  await palette.keyboard.press("Escape").catch(() => {});
  await palette.keyboard.press("Escape").catch(() => {});

  assert.deepEqual((await ask("Home asks", home)).result, {windowId: home});
  await until(() => titles(home), "Recipes, Garden, Shopping");

  // Tabs of both windows at once.
  await close([work, "News"], [home, "Shopping"], [work, "Draft"]);
  await ask("Work asks after both closed tabs at once", work);
  await until(() => titles(work), "Mail, Invoice, Draft");
  await ask("Home asks", home);
  await until(() => titles(home), "Recipes, Garden, Shopping");
  await ask("Work asks again", work);
  await until(() => titles(work), "Mail, Invoice, News, Draft");

  // A new-tab page, which Chrome does not list as closed, in one window at once with a tab of the other.
  const blank = await page.evaluate(async id => (await browser.tabs.create({windowId: id})).id, work);
  await ctx.settle(1000);
  const shopping = (await tabs(home)).find(tab => tab.title === "Shopping").id;
  await page.evaluate(ids => browser.tabs.remove(ids), [blank, shopping]);
  await ctx.settle(500);
  assert.equal((await ask("Work asks after its new tab closed", work)).code, "noClosedTab");
  assert.deepEqual((await ask("Home asks for its tab", home)).result, {windowId: home});
  await until(() => titles(home), "Recipes, Garden, Shopping");

  // The window's own tabs come before a later one of a window that is gone, also when that was the window's last tab.
  const gone = await open(["Atlas", "Museum"]);
  await close([work, "News"]);
  await ctx.settle(1200);
  await close([gone, "Museum"]);
  await page.evaluate(id => browser.windows.remove(id), gone);
  await ctx.settle(500);
  assert.deepEqual((await ask("Work asks, with a later tab of a closed window", work)).result, {windowId: work});
  await until(() => titles(work), "Mail, Invoice, News, Draft");
  const single = await open(["Boarding pass"]);
  await close([work, "Draft"]);
  await ctx.settle(1200);
  await close([single, "Boarding pass"]);
  await ask("Work asks, with a later one-tab window", work);
  await until(() => titles(work), "Mail, Invoice, News, Draft");

  // A popup takes no tabs. The tab whose window is gone stays closed, and Work gets it.
  const spare = await open(["Atlas", "Ticket"]);
  await close([spare, "Ticket"]);
  await page.evaluate(id => browser.windows.remove(id), spare);
  const popup = await page.evaluate(
    async url => (await browser.windows.create({url, type: "popup"})).id,
    ctx.pageUrl("Popup"),
  );
  await ctx.settle(500);
  assert.equal((await ask("a popup asks", popup)).ok, false);
  await until(() => titles(home), "Recipes, Garden, Shopping");
  assert.deepEqual((await ask("Work asks for the tab of the closed window", work)).result, {windowId: work});
  await until(() => titles(work), "Mail, Invoice, News, Draft, Ticket");
  assert.deepEqual(ctx.consoleErrors, []);
}
