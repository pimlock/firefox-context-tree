// Closing tabs doesn't lose a context's saved tabs. Closing the last open tab from the palette's tab results keeps the
// saved ones, which the palette then lists (#212). When Close branch empties the context, the saved tabs that weren't
// open are saved again with the branch, whether Undo close branch or Firefox's Reopen Closed Window brings it back, and
// they aren't opened (#213).
export default async function keepSavedTabs(ctx) {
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
  const home = await control.evaluate(async () => (await browser.windows.getCurrent()).id);
  await ctx.call(control, "context.bind", {windowId: home, name: "Home base"});
  await control.evaluate(() => browser.storage.local.set({"searchIncludeSavedContexts.v1": true}));
  const message = (key, ...args) => control.evaluate(`t(${[key, ...args].map(arg => JSON.stringify(arg)).join(", ")})`);
  const plural = (key, count) => control.evaluate(`tp(${JSON.stringify(key)}, ${count})`);
  const windowOf = async id =>
    (await ctx.call(control, "context.list")).find(context => context.id === id)?.windowId ?? null;
  const native = windowId => control.evaluate(id => browser.tabs.query({windowId: id}), windowId);
  const titles = async windowId => (await native(windowId)).map(tab => tab.title);
  const closed = id => until("the window closed", async () => (await windowOf(id)) === null);
  const store = await control.evaluate(
    async () =>
      (await browser.contextualIdentities.create({name: "Travel", color: "orange", icon: "briefcase"})).cookieStoreId,
  );

  // The saved record, without what changes each time: times, and the IDs of groups.
  const record = async id => {
    const {tabs, groups = [], note} = await ctx.call(control, "context.get", {contextId: id});
    const group = tab => groups.find(item => item.id === tab.groupId);
    return {
      note: note ?? "",
      tabs: tabs.map(tab => ({
        id: tab.id,
        parentId: tab.parentId ?? null,
        title: tab.title,
        url: tab.url,
        label: tab.label ?? null,
        note: tab.note ?? "",
        pinned: tab.pinned === true,
        folded: tab.folded === true,
        active: tab.active === true,
        cookieStoreId: tab.cookieStoreId,
        group: group(tab) ? [group(tab).title, group(tab).color, group(tab).note] : null,
      })),
    };
  };

  // Ticket (pinned)
  // └─ Plan
  //    ├─ Hotels, closed below
  //    │  └─ Lake hotel
  //    ├─ Ferries, closed below: in a container and the group "Travel"
  //    └─ Trains: in the group "Travel"
  // Packing, closed below
  const trip = async name => {
    const page = title => ({title: `${name} ${title}`, url: ctx.pageUrl(`${name} ${title}`)});
    const pages = ["ticket", "plan", "hotels", "lake hotel", "ferries", "trains", "packing"].map(page);
    const windowId = await control.evaluate(
      async ({pages: list, cookieStoreId}) => {
        const win = await browser.windows.create({url: list[0].url, focused: false});
        for (const [index, {url}] of list.slice(1).entries()) {
          await browser.tabs.create({windowId: win.id, url, active: false, ...(index === 3 && {cookieStoreId})});
        }
        return win.id;
      },
      {pages, cookieStoreId: store},
    );
    await until(`${name} loaded`, async () =>
      (await native(windowId)).every((tab, i) => tab.title === pages[i]?.title && tab.status === "complete"),
    );
    const ids = (await ctx.call(control, "tree.get", {windowId})).map(tab => tab.id);
    const [ticket, plan, hotels, lake, ferries, trains, packing] = ids;
    await ctx.call(control, "tab.pin", {windowId, tabIds: [ticket], pinned: true});
    for (const [tabId, parentId] of [
      [plan, ticket],
      [hotels, plan],
      [lake, hotels],
    ])
      await ctx.call(control, "tab.reparent", {windowId, tabId, parentId});
    const group = await ctx.call(control, "group.create", {
      windowId,
      tabIds: [ferries, trains],
      title: "Travel",
      color: "red",
    });
    await ctx.call(control, "group.note.set", {windowId, groupId: group.id, note: "Book early"});
    await ctx.call(control, "tab.name.set", {windowId, tabId: hotels, name: `${name} beds`});
    await ctx.call(control, "tab.note.set", {windowId, tabId: ferries, note: "Two bikes"});
    await ctx.call(control, "tab.reparent", {windowId, tabId: ferries, parentId: null});
    const {id} = await ctx.call(control, "context.bind", {windowId, name});
    const saved = await record(id);
    assert.equal(saved.tabs.length, 7);
    // Firefox's own way of closing a tab, which leaves the saved ones as they are.
    const closing = [hotels, ferries, packing];
    const tree = await ctx.call(control, "tree.get", {windowId});
    await control.evaluate(
      list => browser.tabs.remove(list),
      tree.filter(tab => closing.includes(tab.id)).map(tab => tab.tabId),
    );
    await until("four tabs are open", async () => (await native(windowId)).length === 4);
    await ctx.settle(300);
    assert.deepEqual(await record(id), saved);
    const open = [pages[0], pages[1], pages[3], pages[5]].map(({title}) => title);
    return {id, name, windowId, saved, open, ticket, lake, trains, packing};
  };

  const openPalette = async query => {
    await ctx.refocus(control);
    const page = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
    await ctx.paletteLoaded(page);
    await page.evaluate(() => {
      window.close = () => {};
    });
    await page.keyboard.type(query);
    await ctx.settle(300);
    return page;
  };
  const labels = page =>
    page.$$eval("#results [role=option] .label", items => items.map(item => item.textContent.trim()));
  const closeResult = async page => {
    await page.keyboard.down("Shift");
    await page.keyboard.press("Delete");
    await page.keyboard.up("Shift");
  };
  const closeBranch = async ({name, id}) => {
    const palette = await openPalette(`#${name} ticket`);
    await palette.keyboard.press("ArrowRight");
    await palette.keyboard.type(await message("menuCloseBranch"));
    await ctx.settle(200);
    await palette.keyboard.press("Enter");
    await closed(id);
    await until("the message", async () => (await ctx.text(palette, "#status")) !== "");
    assert.deepEqual((await record(id)).tabs, []);
    await palette.close();
    await ctx.settle(500);
  };
  const back = {
    "Undo close branch": async () => {
      const palette = await openPalette(`>${await message("commandUndo")}`);
      await palette.keyboard.press("Enter");
      await ctx.settle(500);
      await palette.close().catch(() => {});
    },
    "Reopen Closed Window": async () => {
      await ctx.refocus(control);
      const tabId = await control.evaluate(async () => (await browser.tabs.getCurrent()).id);
      await ctx.inFirefox(`{
        const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
        const win = ExtensionParent.apiManager.global.tabTracker.getTab(${tabId}).ownerDocument.defaultView;
        win.document.getElementById("History:UndoCloseWindow").doCommand();
        true;
      }`);
    },
  };
  const isBack = async ({id, open}) => {
    await until("the window is back", async () => (await windowOf(id)) !== null);
    // Firefox reopens a window that closes before its pages load with an empty tab.
    await until("its tabs", async () => {
      const tabs = await native(await windowOf(id));
      return open.every(title => tabs.some(tab => tab.title === title && tab.status === "complete"));
    });
    await ctx.settle(500);
  };
  const closeWindow = async id => {
    await control.evaluate(win => browser.windows.remove(win), await windowOf(id));
    await closed(id);
    await ctx.settle(300);
  };

  await soft("closing the last open tabs from tab results keeps and lists the saved tabs", async () => {
    const context = await trip("Alps");
    const palette = await openPalette("#Alps");
    // The last one closes with nothing else open in its window.
    for (let left = context.open.length; left; left--) {
      const [first] = await labels(palette);
      assert.ok(context.open.includes(first), first);
      if (left === 1) await ctx.shot(palette, "last-open-tab-in-results");
      await closeResult(palette);
      if (left > 1) await until("the tab closed", async () => (await native(context.windowId)).length === left - 1);
      else await closed(context.id);
      await ctx.settle(500);
      assert.equal(await ctx.text(palette, "#status"), await plural("sidebarClosedTabs", 1));
      assert.match(await ctx.focused(palette), /^input#search/);
    }
    await ctx.shot(palette, "saved-tabs-after-last-tab-closed");
    assert.deepEqual(await record(context.id), context.saved);
    assert.deepEqual((await labels(palette)).sort(), context.saved.tabs.map(tab => tab.title).sort());
    // One press too many doesn't remove a saved tab.
    await closeResult(palette);
    await ctx.settle(500);
    assert.deepEqual(await record(context.id), context.saved);
    await palette.close();
    await back["Reopen Closed Window"]();
    await until("the window is back", async () => (await windowOf(context.id)) !== null);
    await ctx.settle(1500);
    assert.equal((await native(await windowOf(context.id))).length, 1);
    await closeWindow(context.id);
    assert.deepEqual(await record(context.id), context.saved, "also after Reopen Closed Window");

    // One press too many doesn't remove a saved tab of another context either, nor the page that Forecast has saved. An
    // auto-save has replaced the page it was named with by the one it went to (#161), so that one matches the search too.
    const windowId = await control.evaluate(
      async url => (await browser.windows.create({url, focused: false})).id,
      ctx.pageUrl("Rain"),
    );
    const shows = title => until(title, async () => (await titles(windowId))[0] === title);
    await shows("Rain");
    const {id: other} = await ctx.call(control, "context.bind", {windowId, name: "Forecast"});
    await control.evaluate(({id, url}) => browser.tabs.update(id, {url}).then(() => {}), {
      id: (await native(windowId))[0].id,
      url: ctx.pageUrl("Alps weather"),
    });
    await shows("Alps weather");
    await until("it is saved", async () => (await record(other)).tabs[0].title === "Alps weather");
    const forecast = await record(other);
    const mixed = await openPalette("#Alps");
    assert.equal((await labels(mixed))[0], "Alps weather");
    await closeResult(mixed);
    await closed(other);
    await ctx.settle(500);
    await ctx.shot(mixed, "saved-tab-of-another-context");
    const highlighted = (await ctx.text(mixed, "#results [aria-selected=true] .label")).trim();
    assert.ok(
      [...context.saved.tabs, ...forecast.tabs].some(tab => tab.title === highlighted),
      highlighted,
    );
    await closeResult(mixed);
    await ctx.settle(500);
    assert.deepEqual(await record(context.id), context.saved, "one press too many");
    assert.deepEqual(await record(other), forecast, "one press too many, on the other context");
    await mixed.close();
  });

  for (const [way, bring] of Object.entries(back)) {
    const name = way === "Undo close branch" ? "Lakes" : "Coast";
    await soft(`${way} saves the tabs that weren't open too, and doesn't open them`, async () => {
      const context = await trip(name);
      // Every open tab is in the branch.
      await ctx.call(control, "group.remove", {windowId: context.windowId, tabIds: [context.trains]});
      await ctx.call(control, "tab.reparent", {
        windowId: context.windowId,
        tabId: context.trains,
        parentId: context.ticket,
      });
      for (const round of [1, 2]) {
        await closeBranch(context);
        if (round === 1) {
          const palette = await openPalette(`@${name}`);
          await ctx.shot(palette, `${name}-emptied`);
          await palette.close();
        }
        await bring();
        await isBack(context);
        if (round === 2) await ctx.settle(11000);
        assert.deepEqual((await titles(await windowOf(context.id))).sort(), [...context.open].sort());
        const saved = await record(context.id);
        // The tab that left the group is where it is now. The others are as they were saved.
        const others = tabs => tabs.filter(tab => tab.id !== context.trains).map(tab => ({...tab, active: null}));
        assert.deepEqual(others(saved.tabs), others(context.saved.tabs), `round ${round}`);
        assert.equal(saved.tabs.find(tab => tab.id === context.trains).parentId, context.ticket);
        assert.equal(saved.tabs.length, 7);
        assert.equal(saved.tabs.filter(tab => tab.active).length, 1);
      }
      await closeWindow(context.id);
      const palette = await openPalette(`@${name}`);
      await ctx.shot(palette, `${name}-saved-again`);
      await palette.close();
      // Opened from the palette, the context has them all.
      const {windowId} = await ctx.call(control, "context.open", {contextId: context.id});
      await until("seven tabs", async () => (await native(windowId)).length === 7);
      await closeWindow(context.id);
    });

    await soft(`${way} doesn't bring back a tab closed since`, async () => {
      const context = await trip(`${name} two`);
      await ctx.call(control, "group.remove", {windowId: context.windowId, tabIds: [context.trains]});
      await ctx.call(control, "tab.reparent", {
        windowId: context.windowId,
        tabId: context.trains,
        parentId: context.ticket,
      });
      await closeBranch(context);
      await bring();
      await isBack(context);
      const {tabId} = (await ctx.call(control, "tree.get", {windowId: await windowOf(context.id)})).find(
        tab => tab.id === context.lake,
      );
      if (way === "Reopen Closed Window") {
        await control.evaluate(id => browser.tabs.remove(id), tabId);
        await until("it is no longer saved", async () => (await record(context.id)).tabs.length === 6);
      }
      await closeWindow(context.id);
      const palette = await openPalette(`#${name} two packing`);
      await palette.keyboard.press("ArrowRight");
      await palette.keyboard.type(await message("paletteRemoveSavedTab"));
      await ctx.settle(200);
      await palette.keyboard.press("Enter");
      await until("the message", async () => (await ctx.text(palette, "#status")) !== "");
      await palette.close();
      const left = (await record(context.id)).tabs;
      assert.equal(
        left.some(tab => tab.id === context.packing),
        false,
      );
      await ctx.call(control, "context.open", {contextId: context.id});
      // Ferries was closed when Trains went under Ticket, so it was saved between Ticket's children. It opens with them,
      // and the strip has the tree's order now: after the whole branch, where the sidebar shows it. Nothing else changes.
      const shown = parentId => left.filter(tab => tab.parentId === parentId).flatMap(tab => [tab, ...shown(tab.id)]);
      const order = shown(null).map(tab => tab.id);
      // The auto-save with that order can take some seconds on a busy computer.
      const isSaved = async () => (await record(context.id)).tabs.map(tab => tab.id).join() === order.join();
      await until("the tree's order is saved", isSaved).catch(() => {});
      const saved = (await record(context.id)).tabs.map(tab => ({...tab, active: null, group: null}));
      assert.deepEqual(
        saved,
        shown(null).map(tab => ({...tab, active: null, group: null})),
      );
      const strip = await ctx.call(control, "tree.get", {windowId: await windowOf(context.id)});
      assert.deepEqual(
        strip.map(tab => tab.id),
        shown(null).map(tab => tab.id),
      );
      await closeWindow(context.id);
    });
  }

  log("failures", failures);
  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
