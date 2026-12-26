export default async function lastViewed(ctx) {
  const {assert, log} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 420, height: 500});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const open = title =>
    sidebar.evaluate(
      async (url, windowId) => (await browser.tabs.create({url, windowId, active: false})).id,
      ctx.pageUrl(title),
      windowId,
    );
  const alpha = await open("Alpha page");
  const beta = await open("Beta page");
  const gamma = await open("Gamma page");
  const view = id => sidebar.evaluate(id => browser.tabs.update(id, {active: true}), id);
  const lastUsed = async () =>
    Object.fromEntries(
      (await ctx.call(sidebar, "palette.tabs", {all: true, windowId}))
        .filter(tab => / page$/.test(tab.title))
        .map(tab => [tab.title, tab.lastUsedAt]),
    );

  await view(alpha);
  await ctx.settle(300);
  await view(beta);
  await ctx.settle(300);
  const leftAlpha = Date.now();
  await view(gamma);
  await ctx.settle(500);
  const times = await lastUsed();
  log("lastUsedAt after viewing alpha, beta, gamma", times);
  assert.ok(times["Gamma page"] >= times["Beta page"], "the active tab is the most recent");
  assert.ok(times["Beta page"] >= leftAlpha, "leaving Beta records when it was last viewed");
  assert.ok(times["Beta page"] > times["Alpha page"]);

  await ctx.refocus(sidebar);
  await sidebar.waitForFunction(() =>
    [...document.querySelectorAll("#tree [role=treeitem] .tab")].some(row =>
      /^Alpha page · .* · Last viewed /.test(row.title),
    ),
  );
  const titles = await sidebar.$$eval("#tree [role=treeitem] .tab", rows => rows.map(row => row.title));
  log("row tooltips", titles);
  await ctx.shot(sidebar, "sidebar");

  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await ctx.paletteLoaded(palette);
  await palette.type("#search", "# page");
  await ctx.settle(500);
  const order = await palette.$$eval("#results [role=option]", rows =>
    rows.map(row => row.querySelector(".label, .title, strong")?.textContent ?? row.textContent),
  );
  log("tab search order for 'page'", order);
  const rank = title => order.findIndex(text => text.includes(title));
  assert.ok(
    rank("Gamma page") < rank("Beta page") && rank("Beta page") < rank("Alpha page"),
    "most recently viewed first",
  );
  for (let i = 0; i < rank("Beta page"); i++) await palette.keyboard.press("ArrowDown");
  await ctx.settle();
  const preview = await ctx.text(palette, "#preview");
  log("Beta preview", preview);
  assert.match(preview, /viewed (just now|\d+ minutes? ago)/);
  await ctx.shot(palette, "palette-tab-search");

  const other = await palette.evaluate(
    async urls => {
      const win = await browser.windows.create({url: urls, focused: true});
      return {id: win.id, tabs: win.tabs.map(tab => tab.id)};
    },
    [ctx.pageUrl("Delta page"), ctx.pageUrl("Echo page")],
  );
  await ctx.settle(500);
  await palette.evaluate(id => browser.tabs.update(id, {active: true}), other.tabs[1]);
  await ctx.settle(500);
  const inWindow = Object.fromEntries(
    (await ctx.call(palette, "palette.tabs", {windowId: other.id})).map(tab => [tab.title, tab.lastUsedAt]),
  );
  log("second window before parking", inWindow);
  assert.ok(inWindow["Delta page"] > 0 && inWindow["Echo page"] >= inWindow["Delta page"]);
  await ctx.call(palette, "context.park", {windowId: other.id, name: "Viewed"});
  await ctx.refocus(palette);
  const saved = Object.fromEntries(
    (await ctx.call(palette, "palette.tabs", {all: true, windowId}))
      .filter(tab => tab.contextName === "Viewed")
      .map(tab => [tab.title, tab.lastUsedAt]),
  );
  log("saved context after parking", saved);
  assert.deepEqual(saved, inWindow, "parking keeps each tab's last viewed time");

  // With the clock five years behind, these times seem to be in the future. They stay as they are (#404).
  await palette.evaluate(async () => {
    const {Date: clock} = browser.extension.getBackgroundPage();
    const {now} = clock;
    clock.now = () => now.call(clock) - 5 * 365 * 86400000;
    window.setRight = () => (clock.now = now);
  });
  for (const id of [alpha, beta]) {
    await view(id);
    await ctx.settle(400);
  }
  await palette.evaluate(() => window.setRight());
  const after = Object.fromEntries(
    (await ctx.call(palette, "palette.tabs", {all: true, windowId}))
      .filter(tab => tab.contextName === "Viewed")
      .map(tab => [tab.title, tab.lastUsedAt]),
  );
  log("saved context after a clock that was behind", after);
  assert.deepEqual(after, inWindow);

  assert.deepEqual(ctx.consoleErrors, []);
}
