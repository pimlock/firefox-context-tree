// Duplicate tab puts the copy right after its source's whole branch in Firefox's tab strip, as the sidebar shows it
// (#102): in the middle and at the end, for a folded branch, a selection, pinned, grouped and container tabs, from the
// sidebar's menu by keyboard and from the command palette.
export default async function duplicateOrder(ctx) {
  const {assert} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 800});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params) => ctx.call(sidebar, method, {windowId, ...params});
  const native = () => sidebar.evaluate(id => browser.tabs.query({windowId: id}), windowId);
  const until = async (label, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${label}`);
  };

  const containerId = await sidebar.evaluate(
    async () =>
      (await browser.contextualIdentities.create({name: "Banking", color: "green", icon: "dollar"})).cookieStoreId,
  );
  // Pinned
  // Parent
  // ├─ Child
  // │  └─ Grandchild
  // └─ Bank (container)
  // Trip ─ Hotel (tab group)
  // Flight (tab group)
  // Last
  const ids = {};
  const open = async (title, parent, extra) => {
    ids[title] = (await call("tab.open", {url: ctx.pageUrl(title), active: false, parentId: ids[parent], ...extra})).id;
  };
  await open("Pinned");
  await call("tab.pin", {tabId: ids.Pinned, pinned: true});
  await open("Parent");
  await open("Child", "Parent");
  await open("Grandchild", "Child");
  await open("Bank", "Parent", {containerId});
  await open("Trip");
  await open("Hotel", "Trip");
  await open("Flight");
  await open("Last");
  await call("group.create", {tabIds: [ids.Trip, ids.Flight], title: "Travel"});
  await until("pages loaded", async () =>
    (await native()).every(tab => !tab.url.startsWith("http") || (tab.status === "complete" && tab.title)),
  );

  const title = tab => new URL(tab.url).searchParams.get("title");
  const web = async () => (await native()).filter(tab => tab.url.startsWith("http"));
  // The tab strip, with a mark for pinned, grouped and active tabs.
  const strip = async () =>
    (await web())
      .map(tab => `${title(tab)}${tab.pinned ? "^" : ""}${tab.groupId > 0 ? ":T" : ""}${tab.active ? "*" : ""}`)
      .join(" ");
  const treeOrder = async () => {
    const rows = (await call("tree.get")).filter(row => row.url.startsWith("http"));
    const walk = parentId =>
      rows
        .filter(row => (row.parentId ?? null) === parentId)
        .flatMap(row => [new URL(row.url).searchParams.get("title"), ...walk(row.id)]);
    return walk(null);
  };
  const failures = [];
  const shows = async (label, expected) => {
    const count = expected.split(" ").length;
    await until(`${label}: a copy`, async () => (await web()).length === count);
    await until(label, async () => (await strip()) === expected).catch(() => {});
    const [shown, tree] = [await strip(), (await treeOrder()).join(" ")];
    ctx.log(label, {strip: shown, tree});
    if (shown !== expected) failures.push(`${label}: ${shown}`);
    const plain = expected.replaceAll(/[\^*]|:T/g, "");
    if (tree !== plain && label !== "pinned") failures.push(`${label}, tree: ${tree}`);
  };

  const rowSelector = id => `#tree [data-tab-id="${id}"] > .row`;
  // Opens the row's menu and runs an item with the keyboard only.
  const runMenu = async (id, label) => {
    await ctx.refocus(sidebar);
    await sidebar.waitForSelector(rowSelector(id));
    await ctx.contextMenu(sidebar, rowSelector(id));
    await sidebar.waitForSelector("#tab-menu:not([hidden])");
    const trail = [];
    for (let i = 0; i < 40 && !trail.at(-1)?.includes(`"${label}"`); i++) {
      await sidebar.keyboard.press("ArrowDown");
      trail.push(await ctx.focused(sidebar));
      assert.ok(!trail.at(-1).startsWith("body"), "focus stays in the menu");
    }
    assert.ok(trail.at(-1).includes(`"${label}"`), `${label} is reached: ${trail.join(", ")}`);
    await sidebar.keyboard.press("Enter");
  };
  // Closes the copies, so that every case starts from the same strip.
  const reset = async () => {
    await ctx.refocus(sidebar);
    const original = new Set(Object.values(ids));
    const copies = (await call("tree.get")).filter(row => row.url.startsWith("http") && !original.has(row.id));
    await sidebar.evaluate(
      tabIds => browser.tabs.remove(tabIds),
      copies.map(row => row.tabId),
    );
    await until("only the originals", async () => (await strip()) === start);
  };
  const start = "Pinned^ Parent Child Grandchild Bank Trip:T Hotel:T Flight:T Last";
  assert.equal(await strip(), start);

  await runMenu(ids.Child, "Duplicate tab");
  await shows("a branch in the middle", "Pinned^ Parent Child Grandchild Child* Bank Trip:T Hotel:T Flight:T Last");
  await ctx.refocus(sidebar);
  await ctx.settle(300);
  await ctx.shot(sidebar, "copy-after-branch");
  await reset();

  await runMenu(ids.Last, "Duplicate tab");
  await shows("the last tab", "Pinned^ Parent Child Grandchild Bank Trip:T Hotel:T Flight:T Last Last*");
  await reset();

  await runMenu(ids.Trip, "Duplicate tab");
  await shows("inside a tab group", "Pinned^ Parent Child Grandchild Bank Trip:T Hotel:T Trip:T* Flight:T Last");
  await ctx.refocus(sidebar);
  await ctx.settle(300);
  await ctx.shot(sidebar, "copy-in-group");
  await reset();

  await runMenu(ids.Flight, "Duplicate tab");
  await shows(
    "at the end of a tab group",
    "Pinned^ Parent Child Grandchild Bank Trip:T Hotel:T Flight:T Flight:T* Last",
  );
  await reset();

  await runMenu(ids.Bank, "Duplicate tab");
  await shows("a container tab", "Pinned^ Parent Child Grandchild Bank Bank* Trip:T Hotel:T Flight:T Last");
  assert.deepEqual(
    (await web()).filter(tab => title(tab) === "Bank").map(tab => tab.cookieStoreId),
    [containerId, containerId],
  );
  await reset();

  await call("tab.duplicate", {tabIds: [ids.Pinned]});
  await shows("pinned", "Pinned^ Pinned* Parent Child Grandchild Bank Trip:T Hotel:T Flight:T Last");
  await reset();

  await call("tab.fold", {tabId: ids.Parent, folded: true});
  await runMenu(ids.Parent, "Duplicate tab");
  await shows("a folded branch", "Pinned^ Parent Child Grandchild Bank Parent* Trip:T Hotel:T Flight:T Last");
  await ctx.refocus(sidebar);
  await ctx.settle(300);
  await ctx.shot(sidebar, "copy-after-folded-branch");
  assert.equal((await call("tree.get")).find(row => row.id === ids.Parent).folded, true);
  await reset();
  await call("tab.fold", {tabId: ids.Parent, folded: false});

  await sidebar.click("#select-mode");
  for (const name of ["Child", "Bank", "Flight"]) {
    await sidebar.waitForSelector(rowSelector(ids[name]));
    await sidebar.click(`${rowSelector(ids[name])} .tab`);
  }
  await until(
    "three selected rows",
    async () => (await sidebar.$$eval("#tree .row[data-selected=true]", rows => rows.length)) === 3,
  );
  await ctx.shot(sidebar, "selection");
  await runMenu(ids.Child, "Duplicate selected tabs");
  await shows("a selection", "Pinned^ Parent Child Grandchild Child Bank Bank Trip:T Hotel:T Flight:T Flight:T* Last");
  await reset();

  // The palette's command acts on the active tab.
  const childTab = (await call("tree.get")).find(row => row.id === ids.Child).tabId;
  await sidebar.evaluate(id => browser.tabs.update(id, {active: true}), childTab);
  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await palette.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
  await palette.type("#search", "#Child");
  await palette.waitForFunction(() =>
    document.querySelector("#results [aria-selected=true]")?.textContent.includes("Child"),
  );
  await palette.keyboard.press("ArrowRight");
  await ctx.settle(300);
  await ctx.shot(palette, "palette-actions");
  const picked = await palette.evaluate(() => document.querySelector("#results")?.innerText);
  ctx.log("palette actions of Child", picked);
  await palette.type("#search", "Duplicate");
  await ctx.settle(300);
  await ctx.shot(palette, "palette-duplicate");
  await palette.keyboard.press("Enter");
  await shows("from the palette", "Pinned^ Parent Child Grandchild Child* Bank Trip:T Hotel:T Flight:T Last");

  assert.deepEqual(failures, []);
}
