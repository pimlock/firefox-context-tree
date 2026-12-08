export default async function smoke(ctx) {
  const {assert} = ctx;
  await ctx.openTab("data:text/html,<title>Alpha page</title>alpha");
  await ctx.openTab("data:text/html,<title>Beta page</title>beta");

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

  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await palette.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
  await palette.type("#search", "Smoke");
  await ctx.settle();
  assert.match(await ctx.text(palette, "#results"), /Smoke context/);
  await ctx.shot(palette, "palette-search");

  assert.deepEqual(ctx.consoleErrors, []);
}
