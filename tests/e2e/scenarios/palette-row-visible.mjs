// The highlighted row stays fully visible while the preview, the footer, and the text size change the list's height:
// ↓ and ↑ through every view and step, also with a long error showing and at 200% text.
const SIZE = {width: 780, height: 580};
const NOTE = "A long note about what to pack, book, and check before leaving. ".repeat(6).trim();

// Text size only, as Firefox's Zoom Text Only does.
async function textZoom(ctx, page, value) {
  const tabId = await page.evaluate(async () => (await browser.tabs.getCurrent()).id);
  const {connection} = ctx.browser;
  const {result: tree} = await connection.send("browsingContext.getTree", {"moz:scope": "chrome"});
  const {result: reply} = await connection.send("script.evaluate", {
    expression: `{
      const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const tab = ExtensionParent.apiManager.global.tabTracker.getTab(${tabId});
      tab.linkedBrowser.browsingContext.textZoom = ${value};
    }`,
    target: {context: tree.contexts[0].context},
    awaitPromise: false,
  });
  if (reply.type === "exception") throw new Error(`textZoom: ${reply.exceptionDetails.text}`);
  await ctx.settle();
}

export default async function paletteRowVisible(ctx) {
  const {assert, log} = ctx;
  const setup = await ctx.openExtensionPage("options.html");
  const tab = (id, title, parentId = null) => ({
    id,
    parentId,
    title,
    url: ctx.pageUrl(title),
    active: id === "a",
    pinned: false,
    folded: false,
    containerId: null,
  });
  for (let i = 1; i <= 14; i++) {
    const tabs = [tab("a", `Plan ${i}`), tab("b", `Hotel ${i}`, "a"), tab("c", `Train ${i}`, "a")];
    const {id} = await ctx.call(setup, "context.import", {name: `Trip ${i}`, tabs: i % 2 ? tabs : tabs.slice(0, 1)});
    if (i % 3 === 0) await ctx.call(setup, "context.note.set", {contextId: id, note: NOTE});
  }
  await setup.evaluate(() => browser.storage.local.set({"searchIncludeSavedContexts.v1": true}));

  const hidden = [];
  // Presses the key until the highlight stops, checking the row right after each press and once the page has settled.
  const walk = async (page, key, label) => {
    let last = "";
    let presses = 0;
    for (; presses < 120; presses++) {
      const state = await page.evaluate(async () => {
        await new Promise(done => requestAnimationFrame(() => setTimeout(done)));
        const row = document.querySelector("#results [aria-selected=true]");
        const box = row.getBoundingClientRect();
        const list = document.querySelector("#results").getBoundingClientRect();
        const visible = box.top >= list.top - 0.5 && box.bottom <= list.bottom + 0.5 && list.bottom <= innerHeight;
        return {id: row.id, text: row.querySelector(".label").textContent, visible, list: Math.round(list.height)};
      });
      if (state.id === last) break;
      if (!state.visible) hidden.push({label, key, presses, ...state});
      last = state.id;
      await page.keyboard.press(key);
    }
    log(`${label} ${key}`, {rows: presses});
    return presses;
  };
  const upAndDown = async (page, label) => {
    const down = await walk(page, "ArrowDown", label);
    assert.ok(down > 1, `${label} has rows to walk`);
    await walk(page, "ArrowUp", label);
    await walk(page, "PageDown", label);
    await walk(page, "PageUp", label);
  };
  const longError = page =>
    page.evaluate(() => {
      document.querySelector("#status").textContent = "The connection to the local tools failed. ".repeat(20);
    });

  for (const zoom of [1, 2]) {
    for (const error of [false, true]) {
      const name = `${zoom * 100}%${error ? " with an error" : ""}`;
      for (const scope of ["commands", "contexts", "tabs", "all"]) {
        const page = await ctx.openExtensionPage(`contexts.html#${scope}`, SIZE);
        await page.waitForSelector("#results [role=option]");
        await ctx.settle(300);
        if (zoom > 1) await textZoom(ctx, page, zoom);
        if (error) await longError(page);
        await upAndDown(page, `${scope}, ${name}`);
        if (scope === "commands") {
          for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowDown");
          await ctx.shot(page, `commands-${zoom * 100}${error ? "-error" : ""}`);
          // A message that appears later takes room too.
          if (!error) {
            await longError(page);
            await walk(page, "Shift", `${scope}, ${name}, then an error`);
          }
        }
        if (scope === "contexts") {
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowRight");
          await page.waitForSelector("body[data-step=actions]");
          if (error) await longError(page);
          await upAndDown(page, `actions, ${name}`);
        }
        await page.close();
      }
      const page = await ctx.openExtensionPage("contexts.html#commands", SIZE);
      await page.waitForSelector("#results [role=option]");
      await page.keyboard.type(await page.evaluate(() => browser.i18n.getMessage("commandMoveCurrent")));
      await page.keyboard.press("Enter");
      await page.waitForSelector("body[data-step=move]");
      if (zoom > 1) await textZoom(ctx, page, zoom);
      if (error) await longError(page);
      await upAndDown(page, `move, ${name}`);
      await ctx.shot(page, `move-${zoom * 100}${error ? "-error" : ""}`);
      await page.close();
    }
  }
  log("hidden rows", hidden);
  assert.deepEqual(hidden, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
