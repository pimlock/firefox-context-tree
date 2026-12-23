// The palette's Contexts results count each context's tabs as they are now: after tabs are removed from a saved
// context or closed in an open one from `#` results, without reopening the palette (#141), and for an open context
// that Firefox's Reopen Closed Window brought back after Close branch emptied its saved tabs (#144).
export default async function paletteContextCounts(ctx) {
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
  const plural = (key, count, subs = []) =>
    sidebar.evaluate(`tp(${JSON.stringify(key)}, ${count}, ${JSON.stringify(subs)})`);
  const until = async (what, check, attempts = 100) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const native = id => sidebar.evaluate(win => browser.tabs.query({windowId: win}), id);
  const list = () => ctx.call(sidebar, "context.list");
  const openWindow = async (name, titles) => {
    const created = await sidebar.evaluate(
      async urls => (await browser.windows.create({url: urls, focused: false})).id,
      titles.map(title => ctx.pageUrl(title)),
    );
    await until(`${name} pages loaded`, async () => {
      const tabs = await native(created);
      return titles.every(title => tabs.some(tab => tab.title === title && tab.status === "complete"));
    });
    return created;
  };

  await sidebar.evaluate(() => browser.storage.local.set({"searchIncludeSavedContexts.v1": true}));
  const savedTab = (id, title) => ({
    id,
    parentId: null,
    title,
    url: ctx.pageUrl(title),
    active: id === "a",
    pinned: false,
    folded: false,
    containerId: null,
  });
  await ctx.call(sidebar, "context.import", {
    name: "Trip plans",
    containers: [],
    tabs: [savedTab("a", "Ferry times"), savedTab("b", "Hotel list"), savedTab("c", "Museum hours")],
  });
  const workbench = await openWindow("Workbench", ["Bench one", "Bench two", "Bench three"]);
  await ctx.call(sidebar, "context.bind", {windowId: workbench, name: "Workbench"});

  const openPalette = async (hash = "") => {
    await ctx.refocus(sidebar);
    const page = await ctx.openExtensionPage(`contexts.html${hash}`, {width: 900, height: 600});
    await page.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
    await page.evaluate(() => {
      window.closeCalls = 0;
      window.close = () => {
        window.closeCalls++;
      };
    });
    return page;
  };
  const search = async (page, query) => {
    await page.$eval("#search", input => {
      input.value = "";
      input.dispatchEvent(new Event("input"));
    });
    await page.type("#search", query);
    await ctx.settle(200);
  };
  const results = page =>
    page.$$eval("#results [role=option]", rows =>
      rows.map(row => ({
        label: row.querySelector(".label").textContent.trim(),
        meta: row.querySelector(".meta")?.textContent.trim() ?? "",
      })),
    );
  const contextMeta = async (page, name) => {
    await search(page, `@${name}`);
    return (await results(page)).find(result => result.label === name)?.meta ?? null;
  };
  const previewSub = page => page.$eval("#preview .sub", sub => sub.textContent.trim().split(" · ")[0]);
  const shiftDelete = async page => {
    await page.keyboard.down("Shift");
    await page.keyboard.press("Delete");
    await page.keyboard.up("Shift");
  };
  // Removing or deleting what is saved has no key, only its place in the → list.
  const chooseAction = async (page, key) => {
    await page.keyboard.press("ArrowRight");
    await page.waitForSelector("body[data-step=actions]");
    await page.keyboard.type(await page.evaluate(name => browser.i18n.getMessage(name), key));
    await ctx.settle(200);
    await page.keyboard.press("Enter");
  };
  const removeFromTabs = async (page, title, saved = true) => {
    await search(page, `#${title}`);
    assert.equal((await results(page))[0]?.label, title);
    await (saved ? chooseAction(page, "paletteRemoveSavedTab") : shiftDelete(page));
    await until(`${title} removed`, async () => !(await results(page)).some(result => result.label === title));
    assert.match(await ctx.focused(page), /^input#search/);
  };

  // #141: one palette session, from `#` results to `@` results.
  const palette = await openPalette();
  const savedThree = await plural("paletteSavedTabs", 3);
  const openThree = await plural("paletteTabCount", 3);
  assert.equal(await contextMeta(palette, "Trip plans"), savedThree);
  assert.equal(await contextMeta(palette, "Workbench"), openThree);
  await ctx.shot(palette, "contexts-before");

  await removeFromTabs(palette, "Hotel list");
  await removeFromTabs(palette, "Museum hours");
  await removeFromTabs(palette, "Bench two", false);
  await until("Bench two closed", async () => (await native(workbench)).length === 2);
  await ctx.shot(palette, "tabs-after-removing");

  const savedOne = await plural("paletteSavedTabs", 1);
  const openTwo = await plural("paletteTabCount", 2);
  const tripMeta = await contextMeta(palette, "Trip plans");
  const tripPreview = await previewSub(palette);
  log("Trip plans after removing two saved tabs", {meta: tripMeta, preview: tripPreview});
  await ctx.shot(palette, "saved-count-after-removing");
  await soft("a saved context's count drops after its tabs are removed from # results", async () => {
    assert.equal(tripMeta, savedOne);
    assert.equal(tripPreview, await plural("paletteTabCount", 1));
  });
  const benchMeta = await contextMeta(palette, "Workbench");
  log("Workbench after closing one tab", benchMeta);
  await ctx.shot(palette, "open-count-after-closing");
  await soft("an open context's count drops after one of its tabs is closed from # results", async () => {
    assert.equal(benchMeta, openTwo);
  });

  // Delete permanently, keyboard only, in the same palette session: the dialog states the count it deletes.
  await search(palette, "@Trip plans");
  await chooseAction(palette, "paletteDeletePermanentlyMenu");
  await palette.waitForSelector("#park-dialog[open]");
  const description = await ctx.text(palette, "#park-description");
  log("delete dialog", description);
  await ctx.shot(palette, "delete-dialog");
  assert.match(await ctx.focused(palette), /^button/);
  const [toConfirm] = await ctx.tab(palette);
  assert.match(toConfirm, /^button#park-confirm/);
  await palette.keyboard.press("Enter");
  await until("the dialog closed", async () => !(await palette.$("#park-dialog[open]")));
  await ctx.settle(300);
  const deleteStatus = await ctx.text(palette, "#status");
  log("status after delete", deleteStatus);
  await ctx.shot(palette, "after-delete");
  await soft("Delete permanently works after removing saved tabs, and its dialog states the count", async () => {
    assert.equal(description, await plural("paletteDeleteDescription", 1));
    assert.equal(
      (await list()).some(context => context.name === "Trip plans"),
      false,
      deleteStatus,
    );
  });
  await palette.close();

  // #144: Close branch empties Alpha's saved tabs as it closes its window; Firefox's Reopen Closed Window brings it
  // back.
  const alphaPages = ["Alpha root", "Alpha child"];
  const alphaWindow = await openWindow("Alpha", alphaPages);
  const alphaTree = await ctx.call(sidebar, "tree.get", {windowId: alphaWindow});
  await ctx.call(sidebar, "tab.reparent", {windowId: alphaWindow, tabId: alphaTree[1].id, parentId: alphaTree[0].id});
  const {id: alphaId} = await ctx.call(sidebar, "context.bind", {windowId: alphaWindow, name: "Alpha"});
  const alphaOpenTabs = async () => {
    const win = (await list()).find(context => context.id === alphaId)?.windowId ?? null;
    return win === null ? [] : (await native(win)).map(tab => tab.title);
  };

  const closer = await openPalette();
  await search(closer, "#Alpha root");
  assert.equal((await results(closer))[0]?.label, "Alpha root");
  await closer.keyboard.press("ArrowRight");
  await closer.keyboard.type("Close branch");
  await ctx.settle(200);
  assert.equal((await ctx.text(closer, "#results [aria-selected=true] .label")).trim(), "Close branch");
  await closer.keyboard.press("Enter");
  await until("the Alpha window closed", async () =>
    sidebar.evaluate(async id => !(await browser.windows.getAll()).some(win => win.id === id), alphaWindow),
  );
  await closer.close();
  log("Alpha's saved tabs after Close branch", (await ctx.call(sidebar, "context.get", {contextId: alphaId})).tabs);

  await ctx.refocus(sidebar);
  const sidebarTab = await sidebar.evaluate(async () => (await browser.tabs.getCurrent()).id);
  const {connection} = ctx.browser;
  const {result: chrome} = await connection.send("browsingContext.getTree", {"moz:scope": "chrome"});
  const {result: reply} = await connection.send("script.evaluate", {
    expression: `{
      const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const win = ExtensionParent.apiManager.global.tabTracker.getTab(${sidebarTab}).ownerDocument.defaultView;
      win.document.getElementById("History:UndoCloseWindow").doCommand();
    }`,
    target: {context: chrome.contexts[0].context},
    awaitPromise: false,
  });
  assert.notEqual(reply.type, "exception", JSON.stringify(reply.exceptionDetails));
  await until("Firefox reopened Alpha with its tabs", async () => (await alphaOpenTabs()).length === alphaPages.length);
  log("Alpha's open tabs after Reopen Closed Window", await alphaOpenTabs());

  const contexts = await openPalette("#contexts");
  const alphaMeta = await contextMeta(contexts, "Alpha");
  const alphaPreview = await previewSub(contexts);
  log("Alpha after Reopen Closed Window", {meta: alphaMeta, preview: alphaPreview});
  await ctx.shot(contexts, "reopened-window-count");
  await soft("an open context reopened after Close branch counts its open tabs", async () => {
    assert.equal(alphaMeta, openTwo);
    assert.equal(alphaPreview, openTwo);
  });
  await contexts.close();

  log("failures", failures);
  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
