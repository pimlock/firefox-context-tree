// Parking a context from the palette and the sidebar (#42): the Park context command, the name step in an
// unnamed window, cancelling, the last open window, and Park & switch. Works with --locale pl too.
const LONG_NAME = "Quarterly_planning_and_research_notes_for_the_autumn_release_2026_second_draft_x";

export default async function parkContext(ctx) {
  const {assert} = ctx;

  const message = (page, key, subs = []) => page.evaluate((k, s) => browser.i18n.getMessage(k, s), key, subs);
  const status = page => ctx.text(page, "#status");
  const dialogOpen = page => page.$eval("#park-dialog", dialog => dialog.open);
  const currentWindow = page => page.evaluate(async () => (await browser.windows.getCurrent()).id);
  const windowIds = page => page.evaluate(async () => (await browser.windows.getAll()).map(win => win.id));
  const list = page => ctx.call(page, "context.list");
  const named = async (page, name) => (await list(page)).find(context => context.name === name);

  async function openPalette() {
    const palette = await ctx.openExtensionPage("contexts.html", {width: 780, height: 580});
    const loading = await message(palette, "loading");
    await palette.waitForFunction(text => document.querySelector("#status").textContent !== text, {}, loading);
    return palette;
  }

  async function highlightParkCommand(palette) {
    const label = await message(palette, "parkContext");
    await palette.keyboard.type(">");
    await palette.keyboard.type(label);
    await ctx.settle();
    assert.equal(await palette.$eval("#results [aria-selected=true] .label", node => node.textContent), label);
    return label;
  }

  async function replaceQuery(page, text) {
    await page.$eval("#search", input => input.select());
    await page.keyboard.press("Backspace");
    if (text) await page.keyboard.type(text);
    await ctx.settle(100);
  }

  // Confirming closes the window that holds the page, which can reject the input call that triggered it.
  async function confirmWithKeyboard(page, label) {
    assert.match(await ctx.focused(page), /^button/, "focus starts on Cancel");
    const [next] = await ctx.tab(page);
    assert.equal(next, `button#park-confirm "${label}"`);
    await page.keyboard.press("Enter").catch(() => {});
    await ctx.settle(1500);
  }

  // 1. The only open window has no name.
  await ctx.openTab(ctx.pageUrl("Alpha page"));
  await ctx.openTab(ctx.pageUrl("Beta page"));
  let palette = await openPalette();
  await ctx.call(palette, "context.import", {
    name: "Docs",
    tabs: [
      {
        id: "1",
        parentId: null,
        title: "Docs home",
        url: ctx.pageUrl("Docs home"),
        active: true,
        pinned: false,
        folded: false,
        containerId: null,
      },
    ],
  });
  palette = await openPalette();
  const firstWindow = await currentWindow(palette);
  const parkLabel = await highlightParkCommand(palette);
  await ctx.shot(palette, "unnamed-command");
  await palette.keyboard.press("Enter");
  await ctx.settle();
  assert.match(await ctx.focused(palette), /^input#search/);
  assert.equal(await ctx.text(palette, "#crumb-title"), parkLabel);
  await ctx.shot(palette, "unnamed-name-step");

  await palette.keyboard.press("Enter");
  assert.equal(await status(palette), await message(palette, "paletteEnterName"));
  await replaceQuery(palette, "docs");
  await palette.keyboard.press("Enter");
  assert.equal(await status(palette), await message(palette, "paletteNameInUse", ["docs"]));
  assert.equal(await dialogOpen(palette), false);
  await ctx.shot(palette, "unnamed-duplicate-name");
  await replaceQuery(palette, `${LONG_NAME}y`);
  await palette.keyboard.press("Enter");
  assert.equal(await status(palette), await message(palette, "paletteNameTooLong"));
  assert.equal(await dialogOpen(palette), false);
  assert.match(await ctx.focused(palette), /^input#search/);

  await replaceQuery(palette, LONG_NAME);
  await palette.$eval("#search", input =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", {key: "Enter", isComposing: true, bubbles: true, cancelable: true}),
    ),
  );
  assert.equal(await dialogOpen(palette), false, "Enter that ends an IME composition does nothing");
  await palette.keyboard.press("Enter");
  await ctx.settle();
  assert.equal(await dialogOpen(palette), true);
  await ctx.shot(palette, "confirm-long-name");
  const fits = await palette.$eval("#park-dialog", dialog => dialog.scrollWidth <= dialog.clientWidth);
  ctx.log("long name fits the dialog", fits);
  assert.ok(fits, "a long name wraps inside the dialog");

  await palette.keyboard.press("Escape");
  await ctx.settle();
  assert.equal(await dialogOpen(palette), false);
  assert.match(await ctx.focused(palette), /^input#search/, "cancelling returns to the name");
  assert.equal(await palette.$eval("#search", input => input.value), LONG_NAME);
  await palette.keyboard.press("Escape");
  await ctx.settle();
  assert.equal(await palette.$eval("#search", input => input.value), parkLabel, "Esc returns to the command");
  assert.match(await ctx.focused(palette), /^input#search/);
  assert.deepEqual(
    (await list(palette)).map(context => context.name),
    ["Docs"],
    "cancelling names nothing",
  );
  assert.deepEqual(await windowIds(palette), [firstWindow], "cancelling parks nothing");

  await palette.keyboard.press("Enter");
  await palette.keyboard.type("Errands");
  await ctx.settle();
  await ctx.colorScheme(palette, "light");
  await ctx.shot(palette, "name-step-light");
  await palette.keyboard.press("Enter");
  await ctx.settle();
  assert.equal(await ctx.text(palette, "#park-title"), await message(palette, "paletteParkTitle", ["Errands"]));
  await ctx.shot(palette, "confirm-light");
  await confirmWithKeyboard(palette, parkLabel);

  palette = await openPalette();
  const secondWindow = await currentWindow(palette);
  assert.notEqual(secondWindow, firstWindow);
  assert.deepEqual(await windowIds(palette), [secondWindow], "parking the last window leaves one blank window");
  const errands = await named(palette, "Errands");
  assert.equal(errands.windowId, null);
  const titles = (await ctx.call(palette, "palette.tabs", {windowId: secondWindow, all: true}))
    .filter(tab => tab.contextId === errands.id)
    .map(tab => tab.title);
  ctx.log("parked tabs", titles);
  assert.ok(titles.includes("Alpha page") && titles.includes("Beta page"));

  // 2. A named window, with another window open.
  await ctx.call(palette, "context.bind", {windowId: secondWindow, name: "Work"});
  palette = await openPalette();
  await highlightParkCommand(palette);
  await ctx.shot(palette, "named-command");
  await palette.keyboard.press("Enter");
  await ctx.settle();
  assert.equal(await ctx.text(palette, "#park-title"), await message(palette, "paletteParkTitle", ["Work"]));
  await ctx.shot(palette, "named-confirm");
  await palette.keyboard.press("Enter");
  await ctx.settle();
  assert.equal(await dialogOpen(palette), false, "Enter on the focused Cancel button cancels");
  assert.match(await ctx.focused(palette), /^input#search/);
  assert.equal((await named(palette, "Work")).windowId, secondWindow);

  // 3. Park & switch, from the saved context's row.
  await replaceQuery(palette, "");
  await palette.keyboard.press("Backspace");
  await palette.keyboard.type("@Errands");
  await ctx.settle();
  const switchLabel = await message(palette, "paletteParkAndSwitch");
  const switchButton = await palette.$$eval("#preview .actions button", buttons =>
    buttons.map(button => ({text: button.innerText, title: button.title})),
  );
  ctx.log("saved context buttons", switchButton);
  const parkAndSwitch = switchButton.find(button => button.text.includes(switchLabel));
  assert.equal(parkAndSwitch?.title, await message(palette, "paletteParkAndSwitchDetail", ["Work"]));
  await ctx.shot(palette, "park-and-switch");
  await palette.keyboard.press("ArrowRight");
  await palette.keyboard.type(switchLabel);
  await ctx.settle();
  await ctx.shot(palette, "park-and-switch-action");
  await palette.keyboard.press("Enter").catch(() => {});
  await ctx.settle(2000);

  // 4. The sidebar button.
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  await sidebar.waitForSelector("#tree [role=treeitem]");
  await sidebar.waitForFunction(() => document.querySelector("#context-name").textContent === "Errands");
  assert.equal((await named(sidebar, "Work")).windowId, null);
  const button = await sidebar.$eval("#park", node => ({name: node.getAttribute("aria-label"), title: node.title}));
  ctx.log("sidebar button", button);
  assert.deepEqual(button, {name: parkLabel, title: await message(sidebar, "parkContextTooltip")});
  await ctx.shot(sidebar, "sidebar");
  const spare = await sidebar.evaluate(
    async url => (await browser.windows.create({url, focused: false})).id,
    ctx.pageUrl("Spare"),
  );
  await ctx.settle(800);
  await ctx.refocus(sidebar);

  // The sidebar asks in the palette's dialog, with the same words (#112).
  await sidebar.click("#park");
  await ctx.settle(800);
  assert.equal(await dialogOpen(sidebar), true);
  assert.equal(await ctx.text(sidebar, "#park-title"), await message(sidebar, "paletteParkTitle", ["Errands"]));
  assert.equal(await ctx.text(sidebar, "#park-description"), await message(sidebar, "paletteParkDescription"));
  await ctx.shot(sidebar, "sidebar-confirm");
  await sidebar.keyboard.press("Escape");
  await ctx.settle();
  assert.equal(await dialogOpen(sidebar), false);
  assert.match(await ctx.focused(sidebar), /^button#park/, "cancelling returns to the park button");
  assert.notEqual((await named(sidebar, "Errands")).windowId, null, "cancelling parks nothing");
  await sidebar.click("#park");
  await ctx.settle(800);
  await sidebar.click("#park-confirm").catch(() => {});
  await ctx.settle(1500);

  const last = await ctx.openExtensionPage("options.html");
  assert.equal((await named(last, "Errands")).windowId, null);
  assert.deepEqual(await windowIds(last), [spare], "no blank window when another one is open");
  assert.deepEqual(ctx.consoleErrors, []);
}
