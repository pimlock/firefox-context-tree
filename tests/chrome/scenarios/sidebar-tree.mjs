// The tab tree in Chrome: a link opened in a new tab nests under its opener, clicking a row activates its tab, the
// close button closes it and Ctrl+Z brings it back, and the palette's Toggle sidebar opens the tree in Chrome's real side panel.
export default async function sidebarTree(ctx) {
  const {assert} = ctx;
  const childUrl = ctx.pageUrl("Child page");
  const parent = await ctx.openTab(ctx.pageUrl("Parent page", "parent", {link: childUrl}));
  // Not openTab: Puppeteer's tabs start as about:blank and with the current tab as opener, so it would nest too.
  const siblingUrl = ctx.pageUrl("Sibling page");
  const siblingOpened = ctx.browser.waitForTarget(target => target.url() === siblingUrl);
  await ctx.worker.evaluate(url => browser.tabs.create({url}), siblingUrl);
  await siblingOpened;

  await parent.bringToFront();
  const childOpened = ctx.browser.waitForTarget(target => target.url() === childUrl);
  await parent.click("#child");
  await childOpened;

  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const rows = () =>
    sidebar.$$eval("#tree [role=treeitem]", items =>
      items.map(item => ({
        name: item.getAttribute("aria-label"),
        level: Number(item.getAttribute("aria-level")),
        parent: item.parentElement.closest("[role=treeitem]")?.getAttribute("aria-label") ?? null,
      })),
    );
  await sidebar.waitForFunction(() =>
    [...document.querySelectorAll("#tree [role=treeitem]")].some(row => row.ariaLabel === "Child page"),
  );
  const tree = await rows();
  ctx.log("tree", tree);
  const byName = Object.fromEntries(tree.map(row => [row.name, row]));
  assert.equal(byName["Child page"].parent, "Parent page", "the link's tab nests under its opener");
  assert.equal(byName["Child page"].level, byName["Parent page"].level + 1);
  assert.equal(byName["Sibling page"].parent, null);
  // Settings has an icon of the extension's own.
  await ctx.worker.evaluate(() =>
    browser.tabs.create({url: browser.runtime.getURL("options.html#tabs"), active: false}),
  );
  const ownIcon = page => page.$$eval("img", images => images.map(image => image.src));
  const isOwn = source => source.startsWith(ctx.url(""));
  await sidebar.waitForFunction(() => document.querySelector("#tree .has-image img"), {timeout: 5000}).catch(() => {});
  assert.ok((await ownIcon(sidebar)).some(isOwn), `the icon of an extension page: ${await ownIcon(sidebar)}`);
  await ctx.shot(sidebar, "tree");

  const activeTitle = () =>
    sidebar.evaluate(async () => (await browser.tabs.query({active: true, currentWindow: true}))[0].title);
  const row = name => `#tree [role=treeitem][aria-label="${name}"] > .row`;
  await sidebar.waitForSelector(row("Sibling page"));
  await sidebar.click(`${row("Sibling page")} .tab`);
  // The click hides the sidebar's own tab, and Chrome runs no animation frames there, so poll with a timer.
  await sidebar.waitForFunction(
    async () => (await browser.tabs.query({active: true, currentWindow: true}))[0].title === "Sibling page",
    {polling: 100},
  );
  assert.equal(await activeTitle(), "Sibling page", "clicking a row activates its tab");

  await ctx.refocus(sidebar);
  await sidebar.hover(row("Sibling page"));
  await sidebar.click(`${row("Sibling page")} .close-tab`);
  await sidebar.waitForFunction(
    () => ![...document.querySelectorAll("#tree [role=treeitem]")].some(item => item.ariaLabel === "Sibling page"),
  );
  const titles = await sidebar.evaluate(async () =>
    (await browser.tabs.query({currentWindow: true})).map(t => t.title),
  );
  ctx.log("tabs after close", titles);
  assert.ok(!titles.includes("Sibling page"), "the close button closes the tab");

  await sidebar.keyboard.down("Control");
  await sidebar.keyboard.press("z");
  await sidebar.keyboard.up("Control");
  await sidebar.waitForFunction(
    async () => (await browser.tabs.query({currentWindow: true})).some(tab => tab.title === "Sibling page"),
    {polling: 100},
  );
  await ctx.refocus(sidebar);
  await sidebar.waitForSelector('#tree [role=treeitem][aria-label^="Sibling page"]');
  assert.equal(await ctx.text(sidebar, "#status"), "");
  await ctx.shot(sidebar, "closed-tab-back");

  await sidebar.evaluate(async () => {
    const params = {windowId: (await browser.windows.getCurrent()).id, name: "Research"};
    await browser.runtime.sendMessage({v: 1, method: "context.bind", params});
  });
  // The palette's preview of the context has the icons of its tabs.
  const preview = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await ctx.paletteLoaded(preview);
  await preview.keyboard.type("@Research");
  await preview.waitForFunction(() => document.querySelector(".tree-icon img"), {timeout: 5000}).catch(() => {});
  await ctx.shot(preview, "own-icon-in-palette");
  assert.ok((await ownIcon(preview)).some(isOwn), `the icon in the palette: ${await ownIcon(preview)}`);
  await preview.close();

  // Chrome's side panel needs a user action to open: the palette command, chosen with real key presses.
  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await ctx.paletteLoaded(palette);
  await palette.keyboard.type(">Toggle sidebar");
  await ctx.settle();
  assert.equal(await palette.$eval("#results [aria-selected=true] .label", node => node.textContent), "Toggle sidebar");
  const sidebarTab = (await ctx.browser.targets()).find(target => target.url() === ctx.url("sidebar.html"));
  const panelOpened = ctx.browser.waitForTarget(
    target => target.url() === ctx.url("sidebar.html") && target !== sidebarTab,
    {timeout: 10000},
  );
  // The command closes the palette's tab, sometimes before the key is released.
  await palette.keyboard.press("Enter").catch(error => assert.equal(error.name, "TargetCloseError"));
  const panel = await (await panelOpened).asPage();
  await panel.waitForSelector("#tree [role=treeitem]");
  const panelRows = await panel.$$eval("#tree [role=treeitem]", items => items.map(item => item.ariaLabel));
  ctx.log("side panel tree", panelRows);
  assert.ok(panelRows.includes("Child page"), "the side panel shows this window's tree");
  for (let i = 0; i < 30 && !palette.isClosed(); i += 1) await ctx.settle(100);
  assert.ok(palette.isClosed(), "the palette tab closes after running the command");
  await ctx.settle(800);
  ctx.screen("side-panel");
  assert.deepEqual(ctx.consoleErrors, []);
}
