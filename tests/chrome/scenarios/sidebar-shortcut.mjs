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

// Presses the shortcut, and once more only if the extension never got the press: on CI a press has, rarely, opened
// nothing. compat.js records every Toggle sidebar command the worker receives; a press it received that opened no panel
// (a failed, hung or tab-less open) is a real fault and fails at once with that record. A retried miss is logged, so it
// still shows in the steps. The record lives in the worker: had the worker restarted, it would read as empty.
async function pressUntilPanelOpens(ctx, attempts = 2) {
  const misses = [];
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const opened = ctx.browser
      .waitForTarget(target => target.url() === ctx.url("sidebar.html"), {timeout: 5000})
      .catch(() => null);
    const pressedAt = Date.now();
    ctx.xkey("ctrl+shift+s");
    const target = await opened;
    if (target) return target;
    const commands = await ctx.worker
      .evaluate(() => globalThis.contextTreeSidebarCommands ?? null)
      .catch(error => `unreadable: ${error.message}`);
    const received = Array.isArray(commands) ? commands.filter(entry => entry.at >= pressedAt) : [];
    const miss = {attempt, commands, consoleErrors: [...ctx.consoleErrors]};
    misses.push(miss);
    ctx.log("no side panel after the shortcut", miss);
    ctx.screen(`no-side-panel-${attempt}`);
    if (received.length) {
      throw new Error(`The extension got the shortcut but opened no side panel: ${JSON.stringify(miss)}`);
    }
  }
  throw new Error(`The shortcut opened no side panel in ${attempts} presses: ${JSON.stringify(misses)}`);
}
