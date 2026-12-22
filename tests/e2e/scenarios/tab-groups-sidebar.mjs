// Tab groups as the user sees them: cards in the sidebar, their menu and keys, and the palette's commands.
export default async function (ctx) {
  const {assert} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 300, height: 720});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params = {}) => ctx.call(sidebar, method, {windowId, ...params});
  const until = async (what, check) => {
    for (let i = 0; i < 60; i++) {
      if (await check().catch(() => false)) return;
      await ctx.settle(100);
    }
    await ctx.shot(sidebar, "failed");
    ctx.log("rows", await rows());
    throw new Error(`Timed out: ${what}`);
  };
  const rows = () =>
    sidebar.$$eval("#tree [role=treeitem]", items =>
      items.map(item => `${"-".repeat(item.ariaLevel - 1)}${item.querySelector(".tab-title").textContent}`),
    );
  const shows = expected =>
    until(expected.join(" "), async () => JSON.stringify(await rows()) === JSON.stringify(expected));
  const row = title =>
    sidebar.evaluateHandle(
      name =>
        [...document.querySelectorAll("#tree [role=treeitem] > .row")].find(
          item => item.querySelector(".tab-title").textContent === name,
        ),
      title,
    );
  const menu = async (title, item) => {
    await ctx.settle(500);
    await ctx.contextMenu(sidebar, await row(title));
    await choose(item);
  };
  const choose = async label => {
    if (!label) return;
    const button = await sidebar.evaluateHandle(
      text => [...document.querySelectorAll("#tab-menu button")].find(item => item.textContent === text),
      label,
    );
    await button.click();
  };

  // The harness's first tab and this page stay out of the list.
  const ids = {};
  for (const [name, parent] of [
    ["Inbox"],
    ["Flights to Lisbon"],
    ["TAP baggage rules", "Flights to Lisbon"],
    ["Hotels in Alfama"],
    ["Release checklist"],
    ["Local-first software"],
    ["Hacker News"],
  ]) {
    ids[name] = (await call("tab.open", {url: ctx.pageUrl(name), active: false, parentId: ids[parent]})).id;
  }
  const extra = (await rows()).filter(name => !Object.hasOwn(ids, name.replace(/^-+/, "")));
  await until("titles", async () => (await rows()).includes("Hacker News"));
  const before = (await rows()).slice(0, (await rows()).indexOf("Inbox"));
  ctx.log("rows before", {before, extra});

  // Create a group from the menu, by name.
  await menu("Flights to Lisbon");
  await ctx.shot(sidebar, "tab-menu");
  await choose("Add to new group…");
  assert.match(await ctx.focused(sidebar), /input#group-name/);
  await sidebar.keyboard.type("Lisbon trip");
  await ctx.shot(sidebar, "new-group-dialog");
  await sidebar.keyboard.press("Enter");
  await shows([
    ...before,
    "Inbox",
    "Lisbon trip",
    "-Flights to Lisbon",
    "--TAP baggage rules",
    "Hotels in Alfama",
    "Release checklist",
    "Local-first software",
    "Hacker News",
  ]);
  assert.match(await ctx.text(sidebar, "#status"), /Added 2 tabs to “Lisbon trip”/);

  // Add another tab through the submenu, and make a second group.
  await menu("Hotels in Alfama", "Add to group…");
  await ctx.shot(sidebar, "choose-group");
  await choose("Lisbon trip");
  await until("three tabs", async () => (await rows()).includes("-Hotels in Alfama"));
  await menu("Local-first software", "Add to new group…");
  await sidebar.keyboard.type("Reading");
  await sidebar.keyboard.press("Enter");
  await until("second group", async () => (await rows()).includes("-Local-first software"));

  // The note opens under the name.
  await menu("Lisbon trip");
  await ctx.shot(sidebar, "group-menu");
  await choose("Add group note…");
  await sidebar.keyboard.type("Flights booked. Still need a hotel near Alfama.");
  await sidebar.click("#save-note");
  await until("the status", async () => (await ctx.text(sidebar, "#status")) === "Group note saved.");
  await sidebar.waitForSelector(".group-row .note-marker");
  await sidebar.click(".group-row .note-marker");
  await ctx.shot(sidebar, "cards-dark");

  // Collapse with a click and reopen with the keyboard; Firefox follows.
  const collapsed = () =>
    sidebar.evaluate(
      async id => (await browser.tabGroups.query({windowId: id})).map(group => group.collapsed),
      windowId,
    );
  await (await row("Reading")).click();
  await until("Firefox collapsed it", async () => (await collapsed())[1] === true);
  await until("its tab is hidden", async () => !(await rows()).includes("-Local-first software"));
  await sidebar.evaluate("rowCache.get([...groupsById.keys()][0]).entry.focus()");
  await sidebar.keyboard.press("ArrowLeft");
  await until("collapsed by key", async () => (await collapsed())[0] === true);
  await until("its tabs are hidden", async () => !(await rows()).includes("-Hotels in Alfama"));
  assert.match(await ctx.focused(sidebar), /Lisbon trip, tab group, 3 tabs/);
  await ctx.shot(sidebar, "collapsed");
  await sidebar.keyboard.press("ArrowRight");
  await until("expanded by key", async () => (await collapsed())[0] === false);

  // Move the group with the keyboard, past the tab above it.
  await until("expanded rows", async () => (await rows()).includes("-Hotels in Alfama"));
  await sidebar.keyboard.down("Alt");
  await sidebar.keyboard.down("Shift");
  await sidebar.keyboard.press("ArrowUp");
  await sidebar.keyboard.up("Shift");
  await sidebar.keyboard.up("Alt");
  await until("the group is above Inbox", async () => {
    const list = await rows();
    return list.indexOf("Lisbon trip") < list.indexOf("Inbox");
  });

  // Color, from the menu's keys.
  await menu("Lisbon trip");
  await sidebar.keyboard.press("ArrowDown");
  await sidebar.keyboard.press("ArrowDown");
  await sidebar.keyboard.press("ArrowDown");
  assert.match(await ctx.focused(sidebar), /menuitemradio/);
  await sidebar.keyboard.press("ArrowRight");
  await ctx.shot(sidebar, "color-focus");
  const color = await sidebar.evaluate(() => document.activeElement.dataset.groupColor);
  await sidebar.keyboard.press("Enter");
  await until("Firefox has the color", () =>
    sidebar.evaluate(
      async (id, name) => (await browser.tabGroups.query({windowId: id})).some(group => group.color === name),
      windowId,
      color,
    ),
  );

  await ctx.colorScheme(sidebar, "light");
  await ctx.settle(300);
  await ctx.shot(sidebar, "cards-light");
  await ctx.colorScheme(sidebar, "dark");

  // The palette acts on the active tab's group.
  await call("tab.focus", {tabId: ids["Hotels in Alfama"]});
  const palette = await ctx.openExtensionPage("contexts.html", {width: 720, height: 560});
  await palette.waitForFunction("typeof tabs !== 'undefined' && tabs.length > 0");
  // The palette's own tab is the active one here, unlike in the popup.
  await palette.evaluate(`for (const tab of tabs) tab.active = tab.title === "Hotels in Alfama"; setScope("commands")`);
  await palette.type("#search", "group");
  await ctx.settle(200);
  await ctx.shot(palette, "palette-group-commands");
  const labels = await palette.$$eval("#results .label", items => items.map(item => item.textContent));
  for (const label of ["Close group", "Ungroup", "Move group to…", "Rename group…", "Edit group note…"]) {
    assert.ok(labels.includes(label), label);
  }
  await palette.$eval("#search", input => {
    input.value = "add current tab to group";
    input.dispatchEvent(new Event("input"));
  });
  await palette.keyboard.press("Enter");
  await palette.waitForFunction(() => document.querySelectorAll("#results .label").length === 3);
  await ctx.shot(palette, "palette-choose-group");
  await palette.close();
  await ctx.refocus(sidebar);

  // Close the group and undo.
  await menu("Lisbon trip", "Close group");
  await until("closed", async () => !(await rows()).includes("Lisbon trip"));
  await call("branch.undo");
  await until("back", async () => (await rows()).includes("--TAP baggage rules"));
  assert.deepEqual(ctx.consoleErrors, []);
}
