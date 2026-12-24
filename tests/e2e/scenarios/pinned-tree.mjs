// A pinned tab leaves its unpinned branch however it is pinned, and goes back when it is unpinned (#347). Tabs that come
// back go where the tree shows them (#352), and a tab from another window lands between two rows (#342).
export default async function pinnedTree(ctx) {
  const {assert} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 300, height: 620});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params = {}) => ctx.call(sidebar, method, {windowId, ...params});
  const ids = {};
  const open = async (name, parent) => {
    ids[name] = (await call("tab.open", {url: ctx.pageUrl(name), active: false, parentId: ids[parent]})).id;
  };
  // The strip as "Title*<Parent", and "wrong order" when the tree has another one.
  const strip = async (id = windowId) => {
    const tree = await ctx.call(sidebar, "tree.get", {windowId: id});
    const walk = parentId => tree.filter(tab => tab.parentId === parentId).flatMap(tab => [tab, ...walk(tab.id)]);
    const shown = walk(null);
    const order = [...shown.filter(tab => tab.pinned), ...shown.filter(tab => !tab.pinned)];
    const title = parentId => tree.find(tab => tab.id === parentId).title;
    const text = tree
      .filter(tab => /^[A-Z]\w+$/.test(tab.title))
      .map(tab => `${tab.title}${tab.pinned ? "*" : ""}${tab.parentId ? `<${title(tab.parentId)}` : ""}`);
    return `${text.join(" ")}${order.every((tab, index) => tab === tree[index]) ? "" : " (wrong order)"}`;
  };
  const shows = async (what, expected, id) => {
    let last;
    for (let i = 0; i < 80; i++) {
      last = await strip(id);
      if (last === expected) return ctx.log(what, last);
      await ctx.settle(100);
    }
    await ctx.shot(sidebar, "failed");
    assert.equal(last, expected, what);
  };
  const row = name => `#tree [data-tab-id="${ids[name]}"] > .row`;
  const menu = async (name, label) => {
    await ctx.settle(500);
    await ctx.contextMenu(sidebar, row(name));
    const item = await sidebar.evaluateHandle(
      text => [...document.querySelectorAll("#tab-menu button")].find(button => button.textContent === text),
      label,
    );
    await item.click();
  };
  const own = await sidebar.evaluate(async () => (await browser.tabs.getCurrent()).id);
  const inFirefox = code =>
    ctx.inFirefox(`(() => {
      const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const {tabTracker} = ExtensionParent.apiManager.global;
      const win = tabTracker.getTab(${own}).ownerDocument.defaultView;
      ${code}
      return true;
    })()`);

  for (const [name, parent] of [["Root"], ["Docs", "Root"], ["Page", "Docs"], ["Last", "Root"], ["End"]]) {
    await open(name, parent);
  }
  const whole = "Root Docs<Root Page<Docs Last<Root End";
  const pinned = "Docs* Page<Docs Root Last<Root End";
  await shows("a branch", whole);
  await sidebar.waitForSelector(row("End"));
  await menu("Docs", "Pin tab");
  await shows("pinned from the menu", pinned);
  await sidebar.waitForFunction(id => document.querySelector(`#tree > [data-tab-id="${id}"]`), {}, ids.Docs);
  await ctx.settle(300);
  await ctx.shot(sidebar, "pinned");
  await menu("Docs", "Unpin tab");
  await shows("unpinned from the menu", whole);
  const native = async name => (await call("tree.get")).find(tab => tab.id === ids[name]).tabId;
  await inFirefox(`win.gBrowser.pinTab(tabTracker.getTab(${await native("Docs")}));`);
  await shows("pinned from Firefox's tab strip", pinned);
  await inFirefox(`win.gBrowser.unpinTab(tabTracker.getTab(${await native("Docs")}));`);
  await shows("unpinned from Firefox's tab strip", whole);

  await call("tab.pin", {tabId: ids.Docs, pinned: true});
  const reply = await sidebar.evaluate(params => browser.runtime.sendMessage({v: 1, method: "tab.reparent", params}), {
    windowId,
    tabId: ids.Docs,
    parentId: ids.Root,
  });
  assert.deepEqual([reply.ok, reply.code], [false, "pinnedParent"]);
  await shows("a refused parent changes nothing", pinned);
  await call("tab.pin", {tabId: ids.Docs, pinned: false});

  // A context saved before the rule.
  const node = (id, parentId, extra = {}) => ({
    id,
    parentId,
    title: id,
    url: ctx.pageUrl(id),
    active: false,
    pinned: false,
    folded: false,
    ...extra,
  });
  const contextId = await sidebar.evaluate(
    async tabs => {
      const {"contexts.v1": contexts} = await browser.storage.local.get("contexts.v1");
      const old = {id: "old-tree", name: "Old tree", tabs, savedAt: new Date().toISOString()};
      await browser.storage.local.set({"contexts.v1": {...contexts, [old.id]: old}});
      return old.id;
    },
    [
      node("Mail", "Team", {pinned: true, note: "Keep this"}),
      node("Work", null, {active: true}),
      node("Team", "Work"),
      node("Letter", "Mail"),
    ],
  );
  await ctx.call(sidebar, "context.open", {contextId});
  const oldWindow = await sidebar.evaluate(async () => {
    const own = (await browser.windows.getCurrent()).id;
    return (await browser.windows.getAll()).find(win => win.id !== own).id;
  });
  await shows("an old saved context", "Mail* Letter<Mail Work Team<Work", oldWindow);
  assert.equal((await ctx.call(sidebar, "tree.get", {windowId: oldWindow}))[0].note, "Keep this");
  await ctx.refocus(sidebar);

  // #342: Work is dropped in the gap above Last, then Team in the space above the first row.
  const drop = async (tab, name, up) => {
    const point = await sidebar.evaluate(
      (selector, gap) => {
        document.querySelector("main").scrollTop = 0;
        const {left, top, width} = (
          selector ? document.querySelector(selector) : document.querySelector("#tree .row")
        ).getBoundingClientRect();
        return [left + width / 2, top - gap];
      },
      name && row(name),
      up,
    );
    return sidebar.evaluate(
      (payload, [clientX, clientY]) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.setData("application/x-context-tree-tab", JSON.stringify(payload));
        const init = {bubbles: true, cancelable: true, clientX, clientY, dataTransfer};
        document.elementFromPoint(clientX, clientY).dispatchEvent(new DragEvent("dragover", init));
        const mark = document.querySelector("[data-drop-target]");
        const text = mark && `${mark.dataset.dropTarget} ${mark.querySelector(".tab-title").textContent}`;
        document.elementFromPoint(clientX, clientY).dispatchEvent(new DragEvent("drop", init));
        return text;
      },
      {windowId: oldWindow, tabId: tab, pinned: false},
      point,
    );
  };
  assert.equal(await drop("Team", "Last", 2), "before Last");
  await shows("between two rows", "Root Docs<Root Page<Docs Team<Root Last<Root End");
  const first = await sidebar.$eval("#tree .tab-title", title => title.textContent);
  assert.equal(await drop("Work", null, 6), `before ${first}`);
  await shows("above the first row", "Work Root Docs<Root Page<Docs Team<Root Last<Root End");
  assert.equal((await call("tree.get"))[0].id, "Work");
  await ctx.shot(sidebar, "dropped");

  // #352: two children close, their parent joins a group with a tab behind them, and Firefox reopens them.
  await call("tab.close", {
    tabIds: [...(await call("tree.get"))].filter(tab => /^[A-Z]\w+$/.test(tab.title)).map(({id}) => id),
  });
  for (const [name, parent] of [["Parent"], ["One", "Parent"], ["Two", "Parent"], ["Between"], ["Behind"]]) {
    await open(name, parent);
  }
  await call("tab.close", {tabIds: [ids.One, ids.Two]});
  await call("group.create", {tabIds: [ids.Parent, ids.Behind], title: "New"});
  for (let reopened = 1; reopened <= 2; reopened++) {
    await ctx.refocus(sidebar);
    await inFirefox("win.SessionStore.undoCloseTab(win, 0);");
    await ctx.settle(500);
  }
  await shows("reopened after grouping", "Parent One<Parent Two<Parent Behind Between");

  // Auto-save (#161) saves the tree that the window shows after each pin, also when the window closes and comes back.
  const trip = await sidebar.evaluate(async urls => {
    const {id} = await browser.windows.create({url: urls[0]});
    for (const url of urls.slice(1)) await browser.tabs.create({windowId: id, url, active: false});
    return id;
  }, ["Top", "Child", "Leaf", "Rest"].map(ctx.pageUrl));
  await shows("a window to save", "Top Child Leaf Rest", trip);
  const [top, child, leaf] = (await ctx.call(sidebar, "tree.get", {windowId: trip})).map(tab => tab.id);
  await ctx.call(sidebar, "tab.reparent", {windowId: trip, tabId: child, parentId: top});
  await ctx.call(sidebar, "tab.reparent", {windowId: trip, tabId: leaf, parentId: child});
  await ctx.call(sidebar, "tab.note.set", {windowId: trip, tabId: child, note: "Keep"});
  await ctx.call(sidebar, "tab.name.set", {windowId: trip, tabId: leaf, name: "Named"});
  const {id: tripId} = await ctx.call(sidebar, "context.bind", {windowId: trip, name: "Trip"});
  const tripWindow = async () =>
    (await ctx.call(sidebar, "context.list")).find(context => context.id === tripId).windowId ?? null;
  const saved = async () =>
    sidebar.evaluate(async id => {
      const {"contexts.v1": contexts} = await browser.storage.local.get("contexts.v1");
      const {tabs} = contexts[id];
      const title = parentId => tabs.find(tab => tab.id === parentId).title;
      return tabs
        .map(tab => {
          const parent = tab.parentId ? `<${title(tab.parentId)}` : "";
          return `${tab.title}${tab.pinned ? "*" : ""}${parent}${tab.note ? `(${tab.note})` : ""}`;
        })
        .join(" ");
    }, tripId);
  const isSaved = async (what, expected) => {
    let last;
    for (let i = 0; i < 150; i++) {
      last = await saved();
      if (last === expected) break;
      await ctx.settle(100);
    }
    ctx.log(`saved: ${what}`, last);
    assert.equal(last, expected, what);
    const windowOfTrip = await tripWindow();
    if (windowOfTrip !== null) await shows(what, expected.replace("(Keep)", ""), windowOfTrip);
  };
  const together = "Top Child<Top(Keep) Named<Child Rest";
  const apart = "Child*(Keep) Named<Child Top Rest";
  await isSaved("before the pin", together);
  await ctx.call(sidebar, "tab.pin", {windowId: trip, tabId: child, pinned: true});
  await isSaved("pinned", apart);
  await ctx.settle(16000);
  await sidebar.evaluate(id => browser.windows.remove(id), trip);
  for (let i = 0; i < 50 && (await tripWindow()) !== null; i++) await ctx.settle(100);
  await isSaved("closed", apart);
  await ctx.refocus(sidebar);
  await inFirefox(`win.document.getElementById("History:UndoCloseWindow").doCommand();`);
  for (let i = 0; i < 100 && (await tripWindow()) === null; i++) await ctx.settle(100);
  await isSaved("Reopen Closed Window", apart);
  await ctx.settle(12000);
  await isSaved("a while later", apart);
  await ctx.call(sidebar, "tab.pin", {windowId: await tripWindow(), tabId: child, pinned: false});
  await isSaved("unpinned", together);
  await ctx.call(sidebar, "tab.pin", {windowId: await tripWindow(), tabId: child, pinned: true});
  await ctx.call(sidebar, "context.park", {windowId: await tripWindow()});
  await isSaved("parked", apart);
  await ctx.call(sidebar, "context.open", {contextId: tripId});
  await isSaved("opened again", apart);
}
