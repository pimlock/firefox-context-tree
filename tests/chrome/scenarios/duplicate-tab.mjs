// Duplicate tab in Chrome, whose own call takes neither a place nor the tab to show: the copy goes right after its
// source's branch, unpinned and in the source's group, and the last copy is shown. From the sidebar's menu with the
// mouse, for a selection, and from the palette with the keyboard.
export default async function duplicateTab(ctx) {
  const {assert} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params) => ctx.call(sidebar, method, {windowId, ...params});
  const web = async () =>
    (await sidebar.evaluate(id => browser.tabs.query({windowId: id}), windowId)).filter(tab =>
      tab.url.startsWith("http"),
    );
  const title = tab => new URL(tab.url).searchParams.get("title");
  // The tab strip, with a mark for pinned, grouped and active tabs.
  const strip = async () =>
    (await web())
      .map(tab => `${title(tab)}${tab.pinned ? "^" : ""}${tab.groupId > 0 ? ":T" : ""}${tab.active ? "*" : ""}`)
      .join(" ");
  const until = async (check, expected) => {
    let shown;
    for (let attempt = 0; attempt < 50; attempt++) {
      shown = await check();
      if (shown === expected) return;
      await ctx.settle(100);
    }
    const status = await ctx.text(sidebar, "#status").catch(() => "");
    assert.equal(shown, expected, `the sidebar says: ${status}`);
  };

  const ids = {};
  const open = async (name, parent) => {
    ids[name] = (await call("tab.open", {url: ctx.pageUrl(name), active: false, parentId: ids[parent]})).id;
  };
  await open("Pinned");
  await call("tab.pin", {tabId: ids.Pinned, pinned: true});
  await open("Parent");
  await open("Child", "Parent");
  await open("Trip");
  await open("Hotel", "Trip");
  await open("Last");
  await call("group.create", {tabIds: [ids.Trip], title: "Travel"});
  const start = "Pinned^ Parent Child Trip:T Hotel:T Last";
  await until(strip, start);

  const duplicate = async id => {
    await ctx.refocus(sidebar);
    const row = `#tree [data-tab-id="${id}"] > .row, #pinned [data-tab-id="${id}"]`;
    await sidebar.waitForSelector(row);
    await ctx.contextMenu(sidebar, row);
    await sidebar.waitForSelector("#tab-menu:not([hidden])");
    const items = await sidebar.$$("#tab-menu [role=menuitem]");
    for (const item of items) {
      if (/^Duplicate/.test(await item.evaluate(node => node.textContent.trim()))) return item.click();
    }
    throw new Error("The menu has no Duplicate");
  };
  const reset = async () => {
    const original = new Set(Object.values(ids));
    const copies = (await call("tree.get")).filter(row => row.url.startsWith("http") && !original.has(row.id));
    await ctx.refocus(sidebar);
    await sidebar.evaluate(
      tabIds => browser.tabs.remove(tabIds),
      copies.map(row => row.tabId),
    );
    await until(strip, start);
    // The sidebar follows a little later. Until then, a click can land on the row that takes the place of a copy.
    await sidebar.waitForFunction(
      ids => ids.every(id => !document.querySelector(`#tree [data-tab-id="${id}"]`)),
      {},
      copies.map(row => row.id),
    );
  };

  await duplicate(ids.Parent);
  await until(strip, "Pinned^ Parent Child Parent* Trip:T Hotel:T Last");
  const parents = Object.fromEntries((await call("tree.get")).map(row => [row.id, row.parentId]));
  const copy = (await call("tree.get")).find(row => title(row) === "Parent" && row.id !== ids.Parent);
  assert.equal(copy.parentId, null, "the copy of a top-level tab is a top-level tab");
  assert.equal(parents[ids.Child], ids.Parent, "the child stays under the source");
  await ctx.refocus(sidebar);
  await ctx.shot(sidebar, "copy-after-branch");
  await reset();

  await duplicate(ids.Child);
  await until(strip, "Pinned^ Parent Child Child* Trip:T Hotel:T Last");
  const nested = (await call("tree.get")).filter(row => title(row) === "Child").map(row => row.parentId);
  assert.deepEqual(nested, [ids.Parent, ids.Parent], "the copy of a child is a child of the same tab");
  await reset();

  await duplicate(ids.Trip);
  await until(strip, "Pinned^ Parent Child Trip:T Hotel:T Trip:T* Last");
  await reset();

  await duplicate(ids.Pinned);
  await until(strip, "Pinned^ Pinned* Parent Child Trip:T Hotel:T Last");
  await reset();

  // Of a selection, only the last copy is shown.
  const row = id => `#tree [data-tab-id="${id}"] > .row`;
  await sidebar.click("#select-mode");
  await sidebar.click(`${row(ids.Child)} .tab`);
  await sidebar.click(`${row(ids.Last)} .tab`);
  await duplicate(ids.Last);
  await until(strip, "Pinned^ Parent Child Child Trip:T Hotel:T Last Last*");
  await reset();
  await sidebar.click("#select-mode");

  // The palette, with the keyboard, for the tab the user views.
  const parent = (await web()).find(tab => title(tab) === "Parent");
  await sidebar.evaluate(id => browser.tabs.update(id, {active: true}), parent.id);
  ctx.log("before the palette", await strip());
  const opened = ctx.browser.waitForTarget(target => target.url() === ctx.url("contexts.html#commands"));
  ctx.xkey("alt+k");
  const palette = await (await opened).asPage();
  await ctx.paletteLoaded(palette);
  await palette.keyboard.type("Duplicate");
  await ctx.settle();
  await palette.keyboard.press("Enter").catch(() => {});
  await until(strip, "Pinned^ Parent Child Parent* Trip:T Hotel:T Last");
  await ctx.settle();
  ctx.screen("copy-from-palette");
  assert.deepEqual(ctx.consoleErrors, []);
}
