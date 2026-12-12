// Parking without the question (#74), a repeated Shift+Delete after parking (#83), and a page that answers
// "Stay on page" while its window is parked (#86). Works with --locale pl too.
export default async function parkWithoutAsking(ctx) {
  const {assert, log} = ctx;
  const message = (page, key, subs = []) => page.evaluate((k, s) => browser.i18n.getMessage(k, s), key, subs);
  const list = page => ctx.call(page, "context.list");
  const named = async (page, name) => (await list(page)).find(context => context.name === name);
  const windowIds = page => page.evaluate(async () => (await browser.windows.getAll()).map(win => win.id));
  const dialogOpen = page => page.$eval("#park-dialog", dialog => dialog.open);
  const askStored = page =>
    page.evaluate(async () => (await browser.storage.local.get("askBeforeParking.v1"))["askBeforeParking.v1"]);

  async function openPalette() {
    const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
    const loading = await message(palette, "loading");
    await palette.waitForFunction(text => document.querySelector("#status").textContent !== text, {}, loading);
    return palette;
  }

  async function shiftDelete(page) {
    await page.keyboard.down("Shift");
    await page.keyboard.press("Delete");
    await page.keyboard.up("Shift");
  }

  // A named context in its own window. With `draft`, its page asks before closing once text is typed.
  // Focus returns to `page`'s window, so the next extension page opens there and not in the new window.
  async function contextWindow(page, name, {draft = null} = {}) {
    const url = ctx.pageUrl(`${name} page`);
    const windowId = await page.evaluate(async u => (await browser.windows.create({url: u, focused: false})).id, url);
    await ctx.settle(1200);
    await ctx.call(page, "context.bind", {windowId, name});
    if (!draft) {
      await ctx.refocus(page);
      return {windowId};
    }
    const tab = (await ctx.browser.pages()).find(candidate => candidate.url() === url);
    const prompts = [];
    tab.on("dialog", dialog => {
      prompts.push(dialog.type());
      if (draft === "stay") void dialog.dismiss();
      else if (draft === "late leave") setTimeout(() => void dialog.accept(), 8000);
      else void dialog.accept();
    });
    await tab.evaluate(() => {
      const area = document.createElement("textarea");
      area.id = "draft";
      document.body.append(area);
      window.addEventListener("beforeunload", event => {
        if (area.value) event.preventDefault();
      });
    });
    await tab.click("#draft");
    await tab.keyboard.type("Unsaved reply");
    await ctx.refocus(page);
    return {windowId, tab, prompts};
  }

  // 1. Settings: asks by default; the checkbox turns it off with the keyboard.
  const settings = await ctx.openExtensionPage("options.html", {width: 1000, height: 900});
  await settings.waitForSelector("#ask-before-parking:not([disabled])");
  assert.equal(await settings.$eval("#ask-before-parking", input => input.checked), true, "asks by default");
  assert.equal(
    await ctx.text(settings, "#ask-before-parking-description"),
    await message(settings, "optionsAskBeforeParkingDescription"),
  );
  await settings.$eval("#parking-heading", heading => heading.scrollIntoView({block: "center"}));
  await ctx.shot(settings, "settings-asks");
  await settings.focus("#follow-moved-tabs");
  log("tab from follow moves", await ctx.tab(settings));
  assert.match(await ctx.focused(settings), /#ask-before-parking/);
  await settings.keyboard.press("Space");
  await settings.waitForFunction(() => !document.querySelector("#ask-before-parking").checked);
  assert.equal(await askStored(settings), false);
  assert.match(await ctx.focused(settings), /#ask-before-parking/);
  await ctx.shot(settings, "settings-off");
  await ctx.colorScheme(settings, "light");
  await ctx.shot(settings, "settings-off-light");

  // 2. Palette: Shift+Delete parks at once; a second press does not offer to delete it (#83).
  let palette = await openPalette();
  await contextWindow(palette, "Alpha");
  palette = await openPalette();
  await palette.keyboard.type("alpha");
  await ctx.settle();
  await shiftDelete(palette);
  await ctx.settle(1500);
  assert.equal(await dialogOpen(palette), false, "parking does not ask");
  assert.equal((await named(palette, "Alpha")).windowId, null, "Alpha is parked");
  assert.equal(await ctx.text(palette, "#status"), await message(palette, "contextParked", ["Alpha"]));
  assert.match(await ctx.focused(palette), /^input#search/);
  await shiftDelete(palette);
  await ctx.settle();
  const secondPress = await dialogOpen(palette);
  log("dialog after a second Shift+Delete", secondPress);
  assert.equal(secondPress, false, "a second Shift+Delete does not offer to delete the parked context");
  assert.equal((await named(palette, "Alpha")).windowId, null);
  await ctx.shot(palette, "palette-parked-without-asking");

  // 3. The park command parks the named current window at once too.
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
  const bravo = await contextWindow(sidebar, "Bravo");
  await sidebar.evaluate(id => browser.windows.update(id, {focused: true}), bravo.windowId);
  await ctx.settle(300);
  const commandPalette = await openPalette();
  const paletteWindow = await commandPalette.evaluate(async () => (await browser.windows.getCurrent()).id);
  assert.equal(paletteWindow, bravo.windowId, "the palette opened in Bravo");
  await commandPalette.keyboard.type(">");
  await commandPalette.keyboard.type(await message(commandPalette, "parkContext"));
  await ctx.settle();
  await commandPalette.keyboard.press("Enter").catch(() => {});
  await ctx.settle(1500);
  assert.equal((await named(sidebar, "Bravo")).windowId, null, "the park command parks without asking");
  assert.equal((await windowIds(sidebar)).includes(bravo.windowId), false);

  // 4. A page that warns before closing still asks; Stay keeps it and the extension keeps answering (#86).
  await ctx.refocus(palette);
  const drafts = await contextWindow(palette, "Drafts", {draft: "stay"});
  palette = await openPalette();
  await palette.keyboard.type("drafts");
  await ctx.settle();
  await shiftDelete(palette);
  await palette.waitForFunction(
    text => document.querySelector("#status").textContent === text,
    {timeout: 15000},
    await message(palette, "error_windowNotClosed"),
  );
  log("prompts in the draft page", drafts.prompts);
  assert.deepEqual(drafts.prompts, ["beforeunload"], "Firefox asked before closing the page");
  assert.ok((await windowIds(palette)).includes(drafts.windowId), "the window stayed open");
  assert.equal(await drafts.tab.$eval("#draft", area => area.value), "Unsaved reply", "the draft is kept");
  const kept = await named(palette, "Drafts");
  assert.equal(kept.windowId, drafts.windowId, "later requests are answered, and the context is still open");
  assert.equal(kept.tabs, 1, "its tabs were saved");
  assert.match(await ctx.focused(palette), /^input#search/);
  await ctx.shot(palette, "palette-stay-on-page");

  // 5. Answering Leave parks it.
  const leave = await contextWindow(palette, "Letters", {draft: "leave"});
  palette = await openPalette();
  await palette.keyboard.type("letters");
  await ctx.settle();
  await shiftDelete(palette);
  await ctx.settle(2000);
  assert.deepEqual(leave.prompts, ["beforeunload"]);
  assert.equal((await named(palette, "Letters")).windowId, null, "Leave parks the context");

  // 5b. Answering Leave after the wait: the palette says the window is still open, then shows it parked.
  const late = await contextWindow(palette, "Ledger", {draft: "late leave"});
  palette = await openPalette();
  await palette.keyboard.type("ledger");
  await ctx.settle();
  await shiftDelete(palette);
  await palette.waitForFunction(
    text => document.querySelector("#status").textContent === text,
    {timeout: 15000},
    await message(palette, "error_windowNotClosed"),
  );
  assert.ok((await windowIds(palette)).includes(late.windowId), "the prompt is still open");
  await ctx.shot(palette, "palette-prompt-still-open");
  await palette.waitForFunction(
    text => document.querySelector("#status").textContent === text,
    {timeout: 15000},
    await message(palette, "contextParked", ["Ledger"]),
  );
  assert.equal((await named(palette, "Ledger")).windowId, null, "the late Leave parks the context");
  const row = await palette.$eval("#results [aria-selected=true]", node => node.innerText);
  log("row after the late Leave", row);
  assert.ok(row.includes(await palette.evaluate(() => window.tp("paletteSavedTabs", 1))), "the row shows it saved");
  await shiftDelete(palette);
  await ctx.settle();
  assert.equal(await dialogOpen(palette), false, "Shift+Delete does nothing right after the late Leave");
  assert.doesNotMatch(await ctx.text(palette, "#status"), new RegExp(await message(palette, "error_windowNotFound")));
  await ctx.shot(palette, "palette-parked-after-late-leave");

  // 6. The sidebar button parks without asking. This parks the first window, with Settings in it.
  await ctx.refocus(sidebar);
  const spare = await sidebar.evaluate(
    async url => (await browser.windows.create({url, focused: false})).id,
    ctx.pageUrl("Spare"),
  );
  await ctx.settle(800);
  await ctx.refocus(sidebar);
  await ctx.call(sidebar, "context.bind", {
    windowId: await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id),
    name: "Sidebar work",
  });
  await sidebar.waitForFunction(() => document.querySelector("#context-name").textContent === "Sidebar work");
  await sidebar.evaluate(() => {
    window.questions = [];
    window.confirm = question => {
      window.questions.push(question);
      return false;
    };
  });
  await ctx.shot(sidebar, "sidebar-before-park");
  await sidebar.click("#park").catch(() => {});
  await ctx.settle(1500);
  const after = await ctx.openExtensionPage("options.html");
  assert.equal((await named(after, "Sidebar work")).windowId, null, "the sidebar parks without asking");
  assert.deepEqual(
    await windowIds(after),
    [drafts.windowId, spare].sort((a, b) => a - b),
  );

  // 7. The palette command turns the question back on; Shift+Delete then asks.
  await ctx.refocus(after);
  palette = await openPalette();
  await palette.keyboard.type(">");
  await palette.keyboard.type(await message(palette, "commandAskBeforeParking"));
  await ctx.settle();
  assert.equal(
    await palette.$eval("#results [aria-selected=true] .label", node => node.textContent),
    await message(palette, "commandAskBeforeParking"),
  );
  await ctx.shot(palette, "palette-ask-command");
  await palette.keyboard.press("Enter");
  await ctx.settle();
  assert.equal(await askStored(after), true);
  await ctx.refocus(after);
  assert.equal(await after.$eval("#ask-before-parking", input => input.checked), true, "Settings follows");

  palette = await openPalette();
  await palette.keyboard.type("drafts");
  await ctx.settle();
  await shiftDelete(palette);
  await ctx.settle();
  assert.equal(await dialogOpen(palette), true, "parking asks again");
  assert.match(await ctx.focused(palette), /^button/, "focus starts on Cancel");
  await ctx.shot(palette, "palette-asks-again");
  await palette.keyboard.press("Escape");
  await ctx.settle();
  assert.equal(await dialogOpen(palette), false);
  assert.match(await ctx.focused(palette), /^input#search/);
  assert.equal((await named(palette, "Drafts")).windowId, drafts.windowId);

  assert.deepEqual(ctx.consoleErrors, []);
}
