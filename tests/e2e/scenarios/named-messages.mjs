// Names and titles in the palette's, the sidebar's and the Archive page's messages (#390): marks in them cannot reorder
// our words, right-to-left ones read right, and a question that deletes, parks or archives something shows where the
// name ends. Other messages look as before. Works with --locale pl too.
const RLO = "\u202e";
const TRICKY = `Notes” is empty. Delete it? “${RLO}x`;
const SHOWN = "Notes” is empty. Delete it? “x";
const HEBREW = "תקציב 2027 (טיוטה)";
const MARKS = /[\u200e\u200f\u061c\u202a-\u202e\u2066\u2067]/;

export default async function namedMessages(ctx) {
  const {assert, log} = ctx;
  await ctx.openTab(ctx.pageUrl(HEBREW, "hebrew"));
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  await sidebar.waitForSelector("#new-tab:not(:disabled)");
  const message = (key, ...subs) =>
    sidebar.evaluate((name, values) => browser.i18n.getMessage(name, values), key, subs);
  const row = (id, parentId, title) => ({
    id,
    parentId,
    title,
    url: ctx.pageUrl(title),
    active: parentId === null,
    pinned: false,
    folded: false,
    containerId: null,
  });
  const saved = (name, title) =>
    ctx.call(sidebar, "context.import", {name, tabs: [row("1", null, title), row("2", "1", "Child")]});
  await saved(TRICKY, "Plain page");
  await saved(HEBREW, "Hebrew context's page");
  await saved("Archive me", "Old page");

  // Our own words around a name are left of it before it, and right of it after it.
  const order = (page, selector) =>
    page.$eval(selector, element => {
      const range = document.createRange();
      const [before, , after] = element.childNodes;
      const name = element.querySelector("bdi").getBoundingClientRect();
      const edge = (node, side) => {
        const at = side === "right" ? node.data.trimEnd().length : 1;
        range.setStart(node, at - 1);
        range.setEnd(node, at);
        return range.getBoundingClientRect();
      };
      const last = edge(before, "right");
      const first = edge(after, "left");
      return last.top < name.bottom && last.left <= name.right && first.bottom > name.top && first.left >= name.left;
    });
  const question = async (page, selector, key, name, shot) => {
    await ctx.settle();
    const shown = await page.$eval(selector, element => ({
      text: element.textContent,
      names: [...element.querySelectorAll("bdi")].map(item => item.textContent),
      background: getComputedStyle(element.querySelector("bdi") ?? element).backgroundColor,
    }));
    log(shot, shown);
    assert.equal(shown.text, await message(key, name));
    assert.deepEqual(shown.names, [name]);
    assert.notEqual(shown.background, "rgba(0, 0, 0, 0)");
    assert.equal(await order(page, selector), true, shot);
    await ctx.shot(page, shot);
  };

  // ---- The palette
  const palette = await ctx.openExtensionPage("contexts.html#contexts", {width: 780, height: 580});
  await ctx.paletteLoaded(palette);
  const find = async text => {
    await palette.$eval("#search", field => field.select());
    await palette.keyboard.type(text);
    await palette.waitForSelector("#results [role=option]");
    await ctx.settle();
  };
  const act = async label => {
    await palette.keyboard.press("ArrowRight");
    await palette.waitForSelector("body[data-step=actions]");
    await palette.keyboard.type(await message(label));
    await ctx.settle();
    await palette.keyboard.press("Enter");
  };
  for (const [name, text, shot] of [
    [SHOWN, "Notes", "palette-delete-tricky"],
    [HEBREW, "תקציב", "palette-delete-hebrew"],
  ]) {
    await find(text);
    await act("paletteDeletePermanentlyMenu");
    await palette.waitForSelector("#park-dialog[open]");
    await question(palette, "#park-title", "paletteDeleteTitle", name, shot);
    await palette.keyboard.press("Escape");
    await ctx.settle();
    await palette.keyboard.press("Escape");
  }
  await ctx.colorScheme(palette, "light");
  await find("Notes");
  await act("archiveMenu");
  await palette.waitForSelector("#note");
  await question(palette, "#crumb-title", "archiveTitle", SHOWN, "palette-archive-light");
  await question(palette, "#preview h2 .title", "archiveTitle", SHOWN, "palette-archive-preview");
  await ctx.colorScheme(palette, "dark");
  await palette.keyboard.press("Escape");
  await ctx.settle();
  await palette.keyboard.press("Escape");

  // A detail line with a right-to-left context name, a number and our words.
  await palette.$eval("#scope-tabs", tab => tab.click());
  await find("תקציב");
  const details = await palette.$$eval("#preview .sub", lines => lines.map(line => line.textContent));
  log("details of a right-to-left tab", details);
  assert.doesNotMatch(details.join(""), MARKS);
  await ctx.shot(palette, "palette-hebrew-tab");
  // Its other messages look as before.
  assert.equal(await palette.$("#results bdi"), null);

  // Deleted, and said so.
  await palette.$eval("#scope-contexts", tab => tab.click());
  await find("Notes");
  await act("paletteDeletePermanentlyMenu");
  await palette.waitForSelector("#park-dialog[open]");
  await palette.click("#park-confirm");
  await palette.waitForFunction(() => document.querySelector("#status").textContent);
  assert.equal(await ctx.text(palette, "#status"), await message("paletteDeleted", SHOWN));
  await ctx.shot(palette, "palette-deleted");
  await palette.close();
  await ctx.refocus(sidebar);

  // ---- The sidebar
  await sidebar.click("#rename");
  await sidebar.$eval("#name", (field, name) => (field.value = name), `${HEBREW}${RLO}`);
  await sidebar.$eval("#name", field => field.dispatchEvent(new Event("input", {bubbles: true})));
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForFunction(() => document.querySelector("#status").textContent);
  log("saved under a name with marks", await ctx.text(sidebar, "#status"));
  assert.doesNotMatch(await ctx.text(sidebar, "#status"), MARKS);
  await ctx.shot(sidebar, "sidebar-status");
  await sidebar.waitForSelector("#park:not([hidden])");
  await sidebar.click("#park");
  await sidebar.waitForSelector("#park-dialog[open]");
  await question(sidebar, "#park-title", "paletteParkTitle", HEBREW, "sidebar-park");
  await sidebar.keyboard.press("Escape");

  // ---- The Archive page
  const list = await ctx.call(sidebar, "context.list");
  const trash = list.find(({name}) => name === "Archive me");
  await ctx.call(sidebar, "context.rename", {contextId: trash.id, name: TRICKY});
  await ctx.call(sidebar, "context.archive", {contextId: trash.id});
  const archive = await ctx.openExtensionPage("archive.html", {width: 1000, height: 700});
  await archive.waitForSelector("#archive-list details");
  await archive.click("#archive-list summary");
  await archive.$$eval("#archive-list button.danger", ([button]) => button.click());
  await archive.waitForSelector("#archive-delete[open]");
  await question(archive, "#archive-delete-title", "paletteDeleteTitle", SHOWN, "archive-delete");
  assert.deepEqual(ctx.consoleErrors, []);
}
