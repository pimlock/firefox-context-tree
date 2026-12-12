export default async function hideTabAge(ctx) {
  const {assert, log} = ctx;
  await ctx.openTab(ctx.pageUrl("Alpha page"));
  await ctx.openTab(ctx.pageUrl("Beta page"));

  const visibleAges = page =>
    page.evaluate(() => [...document.querySelectorAll("#tree .tab-age")].filter(badge => badge.offsetParent).length);

  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 500});
  await sidebar.waitForSelector("#tree .tab-age");
  const shownAtStart = await visibleAges(sidebar);
  log("visible ages at start", shownAtStart);
  assert.ok(shownAtStart > 0, "tab ages show by default");
  await ctx.shot(sidebar, "sidebar-ages-shown");

  const settings = await ctx.openExtensionPage("options.html", {width: 1000, height: 900});
  await settings.waitForSelector("#show-tab-age:not([disabled])");
  assert.equal(await settings.$eval("#show-tab-age", input => input.checked), true);
  await settings.$eval("#sidebar-settings-heading", heading => heading.scrollIntoView({block: "center"}));
  await ctx.shot(settings, "settings-checked");

  await settings.focus("#always-show-notes");
  const keys = await ctx.tab(settings, {shift: true});
  log("Shift+Tab from always show notes", keys);
  assert.match(await ctx.focused(settings), /#show-tab-age/);
  await settings.keyboard.press("Space");
  await settings.waitForFunction(() => !document.querySelector("#show-tab-age").checked);
  assert.match(await ctx.focused(settings), /#show-tab-age/);
  await ctx.shot(settings, "settings-unchecked");

  await ctx.refocus(sidebar);
  await sidebar.waitForFunction(() => document.querySelector("#tree").classList.contains("hide-tab-age"));
  assert.equal(await visibleAges(sidebar), 0, "no badge is visible once the setting is off");
  const rowTitle = await sidebar.$$eval("#tree [role=treeitem] .tab", rows =>
    rows.map(row => row.title).find(title => title.startsWith("Alpha page")),
  );
  log("row tooltip with ages hidden", rowTitle);
  assert.match(rowTitle, /Opened/);
  await ctx.shot(sidebar, "sidebar-ages-hidden");

  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await palette.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
  await palette.type("#search", ">tab ages");
  await ctx.settle();
  assert.match(await ctx.text(palette, "#results"), /Show tab ages/);
  await ctx.shot(palette, "palette-show-command");
  await palette.keyboard.press("Enter");

  await ctx.refocus(sidebar);
  await sidebar.waitForFunction(() => !document.querySelector("#tree").classList.contains("hide-tab-age"));
  const allAges = await sidebar.$$eval("#tree .tab-age", badges => badges.length);
  assert.ok(allAges >= shownAtStart);
  assert.equal(await visibleAges(sidebar), allAges, "the palette command shows every badge again");
  await ctx.shot(sidebar, "sidebar-ages-shown-again");
  await ctx.refocus(settings);
  assert.equal(await settings.$eval("#show-tab-age", input => input.checked), true, "Settings follows the change");

  for (const scheme of ["light", "dark"]) {
    await ctx.colorScheme(settings, scheme);
    await ctx.shot(settings, `settings-${scheme}`);
  }

  assert.deepEqual(ctx.consoleErrors, []);
}
