// What is stored for a tab is not lost:
// - A tab that moves to another window keeps its ID, name, note, parent and age, in Firefox's stored value too, so also
//   after the extension restarts (#241). Firefox carries a loaded tab's value to a new window only when that window
//   has painted, so the tree is read all the while, as an open sidebar does. An unloaded tab's value it drops.
// - Parking after a page failed to load keeps the page title known before (#218).
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync} from "node:fs";
import {createServer} from "node:http";
import {createServer as createTlsServer} from "node:https";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {isDeepStrictEqual} from "node:util";

// More of them need more memory than a run gets. tests/test_tab_identity.js covers many more orders of events.
const MOVES = 60;
const COPIES = 20;
const EXTENSION_ID = "context-tree@pimlock.github.io";
const TABS =
  'ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs").ExtensionParent.apiManager.global';

// A server with a certificate that Firefox does not trust.
async function untrustedServer() {
  const dir = mkdtempSync(join(tmpdir(), "ct-cert-"));
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  try {
    const args = ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost"];
    execFileSync("openssl", [...args, "-keyout", key, "-out", cert], {stdio: "ignore"});
    const server = createTlsServer({key: readFileSync(key), cert: readFileSync(cert)}, (_, response) => response.end());
    await new Promise(done => server.listen(0, "127.0.0.1", done));
    return server;
  } finally {
    rmSync(dir, {recursive: true});
  }
}

