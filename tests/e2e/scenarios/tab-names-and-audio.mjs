// Tab names (#73) and sound on rows (#82). A tab is renamed from its menu with the mouse and with the keyboard,
// from the palette, and back to its page title; the name shows on its row and pinned shortcut, the page title stays
// in the tooltip and search, and the name survives parking. A tab that plays sound shows a speaker that mutes it,
// and the row follows Mute from the palette. Screenshots cover each density, light and dark. Works with --locale pl.
// With --pref browser.display.document_color_use=2 it also shows the rows in forced colors.

export default async function tabNamesAndAudio(ctx) {
  const {assert, log} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const label = (key, ...subs) => sidebar.evaluate(`t(${JSON.stringify(key)}, ${JSON.stringify(subs)})`);
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await check()) return;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const opened = {};
  for (const title of ["Inbox (3) - Mail", "Quarterly report", "Reading list"]) {
    opened[title] = await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl(title), active: false});
  }
  await ctx.call(sidebar, "tab.pin", {windowId, tabId: opened["Inbox (3) - Mail"].id, pinned: true});
  const tree = () => ctx.call(sidebar, "tree.get", {windowId, appearance: true});
  const row = id => `#tree [data-tab-id="${id}"]`;
  const rowTitle = id => sidebar.$eval(`${row(id)} > .row .tab-title`, title => title.textContent);
  const focusedTab = () => sidebar.evaluate(() => document.activeElement.closest?.("[role=treeitem]")?.dataset.tabId);
  await until("titles loaded", async () => {
    const text = await ctx.text(sidebar, "#tree");
    return Object.keys(opened).every(title => text.includes(title));
  });
  const report = opened["Quarterly report"].id;
  const mail = opened["Inbox (3) - Mail"].id;

  // Mouse: menu → Rename tab… → type → Enter.
  const renameLabel = await label("menuRenameTab");
  const chooseRename = async id => {
    await ctx.contextMenu(sidebar, `${row(id)} > .row`);
    await sidebar.waitForSelector("#tab-menu:not([hidden])");
    const items = await sidebar.$$eval("#tab-menu > button", buttons => buttons.map(button => button.textContent));
    assert.ok(items.includes(renameLabel), items.join());
    return items;
  };
  await chooseRename(report);
  const clickItem = text =>
    sidebar.evaluate(
      value =>
        [...document.querySelectorAll("#tab-menu > button")].find(button => button.textContent === value).click(),
      text,
    );
  await clickItem(renameLabel);
  await sidebar.waitForSelector("#tab-name-dialog[open]");
  assert.match(await ctx.focused(sidebar), /^input#tab-name/);
  const field = () =>
    sidebar.$eval("#tab-name", input => ({
      value: input.value,
      selected: input.selectionStart === 0 && input.selectionEnd === input.value.length,
    }));
  assert.deepEqual(await field(), {value: "Quarterly report", selected: true}, "starts from the page title, selected");
  assert.equal(await ctx.text(sidebar, "#tab-name-page"), await label("tabNamePageTitle", "Quarterly report"));
  assert.equal(await sidebar.$eval("#clear-tab-name", button => button.hidden), true, "nothing to clear yet");
  await ctx.shot(sidebar, "rename-dialog");
  await sidebar.evaluate(() => {
    const input = document.querySelector("#tab-name");
    for (const key of ["Enter", "Escape"]) {
      input.dispatchEvent(new KeyboardEvent("keydown", {key, isComposing: true, bubbles: true}));
    }
  });
  assert.equal(await sidebar.$eval("#tab-name-dialog", dialog => dialog.open), true, "IME keys do nothing");
  await sidebar.keyboard.type("Q3 numbers");
  await sidebar.keyboard.press("Enter");
  await until("renamed row", async () => (await rowTitle(report)) === "Q3 numbers");
  assert.equal(await sidebar.$eval("#tab-name-dialog", dialog => dialog.open), false);
  assert.equal(await focusedTab(), report, "focus returns to the row");
  const reportNode = (await tree()).find(tab => tab.id === report);
  assert.deepEqual(
    [reportNode.title, reportNode.pageTitle, reportNode.label],
    ["Q3 numbers", "Quarterly report", "Q3 numbers"],
  );
  const tooltip = await sidebar.$eval(`${row(report)} > .row .tab`, tab => tab.title);
  log("renamed row tooltip", tooltip);
  assert.ok(tooltip.startsWith(`Q3 numbers · ${await label("tabNamePageTitle", "Quarterly report")}`));
  assert.equal(await ctx.text(sidebar, "#status"), await label("sidebarTabNamed", "Q3 numbers"));
  await ctx.shot(sidebar, "renamed-row");

  // Keyboard: focus the pinned tab's row with arrows, open its menu, pick Rename with arrows, Tab to Save.
  await sidebar.focus(`${row(report)}`);
  const arrows = [];
  for (let i = 0; i < 10 && (await focusedTab()) !== mail; i++) {
    await sidebar.keyboard.press("ArrowUp");
    arrows.push(await ctx.focused(sidebar));
  }
  log("arrows to the pinned tab", arrows);
  assert.equal(await focusedTab(), mail);
  await chooseRename(mail);
  assert.match(await ctx.focused(sidebar), /^button/);
  for (let i = 0; i < 20 && (await ctx.focused(sidebar)) !== `button[role=menuitem] "${renameLabel}"`; i++) {
    await sidebar.keyboard.press("ArrowDown");
  }
  assert.equal(await ctx.focused(sidebar), `button[role=menuitem] "${renameLabel}"`);
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForSelector("#tab-name-dialog[open]");
  assert.match(await ctx.focused(sidebar), /^input#tab-name/);
  await sidebar.keyboard.type("Mail");
  const tabs = await ctx.tab(sidebar, {times: 3});
  log("Tab through the dialog", tabs);
  assert.match(tabs[0], /^button#cancel-tab-name/);
  assert.match(tabs[1], /^button#save-tab-name/);
  assert.match(tabs[2], /^input#tab-name/, "Tab stays inside the dialog");
  await ctx.tab(sidebar, {shift: true});
  assert.match(await ctx.focused(sidebar), /^button#save-tab-name/);
  await sidebar.keyboard.press("Enter");
  const shortcutTitle = () => sidebar.$eval("#pinned-shortcuts button .tab-title", title => title.textContent);
  await until("pinned row renamed", async () => (await rowTitle(mail)) === "Mail");
  await until("pinned shortcut renamed", async () => (await shortcutTitle()) === "Mail");
  assert.equal(await focusedTab(), mail, "focus returns to the row");
  assert.match(
    await sidebar.$eval("#pinned-shortcuts button", button => button.title),
    /^Mail · /,
    "the shortcut's tooltip keeps the page title",
  );
  await ctx.shot(sidebar, "renamed-pinned-tab");

  // Escape cancels without renaming.
  await chooseRename(mail);
  await clickItem(renameLabel);
  await sidebar.waitForSelector("#tab-name-dialog[open]");
  await sidebar.keyboard.type("Not this");
  await sidebar.keyboard.press("Escape");
  await until("dialog closed", async () => !(await sidebar.$eval("#tab-name-dialog", dialog => dialog.open)));
  assert.equal(await focusedTab(), mail, "Escape puts focus back on the row");
  assert.equal((await tree()).find(tab => tab.id === mail).label, "Mail");

  // Search finds a named tab by its page title.
  await sidebar.focus("#filter");
  await sidebar.keyboard.type("quarterly");
  await until("search", async () => (await sidebar.$$eval("#tree [role=treeitem]", items => items.length)) === 1);
  assert.equal(await rowTitle(report), "Q3 numbers");
  await ctx.shot(sidebar, "search-by-page-title");
  await sidebar.click("#clear-filter");
  await until("search cleared", async () => (await sidebar.$$eval("#tree [role=treeitem]", items => items.length)) > 3);

  // Use page title removes the name.
  await chooseRename(report);
  await clickItem(renameLabel);
  await sidebar.waitForSelector("#tab-name-dialog[open]");
  assert.equal((await field()).value, "Q3 numbers");
  assert.equal(await sidebar.$eval("#clear-tab-name", button => button.hidden), false);
  await ctx.shot(sidebar, "rename-dialog-named");
  await sidebar.click("#clear-tab-name");
  await until("page title again", async () => (await rowTitle(report)) === "Quarterly report");
  assert.equal((await tree()).find(tab => tab.id === report).label, null);
  assert.equal(await ctx.text(sidebar, "#status"), await label("sidebarTabNameCleared"));

  // Palette: #query → → Rename tab… → type → Enter.
  const openPalette = async () => {
    const page = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
    await page.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
    return page;
  };
  let palette = await openPalette();
  await palette.type("#search", "#quarterly");
  await ctx.settle();
  await palette.keyboard.press("ArrowRight");
  await palette.keyboard.type(renameLabel.replace("…", ""));
  await ctx.settle();
  assert.ok((await ctx.text(palette, "#results")).includes(renameLabel));
  await palette.keyboard.press("Enter");
  await palette.waitForFunction(() => document.body.dataset.step === "tab-name");
  assert.equal(await palette.$eval("#search", input => input.value), "Quarterly report");
  assert.match(await ctx.focused(palette), /^input#search/);
  await palette.keyboard.type("Report draft");
  await ctx.settle();
  assert.ok((await ctx.text(palette, "#preview")).includes(await label("tabNamePageTitle", "Quarterly report")));
  await ctx.shot(palette, "palette-rename-step");
  await palette.keyboard.press("Enter");
  await until("renamed from the palette", async () => (await rowTitle(report)) === "Report draft");

  // The palette finds the named tab by its page title and shows both.
  palette = await openPalette();
  await palette.type("#search", "#quarterly");
  await ctx.settle();
  assert.ok((await ctx.text(palette, "#results")).includes("Report draft"));
  assert.ok((await ctx.text(palette, "#preview")).includes(await label("tabNamePageTitle", "Quarterly report")));
  await ctx.shot(palette, "palette-named-tab");
  await palette.close();

  // A Sidebery tab imported with a custom title has a name but no known page title; saving it unchanged keeps it.
  await sidebar.evaluate(() => browser.storage.local.set({"searchIncludeSavedContexts.v1": true}));
  const imported = await ctx.call(sidebar, "context.import", {
    name: "Imported",
    containers: [],
    tabs: [
      {
        id: "a",
        parentId: null,
        title: "Custom from Sidebery",
        label: "Custom from Sidebery",
        url: ctx.pageUrl("Real page title"),
        active: true,
        pinned: false,
        folded: false,
        containerId: null,
      },
    ],
  });
  palette = await openPalette();
  await palette.type("#search", "#custom from");
  await ctx.settle();
  await palette.keyboard.press("ArrowRight");
  await palette.keyboard.type(renameLabel.replace("…", ""));
  await ctx.settle();
  await palette.keyboard.press("Enter");
  await palette.waitForFunction(() => document.body.dataset.step === "tab-name");
  assert.equal(await palette.$eval("#search", input => input.value), "Custom from Sidebery");
  const importedPreview = await ctx.text(palette, "#preview");
  log("imported tab rename preview", importedPreview);
  assert.ok(!importedPreview.includes(await label("tabNamePageTitle", "Custom from Sidebery")), "no made-up title");
  await ctx.shot(palette, "palette-rename-imported");
  // Saving unchanged closes the palette at once, before the driver has released Enter, so the close is only recorded.
  await palette.evaluate(() => {
    window.close = () => {
      document.body.dataset.closed = "true";
    };
  });
  await palette.keyboard.press("Enter");
  await palette.waitForFunction(() => document.body.dataset.closed === "true");
  await palette.close();
  const importedTab = async () => (await ctx.call(sidebar, "context.get", {contextId: imported.id})).tabs[0];
  assert.equal((await importedTab()).label, "Custom from Sidebery", "the imported name is kept");
  await ctx.refocus(sidebar);

  // A name survives parking and reopening its context.
  const contextWindow = await sidebar.evaluate(
    async url => (await browser.windows.create({url, focused: false})).id,
    ctx.pageUrl("Flight booking"),
  );
  await until("flight page loaded", async () => {
    const [flight] = await sidebar.evaluate(id => browser.tabs.query({windowId: id}), contextWindow);
    return flight.title === "Flight booking" && flight.status === "complete";
  });
  const [flight] = await ctx.call(sidebar, "tree.get", {windowId: contextWindow});
  await ctx.call(sidebar, "tab.name.set", {windowId: contextWindow, tabId: flight.id, name: "Outbound"});
  const parked = await ctx.call(sidebar, "context.park", {windowId: contextWindow, name: "Trip"});
  const {windowId: reopened} = await ctx.call(sidebar, "context.open", {contextId: parked.id});
  await ctx.refocus(sidebar);
  const [back] = await ctx.call(sidebar, "tree.get", {windowId: reopened});
  log("reopened tab", back);
  assert.deepEqual(
    [back.id, back.title, back.pageTitle, back.label],
    [flight.id, "Outbound", "Flight booking", "Outbound"],
  );

  // Sound: a tab that plays shows a speaker; clicking it mutes and unmutes.
  const radio = await ctx.openTab(ctx.pageUrl("Radio"));
  await radio.evaluate(() => {
    document.addEventListener("click", () => {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      gain.gain.value = 0.001;
      tone.connect(gain).connect(audio.destination);
      tone.start();
    });
  });
  await radio.click("h1");
  await ctx.refocus(sidebar);
  const radioNode = async () => (await tree()).find(tab => tab.url.includes("/radio"));
  await until("Firefox reports sound", async () => (await radioNode())?.audible === true);
  const radioId = (await radioNode()).id;
  const speaker = `${row(radioId)} > .row .audio-toggle`;
  const speakerState = () =>
    sidebar.$eval(speaker, button => ({muted: button.dataset.muted, title: button.title})).catch(() => null);
  await until("speaker shown", async () => (await speakerState())?.muted === "false");
  assert.deepEqual(await speakerState(), {muted: "false", title: await label("menuMuteTab")});
  assert.equal(await sidebar.$$eval("#tree .audio-toggle", buttons => buttons.length), 1, "only the playing tab");
  await ctx.shot(sidebar, "audible-row");

  await sidebar.click(speaker);
  await until("muted", async () => (await radioNode()).muted === true);
  await until("muted speaker", async () => (await speakerState())?.muted === "true");
  assert.equal((await speakerState()).title, await label("menuUnmuteTab"));
  await ctx.shot(sidebar, "muted-row");
  await sidebar.click(speaker);
  await until("unmuted", async () => (await radioNode()).muted === false);
  await until("playing speaker", async () => (await speakerState())?.muted === "false");

  // The palette's Mute uses the same operation, and the row follows it.
  palette = await openPalette();
  await palette.type("#search", "#radio");
  await ctx.settle();
  await palette.keyboard.press("ArrowRight");
  await palette.keyboard.type(await label("menuMuteTab"));
  await ctx.settle();
  await palette.keyboard.press("Enter");
  await until("muted from the palette", async () => (await speakerState())?.muted === "true");
  await ctx.refocus(sidebar);

  await ctx.call(sidebar, "tab.name.set", {windowId, tabId: report, name: "Q3 numbers"});
  const forced = await sidebar.evaluate(() => matchMedia("(forced-colors: active)").matches);
  log("forced colors", forced);
  const sizes = {};
  for (const density of ["default", "compact", "comfortable"]) {
    await sidebar.evaluate(value => browser.storage.local.set({"sidebarDensity.v1": value}), density);
    await until(density, () =>
      sidebar.evaluate(value => document.querySelector("#tree").dataset.density === value, density),
    );
    await until("speaker", async () => (await speakerState()) !== null);
    sizes[density] = await sidebar.$eval(`${speaker} .audio-icon`, icon => {
      const box = icon.getBoundingClientRect();
      const rowBox = icon.closest(".row").getBoundingClientRect();
      return {width: box.width, height: box.height, inRow: box.top >= rowBox.top && box.bottom <= rowBox.bottom};
    });
    for (const scheme of forced ? ["forced"] : ["dark", "light"]) {
      if (!forced) await ctx.colorScheme(sidebar, scheme);
      await ctx.shot(sidebar, `rows-${density}-${scheme}`);
    }
  }
  log("speaker sizes", sizes);
  assert.deepEqual(
    Object.values(sizes).map(size => size.width),
    [14, 13, 16],
  );
  assert.ok(Object.values(sizes).every(size => size.inRow));
  await sidebar.evaluate(() => browser.storage.local.set({"sidebarDensity.v1": "default"}));

  assert.deepEqual(ctx.consoleErrors, []);
}
