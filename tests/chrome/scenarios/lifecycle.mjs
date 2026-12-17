// What Chrome does differently from Firefox: the background is a service worker Chrome stops when idle, window
// bindings live in storage.session instead of Firefox's session store, and the palette shortcut opens the action
// popup. A named window must stay named across worker restarts, the real shortcut must open the palette, and a
// parked context must reopen with its tabs.
export const launchOptions = {attachWorker: false};

export default async function lifecycle(ctx) {
  const {assert} = ctx;
  await ctx.openTab(ctx.pageUrl("Alpha page"));
  await ctx.openTab(ctx.pageUrl("Beta page"));
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  await sidebar.waitForSelector("#tree [role=treeitem]");
  await sidebar.click("#rename");
  await sidebar.type("#name", "Research");
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForFunction(() => document.querySelector("#context-name").textContent === "Research");
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const research = async page => (await ctx.call(page, "context.list")).find(context => context.name === "Research");
  assert.equal((await research(sidebar)).windowId, windowId);

  // 1. The worker stops; the next request starts it again and the window is still Research.
  await ctx.stopServiceWorker(sidebar);
  await ctx.settle(500);
  const restarted = await research(sidebar);
  ctx.log("after worker restart", restarted);
  assert.equal(restarted.windowId, windowId, "the window stays bound to its context after the worker restarts");
  await sidebar.reload();
  await sidebar.waitForFunction(() => document.querySelector("#context-name").textContent === "Research");
  await ctx.shot(sidebar, "named-after-restart");

  // 2. The real palette shortcut, pressed on the window while the worker is stopped, opens the action popup.
  await ctx.stopServiceWorker(sidebar);
  await ctx.refocus(sidebar);
  const popupOpened = ctx.browser.waitForTarget(target => target.url() === ctx.url("contexts.html#commands"), {
    timeout: 10000,
  });
  ctx.xkey("ctrl+shift+comma");
  const popup = await (await popupOpened).asPage();
  await popup.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
  await popup.waitForSelector("#results [role=option]");
  const commands = await popup.$$eval("#results [role=option] .label", items => items.map(item => item.textContent));
  ctx.log("popup commands", commands.slice(0, 6));
  assert.ok(commands.includes("Park context"), "the shortcut opens the palette on its commands");
  ctx.screen("palette-popup");
  await popup.keyboard.press("Escape");
  await popup.keyboard.press("Escape").catch(() => {});

  // 3. Park Research from the sidebar, then reopen it from the palette in another window.
  const spare = await sidebar.evaluate(
    async url => (await browser.windows.create({url, focused: false})).id,
    ctx.pageUrl("Spare"),
  );
  await ctx.refocus(sidebar);
  await sidebar.click("#park");
  await sidebar.waitForSelector("#park-dialog[open]");
  await ctx.settle(800);
  await sidebar.click("#park-confirm").catch(() => {});
  // A tab opened in the window while it parks would keep the window open, so wait for it to close.
  for (let i = 0; i < 100 && !sidebar.isClosed(); i += 1) await ctx.settle(100);
  assert.ok(sidebar.isClosed(), "parking closes the window");
  const settings = await ctx.openExtensionPage("options.html");
  const parked = await research(settings);
  ctx.log("parked", {windowId: parked.windowId, tabs: parked.tabCount});
  assert.equal(parked.windowId, null);

  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  assert.equal(await palette.evaluate(async () => (await browser.windows.getCurrent()).id), spare);
  await palette.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
  await palette.keyboard.type("@Research");
  await ctx.settle();
  await palette.keyboard.press("Enter").catch(() => {});
  await settings.waitForFunction(async () => {
    const reply = await browser.runtime.sendMessage({v: 1, method: "context.list", params: {}});
    return reply.result.find(context => context.name === "Research")?.windowId;
  });
  const reopened = await research(settings);
  const titles = await settings.evaluate(
    async id => (await browser.tabs.query({windowId: id})).map(tab => tab.title || tab.url),
    reopened.windowId,
  );
  ctx.log("reopened", {windowId: reopened.windowId, titles});
  assert.notEqual(reopened.windowId, windowId);
  assert.ok(titles.includes("Alpha page") && titles.includes("Beta page"), "the parked tabs come back");
  ctx.screen("reopened");
  assert.deepEqual(ctx.consoleErrors, []);
}
