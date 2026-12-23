// The keys for one tab or context (#92, #299): in the palette, on a result and in its → list, and in the sidebar's tree.
// They run the same actions as the menus, which show them. Also the sidebar search's keys and undoing a close.
export default async function actionKeys(ctx) {
  const {assert, log} = ctx;
  const control = await ctx.openExtensionPage("options.html", {width: 700, height: 600});
  const windowId = await control.evaluate(async () => (await browser.windows.getCurrent()).id);
  await control.evaluate(() =>
    browser.storage.local.set({"searchIncludeSavedContexts.v1": true, "askBeforeParking.v1": true}),
  );
  const saved = (id, title) => ({
    id,
    parentId: null,
    title,
    url: ctx.pageUrl(title),
    active: id === "a",
    pinned: false,
    folded: false,
    containerId: null,
  });
  await ctx.call(control, "context.import", {
    name: "Autumn hike",
    tabs: [saved("a", "Trail map"), saved("b", "Packing list")],
  });
  await ctx.call(control, "context.bind", {windowId, name: "Ancient trees"});
  for (const title of ["Bonsai care", "Ginkgo facts", "Oak and yew", "Sequoia parks"]) {
    await ctx.openTab(ctx.pageUrl(title));
  }
  await ctx.settle(500);
  const message = (key, ...args) => control.evaluate((name, list) => window.t(name, list), key, args);
  const plural = (key, count) => control.evaluate((name, n) => window.tp(name, n), key, count);
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const tree = () => ctx.call(control, "tree.get", {windowId});
  const count = async title => (await tree()).filter(tab => tab.title === title).length;
  const chord = async (page, ...keys) => {
    for (const key of keys) await page.keyboard.down(key);
    for (const key of keys.toReversed()) await page.keyboard.up(key);
    await ctx.settle(150);
  };

  // ---- Palette
  const open = async () => {
    await ctx.refocus(control);
    const page = await ctx.openExtensionPage("contexts.html#all", {width: 900, height: 600});
    await page.waitForSelector("#results [data-kind=tab]");
    await page.evaluate(() => {
      window.close = () => {};
      window.reached = [];
      addEventListener("keydown", event => {
        if (!event.defaultPrevented) window.reached.push(event.key);
      });
    });
    return page;
  };
  let page = await open();
  const step = () => page.evaluate(() => document.body.dataset.step ?? null);
  const search = async text => {
    await page.$eval("#search", field => {
      field.value = "";
      field.dispatchEvent(new Event("input"));
      field.focus();
    });
    await page.keyboard.type(text);
    await ctx.settle(200);
  };
  const selected = () => page.$eval("#results [aria-selected=true] .label", label => label.textContent.trim());
  const listKeys = () =>
    page.$$eval("#results [role=option]", rows =>
      Object.fromEntries(
        rows.map(row => [row.querySelector(".label").textContent.trim(), row.querySelector(".meta .keys")?.ariaLabel]),
      ),
    );

  await search("bonsai care");
  assert.equal(await selected(), "Bonsai care");
  await ctx.shot(page, "tab-with-close-key");
  await chord(page, "Control", "d");
  await until("the tab is duplicated", async () => (await count("Bonsai care")) === 2);
  await page.close();
  page = await open();

  await search("bonsai care");
  await page.keyboard.press("ArrowRight");
  const tabKeys = await listKeys();
  log("keys in a tab's list", tabKeys);
  assert.equal(tabKeys[await message("sidebarMoveTo")], "Ctrl Shift M");
  assert.equal(tabKeys[await message("paletteAddNote")], "Ctrl I");
  assert.equal(tabKeys[await message("menuRenameTab")], "Ctrl E");
  assert.equal(tabKeys[await message("menuDuplicateTab")], "Ctrl D");
  assert.equal(tabKeys[await message("menuCloseTab")], "Ctrl X");
  await ctx.shot(page, "tab-actions-with-keys");
  for (const [keys, expected] of [
    [["Control", "e"], "tab-name"],
    [["F2"], "tab-name"],
    [["Control", "i"], "note"],
    [["Control", "Shift", "M"], "move"],
  ]) {
    await chord(page, ...keys);
    assert.equal(await step(), expected, keys.join("+"));
    if (expected === "move") {
      await chord(page, "Control", "d");
      assert.equal(await page.$eval("#preview input[type=checkbox]", box => box.checked), true);
      assert.equal(await count("Bonsai care"), 2, "Ctrl+D duplicates nothing while moving");
      await ctx.shot(page, "move-with-descendants");
    }
    await page.keyboard.press("Escape");
    assert.equal(await step(), "actions");
  }
  // From the list, Ctrl+X closes the tab that the list is for.
  await chord(page, "Control", "x");
  await until("one copy closed", async () => (await count("Bonsai care")) === 1);
  assert.equal(await step(), null);
  assert.equal(await ctx.text(page, "#status"), await plural("sidebarClosedTabs", 1));
  assert.match(await ctx.focused(page), /^input#search/);

  // Correcting a capital letter with Shift still down (#299), and cutting selected text.
  await search("");
  await page.keyboard.down("Shift");
  await page.keyboard.press("O");
  await page.keyboard.press("Backspace");
  await page.keyboard.up("Shift");
  assert.equal(await page.$eval("#search", field => field.value), "");
  assert.equal(await count("Oak and yew"), 1);
  await search("oak");
  await chord(page, "Control", "a");
  await chord(page, "Control", "x");
  assert.equal(await page.$eval("#search", field => field.value), "", "Ctrl+X cut the text");
  assert.equal(await count("Oak and yew"), 1, "and closed nothing");

  // What can't be undone has no key.
  for (const [query, label, action] of [
    ["autumn hike", "Autumn hike", "paletteDeletePermanentlyMenu"],
    ["packing", "Packing list", "paletteRemoveSavedTab"],
  ]) {
    await search(query);
    assert.equal(await selected(), label);
    await chord(page, "Control", "x");
    await chord(page, "Shift", "Delete");
    await ctx.shot(page, `${query.replace(" ", "-")}-without-close-key`);
    await page.keyboard.press("ArrowRight");
    const keys = await listKeys();
    assert.ok((await message(action)) in keys, "the action stays in the list");
    assert.equal(keys[await message(action)], undefined);
    await chord(page, "Control", "x");
    await ctx.shot(page, `${query.replace(" ", "-")}-actions`);
    assert.equal(await page.$("#park-dialog[open]"), null);
    await page.keyboard.press("Escape");
  }
  const hike = (await ctx.call(control, "context.list")).find(context => context.name === "Autumn hike");
  assert.equal(hike.tabs, 2);

  // An open context: rename and note from its result, and Ctrl+X asks before it parks.
  await search("ancient");
  await chord(page, "Control", "e");
  assert.equal(await step(), "rename");
  await page.keyboard.press("Escape");
  await chord(page, "Control", "x");
  await page.waitForSelector("#park-dialog[open]");
  await chord(page, "Control", "d");
  await chord(page, "Control", "p");
  await page.keyboard.press("Escape");
  await ctx.settle(200);
  // On a command, the keys do nothing and Firefox does not get them.
  await search(">settings");
  await page.evaluate(() => {
    window.reached = [];
  });
  for (const keys of [["d"], ["e"], ["i"], ["Shift", "M"], ["p"], ["r"], ["b"]]) await chord(page, "Control", ...keys);
  assert.deepEqual(await page.evaluate(() => window.reached.filter(key => !/Control|Shift/.test(key))), []);
  assert.equal(await step(), null);
  await page.close();

  // ---- Sidebar
  await ctx.refocus(control);
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  await sidebar.waitForSelector("#tree [role=treeitem]");
  await ctx.settle(300);
  const dialog = () => sidebar.evaluate(() => document.querySelector("dialog[open]")?.id ?? null);
  const row = title => `#tree [role=treeitem][aria-label="${title}"]`;
  const focusRow = async title => {
    await sidebar.keyboard.press("Home");
    for (let i = 0; i < 20 && !(await ctx.focused(sidebar)).includes(title); i++) {
      await sidebar.keyboard.press("ArrowDown");
      await ctx.settle(30);
    }
  };
  const active = () => sidebar.evaluate(() => document.activeElement.getAttribute("aria-label"));

  await chord(sidebar, "Control", "f");
  assert.match(await ctx.focused(sidebar), /^input#filter/);
  await sidebar.keyboard.type("ginkgo");
  await sidebar.keyboard.press("Enter");
  await until("the first match is shown", async () => (await tree()).find(tab => tab.active)?.title === "Ginkgo facts");
  await ctx.refocus(sidebar);
  await ctx.shot(sidebar, "search-opened-first-match");
  assert.match(await ctx.focused(sidebar), /^input#filter/);
  await sidebar.keyboard.press("Escape");
  assert.equal(await sidebar.$eval("#filter", field => field.value), "");
  assert.match(await ctx.focused(sidebar), /^input#filter/);
  await sidebar.waitForSelector(row("Oak and yew"));
  await sidebar.keyboard.press("ArrowDown");

  await focusRow("Oak and yew");
  assert.equal(await active(), "Oak and yew");
  for (const [keys, id] of [
    [["Control", "e"], "tab-name-dialog"],
    [["F2"], "tab-name-dialog"],
    [["Control", "i"], "note-dialog"],
    [["Control", "Shift", "M"], "move-dialog"],
  ]) {
    await chord(sidebar, ...keys);
    assert.equal(await dialog(), id, keys.join("+"));
    if (id === "move-dialog") {
      await chord(sidebar, "Control", "d");
      assert.equal(await sidebar.$eval("#move-children", box => box.checked), true);
      await ctx.shot(sidebar, "sidebar-move-dialog");
    }
    await sidebar.keyboard.press("Escape");
    await ctx.settle(200);
    assert.equal(await dialog(), null);
    assert.equal(await active(), "Oak and yew", `focus after ${keys.join("+")}`);
  }
  await chord(sidebar, "Control", "d");
  await until("duplicated from the tree", async () => (await count("Oak and yew")) === 2);
  await ctx.refocus(sidebar);
  await ctx.settle(400);

  // The menu shows the keys.
  await ctx.contextMenu(sidebar, row("Sequoia parks"));
  await ctx.settle(200);
  const menuKeys = await sidebar.$$eval("#tab-menu [data-keys]", items =>
    Object.fromEntries(items.map(item => [item.textContent, [item.dataset.keys, item.ariaKeyShortcuts]])),
  );
  log("keys in the tab menu", menuKeys);
  assert.deepEqual(menuKeys[await message("menuDuplicateTab")], ["Ctrl+D", "Control+D"]);
  assert.deepEqual(menuKeys[await message("menuCloseTab")], ["Del", "Delete"]);
  await ctx.shot(sidebar, "tab-menu-with-keys");
  await ctx.colorScheme(sidebar, "light");
  await ctx.shot(sidebar, "tab-menu-with-keys-light");
  await ctx.colorScheme(sidebar, "dark");
  await sidebar.keyboard.press("Escape");

  // Undo, only right after a close, and never from a text field. Backspace closes on macOS only (#300).
  await focusRow("Sequoia parks");
  await sidebar.keyboard.press("Backspace");
  await ctx.settle(300);
  assert.equal(await count("Sequoia parks"), 1);
  await sidebar.keyboard.down("Delete");
  for (let i = 0; i < 5; i++) await sidebar.keyboard.down("Delete");
  await sidebar.keyboard.up("Delete");
  await until("closed", async () => (await count("Sequoia parks")) === 0);
  await ctx.settle(500);
  const left = (await tree()).length;
  await chord(sidebar, "/");
  await chord(sidebar, "Control", "z");
  await ctx.settle(500);
  assert.equal((await tree()).length, left, "not from the search field");
  await sidebar.keyboard.press("ArrowDown");
  await chord(sidebar, "Control", "z");
  await until("the tab is back", async () => (await count("Sequoia parks")) === 1);
  await ctx.refocus(sidebar);
  await ctx.settle(500);
  assert.equal((await tree()).length, left + 1, "the held key closed one tab");
  await focusRow("Oak and yew");
  await chord(sidebar, "Control", "z");
  await ctx.settle(500);
  assert.equal((await tree()).length, left + 1, "nothing more to undo");

  // A branch comes back whole.
  const [parent, child] = ["Bonsai care", "Ginkgo facts"];
  const byTitle = async title => (await tree()).find(tab => tab.title === title);
  await ctx.call(control, "tab.reparent", {
    windowId,
    tabId: (await byTitle(child)).id,
    parentId: (await byTitle(parent)).id,
  });
  await ctx.settle(400);
  await focusRow(parent);
  await sidebar.keyboard.press("ArrowLeft");
  await ctx.settle(400);
  await sidebar.keyboard.press("Delete");
  await until("the branch closed", async () => !(await byTitle(parent)) && !(await byTitle(child)));
  await ctx.settle(400);
  await chord(sidebar, "Control", "z");
  await until("the branch is back", async () => !!(await byTitle(child)));
  assert.equal((await byTitle(child)).parentId, (await byTitle(parent)).id);
  await ctx.refocus(sidebar);
  await ctx.settle(500);
  await ctx.shot(sidebar, "branch-back-after-undo");
  assert.deepEqual(ctx.consoleErrors, []);
}
