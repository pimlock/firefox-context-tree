// Sidebar → tab menu → Move tab to…: holding Alt+D ticks Include descendants once (#46).
export default async function sidebarMoveDescendants(ctx) {
  const {assert} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  let parentId;
  for (const part of ["Branch root", "Branch child"]) {
    ({id: parentId} = await ctx.call(sidebar, "tab.open", {windowId, parentId, url: ctx.pageUrl(part), active: false}));
  }
  await ctx.call(sidebar, "context.import", {
    name: "Reading",
    tabs: [
      {
        id: "1",
        parentId: null,
        title: "Reading home",
        url: ctx.pageUrl("Reading home"),
        active: true,
        pinned: false,
        folded: false,
        containerId: null,
      },
    ],
  });
  const row = '#tree [role=treeitem][aria-label="Branch root"] .row';
  await sidebar.waitForSelector(row);
  await ctx.settle(500);

  await ctx.contextMenu(sidebar, row);
  await sidebar.waitForSelector("#tab-menu:not([hidden])");
  for (let i = 0; i < 15 && !/Move tab to/.test(await ctx.focused(sidebar)); i++)
    await sidebar.keyboard.press("ArrowDown");
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForFunction(() => document.querySelector("#move-dialog").open);
  await sidebar.keyboard.type("Reading");

  await sidebar.evaluate(() => {
    window.repeatFlags = [];
    window.addEventListener(
      "keydown",
      event => {
        if (event.code === "KeyD") window.repeatFlags.push(event.repeat);
      },
      true,
    );
  });
  await sidebar.keyboard.down("Alt");
  await sidebar.keyboard.down("KeyD");
  await sidebar.keyboard.down("KeyD");
  await sidebar.keyboard.up("KeyD");
  await sidebar.keyboard.up("Alt");
  assert.deepEqual(await sidebar.evaluate(() => window.repeatFlags), [false, true]);
  const checked = await sidebar.$eval("#move-children", box => box.checked);
  const query = await sidebar.$eval("#move-search", input => input.value);
  await ctx.shot(sidebar, "held-alt-d");
  assert.match(await ctx.focused(sidebar), /^input#move-search/);
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForFunction(() => /Moved/.test(document.querySelector("#status").textContent));

  const target = (await ctx.call(sidebar, "context.list")).find(context => context.name === "Reading");
  const tree = await ctx.call(sidebar, "tree.get", {windowId: target.windowId});
  const moved = tree.filter(tab => tab.title.startsWith("Branch ")).map(tab => tab.title);
  ctx.log("held Alt+D", {checked, query, moved});
  assert.deepEqual({checked, query, moved}, {checked: true, query: "Reading", moved: ["Branch root", "Branch child"]});
  assert.deepEqual(ctx.consoleErrors, []);
}
