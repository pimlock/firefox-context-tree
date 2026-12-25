// A tab that opens as the current one was viewed after every other (#414), in Chrome too: by Ctrl+T, a link, another
// extension, Context Tree's own commands and a reopen. A tab that opens in the background was never viewed.
export const launchOptions = {attachWorker: false};

export default async function newTabViewed(ctx) {
  const {assert, log} = ctx;
  const parent = await ctx.openTab(ctx.pageUrl("Parent page", "parent", {link: ctx.pageUrl("Child page")}));
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params) => ctx.call(sidebar, method, {windowId, ...params});
  const currentId = () =>
    sidebar.evaluate(async id => (await browser.tabs.query({windowId: id, active: true}))[0].id, windowId);
  const failures = [];
  const opens = async (way, open) => {
    const before = await currentId();
    await open();
    for (let i = 0; i < 50 && (await currentId()) === before; i++) await ctx.settle(100);
    await ctx.settle(700);
    const now = await currentId();
    const viewed = (await call("tree.get"))
      .filter(tab => tab.lastUsedAt)
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
      .map(({tabId, title, lastUsedAt}) => ({tabId, title, lastUsedAt}));
    const right = now !== before && viewed[0].tabId === now && viewed[0].lastUsedAt > viewed[1].lastUsedAt;
    log(way, {right, now, viewed: viewed.slice(0, 3)});
    if (!right) failures.push(way);
  };
  await parent.bringToFront();
  await opens("Ctrl+T", () => ctx.xkey("ctrl+t"));
  await parent.bringToFront();
  await ctx.settle(500);
  await opens("a link", () => parent.click("#child"));
  await opens("another extension", () =>
    sidebar.evaluate(url => browser.tabs.create({url}).then(() => {}), ctx.pageUrl("Created")),
  );
  await opens("Context Tree's new tab", () => call("tab.open", {url: ctx.pageUrl("Opened")}));
  const {id} = (await call("tree.get")).find(tab => tab.title === "Opened");
  await opens("Context Tree's Duplicate", () => call("tab.duplicate", {tabIds: [id]}));
  await sidebar.evaluate(async tabId => browser.tabs.remove(tabId), await currentId());
  await ctx.settle(700);
  await opens("Context Tree's Reopen closed tab", () => call("tab.closed.restore", {latest: true}));
  await call("tab.open", {url: ctx.pageUrl("Behind"), active: false});
  await ctx.settle(700);
  assert.equal((await call("tree.get")).find(tab => tab.title === "Behind").lastUsedAt, null);
  assert.deepEqual(failures, []);
}
