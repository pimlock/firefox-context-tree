// Container tabs in real Firefox: the sidebar's icon, a new tab in a container and reopening a tab in another one from
// the tab menu with the keyboard, the palette's commands, and a saved context whose container was deleted.
export default async function containerTabs(ctx) {
  const {assert} = ctx;
  const page = await ctx.openExtensionPage("sidebar.html", {width: 320, height: 620});
  const windowId = await page.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params = {}) => ctx.call(page, method, {windowId, ...params});
  const message = (key, subs = []) => page.evaluate((k, s) => browser.i18n.getMessage(k, s), key, subs);
  const containers = new Map(
    await page.evaluate(async () =>
      (await browser.contextualIdentities.query({})).map(item => [item.name, item.cookieStoreId]),
    ),
  );
  const names = new Map([...containers].map(([name, id]) => [id, name]));
  // "title:container" of each web page in the strip, in order.
  const strip = async () =>
    (await page.evaluate(async id => browser.tabs.query({windowId: id}), windowId))
      .filter(tab => /^http/.test(tab.url))
      .map(tab => `${new URL(tab.url).searchParams.get("title")}:${names.get(tab.cookieStoreId) ?? "-"}`)
      .join(" ");
  const until = async (what, expected, read) => {
    let last;
    for (let i = 0; i < 50; i++) {
      last = await read().catch(error => error.message);
      if (JSON.stringify(last) === JSON.stringify(expected)) return ctx.log(what, last);
      await ctx.settle(100);
    }
    assert.deepEqual(last, expected, what);
  };
  const row = id => `#tree [data-tab-id="${id}"]`;
  const mark = id =>
    page.evaluate(selector => document.querySelector(`${selector} > .row .container-mark`)?.title ?? null, row(id));
  const press = async (...keys) => {
    for (const key of keys) {
      await page.keyboard.press(key);
      await ctx.settle(60);
    }
  };
  // Opens the row's menu and one of its container items, then picks a container, all with the keyboard.
  const choose = async (id, item, container) => {
    await page.focus(row(id));
    await ctx.settle(300);
    await ctx.contextMenu(page, `${row(id)} > .row .tab`);
    const walk = async label => {
      for (let i = 0; i < 40; i++) {
        if ((await page.evaluate(() => document.activeElement.textContent)) === label) return;
        await press("ArrowDown");
      }
      throw new Error(`No menu item "${label}"`);
    };
    await walk(await message(item));
    await press("ArrowRight");
    if (!container) return;
    await walk(container);
    await press("Enter");
  };

  const ids = {};
  for (const [name, parent, container] of [["Inbox"], ["Mail", "Inbox"], ["Bank", undefined, "Banking"], ["Wiki"]]) {
    const {id} = await call("tab.open", {
      url: ctx.pageUrl(name),
      active: false,
      parentId: ids[parent],
      ...(container && {containerId: containers.get(container)}),
    });
    ids[name] = id;
  }
  await until("tabs open", "Inbox:- Mail:- Bank:Banking Wiki:-", strip);
  await call("tab.note.set", {tabId: ids.Inbox, note: "Reply to Ana"});
  const group = await call("group.create", {tabIds: [ids.Bank], title: "Money", color: "green"});
  // The sidebar has drawn the last changes, so no row is replaced under the pointer.
  await page.waitForSelector(`#tree .tab-group ${row(ids.Bank).replace("#tree ", "")}`);
  await page.waitForSelector(`${row(ids.Inbox)} > .row .note-marker`);
  assert.equal(await mark(ids.Bank), await message("containerOfTab", ["Banking"]));

  await choose(ids.Inbox, "menuReopenInContainer");
  await ctx.shot(page, "choose-container");
  const options = await page.$$eval("#tab-menu button", buttons => buttons.map(button => button.textContent));
  assert.deepEqual(options, [...containers.keys()], "No container is the tab's current one, so it is left out");
  await press("Escape");
  await choose(ids.Inbox, "menuReopenInContainer", "Work");
  await until("Inbox reopened", "Inbox:Work Mail:- Bank:Banking Wiki:-", strip);
  await until("its icon shows", await message("containerOfTab", ["Work"]), () => mark(ids.Inbox));
  const focusedId = () => page.evaluate(() => document.activeElement.dataset.tabId);
  await until("focus stays on the row", ids.Inbox, focusedId);
  const tree = await call("tree.get");
  const inbox = tree.find(tab => tab.id === ids.Inbox);
  assert.equal(inbox.note, "Reply to Ana");
  assert.equal(tree.find(tab => tab.id === ids.Mail).parentId, ids.Inbox, "its child stays under it");

  // The tab it replaced comes back beside it, with Firefox's and with Context Tree's command (#279).
  const inboxTree = async () =>
    (await call("tree.get"))
      .filter(tab => /Inbox|Mail/.test(tab.url))
      .map(tab => {
        const title = new URL(tab.url).searchParams.get("title");
        const known = Object.values(ids).includes(tab.id);
        return `${title}:${names.get(tab.cookieStoreId) ?? "-"}${known ? "" : " new"}${tab.parentId ? " child" : ""}`;
      });
  for (const [how, reopen] of [
    [
      "Firefox",
      () =>
        ctx.inFirefox(`(() => {
          const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
          const {windowTracker} = ExtensionParent.apiManager.global;
          windowTracker.getWindow(${windowId}).document.getElementById("History:UndoCloseTab").doCommand();
        })()`),
    ],
    ["Context Tree", () => call("tab.closed.restore", {latest: true})],
  ]) {
    await reopen();
    await until(`${how} reopens the old tab`, ["Inbox:- new", "Inbox:Work", "Mail:- child"], inboxTree);
    const old = (await call("tree.get")).find(tab => /Inbox/.test(tab.url) && tab.id !== ids.Inbox);
    assert.equal(old.note, "Reply to Ana");
    await call("tab.close", {tabIds: [old.id]});
    await until("closed again", ["Inbox:Work", "Mail:- child"], inboxTree);
  }
  // The reopened tabs came to the front.
  await ctx.refocus(page);

  await choose(ids.Bank, "menuReopenInContainer", "Personal");
  await until("a group's only tab", "Inbox:Work Mail:- Bank:Personal Wiki:-", strip);
  assert.deepEqual(
    (await call("group.list")).map(item => [item.id, item.title]),
    [[group.id, "Money"]],
  );

  await choose(ids.Wiki, "menuNewTabInContainer", "Shopping");
  const last = async () => {
    const tab = (await page.evaluate(async id => browser.tabs.query({windowId: id}), windowId)).at(-1);
    return [names.get(tab.cookieStoreId), tab.active];
  };
  await until("new tab in a container", ["Shopping", true], last);
  await ctx.settle(300);
  await ctx.shot(page, "dark");
  await ctx.colorScheme(page, "light");
  await ctx.settle(200);
  await ctx.shot(page, "light");

  // The palette.
  await call("tab.focus", {tabId: ids.Wiki});
  const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 640, height: 480, active: false});
  await palette.waitForSelector("#results [role=option]");
  await palette.focus("#search");
  await palette.keyboard.type("in container");
  await ctx.settle(200);
  await ctx.shot(palette, "palette-commands");
  await palette.keyboard.press("Enter");
  await ctx.settle(300);
  await ctx.shot(palette, "palette-containers");
  await palette.close().catch(() => {});

  // A saved context with a tab of a container that is gone.
  const saved = {label: "", parentId: null, pinned: false, folded: false, group: false};
  const context = await call("context.import", {
    name: "Old project",
    containers: [{id: "x", name: "Gone", color: "red", icon: "circle"}],
    createContainers: true,
    tabs: ["One", "Two"].map((title, index) => ({
      ...saved,
      id: title,
      title,
      url: ctx.pageUrl(title),
      active: !index,
      containerId: index ? null : "x",
    })),
  });
  await page.evaluate(async () => {
    const [gone] = await browser.contextualIdentities.query({name: "Gone"});
    await browser.contextualIdentities.remove(gone.cookieStoreId);
  });
  const before = await ctx.openExtensionPage("contexts.html?window=1", {width: 720, height: 560});
  await ctx.paletteLoaded(before);
  await before.type("#search", "@Old project");
  await until("the palette says so before", true, async () =>
    (await ctx.text(before, "#preview")).includes(await message("containersWillBeLost_one", ["1"])),
  );
  await ctx.shot(before, "deleted-container-preview");
  await before.close().catch(() => {});
  const opened = await call("context.open", {contextId: context.id});
  const stores = await page.evaluate(
    async id => (await browser.tabs.query({windowId: id})).map(tab => tab.cookieStoreId),
    opened.windowId,
  );
  assert.deepEqual(stores, ["firefox-default", "firefox-default"], "both tabs open, without a container");
  const other = await ctx.openExtensionPage("sidebar.html", {width: 320, height: 400});
  assert.equal(await other.evaluate(async () => (await browser.windows.getCurrent()).id), opened.windowId);
  await until("the window's sidebar says so", await message("containersLost_one", ["1"]), () =>
    ctx.text(other, "#status"),
  );
  await ctx.shot(other, "deleted-container");
  assert.deepEqual(ctx.consoleErrors, []);
}
