// What connected tools ask for, over the real context-tree binary. The approval card says how many saved tabs a batch
// loses, and approving is refused when that number changed (#312). A move opens a parked context whose selected page is
// slow (#282). A change that leaves a context with tabs keeps its saved ones that aren't open (#362), and the event log
// says how many a batch removed (#368). When a tab closes while it moves, the tool, the sidebar and the palette say so, and the other tabs are
// back (#261). Works with --locale pl too.
export default async function toolActions(ctx) {
  const {assert, log} = ctx;
  const settings = await ctx.openExtensionPage("options.html#tools", {width: 420, height: 900});
  const cli = async (args, input) => {
    const {status, stdout, stderr} =
      input === undefined ? await ctx.bridge(...args) : await ctx.bridgeWithInput(input, ...args);
    return {status, stdout, stderr, json: stdout.trim().startsWith("{") ? JSON.parse(stdout) : null};
  };
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await check().catch(() => false)) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const message = (key, ...args) =>
    settings.evaluate(`t(${[key, ...args].map(arg => JSON.stringify(arg)).join(", ")})`);
  const plural = (key, count, name) =>
    settings.evaluate(`tp(${JSON.stringify(key)}, ${count}, ${JSON.stringify(name ?? [])})`);

  // Contexts.
  const open = async (name, titles) => {
    const windowId = await settings.evaluate(
      async urls => {
        const win = await browser.windows.create({url: urls[0]});
        for (const url of urls.slice(1)) await browser.tabs.create({windowId: win.id, url, active: false});
        return win.id;
      },
      titles.map(title => ctx.pageUrl(title)),
    );
    await until(`${name} loaded`, async () =>
      (await settings.evaluate(id => browser.tabs.query({windowId: id}), windowId)).every(
        tab => tab.status === "complete" && tab.url.startsWith("http"),
      ),
    );
    const {id} = await ctx.call(settings, "context.bind", {windowId, name});
    return {id, windowId};
  };
  const parkedTab = (title, index, url = ctx.pageUrl(title)) => ({
    id: String(index),
    parentId: null,
    title,
    url,
    active: index === 0,
    pinned: false,
    folded: false,
    containerId: null,
  });
  const parked = async (name, tabs) => (await ctx.call(settings, "context.import", {name, tabs})).id;
  const saved = async contextId => (await ctx.call(settings, "context.get", {contextId})).tabs;
  const savedTitles = async contextId => (await saved(contextId)).map(tab => tab.title);
  const windowOf = async id => (await ctx.call(settings, "context.list")).find(context => context.id === id).windowId;
  const native = async (windowId, title) =>
    (await settings.evaluate(id => browser.tabs.query({windowId: id}), windowId)).find(tab => tab.title === title).id;
  const titles = async windowId => (await ctx.call(settings, "tree.get", {windowId})).map(tab => tab.title);

  // Pairing.
  await settings.waitForFunction(async () => (await browser.runtime.sendMessage({bridge: "connect"})).ok);
  const pairing = await cli(["pair", "--write", "--no-wait", "--name", "Tidy agent"]);
  assert.equal(pairing.status, 0, pairing.stderr);
  const pairingCard = "#client-pairings .client-card";
  await settings.waitForSelector(pairingCard);
  await settings.click(`${pairingCard} .client-scopes > label:first-child input`);
  await settings.click(`${pairingCard} .client-scopes > label:nth-of-type(2) input`);
  await settings.click(`${pairingCard} .actions button.primary`);
  await ctx.answerFirefox(true);
  await settings.waitForFunction(selector => !document.querySelector(selector), {}, pairingCard);

  const card = "#action-queue .action-card";
  const approveButton = `${card} .actions button.primary`;
  const propose = async (operations, reason) => {
    const reply = await cli(["apply", "-", "--reason", reason, "--json"], JSON.stringify(operations));
    assert.equal(reply.status, 4, reply.stdout + reply.stderr);
    await settings.waitForSelector(card);
    return reply.json;
  };
  // Approves with the keyboard, and returns what Settings then says.
  const approve = async () => {
    await ctx.refocus(settings);
    await settings.evaluate(() => {
      document.querySelector("#action-status").textContent = "";
    });
    await settings.focus(approveButton);
    await settings.keyboard.press("Enter");
    await settings.waitForFunction(() => document.querySelector("#action-status").textContent, {timeout: 60000});
    return ctx.text(settings, "#action-status");
  };
  const result = async ({actionId}) => (await cli(["wait", actionId, "--json"])).json;

  // The number of saved tabs that a batch over several contexts loses (#312).
  const longName = "Conference talks, slides and recordings to watch before the summer break";
  const work = await open("Work", ["Budget", "Roadmap", "Interviews", "Old draft", "Older draft"]);
  await settings.evaluate(
    ids => browser.tabs.remove(ids),
    [await native(work.windowId, "Old draft"), await native(work.windowId, "Older draft")],
  );
  const talks = await parked(longName, [parkedTab("Keynote", 0), parkedTab("Panel", 1)]);
  const trip = await parked("Trip", [parkedTab("Hotels", 0)]);
  await ctx.refocus(settings);
  const [budget] = await ctx.call(settings, "tree.get", {windowId: work.windowId});
  const batch = await propose(
    [
      {type: "move", source: "Work", destination: "Trip", tabIds: [budget.id]},
      {type: "close", context: "Work", all: true},
      {type: "close", context: longName, all: true},
    ],
    "Tidy up",
  );
  const warning = `${card} .lost-tabs`;
  const lines = await settings.$$eval(`${warning} p`, items => items.map(item => item.textContent));
  log("lost tabs", lines);
  assert.deepEqual(lines, [
    `${await plural("actionLosesSavedTabs", 4, "Work")} ${await plural("actionLosesAlsoUnopened", 2)}`,
    await plural("actionLosesSavedTabs", 2, longName),
  ]);
  assert.equal(
    await settings.$eval(
      approveButton,
      button => document.getElementById(button.getAttribute("aria-describedby")).className,
    ),
    "warning lost-tabs",
  );
  const fits = () =>
    settings.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  const showCard = async name => {
    await settings.$eval(warning, element => element.scrollIntoView({block: "center"}));
    await ctx.settle(200);
    assert.equal(await fits(), true, `${name}: nothing scrolls sideways`);
    await ctx.shot(settings, name);
  };
  await showCard("lost-tabs-420");
  await ctx.colorScheme(settings, "light");
  await showCard("lost-tabs-420-light");
  await ctx.colorScheme(settings, "dark");
  await settings.evaluate(async () => browser.tabs.setZoom((await browser.tabs.getCurrent()).id, 2));
  await showCard("lost-tabs-420-zoom-200");
  await settings.evaluate(async () => browser.tabs.setZoom((await browser.tabs.getCurrent()).id, 1));
  assert.equal(await approve(), await message("actionRan"));
  assert.equal((await result(batch)).state, "succeeded");
  assert.deepEqual([await saved(work.id), await saved(talks)], [[], []]);
  assert.deepEqual(await savedTitles(trip), ["Hotels", "Budget"]);

  // The event log says how many of them weren't open (#368).
  const events = await ctx.openExtensionPage("events.html", {width: 720, height: 600});
  const dropped = await plural("eventsDroppedTabs", 2);
  await events.waitForSelector("#events-list details");
  await events.$eval("#events-list details", element => {
    element.open = true;
  });
  assert.ok((await ctx.text(events, "#events-list details")).includes(dropped));
  await ctx.shot(events, "event-log-removed-tabs");
  await events.close();

  // A tool's changes keep the saved tabs that aren't open, and a tab it closes leaves the context (#362).
  const garden = await open("Garden", ["Seeds", "Tools", "Soil", "Compost"]);
  await settings.evaluate(id => browser.tabs.remove(id), await native(garden.windowId, "Compost"));
  await ctx.refocus(settings);
  const plants = await ctx.call(settings, "tree.get", {windowId: garden.windowId});
  const partial = await propose(
    [
      {type: "reparent", context: "Garden", tabId: plants[2].id, parentId: plants[1].id},
      {type: "close", context: "Garden", tabIds: [plants[0].id]},
    ],
    "Plan the garden",
  );
  assert.equal(await settings.$(warning), null);
  assert.equal(await approve(), await message("actionRan"));
  assert.equal((await result(partial)).state, "succeeded");
  for (const wait of [0, 1500]) {
    await ctx.settle(wait);
    assert.deepEqual(await savedTitles(garden.id), ["Tools", "Soil", "Compost"]);
  }
  assert.equal((await saved(garden.id))[1].parentId, plants[1].id);

  // The number changed before the approval.
  const news = await open("News", ["Morning", "Evening"]);
  await settings.evaluate(id => browser.tabs.remove(id), await native(news.windowId, "Evening"));
  await ctx.refocus(settings);
  const [morning] = await ctx.call(settings, "tree.get", {windowId: news.windowId});
  const outdated = await propose([{type: "close", context: "News", tabIds: [morning.id]}], "Done reading");
  await settings.evaluate(
    (windowId, url) => browser.tabs.create({windowId, url, active: false}),
    news.windowId,
    ctx.pageUrl("Noon"),
  );
  await ctx.settle(500);
  assert.equal(await approve(), await message("error_tabsChangedIn", "News"));
  await ctx.shot(settings, "number-changed-refused");
  const stale = await result(outdated);
  log("refused", stale);
  assert.deepEqual([stale.state, stale.error.code], ["rejected", "stale_snapshot"]);
  assert.deepEqual(await titles(news.windowId), ["Morning", "Noon"]);

  // A parked context whose selected page answers after 9 seconds (#282).
  const slowUrl = `${ctx.pageUrl("Slow report")}&slow=9000`;
  const reports = await parked("Reports", [parkedTab("Slow report", 0, slowUrl), parkedTab("Summary", 1)]);
  const moveNoon = async () => {
    const noon = (await ctx.call(settings, "tree.get", {windowId: news.windowId})).find(tab => tab.title === "Noon");
    return [{type: "move", source: "News", destination: "Reports", tabIds: [noon.id]}];
  };
  const slow = await propose(await moveNoon(), "File it");
  const status = await approve();
  const moved = await result(slow);
  log("move into a slow context", {status, moved});
  assert.equal(moved.state, "succeeded");
  assert.deepEqual(
    (await saved(reports)).map(tab => [tab.title, tab.url]),
    [
      ["Slow report", slowUrl],
      ["Summary", ctx.pageUrl("Summary")],
      ["Noon", ctx.pageUrl("Noon")],
    ],
  );
  assert.equal(await windowOf(reports), null, "parked again");
  assert.deepEqual(await titles(news.windowId), ["Morning"]);
  await ctx.shot(settings, "slow-context-moved");

  // Parked contexts whose selected page goes to another address, by the site's answer or by script (#369).
  for (const how of ["redirect", "replace", "state"]) {
    const target = ctx.pageUrl(`Landed by ${how}`);
    const from = `${ctx.pageUrl(`Leaves by ${how}`)}&${how}=${encodeURIComponent(target)}`;
    const place = await parked(`Moves by ${how}`, [
      parkedTab(`Leaves by ${how}`, 0, from),
      parkedTab(`Stays by ${how}`, 1),
    ]);
    await settings.evaluate(
      async (windowId, urls) => {
        for (const url of urls) await browser.tabs.create({windowId, url, active: false});
      },
      news.windowId,
      [ctx.pageUrl(`First by ${how}`), ctx.pageUrl(`Second by ${how}`)],
    );
    const tree = async () => ctx.call(settings, "tree.get", {windowId: news.windowId});
    await until(
      `two tabs by ${how}`,
      async () => (await tree()).filter(tab => tab.title.endsWith(` by ${how}`)).length === 2,
    );
    const ids = (await tree()).filter(tab => tab.title.endsWith(` by ${how}`)).map(tab => tab.id);
    // Two steps, so that the second opens the context again at the address where the first left it.
    const twice = await propose(
      ids.map(id => ({type: "move", source: "News", destination: `Moves by ${how}`, tabIds: [id]})),
      "File both",
    );
    await approve();
    const done = await result(twice);
    log(`move into a context that leaves by ${how}`, done);
    assert.deepEqual([done.state, done.completed], ["succeeded", 2]);
    const kept = (await saved(place)).map(tab => tab.url);
    log(`saved after ${how}`, kept);
    assert.ok([from, target].includes(kept[0]), kept[0]);
    assert.deepEqual(kept.slice(1), [
      ctx.pageUrl(`Stays by ${how}`),
      ctx.pageUrl(`First by ${how}`),
      ctx.pageUrl(`Second by ${how}`),
    ]);
    assert.equal(await windowOf(place), null, "parked again");
    assert.deepEqual(await titles(news.windowId), ["Morning"]);
  }

  // A tab that the batch moves out of a parked context, and whose page then redirects, is not closed at an address that
  // is not on the card.
  const landing = ctx.pageUrl("Landed elsewhere");
  const leaving = `${ctx.pageUrl("Leaves home")}&redirect=${encodeURIComponent(landing)}`;
  await parked("Home base", [parkedTab("Leaves home", 0, leaving), parkedTab("Stays home", 1)]);
  const homeTabs = (await cli(["context", "Home base", "--json"])).json.tabs;
  const outAndClosed = await propose(
    [
      {type: "move", source: "Home base", destination: "News", tabIds: [homeTabs[0].id]},
      {type: "close", context: "News", tabIds: [homeTabs[0].id]},
    ],
    "Move it, then close it",
  );
  await approve();
  const refused = await result(outAndClosed);
  log("a moved tab that redirected", refused);
  assert.deepEqual([refused.state, refused.completed, refused.error.code], ["failed", 1, "stale_snapshot"]);
  assert.ok((await titles(news.windowId)).includes("Landed elsewhere"), "its page stays open");

  // Moving the selected tab makes Firefox select and load its unloaded neighbour, which redirects.
  const desk = await open("Desk", ["Selected one", "Third one", "Last one"]);
  await settings.evaluate(
    async (windowId, url) => {
      await browser.tabs.create({windowId, index: 1, url, title: "Neighbour", active: false, discarded: true});
      const [first] = await browser.tabs.query({windowId, index: 0});
      await browser.tabs.update(first.id, {active: true});
    },
    desk.windowId,
    `${ctx.pageUrl("Neighbour")}&redirect=${encodeURIComponent(ctx.pageUrl("Neighbour landed"))}`,
  );
  await ctx.settle(300);
  const deskTabs = await ctx.call(settings, "tree.get", {windowId: desk.windowId});
  assert.equal(deskTabs.length, 4);
  const [third, last] = ["Third one", "Last one"].map(title => deskTabs.find(tab => tab.title === title).id);
  const besideIt = await propose(
    [
      {type: "move", source: "Desk", destination: "Home base", tabIds: [deskTabs[0].id]},
      {type: "close", context: "Desk", tabIds: [third]},
      {type: "close", context: "Desk", tabIds: [last]},
    ],
    "Work beside a page that redirects",
  );
  await approve();
  const besides = await result(besideIt);
  log("steps beside a tab that redirects", besides);
  assert.deepEqual([besides.state, besides.completed], ["succeeded", 3]);
  await until("the neighbour landed", async () => (await titles(desk.windowId)).join() === "Neighbour landed");

  // Firefox can be set to keep a window when its last tab closes. A move that empties one closes it all the same (#407).
  const lastTabPref = "browser.tabs.closeWindowWithLastTab";
  await ctx.inFirefox(`Services.prefs.setBoolPref("${lastTabPref}", false); 1`);
  const booth = await open("Booth", ["Banner", "Leaflets"]);
  const emptied = await propose([{type: "move", source: "Booth", destination: "Home base", all: true}], "Tidy up");
  await approve();
  const cleared = await result(emptied);
  log("a move that empties a window", cleared);
  await ctx.inFirefox(`Services.prefs.clearUserPref("${lastTabPref}"); 1`);
  assert.equal(cleared.state, "succeeded");
  assert.equal(await windowOf(booth.id), null, "its window closed");
  assert.deepEqual(await saved(booth.id), []);

  // A tab that closes while the window it moves to opens (#261).
  const closing = await open("Closing", ["One", "Two", "Three", "Four"]);
  const many = Array.from({length: 12}, (_, index) => parkedTab(`Shelf ${index + 1}`, index));
  const shelf = await parked("Shelf", many);
  const closeWhileOpening = async (page, title) =>
    page.evaluate(
      tabId => {
        const opened = () => {
          browser.windows.onCreated.removeListener(opened);
          browser.tabs.remove(tabId);
        };
        browser.windows.onCreated.addListener(opened);
      },
      await native(closing.windowId, title),
    );
  await ctx.refocus(settings);
  const tree = await ctx.call(settings, "tree.get", {windowId: closing.windowId});
  const ids = names => tree.filter(tab => names.includes(tab.title)).map(tab => tab.id);
  const closed = await propose(
    [{type: "move", source: "Closing", destination: "Shelf", tabIds: ids(["One", "Two", "Four"])}],
    "Put away",
  );
  await closeWhileOpening(settings, "Two");
  const said = await message("error_moveTabClosed");
  const stopped = await approve();
  log("tool: Settings says", stopped);
  assert.ok(stopped.includes(said));
  await ctx.shot(settings, "tool-tab-closed");
  const failed = await result(closed);
  log("tool: a moving tab closed", failed);
  assert.equal(failed.state, "failed");
  assert.match(failed.error.message, /^A tab was closed during the move, so no tabs were moved\./);
  assert.equal(failed.error.code, "stale_snapshot");
  assert.deepEqual(await titles(closing.windowId), ["One", "Three", "Four"]);
  assert.equal(await windowOf(shelf), null);
  assert.equal((await saved(shelf)).length, 12);

  // The sidebar and the palette say it too. Each page is in the window whose tabs move.
  await settings.evaluate(id => browser.windows.update(id, {focused: true}), closing.windowId);
  await ctx.settle(500);
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const row = '#tree [role=treeitem][aria-label="Three"] .row';
  await sidebar.waitForSelector(row);
  await ctx.settle(500);
  await ctx.contextMenu(sidebar, row);
  await sidebar.waitForSelector("#tab-menu:not([hidden])");
  const moveLabel = await message("menuMoveTab");
  for (let press = 0; press < 20 && !(await ctx.focused(sidebar)).includes(moveLabel); press++)
    await sidebar.keyboard.press("ArrowDown");
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForFunction(() => document.querySelector("#move-dialog").open);
  await sidebar.keyboard.type("Shelf");
  await closeWhileOpening(sidebar, "Three");
  await sidebar.keyboard.press("Enter");
  await until("the sidebar says it", async () => (await ctx.text(sidebar, "body")).includes(said));
  await ctx.shot(sidebar, "sidebar-tab-closed");
  assert.deepEqual((await titles(closing.windowId)).slice(0, 2), ["One", "Four"]);
  await sidebar.close();

  // The first move left its window open, so the palette moves to another parked context.
  await parked("Attic", many);
  await settings.evaluate(id => browser.windows.update(id, {focused: true}), closing.windowId);
  await ctx.settle(500);
  const palette = await ctx.openExtensionPage("contexts.html", {width: 780, height: 580});
  await ctx.paletteLoaded(palette);
  await palette.keyboard.type("#Four");
  await palette.waitForFunction(() => document.querySelectorAll("#results [role=option]").length === 1);
  await palette.keyboard.press("ArrowRight");
  await palette.keyboard.type((await message("sidebarMoveTo")).split(" ")[0]);
  await palette.keyboard.press("Enter");
  await palette.keyboard.type("Attic");
  await ctx.settle(200);
  await closeWhileOpening(palette, "Four");
  await palette.keyboard.press("Enter");
  await until("the palette says it", async () => (await ctx.text(palette, "body")).includes(said));
  await ctx.shot(palette, "palette-tab-closed");
  assert.deepEqual((await titles(closing.windowId)).slice(0, 1), ["One"]);

  assert.deepEqual(ctx.consoleErrors, []);
}
