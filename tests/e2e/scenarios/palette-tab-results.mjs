// Palette tab results name unnamed windows in the UI language (#127), show the sidebar's speaker with the same
// accessible text (#100), and say how many tabs closed after Shift+Delete, Close branch, or Close tab, pointing to
// Undo close branch after a branch (#126). Works with --locale pl. Screenshots are at the popup's size, dark and light.

export default async function paletteTabResults(ctx) {
  const {assert, log} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const label = (key, ...subs) => sidebar.evaluate(`t(${JSON.stringify(key)}, ${JSON.stringify(subs)})`);
  const plural = (key, count) => sidebar.evaluate(`tp(${JSON.stringify(key)}, ${count})`);
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await check()) return;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const native = id => sidebar.evaluate(win => browser.tabs.query({windowId: win}), id);
  const tree = () => ctx.call(sidebar, "tree.get", {windowId, appearance: true});

  const opened = {};
  for (const title of ["Root page", "Child page", "Grandchild page", "Branch page", "Leaf page", "Lone page"]) {
    opened[title] = await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl(title), active: false});
  }
  const id = title => opened[title].id;
  await ctx.call(sidebar, "tab.reparent", {windowId, tabId: id("Child page"), parentId: id("Root page")});
  await ctx.call(sidebar, "tab.reparent", {windowId, tabId: id("Grandchild page"), parentId: id("Child page")});
  await ctx.call(sidebar, "tab.reparent", {windowId, tabId: id("Leaf page"), parentId: id("Branch page")});
  await ctx.call(sidebar, "tab.fold", {windowId, tabId: id("Root page"), folded: true});

  // A tab that plays sound and one that is muted.
  const radio = await ctx.openTab(ctx.pageUrl("Radio"));
  await radio.evaluate(() => {
    document.addEventListener("click", () => {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      gain.gain.value = 0.001;
      tone.connect(gain).connect(audio.destination);
      tone.start();
    });
  });
  await radio.click("h1");
  const quiet = await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl("Quiet radio"), active: false});
  await ctx.call(sidebar, "tab.mute", {windowId, tabIds: [quiet.id], muted: true});
  await ctx.refocus(sidebar);
  await until("Firefox reports sound", async () =>
    (await tree()).some(tab => tab.url.includes("/radio") && tab.audible),
  );
  const otherWindow = await sidebar.evaluate(
    async url => (await browser.windows.create({url, focused: false})).id,
    ctx.pageUrl("Loose page"),
  );
  await until("pages loaded", async () => {
    const titles = [...(await native(windowId)), ...(await native(otherWindow))]
      .filter(tab => tab.status === "complete")
      .map(tab => tab.title);
    return [...Object.keys(opened), "Loose page", "Quiet radio"].every(title => titles.includes(title));
  });

  const openPalette = async () => {
    await ctx.refocus(sidebar);
    const page = await ctx.openExtensionPage("contexts.html", {width: 780, height: 580});
    await page.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
    await page.evaluate(() => {
      window.closeCalls = 0;
      window.close = () => {
        window.closeCalls++;
      };
    });
    return page;
  };
  const search = async (page, query) => {
    await page.$eval("#search", input => {
      input.value = "";
      input.dispatchEvent(new Event("input"));
    });
    await page.type("#search", query);
    await ctx.settle(200);
  };
  const results = page =>
    page.$$eval("#results [role=option]", rows =>
      rows.map(row => ({
        label: row.querySelector(".label").textContent,
        meta: row.querySelector(".meta").textContent,
        speaker: row.querySelector(".audio-icon")?.dataset.muted ?? null,
        description: row.getAttribute("aria-description"),
      })),
    );
  const row = async (page, title) => (await results(page)).find(result => result.label === title);

  // #127: window names in the UI language.
  const current = await label("paletteCurrentWindow");
  const unnamed = await label("sidebarUnnamedWindow");
  let palette = await openPalette();
  await search(palette, "#page");
  log("window names", await results(palette));
  assert.equal((await row(palette, "Lone page")).meta, current);
  assert.equal((await row(palette, "Loose page")).meta, unnamed);
  await search(palette, "#child page");
  const preview = await ctx.text(palette, "#preview");
  log("preview", preview);
  assert.ok(preview.includes(`${current} · `), preview);
  if (current !== "Current window") assert.ok(!preview.includes("Current window"), "no English window name");
  await ctx.shot(palette, "window-names-preview");
  await search(palette, `#${unnamed.toLowerCase()}`);
  assert.deepEqual(
    (await results(palette)).map(result => result.label),
    ["Loose page"],
  );
  await ctx.shot(palette, "unnamed-window-search");

  // #100: speaker and accessible text, as on sidebar rows.
  const playing = await label("sidebarPlayingAudio");
  const muted = await label("sidebarMutedAudio");
  await search(palette, "#radio");
  const radios = await results(palette);
  log("sound rows", radios);
  assert.deepEqual(
    radios.map(({label: title, speaker, description}) => [title, speaker, description]),
    [
      ["Radio", "false", playing],
      ["Quiet radio", "true", muted],
    ],
  );
  const sizes = await palette.$$eval("#results .audio-icon", icons =>
    icons.map(icon => {
      const box = icon.getBoundingClientRect();
      const option = icon.closest(".option").getBoundingClientRect();
      const meta = icon.closest(".option").querySelector(".meta").getBoundingClientRect();
      return {
        width: box.width,
        inRow: box.top >= option.top && box.bottom <= option.bottom,
        beforeMeta: box.right <= meta.left,
      };
    }),
  );
  log("speaker boxes", sizes);
  assert.ok(sizes.every(size => size.width === 14 && size.inRow && size.beforeMeta));
  const sidebarDescription = await sidebar.$eval(
    `#tree [data-tab-id="${(await tree()).find(tab => tab.url.includes("/radio")).id}"]`,
    item => item.getAttribute("aria-description"),
  );
  log("sidebar row description", sidebarDescription);
  assert.ok(sidebarDescription.split(". ").includes(playing), "the sidebar row says the same");
  await ctx.shot(palette, "sound-rows-dark");
  await ctx.colorScheme(palette, "light");
  await ctx.shot(palette, "sound-rows-light");
  await search(palette, "#page");
  assert.equal((await row(palette, "Lone page")).speaker, null, "a quiet tab has no speaker");
  assert.equal((await row(palette, "Lone page")).description, null);
  await palette.close();

  // #126: Shift+Delete on a folded parent.
  const hint = await label("paletteClosedBranchUndoHint", await label("commandUndo"));
  const status = page => ctx.text(page, "#status");
  const titles = async () => (await native(windowId)).map(tab => tab.title);
  palette = await openPalette();
  await search(palette, "#root page");
  assert.equal((await results(palette))[0].label, "Root page");
  await palette.keyboard.down("Shift");
  await palette.keyboard.press("Delete");
  await palette.keyboard.up("Shift");
  await until("branch closed", async () => !(await titles()).includes("Grandchild page"));
  await until("message", async () => (await status(palette)) !== "");
  assert.equal(await status(palette), `${await plural("sidebarClosedTabs", 3)} ${hint}`);
  assert.equal(await palette.evaluate(() => window.closeCalls), 0);
  assert.match(await ctx.focused(palette), /^input#search/);
  assert.ok(!(await titles()).some(title => ["Root page", "Child page"].includes(title)));
  await ctx.shot(palette, "closed-folded-branch");
  await search(palette, ">");
  await palette.keyboard.type((await label("commandUndo")).slice(0, 6));
  await ctx.settle(200);
  assert.equal(
    (await ctx.text(palette, "#results [aria-selected=true] .label")).trim(),
    await label("commandUndo"),
    "the command it points to is listed",
  );
  await ctx.shot(palette, "undo-command-listed");
  await palette.keyboard.press("Enter");
  await until("branch back", async () => (await titles()).includes("Grandchild page"));
  await palette.close();

  // Keyboard: → on an expanded parent, Close branch, Enter.
  palette = await openPalette();
  await search(palette, "#branch page");
  await palette.keyboard.press("ArrowRight");
  await palette.waitForFunction(() => document.body.dataset.step === "actions");
  await palette.keyboard.type(await label("menuCloseBranch"));
  await ctx.settle(200);
  assert.equal(
    (await ctx.text(palette, "#results [aria-selected=true] .label")).trim(),
    await label("menuCloseBranch"),
  );
  await palette.keyboard.press("Enter");
  await until("Close branch", async () => !(await titles()).includes("Leaf page"));
  await until("message", async () => (await status(palette)) !== "");
  assert.equal(await status(palette), `${await plural("sidebarClosedTabs", 2)} ${hint}`);
  assert.equal(await palette.evaluate(() => window.closeCalls), 0, "Close branch keeps the palette open");
  assert.equal(await palette.evaluate(() => document.body.dataset.step ?? ""), "", "back on the results");
  assert.match(await ctx.focused(palette), /^input#search/);
  assert.equal(await palette.$eval("#search", input => input.value), "branch page", "the query is kept");
  await ctx.shot(palette, "closed-branch-from-actions");

  // Close tab on a single tab: a count without the pointer.
  await search(palette, "#lone page");
  await palette.keyboard.press("ArrowRight");
  await palette.waitForFunction(() => document.body.dataset.step === "actions");
  await palette.keyboard.type(await label("menuCloseTab"));
  await ctx.settle(200);
  assert.equal((await ctx.text(palette, "#results [aria-selected=true] .label")).trim(), await label("menuCloseTab"));
  await palette.keyboard.press("Enter");
  await until("Close tab", async () => !(await titles()).includes("Lone page"));
  await until("message", async () => (await status(palette)) !== "");
  assert.equal(await status(palette), await plural("sidebarClosedTabs", 1));
  assert.match(await ctx.focused(palette), /^input#search/);
  await ctx.colorScheme(palette, "light");
  await ctx.shot(palette, "closed-one-tab-light");

  assert.deepEqual(ctx.consoleErrors, []);
}
