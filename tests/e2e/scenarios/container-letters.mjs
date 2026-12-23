// Two containers with the same icon in forced colors, where the icon's color is gone: a letter tells them apart in the
// sidebar's rows, pinned tabs and the palette's results, and screen readers hear the name (#278). Works with --locale pl.
const CONTAINERS = [
  ["Clients", "blue", "briefcase"],
  ["Company", "red", "briefcase"],
  ["Studio", "green", "briefcase"],
  ["Travel", "orange", "vacation"],
];
const LETTERS = {Clients: "C", Company: "C2", Studio: "S", Travel: ""};

export default async function containerLetters(ctx) {
  const {assert} = ctx;
  const setup = await ctx.openExtensionPage("options.html");
  const ids = await setup.evaluate(async list => {
    // Firefox's own Work container has the briefcase too.
    for (const item of await browser.contextualIdentities.query({}))
      await browser.contextualIdentities.remove(item.cookieStoreId);
    const made = {};
    for (const [name, color, icon] of list)
      made[name] = (await browser.contextualIdentities.create({name, color, icon})).cookieStoreId;
    return made;
  }, CONTAINERS);
  const windowId = await setup.evaluate(async () => (await browser.windows.getCurrent()).id);
  for (const [name, containerId] of Object.entries(ids)) {
    for (const pinned of [true, false]) {
      const title = `${name} ${pinned ? "mail" : "plan"}`;
      const {id} = await ctx.call(setup, "tab.open", {windowId, url: ctx.pageUrl(title), active: false, containerId});
      if (pinned) await ctx.call(setup, "tab.pin", {windowId, tabId: id, pinned});
    }
  }
  const described = await setup.evaluate(
    names => Object.fromEntries(names.map(name => [name, browser.i18n.getMessage("containerOfTab", name)])),
    Object.keys(ids),
  );
  // The letters as drawn, by container, and whether each mark's element for screen readers has the name.
  const marks = (page, selector) =>
    page.$$eval(selector, nodes =>
      nodes.map(node => {
        const letter = getComputedStyle(node, "::after").content;
        const owner = node.closest("[aria-description]");
        return {
          title: node.title,
          letter: ["none", "normal"].includes(letter) ? "" : JSON.parse(letter),
          named: !!owner?.getAttribute("aria-description").includes(node.title),
          hidden: node.getAttribute("aria-hidden") === "true",
          width: Math.round(node.getBoundingClientRect().width),
        };
      }),
    );
  const verify = async (page, selector, forced, where) => {
    const seen = await marks(page, selector);
    ctx.log(where, seen);
    for (const [name, title] of Object.entries(described)) {
      const own = seen.filter(item => item.title === title);
      assert.ok(own.length, `${where}: ${name} is marked`);
      for (const mark of own) {
        assert.equal(mark.letter, forced ? LETTERS[name] : "", `${where}: ${name}`);
        assert.ok(mark.named && mark.hidden, `${where}: ${name} is read out once`);
        assert.ok(mark.width >= 12, `${where}: ${name} is not squeezed`);
      }
    }
  };
  for (const forced of [false, true]) {
    await ctx.inFirefox(`Services.prefs.setIntPref("browser.display.document_color_use", ${forced ? 2 : 0})`);
    const look = forced ? "forced" : "normal";
    for (const width of [200, 340]) {
      const sidebar = await ctx.openExtensionPage("sidebar.html", {width, height: 420});
      await sidebar.waitForFunction(() => document.querySelectorAll(".container-mark").length === 12);
      assert.equal(await sidebar.evaluate(() => matchMedia("(forced-colors: active)").matches), forced);
      await verify(sidebar, "#tree .container-mark", forced, `${look} rows, ${width}px`);
      await verify(sidebar, "#pinned-tabs .container-mark", forced, `${look} pinned tabs, ${width}px`);
      assert.ok(await sidebar.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing overflows");
      await ctx.shot(sidebar, `${look}-sidebar-${width}`);
      if (forced) {
        await sidebar.click("#select-mode");
        await sidebar.click("#select-visible");
        await ctx.settle();
        await ctx.shot(sidebar, `${look}-sidebar-${width}-selected`);
      }
      await sidebar.close();
    }
    const palette = await ctx.openExtensionPage("contexts.html#tabs", {width: 780, height: 580});
    await ctx.paletteLoaded(palette);
    await palette.type("#search", "plan");
    await palette.waitForFunction(() => document.querySelectorAll("#results .container-mark").length === 4);
    await verify(palette, "#results .container-mark", forced, `${look} palette`);
    await ctx.shot(palette, `${look}-palette`);
    await palette.close();
  }
}
