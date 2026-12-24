// The title of a page that failed to load stays with its tab: in a copy made by Context Tree or by Firefox, and in a tab
// that moves to a new context after Firefox reopened its window, when only the saved context has the title (#370). Your
// tabs shows that title with the mark (#367). Works with --locale pl.

import {createServer} from "node:http";

export default async function failedTabTitles(ctx) {
  const {assert, log} = ctx;
  const until = async (what, done) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await done()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const site = async port => {
    const server = createServer(({url}, response) => {
      response.setHeader("content-type", "text/html");
      // Firefox restores a copy from its cache if it can, and then it does not fail.
      response.setHeader("cache-control", "no-store");
      response.end(`<!doctype html><title>${decodeURIComponent(url.slice(1))}</title><p>Page`);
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
  const address = title => `http://127.0.0.1:${port}/${encodeURIComponent(title)}`;
  const REPORT = "Weekly report on the northern oak plantings";
  const PLANS = "Travel plans";

  const setup = await ctx.openExtensionPage("options.html", {width: 900, height: 700});
  const call = (method, params) => ctx.call(setup, method, params);
  const tree = async windowId => {
    const tabs = await call("tree.get", {windowId, appearance: true});
    return tabs.map(({id, title, url, failed, discarded}) => ({id, title, url, failed: !!failed, discarded}));
  };
  const windowId = await setup.evaluate(
    async urls => {
      const win = await browser.windows.create({url: urls[0]});
      for (const url of urls.slice(1)) await browser.tabs.create({windowId: win.id, url, active: false});
      return win.id;
    },
    [ctx.pageUrl("Home"), address(REPORT), address(PLANS)],
  );
  await until(
    "pages loaded",
    async () => (await tree(windowId)).map(tab => tab.title).join() === `Home,${REPORT},${PLANS}`,
  );
  await call("context.bind", {windowId, name: "Planting"});
  await stop(server);
  const failed = async (id, url, count = 1) => {
    const tabs = (await tree(id)).filter(tab => tab.url === url);
    return tabs.length === count && tabs.every(tab => tab.failed);
  };
  const [, report, plans] = await tree(windowId);
  await call("tab.reload", {windowId, tabIds: (await tree(windowId)).slice(1).map(tab => tab.id)});
  await until("both failed", async () => (await failed(windowId, address(REPORT))) && failed(windowId, address(PLANS)));

  // A copy by Context Tree, and one by Firefox itself.
  await call("tab.duplicate", {windowId, tabIds: [report.id]});
  await until("a failed copy", () => failed(windowId, address(REPORT), 2));
  await setup.evaluate(async id => {
    const [tab] = await browser.tabs.query({windowId: id, index: 1});
    await browser.tabs.duplicate(tab.id);
  }, windowId);
  await until("two failed copies", () => failed(windowId, address(REPORT), 3));
  const copies = (await tree(windowId)).filter(tab => tab.url === address(REPORT));
  log("copies", copies);
  assert.deepEqual(
    copies.map(tab => tab.title),
    [REPORT, REPORT, REPORT],
  );
  assert.equal(new Set(copies.map(tab => tab.id)).size, 3);

  // Your tabs.
  await ctx.refocus(setup);
  const page = await ctx.openExtensionPage("tabs.html", {width: 900, height: 900});
  const rows = () =>
    page.$$eval("#tabs-duplicates li", items =>
      items.map(item => ({
        title: item.querySelector("strong").innerText.trim(),
        mark: item.querySelector(".failed-mark")?.getAttribute("aria-label") ?? null,
      })),
    );
  const mark = await setup.evaluate(() => browser.i18n.getMessage("tabFailed"));
  await until("the page", async () => (await rows()).length > 0);
  assert.deepEqual(await rows(), [{title: REPORT, mark}]);
  await page.$eval("#tabs-duplicates", list => list.scrollIntoView({block: "center"}));
  await ctx.shot(page, "your-tabs-failed");
  await ctx.colorScheme(page, "light");
  await ctx.shot(page, "your-tabs-failed-light");
  await ctx.colorScheme(page, "dark");
  server = await site(port);
  await call("tab.reload", {windowId, tabIds: copies.map(tab => tab.id)});
  await until("the mark is gone", async () => (await rows())[0]?.mark === null);
  assert.deepEqual(await rows(), [{title: REPORT, mark: null}]);
  await stop(server);

  // A page that changes its icon all the time does not keep the page from counting a new tab.
  const flickering = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(`<!doctype html><title>Flickering</title><link rel="icon" id="icon"><script>
      const canvas = Object.assign(document.createElement("canvas"), {width: 16, height: 16});
      const paint = canvas.getContext("2d");
      let step = 0;
      setInterval(() => {
        step += 40;
        paint.fillStyle = "hsl(" + step + ", 90%, 50%)";
        paint.fillRect(0, 0, 16, 16);
        icon.href = canvas.toDataURL();
      }, 100);
    </script>`);
  });
  flickering.unref();
  await new Promise(resolve => flickering.listen(0, "127.0.0.1", resolve));
  // In a window of its own, so that Firefox does not slow it down as a background tab.
  const flicker = await setup.evaluate(
    async url => (await browser.windows.create({url})).tabs[0].id,
    `http://127.0.0.1:${flickering.address().port}/`,
  );
  await page.evaluate(id => {
    window.icons = 0;
    browser.tabs.onUpdated.addListener((tab, change) => {
      if (tab === id && change.favIconUrl) window.icons++;
    });
  }, flicker);
  await until("changing icons", () => page.evaluate(() => window.icons > 10));
  const openTabs = () => page.$eval("#tab-counts .tab-count", count => Number(count.textContent));
  const count = await openTabs();
  const started = Date.now();
  await setup.evaluate(
    id => browser.tabs.create({windowId: id, url: "about:blank", active: false}).then(() => {}),
    windowId,
  );
  await until("the new tab to be counted", async () => (await openTabs()) === count + 1);
  const icons = await page.evaluate(() => window.icons);
  log("counting a new tab", {ms: Date.now() - started, icons});
  assert.ok(Date.now() - started < 4000, "counted soon");
  await setup.evaluate(id => browser.tabs.remove(id), flicker);
  flickering.closeAllConnections();
  flickering.close();
  await page.close();

  // Firefox reopens the closed window: the unloaded tab most often has its address for a title.
  await call("tab.close", {windowId, tabIds: copies.slice(1).map(tab => tab.id)});
  await call("context.save", {windowId});
  await setup.evaluate(async id => {
    await browser.windows.remove(id);
  }, windowId);
  await ctx.settle(500);
  const reopened = await setup.evaluate(async () => (await browser.sessions.restore()).window.id);
  await until("the window is back", async () => (await tree(reopened)).some(tab => tab.id === plans.id));
  const native = await setup.evaluate(
    id => browser.tabs.query({windowId: id}).then(tabs => tabs.map(tab => tab.title)),
    reopened,
  );
  log("Firefox's titles in the reopened window", native);
  await call("tab.move", {windowId: reopened, tabIds: [plans.id], newContextName: "Later"});
  const later = (await call("context.list")).find(context => context.name === "Later");
  const [moved] = await tree(later.windowId);
  log("moved", moved);
  assert.deepEqual([moved.id, moved.title, moved.failed], [plans.id, PLANS, true]);
  await call("context.park", {windowId: later.windowId});
  const saved = (await call("context.get", {contextId: later.id})).tabs;
  assert.deepEqual(
    saved.map(tab => tab.pageTitle),
    [PLANS],
  );
}
