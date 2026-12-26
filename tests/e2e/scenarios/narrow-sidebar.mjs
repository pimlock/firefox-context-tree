// The sidebar at 200px, the narrowest Firefox allows, up to 340px, the width Firefox opens it with. In a narrow one a
// row with a speaker, a note and a cross still shows about 12 characters of its title, no button label wraps, pinned
// tabs and selection actions become icons that keep their names, and every action still works with the mouse, the
// keyboard and the row's menu (#115). A tab in a container keeps its container's icon. A group page without a name isn't called a tab group (#242).
// Every width is checked with a scrollbar that floats over the page and with one that takes up width, whichever the
// machine uses. At 200px, nothing in the move dialog is cut off with 200% text either (#268). Works with --locale pl, and
// with --pref general.platform.override=MacIntel for the key names of macOS.

const NARROW = [200, 260];
const WIDE = [270, 340];
const SCROLLBARS = {overlay: 1, classic: 0};
const PINNED = ["Mail inbox", "Team calendar", "Project radio", "Status board"];
const PARENT = "Quarterly planning overview";
const CHILD = "Conference livestream today";
// Tabs in one of Firefox's containers: with a speaker and a note, with nothing else, and pinned.
const CONTAINER_FULL = "Savings account overview";
const CONTAINER_PLAIN = "Invoices from last year";
const CONTAINERS = {[CONTAINER_FULL]: "Banking", [CONTAINER_PLAIN]: "Work", [PINNED[1]]: "Work"};
const DEEP = ["Level two research page", "Level three research page", "Level four research page", "Level five page"];

// Text size only, as Firefox's Zoom Text Only does.
async function textZoom(ctx, page, value) {
  const tabId = await page.evaluate(async () => (await browser.tabs.getCurrent()).id);
  await ctx.inFirefox(`{
    const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const tab = ExtensionParent.apiManager.global.tabTracker.getTab(${tabId});
    tab.linkedBrowser.browsingContext.textZoom = ${value};
  }`);
  await ctx.settle();
}

