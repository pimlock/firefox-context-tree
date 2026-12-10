// A batch over the real bridge is approved from a window it affects. The approval screen opens in its own
// window, so it does not change the batch's contexts. Works with --locale pl too.
import {writeFileSync} from "node:fs";
import {join} from "node:path";

export default async function approveFromAffectedWindow(ctx) {
  const {assert, log} = ctx;
  for (const title of ["Alpha", "Beta", "Gamma"]) await ctx.openTab(ctx.pageUrl(title));
  // The toolbar popup is not a tab. Here the palette is one, so it must be in the context before the batch is
  // prepared and must stay open after a command.
  const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
  await palette.waitForSelector("#scopes [aria-selected=true]");
  await palette.evaluate(() => {
    window.close = () => {};
  });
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
  await palette.waitForFunction(async () => (await browser.runtime.sendMessage({bridge: "connect"})).ok);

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
    const plan = join(ctx.bridgeDir, "plan.json");
    writeFileSync(
      plan,
      JSON.stringify([{type: "move", source: "Sandboxes", destination: "Research", tabIds: [tab.id]}]),
    );
    const {status, stdout, stderr} = await ctx.bridge("propose", plan);
    assert.equal(status, 0, stderr);
    assert.equal(JSON.parse(stdout).result.state, "pending");
    return JSON.parse(stdout).result.id;
  };
  const execute = async id => JSON.parse((await ctx.bridge("execute", id)).stdout);
  const runCommand = async key => {
    await ctx.refocus(palette);
    const label = await message(key);
    await palette.$eval("#search", input => input.select());
    await palette.type("#search", label);
    await palette.waitForFunction(
      text => document.querySelector("#results [aria-selected=true] .label")?.textContent === text,
      {},
      label,
    );
    await palette.keyboard.press("Enter");
  };
  const pageAt = async path => {
    const url = ctx.url(path);
    for (let attempt = 0; attempt < 50; attempt++) {
      for (const page of await ctx.browser.pages()) {
        const ready = await page
          .evaluate(target => location.href === target && document.readyState === "complete", url)
          .catch(() => false);
        if (ready) return page;
      }
      await ctx.settle(100);
    }
    throw new Error(`${path} did not open`);
  };
  const approve = async page => {
    await page.waitForFunction(() => !document.querySelector("#action-approve").hidden);
    await page.focus("#action-approve");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector("#action-status").textContent);
    return ctx.text(page, "#action-status");
  };

  const first = await propose("Alpha");
  await runCommand("commandApproveAction");
  let approvals = await pageAt("options.html#action-heading");
  await approvals.waitForFunction(() => !document.querySelector("#action-approve").hidden);
  await ctx.shot(approvals, "approval-screen");
  const opened = await windows();
  log("windows with the approval screen open", opened);
  const result = await approve(approvals);
  log("approval", result);
  assert.equal(result, await message("actionApproved"));
  await ctx.shot(approvals, "approved");
  const [popup, ...others] = opened.filter(win => win.type === "popup");
  assert.deepEqual(others, []);
  assert.deepEqual([popup.focused, popup.incognito], [true, false]);
  assert.deepEqual(popup.urls, [ctx.url("options.html#action-heading")]);
  const receipt = await execute(first);
  log("receipt", receipt);
  assert.equal(receipt.result.state, "succeeded");
  assert.deepEqual(await titles(destinationWindow), ["Paper", "Alpha"]);
  assert.equal((await popups()).length, 1, "the window stays open with the result");

  assert.deepEqual(
    (await ctx.call(palette, "window.list")).map(win => win.id).sort(),
    [sourceWindow, destinationWindow].sort(),
  );
  const listed = await ctx.call(palette, "palette.tabs", {windowId: sourceWindow, all: true, includeUnnamed: true});
  assert.equal(
    listed.some(tab => tab.url.includes("options.html")),
    false,
  );

  // Every other way to the approval screen uses the same window.
  const second = await propose("Beta");
  const before = [await titles(sourceWindow), await titles(destinationWindow)];
  await runCommand("settingsTitle");
  const settings = await pageAt("options.html");
  await settings.click('.settings-nav a[href="#action-heading"]');
  assert.match(await ctx.focused(settings), /^h3#action-heading/);
  await settings.click(".sidebar-log");
  let events = await pageAt("events.html");
  await ctx.shot(events, "event-log");
  await events.click('a[href="analytics.html"]');
  const analytics = await pageAt("analytics.html");
  await analytics.click('a[href="events.html"]');
  events = await pageAt("events.html");
  await events.click('a[href="options.html#action-heading"]');
  await pageAt("options.html#action-heading");
  await runCommand("commandActionEventLog");
  await pageAt("events.html");
  await runCommand("commandActionAnalytics");
  await pageAt("analytics.html");
  await runCommand("commandReadOnlyAccess");
  await pageAt("options.html#review-heading");
  await ctx.refocus(palette);
  await palette.click("#settings");
  await pageAt("options.html");
  await palette.evaluate(() =>
    Promise.all([1, 2, 3].map(() => browser.runtime.sendMessage({settingsWindow: "options.html#action-heading"}))),
  );
  approvals = await pageAt("options.html#action-heading");
  assert.deepEqual(
    (await popups()).map(win => [win.id, win.urls.length, win.focused]),
    [[popup.id, 1, true]],
  );
  assert.deepEqual([await titles(sourceWindow), await titles(destinationWindow)], before);

  // Closing it loses nothing. Three openings at once make one window.
  await palette.evaluate(id => browser.windows.remove(id), popup.id);
  await palette.evaluate(() =>
    Promise.all([1, 2, 3].map(() => browser.runtime.sendMessage({settingsWindow: "options.html#action-heading"}))),
  );
  approvals = await pageAt("options.html#action-heading");
  assert.equal((await popups()).length, 1);
  assert.equal(await approve(approvals), await message("actionApproved"));
  assert.equal((await execute(second)).result.state, "succeeded");

  // A real change is still refused.
  const third = await propose("Gamma");
  await runCommand("commandApproveAction");
  approvals = await pageAt("options.html#action-heading");
  const added = await palette.evaluate(
    async (windowId, url) => (await browser.tabs.create({windowId, url, active: false})).id,
    destinationWindow,
    ctx.pageUrl("New tab in Research"),
  );
  await ctx.settle();
  const refused = await approve(approvals);
  log("approval after a real change", refused);
  assert.equal(refused, await palette.evaluate(() => browser.i18n.getMessage("error_tabsChangedIn", ["Research"])));
  await approvals.$eval("#action-status", element => element.scrollIntoView({block: "center"}));
  await ctx.shot(approvals, "real-change-refused");
  await palette.evaluate(id => browser.tabs.remove(id), added);
  await approvals.click("#action-reject");
  await approvals.waitForFunction(() => document.querySelector("#action-reject").hidden);
  assert.equal((await ctx.bridge("execute", third)).status, 1);

  // Settings that was already a tab of the context when the batch was prepared: its links keep the tab as it is.
  await palette.evaluate(async () => {
    for (const win of await browser.windows.getAll({windowTypes: ["popup"]})) await browser.windows.remove(win.id);
  });
  await ctx.refocus(palette);
  const settingsTab = await ctx.openExtensionPage("options.html");
  assert.equal(await settingsTab.evaluate(async () => (await browser.windows.getCurrent()).id), sourceWindow);
  const fourth = await propose("Gamma");
  await settingsTab.click('.settings-nav a[href="#action-heading"]');
  assert.equal(await settingsTab.evaluate(() => location.href), ctx.url("options.html"));
  assert.equal(await approve(settingsTab), await message("actionApproved"));
  await settingsTab.click(".section-footer a");
  await pageAt("events.html");
  assert.equal((await popups()).length, 1);
  assert.equal((await execute(fourth)).result.state, "succeeded");
  assert.deepEqual(await titles(destinationWindow), ["Paper", "Alpha", "Beta", "Gamma"]);

  assert.deepEqual(ctx.consoleErrors, []);
}
