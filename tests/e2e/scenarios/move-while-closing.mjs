// Firefox reports a closed tab at once, but keeps it in the strip, and counts it in every index, until its closing
// animation has ended. A move right after such a close, and a large move in which tabs close, still arrive in order (#431).
// So do a new tab and a copy (#435). A group comes back whose last tabs closed that way (#433, #436, #437), and a context can be
// parked at once (#434). Tabs that move to another window land together when tabs close, open or leave there meanwhile (#462).
export default async function moveWhileClosing(ctx) {
  const {assert, log} = ctx;
  const page = await ctx.openExtensionPage("options.html", {width: 900, height: 600});
  const inFirefox = code =>
    ctx.inFirefox(`(async () => {
      const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const {tabTracker, windowTracker} = ExtensionParent.apiManager.global;
      ${code}
    })()`);
  // As Firefox's close button does.
  const closeAnimated = ids => `
    for (const tab of [${ids}].map(id => tabTracker.getTab(id))) {
      tab.ownerDocument.defaultView.gBrowser.removeTab(tab, {animate: true});
    }`;
  const failures = [];
  const own = await page.evaluate(async () => (await browser.windows.getCurrent()).id);
  const inWindow = async (count, use) => {
    const windowId = await page.evaluate(async size => {
      const {id} = await browser.windows.create({url: "about:blank"});
      const [first] = await browser.tabs.query({windowId: id});
      await browser.tabs.update(first.id, {url: "https://example.com/t0"}).catch(() => {});
      const options = {windowId: id, active: false, discarded: true};
      for (let i = 1; i < size; i++)
        await browser.tabs.create({...options, url: `https://example.com/t${i}`, title: `t${i}`});
      return id;
    }, count);
    await ctx.settle(700);
    const call = (method, params = {}) => ctx.call(page, method, {windowId, ...params});
    const tabs = await call("tree.get");
    const names = new Map(tabs.map((tab, index) => [tab.id, `t${index}`]));
    const strip = async () => (await call("tree.get")).map(tab => names.get(tab.id));
    await use({windowId, call, tabs, strip});
    await page.evaluate(id => browser.windows.remove(id).catch(() => {}), windowId);
    await ctx.settle(300);
  };
  const names = (tabs, tab) => `t${tabs.findIndex(({id}) => id === tab.id)}`;
  const check = (what, shown, wanted) => {
    const isRight = shown.join(" ") === wanted.join(" ");
    log(`${isRight ? "ok" : "WRONG"}: ${what}`, isRight && shown.length > 20 ? shown.length : shown.join(" "));
    if (!isRight) failures.push(what);
  };

  for (const wait of [0, 50, 100, 400]) {
    for (const kind of ["tab", "branch", "group"]) {
      await inWindow(12, async ({call, tabs, strip}) => {
        const moving = kind === "tab" ? ["t2"] : ["t4", "t5", "t6"];
        const chosen = kind === "tab" ? tabs[2] : tabs[4];
        if (kind !== "tab") {
          for (const child of [tabs[5], tabs[6]]) await call("tab.reparent", {tabId: child.id, parentId: chosen.id});
        }
        const group = kind === "group" ? await call("group.create", {tabIds: [chosen.id], title: "G"}) : null;
        await inFirefox(closeAnimated([tabs[1].tabId, tabs[3].tabId]));
        await ctx.settle(wait);
        const target = {targetId: tabs[9].id, position: "after"};
        if (group) await call("group.place", {groupId: group.id, ...target});
        else await call("tab.place", {tabId: chosen.id, ...target});
        await ctx.settle(600);
        const wanted = tabs.map((_, index) => `t${index}`).filter(id => !["t1", "t3", ...moving].includes(id));
        wanted.splice(wanted.indexOf("t9") + 1, 0, ...moving);
        check(`a ${kind}, ${wait} ms after two tabs closed`, await strip(), wanted);
      });
    }
  }

  // A new tab below another one, a child, and a copy.
  for (const wait of [0, 50, 400]) {
    for (const [what, method, params] of [
      ["below", "tab.open", tab => ({afterId: tab.id, url: ctx.pageUrl("New"), active: false})],
      ["inside", "tab.open", tab => ({parentId: tab.id, url: ctx.pageUrl("New"), active: false})],
      ["a copy of", "tab.duplicate", tab => ({tabIds: [tab.id]})],
    ]) {
      await inWindow(8, async ({call, tabs, strip}) => {
        await inFirefox(closeAnimated([tabs[1].tabId, tabs[2].tabId]));
        await ctx.settle(wait);
        await call(method, params(tabs[4]));
        await ctx.settle(500);
        const shown = (await strip()).map(name => name ?? "new");
        check(`${what} t4, ${wait} ms after two tabs closed`, shown, ["t0", "t3", "t4", "new", "t5", "t6", "t7"]);
      });
    }
  }

  // A group of t2 and t3 whose tabs close one after the other, the last one by the user or by Context Tree.
  for (const [who, wait] of [
    ["Context Tree", 0],
    ["Context Tree", 50],
    ["the user", 0],
    ["the user", 1000],
  ]) {
    await inWindow(6, async ({call, tabs, strip}) => {
      const {id: groupId} = await call("group.create", {tabIds: [tabs[2].id, tabs[3].id], title: "Trip"});
      await call("group.note.set", {groupId, note: "Kept"});
      await ctx.settle(300);
      await inFirefox(closeAnimated([tabs[2].tabId]));
      await ctx.settle(wait);
      if (who === "the user") await inFirefox(closeAnimated([tabs[3].tabId]));
      else await call("tab.close", {tabIds: [tabs[3].id]});
      await ctx.settle(700);
      for (let i = 0; i < 2; i++) {
        await call("tab.closed.restore", {latest: true});
        await ctx.settle(500);
      }
      const groups = await call("group.list");
      const inGroup = (await call("tree.get")).filter(tab => tab.groupId).map(tab => names(tabs, tab));
      const shown = [...(await strip()), "|", ...inGroup, ...groups.map(({title, note}) => `${title}/${note}`)];
      const wanted = ["t0", "t1", "t2", "t3", "t4", "t5", "|", "t2", "t3", "Trip/Kept"];
      check(`a group whose last tab ${who} closed ${wait} ms after the other`, shown, wanted);
    });
  }

  // Without the animation, as with reduced motion, the group is gone at once (#437).
  for (const closed of [[3], [2, 3]]) {
    await inWindow(6, async ({call, tabs, strip}) => {
      const {id: groupId} = await call("group.create", {tabIds: closed.map(index => tabs[index].id), title: "Trip"});
      await call("group.note.set", {groupId, note: "Kept"});
      await ctx.settle(300);
      await inFirefox(closeAnimated(closed.map(index => tabs[index].tabId)).replace("animate: true", "animate: false"));
      await ctx.settle(500);
      for (const _ of closed) {
        await call("tab.closed.restore", {latest: true});
        await ctx.settle(500);
      }
      const groups = await call("group.list");
      const inGroup = (await call("tree.get")).filter(tab => tab.groupId).map(tab => names(tabs, tab));
      const shown = [...(await strip()), "|", ...inGroup, ...groups.map(({title, note}) => `${title}/${note}`)];
      const wanted = ["t0", "t1", "t2", "t3", "t4", "t5", "|", ...closed.map(index => `t${index}`), "Trip/Kept"];
      check(`a group whose ${closed.length} tabs closed without the animation`, shown, wanted);
    });
  }

  for (const wait of [0, 50, 400]) {
    await inWindow(6, async ({windowId, call, tabs}) => {
      const name = `Parked ${wait}`;
      const {id} = await call("context.bind", {name});
      await ctx.settle(700);
      await inFirefox(closeAnimated([tabs[2].tabId]));
      await ctx.settle(wait);
      const error = await call("context.park").then(
        () => "parked",
        problem => problem.message,
      );
      const isOpen = await page.evaluate(
        async open => (await browser.windows.getAll()).some(win => win.id === open),
        windowId,
      );
      const saved = (await ctx.call(page, "context.get", {windowId: own, contextId: id})).tabs.length;
      check(`parking ${wait} ms after a tab closed`, [error, String(isOpen), String(saved)], ["parked", "false", "5"]);
    });
  }

  // t2 is the parent of t3 to t301. Three of these close when Firefox has moved 80 tabs.
  for (const isOut of [false, true]) {
    await inWindow(304, async ({windowId, call, tabs, strip}) => {
      const parent = tabs[2];
      await page.evaluate(
        async (ids, parentId) => {
          const background = await browser.runtime.getBackgroundPage();
          for (const id of ids) {
            const value = await browser.sessions.getTabValue(id, "node");
            await background.writeTabNode(id, {...value, parentId});
          }
        },
        tabs.slice(3, 302).map(tab => tab.tabId),
        parent.id,
      );
      const group = await call("group.create", {tabIds: [tabs[302].id], title: "G"});
      const inside = {tabId: parent.id, targetGroupId: group.id, position: "inside"};
      if (isOut) await call("tab.place", inside);
      await ctx.settle(500);
      const victims = [8, 123, 263];
      await inFirefox(`
        const win = windowTracker.getWindow(${windowId}, null);
        let moved = 0;
        const count = () => {
          if (++moved !== 80) return;
          win.gBrowser.tabContainer.removeEventListener("TabMove", count);
          win.setTimeout(() => { ${closeAnimated(victims.map(index => tabs[index].tabId))} }, 0);
        };
        win.gBrowser.tabContainer.addEventListener("TabMove", count);`);
      const started = Date.now();
      await call("tab.place", isOut ? {tabId: parent.id, targetId: tabs[0].id, position: "after"} : inside);
      log("a large move took (ms)", Date.now() - started);
      await ctx.settle(800);
      const branch = tabs.map((_, index) => `t${index}`).slice(2, 302);
      const wanted = isOut ? ["t0", ...branch, "t1", "t302", "t303"] : ["t0", "t1", "t302", ...branch, "t303"];
      const open = wanted.filter(id => !victims.includes(Number(id.slice(1))));
      check(`300 tabs ${isOut ? "out of" : "into"} a group, three close meanwhile`, await strip(), open);
    });
  }
  // 60 tabs go after t5 of another window. When 15 have arrived, something changes there.
  for (const [what, change, gone] of [
    ["the current tab and t3 close", tabs => closeAnimated([tabs[0].tabId, tabs[3].tabId]), ["t0", "t3"]],
    [
      "t2 and t9 close at once",
      tabs => closeAnimated([tabs[2].tabId, tabs[9].tabId]).replace("true", "false"),
      ["t2", "t9"],
    ],
    ["a tab opens before the place", () => 'win.gBrowser.addTrustedTab("about:blank", {tabIndex: 2});', []],
    [
      "t4 goes to its own window",
      tabs => `win.gBrowser.replaceTabWithWindow(tabTracker.getTab(${tabs[4].tabId}));`,
      ["t4"],
    ],
  ]) {
    await inWindow(12, async target => {
      await inWindow(61, async source => {
        await inFirefox(`
          const win = windowTracker.getWindow(${target.windowId}, null);
          let arrived = 0;
          const count = () => {
            if (++arrived !== 15) return;
            win.gBrowser.tabContainer.removeEventListener("TabOpen", count);
            win.setTimeout(() => { ${change(target.tabs)} }, 0);
          };
          win.gBrowser.tabContainer.addEventListener("TabOpen", count);`);
        const moving = source.tabs.slice(1);
        const place = {targetWindowId: target.windowId, targetId: target.tabs[5].id, position: "after"};
        const result = await source.call("tab.move", {tabIds: moving.map(tab => tab.id), ...place}).then(
          ({moved}) => moved,
          error => error.message,
        );
        await ctx.settle(800);
        const own = new Map(moving.map((tab, index) => [tab.id, `m${index}`]));
        const known = new Map(target.tabs.map((tab, index) => [tab.id, `t${index}`]));
        const shown = (await target.call("tree.get")).map(tab => own.get(tab.id) ?? known.get(tab.id) ?? "new");
        const wanted = target.tabs.map((_, index) => `t${index}`).filter(id => !gone.includes(id));
        wanted.splice(wanted.indexOf("t5") + 1, 0, ...own.values());
        const old = shown.filter(name => name !== "new");
        const together = shown.slice(shown.indexOf("m0"), shown.indexOf("m0") + 60);
        check(
          `60 tabs move, and ${what}`,
          [String(result), ...old, "|", ...together],
          ["60", ...wanted, "|", ...own.values()],
        );
      });
      await page.evaluate(
        async kept => {
          for (const win of await browser.windows.getAll())
            if (!kept.includes(win.id)) await browser.windows.remove(win.id);
        },
        [own, target.windowId],
      );
    });
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
