// Notes in the palette look like those in the sidebar (#88): the details of a tab or context show the whole note, and
// preview trees show up to three lines of each tab's note under its title, except the note that the details show. Notes in a tree don't change the size of the
// preview, so the results stay where they are. Works with --locale pl, and with
// --pref browser.display.document_color_use=2 for forced colors.
const LONG =
  "Compare the three hosting quotes before Friday and write down which one includes backups, support hours, a migration plan, and a price that stays the same after the first year. "
    .repeat(3)
    .trim();
const LINES = Array.from({length: 6}, (_, line) => `Step ${line + 1}`).join("\n");
const HUGE = "word ".repeat(1999).trim();

export default async function paletteNotes(ctx) {
  const {assert, log} = ctx;
  const until = async (what, done) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await done()) return;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params = {}) => ctx.call(sidebar, method, {windowId, ...params});
  await call("context.bind", {name: "Hosting move"});
  const ids = {};
  const open = async (title, parent) => {
    ids[title] = (await call("tab.open", {url: ctx.pageUrl(title), active: false, parentId: ids[parent]})).id;
  };
  await open("Quotes");
  await open("Provider A", "Quotes");
  await open("Provider B", "Quotes");
  await open("Contract", "Quotes");
  await open("Checklist");
  await open("Backups", "Checklist");
  for (let index = 1; index <= 6; index++) await open(`Archive ${index}`, "Checklist");
  await until("titles", async () => (await call("tree.get")).filter(tab => ids[tab.title]).length === 12);

  const openPalette = async scope => {
    const page = await ctx.openExtensionPage(`contexts.html#${scope}`, {width: 780, height: 580});
    await ctx.paletteLoaded(page);
    return page;
  };
  const highlight = async (page, title) => {
    await page.$eval(
      "#search",
      (field, value) => {
        field.value = value;
        field.dispatchEvent(new Event("input"));
      },
      title,
    );
    // Other tabs can match too, for example by a digit of the test page's port.
    await until(title, async () => {
      const found = await page.evaluate(text => {
        const label = document.querySelector("#results [aria-selected=true] .label")?.textContent;
        const listed = [...document.querySelectorAll("#results .label")].some(node => node.textContent === text);
        return label === text ? "highlighted" : listed && "listed";
      }, title);
      if (found === "listed") await page.keyboard.press("ArrowDown");
      return found === "highlighted";
    });
  };
  const notes = {
    Quotes: "Decide by Friday",
    "Provider A": LONG,
    "Provider B": `${LINES}\n\n`,
    Checklist: "One\nTwo\nThree",
  };
  for (let index = 1; index <= 6; index++) notes[`Archive ${index}`] = HUGE;
  for (const [title, note] of Object.entries(notes)) await call("tab.note.set", {tabId: ids[title], note});

  // Where the highlighted result is at every step from the first result to the last and back, and the preview's height.
  const page = await openPalette("tabs");
  const count = await page.$$eval("#results .option", rows => rows.length);
  const walk = async () => {
    const steps = [];
    let slowest = 0;
    for (const key of ["ArrowDown", "ArrowUp"]) {
      for (let step = 0; step < count; step++) {
        const [place, time] = await page.evaluate(`(() => {
          const started = performance.now();
          renderPreview();
          const height = document.querySelector("#preview").offsetHeight;
          const time = performance.now() - started;
          const row = document.querySelector("#results [aria-selected=true]");
          const top = Math.round(row.getBoundingClientRect().top);
          return [[row.querySelector(".label").textContent, top, height].join(" "), time];
        })()`);
        steps.push(place);
        slowest = Math.max(slowest, time);
        await page.keyboard.press(key);
      }
    }
    return {steps, slowest};
  };
  await walk();
  const withNotes = await walk();
  await page.evaluate("var notesOf = new Map(tabs.map(tab => [tab, tab.note])); for (const tab of tabs) tab.note = ''");
  const without = await walk();
  await page.evaluate("for (const [tab, note] of notesOf) tab.note = note; renderPreview()");
  log("slowest preview in ms, without and with notes", [without.slowest, withNotes.slowest]);
  log("results and preview heights", withNotes.steps);
  assert.deepEqual(withNotes.steps, without.steps, "the results are in the same places with notes and without");

  // The look of the note in the sidebar, to compare with.
  await sidebar.evaluate(() => browser.storage.local.set({"sidebarAlwaysShowNotes.v1": true}));
  const sidebarNote = `#tree [data-tab-id="${ids["Provider A"]}"] > .row > .note-preview`;
  await until("the sidebar's note", () =>
    sidebar.$eval(sidebarNote, note => note.checkVisibility()).catch(() => false),
  );
  const look = selector => {
    const note = document.querySelector(selector);
    const {color, fontStyle, fontWeight, whiteSpace} = getComputedStyle(note);
    const icon = getComputedStyle(note, "::before");
    return {color, fontStyle, fontWeight, whiteSpace, icon: [icon.maskImage, icon.width, icon.backgroundColor]};
  };
  const inSidebar = await sidebar.evaluate(look, sidebarNote);

  const read = () =>
    page.evaluate(() => {
      const lines = text => {
        const range = document.createRange();
        range.selectNodeContents(text);
        const bottom = text.getBoundingClientRect().bottom;
        const tops = [...range.getClientRects()].map(rect => Math.round(rect.top)).sort((a, b) => a - b);
        return tops.filter((top, index) => top < bottom - 3 && (index === 0 || top > tops[index - 1] + 3)).length;
      };
      const tree = {};
      for (const row of document.querySelectorAll("#preview .tree-row")) {
        const note = row.querySelector(".note-text");
        const box = row.getBoundingClientRect();
        const title = row.querySelector(".tree-title").getBoundingClientRect();
        tree[row.querySelector(".tree-title").textContent] = note && {
          lines: lines(note),
          cut: note.scrollHeight > note.clientHeight + 1,
          inRow: note.getBoundingClientRect().bottom <= box.bottom && note.getBoundingClientRect().right <= box.right,
          indent: Math.round(note.getBoundingClientRect().left - title.left),
        };
      }
      const own = document.querySelector("#preview > .note-preview > .note-text");
      return {tree, own: own && {text: own.textContent, cut: own.scrollHeight > own.clientHeight + 1}};
    });
  await highlight(page, "Quotes");
  const quotes = await read();
  log("the tree of Quotes", quotes);
  assert.deepEqual(quotes, {
    own: {text: notes.Quotes, cut: false},
    tree: {
      Quotes: null,
      "Provider A": {lines: 3, cut: true, inRow: true, indent: 0},
      "Provider B": {lines: 3, cut: true, inRow: true, indent: 0},
      Contract: null,
    },
  });
  assert.deepEqual(await page.evaluate(look, "#preview .tree .note-preview.clamped"), inSidebar);
  assert.deepEqual(await page.evaluate(look, "#preview > .note-preview"), inSidebar);
  assert.equal(await page.$eval("#preview .tree li li .note-preview", note => note.title), LONG);
  assert.equal(await page.$("#preview .note-more"), null, "a tree has no control");
  await ctx.shot(page, "tree-dark");
  await ctx.colorScheme(page, "light");
  await ctx.shot(page, "tree-light");
  await highlight(page, "Provider A");
  const provider = await read();
  assert.deepEqual(provider.own, {text: LONG, cut: false}, "the details show the whole note");
  assert.equal(provider.tree["Provider A"], null, "and the tree does not repeat it");
  assert.equal(provider.tree.Quotes.lines, 1, "the other tabs keep theirs");
  await ctx.shot(page, "details-light");
  await ctx.colorScheme(page, "dark");
  await ctx.shot(page, "details-dark");

  // The highlighted tab's own row is in view in its tree, below the long notes of its parent and siblings, and so are
  // the actions above the tree.
  for (const title of ["Contract", "Archive 5"]) {
    await highlight(page, title);
    const view = await page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const [preview, tree, own] = ["#preview", "#preview .tree", "#preview .current"].map(box);
      return {
        inTree: own.top >= tree.top - 1 && own.bottom <= tree.bottom + 1,
        inPreview: own.top >= preview.top && own.bottom <= preview.bottom,
        actions: box("#preview .actions").top >= preview.top,
        height: preview.height,
      };
    });
    log(`the row of ${title}`, view);
    // The details of Archive 5 have a note that is longer than the preview, so all of its tree is below that.
    assert.deepEqual(view, {inTree: true, inPreview: title === "Contract", actions: true, height: 180});
    await ctx.shot(page, `own-row-${title.replace(" ", "-")}`);
  }

  // Taller, to see a whole tree, and then with 200% text.
  await highlight(page, "Quotes");
  await page.focus("#search");
  await page.evaluate("applyPreviewHeight(360)");
  await ctx.shot(page, "tall");
  const tabId = await page.evaluate(async () => (await browser.tabs.getCurrent()).id);
  await ctx.inFirefox(`{
    const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    ExtensionParent.apiManager.global.tabTracker.getTab(${tabId}).linkedBrowser.browsingContext.textZoom = 2;
  }`);
  await ctx.settle(200);
  const large = await read();
  log("the tree of Quotes with 200% text", large.tree);
  assert.ok(Object.values(large.tree).every(note => !note || (note.lines <= 3 && note.inRow)));
  await ctx.shot(page, "large-text");
  await page.close();

  await ctx.call(sidebar, "context.note.set", {
    contextId: (await call("context.list"))[0].id,
    note: "Move everything before the old contract ends",
  });
  const contexts = await openPalette("contexts");
  await until("the context's note", () => contexts.$("#preview > .note-preview"));
  assert.equal(await ctx.text(contexts, "#preview > .note-preview"), "Move everything before the old contract ends");
  await contexts.evaluate("applyPreviewHeight(360)");
  await ctx.shot(contexts, "context");
}
