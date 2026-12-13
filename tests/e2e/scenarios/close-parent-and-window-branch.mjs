// Closing a parent, from Firefox (Ctrl+W, the tab's close button) or with Context Tree's Close tab, moves its
// children up to the grandparent, and reopening the parent brings them back under it (#103). Undo close branch
// after a branch closed its whole window leaves nothing for Firefox's Reopen Closed Window to open a second
// time (#125).
export default async function closeParentAndWindowBranch(ctx) {
  const {assert} = ctx;
  const failures = [];
  const soft = async (label, check) => {
    try {
      await check();
      ctx.log(`ok: ${label}`);
    } catch (error) {
      failures.push(`${label}: ${error.message}`);
      ctx.log(`FAILED: ${label}`, error.message);
    }
  };
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const until = async (label, check, attempts = 50) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${label}`);
  };
  const tree = () => ctx.call(sidebar, "tree.get", {windowId});
  const native = id => sidebar.evaluate(win => browser.tabs.query({windowId: win}), id);

  // Root
  // └─ Mid
  //    └─ Leaf
  // Neighbour
  const titles = ["Root", "Mid", "Leaf", "Neighbour"];
  const opened = {};
  for (const title of titles) {
    opened[title] = await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl(title), active: false});
  }
  await ctx.call(sidebar, "tab.reparent", {windowId, tabId: opened.Mid.id, parentId: opened.Root.id});
  await ctx.call(sidebar, "tab.reparent", {windowId, tabId: opened.Leaf.id, parentId: opened.Mid.id});
  await until("pages loaded", async () => {
    const tabs = await native(windowId);
    return titles.every(title => tabs.some(tab => tab.title === title && tab.status === "complete"));
  });
  const names = new Map(titles.map(title => [opened[title].id, title]));
  const rows = async () =>
    (
      await sidebar.$$eval("#tree [role=treeitem]", items =>
        items.map(row => [row.dataset.tabId, row.getAttribute("aria-level")]),
      )
    )
      .filter(([id]) => names.has(id))
      .map(([id, level]) => `${names.get(id)}/${level}`);
  const showsRows = async expected => {
    let last;
    await until(`sidebar shows ${expected}`, async () => {
      last = await rows();
      return JSON.stringify(last) === JSON.stringify(expected);
    }).catch(error => {
      throw new Error(`${error.message}; shows ${last}`);
    });
  };
  const full = ["Root/1", "Mid/2", "Leaf/3", "Neighbour/1"];
  const promoted = ["Root/1", "Leaf/2", "Neighbour/1"];
  await showsRows(full);
  await ctx.shot(sidebar, "tree");

  // Runs Firefox's own code in the sidebar tab's window, from Firefox's chrome scope.
  const inFirefox = async code => {
    const tabId = await sidebar.evaluate(async () => (await browser.tabs.getCurrent()).id);
    const {connection} = ctx.browser;
    const {result: chrome} = await connection.send("browsingContext.getTree", {"moz:scope": "chrome"});
    const {result: reply} = await connection.send("script.evaluate", {
      expression: `{
        const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
        const tabTracker = ExtensionParent.apiManager.global.tabTracker;
        const win = tabTracker.getTab(${tabId}).ownerDocument.defaultView;
        ${code}
      }`,
      target: {context: chrome.contexts[0].context},
      awaitPromise: false,
    });
    assert.notEqual(reply.type, "exception", JSON.stringify(reply.exceptionDetails));
  };
  const nativeId = async title => (await tree()).find(node => node.id === opened[title].id).tabId;
  const rightClick = async title => {
    const selector = `#tree [data-tab-id="${opened[title].id}"] > .row`;
    await sidebar.waitForSelector(selector);
    await ctx.contextMenu(sidebar, selector);
    await sidebar.waitForSelector("#tab-menu:not([hidden])");
  };
  const choose = async label => {
    for (let i = 0; i < 25 && !(await ctx.focused(sidebar)).includes(`"${label}"`); i++)
      await sidebar.keyboard.press("ArrowDown");
    assert.equal(await ctx.focused(sidebar), `button[role=menuitem] "${label}"`);
    await sidebar.keyboard.press("Enter");
  };
  const reopenFromMenu = async () => {
    await ctx.refocus(sidebar);
    await rightClick("Neighbour");
    await choose("Reopen closed tab");
  };
  const reopenInFirefox = () => inFirefox(`win.document.getElementById("History:UndoCloseTab").doCommand();`);
  const parentCase = async (label, close, reopen) => {
    await soft(`${label}: children move up to the grandparent`, async () => {
      await close();
      await showsRows(promoted);
      await ctx.refocus(sidebar);
      await ctx.shot(sidebar, `${label}-closed`);
    });
    await soft(`${label}: children go back under the reopened parent`, async () => {
      if ((await rows()).length !== promoted.length) throw new Error("Mid did not close");
      await reopen();
      await showsRows(full);
      await ctx.refocus(sidebar);
      await ctx.shot(sidebar, `${label}-reopened`);
    });
    if ((await rows()).length !== full.length) {
      throw new Error(`${label}: the tree is not whole again; later cases would not be comparable`);
    }
  };

  // Ctrl+W on Mid: Firefox's Close Tab command on the selected tab.
  await parentCase(
    "ctrl-w",
    async () =>
      inFirefox(`
        win.gBrowser.selectedTab = tabTracker.getTab(${await nativeId("Mid")});
        win.document.getElementById("cmd_close").doCommand();
      `),
    reopenInFirefox,
  );
  // The close button of Mid's tab in Firefox's tab bar.
  await parentCase(
    "tab-bar",
    async () => inFirefox(`win.gBrowser.removeTab(tabTracker.getTab(${await nativeId("Mid")}), {animate: false});`),
    reopenFromMenu,
  );
  // Context Tree's Close tab, from the sidebar's tab menu with the keyboard.
  await parentCase(
    "close-tab",
    async () => {
      await ctx.refocus(sidebar);
      await rightClick("Mid");
      await choose("Close tab");
    },
    reopenFromMenu,
  );

  // A named window whose tabs are all one branch: Alpha root > Alpha child.
  const alphaPages = ["Alpha root", "Alpha child"];
  const alphaWindow = await sidebar.evaluate(
    async urls => (await browser.windows.create({url: urls, focused: false})).id,
    alphaPages.map(title => ctx.pageUrl(title)),
  );
  await until("Alpha pages loaded", async () => {
    const tabs = await native(alphaWindow);
    return alphaPages.every(title => tabs.some(tab => tab.title === title && tab.status === "complete"));
  });
  const alphaTree = await ctx.call(sidebar, "tree.get", {windowId: alphaWindow});
  await ctx.call(sidebar, "tab.reparent", {windowId: alphaWindow, tabId: alphaTree[1].id, parentId: alphaTree[0].id});
  const {id: alphaId} = await ctx.call(sidebar, "context.bind", {windowId: alphaWindow, name: "Alpha"});

  // Every open window: its tabs' titles and the context it is bound to.
  const windows = () =>
    sidebar.evaluate(async () =>
      Promise.all(
        (await browser.windows.getAll({populate: true})).map(async win => ({
          context: (await browser.sessions.getWindowValue(win.id, "context")) ?? null,
          titles: win.tabs.map(tab => tab.title),
        })),
      ),
    );
  const alphaWindows = async () => (await windows()).filter(win => win.context === alphaId);
  const openAlphaPages = async () =>
    (await windows()).flatMap(win => win.titles).filter(title => alphaPages.includes(title));

  const openPalette = async hash => {
    await ctx.refocus(sidebar);
    const palette = await ctx.openExtensionPage(`contexts.html${hash}`, {width: 900, height: 600});
    await palette.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
    await palette.evaluate(() => {
      window.close = () => {};
    });
    return palette;
  };

  // Palette → #Alpha root → its actions → Close branch.
  const closer = await openPalette("");
  await closer.keyboard.type("#Alpha root");
  await closer.waitForFunction(() => document.querySelectorAll("#results [role=option]").length === 1);
  await closer.keyboard.press("ArrowRight");
  await closer.keyboard.type("Close branch");
  await ctx.settle(200);
  assert.equal((await ctx.text(closer, "#results [aria-selected=true] .label")).trim(), "Close branch");
  await ctx.shot(closer, "close-whole-window-branch");
  await closer.keyboard.press("Enter");
  await until("the Alpha window closed", async () => (await alphaWindows()).length === 0);
  const closedWindows = () =>
    sidebar.evaluate(async () =>
      (await browser.sessions.getRecentlyClosed()).flatMap(({window}) =>
        window ? [window.tabs.map(tab => tab.title)] : [],
      ),
    );
  ctx.log("closed windows after Close branch", await closedWindows());
  await closer.close();

  // Palette → Undo close branch.
  const undo = await openPalette("#commands");
  await undo.type("#search", "Undo close branch");
  assert.equal((await ctx.text(undo, "#results [aria-selected=true] .label")).trim(), "Undo close branch");
  await undo.keyboard.press("Enter");
  await until("Undo close branch reopened Alpha", async () => (await openAlphaPages()).length === alphaPages.length);
  ctx.log("closed windows after undo", await closedWindows());
  await undo.close().catch(() => {});

  // Firefox's Reopen Closed Window (Ctrl+Shift+N).
  await ctx.refocus(sidebar);
  await inFirefox(`win.document.getElementById("History:UndoCloseWindow").doCommand();`);
  await ctx.settle(3000);
  const after = await windows();
  ctx.log("windows after Reopen Closed Window", after);
  await soft("Reopen Closed Window opens no second copy of the branch", async () => {
    assert.deepEqual((await openAlphaPages()).sort(), [...alphaPages].sort());
  });
  await soft("one window is bound to the context", async () => {
    assert.equal((await alphaWindows()).length, 1);
  });

  const contextsList = await openPalette("#contexts");
  await ctx.shot(contextsList, "contexts-after-reopen-closed-window");
  ctx.log("failures", failures);
  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
