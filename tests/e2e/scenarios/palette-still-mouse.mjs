// Right after the palette's list changes under a mouse that stays still, a click acts only on what it pointed at before
// (#290): a result pushed down by tabs that arrive late, and the saved tab that takes the place of a closed one, with its
// ×. A result that has been there for a moment can be clicked without moving the mouse, also when the palette opened
// under it, and so can × on one open tab after another. tests/desktop/still-mouse.mjs does the same in the real toolbar
// popup. Works with --locale pl.
const SIZE = {width: 780, height: 580};

export default async function paletteStillMouse(ctx) {
  const {assert, log} = ctx;
  const failures = [];
  const check = (name, actual, expected) => {
    log(name, actual);
    try {
      assert.deepEqual(actual, expected);
    } catch {
      failures.push({name, actual, expected});
    }
  };
  const settings = await ctx.openExtensionPage("options.html", {width: 900, height: 700});
  for (const name of ["Pine", "Oak"]) await ctx.openTab(ctx.pageUrl(`${name} duplicates`));
  await ctx.refocus(settings);
  const urls = () =>
    settings.evaluate(async () =>
      (await browser.tabs.query({}))
        .filter(tab => tab.url.startsWith("http"))
        .map(tab => tab.title)
        .sort(),
    );
  const activeTitle = () =>
    settings.evaluate(async () => (await browser.tabs.query({active: true, currentWindow: true}))[0].title);
  const center = async (page, selector) => {
    const box = await (await page.$(selector)).boundingBox();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const press = async page => {
    await page.mouse.down();
    await page.mouse.up();
  };
  const under = page =>
    page.evaluate(() => document.querySelector(".option:hover .label")?.textContent.slice(0, 40) ?? null);

  // ---- Tabs that arrive after the commands: the background holds back its reply until `release`.
  const lateTabs = async () => {
    await settings.evaluate(() => {
      const background = browser.extension.getBackgroundPage();
      const read = background.paletteTabs;
      const released = new Promise(resolve => {
        window.release = resolve;
      });
      background.paletteTabs = async (...args) => {
        await released;
        background.paletteTabs = read;
        return read(...args);
      };
    });
    const page = await ctx.openExtensionPage("contexts.html#all", SIZE);
    await ctx.paletteLoaded(page);
    await page.type("#search", "dupli");
    await page.waitForSelector("#results [data-kind=command]");
    await page.mouse.move(...(await center(page, "#results [data-kind=command]")));
    await ctx.settle();
    const command = await under(page);
    return {
      page,
      command,
      arrive: async () => {
        await settings.evaluate(() => window.release());
        await page.waitForSelector("#results [data-kind=tab]");
      },
    };
  };
  for (const [name, wait] of [
    ["at once", 0],
    ["after 400 ms", 400],
  ]) {
    const {page, command, arrive} = await lateTabs();
    if (!wait) await ctx.shot(page, "before-tabs-arrive");
    const before = await urls();
    await arrive();
    await ctx.settle(wait);
    await press(page);
    await ctx.settle(400);
    check(`${name}: the click opened or duplicated nothing`, await urls(), before);
    const open = !page.isClosed() && (await page.$("#results").catch(() => null));
    check(`${name}: the palette is still open`, !!open, true);
    if (!open) continue;
    const now = await under(page);
    check(`${name}: another result is under the mouse`, now !== command, true);
    if (!wait) await ctx.shot(page, "after-click-on-moved-result");
    const [x, y] = await center(page, "#results [data-kind=tab]");
    const title = await page.$eval("#results [data-kind=tab] .label", label => label.textContent);
    await page.mouse.click(x, y);
    await ctx.settle(500);
    check(`${name}: after a move, a click opens the tab under the mouse`, await activeTitle(), title);
    await ctx.refocus(settings);
  }
  for (const how of ["touch", "script"]) {
    const {page, arrive} = await lateTabs();
    await arrive();
    await ctx.settle(100);
    const title = await page.$eval("#results [data-kind=tab] .label", label => label.textContent);
    if (how === "touch") await page.touchscreen.tap(...(await center(page, "#results [data-kind=tab]")));
    // What a screen reader's click looks like to the page: no mouse.
    else await page.$eval("#results [data-kind=tab]", row => row.click());
    await ctx.settle(500);
    check(`a click by ${how} still opens the tab`, await activeTitle(), title);
    await ctx.refocus(settings);
  }

  // ---- × on the last open tab in the results, then again 400 ms later, when a saved tab has taken its place
  for (const title of ["Birch saved", "Beech saved"]) {
    const id = await settings.evaluate(async url => (await browser.windows.create({url})).id, ctx.pageUrl(title));
    for (let i = 0; i < 50; i++) {
      if ((await ctx.call(settings, "tree.get", {windowId: id})).some(tab => tab.title === title)) break;
      await ctx.settle(100);
    }
    await ctx.call(settings, "context.park", {windowId: id, name: `${title} context`});
  }
  await ctx.refocus(settings);
  await ctx.openTab(ctx.pageUrl("Birch saved open"));
  await settings.evaluate(() => browser.storage.local.set({"searchIncludeSavedContexts.v1": true}));
  const page = await ctx.openExtensionPage("contexts.html#tabs", SIZE);
  await ctx.paletteLoaded(page);
  await page.type("#search", "saved");
  await page.waitForFunction(() => document.querySelectorAll("#results [role=option]").length === 3);
  const savedTabs = async () =>
    (await ctx.call(settings, "context.list")).reduce((sum, context) => sum + context.tabs, 0);
  const saved = await savedTabs();
  await page.hover("#results [data-kind=tab]");
  await ctx.settle(100);
  await page.mouse.move(...(await center(page, "#results [data-kind=tab] .close-row")));
  await press(page);
  await page.waitForFunction(() => document.querySelectorAll("#results [role=option]").length === 2);
  await ctx.settle(400);
  await press(page);
  await ctx.settle(500);
  check("the second click on × removes no saved tab", await savedTabs(), saved);
  await ctx.shot(page, "after-second-click-on-close");
  await page.mouse.move(...(await center(page, "#results [role=option] .label")));
  await ctx.settle(100);
  await page.mouse.move(...(await center(page, "#results [role=option]:hover .close-row")));
  await press(page);
  await ctx.settle(500);
  check("after a move, × removes the saved tab under the mouse", await savedTabs(), saved - 1);
  await page.close();

  // ---- No movement at all: the page loads again under the mouse, as the palette opens under one that rests
  const reopen = async (hash, x, y, size = SIZE) => {
    const still = await ctx.openExtensionPage(`contexts.html${hash}`, size);
    await ctx.paletteLoaded(still);
    await still.mouse.move(x, y);
    await ctx.settle();
    await still.evaluate(() => {
      window.old = true;
      location.reload();
    });
    await still.waitForFunction(() => !window.old && document.readyState === "complete");
    await still.evaluate(() => {
      window.moves = 0;
      addEventListener("mousemove", () => window.moves++, true);
    });
    await ctx.paletteLoaded(still);
    return still;
  };
  for (const [name, hash, text, wait] of [
    ["just opened", "#tabs", "", 0],
    ["opened and seen", "#tabs", "", 3000],
    ["typed and seen", "#tabs", "dupli", 3000],
  ]) {
    // The first result is the palette's own tab, unless something is typed.
    const nth = text ? 1 : 3;
    const probe = await ctx.openExtensionPage(`contexts.html${hash}`, SIZE);
    await ctx.paletteLoaded(probe);
    if (text) await probe.type("#search", text);
    await probe.waitForSelector(`#results [role=option]:nth-child(${nth})`);
    await ctx.settle();
    const place = await center(probe, `#results [role=option]:nth-child(${nth}) .label`);
    await probe.close();
    await ctx.refocus(settings);
    const still = await reopen(hash, ...place);
    if (text) await still.type("#search", text);
    await still.waitForSelector(`#results [role=option]:nth-child(${nth}):hover`);
    await ctx.settle(wait);
    const title = await still.$eval(".option:hover .label", label => label.textContent);
    assert.match(title, /duplicates/);
    const moves = await still.evaluate(() => window.moves);
    await press(still);
    await ctx.settle(600);
    check(`${name}: a click without a move opens the tab`, [moves, await activeTitle()], [0, title]);
    await ctx.refocus(settings);
  }

  // Two saved tabs are left after three open ones; × is clicked five times in one spot.
  for (const title of ["Gone one", "Gone two", "Gone three"]) await ctx.openTab(ctx.pageUrl(title));
  const goneWindow = await settings.evaluate(
    async url => (await browser.windows.create({url})).id,
    ctx.pageUrl("Gone kept"),
  );
  for (let i = 0; i < 50; i++) {
    if ((await ctx.call(settings, "tree.get", {windowId: goneWindow})).some(tab => tab.title === "Gone kept")) break;
    await ctx.settle(100);
  }
  await ctx.call(settings, "context.park", {windowId: goneWindow, name: "Gone context"});
  await ctx.refocus(settings);
  const many = await ctx.openExtensionPage("contexts.html#tabs", SIZE);
  await ctx.paletteLoaded(many);
  await many.type("#search", "gone");
  await many.waitForFunction(() => document.querySelectorAll("#results [role=option]").length === 4);
  await many.hover("#results [data-kind=tab]");
  await ctx.settle(100);
  await many.mouse.move(...(await center(many, "#results [data-kind=tab] .close-row")));
  const kept = await savedTabs();
  const left = [];
  for (let i = 0; i < 5; i++) {
    await press(many);
    await ctx.settle(700);
    left.push(await many.$$eval("#results [role=option]", rows => rows.length));
  }
  check("× closes one open tab per click, then stops", left, [3, 2, 1, 1, 1]);
  check("and no saved tab is removed", await savedTabs(), kept);
  await ctx.shot(many, "after-five-clicks-on-close");

  // The palette opens with the × of a saved tab already under the mouse. All results fit, so none scroll.
  const tall = {...SIZE, height: 2000};
  const probe = await ctx.openExtensionPage("contexts.html#tabs", tall);
  await ctx.paletteLoaded(probe);
  await probe.waitForSelector("#results [data-kind=saved]");
  await probe.hover("#results [data-kind=saved]");
  await ctx.settle(100);
  const savedClose = await center(probe, "#results [data-kind=saved] .close-row");
  await probe.close();
  await ctx.refocus(settings);
  const covered = await reopen("#tabs", ...savedClose, tall);
  await covered.waitForSelector("#results [data-kind=saved]:hover");
  await ctx.settle(1000);
  await press(covered);
  await ctx.settle(500);
  check("opened under the mouse: × on a saved tab waits for a move", await savedTabs(), kept);
  assert.deepEqual(failures, []);
}
