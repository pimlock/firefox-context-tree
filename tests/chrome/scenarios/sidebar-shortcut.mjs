// The Toggle sidebar shortcut opens Chrome's side panel from a real key press, and the palette and Settings show
// its keys under the Firefox command name the pages use.
export default async function sidebarShortcut(ctx) {
  const {assert} = ctx;
  const page = await ctx.openTab(ctx.pageUrl("Shortcut page"));
  const panelOpened = ctx.browser.waitForTarget(target => target.url() === ctx.url("sidebar.html"), {timeout: 10000});
  await page.bringToFront();
  ctx.xkey("ctrl+shift+s");
  const panel = await (await panelOpened).asPage();
  await panel.waitForFunction(() =>
    [...document.querySelectorAll("#tree [role=treeitem]")].some(row => row.ariaLabel === "Shortcut page"),
  );
  await ctx.settle(800);
  ctx.screen("side-panel-from-shortcut");

  const options = await ctx.openExtensionPage("options.html");
  await options.waitForFunction(
    () => document.querySelector('[data-command="_execute_sidebar_action"] output').textContent !== "",
  );
  const shown = await options.$$eval(".shortcut-settings", rows =>
    Object.fromEntries(rows.map(row => [row.dataset.command, row.querySelector("output").textContent])),
  );
  ctx.log("settings shortcuts", shown);
  assert.equal(shown._execute_sidebar_action, "Ctrl+Shift+S");
  assert.equal(shown._execute_browser_action, "Ctrl+Shift+.");

  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await palette.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
  await palette.keyboard.type(">Toggle sidebar");
  await ctx.settle();
  const meta = await palette.$eval("#results [aria-selected=true]", row => row.textContent);
  ctx.log("palette row", meta);
  assert.match(meta, /Ctrl\+Shift\+S/, "the palette shows the shortcut next to the command");
  assert.deepEqual(ctx.consoleErrors, []);
}
