// Firefox opens every new window in front. Moving tabs to a parked or new context gives focus back to the window that
// had it, unless "Switch to the destination after moving tabs" is on or the user has gone to another window. A move that
// a paired client asked for does not take focus either (#249).
export default async function moveKeepsFocus(ctx) {
  const {assert, log} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const home = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  await ctx.call(sidebar, "context.bind", {windowId: home, name: "Home base"});
  const third = await sidebar.evaluate(
    async url => (await browser.windows.create({url})).id,
    ctx.pageUrl("Third window"),
  );
  await sidebar.evaluate(() => {
    window.focusTrace = [];
    browser.windows.onFocusChanged.addListener(id => window.focusTrace.push(id));
  });
  const windowOf = async name =>
    (await ctx.call(sidebar, "context.list")).find(context => context.name === name)?.windowId ?? null;
  const label = async id => {
    if (id === home || id === third) return id === home ? "source" : "third";
    if (id === -1 || id === undefined) return "none";
    return (await ctx.call(sidebar, "context.list")).find(context => context.windowId === id)?.name ?? "closed window";
  };
  const focused = () => sidebar.evaluate(async () => (await browser.windows.getAll()).find(win => win.focused)?.id);
  const failures = [];
  const expectFocus = async (what, expected) => {
    // Long enough for a late focus change to show.
    await ctx.settle(500);
    const trace = [];
    for (const id of await sidebar.evaluate(() => window.focusTrace.splice(0))) trace.push(await label(id));
    const now = await label(await focused());
    log(what, {focused: now, trace: trace.filter(name => name !== "none")});
    if (now !== expected) failures.push(`${what}: ${now} has focus, not ${expected}`);
  };

  let count = 0;
  const parkContext = async (name, tabs = 3) => {
    await ctx.call(sidebar, "context.import", {
      name,
      tabs: Array.from({length: tabs}, (_, index) => index + 1).map(id => ({
        id: String(id),
        parentId: null,
        title: `${name} ${id}`,
        url: ctx.pageUrl(`${name} ${id}`),
        active: id === 1,
        pinned: false,
        folded: false,
        containerId: null,
      })),
    });
  };
  // Moves a new tab from the sidebar's tab menu, with the keyboard.
  const moveTab = async destination => {
    const title = `Tab ${++count}`;
    const {tabId} = await ctx.call(sidebar, "tab.open", {windowId: home, url: ctx.pageUrl(title), active: false});
    await ctx.refocus(sidebar);
    const row = `#tree [role=treeitem][aria-label="${title}"] .row`;
    await sidebar.waitForSelector(row);
    await ctx.settle(300);
    await ctx.contextMenu(sidebar, row);
    await sidebar.waitForSelector("#tab-menu:not([hidden])");
    for (let i = 0; i < 25 && !/Move tab to/.test(await ctx.focused(sidebar)); i++) {
      await sidebar.keyboard.press("ArrowDown");
    }
    await sidebar.keyboard.press("Enter");
    await sidebar.waitForFunction(() => document.querySelector("#move-dialog").open);
    await sidebar.keyboard.type(destination);
    await ctx.settle(100);
    await sidebar.evaluate(tab => {
      window.focusTrace.length = 0;
      window.movingTab = tab;
      document.querySelector("#status").textContent = "";
    }, tabId);
    await sidebar.keyboard.press("Enter");
    await sidebar.waitForFunction(() => document.querySelector("#status").textContent);
    return ctx.text(sidebar, "#status");
  };
  // Runs `code` in the sidebar page once the next new window has focus.
  const onNextWindow = code =>
    sidebar.evaluate(`{
      const listener = async id => {
        if (id === -1 || id === ${home} || id === ${third}) return;
        browser.windows.onFocusChanged.removeListener(listener);
        ${code}
      };
      browser.windows.onFocusChanged.addListener(listener);
    }`);

  for (const name of ["Later", "Followed", "Elsewhere", "Broken", "Broken followed", "Agent target"]) {
    await parkContext(name);
  }

  // The setting is off by default.
  assert.match(await moveTab("Later"), /Moved/);
  await expectFocus("move to a parked context", "source");
  assert.equal((await ctx.call(sidebar, "tree.get", {windowId: await windowOf("Later")})).length, 4);
  log("keyboard focus after the move", await ctx.focused(sidebar));
  await ctx.shot(sidebar, "source-keeps-focus");
  assert.match(await moveTab("Fresh"), /Moved/);
  await expectFocus("move to a new context", "source");

  await onNextWindow(`await browser.windows.update(${third}, {focused: true});`);
  await moveTab("Elsewhere");
  await expectFocus("move while the user goes to a third window", "third");

  // The same at the moment focus is given back, about 20 ms after the new window opens.
  for (const delay of [8, 12, 16, 20, 24]) {
    await onNextWindow(`setTimeout(() => browser.windows.update(${third}, {focused: true}), ${delay});`);
    await moveTab(`Brief ${delay}`);
    await expectFocus(`move while the user goes to a third window after ${delay} ms`, "third");
  }

  // The destination has many tabs to open. Meanwhile the user goes to a third window and then to the destination, and
  // stays there. The new window is in front for a moment only.
  const wander = `
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const opened = performance.now();
    const back = new Promise(resolve => {
      const returned = next => {
        if (next === -1 || next === id) return;
        browser.windows.onFocusChanged.removeListener(returned);
        resolve(Math.round(performance.now() - opened));
      };
      browser.windows.onFocusChanged.addListener(returned);
    });
    window.inFront = await Promise.race([back, wait(150)]);
    await wait(100);
    await browser.windows.update(${third}, {focused: true});
    await wait(50);
    await browser.windows.update(id, {focused: true});
    window.wandered = document.querySelector("#status").textContent === "";`;
  await parkContext("Long list", 250);
  await onNextWindow(wander);
  await moveTab("Long list");
  assert.equal(await sidebar.evaluate(() => window.wandered), true, "the user moved on before the move ended");
  log("ms the new window was in front", await sidebar.evaluate(() => window.inFront ?? null));
  if ((await sidebar.evaluate(() => window.inFront)) === undefined) failures.push("focus was not given back at once");
  await expectFocus("move while the user goes to the destination", "Long list");

  // The user's third window closes again before the move ends.
  await onNextWindow(`
    const win = await browser.windows.create({url: ${JSON.stringify(ctx.pageUrl("Short visit"))}});
    await browser.windows.remove(win.id);
    window.closedInTime = document.querySelector("#status").textContent === "";`);
  await parkContext("Visited", 250);
  await moveTab("Visited");
  assert.equal(await sidebar.evaluate(() => window.closedInTime), true, "the window closed before the move ended");
  await expectFocus("move while a third window opens and closes", "source");

  // The moved tab closes as the destination opens, so the move fails.
  await onNextWindow("await browser.tabs.remove(window.movingTab);");
  log("failed move", await moveTab("Broken"));
  await expectFocus("failed move", "source");

  const follow = async on => {
    const settings = await ctx.openExtensionPage("options.html#tabs", {width: 1100, height: 800});
    await settings.waitForSelector("#follow-moved-tabs:not([disabled])");
    if ((await settings.$eval("#follow-moved-tabs", box => box.checked)) !== on) {
      await settings.click("#follow-moved-tabs");
    }
    await ctx.settle(200);
    if (on) await ctx.shot(settings, "setting-on");
    await settings.close();
  };
  await follow(true);
  await moveTab("Followed");
  await expectFocus("move to a parked context, setting on", "Followed");
  await moveTab("Fresh followed");
  await expectFocus("move to a new context, setting on", "Fresh followed");
  await onNextWindow("await browser.tabs.remove(window.movingTab);");
  log("failed move, setting on", await moveTab("Broken followed"));
  await expectFocus("failed move, setting on", "source");

  // A paired client moves a tab from the open Later context to a parked one, with the setting still on.
  await ctx.refocus(sidebar);
  await sidebar.waitForFunction(async () => (await browser.runtime.sendMessage({bridge: "connect"})).ok);
  const settings = await ctx.openExtensionPage("options.html", {width: 1200, height: 900});
  const pairing = await ctx.bridge("pair", "--write", "--no-wait", "--name", "Demo CLI");
  assert.equal(pairing.status, 0, pairing.stderr);
  const card = "#client-pairings .client-card";
  await settings.waitForSelector(card);
  for (const box of await settings.$$(`${card} .client-scopes > label input`)) await box.click();
  await settings.click(`${card} .actions button.primary`);
  await ctx.answerFirefox(true);
  await settings.waitForFunction(() => !document.querySelector("#client-pairings .client-card"));
  const plan = JSON.stringify([{type: "move", source: "Later", destination: "Agent target", all: true}]);
  const pending = await ctx.bridgeWithInput(plan, "apply", "-", "--reason", "Merge the lists", "--json");
  log("proposed", {status: pending.status, stderr: pending.stderr});
  await settings.waitForSelector("#action-queue .action-card");
  await sidebar.evaluate(() => {
    window.focusTrace.length = 0;
  });
  await settings.$eval("#action-queue .action-card", element => element.scrollIntoView({block: "center"}));
  await settings.click("#action-queue .action-card .actions button.primary");
  await settings.waitForFunction(() => !document.querySelector("#action-queue .action-card"));
  const {actionId} = JSON.parse(pending.stdout);
  const receipt = await ctx.bridge("action", actionId, "--json");
  log("receipt", receipt.stdout);
  assert.equal(JSON.parse(receipt.stdout).state, "succeeded");
  await expectFocus("approved move to a parked context", "source");
  assert.equal(await windowOf("Agent target"), null, "it is parked again");

  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
