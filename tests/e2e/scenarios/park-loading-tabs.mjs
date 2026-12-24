// Parking while a tab still waits for its site (#270). Firefox does not report such a tab's address, so parking waits a
// moment for it, and otherwise stops and names the tab. Tabs that Context Tree opened are saved at once.
export default async function parkLoadingTabs(ctx) {
  const {assert} = ctx;
  const control = await ctx.openExtensionPage("options.html");
  const call = (method, params = {}) => ctx.call(control, method, params);
  const attempt = (method, params) =>
    control.evaluate((m, p) => browser.runtime.sendMessage({v: 1, method: m, params: p}), method, params);
  const slow = (title, ms) => `${ctx.pageUrl(title)}&slow=${ms}`;
  const tabs = windowId => control.evaluate(id => browser.tabs.query({windowId: id}), windowId);
  const until = async (what, check) => {
    for (let i = 0; i < 80; i++) {
      if (await check().catch(() => false)) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  // A window with a page, on which a middle click opens the link in a new tab.
  const openLinks = async (title, link) => {
    const windowId = await control.evaluate(async url => (await browser.windows.create({url})).id, ctx.pageUrl(title));
    let page;
    await until(`${title} opened`, async () => {
      for (const candidate of await ctx.browser.pages()) {
        if ((await candidate.title().catch(() => "")) === title) page = candidate;
      }
      return page;
    });
    await page.evaluate(href => {
      const anchor = Object.assign(document.createElement("a"), {href, textContent: "Report", id: "link"});
      document.body.append(anchor);
    }, link);
    await page.click("#link", {button: "middle"});
    await until("the link's tab", async () => (await tabs(windowId)).length === 2);
    return windowId;
  };
  const savedUrls = async contextId => (await call("context.get", {contextId})).tabs.map(tab => tab.url);

  // A site that answers within the wait.
  const soon = slow("Soon", 1200);
  const first = await openLinks("First", soon);
  assert.equal((await tabs(first))[1].url, "about:blank", "Firefox does not tell the address yet");
  const parked = await call("context.park", {windowId: first, name: "First"});
  assert.deepEqual(await savedUrls(parked.id), [ctx.pageUrl("First"), soon]);

  // One that takes longer: nothing is saved or closed, and the sidebar names the tab.
  const late = slow("Late", 9000);
  const second = await openLinks("Second", late);
  await call("context.bind", {windowId: second, name: "Second"});
  const reply = await attempt("context.park", {windowId: second});
  ctx.log("refused", reply);
  assert.equal(reply.code, "tabsNotLoaded");
  assert.match(reply.params[0], /late\?title=Late/);
  assert.equal((await tabs(second)).length, 2);
  await until("the late page shows", async () => (await tabs(second))[1].url === late);
  const {id} = (await call("context.list")).find(context => context.name === "Second");
  await call("context.park", {windowId: second});
  assert.deepEqual(await savedUrls(id), [ctx.pageUrl("Second"), late]);

  // Reopened and parked again at once: the selected page has not loaded, but its address is known.
  const {windowId: reopened} = await call("context.open", {contextId: parked.id});
  const started = Date.now();
  await call("context.park", {windowId: reopened});
  ctx.log("parked right after opening", {ms: Date.now() - started});
  assert.deepEqual(await savedUrls(parked.id), [ctx.pageUrl("First"), soon]);

  // An address typed on the start page of a new window.
  const fresh = await call("context.create", {name: "Fresh"});
  await until("the start page", async () => (await tabs(fresh.windowId))[0].status === "complete");
  ctx.log("start page", (await tabs(fresh.windowId))[0].url);
  await ctx.inFirefox(`(() => {
    const win = Services.wm.getMostRecentWindow("navigator:browser");
    win.gURLBar.value = ${JSON.stringify(slow("Typed", 6000))};
    win.gURLBar.handleCommand();
  })()`);
  await until("it loads", async () => (await tabs(fresh.windowId))[0].status === "loading");
  assert.equal((await attempt("context.park", {windowId: fresh.windowId})).code, "tabsNotLoaded");
  await until("the typed page", async () => (await tabs(fresh.windowId))[0].url === slow("Typed", 6000));
  await call("context.park", {windowId: fresh.windowId});
  assert.deepEqual(await savedUrls(fresh.id), [slow("Typed", 6000)]);

  // Another address typed in a tab that Context Tree opened, before its page shows (#281).
  const typedOver = slow("Typed over", 8000);
  const {id: replaced} = await call("context.import", {
    name: "Replaced",
    containers: [],
    tabs: [
      {
        id: "1",
        parentId: null,
        title: "First address",
        url: slow("First address", 30000),
        active: true,
        pinned: false,
        folded: false,
        containerId: null,
      },
    ],
  });
  const {windowId: replacing} = await call("context.open", {contextId: replaced});
  await until("the first address loads", async () => /first-address/.test((await tabs(replacing))[0].title));
  await ctx.inFirefox(`(() => {
    const win = Services.wm.getMostRecentWindow("navigator:browser");
    win.gURLBar.value = ${JSON.stringify(typedOver)};
    win.gURLBar.handleCommand();
  })()`);
  await until("the second one loads", async () => /typed-over/.test((await tabs(replacing))[0].title));
  const stopped = await attempt("context.park", {windowId: replacing});
  assert.equal(stopped.code, "tabsNotLoaded");
  assert.match(stopped.params[0], /typed-over/);
  await until("the second page", async () => (await tabs(replacing))[0].url === typedOver);
  await call("context.park", {windowId: replacing});
  assert.deepEqual(await savedUrls(replaced), [typedOver]);

  // A page whose site doesn't answer keeps the title it was saved with (#289).
  const {id: report} = await call("context.import", {
    name: "Reports",
    containers: [],
    tabs: [
      {
        id: "1",
        parentId: null,
        title: "Weekly report",
        url: slow("Weekly report", 30000),
        active: true,
        pinned: false,
        folded: false,
        containerId: null,
      },
    ],
  });
  for (let round = 0; round < 2; round++) {
    const {windowId: waiting} = await call("context.open", {contextId: report});
    await until("the report loads", async () => /weekly-report/.test((await tabs(waiting))[0].title));
    await call("context.park", {windowId: waiting});
    const [page] = (await call("context.get", {contextId: report})).tabs;
    assert.deepEqual([page.title, page.url], ["Weekly report", slow("Weekly report", 30000)]);
  }

  // A window that closes while Park waits keeps the tabs opened since its last save (#283).
  const {id: closing} = (await call("context.list")).find(context => context.name === "First");
  const {windowId: fourth} = await call("context.open", {contextId: closing});
  await until("its pages", async () => (await tabs(fourth)).some(tab => tab.title === "First"));
  await ctx.settle(6000);
  await control.evaluate(
    async (windowId, pages) => {
      for (const url of pages) await browser.tabs.create({windowId, url, active: false});
    },
    fourth,
    [ctx.pageUrl("Just opened"), slow("Hangs", 30000)],
  );
  await until("the new page", async () => (await tabs(fourth)).some(tab => tab.title === "Just opened"));
  const parking = attempt("context.park", {windowId: fourth});
  await ctx.settle(900);
  await control.evaluate(id => browser.windows.remove(id), fourth);
  assert.equal((await parking).ok, false);
  assert.ok((await savedUrls(closing)).includes(ctx.pageUrl("Just opened")));

  // The message in the sidebar.
  const here = await control.evaluate(async () => (await browser.windows.getCurrent()).id);
  await call("context.bind", {windowId: here, name: "Third"});
  const page = await ctx.openTab(ctx.pageUrl("Third"));
  await page.evaluate(
    href => {
      document.body.append(Object.assign(document.createElement("a"), {href, textContent: "Report", id: "link"}));
    },
    slow("Never", 30000),
  );
  await page.click("#link", {button: "middle"});
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 320, height: 520});
  await sidebar.waitForSelector("#park:not([disabled])");
  await sidebar.click("#park");
  await sidebar.waitForFunction(() => document.querySelector("#park-dialog").open);
  await sidebar.click("#park-confirm");
  const waiting = await sidebar.evaluate(() => browser.i18n.getMessage("waitingForTabs"));
  await until("the sidebar says that it waits", async () => (await ctx.text(sidebar, "#status")) === waiting);
  const expected = await sidebar.evaluate(() => browser.i18n.getMessage("error_tabsNotLoaded", ["X"]).split("X")[0]);
  await until("the sidebar says why", async () => (await ctx.text(sidebar, "#status")).includes(expected.trim()));
  assert.match(await ctx.focused(sidebar), /^button#park/, "the focus goes back to Park");
  await ctx.shot(sidebar, "not-loaded");
  assert.deepEqual(ctx.consoleErrors, []);
}
