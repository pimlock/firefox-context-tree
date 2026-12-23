// A click acts only on what the mouse pointed at before the palette's list changed under it, until the mouse moves (#290):
// a result pushed down by tabs that arrive late, and the saved tab that takes the place of a closed one, with its ×.
// Works with --locale pl.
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
  assert.deepEqual(failures, []);
}
