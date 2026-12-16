// A batch over the real context-tree binary (protocol 3) is approved from a window it affects. The approval screen
// opens in its own window, so it does not change the batch's contexts. Works with --locale pl too.

export default async function approveFromAffectedWindow(ctx) {
  const {assert, log} = ctx;
  const cli = async (args, input) => {
    const {status, stdout, stderr} =
      input === undefined ? await ctx.bridge(...args) : await ctx.bridgeWithInput(input, ...args);
    return {status, stdout, stderr, json: stdout.trim().startsWith("{") ? JSON.parse(stdout) : null};
  };
  // Paired before any context exists, so Settings is never one of the batch's tabs.
  const settings = await ctx.openExtensionPage("options.html", {width: 1200, height: 900});
  await settings.waitForFunction(async () => (await browser.runtime.sendMessage({bridge: "connect"})).ok);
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
  const pairedFrom = await settings.evaluate(async () => (await browser.tabs.getCurrent()).windowId);
  await settings.close();

  for (const title of ["Alpha", "Beta", "Gamma"]) await ctx.openTab(ctx.pageUrl(title));
  // The toolbar popup is not a tab. Here the palette is one, so it must be in the context before the batch is
  // prepared and must stay open after a command.
  const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
  await palette.waitForSelector("#scopes [aria-selected=true]");
  await palette.evaluate(() => {
    window.close = () => {};
  });
  // Firefox remembers the closed Settings tab. The check below is that the approval screen is never remembered.
  await palette.evaluate(async windowId => {
    for (const {tab} of await browser.sessions.getRecentlyClosed({}))
      if (tab) await browser.sessions.forgetClosedTab(windowId, tab.sessionId);
  }, pairedFrom);
  const message = key => palette.evaluate(name => browser.i18n.getMessage(name), key);
  const sourceWindow = await palette.evaluate(async () => (await browser.windows.getCurrent()).id);
  await ctx.call(palette, "context.bind", {windowId: sourceWindow, name: "Sandboxes"});
  const destinationWindow = await palette.evaluate(
    async url => (await browser.windows.create({url})).id,
    ctx.pageUrl("Paper"),
  );
  await palette.waitForFunction(
    async id => (await browser.tabs.query({windowId: id}))[0].url.startsWith("http"),
    {},
    destinationWindow,
  );
  await ctx.call(palette, "context.bind", {windowId: destinationWindow, name: "Research"});

  const titles = async windowId => (await ctx.call(palette, "tree.get", {windowId})).map(tab => tab.title);
  const windows = () =>
    palette.evaluate(async () =>
      (await browser.windows.getAll({populate: true})).map(({id, type, focused, incognito, tabs}) => ({
        id,
        type,
        focused,
        incognito,
        urls: tabs.map(tab => tab.url),
      })),
    );
  const popups = async () => (await windows()).filter(win => win.type === "popup");
  const propose = async title => {
    const tab = (await ctx.call(palette, "tree.get", {windowId: sourceWindow})).find(item => item.title === title);
    const plan = JSON.stringify([{type: "move", source: "Sandboxes", destination: "Research", tabIds: [tab.id]}]);
    const pending = await cli(["apply", "-", "--json"], plan);
    assert.equal(pending.status, 4, pending.stderr);
    assert.equal(pending.json.executed, false);
    return pending.json.actionId;
  };
  const finished = async id => (await cli(["wait", id, "--json"])).json;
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
    // main opens #action-heading in a tab. Finding either lets this scenario show main's approval error.
    const urls = [ctx.url("options.html#approval-screen"), ctx.url("options.html#action-heading")];
    for (let attempt = 0; attempt < 50; attempt++) {
      for (const page of await ctx.browser.pages()) {
        const ready = await page
          .evaluate(targets => targets.includes(location.href) && document.readyState === "complete", urls)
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
    await page.focus(`${card} .actions button.primary`);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector("#action-status").textContent);
    return ctx.text(page, "#action-status");
  };

  const close = async id => {
    await palette.evaluate(windowId => browser.windows.remove(windowId), id);
    await ctx.settle(500);
  };

  const first = await propose("Alpha");
  await runApproveAction();
  let approvals = await approvalScreen();
  await approvals.waitForSelector(card);
  await approvals.$eval(card, element => element.scrollIntoView({block: "center"}));
  await ctx.shot(approvals, "approval-screen");
  const result = await approve(approvals);
  log("approval", result);
  assert.equal(result, await message("actionRan"));
  await ctx.shot(approvals, "approved");
  const [popup, ...others] = await popups();
  log("approval screen", popup);
  assert.deepEqual(others, []);
  assert.deepEqual([popup.focused, popup.incognito], [true, false]);
  assert.deepEqual(popup.urls, [ctx.url("options.html#approval-screen")]);
  const usable = await approvals.$$eval("a, input, button, summary", elements =>
    elements.filter(element => element.checkVisibility()).map(element => element.id || element.tagName),
  );
  assert.deepEqual(
    usable,
    ["action-approve-window", "policy-move", "policy-close", "policy-note", "policy-reparent", "SUMMARY"],
    "no links or drafts",
  );
  assert.equal((await finished(first)).state, "succeeded");
  assert.deepEqual(await titles(destinationWindow), ["Paper", "Alpha"]);
  assert.deepEqual(
    (await ctx.call(palette, "window.list")).map(win => win.id).sort(),
    [sourceWindow, destinationWindow].sort(),
  );

  // Running it again focuses the same page. The event log, already a tab of the context, opens it too.
  await ctx.refocus(palette);
  const events = await ctx.openExtensionPage("events.html");
  assert.equal(await events.evaluate(async () => (await browser.windows.getCurrent()).id), sourceWindow);
  const second = await propose("Beta");
  const before = [await titles(sourceWindow), await titles(destinationWindow)];
  await approvals.evaluate(() => {
    window.sameDocument = true;
  });
  await runApproveAction();
  const focusedAgain = async () => {
    for (let attempt = 0; attempt < 50 && !(await popups())[0]?.focused; attempt++) await ctx.settle(100);
    assert.deepEqual(
      (await popups()).map(win => [win.id, win.focused]),
      [[popup.id, true]],
    );
  };
  await focusedAgain();
  for (const options of [{}, {button: "middle"}]) {
    await ctx.refocus(events);
    await events.click("#events-review", options);
    await focusedAgain();
  }
  await ctx.refocus(events);
  await events.focus("#events-review");
  await events.keyboard.press("Enter");
  await focusedAgain();
  assert.equal(await approvals.evaluate(() => window.sameDocument), true);
  assert.equal(await events.evaluate(() => location.href), ctx.url("events.html"));
  assert.deepEqual([await titles(sourceWindow), await titles(destinationWindow)], before);

  // Closing it keeps the request, is not remembered as a closed window, and can happen while it loads.
  // Firefox then often never settles windows.create().
  await close(popup.id);
  assert.deepEqual(await palette.evaluate(() => browser.sessions.getRecentlyClosed({})), []);
  for (let attempt = 0; attempt < 8; attempt++) {
    const replies = await palette.evaluate(async delay => {
      const open = () =>
        Promise.race([
          browser.runtime.sendMessage({approvalScreen: "open"}).then(reply => reply.ok),
          new Promise(resolve => setTimeout(() => resolve("no reply"), 3000)),
        ]);
      const created = new Promise(resolve => {
        const seen = win => {
          browser.windows.onCreated.removeListener(seen);
          resolve(win);
        };
        browser.windows.onCreated.addListener(seen);
      });
      const opening = open();
      const {id} = await created;
      await new Promise(resolve => setTimeout(resolve, delay));
      await browser.windows.remove(id);
      return [await opening, ...(await Promise.all([open(), open(), open()]))];
    }, attempt * 5);
    assert.deepEqual(replies, [true, true, true, true]);
    const open = await popups();
    assert.equal(open.length, 1);
    if (attempt < 7) await close(open[0].id);
  }
  approvals = await approvalScreen();
  assert.equal(await approve(approvals), await message("actionRan"));
  assert.equal((await finished(second)).state, "succeeded");

  // A real change to a tab the batch moves is still refused, and ends the batch unrun.
  const third = await propose("Gamma");
  await runApproveAction();
  const gamma = await palette.evaluate(
    async windowId => (await browser.tabs.query({windowId})).find(tab => tab.title === "Gamma").id,
    sourceWindow,
  );
  await palette.evaluate((tabId, url) => browser.tabs.update(tabId, {url}), gamma, ctx.pageUrl("Gamma v2"));
  await palette.waitForFunction(async tabId => (await browser.tabs.get(tabId)).title === "Gamma v2", {}, gamma);
  await ctx.settle();
  const refused = await approve(approvals);
  log("approval after a real change", refused);
  assert.equal(refused, await palette.evaluate(() => browser.i18n.getMessage("error_tabsChangedIn", ["Sandboxes"])));
  await approvals.$eval("#action-status", element => element.scrollIntoView({block: "center"}));
  await ctx.shot(approvals, "real-change-refused");
  await approvals.waitForFunction(() => !document.querySelector("#action-queue .action-card"));
  const stale = await cli(["wait", third, "--json"]);
  log("refused batch", stale.json);
  assert.equal(stale.status, 1);
  assert.deepEqual(
    [stale.json.state, stale.json.executed, stale.json.error.code],
    ["rejected", false, "stale_snapshot"],
  );
  assert.deepEqual(await titles(destinationWindow), ["Paper", "Alpha", "Beta"]);

  // Protocol 3 checks only the tabs a batch touches: a new tab in the destination does not block it.
  const fourth = await propose("Gamma v2");
  await runApproveAction();
  await palette.evaluate(
    (windowId, url) => browser.tabs.create({windowId, url, active: false}),
    destinationWindow,
    ctx.pageUrl("New tab in Research"),
  );
  await ctx.settle();
  assert.equal(await approve(approvals), await message("actionRan"));
  assert.equal((await finished(fourth)).state, "succeeded");
  assert.deepEqual(await titles(destinationWindow), ["Paper", "Alpha", "Beta", "New tab in Research", "Gamma v2"]);

  assert.deepEqual(ctx.consoleErrors, []);
}
