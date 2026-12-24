// Polish text is found with and without Polish letters in the palette and its container step, the sidebar's search and
// Move to… dialog, typing in its tree (#291), and Settings, and the palette marks the letters that matched. Run it with --locale pl for the Settings part.
const SIZE = {width: 780, height: 580};
const NAME = "Wyjazd do Łodzi";
const PAGE = "Zażółć gęślą jaźń";

export default async function polishSearch(ctx) {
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
  await ctx.openTab(ctx.pageUrl(PAGE));
  await ctx.openTab(ctx.pageUrl(`${PAGE} 2`.normalize("NFD"), "decomposed"));
  const settings = await ctx.openExtensionPage("options.html", {width: 1100, height: 900});
  const saved = name =>
    ctx.call(settings, "context.import", {
      name,
      tabs: [
        {
          id: "a",
          parentId: null,
          title: "Plan",
          url: ctx.pageUrl("Plan"),
          active: true,
          pinned: false,
          folded: false,
          containerId: null,
        },
      ],
    });
  await saved(NAME);
  await saved("Kolodziej");

  const page = await ctx.openExtensionPage("contexts.html", SIZE);
  await page.waitForSelector("#results [role=option]");
  const results = () =>
    page.$$eval("#results [role=option]", rows =>
      rows.map(row => [row.querySelector(".label").textContent, row.querySelector(".label mark")?.textContent ?? ""]),
    );
  const search = async text => {
    await page.$eval("#search", field => field.select());
    await page.keyboard.type(text);
    await ctx.settle();
    return results();
  };
  check("contexts, as typed first", await search("lodz"), [
    ["Kolodziej", "lodz"],
    [NAME, "Łodz"],
  ]);
  await ctx.shot(page, "palette-contexts");
  check("contexts, with Polish letters", await search("łodzi"), [
    [NAME, "Łodzi"],
    ["Kolodziej", "lodzi"],
  ]);
  await page.keyboard.press("Escape");
  await page.keyboard.type("#");
  for (const text of ["gesla", "gęślą"]) {
    const found = await search(text);
    check(
      `tabs: ${text}`,
      found.map(row => row.map(part => part.normalize("NFC"))).sort(),
      [
        [PAGE, "gęślą"],
        [`${PAGE} 2`, "gęślą"],
      ].sort(),
    );
  }
  await ctx.shot(page, "palette-tabs");
  await page.keyboard.press("Escape");
  await page.keyboard.type(">");
  await search(await page.evaluate(() => browser.i18n.getMessage("commandMoveCurrent")));
  await page.keyboard.press("Enter");
  await page.waitForSelector("body[data-step=move]");
  check("the palette's Move to…", (await search("do lodzi"))[0], [NAME, "do"]);

  await page.keyboard.press("Escape");

  await settings.evaluate(() =>
    browser.contextualIdentities.create({name: "Księgowość", color: "green", icon: "dollar"}),
  );
  const picker = await ctx.openExtensionPage("contexts.html#commands", SIZE);
  await picker.waitForSelector("#results [role=option]");
  await picker.keyboard.type(await picker.evaluate(() => browser.i18n.getMessage("menuNewTabInContainer")));
  await picker.keyboard.press("Enter");
  await picker.waitForSelector("body[data-step=actions]");
  for (const text of ["ksiegowosc", "księgowość"]) {
    await picker.$eval("#search", field => field.select());
    await picker.keyboard.type(text);
    await ctx.settle();
    check(
      `containers: ${text}`,
      await picker.$$eval("#results [role=option]", rows =>
        rows.map(row => [row.querySelector(".label").textContent, row.querySelector("mark")?.textContent]),
      ),
      [["Księgowość", "Księgowość"]],
    );
  }
  await ctx.shot(picker, "palette-containers");
  await picker.close();

  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  await sidebar.waitForSelector("#tree [role=treeitem]");
  for (const text of ["gesla", "gęślą"]) {
    await sidebar.$eval("#filter", field => field.select());
    await sidebar.type("#filter", text);
    await ctx.settle();
    check(
      `the sidebar's search: ${text}`,
      await sidebar.$$eval("#tree [role=treeitem]", rows =>
        rows.map(row => row.querySelector(".tab-title").textContent.normalize("NFC")),
      ),
      [PAGE, `${PAGE} 2`],
    );
  }
  await ctx.shot(sidebar, "sidebar-search");
  await sidebar.click("#clear-filter");
  await ctx.settle();
  for (const title of ["Lublin", "Łódź"]) await ctx.openTab(ctx.pageUrl(title));
  await ctx.refocus(sidebar);
  await sidebar.waitForFunction(() => document.querySelector("#tree").textContent.includes("Łódź"));
  const focusedRow = () => sidebar.evaluate(() => document.activeElement.getAttribute("aria-label")?.normalize("NFC"));
  const typeInTree = async text => {
    await sidebar.click("#filter");
    await sidebar.keyboard.press("ArrowDown");
    await sidebar.keyboard.press("Home");
    // Type-to-find forgets what was typed after a pause.
    await ctx.settle(1200);
    await sidebar.keyboard.type(text, {delay: 40});
    await ctx.settle(100);
    return focusedRow();
  };
  for (const [text, title] of [
    ["lo", "Łódź"],
    ["ł", "Łódź"],
    ["lu", "Lublin"],
    ["zazol", PAGE],
    ["zażół", PAGE],
  ])
    check(`typing in the tree: ${text}`, await typeInTree(text), title);
  await ctx.shot(sidebar, "sidebar-tree-typing");
  check("typing in the tree: a wrong letter", await typeInTree("lux"), "Lublin");
  await sidebar.keyboard.press("Backspace");
  await sidebar.keyboard.press("Backspace");
  await sidebar.keyboard.type("ódź", {delay: 40});
  await ctx.settle(100);
  check("typing in the tree: corrected with Backspace", await focusedRow(), "Łódź");
  if (await sidebar.evaluate(() => /Mac/.test(navigator.platform))) {
    // With a Polish layout, Option+L is ł. Firefox on Linux sends no such key, so this one is made up.
    await sidebar.keyboard.press("Home");
    await ctx.settle(2200);
    const rows = () => sidebar.$$eval("#tree [role=treeitem]", items => items.length);
    const before = await rows();
    await sidebar.evaluate(() =>
      document.activeElement.dispatchEvent(
        new KeyboardEvent("keydown", {key: "ł", code: "KeyL", altKey: true, bubbles: true, cancelable: true}),
      ),
    );
    check("typing in the tree: Option+L", await focusedRow(), "Łódź");
    await sidebar.keyboard.press("Backspace");
    await ctx.settle(700);
    check("typing in the tree: Backspace after Option+L closes nothing", await rows(), before);
  }
  await ctx.contextMenu(sidebar, "#tree [role=treeitem]:nth-child(2) .row");
  await sidebar.waitForSelector("#tab-menu:not([hidden])");
  const moveLabel = await sidebar.evaluate(() => browser.i18n.getMessage("menuMoveTab"));
  const items = await sidebar.$$("#tab-menu [role=menuitem]");
  const labels = await Promise.all(items.map(item => item.evaluate(node => node.textContent)));
  await items[labels.findIndex(label => label.includes(moveLabel))].click();
  await sidebar.waitForSelector("#move-dialog[open]");
  for (const text of ["wyjazd do lodzi", "wyjazd do łodzi"]) {
    await sidebar.$eval("#move-search", field => field.select());
    await sidebar.keyboard.type(text);
    await ctx.settle();
    check(
      `the sidebar's Move to…: ${text}`,
      await sidebar.$eval("#move-context .move-name", node => node.textContent),
      NAME,
    );
  }
  await ctx.shot(sidebar, "sidebar-move");

  if ((await settings.evaluate(() => document.documentElement.lang)) === "pl") {
    await settings.evaluate(() => browser.runtime.sendMessage({bridge: "connect"}));
    await settings.waitForFunction(() => document.querySelector("#settings-main").dataset.bridge === "connected");
    for (const text of ["pozwol narzedziom", "pozwól narzędziom"]) {
      await settings.$eval("#settings-search", field => field.select());
      await settings.keyboard.type(text);
      await ctx.settle();
      check(`Settings: ${text}`, await settings.$eval("#bridge-enabled", input => input.checkVisibility()), true);
    }
    await ctx.shot(settings, "settings");
  }
  assert.deepEqual(failures, []);
}
