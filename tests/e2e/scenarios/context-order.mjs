// Contexts sort the same way in the palette's list, its Move to… step, and the sidebar's Move to… dialog:
// open before parked, each most recently used first (#56).
const STORAGE_ORDER = ["Plan trip", "My plan", "Żagle plan", "Attic plan", "Plan garden", "Plan work"];
const SORTED = ["Plan work", "My plan", "Plan garden", "Plan trip", "Attic plan", "Żagle plan"];
const FOUND = ["Plan work", "Plan garden", "Plan trip", "My plan", "Attic plan", "Żagle plan"];

export default async function contextOrder(ctx) {
  const {assert} = ctx;
  const failures = [];
  // Records every list before failing, so a run against main shows all the differences.
  function check(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    ctx.log(name, {ok, actual, expected});
    if (!ok) failures.push(name);
  }

  await ctx.openTab(ctx.pageUrl("First page"));
  await ctx.openTab(ctx.pageUrl("Second page"));
  const home = await ctx.openExtensionPage("options.html");
  const windowId = await home.evaluate(async () => (await browser.windows.getCurrent()).id);
  for (const name of STORAGE_ORDER) {
    await ctx.call(home, "context.import", {
      name,
      tabs: [
        {
          id: "1",
          parentId: null,
          title: `${name} home`,
          url: ctx.pageUrl(`${name} home`),
          active: true,
          pinned: false,
          folded: false,
          containerId: null,
        },
      ],
    });
  }
  await ctx.call(home, "context.bind", {windowId, name: "Here plan"});

  const list = () => ctx.call(home, "context.list");
  const named = async name => (await list()).find(context => context.name === name);
  async function focusWindow(id) {
    await home.evaluate(target => browser.windows.update(target, {focused: true}), id);
    await ctx.settle(500);
  }
  async function use(name) {
    await ctx.call(home, "context.open", {contextId: (await named(name)).id});
    await ctx.settle(700);
    await focusWindow(windowId);
    return (await named(name)).windowId;
  }
  for (const name of ["Plan trip", "Plan garden"]) {
    await ctx.call(home, "context.park", {windowId: await use(name), contextId: (await named(name)).id});
    await ctx.settle(500);
  }
  const myPlan = await use("My plan");
  const work = await use("Plan work");
  await focusWindow(myPlan);
  await focusWindow(work);
  await ctx.refocus(home);
  await ctx.settle(500);
  ctx.log(
    "context.list",
    (await list()).map(context => [context.name, context.windowId, context.lastUsedAt]),
  );

  async function openPalette() {
    const palette = await ctx.openExtensionPage("contexts.html", {width: 780, height: 580});
    await palette.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
    await ctx.settle();
    return palette;
  }
  const rows = page => page.$$eval("#results [role=option] .label", nodes => nodes.map(node => node.textContent));
  const active = page => page.$eval("#results [aria-selected=true] .label", node => node.textContent);

  // 1. Switching in the palette.
  let palette = await openPalette();
  check("switch", await rows(palette), ["Here plan", ...SORTED]);
  check("switch highlight", await active(palette), "Here plan");
  await ctx.shot(palette, "palette-switch");
  await palette.keyboard.type("plan");
  await ctx.settle();
  check("switch search", await rows(palette), [...FOUND.slice(0, 3), "Here plan", ...FOUND.slice(3)]);
  check("switch search highlight", await active(palette), "Plan work");
  await ctx.shot(palette, "palette-switch-search");

  // 2. Move to… in the palette.
  await palette.keyboard.press("Escape");
  await palette.keyboard.type("#");
  await palette.keyboard.type("First page");
  await palette.waitForFunction(() => document.querySelectorAll("#results [role=option]").length === 1);
  await palette.keyboard.press("ArrowRight");
  await palette.keyboard.type("move");
  await palette.keyboard.press("Enter");
  await ctx.settle();
  check("palette move", await rows(palette), SORTED);
  check("palette move highlight", await active(palette), "Plan work");
  await ctx.shot(palette, "palette-move");
  await palette.keyboard.type("plan");
  await ctx.settle();
  const found = await rows(palette);
  check("palette move search", found.slice(0, -1), FOUND);
  check("palette move new context", /new context/i.test(found.at(-1)), true);
  assert.match(await ctx.focused(palette), /^input#search/);
  await ctx.shot(palette, "palette-move-search");
  // The page closes itself after a move, which can reject the input call that triggered it.
  await palette.keyboard.press("Enter").catch(() => {});
  await ctx.settle(1500);
  const titles = async id => (await ctx.call(home, "tree.get", {windowId: id})).map(tab => tab.title);
  check("palette moved to the first row", (await titles(work)).includes("First page"), true);

  // 3. Move to… in the sidebar. The move above can change which window was used last.
  await focusWindow(myPlan);
  await focusWindow(work);
  await ctx.refocus(home);
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  await sidebar.waitForSelector("#tree [role=treeitem]");
  await ctx.settle(500);
  const options = () => sidebar.$$eval("#move-context .move-name", nodes => nodes.map(node => node.textContent));
  const highlighted = () => sidebar.$eval("#move-context [aria-selected=true] .move-name", node => node.textContent);
  async function openMove() {
    await ctx.contextMenu(sidebar, '#tree [role=treeitem][aria-label="Second page"] .row');
    await sidebar.waitForSelector("#tab-menu:not([hidden])");
    for (let i = 0; i < 15 && !/Move tab to/.test(await ctx.focused(sidebar)); i++)
      await sidebar.keyboard.press("ArrowDown");
    assert.match(await ctx.focused(sidebar), /Move tab to/);
    await sidebar.keyboard.press("Enter");
    await sidebar.waitForFunction(() => document.querySelector("#move-dialog").open);
  }
  await openMove();
  check("sidebar move", await options(), SORTED);
  check("sidebar move highlight", await highlighted(), "Plan work");
  await ctx.shot(sidebar, "sidebar-move");
  await sidebar.keyboard.type("plan");
  await ctx.settle();
  check("sidebar move search", await options(), [...FOUND, "New context “plan”"]);
  await ctx.shot(sidebar, "sidebar-move-search");
  await sidebar.$eval("#move-search", input => input.select());
  await sidebar.keyboard.press("Backspace");
  await sidebar.keyboard.press("ArrowDown");
  const before = await highlighted();

  // Using another window while the dialog is open changes the order only the next time a list is built.
  await focusWindow(myPlan);
  await ctx.refocus(sidebar);
  await ctx.settle(800);
  check("sidebar order while open", await options(), SORTED);
  check("sidebar highlight while open", await highlighted(), before);
  assert.match(await ctx.focused(sidebar), /^input#move-search/);
  await sidebar.keyboard.press("Escape");
  await openMove();
  check("sidebar reopened", (await options()).slice(0, 2), ["My plan", "Plan work"]);
  await ctx.shot(sidebar, "sidebar-move-reopened");
  await sidebar.keyboard.press("Enter");
  await ctx.settle(1500);
  check("sidebar moved to the first row", (await titles(myPlan)).includes("Second page"), true);

  // 4. Parking from the palette moves the context down the open list and highlights the first row.
  await focusWindow(work);
  await ctx.refocus(home);
  palette = await openPalette();
  await palette.keyboard.press("ArrowDown");
  check("before parking", await active(palette), "Plan work");
  await palette.keyboard.down("Shift");
  await palette.keyboard.press("Delete");
  await palette.keyboard.up("Shift");
  await palette.waitForFunction(() => document.querySelector("#park-dialog").open);
  await ctx.tab(palette);
  assert.match(await ctx.focused(palette), /^button#park-confirm/);
  await palette.keyboard.press("Enter");
  await palette.waitForFunction(() => /Parked/.test(document.querySelector("#status").textContent));
  check("after parking", await rows(palette), [
    "Here plan",
    "My plan",
    "Plan work",
    "Plan garden",
    "Plan trip",
    "Attic plan",
    "Żagle plan",
  ]);
  check("first row highlighted after parking", await active(palette), "Here plan");
  assert.match(await ctx.focused(palette), /^input#search/);
  assert.equal((await named("Plan work")).windowId, null);
  await ctx.shot(palette, "palette-after-parking");
  await palette.keyboard.down("Shift");
  await palette.keyboard.press("Delete");
  await palette.keyboard.up("Shift");
  await palette.waitForFunction(() => document.querySelector("#park-dialog").open);
  check("Shift+Delete after parking", await ctx.text(palette, "#park-title"), "Park “Here plan”?");
  await ctx.shot(palette, "shift-delete-after-parking");
  await palette.keyboard.press("Escape");

  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
