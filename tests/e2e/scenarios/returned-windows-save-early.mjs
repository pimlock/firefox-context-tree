import {createServer} from "node:http";

// A window bound to a context with no saved tabs is saved as soon as it has tabs, and again as pages load and titles
// arrive, so closing it at any moment keeps what was there: a reopened window (#163), also with a page that never
// finishes loading or sends its title late (#208), and an opened empty context (#162). The blank tab that an empty
// context opens with is never saved, and tabs opened after that wait are saved too (#161). No save drops a tab from its Firefox tab
// group because the group is not back yet. A page in a context's blank window does not replace the tabs saved from its
// other window, a page the user closed does not stay saved, and tabs closed long ago do not come back. Every save, and
// each way back, keeps the tabs' containers, and a deleted container does not take its tab along. A reopened window can
// be parked before its page loads.
export default async function returnedWindowsSaveEarly(ctx) {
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
  // /hang never finishes loading: its image gets no answer. /late sends its title after 2.5 s.
  const server = createServer(async (request, response) => {
    const {pathname, searchParams} = new URL(request.url, "http://localhost");
    if (pathname === "/image") return;
    const title = searchParams.get("title");
    response.writeHead(200, {"content-type": "text/html; charset=utf-8", "cache-control": "no-store"});
    response.write(`<!doctype html><!--${"x".repeat(2000)}-->`);
    if (pathname === "/late") await new Promise(done => setTimeout(done, 2500));
    response.end(`<title>${title}</title><h1>${title}</h1>${pathname === "/hang" ? '<img src="/image">' : ""}`);
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const url = (kind, title) => `http://127.0.0.1:${server.address().port}/${kind}?title=${encodeURIComponent(title)}`;

  try {
    const control = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
    const home = await control.evaluate(async () => (await browser.windows.getCurrent()).id);
    await ctx.call(control, "context.bind", {windowId: home, name: "Home base"});
    const until = async (what, check) => {
      for (let attempt = 0; attempt < 400; attempt++) {
        const value = await check();
        if (value) return value;
        await ctx.settle(25);
      }
      throw new Error(`Timed out: ${what}`);
    };
    const stored = async id =>
      (await ctx.call(control, "context.get", {contextId: id})).tabs.map(({title, url}) => ({title, url}));
    const windowOf = async id =>
      (await ctx.call(control, "context.list")).find(context => context.id === id)?.windowId ?? null;
    const native = windowId => control.evaluate(id => browser.tabs.query({windowId: id}), windowId);
    const closeWindow = async id => {
      const windowId = await windowOf(id);
      if (windowId === null) return;
      await control.evaluate(win => browser.windows.remove(win), windowId);
      await until("the window closed", async () => (await windowOf(id)) === null);
      await ctx.settle(300);
    };
    const reopenClosedWindow = async () => {
      await ctx.refocus(control);
      const tabId = await control.evaluate(async () => (await browser.tabs.getCurrent()).id);
      const {connection} = ctx.browser;
      const {result: chrome} = await connection.send("browsingContext.getTree", {"moz:scope": "chrome"});
      const {result: reply} = await connection.send("script.evaluate", {
        expression: `{
          const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
          const win = ExtensionParent.apiManager.global.tabTracker.getTab(${tabId}).ownerDocument.defaultView;
          win.document.getElementById("History:UndoCloseWindow").doCommand();
        }`,
        target: {context: chrome.contexts[0].context},
        awaitPromise: false,
      });
      assert.notEqual(reply.type, "exception", JSON.stringify(reply.exceptionDetails));
    };
    // Counts how often the background writes the contexts.
    await control.evaluate(() => {
      window.contextWrites = 0;
      window.contextSaves = [];
      browser.storage.onChanged.addListener(changes => {
        if (!changes["contexts.v1"]) return;
        window.contextWrites++;
        window.contextSaves.push(changes["contexts.v1"].newValue);
      });
    });
    const writes = () => control.evaluate(() => window.contextWrites);

    // Every save of a context so far, and its saved state now, as "title:group < parent".
    const grouped = (tabs, groups = []) =>
      tabs.map(({title, parentId, groupId}) => {
        const parent = tabs.find(tab => tab.id === parentId);
        const group = groupId && groups.find(({id}) => id === groupId);
        return [title, groupId && `:${group?.title} ${group?.color} ${group?.note}`, parent && ` < ${parent.title}`]
          .filter(Boolean)
          .join("");
      });
    const saves = async id =>
      (await control.evaluate(contextId => window.contextSaves.map(all => all[contextId]).filter(Boolean), id)).map(
        ({tabs, groups}) => grouped(tabs, groups),
      );

    // A named window with these pages, emptied by closing it as one branch and brought back by Firefox.
    const returned = async (name, pages, group) => {
      const windowId = await control.evaluate(
        async urls => (await browser.windows.create({url: urls, focused: false})).id,
        pages.map(page => page.url),
      );
      await until(`${name}'s titles`, async () =>
        (await native(windowId)).every(
          (tab, i) => tab.title === (pages[i].title || tab.title) && tab.url === pages[i].url,
        ),
      );
      const tree = await ctx.call(control, "tree.get", {windowId});
      for (const node of tree.slice(1)) {
        await ctx.call(control, "tab.reparent", {windowId, tabId: node.id, parentId: tree[0].id});
      }
      if (group) {
        const {id: groupId} = await ctx.call(control, "group.create", {
          windowId,
          tabIds: tree.map(node => node.id),
          ...group,
        });
        await ctx.call(control, "group.note.set", {windowId, groupId, note: "Book"});
      }
      const {id} = await ctx.call(control, "context.bind", {windowId, name});
      const before = await stored(id);
      await ctx.call(control, "tab.close", {
        windowId,
        contextId: id,
        tabIds: [tree[0].id],
        includeDescendants: true,
      });
      await until(`${name}'s window closed`, async () => (await windowOf(id)) === null);
      assert.deepEqual(await stored(id), []);
      await ctx.settle(300);
      await reopenClosedWindow();
      await until(`${name}'s window is back`, async () => (await windowOf(id)) !== null);
      return {id, before};
    };
    const page = (kind, title) => ({title, url: url(kind, title)});
    for (const [name, pages, wait] of [
      ["Oscar", [page("page", "Oscar root"), {title: "", url: "about:blank"}], 0],
      ["Papa", [page("late", "Papa root"), page("page", "Papa leaf")], 0],
      ["Quebec", [page("late", "Quebec root"), page("page", "Quebec leaf")], 3000],
      ["Romeo", [page("hang", "Romeo board"), page("page", "Romeo leaf")], 0],
      ["Sierra", [page("hang", "Sierra board"), page("page", "Sierra leaf")], 13000],
      ["Tango", Array.from({length: 12}, (_, i) => page("page", `Tango ${i + 1}`)), 3000],
    ]) {
      await soft(`${name}: a reopened window closed after ${wait} ms keeps its tabs`, async () => {
        const start = await writes();
        const {id, before} = await returned(name, pages);
        await ctx.settle(wait);
        const count = (await writes()) - start;
        await closeWindow(id);
        const saved = await stored(id);
        log(`${name} after ${wait} ms`, {saved, writes: count});
        assert.deepEqual(saved, before);
        // Naming the window and emptying the context write once each.
        assert.ok(count <= 6, `${count} writes`);
      });
    }

    for (const wait of [0, 3000]) {
      await soft(`every save of a reopened window keeps its tab group (closed after ${wait} ms)`, async () => {
        const name = `Uniform ${wait}`;
        const pages = [page("late", `${name} root`), page("page", `${name} one`), page("page", `${name} two`)];
        const {id} = await returned(name, pages, {title: "Trip", color: "red"});
        await ctx.settle(wait);
        await closeWindow(id);
        const all = (await saves(id)).filter(tabs => tabs.length);
        log(`${name}: saves`, all);
        const [root] = pages;
        const group = ":Trip red Book";
        const expected = pages.map(({title}, i) => `${title}${group}${i ? ` < ${root.title}` : ""}`);
        // The first save is from naming the window. The others are from after it came back.
        assert.ok(all.length > 1);
        for (const saved of all) assert.deepEqual(saved, expected);
      });
    }

    await soft("a reopened window parked before its page loads keeps its pages and titles", async () => {
      const {id, before} = await returned("Parked early", [page("late", "Early root"), page("page", "Early leaf")]);
      await ctx.call(control, "context.park", {windowId: await windowOf(id)});
      assert.equal(await windowOf(id), null);
      assert.deepEqual(await stored(id), before);
    });

    await soft("every save and each way back keeps the tabs' containers", async () => {
      const [personal, work] = await control.evaluate(async () => {
        const stores = [];
        for (const [name, color] of [
          ["Early personal", "blue"],
          ["Early work", "orange"],
        ]) {
          const identity = await browser.contextualIdentities.create({name, color, icon: "briefcase"});
          stores.push(identity.cookieStoreId);
        }
        return stores;
      });
      const pages = [page("late", "Contained root"), page("page", "Contained leaf")];
      const windowId = await control.evaluate(
        async ({pages, stores}) => {
          const win = await browser.windows.create({url: pages[0].url, cookieStoreId: stores[0], focused: false});
          await browser.tabs.create({windowId: win.id, url: pages[1].url, cookieStoreId: stores[1], active: false});
          return win.id;
        },
        {pages, stores: [personal, work]},
      );
      const loaded = win => async () => {
        const tabs = await native(win);
        return tabs.length === 2 && tabs.every((tab, i) => tab.title === pages[i].title && tab.status === "complete");
      };
      await until("the contained pages", loaded(windowId));
      const [root, leaf] = await ctx.call(control, "tree.get", {windowId});
      await ctx.call(control, "tab.reparent", {windowId, tabId: leaf.id, parentId: root.id});
      const {id} = await ctx.call(control, "context.bind", {windowId, name: "Contained"});
      const stores = tabs => tabs.map(tab => tab.cookieStoreId);
      const savedStores = async () => stores((await ctx.call(control, "context.get", {contextId: id})).tabs);
      const both = [personal, work];
      assert.deepEqual(await savedStores(), both);
      const close = async () => {
        await ctx.settle(500);
        await ctx.call(control, "tab.close", {
          windowId: await windowOf(id),
          tabIds: [root.id],
          includeDescendants: true,
        });
        await until("the contained window closed", async () => (await windowOf(id)) === null);
        assert.deepEqual(await savedStores(), []);
      };
      for (const back of ["undo", "undo into the reopened context", "Reopen Closed Window"]) {
        await close();
        if (back === "Reopen Closed Window") {
          await ctx.settle(300);
          await reopenClosedWindow();
          await until(back, async () => (await windowOf(id)) !== null);
        } else {
          if (back !== "undo") await ctx.call(control, "context.open", {contextId: id});
          await ctx.call(control, "branch.undo");
        }
        await until(`the pages after ${back}`, loaded(await windowOf(id)));
        assert.deepEqual(stores(await native(await windowOf(id))), both, back);
        assert.deepEqual(await savedStores(), both, back);
      }
      const all = await control.evaluate(
        contextId => window.contextSaves.map(items => items[contextId]?.tabs).filter(tabs => tabs?.length),
        id,
      );
      for (const tabs of all) assert.deepEqual(stores(tabs), both);

      await close();
      await control.evaluate(store => browser.contextualIdentities.remove(store).then(() => {}), work);
      const {windowId: restored} = await ctx.call(control, "branch.undo");
      await until("both pages without the deleted container", loaded(restored));
      assert.deepEqual(stores(await native(restored)), [personal, "firefox-default"]);
      assert.deepEqual(await stored(id), pages);
      await closeWindow(id);
    });

    // An empty context, opened from the palette's list with Enter.
    const openEmpty = async name => {
      const {id} = await ctx.call(control, "context.import", {
        name,
        containers: [],
        tabs: [
          {
            id: "1",
            parentId: null,
            title: "Gone",
            url: url("page", "Gone"),
            active: true,
            pinned: false,
            folded: false,
            containerId: null,
          },
        ],
      });
      const [{id: tabId}] = (await ctx.call(control, "context.get", {contextId: id})).tabs;
      await ctx.call(control, "tab.close", {contextId: id, windowId: null, tabIds: [tabId]});
      await ctx.refocus(control);
      const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
      await ctx.paletteLoaded(palette);
      await palette.evaluate(() => {
        window.close = () => {};
      });
      await palette.keyboard.type(`@${name}`);
      await ctx.settle(300);
      await palette.keyboard.press("Enter");
      const windowId = await until(`${name} opened`, () => windowOf(id));
      await palette.close();
      const [blank] = await native(windowId);
      return {id, windowId, blank};
    };
    const load = (tabId, address) =>
      control.evaluate(({id, url}) => browser.tabs.update(id, {url}).then(() => {}), {id: tabId, url: address});
    const create = (windowId, address) =>
      control.evaluate(options => browser.tabs.create(options).then(tab => tab.id), {
        windowId,
        active: false,
        ...(address && {url: address}),
      });

    for (const wait of [0, 3000, 13000]) {
      await soft(`a page opened beside the blank tab is saved alone (closed after ${wait} ms)`, async () => {
        const {id, windowId} = await openEmpty(`Beside ${wait}`);
        const beside = page("page", `Beside page ${wait}`);
        await create(windowId, beside.url);
        await until("the page's title", async () => (await native(windowId)).some(tab => tab.title === beside.title));
        // The save that follows a title waits up to 250 ms.
        await ctx.settle(Math.max(wait, 400));
        await closeWindow(id);
        assert.deepEqual(await stored(id), [beside]);
      });
      await soft(`a first page that never finishes loading is saved (closed after ${wait} ms)`, async () => {
        const {id, windowId, blank} = await openEmpty(`Board ${wait}`);
        const board = page("hang", `Live board ${wait}`);
        await load(blank.id, board.url);
        await until("the page", async () => (await native(windowId))[0].url === board.url);
        await ctx.settle(wait || 100);
        await closeWindow(id);
        const saved = await stored(id);
        log(`first page that never finishes, after ${wait} ms`, saved);
        assert.deepEqual(wait ? saved : saved.map(tab => tab.url), wait ? [board] : [board.url]);
      });
    }
    await soft("a first page that sends its title late is saved with it", async () => {
      const {id, windowId, blank} = await openEmpty("Late title");
      const late = page("late", "Late page");
      await load(blank.id, late.url);
      await until("the page", async () => (await native(windowId))[0].url === late.url);
      await until("the first save", async () => (await stored(id)).length === 1);
      log("saved before the title arrived", await stored(id));
      await ctx.settle(3500);
      await closeWindow(id);
      assert.deepEqual(await stored(id), [late]);
    });
    await soft("after the wait, later tabs are saved in one write (#161)", async () => {
      const {id, windowId, blank} = await openEmpty("Settled");
      const first = page("page", "Settled page");
      await load(blank.id, first.url);
      await until("the page is saved", async () => (await stored(id))[0]?.title === first.title);
      // Auto-save takes over half a second after the wait. A tab that opens just then is saved before its page is there,
      // and once more with it.
      await ctx.settle(12500);
      const before = await writes();
      await create(windowId, url("page", "Settled later"));
      await ctx.settle(1500);
      assert.equal(await writes(), before + 1);
      assert.deepEqual(await stored(id), [first, page("page", "Settled later")]);
      await closeWindow(id);
    });

    // The ordinary windows bound to a context, oldest first.
    const windowsOf = async id =>
      (await ctx.call(control, "window.list")).filter(win => win.contextId === id).map(win => win.id);
    const trip = async name => {
      const pages = Array.from({length: 4}, (_, i) => page("page", `${name} ${i + 1}`));
      const windowId = await control.evaluate(
        async urls => (await browser.windows.create({url: urls, focused: false})).id,
        pages.map(({url: address}) => address),
      );
      await until(`${name} loaded`, async () =>
        (await native(windowId)).every((tab, i) => tab.title === pages[i].title),
      );
      const tree = await ctx.call(control, "tree.get", {windowId});
      for (const node of tree.slice(1))
        await ctx.call(control, "tab.reparent", {windowId, tabId: node.id, parentId: tree[0].id});
      const {id} = await ctx.call(control, "context.bind", {windowId, name});
      return {id, windowId, pages, rootId: tree[0].id, lastId: tree.at(-1).id};
    };
    const closeBranch = async ({windowId, rootId}) => {
      await ctx.call(control, "tab.close", {windowId, tabIds: [rootId], includeDescendants: true});
      await ctx.settle(500);
    };
    for (const [wait, blankFirst] of [
      [500, true],
      [500, false],
      [12000, true],
    ]) {
      const name = `Trip ${wait} ${blankFirst ? "a" : "b"}`;
      await soft(`${name}: a page in the blank window keeps the tabs saved from the other window`, async () => {
        const context = await trip(name);
        await closeBranch(context);
        const {windowId: blankWindow} = await ctx.call(control, "context.open", {contextId: context.id});
        const [blank] = await native(blankWindow);
        await reopenClosedWindow();
        await until("both windows", async () => (await windowsOf(context.id)).length === 2);
        await until("the tabs are saved", async () => (await stored(context.id)).length === 4);
        await ctx.settle(wait);
        await load(blank.id, page("page", `${name} other`).url);
        // An auto-save comes half a second after the page, or later on a busy computer.
        const isOther = tab => tab.title === `${name} other`;
        await until("the page is saved", async () => (await stored(context.id)).some(isOther));
        const reopened = (await windowsOf(context.id)).find(id => id !== blankWindow);
        for (const id of blankFirst ? [blankWindow, reopened] : [reopened, blankWindow]) {
          await control.evaluate(win => browser.windows.remove(win), id);
          await ctx.settle(500);
        }
        // The page joins them (#161).
        assert.deepEqual(await stored(context.id), [...context.pages, page("page", `${name} other`)]);
      });
    }
    for (const [name, wait, pageFirst] of [
      ["Late return a", 2000, true],
      ["Late return b", 12000, false],
    ]) {
      await soft(`${name}: tabs that come back after a page was saved in the context are saved too`, async () => {
        const context = await trip(name);
        await closeBranch(context);
        const {windowId: pageWindow} = await ctx.call(control, "context.open", {contextId: context.id});
        const other = page("page", `${name} other`);
        const [blank] = await native(pageWindow);
        await load(blank.id, other.url);
        await until("the page is saved", async () => (await stored(context.id))[0]?.title === other.title);
        await reopenClosedWindow();
        await until("both windows", async () => (await windowsOf(context.id)).length === 2);
        await ctx.settle(wait);
        const reopened = (await windowsOf(context.id)).find(id => id !== pageWindow);
        for (const id of pageFirst ? [pageWindow, reopened] : [reopened, pageWindow]) {
          await control.evaluate(win => browser.windows.remove(win), id);
          await ctx.settle(500);
        }
        const saved = await stored(context.id);
        log(`${name}: saved`, saved);
        assert.deepEqual(
          saved.filter(tab => tab.title !== other.title),
          context.pages,
        );
        assert.equal(saved.length, 5);
      });
    }
    for (const address of [url("page", "Closed on purpose"), undefined]) {
      await soft(`${address ? "a page" : "a new tab"} closed by the user does not stay saved`, async () => {
        const {id, windowId, blank} = await openEmpty(`Closed ${address ? "page" : "new tab"}`);
        const opened = await create(windowId, address);
        await until("it is saved", async () => (await stored(id)).length === 1);
        await control.evaluate(tab => browser.tabs.remove(tab), opened);
        await until("it is no longer saved", async () => (await stored(id)).length === 0);
        await ctx.settle(11000);
        const next = page("page", `After ${address ? "page" : "new tab"}`);
        await load(blank.id, next.url);
        await until("the next page is saved", async () => (await stored(id))[0]?.title === next.title);
        await closeWindow(id);
        assert.deepEqual(await stored(id), [next]);
      });
    }
    await soft("a tab closed long ago does not come back with a reopened window", async () => {
      const context = await trip("Ghost");
      await closeBranch(context);
      const {windowId} = await ctx.call(control, "branch.undo");
      // Firefox reopens a window that closes before its pages load with an empty tab.
      await until("the pages are back", async () => {
        const tabs = await native(windowId);
        return (
          tabs.length === 4 && tabs.every((tab, i) => tab.title === context.pages[i].title && tab.status === "complete")
        );
      });
      await ctx.settle(500);
      await ctx.call(control, "tab.close", {windowId, tabIds: [context.lastId]});
      await ctx.call(control, "context.park", {windowId});
      const {tabs} = await ctx.call(control, "context.get", {contextId: context.id});
      assert.equal(tabs.length, 3);
      await ctx.call(control, "tab.close", {contextId: context.id, windowId: null, tabIds: tabs.map(tab => tab.id)});
      assert.deepEqual(await stored(context.id), []);
      await reopenClosedWindow();
      await until("the window is saved", async () => (await stored(context.id)).length > 0);
      await ctx.settle(1500);
      await closeWindow(context.id);
      assert.deepEqual(await stored(context.id), context.pages.slice(0, 3));
    });

    await ctx.refocus(control);
    const list = await ctx.openExtensionPage("contexts.html#contexts", {width: 900, height: 600});
    await ctx.paletteLoaded(list);
    await list.keyboard.type("Sierra");
    await ctx.settle(300);
    await ctx.shot(list, "never-loading-page-kept");
    await list.close();

    log("failures", failures);
    assert.deepEqual(failures, []);
    assert.deepEqual(ctx.consoleErrors, []);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
