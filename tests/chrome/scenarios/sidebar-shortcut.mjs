// The Toggle sidebar shortcut opens Chrome's side panel from a real key press, and the palette and Settings show
// its keys under the Firefox command name the pages use.
export default async function sidebarShortcut(ctx) {
  const {assert} = ctx;
  const page = await ctx.openTab(ctx.pageUrl("Shortcut page"));
  await page.bringToFront();
  const panel = await (await pressUntilPanelOpens(ctx)).asPage();
  await panel.waitForFunction(() =>
    [...document.querySelectorAll("#tree [role=treeitem]")].some(row => row.ariaLabel === "Shortcut page"),
  );
  await ctx.settle(800);
  ctx.screen("side-panel-from-shortcut");

  const options = await ctx.openExtensionPage("options.html");
  await options.waitForFunction(() => document.querySelector('[data-command="_execute_sidebar_action"] .keys'));
  const shown = await options.$$eval(".shortcut-settings", rows =>
    Object.fromEntries(rows.map(row => [row.dataset.command, row.querySelector(".keys")?.ariaLabel])),
  );
  ctx.log("settings shortcuts", shown);
  assert.equal(shown._execute_sidebar_action, "Ctrl Shift S");
  assert.equal(shown._execute_browser_action, "Ctrl Shift .");

  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await palette.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
  await palette.keyboard.type(">Toggle sidebar");
  await ctx.settle();
  const meta = await palette.$eval("#results [aria-selected=true]", row => row.textContent);
  ctx.log("palette row", meta);
  assert.match(meta, /Ctrl\+Shift\+S/, "the palette shows the shortcut next to the command");
  assert.deepEqual(ctx.consoleErrors, []);
}

// Presses the shortcut, and once more if no panel opens: a press on CI has, rarely, opened nothing. Each miss is
// logged with what the service worker saw (compat.js records every Toggle sidebar command), so a retry that hides a
// real problem still shows in the steps, and two misses fail with that record.
async function pressUntilPanelOpens(ctx, attempts = 2) {
  const misses = [];
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const opened = ctx.browser
      .waitForTarget(target => target.url() === ctx.url("sidebar.html"), {timeout: 5000})
      .catch(() => null);
    ctx.xkey("ctrl+shift+s");
    const target = await opened;
    if (target) return target;
    const commands = await ctx.worker.evaluate(() => globalThis.contextTreeSidebarCommands ?? null);
    const miss = {attempt, commands, consoleErrors: [...ctx.consoleErrors]};
    misses.push(miss);
    ctx.log("no side panel after the shortcut", miss);
    ctx.screen(`no-side-panel-${attempt}`);
  }
  throw new Error(`The shortcut opened no side panel in ${attempts} presses: ${JSON.stringify(misses)}`);
}
