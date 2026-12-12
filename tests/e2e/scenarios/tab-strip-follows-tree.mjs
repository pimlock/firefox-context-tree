// New tab below and keyboard placement keep Firefox's tab strip in the order the sidebar shows (#81):
// a tab placed after a row with children lands after that row's branch, and a moved tab takes its branch.
export default async function tabStripFollowsTree(ctx) {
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

  // The sidebar rows of this scenario's tabs as "title/level", and the same tabs in Firefox's tab strip.
  const rows = async () =>
    (
      await sidebar.$$eval("#tree [role=treeitem]", items =>
        items.map(item => [item.dataset.tabId, item.getAttribute("aria-level")]),
      )
    )
      .filter(([id]) => names.has(id))
      .map(([id, level]) => `${names.get(id)}/${level}`);
  const strip = async () => {
    const byTab = new Map((await tree()).map(node => [node.tabId, node.id]));
    return (await native()).map(tab => names.get(byTab.get(tab.id))).filter(Boolean);
  };
  const shows = async (label, expected) => {
    let last;
    await until(label, async () => {
      last = {rows: await rows(), strip: await strip()};
      return (
        JSON.stringify(last.rows) === JSON.stringify(expected) &&
        JSON.stringify(last.strip) === JSON.stringify(expected.map(row => row.split("/")[0]))
      );
    }).catch(error => {
      ctx.log(`${label}: shown`, last);
      throw error;
    });
    ctx.log(label, last);
  };
  await shows("initial tree", ["Root/1", "Child/2", "Grandchild/3", "Second child/2", "Neighbour/1"]);

  const rowSelector = title => `#tree [data-tab-id="${opened[title].id}"] > .row`;
  const openMenu = async title => {
    await sidebar.waitForSelector(rowSelector(title));
    await ctx.contextMenu(sidebar, rowSelector(title));
    await sidebar.waitForSelector("#tab-menu:not([hidden])");
  };
  const focusRow = async title => {
    await openMenu(title);
    await sidebar.keyboard.press("Escape");
    assert.match(await ctx.focused(sidebar), new RegExp(`^li\\[role=treeitem\\] "${title}`));
  };
  const placeWithKeys = async (title, key) => {
    await focusRow(title);
    await sidebar.keyboard.down("Alt");
    await sidebar.keyboard.down("Shift");
    await sidebar.keyboard.press(key);
    await sidebar.keyboard.up("Shift");
    await sidebar.keyboard.up("Alt");
  };

  // Alt+Shift+Down: a tab with a child goes after its next sibling and takes its child along.
  await placeWithKeys("Child", "ArrowDown");
  await shows("Child after Second child", ["Root/1", "Second child/2", "Child/2", "Grandchild/3", "Neighbour/1"]);
  assert.match(await ctx.focused(sidebar), /^li\[role=treeitem\] "Child/);
  await placeWithKeys("Child", "ArrowUp");
  await shows("Child back before Second child", ["Root/1", "Child/2", "Grandchild/3", "Second child/2", "Neighbour/1"]);

  // Placing a tab after a row with children puts it after that row's whole branch, in both orders.
  await placeWithKeys("Neighbour", "ArrowUp");
  await shows("Neighbour before Root", ["Neighbour/1", "Root/1", "Child/2", "Grandchild/3", "Second child/2"]);
  await placeWithKeys("Neighbour", "ArrowDown");
  await shows("Neighbour after Root's branch", ["Root/1", "Child/2", "Grandchild/3", "Second child/2", "Neighbour/1"]);
  await ctx.shot(sidebar, "after-branch");

  // Alt+Shift+Right: inside the previous sibling, as its last child.
  await placeWithKeys("Neighbour", "ArrowRight");
  await shows("Neighbour last child of Root", ["Root/1", "Child/2", "Grandchild/3", "Second child/2", "Neighbour/2"]);
  await placeWithKeys("Neighbour", "ArrowLeft");
  await shows("Neighbour out of Root", ["Root/1", "Child/2", "Grandchild/3", "Second child/2", "Neighbour/1"]);

  // New tab below on a tab with children: a sibling after its whole branch, in the sidebar and the tab strip.
  const newTabBelow = async title => {
    const before = new Set((await tree()).map(node => node.id));
    await openMenu(title);
    for (let i = 0; i < 25 && !(await ctx.focused(sidebar)).includes('"New tab below"'); i++)
      await sidebar.keyboard.press("ArrowDown");
    await sidebar.keyboard.press("Enter");
    let added;
    await until("a new tab", async () => {
      added = (await tree()).find(node => !before.has(node.id));
      return added;
    });
    await ctx.refocus(sidebar);
    names.set(added.id, `New below ${title}`);
  };
  await newTabBelow("Root");
  await shows("new tab below Root", [
    "Root/1",
    "Child/2",
    "Grandchild/3",
    "Second child/2",
    "New below Root/1",
    "Neighbour/1",
  ]);
  await newTabBelow("Child");
  await shows("new tab below Child", [
    "Root/1",
    "Child/2",
    "Grandchild/3",
    "New below Child/2",
    "Second child/2",
    "New below Root/1",
    "Neighbour/1",
  ]);
  await ctx.shot(sidebar, "new-tabs-below");
  assert.deepEqual(ctx.consoleErrors, []);
}
