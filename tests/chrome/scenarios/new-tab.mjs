// Chrome gives a tab opened with Ctrl+T the tab before it as its opener, as it does for a link. In the tree, only the
// link's tab is a child, unless Settings says to open new tabs under the current one, or below it.
export const launchOptions = {attachWorker: false};

export default async function newTab(ctx) {
  const {assert} = ctx;
  const parent = await ctx.openTab(ctx.pageUrl("Parent page", "parent", {link: ctx.pageUrl("Child page")}));
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  // Names a tab in the tree by its page, and a new tab by its place among the new tabs in the order they opened.
  const newTabs = [];
  const tree = async () => {
    const rows = await ctx.call(sidebar, "tree.get", {windowId});
    for (const row of rows) if (/newtab|new-tab/.test(row.url) && !newTabs.includes(row.id)) newTabs.push(row.id);
    const name = row => {
      const index = newTabs.indexOf(row.id);
      return index < 0 ? (URL.parse(row.url)?.searchParams.get("title") ?? row.url) : `New ${index + 1}`;
    };
    const names = new Map(rows.map(row => [row.id, name(row)]));
    return rows.map(row => ({name: names.get(row.id), parent: names.get(row.parentId) ?? null, tabId: row.tabId}));
  };
  const appears = async name => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const rows = await tree();
      if (rows.some(row => row.name === name)) return rows;
      await ctx.settle(100);
    }
    throw new Error(`${name} did not open: ${JSON.stringify(await tree())}`);
  };
  const parentOf = (rows, name) => rows.find(row => row.name === name).parent;
  const order = rows => rows.map(row => row.name).filter(name => /^New|page$/.test(name));

  await parent.bringToFront();
  ctx.xkey("ctrl+t");
  await appears("New 1");
  ctx.xkey("ctrl+t");
  const opened = await appears("New 2");
  ctx.log("Ctrl+T twice", opened);
  await parent.bringToFront();
  await parent.click("#child");
  const linked = await appears("Child page");
  ctx.log("a link", linked);
  await ctx.refocus(sidebar);
  await ctx.settle(500);
  await ctx.shot(sidebar, "new-tabs-and-a-link");
  assert.equal(parentOf(linked, "Child page"), "Parent page", "a link's tab is a child of its page");
  assert.equal(parentOf(linked, "New 1"), null, "the first new tab is at the top level");
  assert.equal(parentOf(linked, "New 2"), null, "so is the second");

  // The setting for new tabs, also when Chrome has stopped the worker, which then does not know the tab before.
  const set = value => sidebar.evaluate(mode => browser.storage.local.set({"newTabPosition.v1": mode}), value);
  await set("child");
  await parent.bringToFront();
  ctx.xkey("ctrl+t");
  await ctx.settle(500);
  const child = await appears("New 3");
  ctx.log("under the current tab", child);
  assert.equal(parentOf(child, "New 3"), "Parent page");

  // The sidebar would wake the worker before the key press does.
  await set("below");
  await sidebar.goto(ctx.url("analytics.html"));
  await parent.bringToFront();
  await ctx.settle(500);
  await ctx.stopServiceWorker(sidebar);
  await ctx.settle(500);
  ctx.xkey("ctrl+t");
  await ctx.settle(1000);
  const below = await appears("New 4");
  ctx.log("below the current tab", below);
  assert.equal(parentOf(below, "New 4"), parentOf(below, "Parent page"), "a sibling of the current tab");
  assert.deepEqual(order(below).slice(0, 4), ["Parent page", "Child page", "New 3", "New 4"], "after the whole branch");
  assert.deepEqual(ctx.consoleErrors, []);
}
