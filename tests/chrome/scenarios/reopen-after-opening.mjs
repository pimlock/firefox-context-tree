// Opening a saved context closes the blank tab its window started with, which Chrome lists as the last closed tab.
// Reopen closed tab brings back the tab the user closed before, and puts nothing into the opened context.
export default async function reopenAfterOpening(ctx) {
  const {assert} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const call = (method, params) => ctx.call(sidebar, method, params);
  const open = async (name, titles) => {
    const id = await sidebar.evaluate(
      async url => (await browser.windows.create({url})).id,
      titles.map(title => ctx.pageUrl(title)),
    );
    await until(`${name} loaded`, async () =>
      (await tabs(id)).every(tab => tab.status === "complete" && titles.includes(tab.title)),
    );
    await call("context.bind", {windowId: id, name});
    return id;
  };
  const tabs = id => sidebar.evaluate(windowId => browser.tabs.query({windowId}), id);
  const titles = async id => (await tabs(id)).map(tab => tab.title);
  const until = async (label, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${label}`);
  };
  const saved = async () => {
    const all = await call("context.list");
    const entries = await Promise.all(
      all.map(async ({id, name}) => [
        name,
        (await call("context.get", {contextId: id})).tabs.map(tab => tab.title || tab.url),
      ]),
    );
    return Object.fromEntries(entries);
  };

  const trip = await open("Trip", ["Flight", "Hotel"]);
  await call("context.park", {windowId: trip, name: "Trip"});
  const work = await open("Work", ["Mail", "Invoice", "News"]);
  const invoice = (await call("tree.get", {windowId: work})).find(tab => tab.title === "Invoice");
  await call("tab.close", {windowId: work, tabIds: [invoice.id]});
  await until("Invoice closed", async () => (await titles(work)).length === 2);

  const palette = async (text, windowId) => {
    await sidebar.evaluate(id => browser.windows.update(id, {focused: true}), windowId);
    await ctx.settle();
    const opened = ctx.browser.waitForTarget(target => target.url() === ctx.url("contexts.html#commands"));
    ctx.xkey("alt+k");
    const page = await (await opened).asPage();
    await ctx.paletteLoaded(page);
    await page.keyboard.down("Control");
    await page.keyboard.press("a");
    await page.keyboard.up("Control");
    await page.keyboard.type(text);
    await ctx.settle();
    await page.keyboard.press("Enter").catch(() => {});
  };
  await palette("@Trip", work);
  let opened;
  await until("Trip open", async () => {
    opened = (await call("context.list")).find(context => context.name === "Trip").windowId;
    return opened && (await titles(opened)).join() === "Flight,Hotel";
  });
  ctx.log(
    "Chrome's closed tabs",
    await sidebar.evaluate(async () =>
      // biome-ignore lint/correctness/noUndeclaredVariables: this runs in the Chrome page.
      (await chrome.sessions.getRecentlyClosed()).map(({tab}) => tab?.url ?? "a window"),
    ),
  );

  await palette(">Reopen closed tab", work);
  await ctx.settle(1500);
  ctx.screen("first-press");
  const after = {work: await titles(work), trip: await titles(opened)};
  ctx.log("after one press", after);
  assert.deepEqual(after, {work: ["Mail", "Invoice", "News"], trip: ["Flight", "Hotel"]});
  await ctx.settle(2000);
  const contexts = await saved();
  ctx.log("saved", contexts);
  assert.deepEqual(contexts, {Trip: ["Flight", "Hotel"], Work: ["Mail", "Invoice", "News"]});
  assert.deepEqual(ctx.consoleErrors, []);
}
