// A context with a duplicated tab and an unloaded tab, neither read by the sidebar yet, can be moved over the real
// context-tree binary (protocol 3): approval does not report "Tabs changed" when nothing changed, and still does
// after a real change to the touched tabs.

export default async function approveDuplicatedAndUnloadedTabs(ctx) {
  const {assert, log} = ctx;
  const cli = async (args, input) => {
    const {status, stdout, stderr} =
      input === undefined ? await ctx.bridge(...args) : await ctx.bridgeWithInput(input, ...args);
    return {status, stdout, stderr, json: stdout.trim().startsWith("{") ? JSON.parse(stdout) : null};
  };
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

  // Settings opens in the palette's window, which belongs to no context.
  const settings = await ctx.openExtensionPage("options.html", {width: 1200, height: 900});
  const pairing = await cli(["pair", "--write", "--no-wait", "--name", "Sandbox agent"]);
  const code = pairing.stdout.match(/[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}/)[0];
  await settings.waitForFunction(
    expected =>
      [...document.querySelectorAll("#client-pairings .client-card")].some(card => card.textContent.includes(expected)),
    {},
    code,
  );
  await settings.click("#client-pairings .client-card .client-scopes > label:first-child input");
  await settings.click("#client-pairings .client-card .actions button.primary");
  await settings.waitForFunction(() => !document.querySelector("#client-pairings .client-card"));
  await settings.close();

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
    const plan = JSON.stringify([{type: "move", source: "Sandboxes", destination: "Research", all: true}]);
    const pending = await cli(["apply", "-", "--reason", "Move the sandboxes", "--json"], plan);
    assert.equal(pending.status, 4, pending.stderr);
    assert.equal(pending.json.executed, false);
    return pending.json.actionId;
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
  const card = "#action-queue .action-card";
  const approve = async page => {
    await page.waitForSelector(card);
    await page.evaluate(() => {
      document.querySelector("#action-status").textContent = "";
    });
    await page.$eval(card, element => element.scrollIntoView({block: "center"}));
    await page.click(`${card} .actions button.primary`);
    await page.waitForFunction(() => document.querySelector("#action-status").textContent);
    await page.waitForFunction(() => !document.querySelector("#action-queue .action-card"));
    await page.$eval("#action-status", element => element.scrollIntoView({block: "center"}));
    return ctx.text(page, "#action-status");
  };
  const titles = async windowId => (await ctx.call(palette, "tree.get", {windowId})).map(tab => tab.title);

  // A tab duplicated after the request was submitted is a real change: approving ends the batch unrun.
  const stale = await propose();
  await duplicate("Beta");
  await runApproveAction();
  const approvals = await approvalScreen();
  const refused = await approve(approvals);
  log("approval after duplicating a tab", refused);
  assert.equal(refused, await message("error_tabsChangedIn", ["Sandboxes"]));
  await ctx.shot(approvals, "real-change-refused");
  const ended = await cli(["action", stale, "--json"]);
  log("stale batch", ended.json);
  assert.equal(ended.json.state, "rejected");
  assert.equal(ended.json.executed, false);
  assert.equal(ended.json.error.code, "stale_snapshot");
  assert.deepEqual(await titles(destinationWindow), ["Paper"]);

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
  await approvals.waitForSelector(card);
  await approvals.$eval(card, element => element.scrollIntoView({block: "center"}));
  await ctx.shot(approvals, "pending");
  const result = await approve(approvals);
  log("approval", result);
  assert.equal(result, await message("actionRan"));
  await ctx.shot(approvals, "approved");
  const executed = await cli(["wait", id, "--json"]);
  log("execution", executed.json);
  assert.equal(executed.status, 0, executed.stderr);
  assert.equal(executed.json.state, "succeeded");
  assert.deepEqual(await titles(destinationWindow), ["Paper", "Alpha", "Beta", "Beta", "Unloaded"]);
  const ids = (await ctx.call(palette, "tree.get", {windowId: destinationWindow})).map(tab => tab.id);
  assert.equal(new Set(ids).size, ids.length, "moved tabs keep unique IDs");

  assert.deepEqual(ctx.consoleErrors, []);
}
