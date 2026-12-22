// The context name shows once. On Firefox 161+ Firefox's own sidebar header shows it (sidebarAction.setTitle), so a
// named context hides our heading from view (screen readers still get it) and puts rename, note and park beside the
// search box. An unnamed window keeps the "Name this window" row, and earlier versions keep today's header.
// Needs Firefox 161 or later. Works with --locale pl.

export default async function sidebarHeaderName(ctx) {
  const {assert, log} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  const major = Number.parseInt((await sidebar.evaluate(() => browser.runtime.getBrowserInfo())).version, 10);
  assert.ok(major >= 161, `this scenario needs Firefox 161+, got ${major}`);
  await sidebar.waitForFunction(() => !document.querySelector("#rename").disabled);

  const header = () =>
    sidebar.evaluate(() => {
      const shown = node => node.checkVisibility();
      const heading = document.querySelector("#context-name");
      const box = heading.getBoundingClientRect();
      return {
        heading: heading.textContent,
        headingShown: shown(heading) && box.width > 1 && box.height > 1,
        headingRead: heading.checkVisibility({visibilityProperty: true}) && !heading.closest("[hidden]"),
        renameIn:
          document.querySelector("#rename").parentElement.id ||
          document.querySelector("#rename").parentElement.className,
        noteIn:
          document.querySelector("#context-note").parentElement.id ||
          document.querySelector("#context-note").parentElement.className,
        parkIn:
          document.querySelector("#park").parentElement.id || document.querySelector("#park").parentElement.className,
        renameShown: shown(document.querySelector("#rename")),
        noteShown: shown(document.querySelector("#context-note")),
        matchesToolbar: ["#rename", "#context-note", "#park"].filter(
          selector =>
            getComputedStyle(document.querySelector(selector)).borderColor ===
            getComputedStyle(document.querySelector("#select-mode")).borderColor,
        ),
        parkShown: shown(document.querySelector("#park")),
        formShown: shown(document.querySelector("#name-form")),
        toolbarOrder: [...document.querySelector(".toolbar").children].map(child => child.id || child.className),
        toolbarTop: Math.round(document.querySelector(".toolbar").getBoundingClientRect().top),
        headerHeight: Math.round(document.querySelector("header").getBoundingClientRect().height),
      };
    });

  const unnamed = await header();
  log("unnamed", unnamed);
  assert.equal(unnamed.headingShown, true, "an unnamed window keeps its own heading row");
  assert.equal(unnamed.renameIn, "context-view");
  assert.equal(unnamed.noteIn, "context-view");
  assert.equal(unnamed.parkIn, "context-view");
  await ctx.shot(sidebar, "unnamed");

  // Name it (type, then Enter): the pencil keeps focus as it moves into the toolbar.
  await sidebar.click("#rename");
  await sidebar.waitForSelector("#name-form:not([hidden])");
  await sidebar.keyboard.type("Header check");
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForFunction(() => document.querySelector(".toolbar #rename"));
  const named = await header();
  log("named", named);
  assert.equal(named.heading, "Header check");
  assert.equal(named.headingShown, false, "Firefox's header shows the name, so ours is out of view");
  assert.equal(named.headingRead, true, "the heading stays for screen readers");
  assert.deepEqual(named.toolbarOrder, [
    "window-search",
    "rename",
    "context-note",
    "park",
    "select-mode",
    "open-commands",
  ]);
  assert.equal(named.renameShown && named.noteShown && named.parkShown, true);
  assert.deepEqual(
    named.matchesToolbar,
    ["#rename", "#context-note", "#park"],
    "rename, note and park are bordered like the toolbar's buttons",
  );
  assert.ok(named.headerHeight < unnamed.headerHeight, `the header gives back a row: ${named.headerHeight}`);
  assert.match(await ctx.focused(sidebar), /^button#rename/, "focus stays on the pencil");
  assert.equal(
    await sidebar.$eval("#rename", button => button.getAttribute("aria-label")),
    await sidebar.evaluate(`t("sidebarRenameContext")`),
  );
  await ctx.shot(sidebar, "named");

  // Renaming opens the name field above the search; the toolbar's rename, note and park step aside until it closes.
  await sidebar.click("#rename");
  await sidebar.waitForSelector("#name-form:not([hidden])");
  const editing = await header();
  log("editing", editing);
  assert.equal(editing.formShown, true);
  assert.equal(
    editing.renameShown || editing.noteShown || editing.parkShown,
    false,
    "rename, note and park are hidden while the field is open",
  );
  assert.ok(editing.toolbarTop > named.toolbarTop, "the field sits above the search box");
  assert.equal(await sidebar.$eval("#name", input => input.value), "Header check");
  await ctx.shot(sidebar, "renaming");
  await sidebar.keyboard.press("Escape");
  await sidebar.waitForSelector("#name-form[hidden]");
  assert.match(await ctx.focused(sidebar), /^button#rename/, "Esc returns to the pencil");
  assert.deepEqual(await header(), named, "cancelling restores the compact header");

  // Firefox before 161 (or a version that cannot be read): the header looks as it always has.
  await sidebar.evaluate("firefoxShowsName = false; layoutHeader()");
  const older = await header();
  log("before 161", older);
  assert.equal(older.headingShown, true);
  assert.equal(older.renameIn, "context-view");
  assert.deepEqual(older.matchesToolbar, [], "borderless again in the name row");
  assert.equal(older.noteIn, "context-view");
  assert.equal(older.parkIn, "context-view");
  assert.deepEqual(older.toolbarOrder, ["window-search", "select-mode", "open-commands"]);
  await ctx.shot(sidebar, "before-161");
  await sidebar.evaluate("firefoxShowsName = true; layoutHeader()");

  // Narrow sidebar: the search box takes its own row, with the five buttons on the row below.
  const narrow = await ctx.openExtensionPage("sidebar.html", {width: 200, height: 520});
  await narrow.waitForFunction(() => document.querySelector(".toolbar #rename"));
  const layout = await narrow.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    return {
      search: Math.round(box(".window-search").width),
      searchBottom: box(".window-search").bottom,
      buttonTops: ["#rename", "#context-note", "#park", "#select-mode", "#open-commands"].map(
        selector => box(selector).top,
      ),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
  log("narrow", layout);
  await ctx.shot(narrow, "narrow");
  assert.ok(layout.search >= 150, `search box at 200 px: ${layout.search}`);
  assert.ok(
    layout.buttonTops.every(top => top >= layout.searchBottom && top === layout.buttonTops[0]),
    "the buttons share the row below the search box",
  );
  assert.equal(layout.overflow, false, "nothing scrolls sideways");
  assert.deepEqual(ctx.consoleErrors, []);
}
