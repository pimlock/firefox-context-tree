// Ctrl+Z in the sidebar after closing one tab that wasn't the current one: it comes back as it was, with its Back and
// Forward history, while the viewed tab stays. The tab is not left loaded, and does not count as viewed.
export default async function undoKeepsHistory(ctx) {
  const {assert, log} = ctx;
  const failures = [];
  const check = (name, actual, expected) => {
    log(name, actual);
    try {
      assert.deepEqual(actual, expected);
    } catch {
      failures.push({name, actual, expected});
    }
  };
  const until = async (what, test) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await test()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  await ctx.openTab(ctx.pageUrl("Oak and yew"));
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const container = await sidebar.evaluate(
    async () =>
      // The Chrome build has no containers.
      (await browser.contextualIdentities.create({name: "Garden", color: "green", icon: "tree"}).catch(() => null))
        ?.cookieStoreId,
  );
  const native = await sidebar.evaluate(
    async (first, cookieStoreId) => (await browser.tabs.create({url: first, cookieStoreId, active: false})).id,
    ctx.pageUrl("Ginkgo one"),
    container,
  );
  const loaded = title =>
    until(`${title} loaded`, () =>
      sidebar.evaluate(
        async (id, name) => {
          const tab = await browser.tabs.get(id);
          return tab.status === "complete" && tab.title === name;
        },
        native,
        title,
      ),
    );
  await loaded("Ginkgo one");
  // A page opened by script right after another can take its place in the history.
  await ctx.settle(1000);
  await sidebar.evaluate((id, url) => browser.tabs.update(id, {url}).then(() => {}), native, ctx.pageUrl("Ginkgo two"));
  await loaded("Ginkgo two");
  await ctx.settle(500);
  const tree = () => ctx.call(sidebar, "tree.get", {windowId, appearance: true});
  const named = async title => (await tree()).find(tab => tab.title === title || tab.pageTitle === title);
  const [oak, before] = [await named("Oak and yew"), await named("Ginkgo two")];
  await ctx.call(sidebar, "tab.reparent", {windowId, tabId: before.id, parentId: oak.id});
  await ctx.call(sidebar, "tab.note.set", {windowId, tabId: before.id, note: "Sow in autumn"});
  await ctx.call(sidebar, "tab.name.set", {windowId, tabId: before.id, name: "Ginkgo"});
  await ctx.call(sidebar, "group.create", {windowId, tabIds: [oak.id, before.id], title: "Trees", color: "green"});
  await ctx.refocus(sidebar);
  await ctx.settle(700);
  const asSaved = async () =>
    (await tree()).map(({tabId, active, discarded, muted, audible, favIconUrl, ...node}) => ({
      ...node,
      // The viewed tab counts as viewed now.
      lastUsedAt: active ? null : node.lastUsedAt,
    }));
  const whole = await asSaved();
  await ctx.shot(sidebar, "before");
  const row = '#tree [role=treeitem][aria-label*="Ginkgo"]';
  const close = async () => {
    await sidebar.click("#filter");
    await sidebar.keyboard.press("ArrowDown");
    await sidebar.keyboard.press("Home");
    for (let i = 0; i < 20 && !(await ctx.focused(sidebar)).includes("Ginkgo"); i++) {
      await sidebar.keyboard.press("ArrowDown");
    }
    await sidebar.keyboard.press("Delete");
    await until("closed", async () => !(await sidebar.$(row)));
    await ctx.settle(500);
  };
  const undo = async () => {
    await sidebar.evaluate(() => {
      window.shown = [];
      window.record ??= () => window.shown.push(Date.now());
      browser.tabs.onActivated.removeListener(window.record);
      browser.tabs.onActivated.addListener(window.record);
    });
    await sidebar.keyboard.down("Control");
    await sidebar.keyboard.press("z");
    await sidebar.keyboard.up("Control");
    await until("back", async () => await sidebar.$(row));
    await ctx.settle(1000);
  };
  // The page loads after all when its title could be lost otherwise, which is rare.
  const unloaded = [];
  const state = async () => {
    const node = await named("Ginkgo two");
    const tab = await sidebar.evaluate(id => browser.tabs.get(id), node.tabId);
    unloaded.push(tab.discarded);
    return {active: tab.active, title: tab.title, container: tab.cookieStoreId === container};
  };
  const current = () =>
    sidebar.evaluate(async () => (await browser.tabs.query({currentWindow: true, active: true}))[0].title);

  await close();
  await undo();
  check("the tab after the undo", await state(), {active: false, title: "Ginkgo two", container: true});
  check("the viewed tab", await current(), "Context Tree");
  check("everything about the tabs", await asSaved(), whole);
  const shown = await sidebar.evaluate(() => window.shown);
  check("Firefox shows it once, and then the viewed tab", shown.length, 2);
  log("for this many ms", shown[1] - shown[0]);
  await ctx.refocus(sidebar);
  await ctx.settle(300);
  await ctx.shot(sidebar, "after-undo");

  // Closed again while it is unloaded, and undone: still the same tab.
  await close();
  await undo();
  check("again, closed while unloaded", await state(), {active: false, title: "Ginkgo two", container: true});
  check("everything, again", await asSaved(), whole);

  // As a parent whose child stays open, alone in a group, and pinned.
  const id = before.id;
  const change = {
    "a parent": async () => {
      await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl("Seeds"), active: false, parentId: id});
      await until("the child", () => named("Seeds"));
      await ctx.settle(1000);
    },
    "alone in a group": async () => {
      await ctx.call(sidebar, "group.remove", {
        windowId,
        tabIds: (await tree()).filter(tab => tab.groupId).map(tab => tab.id),
      });
      await ctx.call(sidebar, "group.create", {windowId, tabIds: [id], title: "Alone", color: "red"});
    },
    pinned: () => ctx.call(sidebar, "tab.pin", {windowId, tabId: id, pinned: true}),
  };
  const groups = async () =>
    (await ctx.call(sidebar, "group.list", {windowId})).map(({title, color, note}) => ({title, color, note}));
  // Firefox gives a group that closed with its last tab a new ID.
  const comparable = async () => (await asSaved()).map(({groupId, ...node}) => ({...node, grouped: !!groupId}));
  for (const [name, apply] of Object.entries(change)) {
    await apply();
    await ctx.settle(700);
    const [saved, savedGroups] = [await comparable(), await groups()];
    await close();
    await undo();
    check(name, await comparable(), saved);
    check(`${name}: groups`, await groups(), savedGroups);
    check(`${name}: state`, await state(), {active: false, title: "Ginkgo two", container: true});
    await ctx.shot(sidebar, name.replaceAll(" ", "-"));
  }

  check("not left loaded", unloaded.filter(Boolean).length >= 3, true);

  // Its history: Back works.
  const {tabId} = await named("Ginkgo two");
  await sidebar.evaluate(id => browser.tabs.update(id, {active: true}).then(() => {}), tabId);
  await until("it loads", async () =>
    sidebar.evaluate(async id => (await browser.tabs.get(id)).status === "complete", tabId),
  );
  await ctx.settle(500);
  await sidebar.evaluate(id => browser.tabs.goBack(id).catch(() => {}), tabId);
  await ctx.settle(1000);
  check(
    "the address after Back",
    await sidebar.evaluate(async id => (await browser.tabs.get(id)).url, tabId),
    ctx.pageUrl("Ginkgo one"),
  );
  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