export default async function keepTabIdentity(ctx) {
  const {assert} = ctx;
  // Checked last, so that a run on a version with these bugs reports all of them.
  const failures = [];
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const until = async (label, check) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${label}`);
  };

  const open = (title, parentId) =>
    ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl(title), active: false, parentId});
  const parent = await open("Parent");
  const mover = await open("Mover", parent.id);
  const named = {windowId, tabId: mover.id};
  await ctx.call(sidebar, "tab.name.set", {...named, name: "Tax return"});
  await ctx.call(sidebar, "tab.note.set", {...named, note: "Due in April"});
  await until("the page loads", () =>
    sidebar.evaluate(async id => (await browser.tabs.get(id)).title === "Mover", mover.tabId),
  );

  const identity = ({id, label, note, parentId, openedAt}) => ({id, label, note, parentId, openedAt});
  const inWindow = async (id, tabId) =>
    identity((await ctx.call(sidebar, "tree.get", {windowId: id})).find(tab => tab.tabId === tabId));
  // What Firefox itself stores, past the extension's cache.
  const inFirefox = async tabId =>
    identity((await sidebar.evaluate(id => browser.sessions.getTabValue(id, "node"), tabId)) ?? {});
  const before = await inWindow(windowId, mover.tabId);
  assert.deepEqual([before.label, before.note, before.parentId], ["Tax return", "Due in April", parent.id]);
  await ctx.shot(sidebar, "before-moves");

  // Reads the home window's tree over and over while the tab moves to a new window, and back if `back`.
  const move = (tabId, back) =>
    sidebar.evaluate(
      async (id, home, back) => {
        let moving = true;
        const reads = (async () => {
          while (moving) await browser.runtime.sendMessage({v: 1, method: "tree.get", params: {windowId: home}});
        })();
        const {index} = await browser.tabs.get(id);
        const created = await browser.windows.create({tabId: id, focused: !back});
        if (back) await browser.tabs.move(id, {windowId: home, index});
        moving = false;
        await reads;
        return created.id;
      },
      tabId,
      windowId,
      back,
    );

  const lost = [];
  let last = JSON.stringify(before);
  for (let i = 0; i < MOVES; i++) {
    await move(mover.tabId, true);
    const [shown, stored] = [await inWindow(windowId, mover.tabId), await inFirefox(mover.tabId)];
    if ([shown, stored].some(value => JSON.stringify(value) !== last)) lost.push({i, shown, stored});
    last = JSON.stringify(stored);
  }
  ctx.log("moves out and back", {moves: MOVES, changed: lost.length, first: lost[0]});

  // An unloaded tab moved to a window of its own, which gets the focus.
  await sidebar.evaluate(id => browser.tabs.discard(id), mover.tabId);
  const newWindowId = await move(mover.tabId, false);
  await ctx.settle(500);
  const {parentId: _, ...moved} = await inWindow(newWindowId, mover.tabId);
  ctx.log("unloaded tab in its own window", moved);

  // A copy made by Firefox starts with a copy of the stored value; it gets its own ID and keeps it.
  await ctx.refocus(sidebar);
  const copyId = await sidebar.evaluate(
    async id => (await browser.tabs.duplicate(id, {active: false})).id,
    parent.tabId,
  );
  const copy = await inWindow(windowId, copyId);
  assert.notEqual(copy.id, parent.id);
  await move(copyId, true);
  const ids = [(await inWindow(windowId, copyId)).id, (await inWindow(windowId, parent.tabId)).id];
  failures.push(() => assert.deepEqual(ids, [copy.id, parent.id]));
  await sidebar.evaluate(id => browser.tabs.remove(id), copyId);

  // Copies that move to another window at once, also in the other order of Firefox's answers (#280), and the times of a
  // copy (#318).
  const options = await ctx.openExtensionPage("options.html");
  const target = await options.evaluate(async url => (await browser.windows.create({url})).id, ctx.pageUrl("Target"));
  await ctx.call(options, "tab.note.set", {windowId, tabId: parent.id, note: "Bring it back"});
  await ctx.call(options, "tab.name.set", {windowId, tabId: parent.id, name: "Garden tools"});
  const source = await inFirefox(parent.tabId);
  const copies = await options.evaluate(
    async (id, to, count) => {
      const made = [];
      for (let i = 0; i < count; i++) {
        const {id: copyId} = await browser.tabs.duplicate(id, {active: false});
        await browser.tabs.move(copyId, {windowId: to, index: -1});
        made.push(copyId);
      }
      return made;
    },
    parent.tabId,
    target,
    COPIES,
  );
  await ctx.settle(3000);
  const own = [];
  for (const id of copies) own.push(await inFirefox(id));
  const wrong = own.filter(
    ({id, label, note, openedAt}) =>
      !id || id === source.id || label !== "Garden tools" || note !== "Bring it back" || openedAt <= source.openedAt,
  );
  ctx.log("copies moved at once", {copies: own.length, ids: new Set(own.map(({id}) => id)).size, wrong});
  failures.push(() => assert.deepEqual(wrong, []));
  failures.push(() => assert.equal(new Set(own.map(({id}) => id)).size, COPIES));

  // Firefox gives a copy its value only once the copied page has answered, so a busy page makes it late (#440).
  const busyServer = createServer((_, response) => {
    response.writeHead(200, {"content-type": "text/html; charset=utf-8"});
    response.end(`<!doctype html><title>Busy</title><script>
      addEventListener("hashchange", () => {
        const end = performance.now() + Number(location.hash.slice(1));
        while (performance.now() < end);
      });
    </script>`);
  });
  await new Promise(done => busyServer.listen(0, "127.0.0.1", done));
  const busyUrl = `http://127.0.0.1:${busyServer.address().port}/`;
  const late = [];
  for (const busy of [50, 400]) {
    for (const how of ["stays", "moves at once", "moves later", "is shown", "is made by Context Tree"]) {
      const page = await open("Busy", parent.id);
      await options.evaluate((id, url) => browser.tabs.update(id, {url}).then(() => {}), page.tabId, busyUrl);
      await until("the busy page loads", () =>
        options.evaluate(async id => (await browser.tabs.get(id)).title === "Busy", page.tabId),
      );
      await ctx.call(options, "tab.note.set", {windowId, tabId: page.id, note: "Bring it back"});
      await ctx.call(options, "tab.name.set", {windowId, tabId: page.id, name: "Garden tools"});
      const isOurs = how === "is made by Context Tree";
      const making = options.evaluate(
        async (id, url, active, isOurs, node, home) => {
          await browser.tabs.update(id, {url});
          await new Promise(done => setTimeout(done, 10));
          if (!isOurs) return (await browser.tabs.duplicate(id, {active})).id;
          const known = new Set((await browser.tabs.query({windowId: home})).map(tab => tab.id));
          const params = {windowId: home, tabIds: [node]};
          await browser.runtime.sendMessage({v: 1, method: "tab.duplicate", params});
          return (await browser.tabs.query({windowId: home})).find(tab => !known.has(tab.id)).id;
        },
        page.tabId,
        `${busyUrl}#${busy}`,
        how === "is shown",
        isOurs,
        page.id,
        windowId,
      );
      const id = await making;
      if (how === "moves later") await ctx.settle(300);
      if (how.startsWith("moves")) {
        await options.evaluate((tabId, to) => browser.tabs.move(tabId, {windowId: to, index: -1}), id, target);
      }
      await ctx.settle(1200);
      const [shown, stored] = [await inWindow(how.startsWith("moves") ? target : windowId, id), await inFirefox(id)];
      const isRight = [shown, stored].every(
        node => node.label === "Garden tools" && node.note === "Bring it back" && node.id === shown.id,
      );
      if (!isRight || shown.id === page.id) late.push({busy, how, shown, stored});
      await options.evaluate(ids => browser.tabs.remove(ids), [id, page.tabId]);
    }
  }
  ctx.log("copies of a busy page", {wrong: late});
  failures.push(() => assert.deepEqual(late, []));

  // Meanwhile the original moves or closes. Each tab has its own ID, and the contexts have saved these tabs only (#440).
  const mixed = [];
  const newContext = async name => {
    const id = await options.evaluate(async url => (await browser.windows.create({url})).id, ctx.pageUrl(name));
    await until(`${name} opens`, () =>
      options.evaluate(async win => (await browser.tabs.query({windowId: win}))[0].status === "complete", id),
    );
    return {windowId: id, contextId: (await ctx.call(options, "context.bind", {windowId: id, name})).id};
  };
  let round = 0;
  for (const busy of [300, 1500]) {
    for (const how of [
      "moves",
      "closes",
      "closes and comes back",
      "moves with the copy",
      "moves, copied by Context Tree",
    ]) {
      const [from, to] = [await newContext(`From ${++round}`), await newContext(`To ${round}`)];
      const at = {windowId: from.windowId};
      const original = await ctx.call(options, "tab.open", {...at, url: busyUrl, active: false});
      await until("the busy page loads", () =>
        options.evaluate(async id => (await browser.tabs.get(id)).title === "Busy", original.tabId),
      );
      await ctx.call(options, "tab.note.set", {...at, tabId: original.id, note: "Bring it back"});
      await ctx.call(options, "tab.name.set", {...at, tabId: original.id, name: "Garden tools"});
      const copyId = await options.evaluate(
        async (id, url, node, home, isOurs) => {
          await browser.tabs.update(id, {url});
          await new Promise(done => setTimeout(done, 10));
          const created = new Promise(done => {
            browser.tabs.onCreated.addListener(function listener(tab) {
              browser.tabs.onCreated.removeListener(listener);
              done(tab.id);
            });
          });
          if (isOurs) {
            const params = {windowId: home, tabIds: [node]};
            void browser.runtime.sendMessage({v: 1, method: "tab.duplicate", params});
          } else void browser.tabs.duplicate(id, {active: false});
          return created;
        },
        original.tabId,
        `${busyUrl}#${busy}`,
        original.id,
        from.windowId,
        how.endsWith("Context Tree"),
      );
      await ctx.settle(100);
      const move = id =>
        options.evaluate((tabId, win) => browser.tabs.move(tabId, {windowId: win, index: -1}), id, to.windowId);
      if (how.startsWith("moves")) await move(original.tabId);
      else await options.evaluate(id => browser.tabs.remove(id), original.tabId);
      if (how === "moves with the copy") await move(copyId);
      await ctx.settle(busy + 1500);
      if (how.endsWith("comes back")) await ctx.call(options, "tab.closed.restore", {...at, latest: true});
      await ctx.settle(1500);
      const isBusy = tab => tab.url.startsWith(busyUrl);
      const all = [];
      for (const {windowId: win} of [from, to]) all.push(...(await ctx.call(options, "tree.get", {windowId: win})));
      const tabs = all.filter(isBusy);
      const stored = [];
      for (const {tabId} of tabs) stored.push((await inFirefox(tabId)).id);
      const ids = tabs.map(tab => tab.id);
      const saved = [];
      for (const {contextId: id} of [from, to])
        saved.push(...(await ctx.call(options, "context.get", {contextId: id})).tabs);
      const extra = saved.filter(({id}) => !all.some(tab => tab.id === id));
      const isRight =
        // A copy that moves before it has its page stays an empty tab in Firefox.
        tabs.length === (["closes", "moves with the copy"].includes(how) ? 1 : 2) &&
        new Set(all.map(tab => tab.id)).size === all.length &&
        new Set(ids).size === ids.length &&
        ids.includes(original.id) === (how !== "closes") &&
        isDeepStrictEqual(stored, ids) &&
        tabs.every(tab => tab.label === "Garden tools" && tab.note === "Bring it back") &&
        // The original that the user closed stays saved in its context, as the user saved it there.
        extra.every(tab => tab.id === original.id);
      if (!isRight)
        mixed.push({busy, how, original: original.id, ids, stored, extra: extra.map(tab => [tab.id, tab.title])});
      for (const {windowId: win} of [from, to]) await options.evaluate(id => browser.windows.remove(id), win);
      await ctx.settle(200);
    }
  }
  busyServer.closeAllConnections();
  busyServer.close();
  ctx.log("originals that leave while their page is busy", {wrong: mixed});
  failures.push(() => assert.deepEqual(mixed, []));

  await options.evaluate(id => browser.windows.remove(id), target);
  await options.close();

  await sidebar.evaluate((id, home) => browser.tabs.move(id, {windowId: home, index: -1}), mover.tabId, windowId);
  await ctx.refocus(sidebar);
  await ctx.settle(500);
  await ctx.shot(sidebar, "after-moves");

  // --- Failed loads ---
  let online = true;
  const server = createServer((request, response) => {
    if (!online) return request.socket.destroy();
    const title = decodeURIComponent(request.url.slice(1));
    response.writeHead(200, {"content-type": "text/html; charset=utf-8", "cache-control": "no-store"});
    response.end(`<!doctype html><title>${title}</title>`);
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const site = title => `http://127.0.0.1:${server.address().port}/${encodeURIComponent(title)}`;
  try {
    const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
    const tabsOf = id => palette.evaluate(windowId => browser.tabs.query({windowId}), id);
    const loaded = (id, check) => until("pages settle", async () => (await tabsOf(id)).every(check));
    const saved = async contextId => (await ctx.call(palette, "context.get", {contextId})).tabs;

    const first = await palette.evaluate(async url => (await browser.windows.create({url})).id, site("Weekly report"));
    await loaded(first, tab => tab.title === "Weekly report" && tab.status === "complete");
    const {id: contextId} = await ctx.call(palette, "context.park", {windowId: first, name: "Reports"});

    online = false;
    const {windowId: second} = await ctx.call(palette, "context.open", {contextId});
    const isFailed = tab => tab.favIconUrl === "chrome://global/skin/icons/info.svg";
    await loaded(second, isFailed);
    // A page that loaded after the last save, and then failed to reload.
    online = true;
    const extra = await palette.evaluate(
      async (id, url) => (await browser.tabs.create({windowId: id, url})).id,
      second,
      site("Meeting notes"),
    );
    await until("the second page loads", async () =>
      (await tabsOf(second)).some(
        tab => tab.id === extra && tab.title === "Meeting notes" && tab.status === "complete",
      ),
    );
    online = false;
    await palette.evaluate(id => browser.tabs.reload(id), extra);
    await loaded(second, isFailed);
    ctx.log(
      "titles in Firefox after the failed loads",
      (await tabsOf(second)).map(tab => tab.title),
    );
    await ctx.call(palette, "context.park", {windowId: second});
    const titles = (await saved(contextId)).map(tab => tab.title);
    ctx.log("saved titles after the failed loads", titles);

    await palette.evaluate(() => browser.storage.local.set({"searchIncludeSavedContexts.v1": true}));
    const search = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
    await ctx.paletteLoaded(search);
    await search.type("#search", "#report");
    await ctx.settle(500);
    const results = await ctx.text(search, "#results");
    await ctx.shot(search, "palette-parked-tab");

    // The page works again: its title is read from the page as before.
    online = true;
    const {windowId: third} = await ctx.call(palette, "context.open", {contextId});
    await palette.evaluate(
      async (id, url) => {
        const [tab] = await browser.tabs.query({windowId: id});
        await browser.tabs.update(tab.id, {url, active: true});
      },
      third,
      site("Monthly report"),
    );
    await until("the new page loads", async () => (await tabsOf(third)).some(tab => tab.title === "Monthly report"));
    await ctx.call(palette, "context.park", {windowId: third});
    const later = (await saved(contextId)).map(tab => tab.title);
    ctx.log("saved titles after a later load", later);

    failures.push(() => {
      assert.deepEqual(titles, ["Weekly report", "Meeting notes"]);
      assert.match(results, /Weekly report/);
      assert.equal(later[0], "Monthly report");
    });

    // Firefox shows two error titles before the icon for a certificate error and for a blocked port.
    const untrusted = await untrustedServer();
    try {
      const both = await palette.evaluate(async url => {
        const window = await browser.windows.create({url});
        await browser.tabs.create({windowId: window.id, url, active: false});
        return window.id;
      }, site("Weekly report"));
      await loaded(both, tab => tab.title === "Weekly report" && tab.status === "complete");
      const {id: failing} = await ctx.call(palette, "context.park", {windowId: both, name: "Failing"});
      const urls = [`https://127.0.0.1:${untrusted.address().port}/`, "http://127.0.0.1:25/"];
      await palette.evaluate(
        async (id, urls) => {
          const {"contexts.v1": contexts} = await browser.storage.local.get("contexts.v1");
          for (const [index, tab] of contexts[id].tabs.entries()) tab.url = urls[index];
          await browser.storage.local.set({"contexts.v1": contexts});
        },
        failing,
        urls,
      );
      const {windowId: opened} = await ctx.call(palette, "context.open", {contextId: failing});
      const [, second] = await tabsOf(opened);
      await palette.evaluate(async id => void (await browser.tabs.update(id, {active: true})), second.id);
      const icons = ["warning", "info"].map(name => `chrome://global/skin/icons/${name}.svg`);
      await until("both error pages show", async () =>
        isDeepStrictEqual(
          (await tabsOf(opened)).map(tab => tab.favIconUrl),
          icons,
        ),
      );
      const shownTitles = (await tabsOf(opened)).map(tab => tab.title);
      await ctx.call(palette, "context.park", {windowId: opened});
      const savedTitles = (await saved(failing)).map(tab => tab.title);
      ctx.log("certificate error and blocked port", {shownTitles, savedTitles});
      failures.push(() => assert.deepEqual(savedTitles, ["Weekly report", "Weekly report"]));
    } finally {
      untrusted.close();
      untrusted.closeAllConnections();
    }
  } finally {
    server.close();
  }

  // --- Unloaded tabs, and what is left after the extension restarts ---
  await ctx.refocus(sidebar);
  const containerId = await sidebar.evaluate(
    async () =>
      (await browser.contextualIdentities.create({name: "Keep", color: "blue", icon: "briefcase"})).cookieStoreId,
  );
  const make = async (title, {home = windowId, unload = true, container} = {}) => {
    const {id, tabId} = await ctx.call(sidebar, "tab.open", {
      windowId: home,
      url: ctx.pageUrl(title),
      active: false,
      ...(container && {containerId}),
    });
    await until(`${title} loads`, () =>
      sidebar.evaluate(
        async (id, title) => {
          const tab = await browser.tabs.get(id);
          return tab.title === title && tab.status === "complete";
        },
        tabId,
        title,
      ),
    );
    await ctx.call(sidebar, "tab.name.set", {windowId: home, tabId: id, name: `My ${title}`});
    await ctx.call(sidebar, "tab.note.set", {windowId: home, tabId: id, note: `Note ${title}`});
    if (unload) await sidebar.evaluate(id => browser.tabs.discard(id), tabId);
    return {tabId, container: container ? containerId : "firefox-default", stored: await inFirefox(tabId)};
  };
  const cases = {};

  // Firefox reopens a window with unloaded tabs, and nothing shows them before one moves.
  const closing = await sidebar.evaluate(
    async url => (await browser.windows.create({url, focused: false})).id,
    ctx.pageUrl("Closing window"),
  );
  await make("Closed one", {home: closing, unload: false, container: true});
  await make("Closed two", {home: closing, unload: false});
  await sidebar.evaluate(id => browser.windows.remove(id), closing);
  await until("Firefox lists the closed window", () =>
    sidebar.evaluate(async () => Boolean((await browser.sessions.getRecentlyClosed({maxResults: 1}))[0]?.window)),
  );
  const reopened = await sidebar.evaluate(async () => {
    const [{window}] = await browser.sessions.getRecentlyClosed({maxResults: 1});
    return (await browser.sessions.restore(window.sessionId)).window.id;
  });
  await ctx.settle(1500);
  const [, unread] = await sidebar.evaluate(
    async windowId => (await browser.tabs.query({windowId})).map(({id, discarded}) => ({id, discarded})),
    reopened,
  );
  assert.equal(unread.discarded, true);
  cases["in a container, reopened and never shown, to a new window"] = {
    tabId: unread.id,
    container: containerId,
    stored: await inFirefox(unread.id),
  };
  await ctx.inFirefox(`{
    const tab = ${TABS}.tabTracker.getTab(${unread.id});
    tab.documentGlobal.gBrowser.replaceTabWithWindow(tab);
    1;
  }`);

  const other = await sidebar.evaluate(
    async url => (await browser.windows.create({url, focused: false})).id,
    ctx.pageUrl("Other window"),
  );
  const dragged = await make("Dragged");
  const draggedLoaded = await make("Dragged loaded", {unload: false});
  const moved1 = await make("Moved");
  const contained = await make("Contained", {container: true});
  const unfocused = await make("Unfocused");
  const thereAndBack = await make("There and back");
  const [chosen, alsoChosen] = [await make("Chosen", {unload: false}), await make("Also chosen")];
  Object.assign(cases, {
    "Firefox's own move, to an open window": dragged,
    "Firefox's own move, loaded": draggedLoaded,
    "tabs.move, to an open window": moved1,
    "in a container, to an open window": contained,
    "windows.create, unfocused": unfocused,
    "to an open window and straight back": thereAndBack,
    "first of a selection, to a new window": chosen,
    "second of a selection, to a new window": alsoChosen,
  });
  for (const {tabId} of [dragged, draggedLoaded, contained]) {
    await ctx.inFirefox(`{
      const {tabTracker, windowTracker} = ${TABS};
      windowTracker.getWindow(${other}).gBrowser.adoptTab(tabTracker.getTab(${tabId}), {tabIndex: 1});
      1;
    }`);
  }
  await sidebar.evaluate(
    async (tabId, unfocused, back, other, home) => {
      await browser.tabs.move(tabId, {windowId: other, index: -1});
      await browser.windows.create({tabId: unfocused, focused: false});
      await browser.tabs.move(back, {windowId: other, index: -1});
      await browser.tabs.move(back, {windowId: home, index: -1});
    },
    moved1.tabId,
    unfocused.tabId,
    thereAndBack.tabId,
    other,
    windowId,
  );
  await ctx.inFirefox(`{
    const tabs = [${chosen.tabId}, ${alsoChosen.tabId}].map(id => ${TABS}.tabTracker.getTab(id));
    const {gBrowser} = tabs[0].documentGlobal;
    gBrowser.clearMultiSelectedTabs();
    for (const tab of tabs) gBrowser.addToMultiSelectedTabs(tab);
    gBrowser.replaceTabsWithWindow(tabs[0]);
    1;
  }`);
  await ctx.settle(2000);
  for (const item of Object.values(cases)) item.afterMove = await inFirefox(item.tabId);

  await ctx.flushConsoleErrors();
  await ctx.inFirefox(`(async () => {
    const {AddonManager} = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
    const addon = await AddonManager.getAddonByID("${EXTENSION_ID}");
    await addon.disable();
    await addon.enable();
    return 1;
  })()`);
  await ctx.settle(1500);
  const restarted = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  for (const item of Object.values(cases)) {
    const [at, container] = await restarted.evaluate(async id => {
      const {windowId, cookieStoreId} = await browser.tabs.get(id);
      return [windowId, cookieStoreId];
    }, item.tabId);
    item.sameContainer = container === item.container;
    const node = (await ctx.call(restarted, "tree.get", {windowId: at})).find(tab => tab.tabId === item.tabId);
    item.afterRestart = {id: node.id, label: node.label, note: node.note, openedAt: node.openedAt};
  }
  const kept = Object.entries(cases).map(([name, {stored, afterMove, afterRestart, sameContainer}]) => {
    const {parentId, ...shown} = stored;
    return [name, isDeepStrictEqual(afterMove, stored), isDeepStrictEqual(afterRestart, shown), sameContainer];
  });
  ctx.log("case, kept in Firefox, kept after a restart, same container", kept);
  const sidebarTab = await restarted.evaluate(
    async (windowId, url) => (await browser.tabs.create({windowId, url, active: true})).id,
    other,
    ctx.url("sidebar.html"),
  );
  const after = await ctx.openedPage(ctx.url("sidebar.html"), {
    ready: () => document.querySelectorAll("#tree [role=treeitem]").length > 3,
  });
  await ctx.shot(after, "after-restart");
  await restarted.evaluate(id => browser.tabs.remove(id), sidebarTab);
  failures.push(() =>
    assert.deepEqual(
      kept,
      kept.map(([name]) => [name, true, true, true]),
    ),
  );
  assert.ok(
    Object.values(cases).every(({stored}) => /^My /.test(stored.label)),
    "every case starts with a name",
  );

  for (const check of failures) check();
  assert.equal(lost.length, 0, `${lost.length} of ${MOVES} moves lost what is stored for the tab`);
  assert.deepEqual([moved.id, moved.label, moved.note], [before.id, "Tax return", "Due in April"]);
  assert.deepEqual(ctx.consoleErrors, []);
}
