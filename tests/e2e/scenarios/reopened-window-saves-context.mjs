// Close branch on every tab of a named window closes it and saves the context with no tabs. When the window comes
// back, with Firefox's Reopen Closed Window or with Undo close branch, the context is saved with its tabs again, so
// closing the window normally keeps them (#155). A window that does not come back stays saved with no tabs, and a
// context deleted while its window was closed is not brought back by reopening the window.
export default async function reopenedWindowSavesContext(ctx) {
  const {assert, log} = ctx;
  const failures = [];
  const soft = async (label, check) => {
    try {
      await check();
      log(`ok: ${label}`);
    } catch (error) {
      failures.push(`${label}: ${error.message}`);
      log(`FAILED: ${label}`, error.message);
    }
  };
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
  const plural = (key, count) => sidebar.evaluate(`tp(${JSON.stringify(key)}, ${count})`);
  const until = async (what, check, attempts = 100) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const native = id => sidebar.evaluate(win => browser.tabs.query({windowId: win}), id);
  const list = () => ctx.call(sidebar, "context.list");
  const listed = async id => (await list()).find(context => context.id === id);
  const stored = async id => (await ctx.call(sidebar, "context.get", {contextId: id})).tabs;
  const storedTree = async id => {
    const tabs = await stored(id);
    const titles = new Map(tabs.map(tab => [tab.id, tab.title]));
    return tabs.map(tab => `${tab.title} < ${titles.get(tab.parentId) ?? "-"}`);
  };
  const windowTitles = async () =>
    sidebar.evaluate(async () => (await browser.tabs.query({})).map(tab => tab.title).sort());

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
  const reopenClosedWindow = async () => {
    await ctx.refocus(sidebar);
    await inFirefox(`win.document.getElementById("History:UndoCloseWindow").doCommand();`);
  };

  const openPalette = async (hash = "") => {
    await ctx.refocus(sidebar);
    const page = await ctx.openExtensionPage(`contexts.html${hash}`, {width: 900, height: 600});
    await page.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
    await page.evaluate(() => {
      window.close = () => {};
    });
    return page;
  };
  const contextMeta = async (page, name) => {
    await page.$eval("#search", input => {
      input.value = "";
      input.dispatchEvent(new Event("input"));
    });
    await page.type("#search", `@${name}`);
    await ctx.settle(300);
    return page.$$eval(
      "#results [role=option]",
      (rows, wanted) =>
        rows
          .map(row => ({
            label: row.querySelector(".label").textContent.trim(),
            meta: row.querySelector(".meta")?.textContent.trim() ?? "",
          }))
          .find(row => row.label === wanted)?.meta ?? null,
      name,
    );
  };

  // A named window with a parent and its child, as one branch.
  const namedWindow = async name => {
    const pages = [`${name} root`, `${name} child`];
    const windowId = await sidebar.evaluate(
      async urls => (await browser.windows.create({url: urls, focused: false})).id,
      pages.map(title => ctx.pageUrl(title)),
    );
    await until(`${name} pages loaded`, async () => {
      const tabs = await native(windowId);
      return pages.every(title => tabs.some(tab => tab.title === title && tab.status === "complete"));
    });
    const tree = await ctx.call(sidebar, "tree.get", {windowId});
    await ctx.call(sidebar, "tab.reparent", {windowId, tabId: tree[1].id, parentId: tree[0].id});
    const {id} = await ctx.call(sidebar, "context.bind", {windowId, name});
    return {id, pages, windowId};
  };
  const openPages = async pages => (await windowTitles()).filter(title => pages.includes(title));
  const windowOf = async id => (await listed(id))?.windowId ?? null;

  // Palette → #<name> root → its actions → Close branch.
  const closeBranch = async ({pages}) => {
    const palette = await openPalette();
    await palette.keyboard.type(`#${pages[0]}`);
    await palette.waitForFunction(() => document.querySelectorAll("#results [role=option]").length === 1);
    await palette.keyboard.press("ArrowRight");
    await palette.keyboard.type("Close branch");
    await ctx.settle(200);
    assert.equal((await ctx.text(palette, "#results [aria-selected=true] .label")).trim(), "Close branch");
    await palette.keyboard.press("Enter");
    await until(`${pages[0]}'s window closed`, async () => (await openPages(pages)).length === 0);
    await palette.close();
  };
  // Closing the window itself, as the window's close button does: no park, no save.
  const closeWindow = async id => {
    const windowId = await windowOf(id);
    assert.notEqual(windowId, null);
    await sidebar.evaluate(win => browser.windows.remove(win), windowId);
    await until("the window closed", async () => (await windowOf(id)) === null);
    await ctx.settle(500);
  };

  const savedTwo = await plural("paletteSavedTabs", 2);
  const savedNone = await plural("paletteSavedTabs", 0);

  // Alpha: Close branch, Firefox's Reopen Closed Window, then the window's close button.
  const alpha = await namedWindow("Alpha");
  await closeBranch(alpha);
  log("Alpha's saved tabs after Close branch", await stored(alpha.id));
  await reopenClosedWindow();
  await until("Firefox reopened Alpha", async () => (await openPages(alpha.pages)).length === 2);
  await until("Alpha is bound to its reopened window", async () => (await windowOf(alpha.id)) !== null);
  await ctx.settle(1000);
  log("Alpha's saved tabs after Reopen Closed Window", await storedTree(alpha.id));
  await closeWindow(alpha.id);
  const alphaTree = await storedTree(alpha.id);
  log("Alpha's saved tabs after closing its window", alphaTree);
  await soft("Alpha is saved with its 2 tabs and their tree after closing its reopened window", async () => {
    assert.deepEqual(alphaTree, ["Alpha root < -", "Alpha child < Alpha root"]);
  });
  const alphaPalette = await openPalette("#contexts");
  const alphaMeta = await contextMeta(alphaPalette, "Alpha");
  log("Alpha in @ results", alphaMeta);
  await ctx.shot(alphaPalette, "alpha-saved-after-reopen-and-close");
  await soft(`@ shows Alpha as "${savedTwo}"`, async () => assert.equal(alphaMeta, savedTwo));
  await alphaPalette.close();

  // Bravo: Close branch, Undo close branch from the palette, then the window's close button.
  const bravo = await namedWindow("Bravo");
  await closeBranch(bravo);
  const undo = await openPalette("#commands");
  await undo.type("#search", "Undo close branch");
  assert.equal((await ctx.text(undo, "#results [aria-selected=true] .label")).trim(), "Undo close branch");
  await undo.keyboard.press("Enter");
  await until("Undo close branch reopened Bravo", async () => (await openPages(bravo.pages)).length === 2);
  await undo.close().catch(() => {});
  await ctx.settle(1000);
  log("Bravo's saved tabs after Undo close branch", await storedTree(bravo.id));
  await closeWindow(bravo.id);
  const bravoTree = await storedTree(bravo.id);
  log("Bravo's saved tabs after closing its window", bravoTree);
  await soft("Bravo is saved with its 2 tabs and their tree after closing its restored window", async () => {
    assert.deepEqual(bravoTree, ["Bravo root < -", "Bravo child < Bravo root"]);
  });

  // Charlie: Close branch, and the window does not come back. Other windows open and close tabs meanwhile.
  const charlie = await namedWindow("Charlie");
  await closeBranch(charlie);
  const elsewhere = await sidebar.evaluate(
    async url => (await browser.windows.create({url, focused: false})).id,
    ctx.pageUrl("Elsewhere"),
  );
  const extra = await sidebar.evaluate(
    async ({win, url}) => (await browser.tabs.create({windowId: win, url, active: false})).id,
    {win: elsewhere, url: ctx.pageUrl("Elsewhere two")},
  );
  await sidebar.evaluate(id => browser.tabs.remove(id), extra);
  await ctx.settle(1000);
  const charlieTabs = await stored(charlie.id);
  log("Charlie's saved tabs when its window did not come back", charlieTabs);
  await soft("Charlie stays saved with no tabs when its window does not come back", async () => {
    assert.deepEqual(charlieTabs, []);
    assert.equal(await windowOf(charlie.id), null);
  });
  const charliePalette = await openPalette("#contexts");
  const charlieMeta = await contextMeta(charliePalette, "Charlie");
  log("Charlie in @ results", charlieMeta);
  await soft(`@ still shows Charlie as "${savedNone}"`, async () => assert.equal(charlieMeta, savedNone));
  await charliePalette.close();

  // Delta: Close branch, the context is deleted, then Firefox's Reopen Closed Window brings the window back.
  const delta = await namedWindow("Delta");
  await closeBranch(delta);
  const deleted = await ctx.call(sidebar, "context.delete", {contextId: delta.id, expectedTabs: 0});
  assert.equal(deleted.id, delta.id);
  await reopenClosedWindow();
  await until("Firefox reopened Delta's window", async () => (await openPages(delta.pages)).length === 2);
  await ctx.settle(1000);
  const afterDelete = (await list()).map(context => context.name).sort();
  log("contexts after reopening deleted Delta's window", afterDelete);
  await soft("a deleted context does not come back with its reopened window", async () => {
    assert.equal(afterDelete.includes("Delta"), false);
  });

  const summary = await openPalette("#contexts");
  await ctx.shot(summary, "contexts-at-the-end");
  await summary.close();

  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
