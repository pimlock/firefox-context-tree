// Tabs that close together often close in the same millisecond. Reopen closed tab brings them back to their original
// places, in a Firefox tab group or not, also when Firefox's own commands reopen some of them (#238).
const TOGETHER = ["B", "C", "D"];
const ROUNDS = 12;

export default async function reopenTogether(ctx) {
  const {assert} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params = {}) => ctx.call(sidebar, method, {windowId, ...params});
  const until = async (label, check) => {
    let last;
    for (let attempt = 0; attempt < 100; attempt++) {
      last = await check();
      if (last === true) return;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${label}: ${last}`);
  };

  const names = new Map();
  for (const name of ["A", ...TOGETHER, "E"]) {
    names.set((await call("tab.open", {url: ctx.pageUrl(name), active: false})).id, name);
  }
  await until("pages loaded", async () =>
    (await sidebar.evaluate(id => browser.tabs.query({windowId: id}), windowId)).every(
      tab => tab.status === "complete",
    ),
  );
  const idOf = name => [...names].find(([, value]) => value === name)[0];
  const strip = async () => {
    const [tree, groups] = [await call("tree.get"), await call("group.list")];
    return tree
      .filter(tab => names.has(tab.id))
      .map(tab => names.get(tab.id) + (tab.groupId ? `:${groups.find(group => group.id === tab.groupId).title}` : ""))
      .join(" ");
  };
  const stripIs = expected =>
    until(`the tab strip shows ${expected}`, async () => {
      const now = await strip();
      return now === expected || now;
    });

  // Closes B, C and D with the sidebar's selection. Returns whether some of them closed in the same millisecond, which
  // is likelier for unloaded tabs.
  const closeSelection = async () => {
    await ctx.refocus(sidebar);
    await call("tab.unload", {tabIds: TOGETHER.map(idOf)});
    await ctx.settle(300);
    await sidebar.click("#select-mode");
    await ctx.settle(100);
    for (const name of TOGETHER) await sidebar.click(`#tree [data-tab-id="${idOf(name)}"] > .row`);
    await sidebar.click("#close-selected");
    await until("the selection closed", async () => !/[BCD]/.test(await strip()));
    if (await sidebar.$eval("#select-mode", button => button.getAttribute("aria-pressed") === "true")) {
      await sidebar.click("#select-mode");
    }
    const times = await sidebar.evaluate(async () =>
      (await browser.sessions.getRecentlyClosed()).slice(0, 3).map(entry => entry.lastModified),
    );
    return new Set(times).size < times.length;
  };

  const inFirefox = async code => {
    const tabId = await sidebar.evaluate(async () => (await browser.tabs.getCurrent()).id);
    const {connection} = ctx.browser;
    const {result: chrome} = await connection.send("browsingContext.getTree", {"moz:scope": "chrome"});
    const {result: reply} = await connection.send("script.evaluate", {
      expression: `{
        const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
        const win = ExtensionParent.apiManager.global.tabTracker.getTab(${tabId}).ownerDocument.defaultView;
        ${code}
      }`,
      target: {context: chrome.contexts[0].context},
      awaitPromise: false,
    });
    assert.notEqual(reply.type, "exception", JSON.stringify(reply.exceptionDetails));
  };
  const reopen = {
    // Context Tree's Reopen closed tab, from the sidebar's tab menu with the keyboard.
    tree: async () => {
      const row = `#tree [data-tab-id="${idOf("E")}"] > .row`;
      await ctx.contextMenu(sidebar, row);
      await sidebar.waitForSelector("#tab-menu:not([hidden])");
      for (let i = 0; i < 25 && !(await ctx.focused(sidebar)).includes('"Reopen closed tab"'); i++) {
        await sidebar.keyboard.press("ArrowDown");
      }
      assert.equal(await ctx.focused(sidebar), 'button[role=menuitem] "Reopen closed tab"');
      await sidebar.keyboard.press("Enter");
    },
    // History → Recently Closed Tabs → the first tab.
    history: () => inFirefox("win.SessionStore.undoCloseTab(win, 0);"),
    // Firefox's Reopen Closed Tab: every tab of the close that is still closed.
    firefox: () => inFirefox(`win.document.getElementById("History:UndoCloseTab").doCommand();`),
  };

  const failures = [];
  const cases = [
    ["tree", "tree", "tree"],
    ["history", "tree", "tree"],
    ["tree", "history", "tree"],
    ["tree", "firefox"],
    ["firefox"],
  ];
  for (const group of [null, "Trip"]) {
    if (group) await call("group.create", {tabIds: TOGETHER.map(idOf), title: group});
    const original = ["A", ...TOGETHER.map(name => (group ? `${name}:${group}` : name)), "E"].join(" ");
    await stripIs(original);
    for (const commands of cases) {
      const label = `${group ? "grouped" : "ungrouped"}: ${commands.join(", ")}`;
      let tied = 0;
      let rounds = 0;
      try {
        while (tied < 2 && rounds < ROUNDS) {
          rounds++;
          if (await closeSelection()) tied++;
          let back = 0;
          for (const command of commands) {
            await ctx.refocus(sidebar);
            await reopen[command]();
            back = command === "firefox" ? TOGETHER.length : back + 1;
            await until(`${back} tabs are back`, async () => {
              const now = await strip();
              return now.match(/[BCD]/g)?.length === back || now;
            });
          }
          await stripIs(original);
        }
        assert.ok(tied > 0, `no close within one millisecond in ${rounds} rounds`);
        ctx.log(label, {rounds, tied});
      } catch (error) {
        failures.push(`${label}: ${error.message}`);
        ctx.log(`FAILED ${label}`, {rounds, tied, error: error.message});
        await call("tab.close", {tabIds: (await call("tree.get")).filter(tab => names.has(tab.id)).map(tab => tab.id)});
        names.clear();
        for (const name of ["A", ...TOGETHER, "E"]) {
          names.set((await call("tab.open", {url: ctx.pageUrl(name), active: false})).id, name);
        }
        await ctx.settle(500);
        if (group) await call("group.create", {tabIds: TOGETHER.map(idOf), title: group});
        await stripIs(original);
      }
    }
    await ctx.refocus(sidebar);
    await ctx.shot(sidebar, group ? "grouped-back" : "ungrouped-back");
  }

  // One of the tabs was the only one of its group, and its place is inside a group made since then. The others still
  // go back in order.
  let tiedRounds = 0;
  for (let round = 0; tiedRounds < 3 && round < ROUNDS; round++) {
    const own = {};
    for (const name of ["x", "s", "y", "z", "p", "q", "e"]) {
      own[name] = (await call("tab.open", {url: ctx.pageUrl(`${name}${round}`), active: false})).id;
    }
    const idsOf = letters => [...letters].map(letter => own[letter]);
    const shown = async () => {
      const [tree, groups] = [await call("tree.get"), await call("group.list")];
      const title = tab => groups.find(group => group.id === tab.groupId)?.title;
      return tree
        .filter(tab => Object.values(own).includes(tab.id))
        .map(tab => Object.keys(own).find(name => own[name] === tab.id) + (tab.groupId ? `:${title(tab)}` : ""))
        .join(" ");
    };
    await call("group.create", {tabIds: idsOf("s"), title: "Solo"});
    await call("tab.unload", {tabIds: idsOf("spq")});
    await ctx.settle(300);
    await call("tab.close", {tabIds: idsOf("spq")});
    const times = await sidebar.evaluate(async () =>
      (await browser.sessions.getRecentlyClosed()).slice(0, 3).map(entry => entry.lastModified),
    );
    if (new Set(times).size < times.length) tiedRounds++;
    await call("group.create", {tabIds: idsOf("xy"), title: "New"});
    for (let press = 0; press < 3 && (await shown()).split(" ").length < 7; press++) {
      await ctx.refocus(sidebar);
      await reopen.firefox();
      await ctx.settle(700);
    }
    const expected = "x:New y:New s:Solo z p q e";
    await until(`${expected} (round ${round})`, async () => {
      const now = await shown();
      return now === expected || now;
    }).catch(error => failures.push(error.message));
    ctx.log(`inside another group, round ${round}`, {tied: new Set(times).size < times.length, strip: await shown()});
    await call("tab.close", {tabIds: Object.values(own)});
  }
  assert.ok(tiedRounds >= 3, `closed within one millisecond only ${tiedRounds} times`);

  // A tab that Firefox's History menu reopened in another window, and that the user then put at the end of this one,
  // stays there when another tab opens.
  await closeSelection();
  const other = await sidebar.evaluate(async url => (await browser.windows.create({url})).id, ctx.pageUrl("Other"));
  await inFirefox(`
    const other = ExtensionParent.apiManager.global.windowTracker.getWindow(${other});
    win.SessionStore.undoCloseTab(win, 0, other);`);
  const inOther = async () =>
    (await ctx.call(sidebar, "tree.get", {windowId: other})).filter(tab => TOGETHER.includes(names.get(tab.id)));
  await until("a tab is back in the other window", async () => (await inOther()).length === 1);
  await ctx.settle(300);
  const [visitor] = await inOther();
  await sidebar.evaluate((id, target) => browser.tabs.move(id, {windowId: target, index: -1}), visitor.tabId, windowId);
  const expected = `A E ${names.get(visitor.id)}`;
  const placed = async () => (await strip()).replaceAll(":Trip", "");
  await until("the tab is at the end", async () => (await placed()) === expected || placed());
  await call("tab.open", {url: ctx.pageUrl("Unrelated"), active: false});
  await ctx.settle(500);
  assert.equal(await placed(), expected, "opening another tab moves nothing");

  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
