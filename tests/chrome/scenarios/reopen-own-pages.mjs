// A context reopens Context Tree's own pages in Chrome, such as Settings, instead of a placeholder that names their
// address. A page of the browser, which the extension leaves closed in Firefox too, still gets the placeholder.
export default async function reopenOwnPages(ctx) {
  const {assert} = ctx;
  const page = await ctx.openExtensionPage("analytics.html");
  const tabs = id => page.evaluate(windowId => browser.tabs.query({windowId}), id);
  const until = async (label, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${label}`);
  };
  const urls = [
    ctx.pageUrl("Recipes"),
    ctx.url("options.html#tabs"),
    ctx.url("group.html#Reading%20list"),
    "chrome://version/",
  ];
  const work = await page.evaluate(async url => (await browser.windows.create({url})).id, urls);
  await until("the pages loaded", async () => {
    const opened = await tabs(work);
    return opened.length === urls.length && opened.every(tab => tab.status === "complete");
  });
  await ctx.call(page, "context.park", {windowId: work, name: "Work"});

  // From the palette, with the keyboard.
  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await ctx.paletteLoaded(palette);
  await palette.keyboard.type("@Work");
  await ctx.settle();
  await palette.keyboard.press("Enter").catch(() => {});
  let windowId;
  await until("Work open", async () => {
    windowId = (await ctx.call(page, "context.list")).find(context => context.name === "Work").windowId;
    return windowId && (await tabs(windowId)).filter(tab => tab.status === "complete").length === urls.length;
  });
  await ctx.settle();
  const reopened = await tabs(windowId);
  ctx.log(
    "reopened",
    reopened.map(({title, url}) => ({title, url})),
  );
  const settings = reopened.find(tab => tab.url.includes("options.html"));
  if (settings) await page.evaluate(id => browser.tabs.update(id, {active: true}), settings.id);
  await ctx.settle(800);
  ctx.screen("settings-reopened");
  assert.deepEqual(
    reopened.slice(0, 3).map(tab => tab.url),
    urls.slice(0, 3),
  );
  assert.ok(reopened[3].url.startsWith(ctx.url("placeholder.html#")), reopened[3].url);
  const saved = (await ctx.call(page, "tree.get", {windowId})).map(tab => tab.url);
  assert.deepEqual(saved, urls, "the tree keeps the address behind the placeholder");
  assert.deepEqual(ctx.consoleErrors, []);
}
