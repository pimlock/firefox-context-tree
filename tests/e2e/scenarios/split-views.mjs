// Firefox moves the two tabs of a split view as one. Context Tree marks them, and puts both where one of them is dropped.
export default async function (ctx) {
  const {assert} = ctx;
  const page = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await page.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params = {}) => ctx.call(page, method, {windowId, ...params});
  const nativeIds = names =>
    page.evaluate(async wanted => {
      const tabs = await browser.tabs.query({});
      return wanted.map(name => tabs.find(tab => URL.parse(tab.url)?.searchParams.get("title") === name).id);
    }, names);
  // Runs code in Firefox's own window with the native tabs of the given names. Extensions cannot make split views yet.
  const inFirefox = async (names, code) =>
    ctx.inFirefox(`(() => {
      const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const [a, b] = ${JSON.stringify(await nativeIds(names))}.map(id => ExtensionParent.apiManager.global.tabTracker.getTab(id));
      ${code}
      return "";
    })()`);
  const split = (first, second) =>
    inFirefox([first, second], "a.documentGlobal.gBrowser.addTabSplitView([a, b], {insertBefore: a});");
  // "A [B C]": the strip with the tabs of a split view in brackets, and "*" for grouped tabs.
  const strip = (id = windowId) =>
    page.evaluate(async target => {
      const tabs = (await browser.tabs.query({windowId: target})).filter(tab => /^http/.test(tab.url));
      return tabs
        .map((tab, index) => {
          const isSame = other => tab.splitViewId > 0 && other?.splitViewId === tab.splitViewId;
          const name = new URL(tab.url).searchParams.get("title") + (tab.groupId > 0 ? "*" : "");
          const isSplit = tab.splitViewId > 0;
          return `${isSplit && !isSame(tabs[index - 1]) ? "[" : ""}${name}${isSplit && !isSame(tabs[index + 1]) ? "]" : ""}`;
        })
        .join(" ");
    }, id);
  const until = async (what, expected, read) => {
    let last;
    for (let i = 0; i < 40; i++) {
      last = await read().catch(error => error.message);
      if (last === expected) return ctx.log(what, last);
      await ctx.settle(100);
    }
    assert.equal(last, expected, what);
  };
  const ids = {};
  const open = async (name, params = {}) => {
    ids[name] = (await call("tab.open", {url: ctx.pageUrl(name), active: false, ...params})).id;
  };
  // The titles of the rows that are marked, with the side that is filled.
  const marks = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("#tree .split-mark")]
        .map(mark => `${mark.closest(".row").querySelector(".tab-title").textContent}:${mark.dataset.side}`)
        .join(" "),
    );
  const place = (tab, position, target) => call("tab.place", {tabId: ids[tab], targetId: ids[target], position});

  for (const name of ["A", "B", "C", "D", "E", "F", "G", "H"]) await open(name);
  await until("tabs open", "A B C D E F G H", strip);

  await split("B", "C");
  await until("the sidebar marks a split view made in Firefox", "B:start C:end", marks);
  const row = `[data-tab-id="${ids.C}"]`;
  ctx.log("description", await page.$eval(row, node => node.getAttribute("aria-description")));
  assert.match(await page.$eval(row, node => node.getAttribute("aria-description")), /In split view with “B”/);
  for (const scheme of ["light", "dark"]) {
    await ctx.colorScheme(page, scheme);
    await ctx.shot(page, `sidebar-${scheme}`);
  }

  // The four cases of #410.
  await place("D", "after", "B");
  await until("a tab dropped between goes after both", "A [B C] D E F G H", strip);
  await place("E", "before", "C");
  await until("also before the second one", "A [B C] E D F G H", strip);
  await place("B", "after", "F");
  await until("both go after F", "A E D F [B C] G H", strip);
  const group = await call("group.create", {tabIds: [ids.B], title: "Trip"});
  assert.equal(group.added, 2);
  await until("both are grouped", "A E D F [B* C*] G H", strip);
  await place("H", "after", "B");
  await until("a tab joins the group after both", "A E D F [B* C*] H* G", strip);
  await place("C", "before", "A");
  await until("both leave the group", "[B C] A E D F H* G", strip);

  await place("C", "before", "B");
  await until("the tabs change places", "[C B] A E D F H* G", strip);
  await until("the marks follow", "C:start B:end", marks);
  await inFirefox(["C", "B"], "a.splitview.reverseTabs();");
  await until("reversed in Firefox", "B:start C:end", marks);

  // From the keyboard: A goes above both, and back below both.
  await page.focus(`[data-tab-id="${ids.A}"]`);
  const press = async key => {
    await page.keyboard.down("Alt");
    await page.keyboard.down("Shift");
    await page.keyboard.press(key);
    await page.keyboard.up("Shift");
    await page.keyboard.up("Alt");
  };
  await press("ArrowUp");
  await until("Alt+Shift+Up goes past both", "A [B C] E D F H* G", strip);
  await press("ArrowDown");
  await until("Alt+Shift+Down goes past both", "[B C] A E D F H* G", strip);
  assert.match(await ctx.focused(page), /li/);

  await place("B", "inside", "F");
  await until("both become children", "A E D F [B C] H* G", strip);
  const parents = async () => {
    const tree = await call("tree.get");
    return tree
      .filter(tab => ["B", "C"].includes(tab.title))
      .map(tab => tree.find(other => other.id === tab.parentId)?.title)
      .join();
  };
  assert.equal(await parents(), "F,F");

  // To another window, with a split view that has been in front and one that has not.
  await split("A", "E");
  await inFirefox(["B", "C"], "a.documentGlobal.gBrowser.selectedTab = a;");
  await ctx.settle(800);
  await ctx.refocus(page);
  await ctx.settle(300);
  const otherId = await page.evaluate(async url => (await browser.windows.create({url})).id, ctx.pageUrl("Z"));
  await until("another window", "Z", () => strip(otherId));
  const {moved} = await call("tab.move", {tabIds: [ids.E], targetWindowId: otherId});
  assert.equal(moved, 2);
  await until("both change windows", "Z [A E]", () => strip(otherId));
  const shown = await call("tab.move", {tabIds: [ids.C], targetWindowId: otherId});
  assert.equal(shown.moved, 2);
  await until("a split view that was shown changes windows", "Z [A E] [B C]", () => strip(otherId));
  assert.equal(await page.evaluate(async () => (await browser.tabs.getCurrent()).active), true, "the front tab stays");
  // Firefox alone would leave B and C blank (bug 2065127).
  for (const name of ["A", "E", "B", "C"]) {
    const page = await inFirefox([name, name], "return a.linkedBrowser.browsingContext.currentURI.spec;");
    assert.match(page, new RegExp(`title=${name}$`), `${name} keeps its page`);
  }

  // Only the split view is shown for the move: the tab beside it stays unloaded.
  await ctx.refocus(page);
  await split("D", "F");
  await inFirefox(["D", "F"], "a.documentGlobal.gBrowser.selectedTab = a;");
  await ctx.settle(500);
  await page.evaluate(async () => browser.tabs.update((await browser.tabs.getCurrent()).id, {active: true}));
  const beside = await nativeIds(["H", "G"]);
  await page.evaluate(async list => {
    await browser.tabs.discard(list);
    globalThis.shownTabs = [];
    browser.tabs.onActivated.addListener(({tabId}) => globalThis.shownTabs.push(tabId));
  }, beside);
  const [first] = await nativeIds(["D"]);
  await call("tab.move", {tabIds: [ids.F], targetWindowId: otherId});
  await until("a third split view changes windows", "Z [A E] [B C] [D F]", () => strip(otherId));
  const front = await page.evaluate(async () => (await browser.tabs.getCurrent()).id);
  await until("only the split view and the tab before it were shown", JSON.stringify([first, front]), () =>
    page.evaluate(() => JSON.stringify(globalThis.shownTabs)),
  );
  for (const id of beside) {
    assert.equal(await page.evaluate(async tabId => (await browser.tabs.get(tabId)).discarded, id), true);
  }
  await ctx.call(page, "tab.move", {windowId: otherId, tabIds: [ids.D], targetWindowId: windowId});

  await ctx.refocus(page);
  await until("marked again", "D:start F:end", marks);
  const narrow = await ctx.openExtensionPage("sidebar.html", {width: 200, height: 700});
  await narrow.waitForSelector("#tree .split-mark");
  await ctx.shot(narrow, "sidebar-narrow");
  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await ctx.paletteLoaded(palette);
  await palette.type("#search", "#title=D");
  await palette.waitForSelector("#results .split-mark");
  await ctx.shot(palette, "palette");
  assert.match(await ctx.text(palette, "#preview"), /In split view with “F”/);

  await inFirefox(["D", "F"], "a.splitview.unsplitTabs();");
  await until("separated in Firefox", "", marks);
  assert.deepEqual(ctx.consoleErrors, []);
}
