// Always show notes keeps long notes to three lines (#91). A "more" control under a longer note expands it and "less"
// shortens it, by mouse, by the row's menu from the keyboard, and from the palette. A click on the note still switches to
// its tab. The control is there only when lines are hidden, also after the sidebar's width, the density, or the text size
// changes. With the setting off, a note opened by hand shows in full. The palette part uses the real sidebar panel.
// Works with --locale pl, and with --pref browser.display.document_color_use=2 for forced colors.
import {writeFileSync} from "node:fs";
import {join} from "node:path";

const LONG =
  "Compare the three quotes in https://example.com/quotes before Friday and write down which one includes backups, support hours, a migration plan, and a price that stays the same after the first year. Ask Ana about the invoice.";
const LINES = Array.from({length: 8}, (_, line) => `Step ${line + 1}`).join("\n");
const THREE = "One\nTwo\nThree\n\n  \n";
const WRAPS = "This one fits a wide sidebar, and it has more than three lines in one that is only 200 pixels wide";

export default async function longNotes(ctx) {
  const {assert, log} = ctx;
  const until = async (what, done) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await done()) return;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params = {}) => ctx.call(sidebar, method, {windowId, ...params});
  const label = key => sidebar.evaluate(`t(${JSON.stringify(key)})`);
  const stored = values => sidebar.evaluate(update => browser.storage.local.set(update), values);

  const ids = {};
  for (const [title, parent, note] of [
    ["Hosting", undefined, LONG],
    ["Checklist", "Hosting", LINES],
    ["Three lines", "Checklist", THREE],
    ["Wraps when narrow", undefined, WRAPS],
    ["Plain", undefined, ""],
    ["Grouped", undefined, ""],
  ]) {
    const {id} = await call("tab.open", {url: ctx.pageUrl(title), active: false, parentId: ids[parent]});
    ids[title] = id;
    if (note) await call("tab.note.set", {tabId: id, note});
  }
  const group = await call("group.create", {tabIds: [ids.Grouped], title: "Invoices", color: "purple"});
  await call("group.note.set", {groupId: group.id, note: LINES});

  // Each note's lines on screen, how many it has, and the text of its visible control.
  const read = () => {
    const shown = {};
    for (const note of document.querySelectorAll("#tree .note-preview")) {
      if (!note.checkVisibility()) continue;
      const text = note.querySelector(".note-text");
      const button = note.querySelector(".note-more");
      const range = document.createRange();
      range.selectNodeContents(text);
      const bottom = text.getBoundingClientRect().bottom;
      const tops = [...range.getClientRects()].map(rect => Math.round(rect.top)).sort((a, b) => a - b);
      const lines = tops.filter((top, index) => index === 0 || top > tops[index - 1] + 3);
      const title = note.closest(".row").querySelector(".tab-title").textContent;
      shown[title] = {
        visible: lines.filter(top => top < bottom - 3).length,
        lines: lines.length,
        control: button?.checkVisibility() ? button.textContent : null,
      };
    }
    return shown;
  };
  const notes = (page = sidebar) => page.evaluate(read);
  const [more, less] = [await label("noteMore"), await label("noteLess")];
  const consistent = shown =>
    Object.values(shown).every(({visible, lines, control}) =>
      control === less ? visible === lines && lines > 3 : visible === Math.min(3, lines) && !!control === lines > 3,
    );
  const row = title => `#tree [data-tab-id="${ids[title]}"] > .row`;
  const button = title => `${row(title)} .note-more`;
  const active = async () => (await call("tree.get")).find(tab => tab.active)?.id;
  const focused = page => page.evaluate(() => document.activeElement.closest?.("[role=treeitem]")?.dataset.tabId);

  // With the setting off, a note opened by hand shows in full.
  await until("note icon", () => sidebar.$(`${row("Hosting")} .note-marker`));
  // The rows are built again while the pages load, and a click needs one that stays.
  await until(
    "every page's title",
    async () => (await call("tree.get")).filter(tab => ids[tab.title]).length === Object.keys(ids).length,
  );
  await sidebar.evaluate(
    () =>
      new Promise(done => {
        const rest = () => setTimeout(() => (observer.disconnect(), done()), 500);
        let timer = rest();
        const observer = new MutationObserver(() => {
          clearTimeout(timer);
          timer = rest();
        });
        observer.observe(document.querySelector("#tree"), {childList: true, subtree: true});
      }),
  );
  await sidebar.click(`${row("Hosting")} .note-marker`);
  await until("one note", async () => Object.keys(await notes()).length === 1);
  const byHand = (await notes()).Hosting;
  assert.ok(byHand.lines > 3 && byHand.visible === byHand.lines && !byHand.control, JSON.stringify(byHand));
  await ctx.shot(sidebar, "setting-off");

  await stored({"sidebarAlwaysShowNotes.v1": true});
  await until("every note", async () => Object.keys(await notes()).length === 5);
  const start = await notes();
  log("notes at 360 px", start);
  assert.ok(consistent(start));
  assert.deepEqual(
    Object.entries(start).filter(([, note]) => note.control),
    ["Hosting", "Checklist", "Invoices"].map(title => [title, {...start[title], control: more, visible: 3}]),
  );
  await ctx.shot(sidebar, "short-dark");
  await ctx.colorScheme(sidebar, "light");
  await ctx.shot(sidebar, "short-light");
  await ctx.colorScheme(sidebar, "dark");

  // The mouse.
  const before = await active();
  await sidebar.click(button("Hosting"));
  assert.deepEqual((await notes()).Hosting, {visible: start.Hosting.lines, lines: start.Hosting.lines, control: less});
  assert.deepEqual((await notes()).Checklist, start.Checklist, "the other notes stay short");
  await sidebar.click("#tree .group-row .note-more");
  assert.equal((await notes()).Invoices.control, less, "a group's note expands, and the group stays open");
  assert.ok(await sidebar.$eval(row("Grouped"), element => element.checkVisibility()));
  await ctx.shot(sidebar, "expanded-dark");
  await ctx.colorScheme(sidebar, "light");
  await ctx.shot(sidebar, "expanded-light");
  await ctx.colorScheme(sidebar, "dark");
  await sidebar.click(button("Hosting"));
  await sidebar.click("#tree .group-row .note-more");
  assert.deepEqual(await notes(), start);
  assert.equal(await active(), before, "the control does not switch tabs");
  assert.equal(
    (await call("tree.get")).find(tab => tab.id === ids["Three lines"]).note,
    THREE,
    "the note is unchanged",
  );

  // The second click of a double click lands on what moved to the control's place. It does nothing.
  const tabCount = (await call("tree.get")).length;
  const invoices = "#tree .group-row .note-more";
  for (const control of [button("Hosting"), button("Checklist"), invoices]) {
    for (const text of [less, more]) {
      await sidebar.$eval(control, element => element.scrollIntoView({block: "nearest"}));
      const place = await sidebar.$eval(control, element => {
        const {left, top, width, height} = element.getBoundingClientRect();
        return [left + width / 2, top + height / 2];
      });
      await sidebar.mouse.click(...place, {count: 2});
      // Longer than a double click, so that the next one starts counting again.
      await ctx.settle(700);
      assert.equal(await sidebar.$eval(control, element => element.textContent), text, control);
      assert.equal(await active(), before, `a double click for "${text}" does not switch tabs`);
      assert.ok(await sidebar.$eval(row("Grouped"), element => element.checkVisibility()), "or collapse a group");
      assert.equal((await call("tree.get")).length, tabCount, "or open a tab");
    }
  }
  assert.deepEqual(await notes(), start);
  await sidebar.click("#tree .group-row .tab");
  await until("a click right after it works", async () => !(await sidebar.$(row("Grouped"))));
  await sidebar.click("#tree .group-row .tab");
  await until("the group is open again", () => sidebar.$(row("Grouped")));

  // The keyboard: the row's menu. A page gets no contextmenu event for a synthetic Shift+F10.
  await sidebar.click("#filter");
  await sidebar.keyboard.press("ArrowDown");
  await sidebar.keyboard.press("Home");
  for (let step = 0; step < 10 && (await focused(sidebar)) !== ids.Checklist; step++) {
    await sidebar.keyboard.press("ArrowDown");
  }
  assert.equal(await focused(sidebar), ids.Checklist);
  for (const [item, control] of [
    [await label("showFullNote"), less],
    [await label("showLessOfNote"), more],
  ]) {
    await ctx.contextMenu(sidebar, row("Checklist"));
    await sidebar.waitForSelector("#tab-menu:not([hidden])");
    for (let step = 0; step < 40 && !(await ctx.focused(sidebar)).includes(item); step++) {
      await sidebar.keyboard.press("ArrowDown");
    }
    assert.ok((await ctx.focused(sidebar)).includes(item), item);
    await ctx.shot(sidebar, `menu-${control === less ? "more" : "less"}`);
    await sidebar.keyboard.press("Enter");
    await until(item, async () => (await notes()).Checklist.control === control);
    assert.equal(await focused(sidebar), ids.Checklist, "the focus stays on the row");
  }
  await ctx.contextMenu(sidebar, row("Three lines"));
  const menu = await sidebar.$$eval("#tab-menu > button", items => items.map(item => item.textContent));
  assert.ok(!menu.includes(await label("showFullNote")), "no menu item when nothing is hidden");
  await sidebar.keyboard.press("Escape");

  // A search shows a long note that it matches in full.
  await sidebar.click("#filter");
  await sidebar.type("#filter", "step 7");
  await until("search", async () => (await notes()).Checklist?.control === less);
  await ctx.shot(sidebar, "search");
  await sidebar.$eval("#filter", field => {
    field.value = "";
    field.dispatchEvent(new Event("input"));
  });
  await until("search cleared", async () => (await notes()).Checklist.control === more);

  // Selected rows, and a branch that opens again.
  await sidebar.click("#select-mode");
  await sidebar.click(`${row("Hosting")} .tab`);
  await sidebar.click(button("Hosting"));
  assert.equal((await notes()).Hosting.control, less);
  assert.equal(await sidebar.$$eval("#tree [data-selected=true]", rows => rows.length), 1, "still only one selected");
  if (await sidebar.evaluate(() => matchMedia("(forced-colors: active)").matches)) {
    // In the headless dark theme HighlightText is the color of the text around it, so only the light one can show this.
    await ctx.colorScheme(sidebar, "light");
    const [link, control, title] = await sidebar.$eval(row("Hosting"), element =>
      [".note-link", ".note-more", ".tab-title"].map(part => getComputedStyle(element.querySelector(part)).color),
    );
    assert.deepEqual([link, control], [title, title], "the link and the control are as readable as the title");
    await ctx.shot(sidebar, "selected-forced-colors");
    await ctx.colorScheme(sidebar, "dark");
  }
  await ctx.shot(sidebar, "selected");
  await sidebar.click(button("Hosting"));
  await sidebar.click("#select-mode");
  await call("tab.fold", {tabId: ids.Hosting, folded: true});
  await until("folded", async () => !(await notes()).Checklist);
  await call("tab.fold", {tabId: ids.Hosting, folded: false});
  await until("unfolded", async () => (await notes()).Checklist);
  assert.deepEqual(await notes(), start);

  // Larger text and other densities.
  for (const density of ["compact", "comfortable", "default"]) {
    await stored({"sidebarDensity.v1": density});
    await until(density, () => sidebar.$eval("#tree", (tree, value) => tree.dataset.density === value, density));
    await until(`controls in ${density}`, async () => consistent(await notes()));
    if (density !== "default") await ctx.shot(sidebar, density);
  }
  await stored({"sidebarFoldButton.v1": "count"});
  await ctx.settle(200);
  await ctx.shot(sidebar, "count-buttons");
  await stored({"sidebarFoldButton.v1": "icon"});

  // 200 px, also with 200% text: every control stays inside the sidebar.
  const narrow = await ctx.openExtensionPage("sidebar.html", {width: 200, height: 700});
  await until("narrow notes", async () => Object.keys(await notes(narrow)).length === 5);
  const tabId = await narrow.evaluate(async () => (await browser.tabs.getCurrent()).id);
  for (const zoom of [1, 2]) {
    await ctx.inFirefox(`{
      const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      ExtensionParent.apiManager.global.tabTracker.getTab(${tabId}).linkedBrowser.browsingContext.textZoom = ${zoom};
    }`);
    await until(`controls at ${zoom * 100}%`, async () => {
      const shown = await notes(narrow);
      return shown["Wraps when narrow"].control === more && consistent(shown);
    });
    log(`notes at 200 px, ${zoom * 100}% text`, await notes(narrow));
    await narrow.click(button("Wraps when narrow"));
    await until("expanded", async () => (await notes(narrow))["Wraps when narrow"].control === less);
    assert.ok(consistent(await notes(narrow)));
    await ctx.shot(narrow, `narrow-${zoom * 100}`);
    await narrow.click(button("Wraps when narrow"));
    assert.ok(await narrow.$eval("main", main => main.scrollWidth <= main.clientWidth), "nothing scrolls sideways");
  }
  await narrow.close();
  await ctx.refocus(sidebar);

  // Shortening a note that is taller than the sidebar keeps its row in view.
  await call("tab.note.set", {tabId: ids.Checklist, note: Array(80).fill("Line").join("\n")});
  await until("80 lines", async () => (await notes()).Checklist.lines === 80);
  await sidebar.click(button("Checklist"));
  await sidebar.$eval(button("Checklist"), element => element.scrollIntoView({block: "end"}));
  await sidebar.click(button("Checklist"));
  const place = await sidebar.$eval(row("Checklist"), element => {
    const main = document.querySelector("main").getBoundingClientRect();
    const {top, bottom} = element.getBoundingClientRect();
    return {top: top - main.top, below: main.bottom - bottom};
  });
  log("the shortened row", place);
  assert.ok(place.top >= -1 && place.below >= -1, "the whole row is in view");
  await call("tab.note.set", {tabId: ids.Checklist, note: LINES});

  // The palette, next to the real sidebar panel, which Firefox opens only from a click.
  await sidebar.evaluate(() =>
    document.addEventListener("click", () => browser.sidebarAction.open(), {once: true, capture: true}),
  );
  await sidebar.click("#filter");
  const panel = (fn, ...args) =>
    sidebar.evaluate(
      (source, values) => {
        const [view] = browser.extension.getViews({type: "sidebar"});
        return view ? new view.Function("args", `return (${source})(...args)`)(values) : undefined;
      },
      fn.toString(),
      args,
    );
  await until("the panel", async () => Object.keys((await panel(read)) ?? {}).length === 5);
  log("the real panel", await panel(read));
  assert.ok(consistent(await panel(read)));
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
  const run = async (key, shot) => {
    const name = await label(key);
    const page = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
    await ctx.paletteLoaded(page);
    await page.type("#search", name);
    await until(name, () =>
      page.$eval("#results", (list, text) => list.querySelector(".label")?.textContent === text, name),
    );
    if (shot) await ctx.shot(page, shot);
    // Running a command closes the page, which can reject the key press that ran it.
    await page.keyboard.press("Enter").catch(() => {});
    await until("the palette to close", () =>
      sidebar.evaluate(async () => {
        const url = browser.runtime.getURL("contexts.html");
        return !(await browser.tabs.query({})).some(tab => tab.url.startsWith(url));
      }),
    );
  };
  const inPanel = title => panel(read).then(shown => shown[title].control);
  await panel(
    selector => {
      document.querySelector("#select-mode").click();
      document.querySelector(selector).click();
    },
    `${row("Checklist")} .tab`,
  );
  await run("showFullNote", "palette-command");
  await until("the note in full", async () => (await inPanel("Checklist")) === less);
  await windowShot("window-panel");
  await run("showLessOfNote");
  await until("the note short", async () => (await inPanel("Checklist")) === more);
  await panel(
    selector => {
      document.querySelector("#select-mode").click();
      document.querySelector("#select-mode").click();
      document.querySelector(selector).click();
    },
    `${row("Grouped")} .tab`,
  );
  await run("commandShowFullGroupNote", "palette-group-command");
  await until("the group's note in full", async () => (await inPanel("Invoices")) === less);
  await run("commandShowLessOfGroupNote");
  await until("the group's note short", async () => (await inPanel("Invoices")) === more);

  // Dragging the edge of the panel changes which notes fit.
  await panel(() => document.querySelector("#select-mode").click());
  for (const [width, control] of [
    [200, more],
    [480, null],
  ]) {
    await ctx.inFirefox(`{
      const box = Services.wm.getMostRecentWindow("navigator:browser").document.getElementById("sidebar-box");
      box.style.minWidth = box.style.maxWidth = box.style.width = "${width}px";
    }`);
    await until(`the panel at ${width} px`, async () => (await inPanel("Wraps when narrow")) === control);
    assert.ok(consistent(await panel(read)));
    await windowShot(`window-panel-${width}`);
  }

  // A click on the text of a note switches to its tab, as before.
  await ctx.refocus(sidebar);
  await sidebar.click(`${row("Hosting")} .note-text`);
  await until("the note's tab", async () => (await active()) === ids.Hosting);
}
