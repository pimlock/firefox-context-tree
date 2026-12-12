// Undo close branch and Firefox's closed tabs stay in step: after an undo, Reopen closed tab and Firefox's own
// Reopen Closed Tab can't bring the branch back a second time (#109), and once every tab of a closed branch is
// back one by one there is nothing left to undo (#104). Close tab on a folded parent in the palette closes the
// whole branch, like the sidebar, and Undo close branch brings it back (#119). The palette lists Undo close branch
// only while there is a branch to undo (#113).
export default async function undoCloseBranch(ctx) {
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

  const titles = ["Earlier", "Bravo", "Charlie", "Neighbour"];
  const opened = {};
  for (const title of titles) {
    opened[title] = await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl(title), active: false});
  }
  await ctx.call(sidebar, "tab.reparent", {windowId, tabId: opened.Charlie.id, parentId: opened.Bravo.id});
  await until("pages loaded", async () => {
    const tabs = await native();
    return titles.every(title => tabs.some(tab => tab.title === title && tab.status === "complete"));
  });
  // Closed on its own before the branch, so Firefox has something older to reopen.
  await ctx.call(sidebar, "tab.close", {windowId, tabIds: [opened.Earlier.id]});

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
      ctx.log("sidebar rows", last);
      throw error;
    });
  };
  const strip = async () => {
    const byTab = new Map((await tree()).map(node => [node.tabId, node.id]));
    return (await native()).map(tab => names.get(byTab.get(tab.id))).filter(Boolean);
  };
  // No tab of the scenario is open twice, and the tab strip lists them in the order the sidebar shows them.
  const noDuplicates = async label => {
    const pages = (await native()).map(tab => tab.title).filter(title => titles.includes(title));
    ctx.log(`${label}: open pages`, pages);
    assert.equal(new Set(pages).size, pages.length, `${label}: a tab is open twice: ${pages}`);
    assert.deepEqual(
      await strip(),
      (await rows()).map(row => row.split("/")[0]),
      `${label}: the tab strip and the tree disagree`,
    );
  };
  const branch = ["Bravo/1", "Charlie/2", "Neighbour/1"];
  await showsRows(branch);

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
  const closeBranch = async (left = ["Earlier/1", "Neighbour/1"]) => {
    await ctx.refocus(sidebar);
    await rightClick("Bravo");
    await choose("Close branch");
    await showsRows(left);
  };
  const reopenFromSidebar = async () => {
    await ctx.refocus(sidebar);
    await rightClick("Neighbour");
    await choose("Reopen closed tab");
  };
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
  // Ctrl+Shift+T.
  const reopenClosedTabs = () => inFirefox(`win.document.getElementById("History:UndoCloseTab").doCommand();`);
  const recentlyClosed = () =>
    sidebar.evaluate(async () => (await browser.sessions.getRecentlyClosed()).map(({tab}) => tab?.title));
  const undoRecord = () =>
    sidebar.evaluate(async () => (await browser.storage.local.get("branchUndo.v1"))["branchUndo.v1"]);

  // Palette pages stay open: a closed one would be the latest closed tab, which Reopen closed tab brings back.
  const openPalette = async (hash, ready) => {
    const palette = await ctx.openExtensionPage(`contexts.html#${hash}`, {width: 900, height: 600});
    await palette.waitForFunction(ready);
    await palette.evaluate(() => {
      window.close = () => {};
    });
    return palette;
  };
  const undoFromPalette = async () => {
    const palette = await openPalette("commands", () => document.querySelector("#results [role=option]"));
    await palette.type("#search", "Undo close branch");
    assert.equal((await ctx.text(palette, "#results [aria-selected=true] .label")).trim(), "Undo close branch");
    await palette.keyboard.press("Enter");
    return palette;
  };

  // #109: Undo close branch, then the sidebar's Reopen closed tab reopens the tab closed before, not the branch.
  await closeBranch(["Neighbour/1"]);
  await ctx.shot(sidebar, "branch-closed");
  ctx.log("recently closed after close branch", await recentlyClosed());
  await undoFromPalette();
  await showsRows(branch);
  ctx.log("recently closed after undo", await recentlyClosed());
  await reopenFromSidebar();
  await showsRows(["Earlier/1", ...branch]);
  await ctx.settle(500);
  await noDuplicates("undo, then Reopen closed tab");
  await ctx.shot(sidebar, "undo-then-reopen-closed-tab");

  // #109: Undo close branch, then Firefox's Reopen Closed Tab.
  await closeBranch();
  await undoFromPalette();
  await showsRows(["Earlier/1", ...branch]);
  await ctx.refocus(sidebar);
  await reopenClosedTabs();
  await ctx.settle(1500);
  await showsRows(["Earlier/1", ...branch]);
  await noDuplicates("undo, then Ctrl+Shift+T");
  await ctx.shot(sidebar, "undo-then-ctrl-shift-t");

  // #104: every tab reopened one by one, then Undo close branch has nothing to restore.
  await closeBranch();
  assert.ok(await undoRecord(), "Close branch offers an undo");
  await reopenFromSidebar();
  await until("one tab back", async () => (await rows()).length === 3);
  await ctx.shot(sidebar, "one-tab-of-the-branch-reopened");
  assert.ok(await undoRecord(), "a tab of the branch is still closed");
  await reopenFromSidebar();
  await showsRows(["Earlier/1", ...branch]);
  await until("the undo record is dropped", async () => !(await undoRecord()));
  // With nothing left to undo, the palette no longer lists the command (#113).
  const late = await openPalette("commands", () => document.querySelector("#results [role=option]"));
  await late.type("#search", "Undo close branch");
  await ctx.settle(300);
  const listed = await late.$$eval("#results [role=option] .label", labels => labels.map(label => label.textContent));
  ctx.log("commands matching Undo close branch with nothing to undo", listed);
  assert.equal(listed.includes("Undo close branch"), false);
  await ctx.shot(late, "undo-after-every-tab-reopened");
  await ctx.settle(500);
  await noDuplicates("reopen one by one, then undo");

  // #119: Close tab on a folded parent in the palette closes the whole branch, by Shift+Delete and from its actions.
  const fold = folded => ctx.call(sidebar, "tab.fold", {windowId, tabId: opened.Bravo.id, folded});
  const findTab = async title => {
    const palette = await openPalette("tabs", () => document.querySelector("#status").textContent !== "Loading…");
    await palette.type("#search", title);
    await palette.waitForFunction(
      expected => document.querySelector("#results [aria-selected=true] .label")?.textContent.trim() === expected,
      {},
      title,
    );
    return palette;
  };
  const paletteLabels = palette =>
    palette.$$eval("#results [role=option] .label", items => items.map(item => item.textContent.trim()));

  await fold(true);
  await showsRows(["Earlier/1", "Bravo/1", "Neighbour/1"]);
  let palette = await findTab("Bravo");
  await ctx.shot(palette, "palette-folded-parent");
  await palette.keyboard.down("Shift");
  await palette.keyboard.press("Delete");
  await palette.keyboard.up("Shift");
  await showsRows(["Earlier/1", "Neighbour/1"]);
  assert.match(await ctx.focused(palette), /^input#search/, "focus stays in the search field");
  assert.equal(await palette.$eval("#search", input => input.value), "Bravo");
  await palette.evaluate(() => {
    const search = document.querySelector("#search");
    search.value = "";
    search.dispatchEvent(new Event("input"));
  });
  await palette.type("#search", "o");
  assert.ok(!(await paletteLabels(palette)).some(label => ["Bravo", "Charlie"].includes(label)));
  await ctx.shot(palette, "palette-after-shift-delete");
  await undoFromPalette();
  await showsRows(["Earlier/1", "Bravo/1", "Neighbour/1"]);
  await fold(false);
  await showsRows(["Earlier/1", ...branch]);
  await noDuplicates("palette Shift+Delete, then undo");

  await fold(true);
  palette = await findTab("Bravo");
  await palette.keyboard.press("ArrowRight");
  await palette.type("#search", "close");
  assert.deepEqual(await paletteLabels(palette), ["Close branch", "Close tab"]);
  await palette.keyboard.press("ArrowDown");
  assert.equal((await ctx.text(palette, "#results [aria-selected=true] .label")).trim(), "Close tab");
  await ctx.shot(palette, "palette-close-tab-on-folded-parent");
  await palette.keyboard.press("Enter");
  await showsRows(["Earlier/1", "Neighbour/1"]);
  await undoFromPalette();
  await fold(false);
  await showsRows(["Earlier/1", ...branch]);
  await noDuplicates("palette Close tab, then undo");

  // On an expanded parent, Close tab closes just that tab.
  palette = await findTab("Bravo");
  await palette.keyboard.press("ArrowRight");
  await palette.type("#search", "close");
  await palette.keyboard.press("ArrowDown");
  assert.equal((await ctx.text(palette, "#results [aria-selected=true] .label")).trim(), "Close tab");
  await palette.keyboard.press("Enter");
  await showsRows(["Earlier/1", "Charlie/1", "Neighbour/1"]);
  await ctx.refocus(sidebar);
  await ctx.shot(sidebar, "expanded-parent-closed-alone");
  assert.deepEqual(ctx.consoleErrors, []);
}
