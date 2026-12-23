// A tab created unloaded has an opening time from then on and no last viewed time until it is viewed (#90), in the
// sidebar, the palette and Your tabs. Unloaded tabs that come back, with their window, a restored session or a parked
// context, keep their times, and stay without an opening time when it is unknown.
export default async function unloadedTabTimes(ctx) {
  const {assert} = ctx;
  const failures = [];
  const check = (label, actual, expected) => {
    ctx.log(label, actual);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      failures.push(`${label}: ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    }
  };
  const until = async (label, read) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const value = await read();
      if (value) return value;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${label}`);
  };
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 420, height: 500});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const create = (id, title, options) =>
    sidebar.evaluate(async details => (await browser.tabs.create(details)).id, {
      windowId: id,
      url: ctx.pageUrl(title),
      active: false,
      ...options,
    });
  const lazy = title => ({discarded: true, title});
  const nodes = async id =>
    (await ctx.call(sidebar, "tree.get", {windowId: id, appearance: true})).filter(row => row.url.startsWith("http"));
  const row = async (id, title) => (await nodes(id)).find(item => item.title === title);

  const newCount = async page => {
    await page.waitForSelector("#tab-counts li");
    await ctx.settle(1200);
    return page.$$eval("#tab-counts .tab-count", counts => Number(counts[3].textContent));
  };
  const tabs = await ctx.openExtensionPage("tabs.html", {width: 1000, height: 700});
  const newBefore = await newCount(tabs);

  const before = Date.now();
  await create(windowId, "Loaded page");
  await create(windowId, "Unloaded page", lazy("Unloaded page"));
  const after = Date.now() + 1000;
  await until("both rows", async () => (await nodes(windowId)).length === 2 && row(windowId, "Loaded page"));
  await ctx.settle(500);
  const created = await row(windowId, "Unloaded page");
  assert.equal(created.discarded, true);
  check("opened when created", created.openedAt >= before && created.openedAt <= after, true);
  check("not viewed when created", created.lastUsedAt, null);
  check("New this week counts both tabs", (await newCount(tabs)) - newBefore, 2);
  await ctx.shot(tabs, "your-tabs");
  await tabs.close();

  await ctx.refocus(sidebar);
  const rowOf = title =>
    sidebar.$$eval(
      "#tree [role=treeitem]",
      (items, name) => {
        const item = items.find(element => element.textContent.includes(name));
        return {
          badge: item?.querySelector(".tab-age")?.textContent ?? null,
          tooltip: item?.querySelector(".tab").title,
        };
      },
      title,
    );
  await until("a badge", async () => (await rowOf("Loaded page")).badge);
  const shown = await rowOf("Unloaded page");
  check("sidebar badge", shown.badge, (await rowOf("Loaded page")).badge);
  check("sidebar tooltip has a last viewed time", /Last viewed/.test(shown.tooltip), false);
  await ctx.shot(sidebar, "sidebar");

  const preview = async (name, title) => {
    const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
    await palette.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
    await palette.type("#search", `# ${title}`);
    await palette.waitForFunction(
      text => document.querySelector("#results [aria-selected=true]")?.textContent.includes(text),
      {},
      title,
    );
    await ctx.settle(300);
    await ctx.shot(palette, name);
    const text = await ctx.text(palette, "#preview");
    await palette.close();
    return text;
  };
  const unviewed = await preview("palette-before-viewing", "Unloaded page");
  check("palette before viewing", [/opened just now/.test(unviewed), /viewed/.test(unviewed)], [true, false]);

  // Viewing it records the time, and keeps the opening time.
  await sidebar.evaluate(id => browser.tabs.update(id, {active: true}), created.tabId);
  const viewed = await until("a last viewed time", async () => {
    const node = await row(windowId, "Unloaded page");
    return node.lastUsedAt && node;
  }).catch(() => row(windowId, "Unloaded page"));
  check("viewed after it was created", viewed.lastUsedAt > created.openedAt, true);
  check("opening time after viewing", viewed.openedAt, created.openedAt);
  await ctx.refocus(sidebar);
  const seen = await preview("palette-after-viewing", "Unloaded page");
  check("palette after viewing", /viewed just now/.test(seen), true);

  // A window with a loaded tab, an unloaded one that was never viewed, and one that nothing is stored for.
  const second = await sidebar.evaluate(
    async url => (await browser.windows.create({url, focused: false})).id,
    ctx.pageUrl("First page"),
  );
  await create(second, "Never viewed", lazy("Never viewed"));
  const unknownId = await create(second, "Unknown", lazy("Unknown"));
  await until("the window", async () => (await nodes(second)).length === 3 && row(second, "First page"));
  await ctx.settle(500);
  await sidebar.evaluate(id => browser.sessions.removeTabValue(id, "node"), unknownId);
  const times = async id =>
    Object.fromEntries((await nodes(id)).map(node => [node.title, [node.openedAt, node.lastUsedAt]]));
  const known = await times(second);
  ctx.log("times before closing", known);
  assert.ok(known["First page"][0]);
  // Longer than the time in which an unloaded tab counts as new.
  await ctx.settle(6000);

  const inFirefox = code =>
    ctx.inFirefox(`(async () => {
      const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const {windowTracker} = ExtensionParent.apiManager.global;
      ${code}
    })()`);
  const windowIds = () => sidebar.evaluate(async () => (await browser.windows.getAll()).map(win => win.id));
  const appears = async (label, open) => {
    const earlier = new Set(await windowIds());
    await open();
    const id = await until(label, async () => (await windowIds()).find(item => !earlier.has(item)));
    await until(`${label}: tabs`, async () => (await nodes(id)).length === 3 && row(id, "First page"));
    await ctx.settle(1000);
    return id;
  };
  const kept = async (label, id) => {
    const actual = await times(id);
    for (const title of ["Never viewed", "First page"]) {
      check(`${label}: ${title} opened`, actual[title][0], known[title][0]);
    }
    check(`${label}: Never viewed viewed`, actual["Never viewed"][1], known["Never viewed"][1]);
    check(`${label}: Unknown opened`, actual.Unknown[0], null);
  };

  await sidebar.evaluate(id => browser.windows.remove(id), second);
  const reopened = await appears("Reopen Closed Window", () =>
    inFirefox(`windowTracker.getWindow(${windowId}).document.getElementById("History:UndoCloseWindow").doCommand();
      return 1;`),
  );
  await kept("Reopen Closed Window", reopened);

  // Firefox restores a session's tabs into a window with the same code. The window keeps its blank tab, which Firefox
  // would otherwise turn into the first restored one.
  const state = await inFirefox(`const {SessionStore} = windowTracker.getWindow(${windowId});
    return JSON.stringify(SessionStore.getWindowState(windowTracker.getWindow(${reopened})));`);
  await ctx.settle(6000);
  await sidebar.evaluate(id => browser.windows.remove(id), reopened);
  const restored = await appears("restored session", async () => {
    const id = await sidebar.evaluate(async () => (await browser.windows.create({focused: false})).id);
    await inFirefox(`const win = windowTracker.getWindow(${id});
      win.SessionStore.setWindowState(win, ${JSON.stringify(state)}, false);
      return 1;`);
  });
  await kept("restored session", restored);

  await ctx.call(sidebar, "context.park", {windowId: restored, name: "Reading"});
  await ctx.settle(6000);
  const {id: contextId} = (await ctx.call(sidebar, "context.list")).find(context => context.name === "Reading");
  const {windowId: opened} = await ctx.call(sidebar, "context.open", {contextId});
  await ctx.settle(1500);
  await kept("parked context", opened);

  assert.deepEqual(failures, []);
}
