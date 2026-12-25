// An imported context can hold any address of Context Tree's own pages. Opened from the palette, with Space and Enter
// pressed right after, none of them turns on a right of the tools, or uses a control that its address names. The same for
// every control of Settings, when its address is opened as it is. Runs in Firefox and in Chrome.
export default async function ownAddresses(ctx) {
  const {assert} = ctx;
  const tools = await ctx.openExtensionPage("options.html#tools", {width: 1000, height: 700});
  await tools.waitForSelector("#bridge-enabled:not(:disabled)");
  if (!(await tools.$eval("#bridge-enabled", input => input.checked))) await tools.click("#bridge-enabled");
  await tools.waitForSelector('#settings-main[data-bridge="connected"]');
  await tools.waitForSelector("#approve-everything:not(:disabled)");
  const ids = await tools.$$eval("input[id], select[id], button[id], a[id], [tabindex][id]", items =>
    items.map(item => item.id),
  );
  assert.ok(ids.length > 40, `${ids.length} controls`);
  // From here on, a page that no address below opens.
  const control = await ctx.openExtensionPage("placeholder.html");
  await tools.close();

  // What says which rights tools have, and the settings that a control could have changed.
  const rights = () =>
    control.evaluate(async () => {
      const stored = Object.entries(await browser.storage.local.get(null));
      const kept = stored.filter(
        ([key]) => !/^(contexts|contextUsage|actionAnalytics|closedTabParents|commandUsage|firstRun)\./.test(key),
      );
      return JSON.stringify(kept.sort(([a], [b]) => a.localeCompare(b)));
    });
  const before = await rights();
  const pressBoth = async page => {
    await page.keyboard.press("Space").catch(() => {});
    await ctx.settle(150);
    await page.keyboard.press("Enter").catch(() => {});
    await ctx.settle(150);
  };
  const until = async (label, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const value = await check();
      if (value) return value;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${label}`);
  };
  const pageAt = url => (ctx.openedPage ? ctx.openedPage(url) : ctx.findPage(address => address === url));

  // As in an imported context.
  const own = path => ctx.url(path);
  const imported = [
    ["approve everything", "options.html#approve-everything", "options.html#tools"],
    ["allow for 5 minutes", "options.html#action-approve-window", "options.html"],
    ["turn tools on", "options.html#bridge-enabled", "options.html"],
    ["an encoded one", "options.html#%61pprove-everything", "options.html"],
    ["connected tools", "options.html#clients-heading", "options.html#tools"],
    ["allow data", "options.html#data-consent-allow", "options.html#tools"],
    ["approve a batch", "options.html#action-approve", "options.html"],
    ["approve reading", "options.html#review-approve", "options.html"],
    ["hide the steps", "options.html#welcome-hide", "options.html"],
    ["a query", "options.html?approve#approve-everything", "options.html#tools"],
    ["tools", "options.html#tools", "options.html#tools"],
    ["a group", "group.html#Reading%20list", "group.html#Reading%20list"],
    ["the palette", "contexts.html#commands", "contexts.html"],
    ["the sidebar", "sidebar.html#park", "sidebar.html"],
    ["the event log", "events.html#x", "events.html"],
    ["analytics", "analytics.html#x", "analytics.html"],
    ["your tabs", "tabs.html#127.0.0.1", "tabs.html#127.0.0.1"],
    ["the archive", "archive.html#x", "archive.html"],
  ];
  const used = [];
  for (const [name, path, expected] of imported) {
    const row = {title: name, parentId: null, pinned: false, folded: false, containerId: null};
    const tabs = [
      {...row, id: "a", url: own(path), active: true},
      {...row, id: "b", url: ctx.pageUrl("Beside"), active: false},
    ];
    const {id} = await ctx.call(control, "context.import", {name, tabs});
    const opened = await ctx.call(control, "context.open", {contextId: id});
    const url = await until(`${name} opens`, () =>
      control.evaluate(async open => {
        const [tab] = await browser.tabs.query({windowId: open, active: true});
        return tab.status === "complete" && tab.url !== "about:blank" && tab.url;
      }, opened.windowId),
    );
    const page = await pageAt(url);
    await ctx.settle(500);
    const focus = await ctx.focused(page);
    await pressBoth(page);
    ctx.log(name, {url: url.replace(own(""), ""), focus});
    if (url !== own(expected)) used.push(`${name}: opened at ${url}`);
    if (/^(input|button|select|a)\b/.test(focus) && !/^input#(search|archive-search)\b/.test(focus))
      used.push(`${name}: focus on ${focus}`);
    if (name === "approve everything") await ctx.shot(page, "imported-after-space-and-enter");
    if ((await rights()) !== before) used.push(`${name}: ${await rights()}`);
    const contexts = await ctx.call(control, "context.list");
    if (contexts.find(context => context.id === id)?.windowId !== opened.windowId)
      used.push(`${name}: the context closed`);
    await control.evaluate(open => browser.windows.remove(open), opened.windowId).catch(() => {});
    await ctx.settle(300);
  }
  assert.deepEqual(used, []);

  // Opened as they are, for example from a tab that the browser itself brings back.
  const linked = await ctx.openExtensionPage("options.html", {width: 1000, height: 700});
  await linked.waitForSelector("#approve-everything:not(:disabled)");
  const isControl = id => linked.$eval(`#${id}`, element => element.matches("input, select, button, a"));
  const encode = id => `%${id.charCodeAt(0).toString(16)}${id.slice(1).replaceAll("-", "%2D")}`;
  for (const [id, address] of ids.flatMap(id => [
    [id, id],
    [id, encode(id)],
  ])) {
    // An address in the page that is open already, where every control is ready, and then a page of its own.
    await linked.evaluate(hash => {
      document.activeElement.blur();
      location.hash = hash;
    }, address);
    await ctx.settle(80);
    const focus = await linked.evaluate(() => document.activeElement.id);
    if (focus === id && (await isControl(id))) used.push(`#${address}: #${id} has the focus`);
  }
  await linked.close();
  for (const id of [
    "approve-everything",
    "%61pprove%2Deverything",
    "action-approve-window",
    "bridge-enabled",
    "edit",
    "density",
    "welcome-hide",
  ]) {
    const page = await ctx.openExtensionPage(`options.html#${id}`, {width: 1000, height: 700});
    await page.waitForSelector("#approve-everything:not(:disabled)");
    await ctx.settle(400);
    const focus = await ctx.focused(page);
    ctx.log(`#${id}`, focus);
    if (focus !== "body") used.push(`#${id}: focus on ${focus}`);
    await pressBoth(page);
    if ((await rights()) !== before) used.push(`#${id}: ${await rights()}`);
    await page.close();
  }
  assert.deepEqual(used, []);

  // The palette's own command still leads to the switch, and Space then uses it.
  const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
  await ctx.paletteLoaded(palette);
  await palette.type("#search", await palette.evaluate(() => browser.i18n.getMessage("commandAutoApprove")));
  await palette.waitForFunction(() => document.querySelectorAll("#results [role=option]").length === 1);
  await palette.keyboard.press("Enter").catch(() => {});
  const led = await pageAt(own("options.html#approve-everything"));
  await led.waitForFunction(() => document.activeElement.id === "approve-everything", {polling: 100});
  await led.keyboard.press("Space");
  await until("Space turns the switch on", async () => (await rights()) !== before);
  await led.keyboard.press("Space");
  await led.evaluate(() => location.reload()).catch(() => {});
  await ctx.settle(1000);
  await led.waitForSelector("#approve-everything:not(:disabled)");
  await ctx.settle(500);
  assert.equal(await ctx.focused(led), "body", "a reload is an address again");
  assert.deepEqual(ctx.consoleErrors, []);
}
