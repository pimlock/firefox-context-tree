// A tab that opens as the current one was viewed after every other, however it opens (#414): from another program or
// extension, by a link, Ctrl+T, Context Tree's own commands, a copy, a reopen, an undo, another container, and in another
// window, also one that comes back. So the palette lists it first, and Go to previous tab goes to the one before. A tab
// that opens in the background was never viewed (#318).
const FIREFOX = code => `(async () => {
  const win = Services.wm.getMostRecentBrowserWindow();
  const principal = Services.scriptSecurityManager.createNullPrincipal({});
  ${code}
  return 1;
})()`;

export default async function newTabViewed(ctx) {
  const {assert, log} = ctx;
  const settings = await ctx.openExtensionPage("options.html", {width: 900, height: 700});
  const failures = [];
  const inExtension = (code, ...args) => settings.evaluate(code, ...args);
  const current = () =>
    inExtension(async () => {
      const {id} = await browser.windows.getLastFocused();
      const [tab] = await browser.tabs.query({active: true, windowId: id});
      return {id: tab.id, windowId: id, title: tab.title};
    });
  const listed = async () => {
    const {windowId} = await current();
    return (await ctx.call(settings, "palette.tabs", {all: true, includeUnnamed: true, windowId}))
      .filter(tab => tab.windowId !== null)
      .map(({title, active, lastUsedAt, windowId: id}) => ({title, active, lastUsedAt, windowId: id}));
  };
  // Runs `open`, and checks that the tab which is then current was viewed after all others, and the one before it next.
  const opens = async (way, open) => {
    const before = await current();
    await open();
    for (let i = 0; i < 100 && (await current()).id === before.id; i++) await ctx.settle(50);
    await ctx.settle(700);
    const now = await current();
    const tabs = (await listed()).sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));
    const [first, second] = tabs;
    const right =
      now.id !== before.id &&
      first.active &&
      first.windowId === now.windowId &&
      first.lastUsedAt > (second?.lastUsedAt ?? 0) &&
      second.title === before.title;
    log(way, {right, current: now.title, before: before.title, first: tabs.slice(0, 3)});
    if (!right) failures.push(way);
    return now;
  };
  const url = name => ctx.pageUrl(name);
  const api = (method, params) => ctx.call(settings, method, params);
  const nodeOf = async ({id, windowId}) => (await api("tree.get", {windowId})).find(tab => tab.tabId === id);

  for (const name of ["Mail one", "Mail two"]) {
    await opens(`another program: ${name}`, () =>
      ctx.inFirefox(
        FIREFOX(`win.browserDOMWindow.openURI(Services.io.newURI(${JSON.stringify(url(name))}), null,
          Ci.nsIBrowserDOMWindow.OPEN_NEWTAB, Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL, principal);`),
      ),
    );
  }
  await opens("Ctrl+T", () =>
    ctx.inFirefox(FIREFOX('win.document.getElementById("cmd_newNavigatorTab").doCommand();')),
  );
  await opens("a link", () =>
    ctx.inFirefox(
      FIREFOX(`win.openLinkIn(${JSON.stringify(url("Linked"))}, "tab", {triggeringPrincipal: principal,
        inBackground: false, relatedToCurrent: true, openerBrowser: win.gBrowser.selectedBrowser});`),
    ),
  );
  const linked = await current();
  await opens("Firefox's Duplicate Tab", () =>
    ctx.inFirefox(FIREFOX("win.gBrowser.selectedTab = win.gBrowser.duplicateTab(win.gBrowser.selectedTab, true);")),
  );
  await opens("Context Tree's new tab", () => api("tab.open", {windowId: linked.windowId, url: url("Opened")}));
  await opens("Context Tree's child tab", async () =>
    api("tab.open", {windowId: linked.windowId, url: url("Child"), parentId: (await nodeOf(linked)).id}),
  );
  await opens("Context Tree's Duplicate", async () =>
    api("tab.duplicate", {windowId: linked.windowId, tabIds: [(await nodeOf(linked)).id]}),
  );

  const close = async tab => {
    await inExtension(id => browser.tabs.remove(id), tab.id);
    await ctx.settle(500);
  };
  const last = await current();
  await close(last);
  await opens("Firefox's Reopen Closed Tab", () =>
    ctx.inFirefox(FIREFOX('win.document.getElementById("History:UndoCloseTab").doCommand();')),
  );
  await close(await current());
  await opens("Context Tree's Reopen closed tab", () =>
    api("tab.closed.restore", {windowId: linked.windowId, latest: true}),
  );
  const parent = await nodeOf(await current());
  await api("tab.open", {windowId: linked.windowId, url: url("Leaf"), parentId: parent.id, active: false});
  await ctx.settle(400);
  await api("tab.close", {windowId: linked.windowId, tabIds: [parent.id], includeDescendants: true, undoable: true});
  await ctx.settle(400);
  await opens("Undo close branch", () => api("branch.undo", {windowId: linked.windowId}));

  const container = await inExtension(
    async () =>
      (await browser.contextualIdentities.create({name: "Work", color: "blue", icon: "briefcase"})).cookieStoreId,
  );
  await opens("Reopen in container", async () =>
    api("tab.reopen-in-container", {
      windowId: linked.windowId,
      tabIds: [(await nodeOf(await current())).id],
      containerId: container,
    }),
  );
  await opens("another extension", () => inExtension(address => browser.tabs.create({url: address}), url("Created")));
  await opens("a new window", () =>
    inExtension(address => browser.windows.create({url: address}), url("Second window")),
  );
  await opens("a tab in it", () => inExtension(address => browser.tabs.create({url: address}), url("Second tab")));
  // The same window again, by Firefox and as a context.
  const closeOther = async () => {
    await inExtension(id => browser.windows.remove(id), (await current()).windowId);
    await ctx.settle(800);
  };
  await closeOther();
  await opens("Firefox's Reopen Closed Window", () =>
    ctx.inFirefox(FIREFOX('win.document.getElementById("History:UndoCloseWindow").doCommand();')),
  );
  const again = await current();
  const {id: contextId} = await api("context.park", {windowId: again.windowId, name: "Second"});
  await ctx.settle(800);
  await opens("a parked context", () => api("context.open", {contextId}));
  await closeOther();

  // The background: never viewed, and it does not come before the current one.
  const viewed = await current();
  for (const [way, open] of [
    ["Context Tree", () => api("tab.open", {windowId: viewed.windowId, url: url("Behind one"), active: false})],
    [
      "another extension",
      () => inExtension(address => browser.tabs.create({url: address, active: false}), url("Behind two")),
    ],
    [
      "a link in the background",
      () =>
        ctx.inFirefox(
          FIREFOX(`win.openLinkIn(${JSON.stringify(url("Behind three"))}, "tab", {triggeringPrincipal: principal,
            inBackground: true, relatedToCurrent: true, openerBrowser: win.gBrowser.selectedBrowser});`),
        ),
    ],
  ]) {
    await open();
    await ctx.settle(600);
    assert.equal((await current()).id, viewed.id, way);
  }
  const behind = (await listed()).filter(({title}) => title.startsWith("Behind"));
  log("in the background", behind);
  assert.deepEqual(
    behind.map(({lastUsedAt}) => lastUsedAt),
    [null, null, null],
  );

  // What the user sees: the palette's own tab, then the current one, then the one before it.
  await opens("another program again", () =>
    ctx.inFirefox(
      FIREFOX(`win.browserDOMWindow.openURI(Services.io.newURI(${JSON.stringify(url("Mail three"))}), null,
        Ci.nsIBrowserDOMWindow.OPEN_NEWTAB, Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL, principal);`),
    ),
  );
  await api("tab.previous", {windowId: viewed.windowId});
  await ctx.settle(400);
  assert.equal((await current()).id, viewed.id, "Go to previous tab");
  await api("tab.previous", {windowId: viewed.windowId});
  await ctx.settle(400);
  const palette = await ctx.openExtensionPage("contexts.html#tabs", {width: 780, height: 580});
  await ctx.paletteLoaded(palette);
  await palette.waitForSelector("#results [role=option]");
  const rows = await palette.$$eval("#results [role=option] .label", labels =>
    labels.slice(0, 3).map(label => label.textContent),
  );
  log("the palette", rows);
  await ctx.shot(palette, "palette");
  assert.deepEqual(failures, []);
  assert.deepEqual(rows.slice(1), ["Mail three", viewed.title]);
  assert.deepEqual(ctx.consoleErrors, []);
}
