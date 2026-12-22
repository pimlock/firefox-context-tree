// Sidebar tab menu: sections, separators, keyboard, a short window, and New tab below, Reload, Mute, and
// Reopen closed tab, with the same commands in the palette (#50).
const SEPARATOR = "---";

export default async function tabMenuSections(ctx) {
  const {assert} = ctx;
  let sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  // A tab's title is briefly its URL while it loads, so tabs are found by the IDs tab.open returns.
  const opened = {};
  for (const [title, parent] of [
    ["Branch root"],
    ["Branch child", "Branch root"],
    ["Second child", "Branch root"],
    ["Plain tab"],
  ]) {
    const params = {windowId, parentId: opened[parent]?.id, url: ctx.pageUrl(title), active: false};
    opened[title] = await ctx.call(sidebar, "tab.open", params);
  }
  const titles = new Map(Object.entries(opened).map(([title, {id}]) => [id, title]));

  const until = async (label, check) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${label}`);
  };
  const native = () => sidebar.evaluate(id => browser.tabs.query({windowId: id}), windowId);
  const nativeTab = async title => (await native()).find(tab => tab.id === opened[title].tabId);
  const tree = () => ctx.call(sidebar, "tree.get", {windowId, appearance: true});
  const childrenOf = async parent =>
    (await tree())
      .filter(tab => tab.parentId === (opened[parent]?.id ?? null))
      .map(tab => titles.get(tab.id) ?? tab.title);
  await until("pages loaded", async () => {
    const tabs = await native();
    return Object.entries(opened).every(([title, {tabId}]) =>
      tabs.some(tab => tab.id === tabId && tab.title === title && tab.status === "complete"),
    );
  });
  await ctx.call(sidebar, "tab.note.set", {windowId, tabId: opened["Branch root"].id, note: "Compare prices"});

  // Waits until the sidebar shows the current tree, so a refresh cannot move the row under the pointer.
  const current = () =>
    until("the sidebar shows the current tree", async () => {
      const {fields, shown} = await sidebar.evaluate(
        "(() => { const fields = [...rowFields, 'active', 'muted']; return {fields, shown: lastTree.map(tab => fields.map(field => tab[field]))}; })()",
      );
      return JSON.stringify(shown) === JSON.stringify((await tree()).map(tab => fields.map(field => tab[field])));
    });
  // Any scroll event closes the menu, so scroll first. Firefox sends pending scroll events before animation frames.
  const rightClick = async selector => {
    await sidebar.waitForSelector(selector);
    await current();
    await sidebar.$eval(selector, async element => {
      const frame = () => new Promise(done => requestAnimationFrame(done));
      const top = () => element.getBoundingClientRect().top;
      await frame();
      const before = top();
      const scrolled = new Promise(done => document.addEventListener("scroll", done, {capture: true, once: true}));
      element.scrollIntoView({block: "center", behavior: "instant"});
      if (top() !== before) await scrolled;
      await frame();
      await frame();
    });
    await ctx.contextMenu(sidebar, selector);
    await sidebar.waitForSelector("#tab-menu:not([hidden])");
  };
  const openMenu = async title => {
    await rightClick(`#tree [data-tab-id="${opened[title].id}"] > .row`);
    return sidebar.$$eval(
      "#tab-menu > *",
      (items, separator) => items.map(item => (item.matches("hr") ? separator : item.textContent)),
      SEPARATOR,
    );
  };
  const focusedRow = async () =>
    titles.get(await sidebar.evaluate(() => document.activeElement.closest("[role=treeitem]")?.dataset.tabId));
  const choose = async label => {
    for (let i = 0; i < 25 && !(await ctx.focused(sidebar)).includes(`"${label}"`); i++)
      await sidebar.keyboard.press("ArrowDown");
    assert.equal(await ctx.focused(sidebar), `button[role=menuitem] "${label}"`);
    await sidebar.keyboard.press("Enter");
  };
  const status = () => ctx.text(sidebar, "#status");
  const said = text => until(text, async () => (await status()) === text);

  // Sections, separators, and keyboard.
  const labels = await openMenu("Branch root");
  ctx.log("menu", labels);
  assert.deepEqual(labels.join("|").split(`|${SEPARATOR}|`), [
    "New tab below|New child tab|New tab in container…",
    "Reload tab|Mute tab|Pin tab|Unload tab|Duplicate tab|Reopen in container…",
    "Rename tab…|Edit note…|Show note",
    "Add to new group…",
    "Move tab to…|Move branch to…|Copy URL|Copy as Markdown|Select tab",
    "Close tab|Close branch|Reopen closed tab",
  ]);
  await ctx.shot(sidebar, "menu-dark");
  await ctx.colorScheme(sidebar, "light");
  await ctx.shot(sidebar, "menu-light");
  const items = labels.filter(label => label !== SEPARATOR);
  const trail = [await ctx.focused(sidebar)];
  for (let i = 0; i < items.length; i++) {
    await sidebar.keyboard.press("ArrowDown");
    trail.push(await ctx.focused(sidebar));
  }
  ctx.log("ArrowDown", trail);
  assert.deepEqual(
    trail,
    [...items, items[0]].map(label => `button[role=menuitem] "${label}"`),
  );
  await sidebar.keyboard.press("End");
  assert.match(await ctx.focused(sidebar), /"Reopen closed tab"/);
  await sidebar.keyboard.press("Home");
  assert.match(await ctx.focused(sidebar), /"New tab below"/);
  await sidebar.keyboard.press("Escape");
  assert.match(await ctx.focused(sidebar), /^li\[role=treeitem\] "Branch root/);
  assert.equal(await focusedRow(), "Branch root");

  // New tab below: a sibling after the whole branch, a sibling of a child, and after the pinned tabs.
  const before = (await tree()).length;
  await openMenu("Branch root");
  await choose("New tab below");
  await until("new sibling", async () => (await tree()).length === before + 1);
  await ctx.refocus(sidebar);
  const roots = await childrenOf(null);
  ctx.log("roots after New tab below", roots);
  assert.equal(roots[roots.indexOf("Branch root") + 2], "Plain tab");
  assert.deepEqual(await childrenOf("Branch root"), ["Branch child", "Second child"]);
  await openMenu("Branch child");
  await choose("New tab below");
  await until("new child", async () => (await childrenOf("Branch root")).length === 3);
  await ctx.refocus(sidebar);
  const children = await childrenOf("Branch root");
  assert.deepEqual([children[0], children[2]], ["Branch child", "Second child"]);
  await current();
  await ctx.shot(sidebar, "new-tabs");
  const known = new Set((await tree()).map(tab => tab.id));
  await sidebar.evaluate(async id => browser.tabs.update(id, {pinned: true}), (await nativeTab("Plain tab")).id);
  await until("pinned", async () => (await native())[0].pinned);
  await rightClick("#pinned-shortcuts button");
  await choose("New tab below");
  await until("new tab after the pinned one", async () => (await tree()).length === before + 3);
  await ctx.refocus(sidebar);
  const afterPinned = (await tree())[1];
  assert.deepEqual([known.has(afterPinned.id), afterPinned.pinned, afterPinned.parentId], [false, false, null]);

  // New child tab: a child at the end of the clicked tab's branch.
  await openMenu("Branch root");
  await choose("New child tab");
  await until("new child tab", async () => (await childrenOf("Branch root")).length === 4);
  await ctx.refocus(sidebar);
  const branchChildren = await childrenOf("Branch root");
  assert.deepEqual([branchChildren[0], branchChildren[2]], ["Branch child", "Second child"]);

  // Reload: a loaded tab, then an unloaded one, which loads in the background.
  await sidebar.evaluate(() => {
    window.loads = [];
    browser.tabs.onUpdated.addListener((id, change) => {
      if (change.status === "complete") window.loads.push(id);
    });
  });
  const reload = async title => {
    await openMenu(title);
    await sidebar.evaluate(() => {
      window.loads = [];
    });
    await choose("Reload tab");
    await said("Reloaded 1 tab.");
    await until(`${title} loaded`, async () => {
      const loaded = await sidebar.evaluate(id => window.loads.includes(id), opened[title].tabId);
      const tab = await nativeTab(title);
      return loaded && !tab.discarded && tab.status === "complete" && tab.title === title;
    });
  };
  const unload = async title => {
    await sidebar.evaluate(id => browser.tabs.discard(id), opened[title].tabId);
    await until(`${title} unloaded`, async () => (await nativeTab(title)).discarded);
  };
  await reload("Branch child");
  assert.equal(await focusedRow(), "Branch child");
  await unload("Second child");
  await reload("Second child");
  assert.equal((await nativeTab("Second child")).active, false);

  // Mute: an unloaded tab stays muted after it loads, and the clicked tab decides for a mixed selection.
  const muted = async () => {
    const states = {};
    for (const title of ["Branch child", "Second child"]) states[title] = (await nativeTab(title)).mutedInfo.muted;
    return states;
  };
  await unload("Second child");
  await openMenu("Second child");
  await choose("Mute tab");
  await said("Muted 1 tab.");
  assert.deepEqual(await muted(), {"Branch child": false, "Second child": true});
  assert.equal((await nativeTab("Second child")).discarded, true, "muting does not load the tab");
  await reload("Second child");
  assert.equal((await nativeTab("Second child")).mutedInfo.muted, true);
  for (const title of ["Branch child", "Second child"]) {
    await openMenu(title);
    await choose("Select tab");
  }
  assert.ok((await openMenu("Branch child")).includes("Mute selected tabs"));
  await sidebar.keyboard.press("Escape");
  assert.ok((await openMenu("Second child")).includes("Unmute selected tabs"));
  await ctx.shot(sidebar, "mixed-selection");
  await choose("Unmute selected tabs");
  await said("Unmuted 1 tab.");
  assert.deepEqual(await muted(), {"Branch child": false, "Second child": false});
  await openMenu("Branch child");
  await choose("Mute selected tabs");
  await said("Muted 2 tabs.");
  assert.deepEqual(await muted(), {"Branch child": true, "Second child": true});
  // A change made outside the extension reaches the menu.
  await sidebar.evaluate(async id => browser.tabs.update(id, {muted: false}), (await nativeTab("Branch child")).id);
  assert.ok((await openMenu("Branch child")).includes("Mute selected tabs"));
  await sidebar.keyboard.press("Escape");
  await sidebar.click("#select-mode");

  // Reopen closed tab: this window's latest tab, even when another window's tab and a window closed later.
  await openMenu("Second child");
  await choose("Close tab");
  await until("closed", async () => !(await nativeTab("Second child")));
  const openWindow = async (...names) => {
    const urls = names.map(name => ctx.pageUrl(name));
    const id = await sidebar.evaluate(async url => (await browser.windows.create({url})).id, urls);
    const tabs = () => sidebar.evaluate(target => browser.tabs.query({windowId: target}), id);
    await until(`${names} loaded`, async () => {
      const list = await tabs();
      return urls.every(url => list.some(tab => tab.url === url && tab.status === "complete"));
    });
    return {id, tabs};
  };
  const recentlyClosed = () =>
    sidebar.evaluate(async () =>
      (await browser.sessions.getRecentlyClosed()).map(({tab}) => (tab ? tab.url : "window")),
    );
  const closedAs = expected =>
    until(
      `recently closed: ${expected}`,
      async () => JSON.stringify(await recentlyClosed()) === JSON.stringify(expected),
    );
  const [secondUrl, otherUrl] = ["Second child", "Other closed"].map(title => ctx.pageUrl(title));
  await closedAs([secondUrl]);
  const {id: otherId, tabs: otherTabs} = await openWindow("Other stays", "Other closed");
  const otherTab = (await otherTabs()).find(tab => tab.url === otherUrl);
  await sidebar.evaluate(id => browser.tabs.remove(id), otherTab.id);
  await closedAs([otherUrl, secondUrl]);
  const {id: lastId} = await openWindow("Closed window");
  await sidebar.evaluate(id => browser.windows.remove(id), lastId);
  await closedAs(["window", otherUrl, secondUrl]);
  await ctx.refocus(sidebar);
  await openMenu("Branch child");
  await choose("Reopen closed tab");
  await until("reopened", async () => (await native()).some(tab => tab.url === secondUrl));
  await until("back in its branch", async () => (await childrenOf("Branch root")).includes("Second child"));
  assert.equal((await otherTabs()).length, 1);
  await ctx.refocus(sidebar);
  await openMenu("Branch child");
  await choose("Reopen closed tab");
  await said("No closed tab to reopen in this window.");
  await ctx.shot(sidebar, "nothing-to-reopen");
  const windows = await sidebar.evaluate(async () => (await browser.windows.getAll()).length);
  assert.equal(windows, 2, "the closed window stays closed");
  await sidebar.evaluate(id => browser.windows.remove(id), otherId);

  // A sidebar shorter than the menu: every item can still be reached.
  sidebar = await ctx.openExtensionPage("sidebar.html", {width: 260, height: 300});
  await sidebar.waitForFunction(() => innerWidth === 260 && innerHeight === 300);
  await openMenu("Branch root");
  const fits = () =>
    sidebar.evaluate(() => {
      const element = document.querySelector("#tab-menu");
      const menu = element.getBoundingClientRect();
      const item = document.activeElement.getBoundingClientRect();
      return {
        labels: element.scrollWidth <= element.clientWidth,
        menu: menu.top >= 0 && menu.bottom <= innerHeight && menu.left >= 0 && menu.right <= innerWidth,
        item: item.top >= menu.top && item.bottom <= menu.bottom,
      };
    });
  assert.deepEqual(await fits(), {labels: true, menu: true, item: true});
  await ctx.shot(sidebar, "short-window-top");
  await sidebar.keyboard.press("End");
  assert.match(await ctx.focused(sidebar), /"Reopen closed tab"/);
  assert.deepEqual(await fits(), {labels: true, menu: true, item: true});
  await ctx.shot(sidebar, "short-window-end");
  await sidebar.keyboard.press("Escape");

  // The palette runs the same commands on the active tab, which is the palette's own tab here.
  const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 900, height: 600});
  await palette.waitForFunction(() => document.querySelector("#results [role=option]"));
  await palette.evaluate(() => {
    window.close = () => {};
  });
  const run = async label => {
    await palette.$eval("#search", input => {
      input.value = "";
      input.dispatchEvent(new Event("input"));
    });
    await palette.type("#search", label);
    assert.equal((await ctx.text(palette, "#results [aria-selected=true] .label")).trim(), label);
    // The palette ignores Enter until the previous command has finished.
    await until("the palette is idle", () => palette.evaluate("!busy"));
    await palette.keyboard.press("Enter");
  };
  const own = () => palette.evaluate(() => browser.tabs.getCurrent());
  await run("Mute tab");
  await until("muted from the palette", async () => (await own()).mutedInfo.muted);
  await ctx.shot(palette, "palette-mute");
  // The palette lists only the mute command that applies to the tab as it was when the palette opened. It closes
  // after a command, so load the tabs again the way opening it again would.
  await palette.evaluate(() => window.loadTabs());
  await run("Unmute tab");
  await until("unmuted from the palette", async () => !(await own()).mutedInfo.muted);
  await run("Reopen closed tab");
  await until("palette message", async () => /No closed tab to reopen/.test(await ctx.text(palette, "#status")));
  await ctx.shot(palette, "palette-nothing-to-reopen");
  const index = (await own()).index;
  const count = (await native()).length;
  await run("New tab below");
  await until("new tab from the palette", async () => {
    const tabs = await native();
    return tabs.length === count + 1 && tabs[index + 1].active;
  });
  assert.deepEqual(ctx.consoleErrors, []);
}