export default async function narrowSidebar(ctx) {
  const {assert, log} = ctx;
  const problems = [];
  const check = (what, ok, seen) => {
    if (!ok) problems.push(`${what}: ${JSON.stringify(seen)}`);
  };
  const setup = await ctx.openExtensionPage("sidebar.html", {width: 340, height: 600});
  const windowId = await setup.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params = {}) => ctx.call(setup, method, {windowId, ...params});
  const until = async (what, done) => {
    for (let i = 0; i < 100; i++) {
      if (await done()) return;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const label = (key, subs) => setup.evaluate((k, s) => window.t(k, s), key, subs);

  // Each page has its own site, so that pinned tabs have different letters for icons.
  const siteUrl = title => {
    const url = new URL(ctx.pageUrl(title));
    url.hostname = `${title.split(" ")[0].toLowerCase()}.localhost`;
    return url.href;
  };
  const containerIds = await setup.evaluate(async () =>
    Object.fromEntries((await browser.contextualIdentities.query({})).map(item => [item.name, item.cookieStoreId])),
  );
  const ids = {};
  const open = async (title, parent) => {
    const container = CONTAINERS[title] && {containerId: containerIds[CONTAINERS[title]]};
    const {id} = await call("tab.open", {url: siteUrl(title), active: false, parentId: ids[parent], ...container});
    ids[title] = id;
  };
  for (const title of PINNED) await open(title);
  await open(CONTAINER_FULL);
  await open(CONTAINER_PLAIN);
  await open(PARENT);
  await open(CHILD, PARENT);
  for (const [i, title] of DEEP.entries()) await open(title, DEEP[i - 1] ?? PARENT);
  for (const title of [
    "Flights to Lisbon",
    "Hotels in Alfama",
    "Close me by mouse",
    "Close me by key",
    "Close me by menu",
  ])
    await open(title);
  await until("titles", async () => (await call("tree.get")).filter(tab => ids[tab.title]).length === 17);
  for (const title of PINNED) await call("tab.pin", {tabId: ids[title], pinned: true});
  for (const title of [PARENT, CHILD, DEEP[0], CONTAINER_FULL]) {
    await call("tab.note.set", {tabId: ids[title], note: "Compare both offers before Friday"});
    await call("tab.mute", {tabIds: [ids[title]], muted: true});
  }
  await call("tab.mute", {tabIds: [ids["Project radio"]], muted: true});
  await call("group.create", {
    tabIds: [ids["Flights to Lisbon"], ids["Hotels in Alfama"]],
    title: "Lisbon trip planning",
  });
  for (const [title, name] of [
    ["Groceries", "Errands and groceries"],
    ["Trams", "Lisbon trip research"],
  ]) {
    const other = await setup.evaluate(async url => (await browser.windows.create({url})).id, ctx.pageUrl(title));
    await until(`${title} loaded`, async () =>
      (await ctx.call(setup, "tree.get", {windowId: other})).some(tab => tab.title === title),
    );
    await ctx.call(setup, "context.park", {windowId: other, name});
  }

  const measure = page =>
    page.evaluate(() => {
      const shown = node => node.checkVisibility() && node.getBoundingClientRect().width > 1;
      const text = document.createElement("canvas").getContext("2d");
      // How many characters of its text an element shows before the ellipsis, or all of them.
      const chars = element => {
        const {fontWeight, fontSize, fontFamily} = getComputedStyle(element);
        text.font = `${fontWeight} ${fontSize} ${fontFamily}`;
        const full = element.textContent;
        const fits = value => text.measureText(value).width <= element.clientWidth + 1;
        if (fits(full)) return full.length;
        return [...full].findLastIndex((_, i) => fits(`${full.slice(0, i)}…`));
      };
      const lines = element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const boxes = [...range.getClientRects()].filter(box => box.width > 1);
        return boxes.length ? Math.max(...boxes.map(b => b.top)) >= Math.min(...boxes.map(b => b.bottom)) : false;
      };
      const height = selector => Math.round(document.querySelector(selector).getBoundingClientRect().height);
      const main = document.querySelector("main");
      return {
        titles: Object.fromEntries(
          [...document.querySelectorAll("#tree .tab-title")].map(e => [e.textContent, chars(e)]),
        ),
        ages: [...document.querySelectorAll("#tree .tab-age")].filter(shown).length,
        rowsWithoutClose: [...document.querySelectorAll("#tree [data-tab-id] > .row")].filter(
          row => !row.querySelector(".close-tab") || !shown(row.querySelector(".close-tab")),
        ).length,
        // Long menu items may wrap; menuCut checks that they show in full.
        wrapped: [...document.querySelectorAll("button:not([role^=menuitem])")]
          .filter(button => shown(button) && button.textContent.trim() && lines(button))
          .map(button => button.textContent.trim()),
        destinations: [...document.querySelectorAll("#move-dialog[open] .move-name")].map(chars),
        scrollbar: main.offsetWidth - main.clientWidth,
        smallestButton: [...document.querySelectorAll("#tree .close-tab, #tree .note-marker, #tree .audio-toggle")]
          .map(button => button.getBoundingClientRect())
          .reduce(([w, h], box) => [Math.min(w, box.width), Math.min(h, box.height)], [99, 99]),
        containers: [...document.querySelectorAll(".tab .container-mark, #pinned-tabs .container-mark")]
          .filter(mark => shown(mark) && mark.getBoundingClientRect().width >= 12)
          .map(mark => mark.title),
        menuCut: [...document.querySelectorAll("#tab-menu:not([hidden]) button")]
          .filter(item => item.scrollWidth > item.clientWidth || item.getBoundingClientRect().right > innerWidth)
          .map(item => item.textContent),
        pinned: height("#pinned-tabs"),
        selection: height("#selection-actions"),
        sideways: Math.max(
          document.documentElement.scrollWidth - document.documentElement.clientWidth,
          main.scrollWidth - main.clientWidth,
          ...[...document.querySelectorAll("dialog[open] form, dialog[open]")].map(e => e.scrollWidth - e.clientWidth),
        ),
      };
    });
  const look = async (page, name) => {
    await ctx.settle(150);
    const seen = await measure(page);
    log(name, seen);
    check(`${name}: labels on one line`, !seen.wrapped.length, seen.wrapped);
    check(`${name}: nothing scrolls sideways`, seen.sideways <= 0, seen.sideways);
    check(`${name}: the row menu shows its items in full`, !seen.menuCut.length, seen.menuCut);
    await ctx.shot(page, name);
    return seen;
  };
  const row = title => `[data-tab-id="${ids[title]}"] > .row`;
  const chooseFromMenu = async (page, title, key) => {
    const text = await label(key);
    await page.evaluate(id => window.focusRow(id), ids[title]);
    // Scrolling closes the menu, and the scroll to the row can still be under way.
    await until(`the menu of ${title} has ${text}`, async () => {
      await ctx.settle(100);
      await ctx.contextMenu(page, row(title));
      return page.evaluate(name => {
        const items = document.querySelectorAll("#tab-menu:not([hidden]) button");
        const item = [...items].find(button => button.textContent === name);
        item?.click();
        return !!item;
      }, text);
    });
  };
  const openSidebar = async width => {
    const page = await ctx.openExtensionPage("sidebar.html", {width, height: 560});
    await until("rows", () => page.evaluate(() => document.querySelectorAll("#tree .close-tab").length > 15));
    return page;
  };

  for (const [scrollbar, width] of Object.keys(SCROLLBARS).flatMap(kind => [...NARROW, ...WIDE].map(w => [kind, w]))) {
    await ctx.inFirefox(`Services.prefs.setIntPref("ui.useOverlayScrollbars", ${SCROLLBARS[scrollbar]})`);
    const at = `${width}-${scrollbar}`;
    const narrow = NARROW.includes(width);
    const page = await openSidebar(width);
    const rows = await look(page, `${at}-rows`);
    const containers = [];
    for (const name of [CONTAINERS[PINNED[1]], ...Object.values(CONTAINERS)])
      containers.push(await label("containerOfTab", name));
    check(
      `${at}: every tab in a container is marked`,
      JSON.stringify(rows.containers.toSorted()) === JSON.stringify(containers.toSorted()),
      rows.containers,
    );
    check(`${at}: scrollbar`, scrollbar === "overlay" ? rows.scrollbar === 0 : rows.scrollbar > 0, rows.scrollbar);
    if (width === 200) {
      check(`${at}: titles`, rows.titles[PARENT] >= 12 && rows.titles[CHILD] >= 12, rows.titles);
      check(`${at}: row buttons are easy to hit`, rows.smallestButton[0] >= 18 && rows.smallestButton[1] >= 24, rows);
      check(`${at}: a title next to a container`, rows.titles[CONTAINER_FULL] >= 11, rows.titles);
      check(`${at}: a title next to only a container`, rows.titles[CONTAINER_PLAIN] >= 14, rows.titles);
      check(`${at}: a title five levels deep`, rows.titles[DEEP[3]] >= 8, rows.titles);
      check(`${at}: pinned tabs`, rows.pinned <= 45, rows.pinned);
    }
    check(`${at}: ages`, narrow ? rows.ages === 0 : rows.ages > 10, rows.ages);
    check(`${at}: every row has its cross`, rows.rowsWithoutClose === 0, rows.rowsWithoutClose);
    if (narrow) {
      const tooltip = await page.$eval(`[data-tab-id="${ids[PARENT]}"] .tab`, row => row.title);
      const opened = (await label("tabOpenedAt", "|")).split("|")[0];
      check(`${at}: the tooltip has the age`, tooltip.includes(opened), tooltip);
    }

    if (width === 200) {
      for (const density of ["compact", "comfortable"]) {
        await page.evaluate(name => (document.querySelector("#tree").dataset.density = name), density);
        const seen = await look(page, `${at}-${density}`);
        check(`${at} ${density}: titles`, seen.titles[PARENT] >= 10 && seen.titles[CHILD] >= 10, seen.titles);
      }
      await page.evaluate(() => delete document.querySelector("#tree").dataset.density);
      await setup.evaluate(() => browser.storage.local.set({"sidebarAlwaysShowNotes.v1": true}));
      await page.waitForSelector(".note-preview:not([hidden])");
      await look(page, `${at}-notes`);
      await setup.evaluate(() => browser.storage.local.set({"sidebarAlwaysShowNotes.v1": false}));
      await page.waitForSelector(".note-marker");
    }

    // Selection mode, with nothing and with everything selected.
    await page.click("#select-mode");
    const none = await look(page, `${at}-none-selected`);
    await page.click("#select-visible");
    await until("selected", () => page.$eval("#close-selected", button => !button.disabled));
    await look(page, `${at}-all-selected`);
    if (width === 200) check(`${at}: selection bar`, none.selection <= 90, none.selection);
    await page.click("#select-visible");
    await page.click("#select-mode");

    if (width === 200) {
      // The menu of a tab in a container, and the containers to choose from.
      await page.evaluate(id => window.focusRow(id), ids[CONTAINER_FULL]);
      await ctx.settle(200);
      await ctx.contextMenu(page, row(CONTAINER_FULL));
      await look(page, `${at}-menu`);
      const reopen = await label("menuReopenInContainer");
      await page.evaluate(
        text => [...document.querySelectorAll("#tab-menu button")].find(item => item.textContent === text).click(),
        reopen,
      );
      await look(page, `${at}-containers`);
      const choices = await page.$$eval("#tab-menu button", items => items.map(item => item.textContent));
      check(`${at}: containers to choose`, choices.includes("Work") && !choices.includes("Banking"), choices);
      await page.keyboard.press("Escape");
    }

    if (width === 200) {
      await chooseFromMenu(page, "Close me by key", "menuMoveTab");
      await page.waitForSelector("#move-dialog[open]");
      await textZoom(ctx, page, 2);
      const {sideways} = await measure(page);
      check(`${at}: the move dialog doesn't scroll sideways with 200% text`, sideways <= 0, sideways);
      await page.$eval("#move-dialog", dialog => dialog.scrollTo(0, dialog.scrollHeight));
      await ctx.settle();
      await ctx.shot(page, `${at}-move-large-text`);
      const cut = await page.evaluate(() => {
        const dialog = document.querySelector("#move-dialog");
        const edge = dialog.getBoundingClientRect();
        return (
          [...dialog.querySelectorAll("label, span, kbd, button, h2, p")]
            // A destination's long name ends in an ellipsis on purpose.
            .filter(node => node.checkVisibility() && node.textContent.trim() && !node.matches(".move-name"))
            .filter(node => {
              const range = document.createRange();
              range.selectNodeContents(node);
              const text = range.getBoundingClientRect();
              const box = node.getBoundingClientRect();
              // A letter is a little lower than its line.
              const leavesBox = text.right > box.right || text.height * 0.85 > box.height;
              return text.right > edge.right || text.left < edge.left || (node.matches("kbd, button") && leavesBox);
            })
            .map(node => node.id || node.textContent)
        );
      });
      check(`${at}: the move dialog's texts and keys show in full with 200% text`, !cut.length, cut);
      await textZoom(ctx, page, 1);
      await page.keyboard.press("Escape");
      await page.waitForSelector("dialog[open]", {hidden: true});
    }

    // The dialogs, opened from a row's menu.
    const menu = async (title, key) => {
      await chooseFromMenu(page, title, key);
      await page.waitForSelector("dialog[open]");
    };
    for (const [name, key] of [
      ["move", "menuMoveTab"],
      ["note", "menuEditNote"],
      ["rename", "menuRenameTab"],
      ["new-group", "menuAddToNewGroup"],
    ]) {
      await menu(name === "note" ? PARENT : "Close me by key", key);
      const seen = await look(page, `${at}-${name}`);
      if (name === "move") {
        check(
          `${at}: destinations`,
          !narrow || (seen.destinations.length === 2 && seen.destinations.every(n => n >= 12)),
          seen.destinations,
        );
      }
      await page.keyboard.press("Escape");
      await page.waitForSelector("dialog[open]", {hidden: true});
    }

    // A note that was typed but not saved, while another was saved (#460).
    await page.evaluate(`(() => {
      const {id} = lastTree.find(tab => tab.title === ${JSON.stringify(PARENT)});
      Drafts.put("note:tab:" + id, {text: "Ask for a crib and a late check-in", saved: "other", at: Date.now()});
    })()`);
    await menu(PARENT, "menuEditNote");
    await look(page, `${at}-draft`);
    const draftLines = () =>
      page.$eval(
        "#note-draft",
        line => new Set([...line.children].map(node => Math.round(node.getBoundingClientRect().top / 9))).size,
      );
    check(`${at}: the draft is offered in one line`, (await draftLines()) === 1, await draftLines());
    await textZoom(ctx, page, 2);
    const draft = await page.$eval("#note-dialog", dialog => {
      const edge = dialog.getBoundingClientRect().right;
      const parts = [...dialog.querySelectorAll("#note-draft > *")];
      return {
        sideways: dialog.scrollWidth - dialog.clientWidth,
        cut: parts.filter(node => node.getBoundingClientRect().right > edge).length,
        text: parts[0].clientWidth,
      };
    });
    check(`${at}: the offered draft fits with 200% text`, draft.sideways <= 0 && !draft.cut && draft.text > 60, draft);
    await ctx.shot(page, `${at}-draft-large-text`);
    await textZoom(ctx, page, 1);
    await page.keyboard.press("Escape");
    await page.waitForSelector("dialog[open]", {hidden: true});
    await page.close();
  }
  log("problems", problems);

  // In a 200px sidebar every action works with the keyboard and the mouse, and icons keep their names.
  const page = await openSidebar(200);
  const actions = [
    "menuCopyUrls",
    "sidebarCopyMarkdown",
    "sidebarGroupSelected",
    "sidebarMoveTo",
    "sidebarCloseSelected",
  ];
  await page.focus("#select-mode");
  await page.keyboard.press("Space");
  await page.evaluate(id => window.toggleTab(id), ids["Close me by key"]);
  await page.focus("#select-visible");
  const stops = await ctx.tab(page, {times: 5});
  log("Tab through the selection actions", stops);
  for (const [i, key] of actions.entries()) assert.ok(stops[i].includes(await label(key)), `${stops[i]} is ${key}`);
  const tooltips = await page.$$eval("#selection-actions .controls button", buttons => buttons.map(b => b.title));
  check("tooltips name the actions", tooltips.every(Boolean), tooltips);
  await ctx.shot(page, "200-action-focused");
  await ctx.tab(page, {shift: true});
  await page.keyboard.press("Enter");
  await page.waitForSelector("#move-dialog[open]");
  assert.match(await ctx.focused(page), /#move-search/);
  await page.keyboard.press("Escape");
  await page.click("#select-mode");

  const has = async title => (await call("tree.get")).some(tab => tab.id === ids[title]);
  await page.click(`${row("Close me by mouse")} .close-tab`);
  await until("closed with its cross", async () => !(await has("Close me by mouse")));
  await chooseFromMenu(page, "Close me by menu", "menuCloseTab");
  await until("closed from the menu", async () => !(await has("Close me by menu")));
  await page.evaluate(id => window.focusRow(id), ids["Close me by key"]);
  await page.keyboard.press("Delete");
  await until("closed with Delete", async () => !(await has("Close me by key")));
  assert.match(await ctx.focused(page), /treeitem|^li/, "focus stays in the tree");

  // A pinned tab is an icon with its name: Tab reaches it and Enter opens it.
  const pinned = await page.$$eval("#pinned-shortcuts button", buttons =>
    buttons.map(b => [b.innerText.trim(), b.title]),
  );
  log("pinned", pinned);
  const inWork = await label("containerOfTab", CONTAINERS[PINNED[1]]);
  assert.deepEqual(
    pinned.map(([, title]) => title),
    PINNED.map(title => (CONTAINERS[title] ? `${title} · ${inWork}` : title)),
  );
  await page.focus("#open-commands");
  const [first, second] = await ctx.tab(page, {times: 2});
  log("Tab to the pinned tabs", [first, second]);
  assert.ok(first.includes(PINNED[0]) && second.includes(PINNED[1]));
  await ctx.shot(page, "200-pinned-focused");
  await page.keyboard.press("Enter");
  await until("the pinned tab is active", async () =>
    (await call("tree.get")).some(tab => tab.id === ids[PINNED[1]] && tab.active),
  );

  // Many pinned tabs scroll in their own strip and never make the page itself scroll.
  for (let i = 0; i < 40; i++) {
    const {id} = await call("tab.open", {url: ctx.pageUrl(`Pin ${i}`), active: false});
    await call("tab.pin", {tabId: id, pinned: true});
  }
  const short = await ctx.openExtensionPage("sidebar.html", {width: 200, height: 300});
  await until("pins", () => short.evaluate(() => document.querySelectorAll("#pinned-shortcuts button").length === 44));
  const scrolls = await short.evaluate(() => {
    const extra = selector => {
      const element = document.querySelector(selector);
      return element.scrollHeight - element.clientHeight;
    };
    return {page: extra("html"), strip: extra("#pinned-tabs")};
  });
  log("44 pinned tabs", scrolls);
  await ctx.shot(short, "200-many-pinned");
  check("many pinned tabs", scrolls.page === 0 && scrolls.strip > 0, scrolls);

  // #242: a group page without a name.
  const group = await ctx.openExtensionPage("group.html", {width: 600, height: 300});
  const named = await group.evaluate(() => [document.title, document.querySelector("#group-name").textContent]);
  log("nameless group page", named);
  await ctx.shot(group, "nameless-group-page");
  const expected = (await label("localeCode")) === "pl" ? "Strona grupy" : "Group page";
  check(
    "nameless group page",
    named.every(name => name === expected),
    named,
  );

  assert.deepEqual(problems, []);
}
