// Reopen closed tab in Chrome, which says neither in which window a tab closed nor when it was last viewed: it brings
// back the last closed tab, at its place, and shows it, as Chrome's own command does.
export default async function reopenClosedTab(ctx) {
  const {assert} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  for (const name of ["Alpha page", "Beta page", "Gamma page", "Delta page"]) {
    await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl(name), active: false});
  }
  const strip = async () =>
    (await sidebar.evaluate(id => browser.tabs.query({windowId: id}), windowId))
      .filter(tab => tab.url.startsWith("http"))
      .map(tab => `${tab.title}${tab.active ? "*" : ""}`)
      .join(", ");
  const until = async expected => {
    let shown;
    for (let attempt = 0; attempt < 50; attempt++) {
      shown = await strip();
      if (shown === expected) return;
      await ctx.settle(100);
    }
    assert.equal(shown, expected, `the sidebar says: ${await ctx.text(sidebar, "#status")}`);
  };
  await until("Alpha page, Beta page, Gamma page, Delta page");

  const row = name => `#tree [role=treeitem][aria-label="${name}"] > .row`;
  const close = async name => {
    await sidebar.waitForSelector(row(name));
    await sidebar.hover(row(name));
    await sidebar.click(`${row(name)} .close-tab`);
  };
  await close("Beta page");
  await until("Alpha page, Gamma page, Delta page");
  await close("Gamma page");
  await until("Alpha page, Delta page");

  await ctx.contextMenu(sidebar, row("Alpha page"));
  await sidebar.waitForSelector("#tab-menu:not([hidden])");
  const items = await sidebar.$$("#tab-menu [role=menuitem]");
  const labels = await Promise.all(items.map(item => item.evaluate(node => node.textContent.trim())));
  await items[labels.findIndex(label => label.startsWith("Reopen closed tab"))].click();
  await until("Alpha page, Gamma page*, Delta page");
  ctx.log("from the sidebar", await strip());

  // Again from the palette, with the keyboard, for the tab closed before that one.
  const opened = ctx.browser.waitForTarget(target => target.url() === ctx.url("contexts.html#commands"));
  ctx.xkey("alt+k");
  const palette = await (await opened).asPage();
  await ctx.paletteLoaded(palette);
  await palette.keyboard.type("Reopen closed tab");
  await ctx.settle();
  await palette.keyboard.press("Enter").catch(() => {});
  await until("Alpha page, Beta page*, Gamma page, Delta page");
  ctx.log("from the palette", await strip());

  await ctx.refocus(sidebar);
  await sidebar.waitForSelector(row("Beta page"));
  await ctx.shot(sidebar, "both-back");
  assert.deepEqual(ctx.consoleErrors, []);
}
