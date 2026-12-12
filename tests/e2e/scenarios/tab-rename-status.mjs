// A rename from the palette shows on the open sidebar's row at once (#110), and sidebar messages that quote a name
// stay on one line with an ellipsis and keep their quotes (#107): a 200-character tab name, an 80-character context
// name after Move to… and after naming the window. At 200 px, Firefox's narrowest sidebar, the text before the name wraps
// and the name keeps a line of its own with its quotes and full stop (rename and Move to…). Saving a named tab's name unchanged reports nothing, in the
// sidebar and the palette. Works with --locale pl.
//
// The palette runs in a tab here, and closing a tab makes the sidebar refresh on its own. In Firefox the palette is
// a popup, which is no tab, so the palette's window.close() is replaced to keep it open, as a popup would leave the
// sidebar's tabs alone.

const LONG_TAB_NAME = `${"Quarterly planning notes for the autumn release ".repeat(5).slice(0, 199)}.`;
const LONG_CONTEXT_NAME = "Quarterly planning and research notes for the autumn release 2026 second draft x";

export default async function tabRenameStatus(ctx) {
  const {assert, log} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const label = (key, ...subs) => sidebar.evaluate(`t(${JSON.stringify(key)}, ${JSON.stringify(subs)})`);
  const until = async (what, check, attempts = 150) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await check()) return true;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const opened = {};
  for (const title of ["Bravo", "Charlie"]) {
    opened[title] = (await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl(title), active: false})).id;
  }
  const row = id => `#tree [data-tab-id="${id}"]`;
  const rowTitle = (page, id) => page.$eval(`${row(id)} > .row .tab-title`, title => title.textContent);
  await until("titles loaded", async () => {
    const text = await ctx.text(sidebar, "#tree");
    return text.includes("Bravo") && text.includes("Charlie");
  });
  assert.equal(LONG_TAB_NAME.length, 200, "the longest tab name allowed");
  assert.equal(LONG_CONTEXT_NAME.length, 80, "the longest context name allowed");

  const renameLabel = await label("menuRenameTab");
  const openPalette = async () => {
    const page = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
    await page.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
    await page.evaluate(() => {
      window.close = () => {
        document.body.dataset.closed = "true";
      };
    });
    return page;
  };
  const renameFromPalette = async (page, query) => {
    await page.type("#search", query);
    await ctx.settle();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(renameLabel.replace("…", ""));
    await ctx.settle();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.body.dataset.step === "tab-name");
    assert.match(await ctx.focused(page), /^input#search/);
  };

  // #110: Palette → #bravo → → Rename tab… → type → Enter, with the sidebar open and no other tab event.
  let palette = await openPalette();
  await ctx.settle(500);
  await sidebar.evaluate(() => {
    window.announced = [];
    browser.runtime.onMessage.addListener(message => {
      if (message?.tabNodeChanged) window.announced.push(message.tabNodeChanged);
    });
  });
  await renameFromPalette(palette, "#bravo");
  await palette.click("#search", {count: 3});
  await palette.keyboard.type("Bravo budget");
  await ctx.settle();
  await ctx.shot(palette, "palette-rename-step");
  await palette.keyboard.press("Enter");
  await palette.waitForFunction(() => document.body.dataset.closed === "true");
  const refreshed = await until(
    "sidebar row shows the palette's name",
    async () => (await rowTitle(sidebar, opened.Bravo)) === "Bravo budget",
  ).catch(() => false);
  const announced = await sidebar.evaluate(() => window.announced);
  log("palette rename", {refreshed, row: await rowTitle(sidebar, opened.Bravo), announced});
  assert.equal(
    (await ctx.call(sidebar, "tree.get", {windowId})).find(tab => tab.id === opened.Bravo).label,
    "Bravo budget",
  );
  assert.ok(refreshed, "the sidebar row follows a rename from the palette");
  assert.ok(announced.length > 0, "the background told the sidebar which tab changed");
  await ctx.shot(sidebar, "sidebar-after-palette-rename");
  await palette.close();

  // #107: a 200-character name in a 320 px sidebar, renamed with the keyboard only.
  const narrow = await ctx.openExtensionPage("sidebar.html", {width: 320, height: 420});
  await narrow.waitForSelector(row(opened.Charlie));
  await ctx.refocus(narrow);
  const footer = () =>
    narrow.$eval("footer", element => {
      const status = element.querySelector("#status");
      const box = status.getBoundingClientRect();
      const name = status.querySelector(".status-name");
      const last = status.lastElementChild?.getBoundingClientRect();
      return {
        footer: element.getBoundingClientRect().height,
        status: box.height,
        fontSize: Number.parseFloat(getComputedStyle(status).fontSize),
        text: status.textContent,
        truncated: name ? name.scrollWidth > name.clientWidth : null,
        endVisible: last ? last.right <= box.right + 0.5 && last.width > 0 : null,
        tree: document.querySelector("#tree").getBoundingClientRect().height,
        widerThanSidebar: document.documentElement.scrollWidth > innerWidth,
      };
    });
  const before = await footer();
  const focusedTab = () => narrow.evaluate(() => document.activeElement.closest?.("[role=treeitem]")?.dataset.tabId);
  // A click on a row also switches to its tab, so the sidebar's tab is brought back to the front.
  await narrow.click(`${row(opened.Bravo)} > .row .tab-title`);
  await ctx.refocus(narrow);
  const arrows = [];
  for (let i = 0; i < 10 && (await focusedTab()) !== opened.Charlie; i++) {
    await narrow.keyboard.press("ArrowDown");
    arrows.push(await ctx.focused(narrow));
  }
  log("arrows to Charlie", arrows);
  assert.equal(await focusedTab(), opened.Charlie);
  const chooseFromMenu = async (id, item) => {
    await ctx.contextMenu(narrow, `${row(id)} > .row`);
    await narrow.waitForSelector("#tab-menu:not([hidden])");
    for (let i = 0; i < 25 && (await ctx.focused(narrow)) !== `button[role=menuitem] "${item}"`; i++) {
      await narrow.keyboard.press("ArrowDown");
    }
    assert.equal(await ctx.focused(narrow), `button[role=menuitem] "${item}"`);
    await narrow.keyboard.press("Enter");
  };
  await chooseFromMenu(opened.Charlie, renameLabel);
  await narrow.waitForSelector("#tab-name-dialog[open]");
  assert.match(await ctx.focused(narrow), /^input#tab-name/);
  await narrow.$eval(
    "#tab-name",
    (input, value) => {
      input.value = value;
    },
    LONG_TAB_NAME,
  );
  await narrow.keyboard.press("End");
  await narrow.keyboard.press("Enter");
  await until("long name saved", async () => (await rowTitle(narrow, opened.Charlie)) === LONG_TAB_NAME);
  assert.equal(await focusedTab(), opened.Charlie, "focus returns to the row");
  const long = await footer();
  log("footer before and after a 200-character name", {before, long});
  assert.equal(long.text, await label("sidebarTabNamed", LONG_TAB_NAME), "the whole name is in the message");
  assert.equal(await ctx.text(narrow, "#status"), long.text, "read and copied as one line of text");
  assert.ok(long.status < long.fontSize * 1.6, `one line: ${long.status}px at ${long.fontSize}px`);
  assert.equal(long.truncated, true, "the name ends in an ellipsis");
  assert.equal(long.widerThanSidebar, false, "nothing scrolls sideways");
  assert.equal(long.endVisible, true, "the closing quote and full stop stay visible");
  assert.equal(
    await narrow.$eval("#status .status-name", name => name.title),
    LONG_TAB_NAME,
    "hovering the name shows all of it",
  );
  await ctx.shot(narrow, "long-tab-name-status");
  await ctx.colorScheme(narrow, "light");
  await ctx.shot(narrow, "long-tab-name-status-light");
  await ctx.colorScheme(narrow, "dark");
  await ctx.refocus(narrow);

  // #107: saving a named tab's name unchanged reports nothing.
  await chooseFromMenu(opened.Charlie, renameLabel);
  await narrow.waitForSelector("#tab-name-dialog[open]");
  assert.equal(await narrow.$eval("#tab-name", input => input.value), LONG_TAB_NAME);
  await narrow.keyboard.press("Enter");
  await until("dialog closed", async () => !(await narrow.$eval("#tab-name-dialog", dialog => dialog.open)));
  await ctx.settle(300);
  const unchanged = await footer();
  log("unchanged name", unchanged.text);
  assert.equal(unchanged.text, "", "no renamed message for an unchanged name");
  assert.equal(await focusedTab(), opened.Charlie);
  await ctx.shot(narrow, "unchanged-name-no-status");

  // The palette says Unchanged. for the same tab and reports nothing after saving.
  palette = await openPalette();
  await renameFromPalette(palette, "#quarterly planning notes");
  const preview = await ctx.text(palette, "#preview");
  log("palette unchanged preview", preview);
  assert.ok(preview.includes(await label("paletteUnchanged")), preview);
  await ctx.shot(palette, "palette-unchanged");
  await palette.keyboard.press("Enter");
  await palette.waitForFunction(() => document.body.dataset.closed === "true");
  assert.equal(await ctx.text(palette, "#status"), "", "no message in the palette");
  await palette.close();

  // Move to… a context with an 80-character name: the message quotes it on one line.
  const imported = await ctx.call(narrow, "context.import", {
    name: LONG_CONTEXT_NAME,
    tabs: [
      {
        id: "1",
        parentId: null,
        title: "Kept",
        url: ctx.pageUrl("Kept"),
        active: true,
        pinned: false,
        folded: false,
        containerId: null,
      },
    ],
  });
  await narrow.click(`${row(opened.Charlie)} > .row .tab-title`);
  await ctx.refocus(narrow);
  await chooseFromMenu(opened.Charlie, await label("menuMoveTab"));
  await narrow.waitForFunction(() => document.querySelector("#move-dialog").open);
  await narrow.keyboard.type("quarterly planning");
  await ctx.settle(100);
  await narrow.keyboard.press("Enter");
  await until("moved", async () => (await footer()).text.length > 0);
  const moved = await footer();
  log("moved", moved);
  assert.equal(moved.text, await narrow.evaluate(`tp("sidebarMovedTabs", 1, ${JSON.stringify(LONG_CONTEXT_NAME)})`));
  assert.ok(moved.status < moved.fontSize * 1.6, `one line: ${moved.status}px`);
  assert.equal(moved.widerThanSidebar, false, "nothing scrolls sideways");
  assert.equal(moved.endVisible, true);
  const target = (await ctx.call(narrow, "context.list")).find(context => context.id === imported.id);
  assert.equal(target.tabs, 2, "the tab moved");
  await ctx.refocus(narrow);
  await ctx.shot(narrow, "moved-status");

  // Naming the window with an 80-character name: "Saved “…”." on one line.
  await narrow.click("#rename");
  await narrow.waitForSelector("#name:not([hidden])");
  assert.match(await ctx.focused(narrow), /^input#name/);
  await narrow.keyboard.type(LONG_CONTEXT_NAME.replace("x", "y"));
  await narrow.keyboard.press("Enter");
  await until("saved", async () => (await footer()).text.length > 0);
  const saved = await footer();
  log("saved", saved);
  assert.equal(saved.text, await label("sidebarSaved", LONG_CONTEXT_NAME.replace("x", "y")));
  assert.ok(saved.status < saved.fontSize * 1.6, `one line: ${saved.status}px`);
  assert.equal(saved.widerThanSidebar, false, "nothing scrolls sideways");
  assert.equal(saved.endVisible, true);
  await ctx.shot(narrow, "saved-status");

  // 200 px, Firefox's narrowest sidebar: rename and Move to… still show part of the name, its quotes and the full stop.
  const tiny = await ctx.openExtensionPage("sidebar.html", {width: 200, height: 420});
  await tiny.waitForSelector(row(opened.Bravo));
  await ctx.refocus(tiny);
  const tinyStatus = () =>
    tiny.$eval("#status", status => {
      const box = status.getBoundingClientRect();
      const name = status.querySelector(".status-name").getBoundingClientRect();
      const after = status.querySelector(".status-end").lastElementChild;
      const end = after.getBoundingClientRect();
      const lineHeight = status.querySelector(".status-end").getBoundingClientRect().height;
      return {
        text: status.textContent,
        nameWidth: Math.round(name.width),
        endVisible: end.width > 0 && end.right <= box.right + 0.5 && end.bottom <= box.bottom + 0.5,
        nameLineHasEnd: Math.abs(name.bottom - end.bottom) < 1,
        lines: Math.round(box.height / lineHeight),
        widerThanSidebar: document.documentElement.scrollWidth > innerWidth,
      };
    });
  const chooseTiny = async item => {
    await ctx.contextMenu(tiny, `${row(opened.Bravo)} > .row`);
    await tiny.waitForSelector("#tab-menu:not([hidden])");
    for (let i = 0; i < 25 && (await ctx.focused(tiny)) !== `button[role=menuitem] "${item}"`; i++) {
      await tiny.keyboard.press("ArrowDown");
    }
    assert.equal(await ctx.focused(tiny), `button[role=menuitem] "${item}"`);
    await tiny.keyboard.press("Enter");
  };
  const checkTiny = async (what, expected) => {
    const result = await tinyStatus();
    log(`200 px ${what}`, result);
    assert.equal(result.text, expected);
    assert.ok(result.nameWidth >= 40, `${what}: part of the name shows (${result.nameWidth}px)`);
    assert.equal(result.endVisible, true, `${what}: the closing quote and full stop show`);
    assert.equal(result.nameLineHasEnd, true, `${what}: they stay on the name's line`);
    assert.ok(result.lines <= 3, `${what}: ${result.lines} lines`);
    assert.equal(result.widerThanSidebar, false);
  };
  await chooseTiny(renameLabel);
  await tiny.waitForSelector("#tab-name-dialog[open]");
  await tiny.$eval(
    "#tab-name",
    (input, value) => {
      input.value = value;
    },
    LONG_TAB_NAME,
  );
  await tiny.keyboard.press("Enter");
  await until("renamed at 200 px", async () => (await rowTitle(tiny, opened.Bravo)) === LONG_TAB_NAME);
  await checkTiny("rename", await label("sidebarTabNamed", LONG_TAB_NAME));
  await ctx.shot(tiny, "rename-200px");
  await chooseTiny(await label("menuMoveTab"));
  await tiny.waitForFunction(() => document.querySelector("#move-dialog").open);
  await tiny.keyboard.type("quarterly planning");
  await ctx.settle(100);
  await tiny.keyboard.press("Enter");
  await until("moved at 200 px", async () => /\S/.test(await tiny.$eval("#status", status => status.textContent)));
  await checkTiny("move", await tiny.evaluate(`tp("sidebarMovedTabs", 1, ${JSON.stringify(LONG_CONTEXT_NAME)})`));
  await ctx.refocus(tiny);
  await ctx.shot(tiny, "moved-200px");

  assert.deepEqual(ctx.consoleErrors, []);
}
