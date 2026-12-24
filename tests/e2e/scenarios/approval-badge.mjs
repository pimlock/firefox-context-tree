// The toolbar button shows how many batches from tools wait for approval, in every window, until none waits (#27). The
// real toolbar popup has a button to the approval screen, which works with the keyboard too. When it comes or goes while
// the palette is open, the results stay in place, or with large text, a click of a mouse at rest does nothing.
// Works with --locale pl too.
import {writeFileSync} from "node:fs";
import {join} from "node:path";

export default async function approvalBadge(ctx) {
  const {assert, log} = ctx;
  const settings = await ctx.openExtensionPage("options.html#tools", {width: 1100, height: 900});
  const cli = async (args, input) => {
    const {status, stdout, stderr} =
      input === undefined ? await ctx.bridge(...args) : await ctx.bridgeWithInput(input, ...args);
    return {status, stdout, stderr, json: stdout.trim().startsWith("{") ? JSON.parse(stdout) : null};
  };
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check().catch(() => false)) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const waitingText = count => settings.evaluate(`tp("approvalsWaiting", ${count})`);
  const contextsTitle = await settings.evaluate(() => browser.i18n.getMessage("contextsTitle"));
  const button = () =>
    settings.evaluate(async () => {
      const windows = await browser.windows.getAll({windowTypes: ["normal"]});
      return Promise.all(
        windows.map(async ({id: windowId}) => [
          await browser.browserAction.getBadgeText({windowId}),
          await browser.browserAction.getTitle({windowId}),
        ]),
      );
    });
  // Every window shows the same.
  const shows = async (label, count, windows) => {
    const text = count ? String(count) : "";
    const title = count ? `${contextsTitle} – ${await waitingText(count)}` : contextsTitle;
    await until(label, async () => (await button()).every(([badge, name]) => badge === text && name === title)).catch(
      async error => {
        log(`${label}: shown`, await button());
        throw error;
      },
    );
    const shown = await button();
    assert.equal(shown.length, windows, label);
    log(label, shown);
  };

  const windowId = await settings.evaluate(
    async url => (await browser.windows.create({url})).id,
    ctx.pageUrl("Private plans"),
  );
  await until("the page loaded", async () =>
    settings.evaluate(
      async id => (await browser.tabs.query({windowId: id})).every(tab => tab.url.startsWith("http")),
      windowId,
    ),
  );
  await ctx.call(settings, "context.bind", {windowId, name: "Secret project"});
  await ctx.refocus(settings);
  await shows("nothing waits", 0, 2);

  await settings.waitForFunction(async () => (await browser.runtime.sendMessage({bridge: "connect"})).ok);
  const pair = async name => {
    const pairing = await cli(["pair", "--write", "--no-wait", "--client", name, "--name", name]);
    assert.equal(pairing.status, 0, pairing.stderr);
    const card = "#client-pairings .client-card";
    await settings.waitForSelector(card);
    await settings.click(`${card} .client-scopes > label:first-child input`);
    await settings.click(`${card} .actions button.primary`);
    // Firefox asks once, for all tools.
    if (name === "one") await ctx.answerFirefox(true);
    await settings.waitForFunction(selector => !document.querySelector(selector), {}, card);
  };
  await pair("one");
  await pair("two");
  const tree = await ctx.call(settings, "tree.get", {windowId});
  const plan = JSON.stringify([{type: "close", context: "Secret project", tabIds: [tree[0].id]}]);
  const propose = async client => {
    const reply = await cli(["apply", "-", "--client", client, "--reason", "Secret reason", "--json"], plan);
    assert.equal(reply.status, 4, reply.stdout + reply.stderr);
    return reply.json.actionId;
  };
  await propose("one");
  await shows("one waits", 1, 2);
  const second = await propose("two");
  await shows("two wait", 2, 2);
  const another = await settings.evaluate(async () => (await browser.windows.create({url: "about:blank"})).id);
  await shows("a new window shows it too", 2, 3);
  await settings.evaluate(id => browser.windows.remove(id), another);
  // What Firefox draws and tells screen readers.
  const drawn = await ctx.inFirefox(`(() => {
    const widget = document.querySelector('[data-extensionid="' + "${await settings.evaluate(() => browser.runtime.id)}" + '"] .toolbarbutton-badge');
    const node = widget?.closest("toolbarbutton");
    const style = widget && getComputedStyle(widget);
    return JSON.stringify({text: widget?.textContent, label: node?.getAttribute("label"), tooltip: node?.getAttribute("tooltiptext"), color: style?.color, background: style?.backgroundColor});
  })()`);
  log("the toolbar button", JSON.parse(drawn));

  assert.deepEqual(
    [JSON.parse(drawn).text, JSON.parse(drawn).label],
    ["2", `${contextsTitle} – ${await waitingText(2)}`],
  );
  for (const theme of ["light", "dark"]) {
    const image = await ctx.inFirefox(`(async () => {
      const {AddonManager} = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      await (await AddonManager.getAddonByID("firefox-compact-${theme}@mozilla.org")).enable();
      await new Promise(resolve => setTimeout(resolve, 1000));
      const bitmap = await window.browsingContext.currentWindowGlobal.drawSnapshot(
        new DOMRect(0, 0, window.innerWidth, 90), 2, "white");
      const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      return canvas.toDataURL("image/png");
    })()`);
    writeFileSync(join(ctx.outDir, `toolbar-${theme}.png`), Buffer.from(image.split(",")[1], "base64"));
  }

  // The palette as a page, then as the real popup.
  await ctx.refocus(settings);
  const palette = await ctx.openExtensionPage("contexts.html", {width: 780, height: 580});
  await ctx.paletteLoaded(palette);
  await palette.waitForSelector("#approvals:not([hidden])");
  assert.equal(await ctx.text(palette, "#approvals"), await waitingText(2));
  await ctx.shot(palette, "palette-two-wait");
  await ctx.colorScheme(palette, "light");
  await ctx.shot(palette, "palette-two-wait-light");
  // With the keyboard: Approve action, as before.
  const approveAction = await settings.evaluate(() => browser.i18n.getMessage("commandApproveAction"));
  await palette.keyboard.type(`>${approveAction}`);
  await palette.waitForFunction(
    label => document.querySelector("#results [aria-selected=true] .label")?.textContent === label,
    {},
    approveAction,
  );
  await palette.keyboard.press("Enter").catch(() => {});
  const byKey = await ctx.openedPage(ctx.url("options.html#approval-screen"));
  await byKey.waitForSelector("#action-queue .action-card");
  await settings.evaluate(async () => {
    for (const {id} of await browser.windows.getAll({windowTypes: ["popup"]})) await browser.windows.remove(id);
  });
  await ctx.settle(500);

  await ctx.inFirefox(`Services.prefs.setBoolPref("extensions.openPopupWithoutUserGesture.enabled", true)`);
  await ctx.refocus(settings);
  await settings.evaluate(async () =>
    browser.browserAction.openPopup({windowId: (await browser.windows.getCurrent()).id}),
  );
  await ctx.paletteLoaded(settings, {popup: true});
  const popupButton = await settings.evaluate(() => {
    const [popup] = browser.extension.getViews({type: "popup"});
    const button = popup.document.querySelector("#approvals");
    const shown = button.checkVisibility() && button.textContent;
    button.click();
    return shown;
  });
  log("the real popup's button", popupButton);
  assert.equal(popupButton, await waitingText(2));
  const approvals = await ctx.openedPage(ctx.url("options.html#approval-screen"));
  await approvals.waitForSelector("#action-queue .action-card");
  assert.equal(await approvals.$$eval("#action-queue .action-card", cards => cards.length), 2);

  // Rejected in Firefox, then withdrawn by the client.
  await approvals.click("#action-queue .action-card:first-child .actions button:not(.primary)");
  await shows("one is left after rejecting", 1, 2);
  const cancelled = await cli(["cancel", second, "--client", "two"]);
  assert.equal(cancelled.status, 0, cancelled.stderr);
  await shows("none is left after the client withdrew its own", 0, 2);

  await propose("one");
  await shows("one waits again", 1, 2);
  await approvals.waitForFunction(() => {
    const approve = document.querySelector("#action-queue .action-card .actions button.primary");
    return approve && !approve.disabled;
  });
  await approvals.click("#action-queue .action-card .actions button.primary");
  await until("approved", async () => (await button()).every(([badge]) => badge === ""));

  // A request arrives and ends while the mouse rests in an open palette.
  await settings.evaluate(async () => {
    for (const {id} of await browser.windows.getAll({windowTypes: ["popup"]})) await browser.windows.remove(id);
    await browser.storage.local.set({"searchIncludeSavedContexts.v1": true});
  });
  const later = await settings.evaluate(async url => (await browser.windows.create({url})).id, ctx.pageUrl("Later"));
  await until("the page loaded", async () =>
    (await ctx.call(settings, "tree.get", {windowId: later})).every(tab => tab.title === "Later"),
  );
  await ctx.call(settings, "context.bind", {windowId: later, name: "Later"});
  const shelf = await ctx.call(settings, "context.import", {
    name: "Shelf",
    tabs: Array.from({length: 6}, (_, index) => ({
      id: String(index),
      parentId: null,
      title: `Shelf ${index + 1}`,
      url: ctx.pageUrl(`Shelf ${index + 1}`),
      active: index === 0,
      pinned: false,
      folded: false,
      containerId: null,
    })),
  });
  const saved = async () => (await ctx.call(settings, "context.get", {contextId: shelf.id})).tabs.length;
  const [{id: tabId}] = await ctx.call(settings, "tree.get", {windowId: later});
  const request = JSON.stringify([{type: "close", context: "Later", tabIds: [tabId]}]);
  const arrive = async page => {
    const reply = await cli(["apply", "-", "--client", "one", "--json"], request);
    assert.equal(reply.status, 4, reply.stdout + reply.stderr);
    await page.waitForSelector("#approvals:not([hidden])");
    return reply.json.actionId;
  };
  const leave = async (page, actionId) => {
    assert.equal((await cli(["cancel", actionId, "--client", "one"])).status, 0);
    await page.waitForSelector("#approvals", {hidden: true});
  };
  const press = async page => {
    await page.mouse.down();
    await page.mouse.up();
  };
  const center = async (page, selector) => {
    const box = await (await page.$(selector)).boundingBox();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const openTabs = async () => {
    await ctx.refocus(settings);
    const page = await ctx.openExtensionPage("contexts.html#tabs", {width: 780, height: 640});
    await ctx.paletteLoaded(page);
    await page.type("#search", "shelf");
    await page.waitForFunction(() => document.querySelectorAll("#results [data-kind=saved]").length === 6);
    await ctx.settle(700);
    return page;
  };
  const places = page =>
    page.$$eval("#results [role=option], #preview button", nodes =>
      nodes.map(node => Math.round(node.getBoundingClientRect().top)),
    );
  const under = page => page.$eval(".option:hover .label", label => label.textContent);

  const wide = await openTabs();
  const tops = await places(wide);
  const first = await arrive(wide);
  const linePlace = await center(wide, "#approvals");
  await ctx.shot(wide, "arrived-while-open");
  assert.deepEqual(await places(wide), tops, "the results did not move");
  await leave(wide, first);
  assert.deepEqual(await places(wide), tops, "nor when it went away");
  // The line comes up under the mouse.
  await wide.mouse.move(...linePlace);
  await ctx.settle(700);
  await arrive(wide);
  await press(wide);
  await ctx.settle(700);
  const screens = () => settings.evaluate(async () => (await browser.windows.getAll({windowTypes: ["popup"]})).length);
  assert.equal(await screens(), 0, "a click meant for what was there opens nothing");
  await press(wide).catch(() => {});
  await until("the approval screen opened", async () => (await screens()) === 1);
  await settings.evaluate(async () => {
    for (const {id} of await browser.windows.getAll({windowTypes: ["popup"]})) await browser.windows.remove(id);
  });
  const waiting = async () => {
    const records = await settings.evaluate(
      async () => (await browser.storage.local.get("apiActions.v1"))["apiActions.v1"],
    );
    return Object.values(records).find(({state}) => state === "pending").id;
  };
  assert.equal((await cli(["cancel", await waiting(), "--client", "one"])).status, 0);

  // Large text: the line does not fit beside the scopes.
  await ctx.inFirefox(`Services.prefs.setIntPref("font.minimum-size.x-western", 24)`);
  const large = await openTabs();
  for (const [name, change] of [
    ["arrived", () => arrive(large)],
    ["left", async () => leave(large, await waiting())],
  ]) {
    await large.hover("#results [role=option]:nth-of-type(4)");
    await ctx.settle(100);
    await large.mouse.move(...(await center(large, ".option:hover .close-row")));
    await ctx.settle(700);
    const aimed = await under(large);
    await change();
    await ctx.shot(large, `large-text-${name}`);
    const now = await under(large);
    await press(large);
    await ctx.settle(500);
    log(`large text: ${name}`, {aimed, now, saved: await saved()});
    assert.notEqual(now, aimed, "the results moved");
    assert.equal(await saved(), 6, `${name}: no saved tab is removed`);
    assert.equal(large.isClosed(), false);
  }
  await large.close();

  assert.deepEqual(ctx.consoleErrors, []);
}
