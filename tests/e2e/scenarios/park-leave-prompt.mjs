// Parking messages and questions (#111, #112, #98): the sidebar's park button in an unnamed window asks for a name and
// confirms in the extension's dialog; parking from the real toolbar palette closes it before the page's leave prompt;
// a park that leaves its window open says so in that window's sidebar and once in its palette; Park & switch brings
// that window back to the front. Works with --locale pl too.
export default async function parkLeavePrompt(ctx) {
  const {assert, log} = ctx;
  const message = (page, key, subs = []) => page.evaluate((k, s) => browser.i18n.getMessage(k, s), key, subs);
  const list = page => ctx.call(page, "context.list");
  const named = async (page, name) => (await list(page)).find(context => context.name === name);
  const windowIds = page => page.evaluate(async () => (await browser.windows.getAll()).map(win => win.id));
  const currentWindow = page => page.evaluate(async () => (await browser.windows.getCurrent()).id);
  const dialogOpen = page => page.$eval("#park-dialog", dialog => dialog.open);
  // The palette shows the notice as one paragraph; the sidebar puts the hint on a line of its own.
  const stillOpen = async (page, name, separator = " ") =>
    [await message(page, "windowStillOpen", [name]), await message(page, "windowStillOpenHint")].join(separator);

  // The status box against each footer chip (shown in the All and Tabs scopes): they must not overlap.
  const overlaps = () => {
    const box = element => element.getBoundingClientRect();
    const status = box(document.querySelector("#status"));
    const chips = [...document.querySelectorAll("#search-sources .chip")]
      .map(chip => box(chip))
      .filter(chip => chip.width);
    const hit = chip =>
      status.left < chip.right && chip.left < status.right && status.top < chip.bottom && chip.top < status.bottom;
    return {chips: chips.length, overlap: chips.some(hit)};
  };

  // 1. Sidebar, unnamed window: the park button asks for a name first, then confirms in the extension's dialog (#112).
  const control = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  const first = await currentWindow(control);
  const errandsUrl = ctx.pageUrl("Errand list");
  const errandsWindow = await control.evaluate(
    async url => (await browser.windows.create({url, focused: true})).id,
    errandsUrl,
  );
  await ctx.settle(1000);
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  assert.equal(await currentWindow(sidebar), errandsWindow, "this sidebar belongs to the unnamed window");
  await sidebar.waitForSelector("#tree [role=treeitem]");
  const parkLabel = await message(sidebar, "parkContext");
  assert.equal(await sidebar.$eval("#park", button => button.disabled), false, "the park button is available");
  await ctx.shot(sidebar, "sidebar-unnamed");
  await sidebar.click("#park");
  await ctx.settle();
  assert.match(await ctx.focused(sidebar), /^input#name/);
  assert.equal(await sidebar.$eval("#save", button => button.getAttribute("aria-label")), parkLabel);
  assert.equal(await ctx.text(sidebar, "#status"), await message(sidebar, "paletteParkUnnamedPreview"));
  await ctx.shot(sidebar, "sidebar-unnamed-name-step");
  const nameRow = await sidebar.$$eval("#name-form > *", nodes => nodes.map(node => node.id));
  log("name step controls", nameRow);
  assert.equal(nameRow.at(-1), "save", "Park context sits where the Park button was");
  await sidebar.keyboard.press("Escape");
  await ctx.settle();
  assert.match(await ctx.focused(sidebar), /^button#park/, "Esc returns to the Park button");
  await sidebar.keyboard.press("Enter");
  await ctx.settle();
  assert.match(await ctx.focused(sidebar), /^input#name/, "Enter on Park opens the name step again");

  await sidebar.keyboard.type("Errands");
  await sidebar.$eval("#name", input =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", {key: "Enter", isComposing: true, bubbles: true, cancelable: true}),
    ),
  );
  await ctx.settle();
  assert.equal(await dialogOpen(sidebar), false, "Enter that ends an IME composition does nothing");
  await sidebar.keyboard.press("Enter");
  await ctx.settle();
  assert.equal(await dialogOpen(sidebar), true, "the extension's dialog asks, not a native confirm()");
  assert.equal(await ctx.text(sidebar, "#park-title"), await message(sidebar, "paletteParkTitle", ["Errands"]));
  assert.equal(await ctx.text(sidebar, "#park-description"), await message(sidebar, "paletteParkDescription"));
  const cancelLabel = await message(sidebar, "cancel");
  assert.equal(await ctx.focused(sidebar), `button "${cancelLabel}"`, "focus starts on Cancel");
  const trail = await ctx.tab(sidebar, {times: 3});
  log("Tab in the park dialog", trail);
  assert.deepEqual(trail, [
    `button#park-confirm "${parkLabel}"`,
    `button "${cancelLabel}"`,
    `button#park-confirm "${parkLabel}"`,
  ]);
  await ctx.shot(sidebar, "sidebar-park-dialog");
  await ctx.colorScheme(sidebar, "light");
  await ctx.shot(sidebar, "sidebar-park-dialog-light");
  await ctx.colorScheme(sidebar, "dark");
  await sidebar.keyboard.press("Escape");
  await ctx.settle();
  assert.equal(await dialogOpen(sidebar), false);
  assert.match(await ctx.focused(sidebar), /^input#name/, "cancelling returns to the name");
  assert.equal(await sidebar.$eval("#name", input => input.value), "Errands");
  assert.equal((await named(control, "Errands")) ?? null, null, "cancelling names and parks nothing");

  await sidebar.keyboard.press("Enter");
  await ctx.settle();
  await ctx.tab(sidebar);
  assert.equal(await ctx.focused(sidebar), `button#park-confirm "${parkLabel}"`);
  await sidebar.keyboard.press("Enter").catch(() => {});
  await ctx.settle(1500);
  const errands = await named(control, "Errands");
  assert.equal(errands?.windowId, null, "the unnamed window parks under the new name");
  assert.equal((await windowIds(control)).includes(errandsWindow), false);

  // 2. The first window holds a page that warns before closing.
  await ctx.refocus(control);
  const draftUrl = ctx.pageUrl("Draft reply");
  const draft = await ctx.openTab(draftUrl);
  await draft.evaluate(() => {
    const area = document.createElement("textarea");
    area.id = "draft";
    document.body.append(area);
    window.addEventListener("beforeunload", event => {
      if (area.value) event.preventDefault();
    });
  });
  await draft.click("#draft");
  await draft.keyboard.type("Unsaved reply");
  await ctx.call(control, "context.bind", {windowId: first, name: "Drafts"});
  const prompts = [];
  const popupCount = () => control.evaluate(() => browser.extension.getViews({type: "popup"}).length);
  draft.on("dialog", async dialog => {
    // Read whether the palette is still on screen while Firefox asks, then answer Stay on page.
    prompts.push({type: dialog.type(), palettesOpen: await popupCount()});
    await dialog.dismiss().catch(() => {});
  });

  // The toolbar button opens the palette on Contexts; the sidebar's Commands button opens it on All.
  async function openRealPalette({fromSidebar = false} = {}) {
    await ctx.refocus(control);
    if (fromSidebar) await control.click("#open-commands");
    else await control.evaluate(id => browser.browserAction.openPopup({windowId: id}), first);
    const loading = await message(control, "loading");
    await control.waitForFunction(
      text => {
        const [popup] = browser.extension.getViews({type: "popup"});
        const status = popup?.document.querySelector("#status");
        return status && status.textContent !== text && popup.document.querySelector("#results [role=option]");
      },
      {timeout: 10000},
      loading,
    );
    // The palette ignores keys pressed before its first results are on screen.
    await control.evaluate(() => {
      const [popup] = browser.extension.getViews({type: "popup"});
      return new Promise(done => popup.requestAnimationFrame(() => done()));
    });
  }
  const inPalette = (fn, ...args) =>
    control.evaluate(
      (source, values) => {
        const [popup] = browser.extension.getViews({type: "popup"});
        return new popup.Function("args", `return (${source})(...args)`)(values);
      },
      fn.toString(),
      args,
    );

  // 3. Park from the real toolbar palette: it closes, so Firefox's leave prompt is not covered (#111).
  await openRealPalette();
  assert.equal(await popupCount(), 1, "the real toolbar palette is open");
  await inPalette(() => {
    const search = document.querySelector("#search");
    search.value = "drafts";
    search.dispatchEvent(new Event("input"));
    search.dispatchEvent(
      new KeyboardEvent("keydown", {key: "Delete", shiftKey: true, bubbles: true, cancelable: true}),
    );
  });
  await ctx.settle();
  assert.equal(await inPalette(() => document.querySelector("#park-dialog").open), true, "the palette asks first");
  await inPalette(() => document.querySelector("#park-confirm").click());
  for (let i = 0; i < 50 && !prompts.length; i++) await ctx.settle(100);
  log("leave prompts after parking from the palette", prompts);
  assert.equal(prompts[0]?.type, "beforeunload", "Firefox asked before closing the page");
  assert.equal(prompts[0].palettesOpen, 0, "the palette was closed when Firefox asked");

  // 4. After Stay on page the window's sidebar says it is still open, quoting the name (#111).
  const notice = await stillOpen(control, "Drafts");
  const sidebarNotice = await stillOpen(control, "Drafts", "");
  await control.waitForFunction(
    text => document.querySelector("#status").textContent === text,
    {timeout: 15000},
    sidebarNotice,
  );
  assert.ok((await windowIds(control)).includes(first), "the window stayed open");
  assert.equal(await draft.$eval("#draft", area => area.value), "Unsaved reply", "the draft is kept");
  assert.equal((await named(control, "Drafts")).windowId, first);
  const sidebarStatus = await control.$eval("#status", status => ({
    name: status.querySelector(".status-name")?.textContent,
    clipped: status.scrollWidth > status.clientWidth,
  }));
  log("sidebar notice", sidebarStatus);
  assert.deepEqual(sidebarStatus, {name: "Drafts", clipped: false});
  await ctx.refocus(control);
  await ctx.shot(control, "sidebar-still-open");

  // 5. The palette says it once, the next time it opens in that window, in a row of its own above the chips.
  await openRealPalette({fromSidebar: true});
  const paletteNotice = await inPalette(() => document.querySelector("#status").textContent);
  assert.equal(paletteNotice, notice);
  const realOverlap = await inPalette(overlaps);
  log("real palette: visible chips and overlap", realOverlap);
  assert.deepEqual(realOverlap, {chips: 3, overlap: false});
  await inPalette(() => window.close());
  await ctx.settle(300);
  await openRealPalette();
  assert.equal(await inPalette(() => document.querySelector("#status").textContent), "", "only once");
  await inPalette(() => window.close());
  await ctx.settle(300);

  // 6. Park & switch from the real palette: the window that stayed open comes back to the front (#98).
  prompts.length = 0;
  await control.evaluate(() => {
    document.querySelector("#status").textContent = "";
  });
  await openRealPalette();
  await inPalette(() => {
    const search = document.querySelector("#search");
    search.value = "errands";
    search.dispatchEvent(new Event("input"));
  });
  await ctx.settle();
  await inPalette(() =>
    document
      .querySelector("#search")
      .dispatchEvent(
        new KeyboardEvent("keydown", {key: "Enter", metaKey: true, ctrlKey: true, bubbles: true, cancelable: true}),
      ),
  );
  for (let i = 0; i < 50 && !prompts.length; i++) await ctx.settle(100);
  log("leave prompts after Park & switch", prompts);
  assert.equal(prompts[0]?.type, "beforeunload");
  const opened = await named(control, "Errands");
  assert.notEqual(opened.windowId, null, "the target context opened");
  await control.waitForFunction(
    text => document.querySelector("#status").textContent === text,
    {timeout: 15000},
    sidebarNotice,
  );
  await ctx.settle(500);
  const focus = await control.evaluate(
    async ids =>
      Object.fromEntries(await Promise.all(ids.map(async id => [id, (await browser.windows.get(id)).focused]))),
    [first, opened.windowId],
  );
  log("focused windows after Park & switch", focus);
  assert.deepEqual(focus, {[first]: true, [opened.windowId]: false}, "the window with the prompt is in front");
  assert.equal((await named(control, "Drafts")).windowId, first);
  await ctx.refocus(control);
  await ctx.shot(control, "sidebar-still-open-after-switch");

  // 7. The palette in a tab of that window shows the notice once, clear of the chips. The palette is 780 by 580 px.
  for (const pass of ["notice", "none"]) {
    const palette = await ctx.openExtensionPage("contexts.html#all", {width: 780, height: 580});
    const loading = await message(palette, "loading");
    await palette.waitForFunction(text => document.querySelector("#status").textContent !== text, {}, loading);
    if (pass === "notice") {
      assert.equal(await ctx.text(palette, "#status"), notice);
      const overlap = await palette.evaluate(overlaps);
      log("palette tab: visible chips and overlap", overlap);
      assert.deepEqual(overlap, {chips: 3, overlap: false});
      await ctx.shot(palette, "palette-notice");
      await ctx.colorScheme(palette, "light");
      await ctx.shot(palette, "palette-notice-light");
    } else {
      assert.equal(await ctx.text(palette, "#status"), "", "shown once");
      await ctx.shot(palette, "palette-no-notice");
    }
    await palette.close();
  }

  assert.deepEqual(ctx.consoleErrors, []);
}
