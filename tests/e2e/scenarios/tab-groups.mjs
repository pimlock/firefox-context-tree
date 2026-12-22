// Firefox's own tab groups, changed from Context Tree and from Firefox, stay the same groups on both sides.
export default async function (ctx) {
  const {assert} = ctx;
  const page = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await page.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params = {}) => ctx.call(page, method, {windowId, ...params});
  // Runs code in Firefox's own window, with the window's `win` and its first group `group`.
  const inFirefox = async code => {
    const tabId = await page.evaluate(async () => (await browser.tabs.getCurrent()).id);
    const {connection} = ctx.browser;
    const {result: chrome} = await connection.send("browsingContext.getTree", {"moz:scope": "chrome"});
    const {result: reply} = await connection.send("script.evaluate", {
      expression: `(async () => {
        const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
        const win = ExtensionParent.apiManager.global.tabTracker.getTab(${tabId}).ownerDocument.defaultView;
        const group = win.gBrowser.tabGroups[0];
        ${code}
      })()`,
      target: {context: chrome.contexts[0].context},
      awaitPromise: true,
    });
    assert.notEqual(reply.type, "exception", JSON.stringify(reply.exceptionDetails));
    return reply.result?.value;
  };
  const strip = async (id = windowId) => {
    const [tabs, groups] = await page.evaluate(
      async target => [await browser.tabs.query({windowId: target}), await browser.tabGroups.query({windowId: target})],
      id,
    );
    const names = new Map(groups.map(group => [group.id, group.title]));
    return tabs
      .filter(tab => /^http/.test(tab.url))
      .map(tab => new URL(tab.url).searchParams.get("title") + (tab.groupId > 0 ? `:${names.get(tab.groupId)}` : ""))
      .join(" ");
  };
  const until = async (what, expected, read) => {
    let last;
    for (let i = 0; i < 40; i++) {
      last = await read().catch(error => error.message);
      if (JSON.stringify(last) === JSON.stringify(expected)) return ctx.log(what, last);
      await ctx.settle(100);
    }
    assert.deepEqual(last, expected, what);
  };

  const saved = async () =>
    JSON.parse(await inFirefox(`return JSON.stringify(win.SessionStore.savedGroups.map(g => g.name));`));

  const ids = {};
  for (const [name, parent] of [["A"], ["B"], ["B1", "B"], ["C"], ["D"]]) {
    ids[name] = (await call("tab.open", {url: ctx.pageUrl(name), active: false, parentId: ids[parent]})).id;
  }
  await until("tabs open", "A B B1 C D", strip);

  const trip = await call("group.create", {tabIds: [ids.B], title: "Trip"});
  const work = await call("group.create", {tabIds: [ids.D], title: "Work", color: "red"});
  ctx.log("colors", [trip.color, work.color]);
  await until("a branch becomes one group", "A B:Trip B1:Trip C D:Work", strip);
  await call("group.note.set", {groupId: trip.id, note: "Book by Friday"});

  await call("tab.place", {tabId: ids.C, targetId: ids.B, position: "before"});
  await until("a tab dropped before the first grouped tab joins", "A C:Trip B:Trip B1:Trip D:Work", strip);
  await call("tab.place", {tabId: ids.C, targetId: ids.A, position: "after"});
  await until("and leaves on the other side of the edge", "A C B:Trip B1:Trip D:Work", strip);
  await call("tab.place", {tabId: ids.A, targetId: ids.D, position: "after"});
  await until("a tab joins at the end of a group", "C B:Trip B1:Trip D:Work A:Work", strip);
  await call("tab.place", {tabId: ids.A, targetId: ids.C, position: "before"});
  await until("a tab crosses a group without joining", "A C B:Trip B1:Trip D:Work", strip);
  await call("group.place", {groupId: work.id, targetGroupId: trip.id, position: "before"});
  await until("a group moves past another", "A C D:Work B:Trip B1:Trip", strip);
  await call("group.place", {groupId: trip.id, targetId: ids.A, position: "after"});
  await until("a group moves between tabs", "A B:Trip B1:Trip C D:Work", strip);

  // Firefox's side: rename, collapse, "Save and close group", and reopening it from Firefox's list of groups.
  await inFirefox(`group.name = "Journey"; group.collapsed = true;`);
  await until("Firefox's rename and collapse are read", ["Journey", true, "Book by Friday"], async () => {
    const [group] = await call("group.list");
    return [group.title, group.collapsed, group.note];
  });
  await inFirefox(`group.saveAndClose({isUserTriggered: true});`);
  await until("Firefox saved and closed the group", "A C D:Work", strip);
  await inFirefox(`win.SessionStore.openSavedTabGroup(win.SessionStore.savedGroups.at(-1).id, win);`);
  await until("the group is back", "A C D:Work B:Journey B1:Journey", strip);
  await until("with its note", "Book by Friday", async () => (await call("group.list")).at(-1).note);
  await until("and its tree", ids.B, async () => (await call("tree.get")).find(tab => tab.id === ids.B1)?.parentId);

  // Close and undo.
  const closing = (await call("group.list")).at(-1);
  await call("group.close", {groupId: closing.id});
  await until("Close group closes its tabs", "A C D:Work", strip);
  await call("branch.undo");
  await until("Undo brings the group back", "A C D:Work B:Journey B1:Journey", strip);
  assert.deepEqual(await saved(), [], "Firefox keeps no second copy of a group that Undo brought back");
  await call("group.close", {groupId: (await call("group.list")).at(-1).id});
  await until("Close group again", "A C D:Work", strip);
  await inFirefox(`win.document.getElementById("History:UndoCloseTab").doCommand();`);
  await until("Firefox's Reopen Closed Tab regroups them", "A C D:Work B:Journey B1:Journey", strip);
  await until("with its note", "Book by Friday", async () => (await call("group.list")).at(-1).note);

  // The group's tabs closed one by one or as a selection, with nothing for Undo to restore, and as a whole window.
  const reopenTab = () => inFirefox(`win.document.getElementById("History:UndoCloseTab").doCommand();`);
  await call("tab.close", {tabIds: [ids.D]});
  await until("a group's only tab closes", "A C B:Journey B1:Journey", strip);
  await reopenTab();
  await until("and is back in its group", "A C D:Work B:Journey B1:Journey", strip);
  const {windowId: other} = await call("group.move", {
    groupId: (await call("group.list")).at(-1).id,
    newContextName: "Alone",
  });
  await until("a group is alone in its window", "B:Journey B1:Journey", () => strip(other));
  const [alone] = await ctx.call(page, "group.list", {windowId: other});
  await ctx.call(page, "group.close", {windowId: other, groupId: alone.id});
  await inFirefox(`win.SessionStore.undoCloseWindow(0);`);
  const aloneWindow = async () =>
    (await ctx.call(page, "context.list")).find(context => context.name === "Alone").windowId;
  await until("Firefox reopens the window with the group", "B:Journey B1:Journey", async () =>
    strip(await aloneWindow()),
  );
  await until("and its note", ["Book by Friday"], async () =>
    (await ctx.call(page, "group.list", {windowId: await aloneWindow()})).map(group => group.note),
  );
  await ctx.call(page, "group.move", {
    windowId: await aloneWindow(),
    groupId: (await ctx.call(page, "group.list", {windowId: await aloneWindow()}))[0].id,
    targetWindowId: windowId,
  });
  await until("the group is back here", "A C D:Work B:Journey B1:Journey", strip);
  const [journey] = (await call("tree.get")).filter(tab => tab.id === ids.B);
  await call("tab.close", {tabIds: [journey.id, ids.B1]});
  await until("a whole group closes as a selection", "A C D:Work", strip);
  await call("tab.closed.restore", {latest: true});
  await call("tab.closed.restore", {latest: true});
  // Both tabs closed at once, so Firefox lists them in either order.
  const sorted = async () => (await strip()).split(" ").sort().join(" ");
  await until("Context Tree's Reopen closed tab regroups them", "A B1:Journey B:Journey C D:Work", sorted);
  await call("tab.place", {tabId: ids.B1, targetId: ids.B, position: "inside"});
  await until("the child follows its parent", "A C D:Work B:Journey B1:Journey", strip);
  assert.equal((await call("group.list")).at(-1).note, "Book by Friday");

  // Move the whole group to a new context, park that context and open it again.
  const moving = (await call("group.list")).at(-1);
  const {contextId, windowId: away} = await call("group.move", {groupId: moving.id, newContextName: "Away"});
  await until("the group left this window", "A C D:Work", strip);
  await until("and arrived whole", "B:Journey B1:Journey", () => strip(away));
  await ctx.call(page, "context.park", {windowId: away});
  assert.deepEqual(await saved(), [], "Parking leaves no copy in Firefox's list of groups");
  await inFirefox(`win.SessionStore.undoCloseWindow(0);`);
  const contextWindow = async () =>
    (await ctx.call(page, "context.list")).find(context => context.id === contextId).windowId;
  await until("Firefox's Reopen Closed Window regroups them", "B:Journey B1:Journey", async () =>
    strip(await contextWindow()),
  );
  await ctx.call(page, "context.park", {windowId: await contextWindow()});
  const {windowId: reopened} = await ctx.call(page, "context.open", {contextId});
  await until("the parked group reopens", "B:Journey B1:Journey", () => strip(reopened));
  const [back] = await ctx.call(page, "group.list", {windowId: reopened});
  ctx.log("reopened group", back);
  assert.equal(back.note, "Book by Friday");
  assert.equal(back.collapsed, closing.collapsed);

  const [reopenedWork] = await call("group.list");
  assert.deepEqual([reopenedWork.title, reopenedWork.color], ["Work", "red"]);
  await call("group.ungroup", {groupId: reopenedWork.id});
  await until("Ungroup keeps the tabs", "A C D", strip);
  assert.deepEqual(ctx.consoleErrors, []);
}
