// The sidebar's status line does not contradict the tree (#99). A message about what the sidebar just did clears when
// the tree changes elsewhere: "Muted 1 tab." after the palette unmutes the tab, "Closed 3 tabs." after Firefox reopens
// the branch. It also clears after about 8 seconds, but not while the pointer rests on it, and never moves focus.
// A message that asks the user to do something (a name in use) stays past that time and past tree changes until the
// user acts.
//
// The palette runs in a window of its own here, because opening or closing a tab in the sidebar's window changes the
// tree by itself. Its window.close() is replaced to keep it open.

export default async function statusLineClears(ctx) {
  const {assert, log} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const label = (key, ...subs) => sidebar.evaluate(`t(${JSON.stringify(key)}, ${JSON.stringify(subs)})`);
  const plural = (key, count) => sidebar.evaluate(`tp(${JSON.stringify(key)}, ${count})`);
  const until = async (what, check, attempts = 150) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await check()) return true;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const status = () => ctx.text(sidebar, "#status");
  const failures = [];
  const expect = async (what, actual, expected) => {
    log(what, {actual, expected});
    if (actual !== expected)
      failures.push(`${what}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  };

  // Root ─ Child, Second child; Bravo; and a parked context named "Archive".
  const opened = {};
  for (const title of ["Root", "Child", "Second child", "Bravo"]) {
    opened[title] = (await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl(title), active: false})).id;
  }
  for (const title of ["Child", "Second child"]) {
    await ctx.call(sidebar, "tab.reparent", {windowId, tabId: opened[title], parentId: opened.Root});
  }
  const other = await sidebar.evaluate(async url => (await browser.windows.create({url})).id, ctx.pageUrl("Archived"));
  await ctx.settle(500);
  await ctx.call(sidebar, "context.park", {windowId: other, name: "Archive"});
  await ctx.refocus(sidebar);
  await until("pages loaded", async () => {
    const text = await ctx.text(sidebar, "#tree");
    return ["Root", "Child", "Second child", "Bravo"].every(title => text.includes(title));
  });

  // The palette, in a window of its own, as the toolbar popup would leave this window's tabs alone.
  const openPalette = async () => {
    const url = await sidebar.evaluate(() => browser.runtime.getURL("contexts.html"));
    await sidebar.evaluate(target => browser.windows.create({url: target, width: 900, height: 600}), url);
    let page;
    await until("palette window", async () => {
      for (const candidate of await ctx.browser.pages()) {
        const ready = await candidate
          .evaluate(
            target => location.href === target && document.querySelector("#status")?.textContent !== "Loading…",
            url,
          )
          .catch(() => false);
        if (ready) page = candidate;
      }
      return page;
    });
    await page.evaluate(() => {
      window.close = () => {
        document.body.dataset.closed = "true";
      };
    });
    return page;
  };

  const row = title => `#tree [data-tab-id="${opened[title]}"] > .row`;
  const choose = async (title, item) => {
    await ctx.refocus(sidebar);
    await sidebar.waitForSelector(row(title));
    await ctx.contextMenu(sidebar, row(title));
    await sidebar.waitForSelector("#tab-menu:not([hidden])");
    for (let i = 0; i < 25 && !(await ctx.focused(sidebar)).includes(`"${item}"`); i++)
      await sidebar.keyboard.press("ArrowDown");
    assert.equal(await ctx.focused(sidebar), `button[role=menuitem] "${item}"`);
    await sidebar.keyboard.press("Enter");
  };

  // 1. Mute from the sidebar tab menu; the message stays while nothing else changes.
  const mutedMessage = await plural("sidebarMutedTabs", 1);
  await choose("Bravo", await label("menuMuteTab"));
  await until("muted message", async () => (await status()) === mutedMessage);
  await ctx.settle(1500);
  await expect("mute message survives the sidebar's own change", await status(), mutedMessage);
  await ctx.shot(sidebar, "muted-from-sidebar");

  // 2. Unmute from the palette: #bravo → → Unmute tab → Enter.
  const palette = await openPalette();
  await palette.type("#search", "#bravo");
  await ctx.settle();
  await palette.keyboard.press("ArrowRight");
  await palette.keyboard.type(await label("menuUnmuteTab"));
  await ctx.settle();
  await palette.keyboard.press("Enter");
  await palette.waitForFunction(() => document.body.dataset.closed === "true");
  await until("unmuted", async () => {
    const tab = await sidebar.evaluate(id => browser.tabs.get(id).catch(() => null), opened.Bravo);
    return tab && !tab.mutedInfo.muted;
  }).catch(() => {});
  await ctx.refocus(sidebar);
  await ctx.settle(1000);
  await expect("status after unmute from the palette", await status(), "");
  await ctx.shot(sidebar, "unmuted-from-palette");

  // 3. Close branch from the sidebar, then Firefox's Reopen Closed Tab (Ctrl+Shift+T) brings it back.
  const closedMessage = await plural("sidebarClosedTabs", 3);
  await choose("Root", await label("menuCloseBranch"));
  await until("closed message", async () => (await status()) === closedMessage);
  await ctx.settle(1000);
  await expect("close message survives the sidebar's own change", await status(), closedMessage);
  await ctx.shot(sidebar, "closed-branch");
  const tabId = await sidebar.evaluate(async () => (await browser.tabs.getCurrent()).id);
  const {connection} = ctx.browser;
  const {result: chrome} = await connection.send("browsingContext.getTree", {"moz:scope": "chrome"});
  const {result: reply} = await connection.send("script.evaluate", {
    expression: `{
      const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const win = ExtensionParent.apiManager.global.tabTracker.getTab(${tabId}).ownerDocument.defaultView;
      win.document.getElementById("History:UndoCloseTab").doCommand();
    }`,
    target: {context: chrome.contexts[0].context},
    awaitPromise: false,
  });
  assert.notEqual(reply.type, "exception", JSON.stringify(reply.exceptionDetails));
  await ctx.refocus(sidebar);
  await until("branch reopened", async () => {
    const text = await ctx.text(sidebar, "#tree");
    return ["Root", "Child", "Second child"].every(title => text.includes(title));
  });
  await ctx.settle(1000);
  await expect("status after the branch was reopened", await status(), "");
  await ctx.shot(sidebar, "branch-reopened");

  // 4. With nothing else changing, a message clears after about 8 seconds, without moving focus.
  const reloadedMessage = await plural("sidebarReloadedTabs", 1);
  await choose("Bravo", await label("menuReloadTab"));
  await until("reload message", async () => (await status()) === reloadedMessage);
  const focusedBefore = await ctx.focused(sidebar);
  await ctx.settle(4000);
  await expect("reload message after 4 s", await status(), reloadedMessage);
  await ctx.settle(5000);
  await expect("reload message after 9 s", await status(), "");
  await expect("focus after the message cleared", await ctx.focused(sidebar), focusedBefore);
  await expect("status keeps its live region", await sidebar.$eval("#status", s => s.getAttribute("role")), "status");
  await ctx.shot(sidebar, "message-timed-out");

  // 5. Not while the pointer rests on it; it clears once the pointer leaves.
  await choose("Bravo", await label("menuReloadTab"));
  await until("reload message again", async () => (await status()) === reloadedMessage);
  await sidebar.hover("#status");
  await ctx.settle(9000);
  await expect("message under the pointer after 9 s", await status(), reloadedMessage);
  await ctx.shot(sidebar, "message-under-pointer");
  await sidebar.hover("#tree");
  await ctx.settle(500);
  await expect("message after the pointer left", await status(), "");

  // 6. A name in use stays past 8 seconds and past tree changes until the user edits the name or cancels.
  await ctx.refocus(sidebar);
  await sidebar.click("#rename");
  await sidebar.keyboard.type("Archive");
  await sidebar.keyboard.press("Enter");
  const inUse = await label("paletteNameInUse", "Archive");
  await until("name in use", async () => (await status()) === inUse);
  await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl("Delta"), active: false});
  await until("new tab shown", async () => (await ctx.text(sidebar, "#tree")).includes("Delta"));
  await ctx.settle(9000);
  await expect("name in use after a tree change and 9 s", await status(), inUse);
  assert.match(await ctx.focused(sidebar), /^input#name/);
  await ctx.shot(sidebar, "name-in-use-stays");
  await sidebar.keyboard.press("Escape");
  await expect("name in use after Escape", await status(), "");

  if (failures.length) throw new Error(failures.join("\n"));
  assert.deepEqual(ctx.consoleErrors, []);
}
