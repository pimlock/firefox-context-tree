// The toolbar button shows how many batches from tools wait for approval, in every window, until none waits (#27). The
// real toolbar popup has a button to the approval screen, which works with the keyboard too. Works with --locale pl too.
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
  assert.equal(await ctx.text(palette, "#approvals-text"), await waitingText(2));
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
  assert.ok(popupButton.startsWith(await waitingText(2)));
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

  assert.deepEqual(ctx.consoleErrors, []);
}
