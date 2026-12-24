// Move to… in a window that is older than its context, because the context was changed after that window closed, saves only
// the moved tab: everything else in the context stays as it was. The moved tab takes along the name and note that the
// context has for it (#354).
export default async function moveFromOlderWindow(ctx) {
  const {assert} = ctx;
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const control = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
  const message = (key, ...args) => control.evaluate(`t(${[key, ...args].map(arg => JSON.stringify(arg)).join(", ")})`);
  const native = windowId => control.evaluate(id => browser.tabs.query({windowId: id}), windowId);
  const record = async contextId => (await ctx.call(control, "context.get", {contextId})).tabs;
  const windowOf = async id => (await ctx.call(control, "context.list")).find(context => context.id === id).windowId;
  const named = async (name, titles) => {
    const windowId = await control.evaluate(
      async urls => (await browser.windows.create({url: urls})).id,
      titles.map(title => ctx.pageUrl(title)),
    );
    await until(`${name} loaded`, async () =>
      (await native(windowId)).every((tab, index) => tab.title === titles[index] && tab.status === "complete"),
    );
    const {id} = await ctx.call(control, "context.bind", {windowId, name});
    return {id, windowId};
  };

  const trip = await named("Trip", ["Map", "Hotels", "Trains", "Weather"]);
  const other = await named("Reading", ["Book"]);
  await ctx.call(control, "context.park", {windowId: trip.windowId});
  const [map, hotels, trains, weather] = await record(trip.id);
  const {windowId: newer} = await ctx.call(control, "context.open", {contextId: trip.id});
  await until("four tabs", async () => (await native(newer)).length === 4);
  const change = (method, params) => ctx.call(control, method, {windowId: newer, ...params});
  await change("tab.note.set", {tabId: hotels.id, note: "Two nights"});
  await change("tab.name.set", {tabId: trains.id, name: "Night train"});
  await change("tab.reparent", {tabId: hotels.id, parentId: map.id});
  await change("tab.name.set", {tabId: weather.id, name: "Forecast"});
  await change("tab.note.set", {tabId: weather.id, note: "Rain on Friday"});
  await change("tab.pin", {tabIds: [map.id], pinned: true});
  await ctx.settle(1000);
  await ctx.call(control, "context.park", {windowId: newer});
  const latest = await record(trip.id);

  // The first window comes back, and one of its tabs moves with the sidebar's dialog, by keyboard.
  await ctx.refocus(control);
  await control.evaluate(async () => {
    const windows = (await browser.sessions.getRecentlyClosed()).filter(item => item.window);
    await browser.sessions.restore(windows[1].window.sessionId);
  });
  await until("it is back", async () => (await windowOf(trip.id)) !== null);
  const older = await windowOf(trip.id);
  await until("its tabs", async () => (await native(older)).length === 4);
  await control.evaluate(id => browser.windows.update(id, {focused: true}), older);
  await ctx.settle(1500);
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const row = '#tree [role=treeitem][aria-label^="Weather"] .row';
  await sidebar.waitForSelector(row);
  await ctx.settle(500);
  await ctx.contextMenu(sidebar, row);
  await sidebar.waitForSelector("#tab-menu:not([hidden])");
  const label = await message("menuMoveTab");
  for (let press = 0; press < 20 && !(await ctx.focused(sidebar)).includes(label); press++)
    await sidebar.keyboard.press("ArrowDown");
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForFunction(() => document.querySelector("#move-dialog").open);
  await sidebar.keyboard.type("Reading");
  await ctx.settle(300);
  await ctx.shot(sidebar, "move-dialog");
  await sidebar.keyboard.press("Enter");
  await until("the tab moved", async () => (await native(other.windowId)).some(tab => tab.title === "Weather"));
  await ctx.settle(1500);
  const saved = await record(trip.id);
  ctx.log("saved", saved);
  assert.deepEqual(
    // The sidebar's own page is a new tab of this window.
    saved.filter(tab => latest.some(({id}) => id === tab.id)),
    latest.filter(tab => tab.id !== weather.id),
  );
  assert.deepEqual(
    (await record(other.id)).map(tab => [tab.title, tab.pageTitle, tab.note]),
    [
      ["Book", "Book", ""],
      ["Forecast", "Weather", "Rain on Friday"],
    ],
  );
  assert.deepEqual(ctx.consoleErrors, []);
}
