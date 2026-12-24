// The window of a closed tab is gone after Chrome restarts, or once it closes too, and Chrome then reopens the tab in any
// window. It has to come back in the window that asked, and be saved in that window's context only. A tab the user had
// saved there comes back as that saved tab, with its note and place.
export const launchOptions = {attachWorker: false};

export default async function reopenAfterRestart(ctx) {
  const {assert} = ctx;
  let page = await ctx.openExtensionPage("analytics.html");
  const call = (method, params) => ctx.call(page, method, params);
  const tabs = id => page.evaluate(windowId => browser.tabs.query({windowId}), id);
  const titles = async id => (await tabs(id)).map(tab => tab.title);
  const until = async (label, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${label}`);
  };
  const window = async (name, pages) => {
    const id = await page.evaluate(
      async url => (await browser.windows.create({url})).id,
      pages.map(title => ctx.pageUrl(title)),
    );
    await until(`${name} loaded`, async () =>
      (await tabs(id)).every(tab => tab.status === "complete" && pages.includes(tab.title)),
    );
    await call("context.bind", {windowId: id, name});
    return id;
  };
  const close = async (windowId, title) => {
    const {id} = (await call("tree.get", {windowId})).find(tab => tab.title === title);
    await call("tab.close", {windowId, tabIds: [id]});
    await until(`${title} closed`, async () => !(await titles(windowId)).includes(title));
  };
  const contexts = async () => {
    const all = await call("context.list");
    return Object.fromEntries(
      await Promise.all(
        all.map(async ({id, name}) => [name, {id, tabs: (await call("context.get", {contextId: id})).tabs}]),
      ),
    );
  };
  const saved = async () =>
    Object.fromEntries(Object.entries(await contexts()).map(([name, {tabs}]) => [name, tabs.map(tab => tab.title)]));
  const reopen = windowId =>
    page.evaluate(
      id => browser.runtime.sendMessage({v: 1, method: "tab.closed.restore", params: {windowId: id, latest: true}}),
      windowId,
    );

  await window("Home", ["Recipes", "Garden"]);
  let work = await window("Work", ["Mail", "Invoice", "News"]);
  const invoice = (await call("tree.get", {windowId: work})).find(tab => tab.title === "Invoice");
  await call("tab.note.set", {windowId: work, tabId: invoice.id, note: "Pay by Friday"});
  await until("the note saved", async () => (await contexts()).Work.tabs.some(tab => tab.note));
  // Only an auto-save saves this one, so closing it drops it.
  await call("tab.open", {windowId: work, url: ctx.pageUrl("Draft"), active: false});
  await until("Draft saved", async () => (await saved()).Work.includes("Draft"));
  await close(work, "Invoice");
  await close(work, "Draft");
  await until("Draft dropped", async () => !(await saved()).Work.includes("Draft"));

  await ctx.restart();
  page = await ctx.openExtensionPage("analytics.html");
  const known = await contexts();
  const openContext = async (name, pages) => {
    const {windowId} = await call("context.open", {contextId: known[name].id});
    await until(`${name} open`, async () => (await titles(windowId)).join() === pages.join());
    return windowId;
  };
  // The user closes Invoice again after the context brought it back, so that the saved tab isn't open.
  work = await openContext("Work", ["Mail", "Invoice", "News"]);
  await close(work, "Invoice");
  const home = await openContext("Home", ["Recipes", "Garden"]);
  await ctx.settle(12000);

  const first = await reopen(work);
  await ctx.settle(1500);
  ctx.log("Invoice", {first, work: await titles(work), home: await titles(home), saved: await saved()});
  const second = await reopen(work);
  await ctx.settle(1500);
  ctx.log("Draft", {second, work: await titles(work), home: await titles(home), saved: await saved()});
  const shown = (await tabs(home)).find(tab => tab.active).title;
  ctx.screen("work");
  assert.deepEqual([first.result?.windowId, second.result?.windowId], [work, work]);
  assert.deepEqual(await titles(home), ["Recipes", "Garden"], "nothing is put into Home");
  assert.equal(shown, "Recipes", "Home still shows the tab it showed");
  assert.deepEqual(await titles(work), ["Mail", "Invoice", "News", "Draft"]);
  await until("Draft saved", async () => (await saved()).Work.includes("Draft"));
  assert.deepEqual(await saved(), {Home: ["Recipes", "Garden"], Work: ["Mail", "Invoice", "News", "Draft"]});
  const back = (await call("tree.get", {windowId: work})).find(tab => tab.title === "Invoice");
  assert.deepEqual([back.id, back.note], [invoice.id, "Pay by Friday"], "the saved tab itself is back");

  // The same without a restart: the window of the closed tab closes afterwards.
  const spare = await window("Spare", ["Atlas", "Ticket", "Map"]);
  await close(spare, "Ticket");
  await page.evaluate(id => browser.windows.remove(id), spare);
  await ctx.settle(1000);
  const third = await reopen(work);
  await ctx.settle(2500);
  ctx.log("Ticket", {third, work: await titles(work), home: await titles(home), saved: await saved()});
  assert.equal(third.result?.windowId, work);
  assert.deepEqual((await titles(work)).at(-1), "Ticket");
  assert.deepEqual(await titles(home), ["Recipes", "Garden"]);
}
