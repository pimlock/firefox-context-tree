import {createServer} from "node:http";

// An open context saves its tabs by itself, so closing its window with Firefox's own button keeps the tabs opened since
// it was named, and what changed in them. A burst of changes is one write, and none happens when nothing changed. Tabs
// that aren't open yet, or whose window is closing, stay saved. A tab that the user closes leaves the context if only an
// auto-save had saved it; the tabs saved when the context was named stay (#161, #212).
export default async function autoSaveContext(ctx) {
  const {assert, log} = ctx;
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
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const control = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
  const native = windowId => control.evaluate(id => browser.tabs.query({windowId: id}), windowId);
  const stored = async id => (await ctx.call(control, "context.get", {contextId: id})).tabs;
  const titles = async id => (await stored(id)).map(tab => tab.title);
  const windowOf = async id =>
    (await ctx.call(control, "context.list")).find(context => context.id === id)?.windowId ?? null;
  const loaded = (windowId, count) =>
    until("the pages load", async () => {
      const tabs = await native(windowId);
      return tabs.length === count && tabs.every(tab => tab.status === "complete" && tab.url !== "about:blank");
    });
  // Each write of the contexts, as the number of saved tabs per context.
  await control.evaluate(() => {
    window.writes = [];
    browser.storage.onChanged.addListener(changes => {
      const contexts = changes["contexts.v1"]?.newValue;
      if (contexts) {
        window.writes.push(
          Object.fromEntries(Object.values(contexts).map(({name, tabs}) => [name, tabs.map(tab => tab.title)])),
        );
      }
    });
  });
  const writes = async () => {
    const list = await control.evaluate(() => window.writes);
    await control.evaluate(() => {
      window.writes = [];
    });
    return list;
  };
  const named = async (name, pages) => {
    const windowId = await control.evaluate(
      async urls => (await browser.windows.create({url: urls})).id,
      pages.map(title => ctx.pageUrl(title)),
    );
    await loaded(windowId, pages.length);
    const {id} = await ctx.call(control, "context.bind", {windowId, name});
    // Until then the window counts as new, and is looked at once more.
    await ctx.settle(12000);
    await writes();
    return {id, windowId};
  };
  const open = (windowId, pages) =>
    control.evaluate(
      async (id, urls) => {
        for (const url of urls) await browser.tabs.create({windowId: id, url, active: false});
      },
      windowId,
      pages.map(title => ctx.pageUrl(title)),
    );
  const inWindow = async (windowId, code) => {
    const [{id}] = await native(windowId);
    await ctx.inFirefox(`{
      const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const win = ExtensionParent.apiManager.global.tabTracker.getTab(${id}).ownerDocument.defaultView;
      ${code}
      true;
    }`);
  };
  // What Firefox's own close button of the window does.
  const closeWindow = async (id, windowId) => {
    await inWindow(windowId, `win.document.getElementById("cmd_closeWindow").doCommand();`);
    await until("the window closed", async () => (await windowOf(id)) === null);
    await ctx.settle(300);
  };
  const reopenClosedWindow = async () => {
    await ctx.refocus(control);
    const home = await control.evaluate(async () => (await browser.windows.getCurrent()).id);
    await inWindow(home, `win.document.getElementById("History:UndoCloseWindow").doCommand();`);
  };
  const palette = async query => {
    await ctx.refocus(control);
    const page = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
    await ctx.paletteLoaded(page);
    await page.keyboard.type(query);
    await ctx.settle(400);
    return page;
  };

  const lakes = ["Lakes map", "Lakes boat", "Lakes food"];
  const added = ["Lakes hotel", "Lakes trains", "Lakes weather"];
  await soft("tabs opened since are saved when the window closes normally, in one write", async () => {
    const {id, windowId} = await named("Lakes", lakes);
    await open(windowId, added);
    await loaded(windowId, 6);
    await ctx.settle(1500);
    const made = await writes();
    log("writes for three new tabs", made.length);
    assert.ok(made.length >= 1 && made.length <= 2, `${made.length} writes`);
    assert.deepEqual(await titles(id), [...lakes, ...added]);
    const [, , , hotel] = await ctx.call(control, "tree.get", {windowId});
    await ctx.call(control, "tab.note.set", {windowId, tabId: hotel.id, note: "Two nights"});
    await ctx.settle(1000);
    assert.equal((await writes()).length, 1);
    await ctx.settle(16000);
    assert.equal((await writes()).length, 0, "nothing changed");
    await closeWindow(id, windowId);
    assert.deepEqual(await titles(id), [...lakes, ...added]);
    assert.equal((await writes()).length, 0, "closing writes nothing");
    const page = await palette("@Lakes");
    await ctx.shot(page, "closed-context-keeps-new-tabs");
    await page.keyboard.press("Enter");
    await until("it opens", async () => (await windowOf(id)) !== null);
    const again = await windowOf(id);
    await until("six tabs", async () => (await native(again)).length === 6);
    const tree = await ctx.call(control, "tree.get", {windowId: again});
    assert.deepEqual(
      tree.map(tab => tab.title),
      [...lakes, ...added],
    );
    assert.equal(tree[3].note, "Two nights");
    await closeWindow(id, again);
  });

  await soft("a window that comes back and closes at any moment keeps every tab", async () => {
    const pages = Array.from({length: 12}, (_, i) => `Coast ${String(i + 1).padStart(2, "0")}`);
    const {id, windowId} = await named("Coast", pages.slice(0, 10));
    await ctx.call(control, "group.create", {
      windowId,
      tabIds: (await ctx.call(control, "tree.get", {windowId})).slice(6, 9).map(tab => tab.id),
      title: "Ferries",
      color: "red",
    });
    await open(windowId, pages.slice(10));
    await loaded(windowId, 12);
    await ctx.settle(1500);
    const record = async () =>
      (await stored(id)).map(tab => [tab.id, tab.title, tab.url, tab.parentId ?? null, Boolean(tab.groupId)]);
    const before = await record();
    assert.deepEqual(
      before.map(([, title]) => title),
      pages,
    );
    await closeWindow(id, windowId);
    await writes();
    for (const wait of [0, 400, 900, 3000, 12000]) {
      await reopenClosedWindow();
      await until("the window is back", async () => (await windowOf(id)) !== null);
      await ctx.settle(wait);
      await closeWindow(id, await windowOf(id));
      assert.deepEqual(await record(), before, `closed after ${wait} ms`);
    }
    for (const write of await writes()) assert.deepEqual(write.Coast, pages, "every write is whole");
  });

  // Firefox's own Close Tab, on the first tab of the window.
  const closeFirstTab = async windowId => {
    const [{id}] = await native(windowId);
    await control.evaluate(tabId => browser.tabs.update(tabId, {active: true}).then(() => {}), id);
    await inWindow(windowId, `win.document.getElementById("cmd_close").doCommand();`);
    await until("the tab closed", async () => !(await native(windowId)).some(tab => tab.id === id));
    await ctx.settle(1500);
  };

  await soft("tabs closed one by one leave the context, except those saved with its name, and the last", async () => {
    const saved = ["Alps one", "Alps two"];
    const later = ["Alps search", "Alps huts", "Alps bus", "Alps snow"];
    const {id, windowId} = await named("Alps", saved);
    await open(windowId, later);
    await loaded(windowId, 6);
    await ctx.settle(1500);
    assert.deepEqual(await titles(id), [...saved, ...later]);
    for (const _ of saved) await closeFirstTab(windowId);
    assert.deepEqual(await titles(id), [...saved, ...later]);
    await closeFirstTab(windowId);
    assert.deepEqual(await titles(id), [...saved, ...later.slice(1)]);

    // Firefox's Reopen Closed Tab brings it back, saved again.
    await inWindow(windowId, `win.document.getElementById("History:UndoCloseTab").doCommand();`);
    await loaded(windowId, 4);
    await ctx.settle(1500);
    assert.deepEqual([...(await titles(id))].sort(), [...saved, ...later].sort());
    await closeFirstTab(windowId);
    await closeFirstTab(windowId);
    const page = await palette("@Alps");
    await ctx.shot(page, "open-context-after-closing-tabs");
    await page.close();
    await closeWindow(id, windowId);
    const left = (await titles(id)).filter(title => !saved.includes(title));
    log("saved after closing tabs, then the window", await titles(id));
    assert.equal(left.length, 2);
    assert.deepEqual(
      (await titles(id)).filter(title => saved.includes(title)),
      saved,
    );

    // The window comes back, and its tabs close one by one up to the last.
    await reopenClosedWindow();
    await until("the window is back", async () => (await windowOf(id)) !== null);
    await ctx.settle(12000);
    const again = await windowOf(id);
    await closeFirstTab(again);
    const last = (await native(again)).map(tab => tab.title);
    assert.equal(last.length, 1);
    await inWindow(again, `win.document.getElementById("cmd_close").doCommand();`);
    await until("the window closed", async () => (await windowOf(id)) === null);
    await ctx.settle(1500);
    assert.deepEqual(await titles(id), [...saved, ...last]);
    const closed = await palette("@Alps");
    await ctx.shot(closed, "closed-context-after-closing-tabs");
    await closed.close();
  });

  await soft("Undo close branch brings auto-saved tabs back, saved again", async () => {
    const {id, windowId} = await named("Woods", ["Woods map"]);
    await open(windowId, ["Woods trail", "Woods inn"]);
    await loaded(windowId, 3);
    const [, trail, inn] = await ctx.call(control, "tree.get", {windowId});
    await ctx.call(control, "tab.reparent", {windowId, tabId: inn.id, parentId: trail.id});
    await ctx.settle(1500);
    const close = await palette("#Woods trail");
    await close.keyboard.press("ArrowRight");
    await close.keyboard.type(await close.evaluate(`t("menuCloseBranch")`));
    await ctx.settle(200);
    await close.keyboard.press("Enter");
    await until("the branch closed", async () => (await native(windowId)).length === 1);
    await ctx.settle(1500);
    await close.close();
    assert.deepEqual(await titles(id), ["Woods map"]);
    const undo = await palette(`>${await control.evaluate(`t("commandUndo")`)}`);
    await undo.keyboard.press("Enter");
    await until("the branch is back", async () => (await native(windowId)).length === 3);
    await ctx.settle(1500);
    await undo.close().catch(() => {});
    assert.deepEqual(await titles(id), ["Woods map", "Woods trail", "Woods inn"]);
    assert.equal((await stored(id))[2].parentId, trail.id);
    await closeWindow(id, windowId);
    assert.deepEqual(await titles(id), ["Woods map", "Woods trail", "Woods inn"]);
  });

  await soft("a closed branch that was the whole window stays closed", async () => {
    const {id, windowId} = await named("Hills", ["Hills root", "Hills leaf"]);
    const [root] = await ctx.call(control, "tree.get", {windowId});
    await control.evaluate(
      async (win, opener, url) => {
        await browser.tabs.create({windowId: win, url, openerTabId: opener, active: false});
      },
      windowId,
      root.tabId,
      ctx.pageUrl("Hills new"),
    );
    const tree = await ctx.call(control, "tree.get", {windowId});
    await ctx.call(control, "tab.reparent", {windowId, tabId: tree.at(-1).id, parentId: root.id});
    const leaf = tree.find(tab => tab.title === "Hills leaf");
    await ctx.call(control, "tab.reparent", {windowId, tabId: leaf.id, parentId: root.id});
    const page = await palette("#Hills root");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(await page.evaluate(`t("menuCloseBranch")`));
    await ctx.settle(200);
    await page.keyboard.press("Enter");
    await until("the window closed", async () => (await windowOf(id)) === null);
    await ctx.settle(2000);
    assert.deepEqual(await titles(id), []);
  });

  await soft("a tab dragged to another context's window is saved there, and no longer here", async () => {
    const from = await named("North", ["North one", "North two"]);
    const to = await named("South", ["South one"]);
    const [, moved] = await native(from.windowId);
    await control.evaluate(
      async (tabId, windowId) => {
        await browser.tabs.move(tabId, {windowId, index: -1});
      },
      moved.id,
      to.windowId,
    );
    await ctx.settle(1500);
    assert.deepEqual(await titles(from.id), ["North one"]);
    assert.deepEqual(await titles(to.id), ["South one", "North two"]);
    for (const write of await writes()) {
      assert.ok([...write.North, ...write.South].includes("North two"), "it is always saved somewhere");
    }
    await closeWindow(from.id, from.windowId);
    await closeWindow(to.id, to.windowId);
  });

  await soft("an older window that comes back changes nothing of what the context has", async () => {
    // Pages that change their own address and title when they load, as a site does that asks to log in again.
    const server = createServer((request, response) => {
      const title = new URL(request.url, "http://localhost").searchParams.get("title");
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(
        `<title>${title}</title><script>const again = () => { history.replaceState(0, "", "/login?" + Date.now()); document.title = "Log in"; };
        if (localStorage[document.title]) setTimeout(again, 300); localStorage[document.title] = 1;</script>`,
      );
    });
    await new Promise(done => server.listen(0, "127.0.0.1", done));
    try {
      const self = title => `http://127.0.0.1:${server.address().port}/?title=${encodeURIComponent(title)}`;
      const windowId = await control.evaluate(
        async urls => (await browser.windows.create({url: urls})).id,
        ["Rivers one", "Rivers two", "Rivers three", "Rivers four"].map(self),
      );
      await loaded(windowId, 4);
      const {id} = await ctx.call(control, "context.bind", {windowId, name: "Rivers"});
      await ctx.settle(1500);
      await ctx.call(control, "context.park", {windowId});

      // Once more with changes made while it was parked.
      const [one, two] = await stored(id);
      await ctx.call(control, "tab.name.set", {contextId: id, tabId: one.id, name: "Rhine"});
      await ctx.call(control, "tab.note.set", {contextId: id, tabId: two.id, note: "Book the ferry"});
      const parked = await ctx.call(control, "context.get", {contextId: id});
      await reopenClosedWindow();
      await until("the window is back", async () => (await windowOf(id)) !== null);
      await ctx.settle(2500);
      await closeWindow(id, await windowOf(id));
      assert.deepEqual(await ctx.call(control, "context.get", {contextId: id}), parked);
      const page = await palette("@Rivers");
      await ctx.shot(page, "newer-name-kept");
      await page.close();

      // The context goes on in a new window: tree, order, pins, folding, group, container, addresses and titles change.
      const {windowId: newer} = await ctx.call(control, "context.open", {contextId: id});
      await until("four tabs", async () => (await native(newer)).length === 4);
      const ids = (await ctx.call(control, "tree.get", {windowId: newer})).map(tab => tab.id);
      const change = (method, params) => ctx.call(control, method, {windowId: newer, ...params});
      const cookieStoreId = await control.evaluate(
        async () =>
          (await browser.contextualIdentities.create({name: "Boat", color: "blue", icon: "circle"})).cookieStoreId,
      );
      await change("tab.reopen-in-container", {tabIds: [ids[2]], containerId: cookieStoreId});
      await change("tab.place", {tabId: ids[1], targetId: ids[3], position: "after"});
      await change("tab.reparent", {tabId: ids[1], parentId: ids[3]});
      await change("tab.fold", {tabId: ids[3], folded: true});
      await change("tab.pin", {tabIds: [ids[0]], pinned: true});
      await change("group.create", {tabIds: [ids[2]], title: "Locks", color: "red"});
      const third = (await change("tree.get", {})).find(tab => tab.id === ids[3]).tabId;
      await control.evaluate(
        (tabId, url) => browser.tabs.update(tabId, {url}).then(() => {}),
        third,
        ctx.pageUrl("Rivers delta"),
      );
      await until("the new page", async () => (await native(newer)).some(tab => tab.title === "Rivers delta"));
      await ctx.settle(1500);
      await ctx.call(control, "context.park", {windowId: newer});
      const latest = await ctx.call(control, "context.get", {contextId: id});
      log("latest", latest);

      // The earlier window comes back. The user looks at each tab, whose page then changes by itself, and opens another.
      await ctx.refocus(control);
      await control.evaluate(async () => {
        const windows = (await browser.sessions.getRecentlyClosed()).filter(item => item.window);
        await browser.sessions.restore(windows[1].window.sessionId);
      });
      await until("the earlier window is back", async () => (await windowOf(id)) !== null);
      const earlier = await windowOf(id);
      await ctx.settle(1500);
      for (const tab of await native(earlier)) {
        await control.evaluate(tabId => browser.tabs.update(tabId, {active: true}).then(() => {}), tab.id);
        await ctx.settle(1200);
      }
      log("the earlier window shows", await native(earlier).then(tabs => tabs.map(tab => tab.title)));
      assert.ok((await native(earlier)).some(tab => tab.title === "Log in"));
      await open(earlier, ["Rivers new"]);
      await ctx.settle(12000);
      await closeWindow(id, earlier);
      const {tabs, savedAt: _, ...rest} = await ctx.call(control, "context.get", {contextId: id});
      const {tabs: latestTabs, savedAt: __, ...latestRest} = latest;
      assert.deepEqual(rest, latestRest);
      assert.deepEqual(
        tabs.filter(tab => tab.title !== "Rivers new"),
        latestTabs,
      );
      assert.equal(tabs.length, 5);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  await soft("closing the original of a tab that was copied to another context keeps it saved", async () => {
    const from = await named("Trains", ["Trains one", "Trains two"]);
    const to = await named("Boats", ["Boats one"]);
    const [, original] = await native(from.windowId);
    const [target] = await native(to.windowId);
    // What dragging a tab with Ctrl does.
    await ctx.inFirefox(`{
      const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const {tabTracker} = ExtensionParent.apiManager.global;
      tabTracker.getTab(${target.id}).ownerDocument.defaultView.gBrowser.duplicateTab(tabTracker.getTab(${original.id}));
      true;
    }`);
    await until("the copy", async () => (await native(to.windowId)).length === 2);
    await until("its page", async () => (await native(to.windowId))[1].title === "Trains two");
    const copy = (await native(to.windowId))[1];
    await control.evaluate(
      (tabId, url) => browser.tabs.update(tabId, {url}).then(() => {}),
      copy.id,
      ctx.pageUrl("Boats timetable"),
    );
    await ctx.settle(1500);
    await control.evaluate(tabId => browser.tabs.remove(tabId), original.id);
    await open(from.windowId, ["Trains three"]);
    await ctx.settle(2500);
    assert.deepEqual(await titles(from.id), ["Trains one", "Trains two", "Trains three"]);
    assert.deepEqual(await titles(to.id), ["Boats one", "Boats timetable"]);
    await closeWindow(from.id, from.windowId);
    await closeWindow(to.id, to.windowId);
  });

  log("failures", failures);
  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
