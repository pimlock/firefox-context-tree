// Direct Move palette (#move?tab=...): holding Alt+D ticks Include descendants once and moves the branch (#46).
export default async function sidebarMoveDescendants(ctx) {
  const {assert} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const root = await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl("Branch root"), active: false});
  await ctx.call(sidebar, "tab.open", {
    windowId,
    parentId: root.id,
    url: ctx.pageUrl("Branch child"),
    active: false,
  });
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
  await ctx.settle(500);

  const palette = await ctx.openExtensionPage(`contexts.html#move?tab=${encodeURIComponent(root.id)}`, {
    width: 780,
    height: 580,
  });
  await palette.waitForFunction(() => document.body.dataset.step === "move");
  await palette.keyboard.type("Reading");

  await palette.evaluate(() => {
    window.repeatFlags = [];
    window.addEventListener(
      "keydown",
      event => {
        if (event.code === "KeyD") window.repeatFlags.push(event.repeat);
      },
      true,
    );
  });
  await palette.keyboard.down("Alt");
  await palette.keyboard.down("KeyD");
  await palette.keyboard.down("KeyD");
  await palette.keyboard.up("KeyD");
  await palette.keyboard.up("Alt");
  assert.deepEqual(await palette.evaluate(() => window.repeatFlags), [false, true]);
  const checked = await palette.$eval('#preview input[type="checkbox"]', box => box.checked);
  const query = await palette.$eval("#search", input => input.value);
  await ctx.shot(palette, "held-alt-d");
  assert.match(await ctx.focused(palette), /^input#search/);
  await palette.keyboard.press("Enter").catch(() => {});
  await ctx.settle(1000);

  const target = (await ctx.call(sidebar, "context.list")).find(context => context.name === "Reading");
  const tree = await ctx.call(sidebar, "tree.get", {windowId: target.windowId});
  const moved = tree.filter(tab => tab.title.startsWith("Branch ")).map(tab => tab.title);
  ctx.log("held Alt+D", {checked, query, moved});
  assert.deepEqual({checked, query, moved}, {checked: true, query: "Reading", moved: ["Branch root", "Branch child"]});
  assert.deepEqual(ctx.consoleErrors, []);
}
