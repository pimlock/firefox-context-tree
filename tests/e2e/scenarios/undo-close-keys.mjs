// Ctrl+Z in the sidebar (#92): all of a large selection, only what this sidebar closed, and no close by a Backspace that
// corrects type-to-find (#300). With --pref general.platform.override=MacIntel, Backspace closes tabs and the keys are Command's.
export default async function undoCloseKeys(ctx) {
  const {assert, log} = ctx;
  const control = await ctx.openExtensionPage("options.html", {width: 700, height: 600});
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const newWindow = async pages => {
    const id = await control.evaluate(
      async list => {
        const win = await browser.windows.create({url: list[0]});
        for (const url of list.slice(1)) await browser.tabs.create({windowId: win.id, url, active: false});
        return win.id;
      },
      pages.map(title => ctx.pageUrl(title)),
    );
    await until("the pages loaded", async () => {
      const tabs = await control.evaluate(windowId => browser.tabs.query({windowId}), id);
      return tabs.length === pages.length && tabs.every((tab, index) => tab.title === pages[index]);
    });
    return id;
  };
  const shape = async windowId => {
    const tree = await ctx.call(control, "tree.get", {windowId});
    const title = id => tree.find(tab => tab.id === id)?.title ?? null;
    return tree
      .filter(tab => !tab.url?.startsWith("moz-extension:"))
      .map(tab => [tab.title, title(tab.parentId), tab.label ?? null, tab.note ?? ""]);
  };
  // Firefox puts an extension page into the focused window.
  const sidebarIn = async windowId => {
    await control.evaluate(id => browser.windows.update(id, {focused: true}), windowId);
    await ctx.settle(500);
    const page = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
    assert.equal(await page.evaluate(async () => (await browser.windows.getCurrent()).id), windowId);
    await page.waitForSelector("#tree [role=treeitem]");
    await ctx.settle(400);
    return page;
  };
  const chord = async (page, modifier, key) => {
    await page.keyboard.down(modifier);
    await page.keyboard.press(key);
    await page.keyboard.up(modifier);
  };
  const focusRow = async (page, title) => {
    await page.keyboard.press("Home");
    for (let i = 0; i < 60; i++) {
      if ((await page.evaluate(() => document.activeElement.getAttribute("aria-label")))?.includes(title)) return;
      await page.keyboard.press("ArrowDown");
    }
    throw new Error(`No row ${title}`);
  };
  const status = page => ctx.text(page, "#status");
  const mod = (await control.evaluate(() => /Mac/.test(navigator.platform))) ? "Meta" : "Control";
  log("modifier", mod);

  // ---- 31 selected tabs, more than Firefox remembers
  const titles = Array.from({length: 33}, (_, i) => `Page ${String(i).padStart(2, "0")}`);
  const many = await newWindow(titles);
  let page = await sidebarIn(many);
  const before = await shape(many);
  await page.click('#tree [role=treeitem][aria-label="Page 01"] .tab');
  await ctx.refocus(page);
  await ctx.settle(500);
  await focusRow(page, "Page 01");
  await page.keyboard.down("Shift");
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.up("Shift");
  assert.match(await ctx.text(page, "#selection-count"), /31/);
  await page.click("#close-selected");
  await until("31 closed", async () => (await shape(many)).length === 2);
  await ctx.settle(500);
  await page.click("#select-mode");
  await chord(page, mod, "z");
  await until("all are back", async () => (await shape(many)).length === 33).catch(() => {});
  await ctx.settle(500);
  const after = await shape(many);
  log("after undoing 31", {tabs: after.length, status: await status(page)});
  assert.deepEqual(after, before);
  await ctx.refocus(page);
  await ctx.settle(400);
  await ctx.shot(page, "31-tabs-back");

  // ---- 12 separate tabs and a folded branch of 20: together more than Firefox remembers
  const tree = await ctx.call(control, "tree.get", {windowId: many});
  const node = title => tree.find(tab => tab.title === title);
  for (let i = 2; i <= 20; i++) {
    await ctx.call(control, "tab.reparent", {
      windowId: many,
      tabId: node(titles[i]).id,
      parentId: node("Page 01").id,
    });
  }
  await ctx.call(control, "tab.fold", {windowId: many, tabId: node("Page 01").id, folded: true});
  await ctx.settle(500);
  const mixed = await shape(many);
  await page.click('#tree [role=treeitem][aria-label="Page 00"] .tab');
  await ctx.settle(300);
  await ctx.refocus(page);
  await ctx.settle(500);
  await focusRow(page, "Page 01");
  await page.keyboard.down("Shift");
  for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.up("Shift");
  assert.match(await ctx.text(page, "#selection-count"), /13/);
  await page.click("#close-selected");
  await until("32 closed", async () => (await shape(many)).length === 1);
  await ctx.settle(500);
  await chord(page, mod, "z");
  await until("the selection is back", async () => (await shape(many)).length === 33).catch(() => {});
  await ctx.settle(500);
  assert.deepEqual(await shape(many), mixed);
  assert.equal(await status(page), "");
  await page.close();

  // ---- Two tabs with one address: the one closed here comes back, not the one closed in Firefox after it
  const twins = await newWindow(["Twin", "Twin", "Last"]);
  page = await sidebarIn(twins);
  const [mine, other] = await ctx.call(control, "tree.get", {windowId: twins});
  await ctx.call(control, "tab.note.set", {windowId: twins, tabId: mine.id, note: "Closed in the sidebar"});
  await ctx.settle(400);
  await page.click("#tree [role=treeitem]:last-child .tab");
  await ctx.settle(300);
  await ctx.refocus(page);
  await ctx.settle(400);
  await page.keyboard.press("Home");
  await page.keyboard.press("Delete");
  await until("mine closed", async () => (await shape(twins)).length === 2);
  await control.evaluate(id => browser.tabs.remove(id), other.tabId);
  await until("the other closed", async () => (await shape(twins)).length === 1);
  await ctx.settle(500);
  await chord(page, mod, "z");
  await until("one is back", async () => (await shape(twins)).length === 2);
  await ctx.settle(500);
  assert.deepEqual((await shape(twins))[0], ["Twin", null, null, "Closed in the sidebar"]);

  // ---- The viewed tab, here this sidebar, stays, unless the closed tab was the current one
  const current = async () => {
    const [tab] = await control.evaluate(id => browser.tabs.query({windowId: id, active: true}), twins);
    return tab.title;
  };
  const twin = async () => (await ctx.call(control, "tree.get", {windowId: twins})).find(tab => tab.title === "Twin");
  assert.equal(await current(), "Context Tree");
  assert.equal(await page.evaluate(() => document.hasFocus()), true, "the keyboard stays in the sidebar");
  assert.equal((await control.evaluate(id => browser.tabs.get(id), (await twin()).tabId)).discarded, true);
  const reopen = async () => {
    await ctx.refocus(page);
    await ctx.settle(400);
    await ctx.contextMenu(page, "#tree [role=treeitem]");
    const label = await page.evaluate(() => window.t("menuReopenClosedTab"));
    await page.evaluate(
      text => [...document.querySelectorAll("#tab-menu button")].find(item => item.textContent === text).click(),
      label,
    );
    await until("the tab is back", async () => (await shape(twins)).length === 2);
    await ctx.settle(500);
  };
  await page.keyboard.press("Home");
  await page.keyboard.press("Delete");
  await until("Twin closed", async () => (await shape(twins)).length === 1);
  await reopen();
  assert.equal(await current(), "Context Tree", "Reopen closed tab, a tab in the background");
  await control.evaluate(id => browser.tabs.update(id, {active: true}).then(() => {}), (await twin()).tabId);
  await ctx.settle(1500);
  await control.evaluate(id => browser.tabs.remove(id), (await twin()).tabId);
  await until("Twin closed again", async () => (await shape(twins)).length === 1);
  await reopen();
  assert.equal(await current(), "Twin", "Reopen closed tab, the current tab");
  await page.close();

  // ---- Two windows: each undoes its own close
  const branchIn = async name => {
    const windowId = await newWindow([`${name} root`, `${name} child`, `${name} leaf`, `${name} other`]);
    const [root, child, leaf] = await ctx.call(control, "tree.get", {windowId});
    for (const [tab, parent] of [
      [child, root],
      [leaf, child],
    ])
      await ctx.call(control, "tab.reparent", {windowId, tabId: tab.id, parentId: parent.id});
    await ctx.call(control, "tab.note.set", {windowId, tabId: child.id, note: `${name} note`});
    await ctx.call(control, "tab.name.set", {windowId, tabId: leaf.id, name: `${name} named`});
    await ctx.call(control, "tab.fold", {windowId, tabId: root.id, folded: true});
    return {windowId, shape: await shape(windowId)};
  };
  const first = await branchIn("Oak");
  const second = await branchIn("Elm");
  const pages = [];
  for (const [name, {windowId}] of [
    ["Oak", first],
    ["Elm", second],
  ]) {
    const sidebar = await sidebarIn(windowId);
    await sidebar.click(`#tree [role=treeitem][aria-label^="${name} other"] .tab`);
    await ctx.settle(300);
    await ctx.refocus(sidebar);
    await ctx.settle(500);
    await sidebar.keyboard.press("Home");
    assert.match(await ctx.focused(sidebar), new RegExp(`${name} root`));
    await sidebar.keyboard.press("Delete");
    await until(`${name} closed`, async () => (await shape(windowId)).length === 1);
    await ctx.settle(500);
    pages.push(sidebar);
  }
  const undoIn = async (sidebar, {windowId, shape: whole}) => {
    await ctx.refocus(sidebar);
    await ctx.settle(400);
    await chord(sidebar, mod, "z");
    await until("the branch is back", async () => (await shape(windowId)).length === whole.length).catch(() => {});
    await ctx.settle(1000);
    return shape(windowId);
  };
  const firstBack = await undoIn(pages[0], first);
  log("the first window after its undo", firstBack);
  assert.equal((await shape(second.windowId)).length, 1, "the other window's close stays");
  assert.deepEqual(firstBack, first.shape);
  assert.deepEqual(await undoIn(pages[1], second), second.shape);
  await ctx.refocus(pages[0]);
  await ctx.settle(400);
  await ctx.shot(pages[0], "own-branch-back");

  // ---- Correcting type-to-find
  const sidebar = pages[0];
  await sidebar.keyboard.press("Home");
  const count = async () => (await shape(first.windowId)).length;
  const all = await count();
  await sidebar.keyboard.type("oam", {delay: 40});
  await sidebar.keyboard.press("Backspace");
  await sidebar.keyboard.type("k", {delay: 40});
  for (let i = 0; i < 5; i++) await sidebar.keyboard.press("Backspace");
  await ctx.settle(500);
  assert.equal(await count(), all, "correcting closes nothing");
  assert.match(await ctx.focused(sidebar), /Oak other/);
  await ctx.settle(2000);
  await sidebar.keyboard.press("Backspace");
  await ctx.settle(700);
  assert.equal(await count(), mod === "Meta" ? all - 1 : all, "after a pause, Backspace closes the tab on macOS only");
  assert.deepEqual(ctx.consoleErrors, []);
}
