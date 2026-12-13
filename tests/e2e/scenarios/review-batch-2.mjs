// Fixes from the batch 2 review (#113) and the Settings order (#120): the move dialog in a 200 px sidebar, the
// sidebar's Tab stops, the palette's scope prefix, Pin/Unpin and Undo close branch, tab ages in the palette, the
// age example, and Settings → General in its new order.
export default async function reviewBatch2(ctx) {
  const {assert, log} = ctx;
  const failures = [];
  const check = (label, ok, data) => {
    log(label, data);
    if (!ok) failures.push(label);
  };

  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 200, height: 600});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const root = await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl("Branch root"), active: false});
  await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl("Branch child"), parentId: root.id, active: false});
  await ctx.call(sidebar, "context.import", {
    name: "Reading",
    tabs: [
      {
        id: "1",
        parentId: null,
        title: "Reading home",
        url: ctx.pageUrl("Reading home"),
        active: true,
        pinned: false,
        folded: false,
        containerId: null,
      },
    ],
  });
  const rootRow = `#tree [data-tab-id="${root.id}"] > .row`;
  await sidebar.waitForSelector(rootRow);
  await ctx.settle(500);

  // The scroll container around a long tree is no Tab stop: Tab goes from the pinned tabs into the tree.
  const pinned = await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl("Pinned page"), active: false});
  await ctx.call(sidebar, "tab.pin", {windowId, tabIds: [pinned.id], pinned: true});
  const filler = [];
  for (let i = 1; i <= 24; i++) {
    filler.push((await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl(`Filler ${i}`), active: false})).id);
  }
  await sidebar.waitForSelector("#pinned-shortcuts button");
  await ctx.settle(500);
  const scrolls = await sidebar.$eval("main", main => main.scrollHeight > main.clientHeight);
  await sidebar.focus("#open-commands");
  const stops = await ctx.tab(sidebar, {times: 3});
  check(
    "Tab goes from the pinned tabs into the tree",
    scrolls && /pinned|button/.test(stops[0]) && /treeitem/.test(stops[1]),
    {scrolls, stops},
  );
  await ctx.shot(sidebar, "tab-stops");
  await ctx.call(sidebar, "tab.close", {windowId, tabIds: [pinned.id, ...filler]});
  await sidebar.waitForFunction(() => document.querySelector("#pinned-tabs").hidden);

  // Move branch to… in a 200 px sidebar: the checkbox is visible and the title says branch.
  await ctx.contextMenu(sidebar, rootRow);
  await sidebar.waitForSelector("#tab-menu:not([hidden])");
  const menu = await sidebar.$$eval("#tab-menu [role=menuitem]", items => items.map(item => item.textContent));
  check("tab menu copies as Markdown", menu.includes("Copy as Markdown"), menu);
  await ctx.shot(sidebar, "tab-menu");
  for (let i = 0; i < 20 && !/Move branch to/.test(await ctx.focused(sidebar)); i++)
    await sidebar.keyboard.press("ArrowDown");
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForFunction(() => document.querySelector("#move-dialog").open);
  const dialog = () =>
    sidebar.evaluate(() => ({
      title: document.querySelector("#move-title").textContent,
      checked: document.querySelector("#move-children").checked,
      checkbox: Math.round(document.querySelector("#move-children").getBoundingClientRect().width),
      key: document.querySelector("#move-children-key").textContent,
      mac: /Mac/.test(navigator.platform),
    }));
  const branch = await dialog();
  check(
    "Move branch dialog",
    branch.title === "Move branch" &&
      branch.checked &&
      branch.checkbox >= 12 &&
      branch.key === (branch.mac ? "⌥D" : "Alt+D"),
    branch,
  );
  await ctx.shot(sidebar, "move-branch-200px");
  await sidebar.keyboard.down("Alt");
  await sidebar.keyboard.press("KeyD");
  await sidebar.keyboard.up("Alt");
  const tab = await dialog();
  check("Alt+D unchecks and the title says tab", tab.title === "Move tab" && !tab.checked, tab);
  assert.match(await ctx.focused(sidebar), /^input#move-search/);
  await ctx.colorScheme(sidebar, "light");
  await ctx.shot(sidebar, "move-tab-200px-light");
  await ctx.colorScheme(sidebar, "dark");
  await sidebar.keyboard.press("Escape");
  await sidebar.waitForFunction(() => !document.querySelector("#move-dialog").open);

  // The selection bar says Copy as Markdown and fits.
  await sidebar.click("#select-mode");
  await sidebar.click(rootRow);
  await sidebar.click('#tree [role=treeitem][aria-label="Branch child"] > .row');
  const bar = await sidebar.$$eval("#selection-actions .controls button", buttons =>
    buttons.map(button => ({text: button.textContent, fits: button.scrollWidth <= button.clientWidth + 1})),
  );
  check(
    "selection bar",
    bar.some(button => button.text === "Copy as Markdown") && bar.every(button => button.fits),
    bar,
  );
  await ctx.shot(sidebar, "selection-bar-200px");
  await sidebar.click("#select-mode");

  // The palette, opened from this window.
  const openPalette = async () => {
    const page = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
    await page.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
    await ctx.settle(300);
    return page;
  };
  const labels = page => page.$$eval("#results [role=option] .label", rows => rows.map(row => row.textContent));
  const typeInto = async (page, text) => {
    await page.$eval("#search", input => {
      input.value = "";
      input.dispatchEvent(new Event("input"));
    });
    await page.type("#search", text);
    await ctx.settle(200);
  };

  let palette = await openPalette();
  await typeInto(palette, ">");
  await typeInto(palette, ">rename");
  const renamed = {
    scope: await palette.$eval("#scope-commands", tab => tab.getAttribute("aria-selected")),
    query: await palette.$eval("#search", input => input.value),
    results: await labels(palette),
  };
  check(
    "> in Commands keeps the scope",
    renamed.scope === "true" && renamed.query === "rename" && renamed.results.includes("Rename tab…"),
    renamed,
  );
  await ctx.shot(palette, "palette-prefix-in-commands");

  await typeInto(palette, "pin");
  const pins = (await labels(palette)).filter(label => /^(Un)?pin /i.test(label));
  check("only the Pin command that applies", JSON.stringify(pins) === JSON.stringify(["Pin tab"]), pins);
  await ctx.shot(palette, "palette-pin-only");

  await typeInto(palette, "undo close");
  const undoBefore = await labels(palette);
  check("no Undo close branch without a closed branch", !undoBefore.includes("Undo close branch"), undoBefore);
  await ctx.shot(palette, "palette-no-undo");

  const ageDetail = await palette.evaluate(() => {
    const now = Date.now();
    const [minutes, days] = [window.ageLabel(now - 5 * 60000, now), window.ageLabel(now - 2 * 86400000, now)];
    return {minutes, days};
  });
  await typeInto(palette, "tab ages");
  const preview = await ctx.text(palette, "#preview");
  check(
    "age example in the palette matches the badges",
    preview.includes(`such as ${ageDetail.minutes} or ${ageDetail.days}.`),
    {ageDetail, preview},
  );
  await ctx.shot(palette, "palette-age-example");

  await typeInto(palette, "#branch");
  const ages = page => page.$$eval("#results .tab-age", badges => badges.length);
  const agesShown = await ages(palette);
  check("palette shows ages by default", agesShown > 0, agesShown);
  const toggleSaved = await ctx.text(palette, "#toggle-saved");
  check("Parked contexts toggle", /Parked contexts/.test(toggleSaved), toggleSaved);
  await ctx.shot(palette, "palette-ages-shown");
  await palette.close();

  // Close the branch from the sidebar's menu, then Undo close branch is listed and restores it.
  await ctx.refocus(sidebar);
  await ctx.contextMenu(sidebar, rootRow);
  await sidebar.waitForSelector("#tab-menu:not([hidden])");
  for (let i = 0; i < 25 && !/"Close branch"/.test(await ctx.focused(sidebar)); i++)
    await sidebar.keyboard.press("ArrowDown");
  assert.equal(await ctx.focused(sidebar), 'button[role=menuitem] "Close branch"');
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForFunction(id => !document.querySelector(`#tree [data-tab-id="${id}"]`), {}, root.id);
  await ctx.settle(500);
  palette = await openPalette();
  await typeInto(palette, ">undo close");
  const undoAfter = await labels(palette);
  check("Undo close branch listed after closing a branch", undoAfter[0] === "Undo close branch", undoAfter);
  await ctx.shot(palette, "palette-undo-listed");
  await palette.keyboard.press("Enter");
  await ctx.refocus(sidebar);
  await sidebar.waitForFunction(() =>
    [...document.querySelectorAll("#tree [role=treeitem]")].some(row => row.textContent.includes("Branch child")),
  );
  await ctx.settle(500);
  palette = await openPalette();
  await typeInto(palette, ">undo close");
  const undoDone = await labels(palette);
  check("Undo close branch gone once the branch is back", !undoDone.includes("Undo close branch"), undoDone);
  await palette.close();

  // With Show tab ages off, palette results have no badges.
  const settings = await ctx.openExtensionPage("options.html", {width: 1000, height: 900});
  await settings.waitForSelector("#show-tab-age:not([disabled])");
  await settings.click("#show-tab-age");
  await settings.waitForFunction(() => !document.querySelector("#show-tab-age").checked);
  palette = await openPalette();
  await typeInto(palette, "#branch");
  const agesHidden = await ages(palette);
  const rows = (await labels(palette)).length;
  check("no palette ages when Show tab ages is off", rows > 0 && agesHidden === 0, {rows, agesHidden});
  await ctx.shot(palette, "palette-ages-hidden");
  await palette.close();

  // Settings → General in its new order, with the age example the badges use and Local connection in the nav.
  await ctx.refocus(settings);
  await settings.click("#show-tab-age");
  await settings.waitForFunction(() => document.querySelector("#show-tab-age").checked);
  const order = await settings.$$eval("section[aria-labelledby=general-heading] h3", headings =>
    headings.map(heading => heading.textContent),
  );
  check(
    "General order",
    JSON.stringify(order) === JSON.stringify(["Sidebar", "Search", "Keyboard shortcuts", "Tabs & contexts"]),
    order,
  );
  const nav = await settings.$$eval(".settings-nav a", links => links.map(link => link.textContent.trim()));
  check(
    "Local connection in the nav",
    nav.some(text => text.startsWith("Local connection")),
    nav,
  );
  const example = await settings.evaluate(() => ({
    text: document.querySelector("#show-tab-age-description").textContent,
    examples: [window.ageLabel(Date.now() - 5 * 60000, Date.now()), window.ageLabel(0, 2 * 86400000)],
  }));
  check(
    "Settings age example matches the badges",
    example.text.includes(`such as ${example.examples[0]} or ${example.examples[1]},`),
    example,
  );
  await ctx.shot(settings, "settings-top");
  await settings.evaluate(() => document.querySelector("#tabs-contexts-heading")?.scrollIntoView({block: "center"}));
  await ctx.shot(settings, "settings-tabs-and-contexts");
  await settings.evaluate(() => document.querySelector('.settings-nav a[href="#bridge-heading"]')?.click());
  await ctx.settle(300);
  const bridgeTop = await settings.$eval("#bridge-heading", heading => Math.round(heading.getBoundingClientRect().top));
  check("Local connection link scrolls to the card", bridgeTop >= 0 && bridgeTop < 300, bridgeTop);
  await ctx.shot(settings, "settings-local-connection");
  await ctx.colorScheme(settings, "light");
  await settings.$eval("#top", top => top.scrollIntoView());
  await ctx.shot(settings, "settings-top-light");

  log("failures", failures);
  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
