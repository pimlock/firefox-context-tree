// A tab whose page failed to load shows its earlier title with a "couldn't load" mark, in the sidebar and the palette,
// until the page loads (#264): sites that can't be reached, also while Firefox is offline, a blocked port, a renamed, a
// pinned and an unloaded tab, and one that never had a title. A working page and a crashed tab are not marked. The tab is found by
// its title, and its context keeps it.
// Works with --locale pl.

import {createServer} from "node:http";

const TITLES = ["Weekly report on the northern oak plantings", "Travel plans", "Reading list", "Team calendar"];

export default async function failedTabs(ctx) {
  const {assert, log} = ctx;
  const until = async (what, done) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await done()) return;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const site = async port => {
    const server = createServer(({url}, response) => {
      response.setHeader("content-type", "text/html");
      response.end(`<!doctype html><title>${TITLES[Number(url.slice(1))] ?? ""}</title><p>Page`);
    });
    // A failed check must not leave the run waiting for the server.
    server.unref();
    await new Promise(resolve => server.listen(port, "127.0.0.1", resolve));
    return server;
  };
  const stop = async server => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  };
  let server = await site(0);
  const {port} = server.address();
  const address = path => `http://127.0.0.1:${port}/${path}`;

  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params) => ctx.call(sidebar, method, {windowId, ...params});
  const label = (key, ...subs) => sidebar.evaluate(`t(${JSON.stringify(key)}, ${JSON.stringify(subs)})`);
  await call("context.bind", {name: "Planting"});
  const ids = [];
  const open = async url => ids.push(await call("tab.open", {url, active: false}));
  for (const index of TITLES.keys()) await open(address(index));
  const native = index => ids[index].tabId;
  const titles = () =>
    sidebar.evaluate(
      list => Promise.all(list.map(async id => (await browser.tabs.get(id)).title)),
      ids.map(({tabId}) => tabId),
    );
  await until("pages loaded", async () => (await titles()).join() === TITLES.join());
  await call("tab.name.set", {tabId: ids[1].id, name: "Holiday"});
  await call("tab.pin", {tabIds: [ids[3].id], pinned: true});

  await stop(server);
  const rows = () =>
    sidebar.evaluate(
      list =>
        list.map(id => {
          const item = document.querySelector(`#tree [data-tab-id="${id}"]`);
          if (!item) return null;
          const mark = item.querySelector(":scope > .row .failed-mark");
          return {
            title: item.querySelector(".tab-title").textContent,
            failed: !!mark && mark.getBoundingClientRect().width > 0,
            name: item.getAttribute("aria-label"),
          };
        }),
      ids.map(({id}) => id),
    );
  const failed = async () => (await rows()).map(row => row?.failed);
  // Waits until the sidebar shows every tab as the background has it (order, titles, pins, marks), and the row neither
  // moves nor is drawn again from one frame to the next. A right-click before that can miss the row.
  const settled = async index => {
    const place = id => {
      const row = document.querySelector(`#tree [data-tab-id="${id}"] > .row`);
      const {x, y, width, height} = row?.getBoundingClientRect() ?? {};
      return {row, at: [x, y, width, height].join()};
    };
    await until(`row ${index} to settle`, async () => {
      const tree = await call("tree.get", {appearance: true});
      return sidebar.evaluate(
        async (tabs, id, source) => {
          const frame = () => new Promise(done => requestAnimationFrame(done));
          const find = new Function(`return (${source})`)();
          const shown = [...document.querySelectorAll("#tree [data-tab-id]")].map(item => {
            const row = item.querySelector(":scope > .row");
            const has = name => !!row.querySelector(name);
            return [
              item.dataset.tabId,
              row.querySelector(".tab-title").textContent,
              has(".pin-icon"),
              has(".failed-mark"),
            ];
          });
          const expected = tabs.map(tab => [tab.id, tab.title, tab.pinned, !!tab.failed]);
          const pins = document.querySelectorAll("#pinned-shortcuts button").length;
          if (JSON.stringify(shown) !== JSON.stringify(expected)) return false;
          if (pins !== tabs.filter(tab => tab.pinned).length) return false;
          const before = find(id);
          await frame();
          await frame();
          const after = find(id);
          return !!before.row && before.row === after.row && before.at === after.at;
        },
        tree,
        ids[index].id,
        place.toString(),
      );
    });
  };
  // Every title a tab gets, and each start of a load.
  await sidebar.evaluate(() => {
    window.loads = [];
    browser.tabs.onUpdated.addListener((id, {status, title}) => {
      if (status === "loading") window.loads.push({id, titles: []});
      if (title !== undefined) window.loads.findLast(load => load.id === id)?.titles.push(title);
    });
  });
  // Reload tab in the row's menu, with the keyboard. Ends when the page has failed or loaded, and the sidebar shows it.
  const reloadLabel = await label("menuReloadTab");
  const reload = async (index, {fails}) => {
    await settled(index);
    await sidebar.evaluate(() => {
      window.loads = [];
    });
    await ctx.contextMenu(sidebar, `#tree [data-tab-id="${ids[index].id}"] > .row`);
    await sidebar.waitForSelector("#tab-menu:not([hidden])");
    for (let i = 0; i < 20 && (await ctx.focused(sidebar)) !== `button[role=menuitem] "${reloadLabel}"`; i++) {
      await sidebar.keyboard.press("ArrowDown");
    }
    await sidebar.keyboard.press("Enter");
    // Firefox titles a failing tab with its address first, and then with its error title.
    await until(`reload of tab ${index}`, () =>
      sidebar.evaluate(
        (id, count) => window.loads.some(load => load.id === id && load.titles.length >= count),
        native(index),
        fails ? 2 : 1,
      ),
    );
    await until(`tab ${index} ${fails ? "marked" : "loaded"}`, async () => (await rows())[index]?.failed === fails);
  };
  for (const index of TITLES.keys()) await reload(index, {fails: true});
  await open(address("4"));
  // Firefox blocks this port.
  await open("http://127.0.0.1:1/blocked");
  const shownTitles = [TITLES[0], "Holiday", TITLES[2], TITLES[3], address("4"), "http://127.0.0.1:1/blocked"];
  await until("every tab marked", async () => (await failed()).every(Boolean) && (await failed()).length === 6);
  log("Firefox's titles", await titles());
  const marked = await rows();
  log("rows", marked);
  assert.deepEqual(
    marked.map(row => row.title),
    shownTitles,
  );
  assert.equal(marked[0].name, await label("tabFailedName", TITLES[0]));
  const holiday = await sidebar.$eval(`#tree [data-tab-id="${ids[1].id}"] .tab`, tab => tab.title);
  assert.ok(holiday.includes(await label("tabNamePageTitle", TITLES[1])), holiday);
  const pinned = await sidebar.$eval("#pinned-shortcuts button", button => [
    button.title,
    button.querySelector(".tab-title").textContent,
  ]);
  assert.deepEqual(pinned, [await label("tabFailedName", TITLES[3]), TITLES[3]]);
  assert.ok(await sidebar.$("#pinned-shortcuts .failed-mark"));
  await ctx.shot(sidebar, "sidebar-failed");
  await ctx.colorScheme(sidebar, "light");
  await ctx.shot(sidebar, "sidebar-failed-light");
  await ctx.colorScheme(sidebar, "dark");

  // Another try keeps the title and the mark.
  await reload(0, {fails: true});
  assert.deepEqual((await rows())[0], marked[0]);

  // Unloaded, it has both marks.
  await call("tab.unload", {tabIds: [ids[2].id]});
  await until("unloaded", () => sidebar.$(`#tree [data-tab-id="${ids[2].id}"] .unloaded-icon`));
  assert.equal((await rows())[2].name, await label("sidebarUnloadedName", marked[2].name));

  // The search finds it by its title.
  await sidebar.type("#filter", "northern oak");
  await until("filtered", async () => (await rows()).filter(Boolean).length === 1);
  assert.equal((await rows())[0].title, TITLES[0]);
  await ctx.shot(sidebar, "sidebar-search");
  await sidebar.keyboard.press("Escape");

  const narrow = await ctx.openExtensionPage("sidebar.html", {width: 200, height: 640});
  await narrow.waitForSelector("#tree .failed-mark");
  await ctx.settle();
  const inside = await narrow.$$eval("#tree .failed-mark, #pinned-shortcuts .failed-mark", marks =>
    marks.map(mark => {
      const {left, right, width} = mark.getBoundingClientRect();
      return width >= 12 && left >= 0 && right <= innerWidth;
    }),
  );
  assert.deepEqual(inside, Array(7).fill(true));
  await ctx.shot(narrow, "sidebar-200px");
  await narrow.close();

  const palette = await ctx.openExtensionPage("contexts.html", {width: 780, height: 580});
  await ctx.paletteLoaded(palette);
  const find = async query => {
    await palette.$eval("#search", field => field.select());
    await palette.type("#search", query);
    await ctx.settle();
    return palette.$eval("#results [role=option]", row => ({
      title: row.querySelector(".label").innerText.trim(),
      failed: row.querySelector(".failed-mark")?.getAttribute("aria-label") ?? null,
    }));
  };
  const mark = await label("tabFailed");
  assert.deepEqual(await find("#northern oak"), {title: TITLES[0], failed: mark});
  assert.ok((await ctx.text(palette, "#preview")).includes(mark));
  await ctx.shot(palette, "palette-failed");
  assert.deepEqual(await find("travel"), {title: "Holiday", failed: mark});
  await palette.$eval("#search", field => field.select());
  await palette.keyboard.press("Backspace");
  await ctx.settle();
  await ctx.shot(palette, "palette-failed-all");
  await palette.close();
  await ctx.refocus(sidebar);

  // The context keeps the pages' own titles.
  const {contextId} = (await call("window.list")).find(win => win.id === windowId);
  await call("context.save");
  const saved = (await call("context.get", {contextId})).tabs;
  const savedTitles = ids.map(({id}) => saved.find(tab => tab.id === id)).map(tab => tab.pageTitle ?? null);
  assert.deepEqual(savedTitles, [...TITLES, null, null]);

  // The site is back: the mark goes away as each page loads, also in the tab without a title.
  server = await site(port);
  for (const index of [0, 1, 2, 3, 4]) await reload(index, {fails: false});
  await until("marks gone", async () => (await failed()).join() === "false,false,false,false,false,true");
  assert.equal((await rows())[0].name, TITLES[0]);
  assert.equal(await sidebar.$("#pinned-shortcuts .failed-mark"), null);
  await ctx.shot(sidebar, "sidebar-loaded-again");

  // A working page that clears its title and sets another one, and a crashed tab, look alike to the extension. Neither is
  // marked, and the context keeps the crashed page's own title.
  const shown = async url => {
    const tab = (await call("tree.get", {appearance: true})).find(item => item.url === url);
    return tab && {title: tab.title, failed: !!tab.failed};
  };
  const inboxUrl = ctx.pageUrl("Inbox");
  const inbox = await ctx.openTab(inboxUrl);
  await until("the page's title", async () => (await shown(inboxUrl))?.title === "Inbox");
  const retitle = async title => {
    await inbox.evaluate(text => {
      document.title = text;
    }, title);
    await until(`title "${title}"`, async () => (await shown(inboxUrl)).title === (title || inboxUrl.slice(7)));
  };
  await retitle("");
  await retitle("Inbox (2)");
  assert.deepEqual(await shown(inboxUrl), {title: "Inbox (2)", failed: false});
  await retitle("Inbox (3)");
  await ctx.inFirefox(`{
    const {gBrowser} = Services.wm.getMostRecentWindow("navigator:browser");
    const {osPid} = gBrowser.selectedBrowser.frameLoader.remoteTab;
    Cc["@mozilla.org/processtools-service;1"].getService(Ci.nsIProcessToolsService).kill(osPid);
  }`);
  // For a moment, the crashed tab can be about:blank.
  await until("the crash", async () => {
    const tab = await shown(inboxUrl);
    return tab && !/^(Inbox|127)/.test(tab.title);
  });
  log("the crashed tab", await shown(inboxUrl));
  assert.equal((await shown(inboxUrl)).failed, false);
  await call("context.save");
  const kept = (await call("context.get", {contextId})).tabs.find(tab => tab.url === inboxUrl);
  assert.equal(kept.pageTitle, "Inbox (3)");
  await ctx.refocus(sidebar);

  // Offline.
  await ctx.inFirefox("Services.io.offline = true");
  try {
    await sidebar.evaluate(
      id => browser.tabs.update(id, {url: "https://example.com/offline"}).then(() => {}),
      native(4),
    );
    await until("offline tab marked", async () => {
      const row = (await rows())[4];
      return row.failed && row.title === "https://example.com/offline";
    });
  } finally {
    await ctx.inFirefox("Services.io.offline = false");
  }
  await stop(server);
}
