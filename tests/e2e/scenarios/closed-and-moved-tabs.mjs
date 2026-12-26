// Closed and moved tabs in real Firefox. Tabs that Firefox closed go back to their order whichever command reopens each
// (#260), a tab that was in no group stays out of the group beside it (#262), a closed tab finds its group after the
// group's window was closed (#272), a tab gets its children back when the one that replaced it is closed (#292), a tab
// dragged out of a returned context and closed is no longer saved (#255), and a tab moved into an open empty context
// closes its blank tab (#231).
export default async function closedAndMovedTabs(ctx) {
  const {assert, log} = ctx;
  const page = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const home = await page.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params = {}) => ctx.call(page, method, {windowId: home, ...params});
  const failures = [];
  const soft = async (label, check) => {
    try {
      await check();
      log(`ok: ${label}`);
    } catch (error) {
      failures.push(`${label}: ${error.message}`);
      log(`FAILED: ${label}`, error.message);
    }
  };
  const until = async (what, expected, read) => {
    let last;
    for (let i = 0; i < 60; i++) {
      last = await read().catch(error => error.message);
      if (JSON.stringify(last) === JSON.stringify(expected)) return;
      await ctx.settle(100);
    }
    assert.deepEqual(last, expected, what);
  };
  // Runs code in Firefox's own window with this ID.
  const inWindow = (code, windowId = home) =>
    ctx.inFirefox(`(async () => {
      const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const {tabTracker, windowTracker} = ExtensionParent.apiManager.global;
      const win = windowTracker.getWindow(${windowId});
      ${code}
    })()`);
  const native = windowId => page.evaluate(id => browser.tabs.query({windowId: id}), windowId);
  const titleOf = tab => (/^http/.test(tab.url) ? new URL(tab.url).searchParams.get("title") : null);
  const strip = async (windowId = home) => (await native(windowId)).flatMap(tab => titleOf(tab) ?? []).join(" ");
  const grouped = async (windowId = home) =>
    (await native(windowId))
      .flatMap(tab => (titleOf(tab) ? [titleOf(tab) + (tab.groupId > 0 ? ":G" : "")] : []))
      .join(" ");
  const open = async (names, windowId = home) => {
    const tabs = {};
    for (const name of names) {
      tabs[name] = await call("tab.open", {windowId, url: ctx.pageUrl(name), active: false});
    }
    await until("pages loaded", [], async () => {
      const loaded = (await native(windowId)).filter(tab => tab.status === "complete").map(titleOf);
      return names.filter(name => !loaded.includes(name));
    });
    return Object.fromEntries((await call("tree.get", {windowId})).map(tab => [titleOf(tab), tab]));
  };
  // Closes tabs as Firefox's own commands do.
  const closeNative = (tabs, together, windowId = home) =>
    inWindow(
      `const tabs = [${tabs.map(tab => tab.tabId)}].map(id => tabTracker.getTab(id));
       if (${together}) win.gBrowser.removeTabs(tabs);
       else for (const tab of tabs) { win.gBrowser.removeTab(tab); await new Promise(done => win.setTimeout(done, 60)); }`,
      windowId,
    );
  const reopen = {
    tree: () => call("tab.closed.restore", {latest: true}),
    oldest: count => inWindow(`win.SessionStore.undoCloseTab(win, ${count - 1});`),
  };
  const clear = async () => {
    const tabs = (await call("tree.get")).filter(titleOf).map(tab => tab.id);
    if (tabs.length) await call("tab.close", {tabIds: tabs});
    await until("all closed", "", strip);
  };

  for (const together of [true, false]) {
    for (const commands of [
      ["oldest", "tree", "tree"],
      ["tree", "oldest", "tree"],
      ["oldest", "oldest", "oldest"],
    ]) {
      await soft(`#260: closed ${together ? "together" : "one by one"}, reopened with ${commands}`, async () => {
        const tabs = await open(["a", "b", "c", "d", "e", "z"]);
        await closeNative([tabs.b, tabs.c, tabs.e], together);
        await until("closed", "a d z", strip);
        let left = 3;
        for (const command of commands) {
          await reopen[command](left--);
          await until("one is back", 6 - left, async () => (await strip()).split(" ").length);
          await ctx.settle(200);
        }
        await until("order", "a b c d e z", strip);
      });
      await clear();
    }
  }

  for (const how of ["dragged", "pinned", "dropped in the sidebar"]) {
    await soft(`#260: the tab before the closed one is ${how}`, async () => {
      const tabs = await open(["a", "b", "c", "d", "x", "e", "f"]);
      await closeNative([tabs.x], true);
      await until("closed", "a b c d e f", strip);
      const first = (await native(home)).findIndex(tab => titleOf(tab) === "a");
      if (how === "dragged")
        await inWindow(`win.gBrowser.moveTabTo(tabTracker.getTab(${tabs.d.tabId}), {tabIndex: ${first}});`);
      else if (how === "pinned") await inWindow(`win.gBrowser.pinTab(tabTracker.getTab(${tabs.d.tabId}));`);
      else await call("tab.place", {tabId: tabs.d.id, targetId: tabs.a.id, position: "before"});
      await until("d is first", "d a b c e f", strip);
      await ctx.settle(500);
      await reopen.oldest(1);
      await until("x is back at its place", "d a b c x e f", strip);
    });
    await clear();
  }

  await soft("#262: a tab that was in no group", async () => {
    const tabs = await open(["a", "b", "c", "d", "z"]);
    await call("group.create", {tabIds: [tabs.b.id, tabs.d.id], title: "G"});
    await until("grouped", "a b:G d:G c z", grouped);
    // c closes first, then d; Firefox puts d back at the index that is now behind c's.
    await closeNative([tabs.d, tabs.c], false);
    await until("closed", "a b:G z", grouped);
    await reopen.oldest(2);
    await until("d is back", "a b:G d:G z", grouped);
    await reopen.tree();
    await ctx.settle(500);
    await until("c is in no group", "a b:G d:G c z", grouped);
  });
  await clear();

  await soft("#272: the group's window was closed", async () => {
    const own = await page.evaluate(async url => (await browser.windows.create({url})).id, ctx.pageUrl("a"));
    const tabs = await open(["b", "c", "z"], own);
    await call("group.create", {windowId: own, tabIds: [tabs.b.id, tabs.c.id], title: "Trip"});
    await closeNative([tabs.b], true, own);
    await until("b closed", "a c:G z", () => grouped(own));
    await ctx.settle(300);
    await inWindow("win.close();", own);
    await until("window closed", false, async () =>
      (await page.evaluate(async () => (await browser.windows.getAll()).map(win => win.id))).includes(own),
    );
    await ctx.settle(500);
    await inWindow("win.SessionStore.undoCloseWindow(0);");
    let back;
    await until("window back", true, async () => {
      back = await page.evaluate(
        async id => (await browser.windows.getAll()).map(win => win.id).find(win => win !== id),
        home,
      );
      return (await grouped(back)) === "a c:G z";
    });
    await ctx.settle(500);
    const [group] = await call("group.list", {windowId: back});
    await call("group.close", {windowId: back, groupId: group.id});
    await until("group closed", "a z", () => grouped(back));
    for (let i = 0; i < 2; i++) {
      await call("tab.closed.restore", {windowId: back, latest: true});
      await ctx.settle(400);
    }
    await until("both in the group", "a b:G c:G z", async () => (await grouped(back)).split(" ").sort().join(" "));
    assert.deepEqual(
      (await call("group.list", {windowId: back})).map(item => item.title),
      ["Trip"],
    );
    await page.evaluate(id => browser.windows.remove(id), back);
  });

  await soft("#292: the tab that replaced it is closed", async () => {
    const tabs = await open(["p", "old", "k", "z"]);
    await call("tab.reparent", {tabId: tabs.k.id, parentId: tabs.old.id});
    const links = async () => {
      const tree = await call("tree.get");
      const byId = new Map(tree.map(tab => [tab.id, titleOf(tab)]));
      return tree
        .filter(titleOf)
        .map(tab => `${titleOf(tab)}<${byId.get(tab.parentId) ?? ""}`)
        .join(" ");
    };
    const containerId = await page.evaluate(
      async () => (await browser.contextualIdentities.query({name: "Work"}))[0].cookieStoreId,
    );
    await call("tab.reopen-in-container", {tabIds: [tabs.old.id], containerId});
    await until("replaced", "p< old< k<old z<", links);
    await until("its page loaded", true, async () => (await native(home)).every(tab => tab.status === "complete"));
    await ctx.settle(1000);
    await call("tab.note.set", {tabId: tabs.old.id, note: "Newer"});
    const [replacement] = (await call("tree.get")).filter(tab => tab.id === tabs.old.id);
    await closeNative([replacement], true);
    await until("closed", "p< k< z<", links);
    // The older entry in Firefox's list is the replaced tab.
    const closedIds = () =>
      page.evaluate(async url => {
        const sessions = await browser.sessions.getRecentlyClosed();
        return sessions.filter(({tab}) => tab?.url === url).map(({tab}) => tab.sessionId);
      }, ctx.pageUrl("old"));
    await until("Firefox lists both", 2, async () => (await closedIds()).length);
    const closed = await closedIds();
    await page.evaluate(id => browser.sessions.restore(id), closed.sort((a, b) => a - b)[0]);
    await until("the child is back under it", "p< old< k<old z<", links);
    assert.equal((await call("tree.get")).find(tab => tab.id === tabs.old.id).note, "Newer");
    await reopen.tree();
    await ctx.settle(500);
    const ids = (await call("tree.get")).map(tab => tab.id);
    assert.equal(new Set(ids).size, ids.length, "no ID twice");
    assert.equal((await links()).match(/k<old/g)?.length, 1);
    const child = (await call("tree.get")).find(tab => tab.id === tabs.k.id);
    const parent = (await call("tree.get")).find(tab => tab.id === child.parentId);
    assert.equal(parent.cookieStoreId, "firefox-default", "the child is under the tab outside the container");
  });
  await clear();

  const contextOf = async name => (await call("context.list")).find(context => context.name === name);
  const savedTitles = async id => (await call("context.get", {contextId: id})).tabs.map(titleOf).join(" ");
  await soft("#255: dragged out of a returned context and closed", async () => {
    const own = await page.evaluate(async url => (await browser.windows.create({url})).id, ctx.pageUrl("one"));
    await open([], own);
    const {id} = await call("context.bind", {windowId: own, name: "Work"});
    await open(["two", "three"], own);
    await until("auto-saved", "one two three", () => savedTitles(id));
    await inWindow("win.close();", own);
    await until("window closed", null, async () => (await contextOf("Work")).windowId ?? null);
    await ctx.settle(500);
    await inWindow("win.SessionStore.undoCloseWindow(0);");
    await until("window back", true, async () => {
      const {windowId} = await contextOf("Work");
      return Boolean(windowId) && (await strip(windowId)) === "one two three";
    });
    const {windowId} = await contextOf("Work");
    // The wait after which a returned window counts as settled.
    await ctx.settle(12000);
    for (const name of ["one", "two"]) {
      const tab = (await native(windowId)).find(item => titleOf(item) === name);
      await page.evaluate((tabId, target) => browser.tabs.move(tabId, {windowId: target, index: -1}), tab.id, home);
      await ctx.settle(1500);
      await page.evaluate(tabId => browser.tabs.remove(tabId), tab.id);
    }
    await until("the auto-saved tab left the context, and the tab that the user saved stays", "one three", async () =>
      (await savedTitles(id)).split(" ").sort().join(" "),
    );
    await page.evaluate(win => browser.windows.remove(win), windowId);
  });
  await ctx.refocus(page);

  await soft("#231: a tab moved into an open empty context", async () => {
    for (const [name, isDragged, isGrouped] of [
      ["Empty A", false],
      ["Empty B", true],
      ["Empty C", false, true],
    ]) {
      const {id, windowId: first} = await call("context.create", {name});
      await call("context.park", {windowId: first});
      const {tabs} = await call("context.get", {contextId: id});
      await call("tab.close", {contextId: id, tabIds: tabs.map(tab => tab.id)});
      await ctx.refocus(page);
      const {windowId} = await call("context.open", {contextId: id});
      await ctx.settle(800);
      const blanks = await call("tree.get", {windowId});
      assert.equal(blanks.length, 1);
      if (isGrouped) await call("group.create", {windowId, tabIds: [blanks[0].id], title: "Plans"});
      const {m} = await open(["m"]);
      await call("tab.move", {tabIds: [m.id], ...(isDragged ? {targetWindowId: windowId} : {contextId: id})});
      if (isGrouped) {
        await ctx.settle(500);
        assert.equal((await native(windowId)).length, 2, "a blank tab in a group stays");
        assert.equal((await call("group.list", {windowId})).length, 1);
        await page.evaluate(win => browser.windows.remove(win), windowId);
        continue;
      }
      await until("only the moved tab", [ctx.pageUrl("m")], async () => (await native(windowId)).map(tab => tab.url));
      await until("saved", "m", () => savedTitles(id));
      await page.evaluate(win => browser.windows.remove(win), windowId);
    }
  });

  await soft("#412: the start page of a new context", async () => {
    for (const use of [null, "note", "pin", "group"]) {
      const {id, windowId} = await call("context.create", {name: `Fresh ${use}`});
      await until("the start page is there", true, async () => {
        const tabs = await native(windowId);
        return tabs.length === 1 && tabs[0].status === "complete";
      });
      log("start page", (await native(windowId))[0].url);
      await ctx.settle(1000);
      assert.deepEqual((await call("context.get", {contextId: id})).tabs, [], "the start page is not saved");
      const [start] = await call("tree.get", {windowId});
      if (use === "note") await call("tab.note.set", {windowId, tabId: start.id, note: "Mine"});
      if (use === "pin") await call("tab.pin", {windowId, tabId: start.id, pinned: true});
      if (use === "group") await call("group.create", {windowId, tabIds: [start.id], title: "Plans"});
      // Without a save by hand: an auto-save has to do it.
      const isSaved = async () => (await call("context.get", {contextId: id})).tabs.some(tab => tab.id === start.id);
      if (use) await until(`the start page with a ${use} is saved`, true, isSaved);
      await ctx.refocus(page);
      const {n} = await open(["n"]);
      await call("tab.move", {tabIds: [n.id], contextId: id});
      const count = async () => (await native(windowId)).length;
      await until(use ? "a used one stays" : "only the moved tab", use ? 2 : 1, count);
      assert.equal(await isSaved(), Boolean(use), `saved after a tab moved in: ${use}`);
      await page.evaluate(win => browser.windows.remove(win), windowId);
    }
  });
  await ctx.refocus(page);

  // The first auto-save has found the untouched page by then, and the next one has to see the change.
  await soft("#412: the blank tab pinned or folded later", async () => {
    const lost = [];
    for (const isNew of [true, false]) {
      for (const use of ["pin", "fold"]) {
        for (const wait of [1500, 4000]) {
          const name = `Late ${isNew} ${use} ${wait}`;
          const {id, windowId: first} = await call("context.create", {name});
          let windowId = first;
          if (!isNew) {
            await page.evaluate(win => browser.windows.remove(win), first);
            await until("closed", null, async () => (await contextOf(name)).windowId ?? null);
            ({windowId} = await call("context.open", {contextId: id}));
          }
          await ctx.settle(wait);
          const [blank] = await call("tree.get", {windowId});
          const change = {
            pin: () => call("tab.pin", {windowId, tabId: blank.id, pinned: true}),
            fold: () => call("tab.fold", {windowId, tabId: blank.id, folded: true}),
          };
          await change[use]();
          await ctx.settle(8000);
          const [saved] = (await call("context.get", {contextId: id})).tabs;
          if (!(use === "pin" ? saved?.pinned : saved?.folded)) lost.push(name);
          // The other change comes later, and the tab is still blank.
          await change[use === "pin" ? "fold" : "pin"]();
          await ctx.settle(5000);
          await page.evaluate(win => browser.windows.remove(win), windowId);
          await ctx.settle(300);
          const {tabs} = await call("context.get", {contextId: id});
          if (tabs.length !== 1 || !tabs[0].pinned || !tabs[0].folded) lost.push(`${name}, both`);
        }
      }
    }
    assert.deepEqual(lost, []);
  });
  await ctx.refocus(page);

  await soft("#429: a tab closes while its branch moves", async () => {
    const own = await page.evaluate(async url => (await browser.windows.create({url})).id, ctx.pageUrl("first"));
    const count = 200;
    await page.evaluate(
      async (id, size, url) => {
        const options = {windowId: id, active: false, discarded: true};
        for (let i = 0; i < size; i++) await browser.tabs.create({...options, url: `${url}${i}`, title: `k${i}`});
      },
      own,
      count + 2,
      "https://example.com/k",
    );
    const tree = await call("tree.get", {windowId: own});
    const [parent, ...rest] = tree.slice(1);
    const last = rest.pop();
    await page.evaluate(
      async (nodes, parentId) => {
        const background = await browser.runtime.getBackgroundPage();
        for (const {tabId} of nodes) {
          const value = await browser.sessions.getTabValue(tabId, "node");
          await background.writeTabNode(tabId, {...value, parentId});
        }
      },
      rest,
      parent.id,
    );
    await call("group.create", {windowId: own, tabIds: [last.id], title: "G"});
    const [group] = await call("group.list", {windowId: own});
    const closing = [rest[150], rest[10], parent];
    let left = count + 3;
    for (const [index, params] of [
      {targetGroupId: group.id, position: "inside"},
      {targetId: tree[0].id, position: "after"},
      {targetGroupId: group.id, position: "inside"},
    ].entries()) {
      const moving = call("tab.place", {windowId: own, tabId: parent.id, ...params});
      await ctx.settle(60);
      await page.evaluate(id => browser.tabs.remove(id), closing[index].tabId);
      await moving;
      left--;
      await ctx.settle(500);
      const now = await call("tree.get", {windowId: own});
      assert.equal(now.length, left, "no other tab is gone");
      const isIn = tab => tab.groupId !== undefined;
      const branch = now.filter(tab => rest.some(({id}) => id === tab.id));
      const wanted = Boolean(params.targetGroupId);
      assert.equal(branch.filter(tab => isIn(tab) === wanted).length, branch.length, "the branch is together");
      const order = rest.map(({id}) => id).filter(id => branch.some(tab => tab.id === id));
      assert.deepEqual(
        branch.map(({id}) => id),
        order,
      );
      log(`closed while moving: ${index}`, {left, inGroup: wanted});
      if (index > 1) continue;
      await call("tab.closed.restore", {windowId: own, latest: true});
      left++;
      await ctx.settle(700);
      const again = await call("tree.get", {windowId: own});
      const back = again.find(tab => tab.id === closing[index].id);
      assert.equal(back?.parentId, parent.id, "it comes back into its branch");
      assert.equal(isIn(back), wanted, "with the branch's group");
      const place = rest.findIndex(tab => tab.id === back.id);
      assert.equal(again[again.indexOf(back) - 1].id, rest[place - 1].id, "and at its place");
    }
    await page.evaluate(id => browser.windows.remove(id), own);
  });

  await ctx.refocus(page);
  await ctx.shot(page, "end");
  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
