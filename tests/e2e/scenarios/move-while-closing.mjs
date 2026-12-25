// Firefox reports a closed tab at once, but keeps it in the strip, and counts it in every index, until its closing
// animation has ended. A move right after such a close, and a large move in which tabs close, still arrive in order (#431).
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
    await page.evaluate(id => browser.windows.remove(id), windowId);
    await ctx.settle(300);
  };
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
  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
