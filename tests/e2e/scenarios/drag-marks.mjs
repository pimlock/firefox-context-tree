// The drop mark follows the pointer and goes away with the drag (#335, #336), and the tab strip and the tree agree after
// tabs change groups or windows (#337, #338). The scenario sends the drag events itself, as drop-into-group.mjs does.
export default async function (ctx) {
  const {assert} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 300, height: 420});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params = {}) => ctx.call(sidebar, method, {windowId, ...params});
  const until = async (what, read, expected) => {
    let last;
    for (let i = 0; i < 60; i++) {
      last = await read();
      if (JSON.stringify(last) === JSON.stringify(expected)) return ctx.log(what, last);
      await ctx.settle(100);
    }
    await ctx.shot(sidebar, "failed");
    assert.deepEqual(last, expected, what);
  };
  // A window's tabs as "title<parent:group", in the order of the tab strip, and whether the tree has the same order.
  const strip = async (id = windowId, skip = 0) => {
    const [tree, groups] = [
      await ctx.call(sidebar, "tree.get", {windowId: id}),
      await ctx.call(sidebar, "group.list", {windowId: id}),
    ];
    const title = tabId => tree.find(tab => tab.id === tabId)?.title;
    const walk = parentId => tree.filter(tab => tab.parentId === parentId).flatMap(tab => [tab.id, ...walk(tab.id)]);
    const agree = JSON.stringify(walk(null)) === JSON.stringify(tree.map(tab => tab.id));
    const text = tab => {
      const group = groups.find(item => item.id === tab.groupId);
      return `${tab.title}${tab.parentId ? `<${title(tab.parentId)}` : ""}${group ? `:${group.title}` : ""}`;
    };
    return `${tree.slice(skip).map(text).join(" ")}${agree ? "" : " (the tree has another order)"}`;
  };
  const skipped = (await call("tree.get")).length;
  const ids = {};
  const open = async (name, parent) => {
    ids[name] = (await call("tab.open", {url: ctx.pageUrl(name), active: false, parentId: ids[parent]})).id;
  };

  // #337
  for (const [name, parent] of [["Par"], ["Kid", "Par"], ["Mid"], ["End"]]) await open(name, parent);
  const {id: one} = await call("group.create", {tabIds: [ids.Kid], title: "One"});
  await call("group.place", {groupId: one, targetId: ids.End, position: "after"});
  const own = () => strip(windowId, skipped);
  await until("a child in a group away from its parent", own, "Par Mid End Kid:One");
  await sidebar.waitForFunction(id => document.querySelector(`.tab-group [data-tab-id="${id}"]`), {}, ids.Kid);
  await ctx.contextMenu(sidebar, `[data-tab-id="${ids.Kid}"] > .row`);
  await (
    await sidebar.evaluateHandle(() =>
      [...document.querySelectorAll("#tab-menu button")].find(item => item.textContent === "Remove from group"),
    )
  ).click();
  await until("Remove from group", own, "Par Kid<Par Mid End");
  const undone = async (what, expected) => {
    await call("tab.close", {tabIds: [ids.Par], includeDescendants: true});
    await call("branch.undo");
    await until(`${what}, closed and undone`, own, expected);
  };
  await undone("Remove from group", "Par Kid<Par Mid End");

  const {id: two} = await call("group.create", {tabIds: [ids.Mid], title: "Two"});
  const {id: three} = await call("group.create", {tabIds: [ids.Kid], title: "Three"});
  await call("group.place", {groupId: three, targetId: ids.End, position: "after"});
  await until("a parent, and its child in another group", own, "Par Mid:Two End Kid:Three");
  await call("group.add", {groupId: two, tabIds: [ids.Par, ids.Kid]});
  await until("Add to group with both", own, "Par:Two Kid<Par:Two Mid:Two End");
  await undone("Add to group with both", "Par:Two Kid<Par:Two Mid:Two End");
  await call("group.ungroup", {groupId: two});

  // #336: the list scrolls while the tab rests.
  for (let i = 0; i < 20; i++) await open(`Row ${i}`);
  await sidebar.waitForFunction(id => document.querySelector(`[data-tab-id="${id}"]`), {}, ids["Row 19"]);
  const over = (type, x, y) =>
    sidebar.evaluate(
      (kind, clientX, clientY) => {
        const target = document.elementFromPoint(clientX, clientY);
        const init = {bubbles: true, cancelable: true, clientX, clientY, dataTransfer: window.testDrag};
        target.dispatchEvent(new DragEvent(kind, init));
      },
      type,
      x,
      y,
    );
  const start = id =>
    sidebar.evaluate(tabId => {
      window.testDrag = new DataTransfer();
      const title = document.querySelector(`[data-tab-id="${tabId}"] .tab`);
      title.dispatchEvent(new DragEvent("dragstart", {bubbles: true, dataTransfer: window.testDrag}));
    }, id);
  const end = id =>
    sidebar.evaluate(tabId => {
      const title = document.querySelector(`[data-tab-id="${tabId}"] .tab`);
      title.dispatchEvent(new DragEvent("dragend", {bubbles: true}));
    }, id);
  const mark = () =>
    sidebar.evaluate(() => {
      const row = document.querySelector("[data-drop-target]");
      return row && `${row.dataset.dropTarget} ${row.querySelector(".tab-title").textContent}`;
    });
  const rowPoint = name =>
    sidebar.evaluate(id => {
      const {left, top, width, height} = document.querySelector(`[data-tab-id="${id}"] > .row`).getBoundingClientRect();
      return [left + width / 2, top + height / 2];
    }, ids[name]);
  const scroll = async by => {
    await sidebar.evaluate(dy => document.querySelector("main").scrollBy({top: dy, behavior: "instant"}), by);
    await ctx.settle(100);
  };
  const step = await sidebar.evaluate(
    (a, b) => {
      const top = id => document.querySelector(`[data-tab-id="${id}"] > .row`).getBoundingClientRect().top;
      return top(b) - top(a);
    },
    ids["Row 1"],
    ids["Row 2"],
  );
  await scroll(-10000);
  const from = await rowPoint("End");
  await start(ids.Mid);
  await over("dragover", ...from);
  assert.equal(await mark(), "inside End");
  await scroll(step * 5);
  await ctx.shot(sidebar, "scrolled-under-the-tab");
  assert.equal(await mark(), "inside Row 4");
  await scroll(-step * 2);
  assert.equal(await mark(), "inside Row 2");
  await over("drop", ...from);
  await until("dropped where the mark was", async () => (await own()).includes("Row 2 Mid<Row 2 Row 3"), true);

  // #335: onto another part of the page, out of the page, and an end in another window.
  await scroll(-10000);
  const leave = async (what, action) => {
    await over("dragover", ...(await rowPoint("End")));
    assert.equal(await mark(), "inside End");
    await action();
    await ctx.settle(100);
    assert.equal(await mark(), null, what);
    await scroll(step);
    assert.equal(await mark(), null, `${what}, and scrolling does not bring it back`);
    await scroll(-10000);
  };
  await start(ids.Par);
  await leave("the search field", () => over("dragover", 100, 60));
  await leave("out of the page", () =>
    sidebar.evaluate(() => document.dispatchEvent(new Event("dragexit", {bubbles: true}))),
  );
  await leave("the end of the drag", () => end(ids.Par));

  // #338: a named window with a group of one tab, which has a name of its own, a note and a container.
  await call("context.bind", {name: "Home base"});
  const other = await sidebar.evaluate(
    async (first, second) => {
      const {id} = await browser.windows.create({url: first});
      await browser.tabs.create({windowId: id, url: second, active: false, cookieStoreId: "firefox-container-1"});
      return id;
    },
    ctx.pageUrl("Stays"),
    ctx.pageUrl("Goes"),
  );
  const theirs = (method, params = {}) => ctx.call(sidebar, method, {windowId: other, ...params});
  await until("the other window", () => strip(other), "Stays Goes");
  await theirs("context.bind", {name: "Trips"});
  const goes = (await theirs("tree.get"))[1];
  await theirs("tab.note.set", {tabId: goes.id, note: "Read this"});
  await theirs("tab.name.set", {tabId: goes.id, name: "Leaves"});
  const {id: solo} = await theirs("group.create", {tabIds: [goes.id], title: "Solo"});
  await theirs("group.note.set", {groupId: solo, note: "Group note"});
  const panel = await ctx.openExtensionPage("sidebar.html", {width: 300, height: 420});
  await ctx.refocus(sidebar);
  await sidebar.evaluate(
    payload => {
      window.testDrag = new DataTransfer();
      window.testDrag.setData("application/x-context-tree-tab", JSON.stringify(payload));
    },
    {windowId: other, tabId: goes.id, pinned: false},
  );
  await leave("Esc in the other window", () =>
    panel.evaluate(() => document.querySelector("#tree").dispatchEvent(new DragEvent("dragend", {bubbles: true}))),
  );
  const target = await rowPoint("End");
  await over("dragover", ...target);
  assert.equal(await mark(), "inside End");
  await ctx.shot(sidebar, "only-tab-of-a-group-as-a-child");
  await over("drop", ...target);
  await until("a group's only tab arrives as a child", async () => (await own()).includes(" End Leaves<End "), true);
  await ctx.shot(sidebar, "arrived-as-a-child");
  const moved = (await call("tree.get")).find(tab => tab.id === goes.id);
  assert.deepEqual([moved.note, moved.cookieStoreId], ["Read this", "firefox-container-1"]);
  assert.deepEqual(await theirs("group.list"), []);
  assert.deepEqual(await call("group.list"), []);
  const saved = await sidebar.evaluate(async () => {
    const {"contexts.v1": contexts} = await browser.storage.local.get("contexts.v1");
    return Object.fromEntries(
      Object.values(contexts).map(({name, tabs, groups}) => [
        name,
        {groups: groups?.length ?? 0, goes: tabs.filter(tab => tab.label === "Leaves").map(tab => tab.note)},
      ]),
    );
  });
  assert.deepEqual(saved, {"Home base": {groups: 0, goes: ["Read this"]}, Trips: {groups: 0, goes: []}});

  // #337: a group made between the children of two pinned tabs moves as one, so it stays the group it was made as.
  for (const name of ["Mail", "Board"]) {
    await open(name);
    await call("tab.pin", {tabId: ids[name], pinned: true});
  }
  await open("Letter", "Mail");
  await open("Ticket", "Board");
  await sidebar.waitForFunction(list => list.every(id => document.querySelector(`#tree [data-tab-id="${id}"]`)), {}, [
    ids.Letter,
    ids.Ticket,
  ]);
  await ctx.settle(500);
  await ctx.contextMenu(sidebar, `[data-tab-id="${ids.Letter}"] > .row`);
  await (
    await sidebar.evaluateHandle(() =>
      [...document.querySelectorAll("#tab-menu button")].find(item => item.textContent === "Add to new group…"),
    )
  ).click();
  await sidebar.keyboard.type("Trip");
  await sidebar.keyboard.press("Enter");
  await until("a new group between pinned parents", async () => (await own()).includes(" Letter:Trip"), true);
  await ctx.settle(300);
  await ctx.shot(sidebar, "new-group-with-pinned-parents");
  assert.equal(await sidebar.$eval("#group-dialog", dialog => dialog.open), false);
  assert.equal(await ctx.text(sidebar, "#group-status"), "");

  // Leaf is stored under Mid, and shows under Root while only Mid is in a group. It stays there when Mid moves.
  await open("Root");
  await open("Between", "Root");
  await open("Leaf", "Between");
  await open("Last", "Root");
  const {id: alone} = await call("group.create", {tabIds: [ids.Between], title: "Alone", includeDescendants: false});
  await until("Leaf shows under Root", async () => (await own()).includes("Root Leaf<Root Last<Root"), true);
  await call("tab.place", {tabId: ids.Between, targetGroupId: alone, position: "inside"});
  await ctx.settle(300);
  assert.match(await own(), /Root Leaf<Root Last<Root/);
}
