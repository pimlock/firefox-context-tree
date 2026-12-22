// Renaming tabs in the sidebar's dialog and the palette's step. A very long page title leaves the buttons in view, also
// at 200 px (#219). The status says the URL shows when the page title is unknown (#220). A page title over 200
// characters saved unchanged names nothing, and a longer new name is refused (#221). Renaming a group page, open,
// unloaded or saved, changes its row, heading, Firefox tab title and URL together (#108), and its name shows once.
// Works with --locale pl.

import {createServer} from "node:http";

const LONG_TITLE = `${"Quarterly planning notes for the autumn release ".repeat(21)}end`;
const SPECIAL = "R&D 100% #1 / “świat” 🌲?";

export default async function renameTabs(ctx) {
  const {assert, log} = ctx;
  const problems = [];
  // Every difference is logged before the run fails, so a run against another build shows all of them.
  const check = (what, actual, expected) => {
    log(what, actual);
    try {
      assert.deepEqual(actual, expected, what);
    } catch (error) {
      problems.push(error.message);
    }
  };
  const until = async (what, done, attempts = 150) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await done()) return true;
      await ctx.settle(50);
    }
    problems.push(`Timed out: ${what}`);
    return false;
  };

  // Pages without a title, and one whose own title looks like an address. The harness server titles every page.
  const server = createServer((request, response) => {
    const own = new URL(request.url, "http://localhost").searchParams.get("own");
    response.writeHead(200, {"content-type": "text/html; charset=utf-8"});
    response.end(`<!doctype html>${own ? `<title>${own}</title>` : ""}<p>Synthetic page</p>`);
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  server.unref();
  const untitledSite = `127.0.0.1:${server.address().port}`;

  const setup = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  const label = (key, ...subs) => setup.evaluate(`t(${JSON.stringify(key)}, ${JSON.stringify(subs)})`);
  const groupUrl = await setup.evaluate(() => browser.runtime.getURL("group.html"));
  const groupPage = name => `${groupUrl}#${encodeURIComponent(name)}`;
  const tab = (id, title, extra = {}) => ({
    id,
    parentId: null,
    title,
    url: ctx.pageUrl(title),
    active: false,
    pinned: false,
    folded: false,
    containerId: null,
    ...extra,
  });
  const {id: contextId} = await ctx.call(setup, "context.import", {
    name: "Research",
    tabs: [
      tab("start", "Start", {active: true}),
      tab("group", "Reading list", {group: true, parentId: "start"}),
      tab("child", "Article", {parentId: "group"}),
      tab("unknown", "Holiday", {label: "Holiday"}),
      tab("legacy", "Old group", {group: true}),
      tab("reverted", "First name", {group: true}),
    ],
  });
  const {id: savedId} = await ctx.call(setup, "context.import", {
    name: "Trip",
    tabs: [tab("plan", "Trip plans", {group: true, active: true}), tab("map", "Map", {parentId: "plan"})],
  });
  await setup.evaluate(() => browser.storage.local.set({"searchIncludeSavedContexts.v1": true}));

  // Two group pages as an earlier version saved them after a rename: the row's name changed, the page's URL did not.
  await setup.evaluate(
    async (id, names) => {
      const {"contexts.v1": contexts} = await browser.storage.local.get("contexts.v1");
      for (const item of contexts[id].tabs) {
        const name = names[item.title];
        if (name) Object.assign(item, {label: name, title: name, pageTitle: item.title});
      }
      await browser.storage.local.set({"contexts.v1": contexts});
    },
    contextId,
    {"Old group": "New group", "First name": "Later name"},
  );

  const {windowId} = await ctx.call(setup, "context.open", {contextId});
  const tree = () => ctx.call(setup, "tree.get", {windowId, appearance: true});
  await until(
    "group pages loaded",
    async () => (await tree()).filter(node => node.title === "Reading list").length === 1,
  );
  const byTitle = Object.fromEntries((await tree()).map(node => [node.title, node]));
  const group = byTitle["Reading list"];
  const legacy = byTitle["New group"];
  const reverted = byTitle["Later name"];
  const holiday = byTitle.Holiday;
  await ctx.call(setup, "tab.note.set", {windowId, tabId: group.id, note: "Read these first"});
  const long = await ctx.call(setup, "tab.open", {windowId, url: ctx.pageUrl(LONG_TITLE), active: false});
  await until("long title", async () => (await tree()).find(node => node.id === long.id)?.pageTitle === LONG_TITLE);

  // The opened window has focus, so the next extension pages join it.
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  assert.equal(await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id), windowId);
  const renameLabel = await label("menuRenameTab");
  const row = id => `#tree [data-tab-id="${id}"]`;
  // Null while the tab has no row: the sidebar adds one a moment after the tab opens or comes back to the window.
  const rowTitle = (id, page = sidebar) =>
    page.evaluate(selector => document.querySelector(selector)?.textContent ?? null, `${row(id)} > .row .tab-title`);
  // Waits like page.waitForFunction, and logs what the page shows when that times out.
  const waitFor = async (page, what, check, ...args) => {
    try {
      await page.waitForFunction(check, {}, ...args);
    } catch (error) {
      const state = await page
        .evaluate(() => {
          const text = selector => [...document.querySelectorAll(selector)].map(item => item.textContent);
          return {
            page: location.pathname,
            visible: document.visibilityState,
            hasFocus: document.hasFocus(),
            active: document.activeElement?.outerHTML.slice(0, 200),
            status: text("#status"),
            step: document.body.dataset.step ?? null,
            closed: document.body.dataset.closed ?? null,
            search: document.querySelector("#search")?.value,
            results: text("#results [role=option]").slice(0, 8),
            selected: text('#results [role=option][aria-selected="true"]'),
            menuHidden: document.querySelector("#tab-menu")?.hidden,
            menu: text("#tab-menu [role=menuitem]"),
            dialogOpen: document.querySelector("#tab-name-dialog")?.open,
            rows: text("#tree .tab-title"),
          };
        })
        .catch(failure => ({unreadable: failure.message}));
      log(`timed out: ${what}`, state);
      throw new Error(`Timed out: ${what}`, {cause: error});
    }
  };
  const openRename = async (id, page = sidebar) => {
    await page.waitForSelector(row(id));
    // The sidebar can redraw the row between finding it and clicking it.
    let failure;
    await until("the row's menu", () =>
      ctx.contextMenu(page, `${row(id)} > .row`).then(
        () => true,
        error => {
          failure = error;
          return false;
        },
      ),
    ).then(opened => assert.ok(opened, failure?.message));
    await waitFor(
      page,
      "the menu's rename item",
      text =>
        !document.querySelector("#tab-menu").hidden &&
        [...document.querySelectorAll("#tab-menu [role=menuitem]")].some(item => item.textContent === text),
      renameLabel,
    );
    for (let i = 0; i < 25 && (await ctx.focused(page)) !== `button[role=menuitem] "${renameLabel}"`; i++) {
      await page.keyboard.press("ArrowDown");
    }
    await waitFor(page, "focus on the rename item", text => document.activeElement.textContent === text, renameLabel);
    await page.keyboard.press("Enter");
    await waitFor(page, "the rename dialog", () => document.querySelector("#tab-name-dialog").open);
    assert.match(await ctx.focused(page), /^input#tab-name/);
  };
  const dialogOpen = (page = sidebar) => page.$eval("#tab-name-dialog", dialog => dialog.open);
  const closed = (page = sidebar) => until("dialog closed", async () => !(await dialogOpen(page)));
  const focusedRow = () => sidebar.evaluate(() => document.activeElement.closest?.("[role=treeitem]")?.dataset.tabId);
  const status = () => sidebar.$eval("#status", element => element.textContent);
  const node = async id => (await tree()).find(item => item.id === id);
  const selectedResult = (page, text) =>
    waitFor(
      page,
      `the palette's result for ${text}`,
      value =>
        document
          .querySelector('#results [role=option][aria-selected="true"]')
          ?.textContent.toLowerCase()
          .includes(value.toLowerCase()),
      text,
    );
  const loadingText = await label("loading");
  const openPalette = async query => {
    const page = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
    // Keys typed before the palette has loaded are lost, so this compares with the translated text.
    await waitFor(page, "the palette", text => document.querySelector("#status").textContent !== text, loadingText);
    await page.type("#search", query);
    await selectedResult(page, query.slice(1));
    await ctx.settle();
    return page;
  };
  const paletteRename = async query => {
    const page = await openPalette(query);
    await page.evaluate(() => {
      window.close = () => {
        document.body.dataset.closed = "true";
      };
    });
    await page.keyboard.press("ArrowRight");
    await waitFor(page, "the palette's actions", () => document.body.dataset.step === "actions");
    await page.keyboard.type(renameLabel.replace("…", ""));
    await selectedResult(page, renameLabel);
    await ctx.settle();
    await page.keyboard.press("Enter");
    await waitFor(page, "the palette's rename step", () => document.body.dataset.step === "tab-name");
    assert.match(await ctx.focused(page), /^input#search/);
    return page;
  };
  const paletteClosed = page =>
    until("palette saved", () => page.evaluate(() => document.body.dataset.closed === "true"));

  // #219: every button of the dialog is in view, without scrolling, at each width.
  const buttonsInView = page =>
    page.evaluate(() => {
      const dialog = document.querySelector("#tab-name-dialog");
      const buttons = [...dialog.querySelectorAll("button")].filter(button => !button.hidden);
      return {
        scrolls: dialog.scrollHeight > dialog.clientHeight || dialog.scrollWidth > dialog.clientWidth,
        inView: buttons.every(button => {
          const box = button.getBoundingClientRect();
          return (
            box.height > 0 && box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth
          );
        }),
      };
    });
  const fits = {scrolls: false, inView: true};
  await ctx.call(setup, "tab.name.set", {windowId, tabId: long.id, name: "Plan"});
  for (const [width, height] of [
    [360, 640],
    [200, 420],
  ]) {
    const page = await ctx.openExtensionPage("sidebar.html", {width, height});
    await openRename(long.id, page);
    check(`buttons in view at ${width} px`, await buttonsInView(page), fits);
    await ctx.shot(page, `long-title-${width}px`);
    await ctx.colorScheme(page, "light");
    await ctx.shot(page, `long-title-${width}px-light`);
    await page.close();
  }
  await ctx.call(setup, "tab.name.set", {windowId, tabId: long.id, name: ""});
  await ctx.refocus(sidebar);

  // #221: Enter without a change names nothing; an edited title that is still too long is refused.
  await openRename(long.id);
  await sidebar.keyboard.press("Enter");
  await ctx.settle(400);
  check("unchanged long title closes the dialog", await dialogOpen(), false);
  check("unchanged long title: name and status", [(await node(long.id)).label, await status()], [null, ""]);
  if (await dialogOpen()) await sidebar.keyboard.press("Escape");
  else assert.equal(await focusedRow(), long.id, "focus returns to the row");
  await openRename(long.id);
  await sidebar.keyboard.press("ArrowRight");
  await sidebar.keyboard.press("Backspace");
  await sidebar.keyboard.press("Enter");
  await ctx.settle(400);
  check("a new name over the limit", await ctx.text(sidebar, "#tab-name-status"), await label("error_tabNameLength"));
  check(
    "the dialog stays open, with its buttons in view",
    [await dialogOpen(), await buttonsInView(sidebar)],
    [true, fits],
  );
  assert.match(await ctx.focused(sidebar), /^input#tab-name/);
  await ctx.shot(sidebar, "new-name-too-long");
  await sidebar.keyboard.press("Escape");
  await closed();

  let palette = await paletteRename("#quarterly planning");
  let preview = await ctx.text(palette, "#preview");
  check(
    "palette step with a long title",
    [
      preview.includes(await label("paletteTabNameShowsPageTitle")),
      preview.includes(await label("paletteTabNameTooLong")),
    ],
    [true, false],
  );
  check(
    "palette step shows its keys without scrolling",
    await palette.$eval("#preview", box => box.scrollHeight <= box.clientHeight),
    true,
  );
  await ctx.shot(palette, "palette-long-title");
  await palette.keyboard.press("Enter");
  await ctx.settle(400);
  check("palette: unchanged long title saves", await palette.evaluate(() => document.body.dataset.closed), "true");
  check("palette: the tab stays unnamed", (await node(long.id)).label, null);
  await palette.close();
  palette = await paletteRename("#quarterly planning");
  await palette.keyboard.press("ArrowRight");
  await palette.keyboard.type("!");
  await palette.keyboard.press("Enter");
  await ctx.settle();
  check("palette: a new name over the limit", await ctx.text(palette, "#status"), await label("paletteTabNameTooLong"));
  await palette.close();
  await ctx.refocus(sidebar);

  // #220: the page title of this unloaded tab is unknown, so its row falls back to the URL and the status says so.
  palette = await paletteRename("#holiday");
  await palette.keyboard.press("Backspace");
  await ctx.settle();
  preview = await ctx.text(palette, "#preview");
  check("palette: clearing an unknown page title", preview.includes(await label("paletteTabNameShowsUrl")), true);
  await ctx.shot(palette, "palette-unknown-title");
  await palette.close();
  await ctx.refocus(sidebar);
  await openRename(holiday.id);
  await sidebar.click("#clear-tab-name");
  await closed();
  await until("status", async () => (await status()) !== "");
  // The sidebar sets the status before it redraws the row.
  await until("row with the URL", async () => (await rowTitle(holiday.id)) === holiday.url);
  check("the row shows the URL", await rowTitle(holiday.id), holiday.url);
  check("the status agrees", await status(), await label("sidebarTabShowsUrl"));
  await ctx.shot(sidebar, "unknown-title-status");

  // #220: a loaded page without a title. Firefox titles it with a shortened URL, which is what the row shows.
  for (const [what, path, title, message, line] of [
    [
      "untitled",
      "/some/untitled-report",
      `${untitledSite}/some/untitled-report`,
      "sidebarTabShowsUrl",
      "paletteTabNameShowsUrl",
    ],
    [
      "address as title",
      "/?own=example.com/docs",
      "example.com/docs",
      "sidebarTabNameCleared",
      "paletteTabNameShowsPageTitle",
    ],
  ]) {
    const {id} = await ctx.call(setup, "tab.open", {windowId, url: `http://${untitledSite}${path}`, active: false});
    await until(`${what}: loaded`, async () => (await node(id)).pageTitle === title);
    await openRename(id);
    await sidebar.keyboard.type(`Named ${what}`);
    await sidebar.keyboard.press("Enter");
    await closed();
    await until(`${what}: named`, async () => (await rowTitle(id)) === `Named ${what}`);
    palette = await paletteRename(`#named ${what}`);
    await palette.keyboard.press("Backspace");
    await ctx.settle();
    check(`${what}: palette`, (await ctx.text(palette, "#preview")).includes(await label(line)), true);
    await palette.close();
    await ctx.refocus(sidebar);
    await openRename(id);
    await sidebar.click("#clear-tab-name");
    await closed();
    await until(`${what}: row`, async () => (await rowTitle(id)) === title);
    check(`${what}: status`, await status(), await label(message));
    if (what === "untitled") await ctx.shot(sidebar, "untitled-page-status");
    await ctx.call(setup, "tab.close", {windowId, tabIds: [id]});
  }

  // An imported group page has its name as its page title too; it is shown once.
  const pageTitleLabel = (await label("tabNamePageTitle", "")).trim();
  check(
    "imported group: tooltip and description",
    await sidebar.$eval(
      row(group.id),
      (item, text) => {
        const parts = [item.querySelector(".tab").title, item.getAttribute("aria-description") ?? ""];
        return parts.map(part => part.includes(text));
      },
      pageTitleLabel,
    ),
    [false, false],
  );
  for (const name of ["Reading list", "Trip plans"]) {
    palette = await openPalette(`#${name}`);
    preview = await palette.$eval("#preview", box =>
      [box.textContent, ...[...box.querySelectorAll("[title]")].map(item => item.title)].join(" | "),
    );
    check(
      `imported group in the palette: ${name}`,
      [preview.includes(name), preview.includes(pageTitleLabel)],
      [true, false],
    );
    await ctx.shot(palette, `palette-imported-${name.split(" ")[0].toLowerCase()}`);
    await palette.close();
  }
  await ctx.refocus(sidebar);

  // #108: an open group page. Its heading and tab title are read from the page itself.
  const native = async (id = group.tabId) => setup.evaluate(tabId => browser.tabs.get(tabId), id);
  const heading = (id = group.tabId) =>
    setup.evaluate(
      async tabId =>
        browser.extension
          .getViews({type: "tab"})
          .find(view => view.contextTreeProbe === tabId)
          ?.document.querySelector("h1").textContent ?? null,
      id,
    );
  // Marks the group page's window object, so a later read also proves that the page was not loaded again.
  const mark = (id, url) =>
    setup.evaluate(
      (tabId, href) => {
        const view = browser.extension.getViews({type: "tab"}).find(item => item.location.href === href);
        if (view) view.contextTreeProbe = tabId;
      },
      id,
      url,
    );
  await mark(group.tabId, groupPage("Reading list"));
  assert.equal(await heading(), "Reading list");
  const history = () =>
    setup.evaluate(
      id => browser.extension.getViews({type: "tab"}).find(view => view.contextTreeProbe === id)?.history.length,
      group.tabId,
    );
  const historyBefore = await history();
  const shape = async () =>
    (await tree())
      .filter(item => !item.url.includes("/sidebar.html") && !item.url.includes("/contexts.html"))
      .map(({id, parentId, folded, note}) => [id, parentId, folded, note]);
  const shapeBefore = await shape();
  const agree = async (what, name) => {
    await until(`${what}: tab title`, async () => (await native()).title === name, 40);
    await until(`${what}: row`, async () => (await rowTitle(group.id)) === name, 100);
    const {url, title} = await native();
    check(
      what,
      {row: await rowTitle(group.id), heading: await heading(), title, url},
      {
        row: name,
        heading: name,
        title: name,
        url: groupPage(name),
      },
    );
  };

  await openRename(group.id);
  check(
    "group dialog: page title, hint and Use page title",
    await sidebar.$$eval("#tab-name-page, #tab-name-hint, #clear-tab-name", items => items.map(item => item.hidden)),
    [true, true, true],
  );
  await ctx.shot(sidebar, "group-dialog");
  await sidebar.keyboard.press("Backspace");
  await sidebar.keyboard.press("Enter");
  await ctx.settle(300);
  check("a blank group name", await ctx.text(sidebar, "#tab-name-status"), await label("error_groupPageNameRequired"));
  if (await dialogOpen()) {
    assert.match(await ctx.focused(sidebar), /^input#tab-name/);
    await ctx.shot(sidebar, "group-blank-name");
  } else await openRename(group.id);
  await sidebar.$eval("#tab-name", input => input.select());
  await sidebar.keyboard.type("Weekend reading");
  await sidebar.keyboard.press("Enter");
  await closed();
  await until("row", async () => (await rowTitle(group.id)) === "Weekend reading");
  await agree("renamed from the sidebar", "Weekend reading");
  check("sidebar status", await status(), await label("sidebarTabNamed", "Weekend reading"));
  assert.equal(await focusedRow(), group.id);
  await ctx.shot(sidebar, "group-renamed");

  palette = await openPalette("#weekend");
  check(
    "palette result",
    (await ctx.text(palette, "#results")).includes(groupPage("Weekend reading").slice(-15)),
    true,
  );
  check(
    "palette result has no other page title",
    (await ctx.text(palette, "#preview")).includes("Reading list"),
    false,
  );
  await ctx.shot(palette, "palette-group-result");
  await palette.close();

  palette = await paletteRename("#weekend");
  await ctx.shot(palette, "palette-group-step");
  await palette.$eval(
    "#search",
    (input, value) => {
      input.value = value;
      input.dispatchEvent(new Event("input"));
    },
    SPECIAL,
  );
  await palette.keyboard.press("Enter");
  await paletteClosed(palette);
  await palette.close();
  await ctx.refocus(sidebar);
  await agree("renamed from the palette, with special characters", SPECIAL);
  check("no new history entries", await history(), historyBefore);
  check("position, parents, folding and notes", await shape(), shapeBefore);

  await setup.evaluate(id => browser.tabs.reload(id), group.tabId);
  await ctx.settle(500);
  await mark(group.tabId, groupPage(SPECIAL));
  await agree("after a reload", SPECIAL);

  // An unloaded group page is renamed too.
  await setup.evaluate(id => browser.tabs.discard(id), group.tabId);
  await until("unloaded row", () =>
    sidebar.evaluate(
      selector => document.querySelector(selector)?.dataset.discarded === "true",
      `${row(group.id)} > .row`,
    ),
  );
  await openRename(group.id);
  await sidebar.keyboard.type("Evening reading");
  await sidebar.keyboard.press("Enter");
  await closed();
  await ctx.settle(500);
  await mark(group.tabId, groupPage("Evening reading"));
  await agree("renamed while unloaded", "Evening reading");
  check("position after renaming it unloaded", await shape(), shapeBefore);

  // A group page inside one of Firefox's own tab groups stays in it, and the tab group keeps its own name.
  const tabGroup = await setup.evaluate(
    async (tabId, window) => {
      const groupId = await browser.tabs.group({tabIds: [tabId], createProperties: {windowId: window}});
      await browser.tabGroups.update(groupId, {title: "Firefox group"});
      return groupId;
    },
    legacy.tabId,
    windowId,
  );
  // Its header moves the rows below it, so a click before it is drawn can land on it.
  await until("the tab group's header", () =>
    sidebar.evaluate(() =>
      [...document.querySelectorAll("#tree .tab-title")].some(title => title.textContent === "Firefox group"),
    ),
  );
  const inTabGroup = async () => {
    const {title} = await setup.evaluate(id => browser.tabGroups.get(id), tabGroup);
    return [(await native(legacy.tabId)).groupId === tabGroup, title];
  };

  // A group page renamed by an earlier version: its row has the new name and its page the old one.
  assert.equal(await rowTitle(legacy.id), "New group");
  assert.equal((await native(legacy.tabId)).title, "Old group");
  await openRename(legacy.id);
  await sidebar.keyboard.press("Enter");
  await closed();
  await until("legacy page follows", async () => (await native(legacy.tabId)).title === "New group", 40);
  check("a group renamed earlier, saved unchanged", (await native(legacy.tabId)).url, groupPage("New group"));

  check("still in its Firefox tab group", await inTabGroup(), [true, "Firefox group"]);
  await setup.evaluate(id => browser.tabs.discard(id), legacy.tabId);
  await until("unloaded in its tab group", async () => (await native(legacy.tabId)).discarded);
  await until("unloaded row in its tab group", () =>
    sidebar.evaluate(
      selector => document.querySelector(selector)?.dataset.discarded === "true",
      `${row(legacy.id)} > .row`,
    ),
  );
  await openRename(legacy.id);
  await sidebar.keyboard.type("Grouped page");
  await sidebar.keyboard.press("Enter");
  await closed();
  await until("renamed in its tab group", async () => (await native(legacy.tabId)).title === "Grouped page");
  check("still in it when renamed unloaded", await inTabGroup(), [true, "Firefox group"]);
  await ctx.shot(sidebar, "group-page-in-tab-group");

  // Another one gets its page's own name back: the row changes, and the status says so.
  assert.equal(await rowTitle(reverted.id), "Later name");
  await openRename(reverted.id);
  await sidebar.keyboard.type("First name");
  await sidebar.keyboard.press("Enter");
  await closed();
  await until("row with the page's name", async () => (await rowTitle(reverted.id)) === "First name");
  check("the page's own name back: status", await status(), await label("sidebarTabNamed", "First name"));
  await ctx.shot(sidebar, "group-own-name-back");

  // Park and reopen.
  await ctx.refocus(setup);
  await sidebar.close();
  await ctx.call(setup, "context.park", {windowId});
  const parked = (await ctx.call(setup, "context.get", {contextId})).tabs.find(item => item.id === group.id);
  check(
    "parked",
    [parked.title, parked.url, parked.note],
    ["Evening reading", groupPage("Evening reading"), "Read these first"],
  );
  const reopen = async (id, name) => {
    const opened = (await ctx.call(setup, "context.open", {contextId: id})).windowId;
    const find = async () =>
      (await setup.evaluate(window => browser.tabs.query({windowId: window}), opened)).find(
        item => item.title === name,
      );
    await until(`${name} reopened`, async () => !!(await find()), 60);
    const found = await find();
    return found && {title: found.title, url: found.url};
  };
  check("reopened", await reopen(contextId, "Evening reading"), {
    title: "Evening reading",
    url: groupPage("Evening reading"),
  });

  // A saved group page is renamed from the palette and reopens with the new name.
  palette = await paletteRename("#trip plans");
  await palette.keyboard.type("Summer trip");
  await ctx.shot(palette, "palette-saved-group");
  await palette.keyboard.press("Enter");
  await paletteClosed(palette);
  await palette.close();
  palette = await openPalette("#summer");
  check("saved: palette result", (await ctx.text(palette, "#results")).includes("Summer%20trip"), true);
  await ctx.shot(palette, "palette-saved-group-result");
  await palette.close();
  const [plan, map] = (await ctx.call(setup, "context.get", {contextId: savedId})).tabs;
  check(
    "saved: title, URL and child",
    [plan.title, plan.url, map.parentId === plan.id],
    ["Summer trip", groupPage("Summer trip"), true],
  );
  check("saved: reopened", await reopen(savedId, "Summer trip"), {title: "Summer trip", url: groupPage("Summer trip")});
  const headings = await setup.evaluate(
    url =>
      browser.extension
        .getViews({type: "tab"})
        .filter(view => view.location.href === url)
        .map(view => view.document.querySelector("h1").textContent),
    groupPage("Summer trip"),
  );
  check("saved: heading", headings, ["Summer trip"]);
  const groupShot = await ctx.openExtensionPage(`group.html#${encodeURIComponent(SPECIAL)}`, {width: 600, height: 300});
  await ctx.shot(groupShot, "group-page");

  assert.deepEqual(problems, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
