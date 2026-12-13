// After Close branch, Reopen closed tab brings the tabs back one by one, in an order Firefox decides,
// usually child first. Each one goes back to its place and rejoins its branch once its parent is back.
// The same holds for Firefox's own Reopen Closed Tab and History menu, and Undo close branch after one
// reopen restores the rest around it (#80).
export default async function reopenClosedBranch(ctx) {
  const {assert} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);

  const until = async (label, check) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${label}`);
  };
  const tree = () => ctx.call(sidebar, "tree.get", {windowId});
  const native = () => sidebar.evaluate(id => browser.tabs.query({windowId: id}), windowId);

  // Root
  // ├─ Child
  // │  └─ Grandchild
  // └─ Second child
  // Neighbour
  const titles = ["Root", "Child", "Grandchild", "Second child", "Neighbour"];
  const parents = {Child: "Root", Grandchild: "Child", "Second child": "Root"};
  const opened = {};
  for (const title of titles) {
    opened[title] = await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl(title), active: false});
  }
  for (const [title, parent] of Object.entries(parents)) {
    await ctx.call(sidebar, "tab.reparent", {windowId, tabId: opened[title].id, parentId: opened[parent].id});
  }
  const names = new Map(titles.map(title => [opened[title].id, title]));
  await until("pages loaded", async () => {
    const tabs = await native();
    return titles.every(title => tabs.some(tab => tab.title === title && tab.status === "complete"));
  });

  // The rows the sidebar shows, as "title/level", for the tabs of this scenario.
  const shown = () =>
    sidebar.$$eval("#tree [role=treeitem]", rows =>
      rows.map(row => [row.dataset.tabId, row.getAttribute("aria-level")]),
    );
  const rows = async () =>
    (await shown()).filter(([id]) => names.has(id)).map(([id, level]) => `${names.get(id)}/${level}`);
  const showsRows = async expected => {
    let last;
    try {
      await until(`sidebar shows ${expected}`, async () => {
        last = await rows();
        return JSON.stringify(last) === JSON.stringify(expected);
      });
    } catch (error) {
      ctx.log("sidebar rows", last);
      throw error;
    }
  };
  // Firefox's tab strip lists the scenario's tabs in the order the sidebar shows them.
  const strip = async () => {
    const byTab = new Map((await tree()).map(node => [node.tabId, node.id]));
    return (await native()).map(tab => names.get(byTab.get(tab.id))).filter(Boolean);
  };
  const stripMatches = async () =>
    assert.deepEqual(
      await strip(),
      (await rows()).map(row => row.split("/")[0]),
    );
  const full = ["Root/1", "Child/2", "Grandchild/3", "Second child/2", "Neighbour/1"];
  await showsRows(full);
  await stripMatches();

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
  const closeBranch = async () => {
    await ctx.refocus(sidebar);
    await rightClick("Root");
    await choose("Close branch");
    await showsRows(["Neighbour/1"]);
    ctx.log(
      "recently closed",
      await sidebar.evaluate(async () =>
        (await browser.sessions.getRecentlyClosed()).map(({tab, lastModified}) => [tab?.title, lastModified]),
      ),
    );
  };
  // Firefox decides the order in which closed tabs come back; children usually come first, but tabs closed in the
  // same millisecond can come back in either order. Each reopened tab sits under its parent when the parent is back,
  // and under its nearest ancestor that is back until then (#103).
  const levels = present => {
    const level = title => {
      let parent = parents[title];
      while (parent && !present.includes(parent)) parent = parents[parent];
      return parent ? level(parent) + 1 : 1;
    };
    return present.map(title => `${title}/${level(title)}`).sort();
  };
  const fromMenu = async () => {
    await rightClick("Neighbour");
    await choose("Reopen closed tab");
  };
  // Runs Firefox's own code for reopening closed tabs in the sidebar tab's window, from Firefox's chrome scope.
  const inFirefox = async code => {
    const tabId = await sidebar.evaluate(async () => (await browser.tabs.getCurrent()).id);
    const {connection} = ctx.browser;
    const {result: chrome} = await connection.send("browsingContext.getTree", {"moz:scope": "chrome"});
    const {result: reply} = await connection.send("script.evaluate", {
      expression: `{
        const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
        const win = ExtensionParent.apiManager.global.tabTracker.getTab(${tabId}).ownerDocument.defaultView;
        ${code}
      }`,
      target: {context: chrome.contexts[0].context},
      awaitPromise: false,
    });
    assert.notEqual(reply.type, "exception", JSON.stringify(reply.exceptionDetails));
  };
  // Ctrl+Shift+T: reopens every tab closed together.
  const reopenClosedTabs = () => inFirefox(`win.document.getElementById("History:UndoCloseTab").doCommand();`);
  // History → Recently Closed Tabs → the first tab: reopens that one tab.
  const fromHistoryMenu = () => inFirefox("win.SessionStore.undoCloseTab(win, 0);");
  const reopen = async (how = fromMenu) => {
    const before = (await rows()).map(row => row.split("/")[0]);
    await ctx.refocus(sidebar);
    await how();
    let back;
    await until("a tab reopened", async () => {
      back = (await rows()).map(row => row.split("/")[0]);
      return back.length === before.length + 1;
    });
    ctx.log(
      "reopened",
      back.find(title => !before.includes(title)),
    );
    let last;
    await until("the reopened tab rejoins its branch", async () => {
      last = await rows();
      return JSON.stringify([...last].sort()) === JSON.stringify(levels(back));
    }).catch(error => {
      ctx.log("sidebar rows", last);
      throw error;
    });
    // Firefox's tab strip keeps the original order of the tabs that are back.
    const expected = titles.filter(title => back.includes(title));
    await until("the reopened tab is in its original place in the tab strip", async () => {
      last = await strip();
      return JSON.stringify(last) === JSON.stringify(expected);
    }).catch(error => {
      ctx.log("strip", last);
      throw error;
    });
    await ctx.refocus(sidebar);
  };

  // Reopen closed tab four times.
  await closeBranch();
  await ctx.shot(sidebar, "branch-closed");
  await reopen();
  await ctx.shot(sidebar, "reopened-one");
  await reopen();
  await reopen();
  await ctx.shot(sidebar, "reopened-three");
  await reopen();
  await showsRows(full);
  await ctx.shot(sidebar, "reopened-all");
  await stripMatches();
  const restored = await tree();
  assert.deepEqual(
    titles.map(title => restored.find(node => node.id === opened[title].id)?.parentId ?? null),
    titles.map(title => opened[parents[title]]?.id ?? null),
    "each tab keeps its own ID and parent",
  );

  // The same with Firefox's own ways to reopen closed tabs.
  await closeBranch();
  await ctx.refocus(sidebar);
  await reopenClosedTabs();
  await showsRows(full);
  await stripMatches();
  await closeBranch();
  for (let i = 0; i < titles.length - 1; i++) await reopen(fromHistoryMenu);
  await showsRows(full);
  await stripMatches();

  // Reopen closed tab once, then Undo close branch from the palette.
  await closeBranch();
  await reopen();
  const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 900, height: 600});
  await palette.waitForFunction(() => document.querySelector("#results [role=option]"));
  await palette.evaluate(() => {
    window.close = () => {};
  });
  await palette.type("#search", "Undo close branch");
  assert.equal((await ctx.text(palette, "#results [aria-selected=true] .label")).trim(), "Undo close branch");
  await palette.keyboard.press("Enter");
  await showsRows(full);
  await ctx.refocus(sidebar);
  await ctx.shot(sidebar, "undo-after-reopen");
  await stripMatches();
  assert.equal(
    (await native()).filter(tab => titles.includes(tab.title)).length,
    titles.length,
    "the reopened tab is not restored twice",
  );
  assert.deepEqual(ctx.consoleErrors, []);
}
