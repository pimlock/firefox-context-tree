// A context with a duplicated tab and an unloaded tab, neither read by the sidebar yet, can be moved over the real
// bridge: approval does not report "Tabs changed" when nothing changed, and still does after a real change.
import {writeFileSync} from "node:fs";
import {join} from "node:path";

export default async function approveDuplicatedAndUnloadedTabs(ctx) {
  const {assert, log} = ctx;
  const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
  await palette.waitForSelector("#scopes [aria-selected=true]");
  await palette.evaluate(() => {
    window.close = () => {};
  });
  const message = (key, params) => palette.evaluate((name, args) => browser.i18n.getMessage(name, args), key, params);
  const openWindow = async (name, titles) => {
    const windowId = await palette.evaluate(
      async urls => (await browser.windows.create({url: urls})).id,
      titles.map(title => ctx.pageUrl(title)),
    );
    await palette.waitForFunction(
      async (id, count) =>
        (await browser.tabs.query({windowId: id})).filter(tab => tab.url.startsWith("http")).length === count,
      {},
      windowId,
      titles.length,
    );
    await ctx.call(palette, "context.bind", {windowId, name});
    return windowId;
  };
  const sourceWindow = await openWindow("Sandboxes", ["Alpha", "Beta"]);
  const destinationWindow = await openWindow("Research", ["Paper"]);
  await palette.waitForFunction(async () => (await browser.runtime.sendMessage({bridge: "connect"})).ok);

  const nativeTab = title =>
    palette.evaluate(
      async (windowId, text) => (await browser.tabs.query({windowId})).find(tab => tab.title === text).id,
      sourceWindow,
      title,
    );
  const duplicate = async title => {
    const id = await nativeTab(title);
    await palette.evaluate(tabId => browser.tabs.duplicate(tabId), id);
    await palette.waitForFunction(
      async (windowId, text) => (await browser.tabs.query({windowId})).filter(tab => tab.title === text).length === 2,
      {},
      sourceWindow,
      title,
    );
  };
  const propose = async () => {
    const plan = join(ctx.bridgeDir, "plan.json");
    writeFileSync(plan, JSON.stringify([{type: "move", source: "Sandboxes", destination: "Research", all: true}]));
    const {status, stdout, stderr} = await ctx.bridge("propose", plan);
    assert.equal(status, 0, stderr);
    assert.equal(JSON.parse(stdout).result.state, "pending");
    return JSON.parse(stdout).result.id;
  };
  const runApproveAction = async () => {
    await ctx.refocus(palette);
    const label = await message("commandApproveAction");
    await palette.$eval("#search", input => input.select());
    await palette.type("#search", label);
    await palette.waitForFunction(
      text => document.querySelector("#results [aria-selected=true] .label")?.textContent === text,
      {},
      label,
    );
    await palette.keyboard.press("Enter");
  };
  const approvalScreen = async () => {
    const url = ctx.url("options.html#approval-screen");
    for (let attempt = 0; attempt < 50; attempt++) {
      for (const page of await ctx.browser.pages()) {
        const ready = await page
          .evaluate(target => location.href === target && document.readyState === "complete", url)
          .catch(() => false);
        if (ready) return page;
      }
      await ctx.settle(100);
    }
    throw new Error("The approval screen did not open");
  };
  const approve = async page => {
    await page.waitForFunction(() => !document.querySelector("#action-approve").hidden);
    await page.evaluate(() => {
      document.querySelector("#action-status").textContent = "";
    });
    await page.focus("#action-approve");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector("#action-status").textContent);
    await page.$eval("#action-status", element => element.scrollIntoView({block: "center"}));
    return ctx.text(page, "#action-status");
  };
  const titles = async windowId => (await ctx.call(palette, "tree.get", {windowId})).map(tab => tab.title);

  // A tab duplicated after the request was prepared is a real change.
  const stale = await propose();
  await duplicate("Beta");
  await runApproveAction();
  const approvals = await approvalScreen();
  const refused = await approve(approvals);
  log("approval after duplicating a tab", refused);
  assert.equal(refused, await message("error_tabsChangedIn", ["Sandboxes"]));
  await ctx.shot(approvals, "real-change-refused");
  await approvals.click("#action-reject");
  await approvals.waitForFunction(() => document.querySelector("#action-reject").hidden);
  assert.equal((await ctx.bridge("execute", stale)).status, 1);

  // The duplicate still has no stored ID of its own. An unloaded tab has none either.
  await palette.evaluate(
    (windowId, url) => browser.tabs.create({windowId, url, title: "Unloaded", discarded: true, active: false}),
    sourceWindow,
    ctx.pageUrl("Unloaded"),
  );
  const sourceTabs = await palette.evaluate(
    async windowId => (await browser.tabs.query({windowId})).map(({title, discarded}) => ({title, discarded})),
    sourceWindow,
  );
  log("source tabs before the request", sourceTabs);
  assert.deepEqual(
    sourceTabs.map(tab => tab.title),
    ["Alpha", "Beta", "Beta", "Unloaded"],
  );
  assert.equal(sourceTabs[3].discarded, true);

  const id = await propose();
  await runApproveAction();
  await approvals.waitForFunction(() => !document.querySelector("#action-approve").hidden);
  await approvals.$eval("#action-approve", element => element.scrollIntoView({block: "end"}));
  await ctx.shot(approvals, "pending");
  const result = await approve(approvals);
  log("approval", result);
  assert.equal(result, await message("actionApproved"));
  await ctx.shot(approvals, "approved");
  const executed = JSON.parse((await ctx.bridge("execute", id)).stdout);
  log("execution", executed.result);
  assert.equal(executed.result.state, "succeeded");
  assert.deepEqual(await titles(destinationWindow), ["Paper", "Alpha", "Beta", "Beta", "Unloaded"]);
  const ids = (await ctx.call(palette, "tree.get", {windowId: destinationWindow})).map(tab => tab.id);
  assert.equal(new Set(ids).size, ids.length, "moved tabs keep unique IDs");

  assert.deepEqual(ctx.consoleErrors, []);
}
