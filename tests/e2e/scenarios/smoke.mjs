export default async function smoke(ctx) {
  const {assert, log} = ctx;
  await ctx.openTab(ctx.pageUrl("Alpha page"));
  await ctx.openTab(ctx.pageUrl("Beta page"));

  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  await sidebar.waitForSelector("#tree [role=treeitem]");
  const tree = await ctx.text(sidebar, "#tree");
  assert.match(tree, /Alpha page/);
  assert.match(tree, /Beta page/);

  await sidebar.click("#rename");
  await sidebar.type("#name", "Smoke context");
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForFunction(() => document.querySelector("#context-name").textContent === "Smoke context");
  await ctx.shot(sidebar, "sidebar-named");

  await sidebar.focus("#filter");
  log("tab from filter", await ctx.tab(sidebar, {times: 2}));
  log("shift+tab back", await ctx.tab(sidebar, {shift: true, times: 2}));
  assert.match(await ctx.focused(sidebar), /#filter/);

  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await palette.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
  await palette.type("#search", "Smoke");
  await ctx.settle();
  assert.match(await ctx.text(palette, "#results"), /Smoke context/);
  await ctx.shot(palette, "palette-search");

  const settings = await ctx.openExtensionPage("options.html", {width: 1000, height: 800});
  for (const [name, page] of Object.entries({sidebar, palette, settings})) {
    await ctx.refocus(page);
    for (const scheme of ["light", "dark"]) {
      await ctx.colorScheme(page, scheme);
      await ctx.shot(page, `${name}-${scheme}`);
      const text = await page.evaluate(() => getComputedStyle(document.body).color);
      const [red, green, blue] = text.match(/[\d.]+/g).map(Number);
      assert.equal(red + green + blue < 384 ? "light" : "dark", scheme, `${name} in ${scheme} has text ${text}`);
    }
  }

  assert.deepEqual(ctx.consoleErrors, []);
}
