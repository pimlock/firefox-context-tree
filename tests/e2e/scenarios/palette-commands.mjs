// The tab menu's actions and the sidebar's settings as palette commands (#114). The palette runs in a tab next to the
// real sidebar panel, whose selection the commands follow: Unload tab, the note command, Show note, New tab below,
// Move branch to…, Close branch, and the selection commands. "Select tab" runs in the real toolbar popup, where the
// active tab is a page. The settings change the open sidebar at once. Works with --locale pl too.
import {writeFileSync} from "node:fs";
import {join} from "node:path";

export default async function paletteCommands(ctx) {
  const {assert, log} = ctx;
  const until = async (what, done) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await done()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const setup = await ctx.openExtensionPage("options.html", {width: 900, height: 700});
  const windowId = await setup.evaluate(async () => (await browser.windows.getCurrent()).id);
  const label = (key, ...subs) => setup.evaluate((name, values) => browser.i18n.getMessage(name, values), key, subs);
  const call = (method, params = {}) => ctx.call(setup, method, {windowId, ...params});
  const stored = key => setup.evaluate(async name => (await browser.storage.local.get(name))[name], key);

  await call("context.bind", {name: "Forest"});
  const open = async (title, parentId) => {
    const {id} = await call("tab.open", {url: ctx.pageUrl(title), active: false, ...(parentId && {parentId})});
    await until(title, async () => (await call("tree.get")).some(tab => tab.id === id && tab.title === title));
    return id;
  };
  const oaks = await open("Oaks");
  const acorns = await open("Acorns", oaks);
  const birches = await open("Birches");
  const tab = async id => (await call("tree.get", {appearance: true})).find(item => item.id === id);

  // The real sidebar panel. Firefox opens it only from a click.
  await setup.evaluate(() =>
    document.addEventListener("click", () => browser.sidebarAction.open(), {once: true, capture: true}),
  );
  await setup.click("h1");
  await setup.waitForFunction(
    count =>
      browser.extension.getViews({type: "sidebar"})[0]?.document.querySelectorAll("#tree [role=treeitem]").length >=
      count,
    {timeout: 10000},
    4,
  );
  const inSidebar = (fn, ...args) =>
    setup.evaluate(
      (source, values) => {
        const [view] = browser.extension.getViews({type: "sidebar"});
        return new view.Function("args", `return (${source})(...args)`)(values);
      },
      fn.toString(),
      args,
    );
  const selected = () =>
    inSidebar(() =>
      [...document.querySelectorAll("#tree [aria-selected=true]")].map(item => item.dataset.tabId).join(),
    );
  // Clicks the rows in selection mode, as a user does before opening the palette.
  const select = async (...ids) => {
    await inSidebar(rows => {
      const mode = document.querySelector("#select-mode");
      if (mode.getAttribute("aria-pressed") === "true") mode.click();
      mode.click();
      for (const id of rows) document.querySelector(`#tree [data-tab-id="${id}"] > .row .tab`).click();
    }, ids);
    assert.deepEqual((await selected()).split(",").sort(), [...ids].sort());
  };
  // The whole Firefox window, with its sidebar.
  const windowShot = async name => {
    const image = await ctx.inFirefox(`(async () => {
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      const {innerWidth: width, innerHeight: height} = win;
      const bitmap = await win.browsingContext.currentWindowGlobal.drawSnapshot(
        new win.DOMRect(0, 0, width, height), 1, "rgb(255, 255, 255)");
      const canvas = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      Object.assign(canvas, {width, height});
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      return canvas.toDataURL("image/png").split(",")[1];
    })()`);
    writeFileSync(join(ctx.outDir, `${name}.png`), Buffer.from(image, "base64"));
  };

  const palette = async query => {
    const page = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
    await ctx.paletteLoaded(page);
    await page.type("#search", query);
    await until(query, () =>
      page.$eval("#results", (list, text) => list.querySelector(".label")?.textContent === text, query),
    );
    return page;
  };
  // Running a command closes the page, which can reject the key press that ran it.
  const closed = () =>
    until("the palette to close", () =>
      setup.evaluate(async () => {
        const url = browser.runtime.getURL("contexts.html");
        return !(await browser.tabs.query({})).some(tab => tab.url.startsWith(url));
      }),
    );
  const run = async (name, {shot, targets} = {}) => {
    const page = await palette(name);
    if (targets) {
      const shown = await page.$$eval("#preview .targets li", items => items.map(item => item.textContent));
      assert.deepEqual(shown, targets, name);
      assert.ok((await ctx.text(page, "#preview")).includes(await label("paletteAppliesToSelection")), name);
    }
    if (shot) await ctx.shot(page, shot);
    await page.keyboard.press("Enter").catch(() => {});
    return page;
  };

  // Unload tab: the selected tab, not the active one.
  await select(acorns);
  await run(await label("menuUnloadTab"), {shot: "unload-tab", targets: ["Acorns"]});
  await closed();
  await until("unloaded", async () => (await tab(acorns)).discarded);

  // The note command writes the selected tab's note.
  await select(oaks);
  const editor = await run(await label("menuAddNote"), {targets: ["Oaks"]});
  await editor.waitForSelector("#note");
  assert.match(await ctx.focused(editor), /^textarea#note/);
  await editor.keyboard.type("Two hundred years old");
  await ctx.shot(editor, "note-of-selected-tab");
  await editor.keyboard.down("Control");
  await editor.keyboard.press("Enter").catch(() => {});
  await editor.keyboard.up("Control").catch(() => {});
  await closed();
  assert.equal((await tab(oaks)).note, "Two hundred years old");

  // Show note and Hide note, in the open sidebar.
  const noteShown = () =>
    inSidebar(id => document.querySelector(`#tree [data-tab-id="${id}"] .note-preview`)?.hidden === false, oaks);
  await until("the note in the sidebar", () => inSidebar(() => !!document.querySelector("#tree .note-preview")));
  assert.equal(await noteShown(), false);
  await run(await label("showNote"), {targets: ["Oaks"]});
  await closed();
  await until("note shown", noteShown);
  await windowShot("window-note-shown");
  await run(await label("hideNote"));
  await closed();
  await until("note hidden", async () => !(await noteShown()));

  // New tab below: the preview shows the one tab it goes below.
  await select(oaks, birches);
  await run(await label("menuNewTabBelow"), {shot: "new-tab-below", targets: ["Birches"]});
  await closed();
  await until("a tab below Birches", async () => {
    const tree = await call("tree.get");
    return tree[tree.findIndex(item => item.id === birches) + 1]?.url === "about:newtab";
  });

  // A note and a branch belong to one tab, so there is no command for several.
  const several = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
  await ctx.paletteLoaded(several);
  const listed = await several.$$eval("#results .label", nodes => nodes.map(node => node.textContent));
  log("commands with two selected tabs", listed);
  for (const key of ["menuAddNote", "menuEditNote", "menuCloseBranch", "menuMoveBranch", "menuSelectTab"]) {
    assert.ok(!listed.includes(await label(key)), key);
  }
  await ctx.shot(several, "commands-with-selection");
  await several.close();

  // Move branch to… includes the child tabs from the start.
  await select(oaks);
  const move = await run(await label("menuMoveBranch"), {targets: ["Oaks"]});
  await move.waitForSelector("#preview input[type=checkbox]");
  assert.equal(await move.$eval("#preview input[type=checkbox]", box => box.checked), true);
  await move.type("#search", "Orchard");
  await ctx.shot(move, "move-branch");
  await move.close();

  // Close branch, and Undo close branch brings it back.
  await run(await label("menuCloseBranch"), {shot: "close-branch", targets: ["Oaks"]});
  await closed();
  await until("branch closed", async () => !(await tab(oaks)) && !(await tab(acorns)));
  await run(await label("commandUndo"));
  await closed();
  await until("branch back", async () => (await tab(acorns))?.parentId === oaks);

  // Deselect tab, then Select visible tabs and back.
  await select(birches);
  await run(await label("menuDeselectTab"), {targets: ["Birches"]});
  await closed();
  await until("nothing selected", async () => (await selected()) === "");
  await run(await label("commandSelectVisible"), {shot: "select-visible"});
  await closed();
  const allSelected = () =>
    inSidebar(() => {
      const rows = [...document.querySelectorAll("#tree [role=treeitem]")];
      return rows.length > 3 && rows.every(row => row.getAttribute("aria-selected") === "true");
    });
  await until("all selected", allSelected);
  await windowShot("window-all-selected");
  await inSidebar(() => document.querySelector("#select-mode").click());

  // Select tab in the real toolbar popup, where the active tab is a page.
  await ctx.inFirefox(`Services.prefs.setBoolPref("extensions.openPopupWithoutUserGesture.enabled", true)`);
  await call("tab.focus", {tabId: birches});
  await setup.evaluate(id => browser.browserAction.openPopup({windowId: id}), windowId);
  await ctx.paletteLoaded(setup, {popup: true});
  const selectTab = await label("menuSelectTab");
  await setup.evaluate(text => {
    const [popup] = browser.extension.getViews({type: "popup"});
    const search = popup.document.querySelector("#search");
    search.value = `>${text}`;
    search.dispatchEvent(new popup.Event("input"));
  }, selectTab);
  // This page is in the background, where waitForFunction can miss a change.
  await until("Select tab in the popup", () =>
    setup.evaluate(
      text =>
        browser.extension.getViews({type: "popup"})[0]?.document.querySelector("#results .label")?.textContent === text,
      selectTab,
    ),
  );
  await setup.evaluate(() => {
    const [popup] = browser.extension.getViews({type: "popup"});
    return new Promise(done => popup.requestAnimationFrame(() => done()));
  });
  await setup.evaluate(() => {
    const [popup] = browser.extension.getViews({type: "popup"});
    popup.document
      .querySelector("#search")
      .dispatchEvent(new popup.KeyboardEvent("keydown", {key: "Enter", bubbles: true, cancelable: true}));
  });
  await until("Birches selected", async () => (await selected()) === birches);
  await windowShot("window-tab-selected");
  await inSidebar(() => document.querySelector("#select-mode").click());
  await ctx.refocus(setup);

  // The settings change the open sidebar.
  const tree = () =>
    inSidebar(() => {
      const list = document.querySelector("#tree");
      return {lines: list.classList.contains("tab-dividers"), density: list.dataset.density};
    });
  await run(await label("commandShowTabDividers"));
  await closed();
  await until("lines shown", async () => (await tree()).lines);
  await run(await label("commandHideTabDividers"));
  await closed();
  await until("lines hidden", async () => !(await tree()).lines);

  const chosen = page => page.$eval("#results [aria-selected=true] .label", node => node.textContent);
  const density = await run(await label("commandDensity"));
  await until("density step", () => density.evaluate(() => document.body.dataset.step === "actions"));
  assert.match(await ctx.focused(density), /^input#search/);
  assert.equal(await chosen(density), await label("optionsDensityDefault"), "it starts at the current choice");
  await ctx.shot(density, "density");
  await density.keyboard.press("Escape");
  assert.equal(await density.$eval("#search", field => field.value), await label("commandDensity"), "Esc goes back");
  await density.keyboard.press("Enter");
  await density.keyboard.press("ArrowUp");
  assert.equal(await chosen(density), await label("optionsDensityCompact"));
  await density.keyboard.press("Enter").catch(() => {});
  await closed();
  await until("compact rows", async () => (await tree()).density === "compact");
  await windowShot("window-compact");

  const position = await run(await label("commandNewTabPosition"));
  await until("position step", () => position.evaluate(() => document.body.dataset.step === "actions"));
  await position.keyboard.press("ArrowDown");
  await ctx.shot(position, "new-tab-position");
  await position.keyboard.press("Enter").catch(() => {});
  await closed();
  assert.equal(await stored("newTabPosition.v1"), "child");

  await run(await label("commandFollowMovesOn"), {shot: "follow-moves"});
  await closed();
  await until("moves followed", async () => (await stored("followMovedTabs.v1")) === true);
  const commandNames = async () => {
    const page = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
    await ctx.paletteLoaded(page);
    const deselect = await label("menuDeselectTab");
    // The commands for the selected tab are there once the palette knows the tabs.
    await until("the tab commands", () =>
      page.$$eval("#results .label", (nodes, text) => nodes.some(node => node.textContent === text), deselect),
    );
    const names = await page.$$eval("#results .label", nodes => nodes.map(node => node.textContent));
    await page.close();
    return names;
  };
  // Nothing to show for a tab in a collapsed branch, and nothing to select when the search finds nothing.
  await call("tab.note.set", {tabId: acorns, note: "In the drawer"});
  await until("the second note", () =>
    inSidebar(id => !!document.querySelector(`#tree [data-tab-id="${id}"] .note-preview`), acorns),
  );
  await select(acorns);
  const [showNote, selectVisible] = [await label("showNote"), await label("commandSelectVisible")];
  let names = await commandNames();
  assert.ok(names.includes(showNote) && names.includes(selectVisible));
  await call("tab.fold", {tabId: oaks, folded: true});
  await until("collapsed", () => inSidebar(id => !document.querySelector(`#tree [data-tab-id="${id}"]`), acorns));
  names = await commandNames();
  assert.ok(!names.includes(showNote) && names.includes(selectVisible));
  const search = text =>
    inSidebar(value => {
      const field = document.querySelector("#filter");
      field.value = value;
      field.dispatchEvent(new Event("input", {bubbles: true}));
    }, text);
  await search("no such tab");
  await until("no tabs", () => inSidebar(() => !document.querySelector("#tree [role=treeitem]")));
  assert.ok(!(await commandNames()).includes(selectVisible));
  await search("");
  await call("tab.fold", {tabId: oaks, folded: false});
  await inSidebar(() => document.querySelector("#select-mode").click());

  // Settings that was open all along, and Settings opened now, show the same.
  const opened = await ctx.openExtensionPage("options.html#tabs", {width: 900, height: 700});
  for (const settings of [setup, opened]) {
    const values = () =>
      settings.evaluate(() => {
        const [follow, place] = ["#follow-moved-tabs", "#new-tab-position"].map(id => document.querySelector(id));
        return [follow.disabled, follow.checked, place.disabled, place.value].join();
      });
    await until("the settings", async () => (await values()) === "false,true,false,child");
  }
  await ctx.shot(opened, "settings");
  await opened.close();

  // Enter after a common search runs what it names, and never closes a tab. The commands used above would go first among
  // equally good ones, so the palette starts without them.
  await setup.evaluate(() => browser.storage.local.remove("paletteCommandUsage.v1"));
  const enter = async (query, first) => {
    const page = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
    await ctx.paletteLoaded(page);
    await page.type("#search", query);
    await until(query, async () => {
      const shown = await page
        .$eval("#results [aria-selected=true] .label", node => node.textContent)
        .catch(() => null);
      return shown === first;
    });
    await ctx.shot(page, `search-${query}`);
    await page.keyboard.press("Enter").catch(() => {});
    return page;
  };
  const openTabs = async () => (await call("tree.get")).map(item => item.id);
  const polish = (await label("menuCloseTab")) !== "Close tab";
  const before = await openTabs();
  await enter(polish ? "podrz" : "child", await label("menuNewChildTab"));
  await closed();
  await until("one more tab", async () => (await openTabs()).length === before.length + 1);
  assert.deepEqual(
    (await openTabs()).filter(id => before.includes(id)),
    before,
    "every tab is still open",
  );
  const moveTo = await enter(polish ? "przenies" : "move", await label("commandMoveCurrent"));
  await until("the move step", () => moveTo.evaluate(() => document.body.dataset.step === "move"));
  assert.equal(await stored("followMovedTabs.v1"), true, "the setting is as it was");
  await moveTo.close();
  await enter(polish ? "panel" : "sidebar", await label("commandToggleSidebar"));
  await closed();
  await until("the sidebar closed", async () => !(await setup.evaluate(() => browser.sidebarAction.isOpen({}))));
}
