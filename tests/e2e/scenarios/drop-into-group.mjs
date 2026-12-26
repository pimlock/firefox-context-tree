// Dragging a tab to a tab group (#276): every place of the group's card shows whether the tab lands in the group, as a
// child of a tab there, or outside, and the tab lands there in the sidebar and in Firefox's tab strip.
// The harness cannot finish a drag with the mouse, so this sends the drag events to the element at each point. A real
// mouse needs the desktop (see the explore-in-desktop skill).
export default async function (ctx) {
  const {assert} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 300, height: 720});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params = {}) => ctx.call(sidebar, method, {windowId, ...params});

  const ids = {};
  const open = async (name, parent) => {
    ids[name] = (await call("tab.open", {url: ctx.pageUrl(name), active: false, parentId: ids[parent]})).id;
  };
  for (const [name, parent] of [["Inbox"], ["Flights"], ["News"], ["Hotels"], ["Alfama", "Hotels"], ["Recipes"]]) {
    await open(name, parent);
  }
  const {id: groupId} = await call("group.create", {tabIds: [ids.Flights], title: "Lisbon"});

  // The sidebar's rows below the harness's own tabs, with a dash for each level.
  const rows = () =>
    sidebar.$$eval("#tree [role=treeitem]", items =>
      items.map(item => `${"-".repeat(item.ariaLevel - 1)}${item.querySelector(".tab-title").textContent}`),
    );
  // Firefox's tab strip, with the tabs of the group in brackets.
  const strip = () =>
    sidebar.evaluate(
      async id =>
        (await browser.tabs.query({windowId: id})).map(tab => (tab.groupId > 0 ? `[${tab.title}]` : tab.title)),
      windowId,
    );
  const shows = async (what, expected) => {
    let last;
    for (let i = 0; i < 60; i++) {
      const [shown, native] = [await rows(), await strip()];
      last = shown.slice(shown.findIndex(name => /^-*Inbox$|^Lisbon$/.test(name)));
      const tabs = native.slice(-last.filter(name => !["Lisbon", "Italy"].includes(name)).length);
      const names = last.filter(name => !["Lisbon", "Italy"].includes(name)).map(name => name.replace(/^-+/, ""));
      const agree = JSON.stringify(names) === JSON.stringify(tabs.map(name => name.replace(/[[\]]/g, "")));
      if (agree && last.join(" ") === expected) {
        ctx.log(what, {rows: last, strip: tabs});
        return tabs;
      }
      last = {rows: last, strip: tabs};
      await ctx.settle(100);
    }
    await ctx.shot(sidebar, "failed");
    assert.deepEqual(last, expected, what);
  };

  // Sends a drag event at `part` of the height of a row, or `off` pixels below its bottom edge, or above its top one.
  const send = (type, title, {part, off} = {}) =>
    sidebar.evaluate(
      (kind, name, at, gap) => {
        const row = [...document.querySelectorAll("#tree .row")].find(
          item => item.querySelector(".tab-title").textContent === name,
        );
        const {left, top, bottom, width, height} = row.getBoundingClientRect();
        const clientX = left + width / 2;
        const clientY = gap === undefined ? top + height * at : gap < 0 ? top + gap : bottom + gap;
        if (kind === "dragstart") window.testDrag = new DataTransfer();
        const target = kind === "dragstart" ? row.querySelector(".tab") : document.elementFromPoint(clientX, clientY);
        const init = {bubbles: true, cancelable: true, clientX, clientY, dataTransfer: window.testDrag};
        target.dispatchEvent(new DragEvent(kind, init));
        const mark = document.querySelector("[data-drop-target]");
        if (!mark) return null;
        const marked = mark.id === "tree" ? "the end" : mark.querySelector(".tab-title").textContent;
        const card = document.querySelector("[data-drop-into] .tab-title")?.textContent;
        return `${mark.dataset.dropTarget} ${marked}${card ? `, in ${card}` : ""}`;
      },
      type,
      title,
      part ?? 0.5,
      off,
    );
  const drag = async (title, steps, shot) => {
    await send("dragstart", title);
    for (const [target, at, expected] of steps) assert.equal(await send("dragover", target, at), expected);
    if (shot) await ctx.shot(sidebar, shot);
    const [target, at] = steps.at(-1);
    await send("drop", target, at);
  };

  await shows("a group with one tab", "Inbox Lisbon -Flights News Hotels -Alfama Recipes");
  await drag(
    "Recipes",
    [
      ["Lisbon", {off: -3}, "before Lisbon"],
      ["Lisbon", {off: -1}, "before Lisbon"],
      ["Lisbon", {part: 0.2}, "before Lisbon"],
      ["Lisbon", {part: 0.6}, "before Flights, in Lisbon"],
      ["Flights", {off: -2}, "before Flights, in Lisbon"],
      ["Flights", {part: 0.1}, "before Flights, in Lisbon"],
      ["Flights", {part: 0.5}, "inside Flights"],
      ["News", {off: -2}, "after Lisbon"],
      ["Flights", {off: 6}, "after Lisbon"],
      ["Flights", {off: 2}, "after Flights, in Lisbon"],
      ["Flights", {part: 0.8}, "after Flights, in Lisbon"],
    ],
    "in-group-at-end",
  );
  let tabs = await shows("below the group's only tab", "Inbox Lisbon -Flights -Recipes News Hotels -Alfama");
  assert.deepEqual(tabs.slice(1, 3), ["[Flights]", "[Recipes]"]);

  await drag("Recipes", [["Recipes", {off: 6}, "after Lisbon"]], "outside-below");
  tabs = await shows("out of the group, right below it", "Inbox Lisbon -Flights Recipes News Hotels -Alfama");
  assert.equal(tabs[2], "Recipes");

  await drag("Hotels", [["Lisbon", {part: 0.6}, "before Flights, in Lisbon"]], "in-group-first");
  await shows("a branch on the group's name", "Inbox Lisbon -Hotels --Alfama -Flights Recipes News");
  await drag("Flights", [["Hotels", {part: 0.5}, "inside Hotels"]], "child");
  await shows("a child", "Inbox Lisbon -Hotels --Alfama --Flights Recipes News");
  await drag(
    "News",
    [
      ["Alfama", {part: 0.1}, "before Alfama"],
      ["Flights", {part: 0.5}, "inside Flights"],
      ["Flights", {part: 0.8}, "after Hotels, in Lisbon"],
    ],
    "in-group-below-branch",
  );
  await shows("below a branch that ends the group", "Inbox Lisbon -Hotels --Alfama --Flights -News Recipes");
  await drag("Flights", [["News", {part: 0.8}, "after News, in Lisbon"]]);
  await shows("a child moves to the group's top level", "Inbox Lisbon -Hotels --Alfama -News -Flights Recipes");

  await call("tab.fold", {tabId: ids.Hotels, folded: true});
  const folded = id => sidebar.waitForFunction(tabId => !document.querySelector(`[data-tab-id="${tabId}"]`), {}, id);
  await folded(ids.Alfama);
  await drag("Hotels", [["Flights", {off: 6}, "after Lisbon"]]);
  await call("tab.fold", {tabId: ids.Hotels, folded: false});
  await shows("a folded branch leaves", "Inbox Lisbon -News -Flights Hotels -Alfama Recipes");

  await call("group.update", {groupId, collapsed: true});
  await sidebar.waitForFunction(() => !document.querySelector(".group-tabs"));
  await drag("Recipes", [["Lisbon", {part: 0.6}, "inside Lisbon, in Lisbon"]], "collapsed");
  await call("group.update", {groupId, collapsed: false});
  await shows("on a collapsed group", "Inbox Lisbon -News -Flights -Recipes Hotels -Alfama");

  // Alfama joins alone, so its parent is outside. When Hotels follows, they are one branch again.
  await call("group.add", {groupId, tabIds: [ids.Alfama]});
  await shows("a child joins without its parent", "Inbox Lisbon -News -Flights -Recipes -Alfama Hotels");
  await drag("Hotels", [["Alfama", {part: 0.8}, "after Alfama, in Lisbon"]]);
  await shows("its parent follows", "Inbox Lisbon -News -Flights -Recipes -Hotels --Alfama");

  // The keyboard and the menu.
  await call("group.remove", {tabIds: [ids.Hotels, ids.Alfama], includeDescendants: true});
  await shows("removed", "Inbox Lisbon -News -Flights -Recipes Hotels -Alfama");
  await sidebar.evaluate(id => window.focusRow(id), ids.Hotels);
  await sidebar.keyboard.down("Alt");
  await sidebar.keyboard.down("Shift");
  await sidebar.keyboard.press("ArrowRight");
  await sidebar.keyboard.up("Shift");
  await sidebar.keyboard.up("Alt");
  await shows("Alt+Shift+Right below a group", "Inbox Lisbon -News -Flights -Recipes -Hotels --Alfama");
  assert.match(await ctx.focused(sidebar), /li/);
  await ctx.settle(500);
  const inbox = await sidebar.evaluateHandle(id => document.querySelector(`[data-tab-id="${id}"] .row`), ids.Inbox);
  await ctx.contextMenu(sidebar, inbox);
  for (const label of ["Add to group…", "Lisbon"]) {
    const item = await sidebar.evaluateHandle(
      text => [...document.querySelectorAll("#tab-menu button")].find(button => button.textContent === text),
      label,
    );
    await item.click();
  }
  await shows("Add to group…", "Lisbon -Inbox -News -Flights -Recipes -Hotels --Alfama");

  // Another window's tab, dropped at the group's top level and right below it.
  await open("Below");
  const other = await sidebar.evaluate(
    async url => (await browser.windows.create({url: [`${url}`, `${url}`.replace("Guest", "Visitor")]})).id,
    ctx.pageUrl("Guest"),
  );
  await ctx.settle(1500);
  await ctx.refocus(sidebar);
  const guests = await ctx.call(sidebar, "tree.get", {windowId: other});
  const fromOther = async (guest, target, at, expected) => {
    await sidebar.evaluate(
      payload => {
        window.testDrag = new DataTransfer();
        window.testDrag.setData("application/x-context-tree-tab", JSON.stringify(payload));
      },
      {windowId: other, tabId: guest.id, pinned: false},
    );
    assert.equal(await send("dragover", target, at), expected);
    await send("drop", target, at);
  };
  await fromOther(guests[0], "Alfama", {part: 0.8}, "after Hotels, in Lisbon");
  await shows("from another window", "Lisbon -Inbox -News -Flights -Recipes -Hotels --Alfama -Guest Below");
  await fromOther(guests[1], "Guest", {off: 6}, "before Below");
  await shows(
    "from another window, below the group",
    "Lisbon -Inbox -News -Flights -Recipes -Hotels --Alfama -Guest Visitor Below",
  );

  // A tab in a container keeps it, a closed branch comes back into the group, and a pinned tab has no place there.
  const personal = await sidebar.evaluate(
    async url => (await browser.tabs.create({url, active: false, cookieStoreId: "firefox-container-1"})).id,
    ctx.pageUrl("Bank"),
  );
  await shows("a container tab", "Lisbon -Inbox -News -Flights -Recipes -Hotels --Alfama -Guest Visitor Below Bank");
  await drag("Bank", [["Guest", {part: 0.8}, "after Guest, in Lisbon"]]);
  await shows("it joins", "Lisbon -Inbox -News -Flights -Recipes -Hotels --Alfama -Guest -Bank Visitor Below");
  assert.equal(
    await sidebar.evaluate(async id => (await browser.tabs.get(id)).cookieStoreId, personal),
    "firefox-container-1",
  );
  await call("tab.close", {tabIds: [ids.Hotels], includeDescendants: true});
  await shows("closed", "Lisbon -Inbox -News -Flights -Recipes -Guest -Bank Visitor Below");
  await call("branch.undo");
  await shows("undone", "Lisbon -Inbox -News -Flights -Recipes -Hotels --Alfama -Guest -Bank Visitor Below");
  await call("tab.pin", {tabId: ids.Below, pinned: true});
  await sidebar.waitForSelector("#pinned-shortcuts button");
  await send("dragstart", "Below");
  for (const [target, at] of [
    ["Lisbon", {part: 0.6}],
    ["Flights", {part: 0.5}],
    ["Bank", {part: 0.8}],
    ["Bank", {off: 6}],
  ]) {
    assert.equal(await send("dragover", target, at), null, `a pinned tab over ${target}`);
  }
  await sidebar.evaluate(() => window.endTabDrag());
  await call("tab.pin", {tabId: ids.Below, pinned: false});
  await sidebar.waitForFunction(() => document.querySelector("#pinned-tabs").hidden);

  // A group of another window goes beside a group or a tab, and never into the group (#273).
  await open("Last");
  const away = await sidebar.evaluate(async url => {
    const {id} = await browser.windows.create({url});
    return id;
  }, ctx.pageUrl("Away"));
  const inAway = (method, params = {}) => ctx.call(sidebar, method, {windowId: away, ...params});
  const rome = await inAway("tab.open", {url: ctx.pageUrl("Rome"), active: false});
  await inAway("tab.open", {url: ctx.pageUrl("Trastevere"), active: false, parentId: rome.id});
  const milan = await inAway("tab.open", {url: ctx.pageUrl("Milan"), active: false});
  const italy = await inAway("group.create", {tabIds: [rome.id, milan.id], title: "Italy", color: "red"});
  await inAway("group.note.set", {groupId: italy.id, note: "In May"});
  await ctx.settle(1000);
  await ctx.refocus(sidebar);
  const lisbon = "Lisbon -Inbox -News -Flights -Recipes -Hotels --Alfama -Guest -Bank";
  const italian = "Italy -Rome --Trastevere -Milan";
  for (const [what, target, at, expected, after] of [
    ["on the last tab of a group", "Bank", {part: 0.8}, "after Lisbon", `${lisbon} ${italian} Visitor Last`],
    ["on a tab", "Visitor", {part: 0.8}, "after Visitor", `${lisbon} Visitor ${italian} Last`],
    ["below the rows", "Last", {off: 40}, "after Last", `${lisbon} Visitor Last ${italian}`],
  ]) {
    const [{id}] = await inAway("group.list");
    await sidebar.evaluate(
      payload => {
        window.testDrag = new DataTransfer();
        window.testDrag.setData("application/x-context-tree-group", JSON.stringify(payload));
      },
      {windowId: away, groupId: id},
    );
    assert.equal(await send("dragover", target, at), expected);
    if (what === "on a tab") await ctx.shot(sidebar, "group-from-another-window");
    await send("drop", target, at);
    await shows(`a group of another window, ${what}`, after);
    const groups = await call("group.list");
    const {id: moved, title, color, note} = groups.find(group => group.title === "Italy");
    assert.deepEqual([groups.length, title, color, note], [2, "Italy", "red", "In May"]);
    await call("group.move", {groupId: moved, targetWindowId: away});
    await shows("back", `${lisbon} Visitor Last`);
  }

  await ctx.colorScheme(sidebar, "light");
  await send("dragstart", "Below");
  await send("dragover", "Guest", {part: 0.8});
  await ctx.shot(sidebar, "light");
  await send("dragover", "Guest", {off: 6});
  await ctx.shot(sidebar, "light-outside");
}
