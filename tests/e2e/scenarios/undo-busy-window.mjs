// Firefox lists a closed window only when its pages have answered. A branch that is its whole window closes while its
// pages are busy, and comes back with Undo close branch before that. Firefox's Reopen Closed Window must not open the
// pages a second time (#417).
const BUSY_MS = 3000;

export default async function undoBusyWindow(ctx) {
  const {assert} = ctx;
  const urls = ["Root", "Child"].map(title => ctx.pageUrl(title));
  const control = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
  const copies = async () =>
    (await control.evaluate(async () => (await browser.tabs.query({})).map(tab => tab.url))).filter(url =>
      urls.includes(url),
    ).length;
  const listed = () =>
    control.evaluate(
      async root =>
        (await browser.sessions.getRecentlyClosed()).some(item => item.window?.tabs.some(tab => tab.url === root)),
      urls[0],
    );
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const windowId = await control.evaluate(
    async pages => (await browser.windows.create({url: pages, focused: false})).id,
    urls,
  );
  await until("the pages load", async () =>
    (await control.evaluate(id => browser.tabs.query({windowId: id}), windowId)).every(
      tab => ["Root", "Child"].includes(tab.title) && tab.status === "complete",
    ),
  );
  const [root, child] = await ctx.call(control, "tree.get", {windowId});
  await ctx.call(control, "tab.reparent", {windowId, tabId: child.id, parentId: root.id});
  await ctx.settle(1000);
  await ctx.inFirefox(`{
    const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const script = "data:,{const end = Date.now() + ${BUSY_MS}; while (Date.now() < end);}";
    for (const id of ${JSON.stringify([root.tabId, child.tabId])}) {
      const {linkedBrowser} = ExtensionParent.apiManager.global.tabTracker.getTab(id);
      linkedBrowser.messageManager.loadFrameScript(script, false);
    }
    true;
  }`);
  await ctx.call(control, "tab.close", {windowId, tabIds: [root.id], includeDescendants: true});
  assert.equal(await copies(), 0);
  assert.equal(await listed(), false, "Firefox lists the window later");
  await ctx.call(control, "branch.undo");
  await until("the branch is back", async () => (await copies()) === 2);
  await ctx.settle(2 * BUSY_MS + 2500);
  assert.equal(await listed(), false, "the closed window is forgotten");
  await ctx.refocus(control);
  await ctx.inFirefox(`{
    const {BrowserWindowTracker} = ChromeUtils.importESModule("resource:///modules/BrowserWindowTracker.sys.mjs");
    BrowserWindowTracker.getTopWindow().document.getElementById("History:UndoCloseWindow").doCommand();
    true;
  }`);
  await ctx.settle(3000);
  assert.equal(await copies(), 2, "no second copy");
}
