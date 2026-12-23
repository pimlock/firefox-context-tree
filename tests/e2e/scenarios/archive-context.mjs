// Archive a context from the palette and from the sidebar, by keyboard; it leaves the palette. On the Archive page, find
// its tabs, open one, restore and delete contexts (#286). Works with --locale pl too.
export default async function archiveContext(ctx) {
  const {assert, log} = ctx;
  await ctx.openTab(ctx.pageUrl("Home page"));
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  await sidebar.waitForSelector("#new-tab:not(:disabled)");
  const message = (key, subs) => sidebar.evaluate((k, s) => browser.i18n.getMessage(k, s), key, subs ?? []);
  const row = (id, parentId, title, extra = {}) => ({
    id,
    parentId,
    title,
    url: ctx.pageUrl(title),
    active: id === "1",
    pinned: false,
    folded: false,
    containerId: null,
    ...extra,
  });
  await ctx.call(sidebar, "context.import", {
    name: "Spain trip",
    tabs: [row("1", null, "Hotels in Madrid"), row("2", "1", "Prado museum tickets"), row("3", null, "Train times")],
  });
  await ctx.call(sidebar, "context.import", {name: "Kitchen", tabs: [row("1", null, "Oak worktops")]});
  const names = async () => (await ctx.call(sidebar, "context.list")).map(({name}) => name);

  // ---- From the palette, with a note
  let palette = await ctx.openExtensionPage("contexts.html#contexts", {width: 780, height: 580});
  await palette.waitForSelector("#results [role=option]");
  await palette.type("#search", "Spain");
  await palette.keyboard.press("ArrowRight");
  await palette.keyboard.type(await message("archiveMenu"));
  await ctx.settle();
  await ctx.shot(palette, "palette-action");
  await palette.keyboard.press("Enter");
  await palette.waitForSelector("#note");
  assert.match(await ctx.focused(palette), /textarea#note/);
  await palette.keyboard.type("Waiting for May holidays");
  await ctx.shot(palette, "palette-note");
  await palette.keyboard.down("Control");
  await palette.keyboard.press("Enter");
  await palette.keyboard.up("Control");
  for (let i = 0; i < 40 && (await names()).includes("Spain trip"); i++) await ctx.settle(100);
  assert.ok(!(await names()).includes("Spain trip"));
  await ctx.refocus(sidebar);
  palette = await ctx.openExtensionPage("contexts.html#all", {width: 780, height: 580});
  await palette.waitForSelector("#results [role=option]");
  await palette.type("#search", "Madrid");
  await palette.waitForSelector("#results .empty");
  await palette.close();
  await ctx.call(sidebar, "context.archive", {contextId: (await ctx.call(sidebar, "context.list"))[0].id});

  // ---- The Archive page
  const page = await ctx.openExtensionPage("archive.html", {width: 1000, height: 800});
  await page.waitForSelector("#archive-list details");
  assert.match(await ctx.focused(page), /#archive-search/);
  await ctx.shot(page, "archive");
  const shown = () => page.$$eval("#archive-list .event-title", titles => titles.map(title => title.textContent));
  assert.equal((await shown()).length, 2);
  await page.keyboard.type("prado");
  await page.waitForFunction(() => document.querySelectorAll("#archive-list details").length === 1);
  assert.deepEqual(await shown(), ["Spain trip"]);
  const tabs = () => page.$$eval(".archive-tab > :first-child", list => list.map(tab => tab.textContent));
  assert.deepEqual(await tabs(), ["Prado museum tickets"]);
  await ctx.shot(page, "archive-search");
  log("keys from the search", await ctx.tab(page, {times: 2}));
  assert.match(await ctx.focused(page), /archive-tab|Prado/);
  await page.$eval("#archive-search", field => {
    field.value = "nothing like this";
    field.dispatchEvent(new Event("input"));
  });
  assert.equal(await ctx.text(page, "#archive-empty"), await message("archiveNoMatches"));
  await ctx.shot(page, "archive-no-match");
  await page.$eval("#archive-search", field => {
    field.value = "holidays";
    field.dispatchEvent(new Event("input"));
  });
  await page.click("#archive-list summary");
  await page.waitForFunction(() => document.querySelectorAll(".archive-tab").length === 3);
  for (const scheme of ["light", "dark"]) {
    await ctx.colorScheme(page, scheme);
    await ctx.shot(page, `archive-open-${scheme}`);
  }

  // ---- Open one tab, restore, delete
  const openTabs = () => page.evaluate(async () => (await browser.tabs.query({})).map(({url}) => url));
  await page.click(".archive-tab");
  await ctx.settle(500);
  assert.ok((await openTabs()).includes(ctx.pageUrl("Hotels in Madrid")));
  assert.equal((await ctx.call(page, "archive.list")).length, 2, "the archive keeps the tab");
  await ctx.refocus(page);
  await page.click("#archive-list .actions button:nth-child(2)");
  await page.waitForFunction(() => document.querySelector("#archive-status").textContent);
  assert.equal(await ctx.text(page, "#archive-status"), await message("archiveRestored", ["Spain trip"]));
  assert.match(await ctx.focused(page), /#archive-search/);
  const restored = (await ctx.call(page, "context.list")).find(({name}) => name === "Spain trip");
  assert.deepEqual([restored.note, restored.tabs, restored.windowId], ["Waiting for May holidays", 3, null]);
  await page.$eval("#archive-search", field => {
    field.value = "";
    field.dispatchEvent(new Event("input"));
  });
  await page.click("#archive-list summary");
  await page.click("#archive-list button.danger");
  await page.waitForSelector("#archive-delete[open]");
  await ctx.shot(page, "archive-delete");
  assert.match(await ctx.focused(page), /button/);
  await page.keyboard.press("Escape");
  assert.equal((await ctx.call(page, "archive.list")).length, 1, "Esc deletes nothing");
  await page.click("#archive-list button.danger");
  await page.click("#archive-delete button.danger");
  await page.waitForFunction(() => !document.querySelector("#archive-list details"));
  assert.equal(await ctx.text(page, "#archive-empty"), await message("archiveEmpty"));
  await ctx.shot(page, "archive-empty");

  // ---- The window's own context, from the menu below the tabs
  await page.evaluate(url => browser.windows.create({url}), ctx.pageUrl("Errand list"));
  await ctx.refocus(sidebar);
  await sidebar.click("#rename");
  await sidebar.keyboard.type("Errands");
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForFunction(() => document.querySelector("#context-name").textContent === "Errands");
  await ctx.contextMenu(sidebar, "main");
  const items = await sidebar.$$("#tab-menu [role=menuitem]");
  await ctx.shot(sidebar, "sidebar-menu");
  await items.at(-1).click();
  await sidebar.waitForSelector("#archive-dialog[open]");
  assert.match(await ctx.focused(sidebar), /#archive-note/);
  await sidebar.keyboard.type("Finish after the holidays");
  await ctx.shot(sidebar, "sidebar-dialog");
  const title = await sidebar.evaluate(() => {
    const dialog = document.querySelector("#archive-dialog");
    const heading = document.querySelector("#archive-title");
    const size = id => getComputedStyle(document.querySelector(id)).fontSize;
    const shown = heading.textContent;
    heading.textContent = "m".repeat(80);
    const overflow = dialog.scrollWidth - dialog.clientWidth;
    heading.textContent = shown;
    return {sizes: [size("#archive-title"), size("#note-title")], overflow};
  });
  log("dialog title", title);
  assert.equal(title.sizes[0], title.sizes[1], "the title looks like the other dialogs'");
  assert.ok(title.overflow <= 0, "a long name wraps");
  await sidebar.keyboard.press("Escape");
  assert.ok((await names()).includes("Errands"), "Esc archives nothing");
}
