// Always show notes (#72): Settings → General → Sidebar and the palette show every tab note under its row without
// note icons or per-tab Show/Hide note, the open sidebar follows each change, and keyboard focus stays on its row.
// Screenshots cover each density, light and dark, nested, active, and selected rows, and long and multi-line notes.
// Works with --locale pl. With --pref browser.display.document_color_use=2 it also checks a hovered note toggle in
// forced colors.
const LONG_NOTE =
  "Compare the three hosting quotes before Friday and write down which one includes backups, support hours, and a migration plan";

export default async function alwaysShowNotes(ctx) {
  const {assert, log} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const opened = {};
  for (const [title, parent] of [
    ["Reading list"],
    ["Hosting quotes", "Reading list"],
    ["Footnote", "Hosting quotes"],
    ["Mail"],
    ["Calendar"],
  ]) {
    const params = {windowId, parentId: opened[parent]?.id, url: ctx.pageUrl(title), active: false};
    opened[title] = await ctx.call(sidebar, "tab.open", params);
  }
  const until = async (label, check) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await check()) return;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${label}`);
  };
  await until("titles loaded", async () => {
    const text = await ctx.text(sidebar, "#tree");
    return Object.keys(opened).every(title => text.includes(title));
  });
  const sidebarNode = (await ctx.call(sidebar, "tree.get", {windowId})).find(tab => tab.url.includes("sidebar.html"));
  const notes = {
    [sidebarNode.id]: "This sidebar is the active tab",
    [opened["Reading list"].id]: "Weekly reading",
    [opened["Hosting quotes"].id]: LONG_NOTE,
    [opened.Footnote.id]: "Line one\nLine two\nLine three",
    [opened.Calendar.id]: "Dentist on Tuesday",
  };
  for (const [tabId, note] of Object.entries(notes)) await ctx.call(sidebar, "tab.note.set", {windowId, tabId, note});
  await until("notes rendered", async () => (await sidebar.$$eval("#tree .note-preview", n => n.length)) === 5);

  const look = () =>
    sidebar.evaluate(() => ({
      shown: [...document.querySelectorAll("#tree .note-preview")].filter(note => note.offsetParent).length,
      markers: document.querySelectorAll("#tree .note-marker").length,
    }));
  const label = key => sidebar.evaluate(`t(${JSON.stringify(key)})`);
  const rowOf = title => `#tree [data-tab-id="${title}"]`;
  const focusedTab = () => sidebar.evaluate(() => document.activeElement.closest?.("[role=treeitem]")?.dataset.tabId);

  assert.deepEqual(await look(), {shown: 0, markers: 5}, "notes stay behind their icon by default");
  await ctx.shot(sidebar, "sidebar-default-off");

  if (await sidebar.evaluate(() => matchMedia("(forced-colors: active)").matches)) {
    await sidebar.hover(`${rowOf(opened.Calendar.id)} .note-marker`);
    const hovered = await sidebar.evaluate(
      selector => {
        const color = value => {
          const probe = document.createElement("span");
          probe.style.cssText = `forced-color-adjust: none; color: ${value}`;
          document.body.append(probe);
          const computed = getComputedStyle(probe).color;
          probe.remove();
          return computed;
        };
        const marker = document.querySelector(selector);
        return {
          button: getComputedStyle(marker).backgroundColor,
          icon: getComputedStyle(marker, "::before").backgroundColor,
          highlight: color("Highlight"),
          highlightText: color("HighlightText"),
        };
      },
      `${rowOf(opened.Calendar.id)} .note-marker`,
    );
    log("forced colors hovered note toggle", hovered);
    await ctx.shot(sidebar, "forced-note-toggle-hover");
    assert.equal(hovered.button, hovered.highlight, "a hovered note toggle fills with Highlight");
    assert.equal(hovered.icon, hovered.highlightText, "its icon switches to HighlightText so it stays readable");
    await sidebar.mouse.move(5, 630);
  }

  await sidebar.focus(`${rowOf(sidebarNode.id)}`);
  const arrows = [];
  for (let i = 0; i < 2; i++) {
    await sidebar.keyboard.press("ArrowDown");
    arrows.push(await ctx.focused(sidebar));
  }
  log("arrow keys in the tree", arrows);
  assert.equal(await focusedTab(), opened["Hosting quotes"].id);

  const settings = await ctx.openExtensionPage("options.html", {width: 1000, height: 900});
  await settings.waitForSelector("#always-show-notes:not([disabled])");
  assert.equal(await settings.$eval("#always-show-notes", input => input.checked), false);
  await settings.$eval("#sidebar-settings-heading", heading => heading.scrollIntoView({block: "start"}));
  await ctx.shot(settings, "settings-off");
  await settings.focus("#show-tab-age");
  const keys = await ctx.tab(settings);
  log("Tab from Show tab ages", keys);
  assert.match(keys.at(-1), /^input#always-show-notes/);
  await settings.keyboard.press("Space");
  await settings.waitForFunction(() => document.querySelector("#always-show-notes").checked);
  assert.match(await ctx.focused(settings), /^input#always-show-notes/, "focus stays on the checkbox");
  await ctx.shot(settings, "settings-on");
  assert.deepEqual(await settings.evaluate(() => browser.storage.local.get("sidebarAlwaysShowNotes.v1")), {
    "sidebarAlwaysShowNotes.v1": true,
  });

  await until("sidebar shows every note", async () => (await look()).shown === 5);
  assert.deepEqual(await look(), {shown: 5, markers: 0}, "every note shows and no row has a note icon");
  assert.equal(await focusedTab(), opened["Hosting quotes"].id, "focus stays on its row when notes appear");
  await ctx.refocus(sidebar);
  assert.equal(await focusedTab(), opened["Hosting quotes"].id);
  const texts = await sidebar.$$eval("#tree .note-preview", previews => previews.map(note => note.textContent));
  assert.deepEqual(texts.toSorted(), Object.values(notes).toSorted());
  const geometry = await sidebar.evaluate(() =>
    [...document.querySelectorAll("#tree .note-preview")].map(note => {
      const row = note.parentElement;
      const rowBox = row.getBoundingClientRect();
      const line = row.querySelector(".tab").getBoundingClientRect();
      const icon = row.querySelector(".site-icon").getBoundingClientRect();
      const title = row.querySelector(".tab-title").getBoundingClientRect();
      const box = note.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(note);
      const style = getComputedStyle(note);
      return {
        inRow: row.classList.contains("row"),
        gap: Math.round(box.top - line.bottom),
        iconColumn: Math.round(box.left + parseFloat(style.paddingInlineStart) - icon.left),
        textIndent: Math.round(text.getClientRects()[0].left - title.left),
        withinRow:
          box.left >= rowBox.left - 0.5 && box.right <= rowBox.right + 0.5 && box.bottom <= rowBox.bottom + 0.5,
        italic: style.fontStyle === "italic",
        height: Math.round(box.height),
      };
    }),
  );
  log("note geometry", geometry);
  for (const note of geometry) {
    assert.ok(note.inRow, "the note lives inside its tab's row");
    assert.ok(note.gap >= -4 && note.gap <= 2, "the note sits right under the row's title line");
    assert.equal(note.iconColumn, 0, "the note's icon sits in the tab's site icon column");
    assert.ok(Math.abs(note.textIndent) <= 1, "the note's text lines up with the tab's title");
    assert.ok(note.withinRow, "the note never sticks out past its row");
    assert.ok(note.italic, "the note is italic");
  }
  const lineHeight = Math.min(...geometry.map(note => note.height));
  assert.ok(Math.max(...geometry.map(note => note.height)) > 2 * lineHeight, "multi-line notes keep their lines");

  for (const density of ["default", "compact", "comfortable"]) {
    await sidebar.evaluate(value => browser.storage.local.set({"sidebarDensity.v1": value}), density);
    await until(density, () =>
      sidebar.evaluate(value => document.querySelector("#tree").dataset.density === value, density),
    );
    await ctx.colorScheme(sidebar, "dark");
    await ctx.shot(sidebar, `sidebar-on-${density}-dark`);
    await ctx.colorScheme(sidebar, "light");
    await ctx.shot(sidebar, `sidebar-on-${density}-light`);
  }
  await sidebar.evaluate(() => browser.storage.local.set({"sidebarDensity.v1": "default"}));
  await ctx.colorScheme(sidebar, "dark");

  await ctx.contextMenu(sidebar, `${rowOf(opened["Hosting quotes"].id)} > .row`);
  await sidebar.waitForSelector("#tab-menu:not([hidden])");
  const menu = await sidebar.$$eval("#tab-menu > button", items => items.map(item => item.textContent));
  log("menu with notes always shown", menu);
  assert.ok(menu.includes(await label("menuEditNote")));
  assert.ok(
    !menu.includes(await label("showNote")) && !menu.includes(await label("hideNote")),
    "no per-tab toggle while notes always show",
  );
  await sidebar.keyboard.press("Escape");
  assert.equal(await focusedTab(), opened["Hosting quotes"].id, "Escape puts focus back on the row");

  await sidebar.click("#select-mode");
  await sidebar.click(`${rowOf(opened["Hosting quotes"].id)} > .row .tab`);
  await sidebar.click(`${rowOf(opened.Calendar.id)} > .row .tab`);
  await until(
    "selected",
    async () => (await sidebar.$$eval("#tree .row[data-selected=true]", rows => rows.length)) === 2,
  );
  assert.equal((await look()).shown, 5, "notes stay shown in selection mode");
  await ctx.shot(sidebar, "sidebar-on-selection-dark");
  await ctx.colorScheme(sidebar, "light");
  await ctx.shot(sidebar, "sidebar-on-selection-light");
  await ctx.colorScheme(sidebar, "dark");
  await sidebar.click("#select-mode");

  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await palette.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
  const hideAll = await label("commandHideAllNotes");
  await palette.type("#search", `>${hideAll}`);
  await ctx.settle();
  assert.ok((await ctx.text(palette, "#results")).includes(hideAll));
  await ctx.shot(palette, "palette-hide-command");
  await palette.keyboard.press("Enter");

  await until("sidebar hides every note", async () => (await look()).shown === 0);
  assert.deepEqual(await look(), {shown: 0, markers: 5}, "the note icons come back");
  await ctx.refocus(sidebar);
  await sidebar.focus('#tree [role=treeitem][tabindex="0"]');
  for (let i = 0; i < 10 && (await focusedTab()) !== opened["Hosting quotes"].id; i++) {
    await sidebar.keyboard.press("ArrowUp");
  }
  assert.equal(await focusedTab(), opened["Hosting quotes"].id);
  await ctx.shot(sidebar, "sidebar-off-again");
  await ctx.refocus(settings);
  assert.equal(await settings.$eval("#always-show-notes", input => input.checked), false, "Settings follows");

  const again = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await again.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
  const showAll = await label("commandShowAllNotes");
  await again.type("#search", `>${showAll}`);
  await ctx.settle();
  assert.ok((await ctx.text(again, "#results")).includes(showAll));
  await ctx.shot(again, "palette-show-command");
  await again.keyboard.press("Enter");
  await until("sidebar shows every note again", async () => (await look()).shown === 5);
  assert.equal(await focusedTab(), opened["Hosting quotes"].id, "focus stays on its row when notes appear");

  await ctx.refocus(settings);
  await settings.$eval("#sidebar-settings-heading", heading => heading.scrollIntoView({block: "start"}));
  for (const scheme of ["light", "dark"]) {
    await ctx.colorScheme(settings, scheme);
    await ctx.shot(settings, `settings-${scheme}`);
  }

  assert.deepEqual(ctx.consoleErrors, []);
}
