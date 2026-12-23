// Which tabs are on the same level, and which have child tabs (#277). A collapse button never moves its tab's site
// icon, in every density and at 200px, with either place of the button. A click on the current tab folds its branch and a
// second one expands it, but going to a parent, also with a double click, doesn't fold it. The keyboard folds the
// same branch, Settings turn the click off, and the palette turns it on again. The box keeps its sign under the
// pointer. Works with --locale pl.
const PARENT = "Policy changes with a long title that needs cutting";
const TABS = [
  ["Meeting notes"],
  [PARENT],
  ["Network fixes", PARENT],
  ["Fork of the endpoints", PARENT],
  ["Explicit rules", "Fork of the endpoints"],
  ["Second try"],
  ["Release checklist"],
  ["Changelog", "Release checklist"],
  ["Signing keys", "Release checklist"],
  ["Flights"],
  ["Seat map", "Flights"],
];

export default async function tabLevels(ctx) {
  const {assert, log} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 340, height: 640});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const call = (method, params = {}) => ctx.call(sidebar, method, {windowId, ...params});
  const label = key => sidebar.evaluate(name => window.t(name), key);
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const ids = {};
  for (const [title, parent] of TABS) {
    ids[title] = (await call("tab.open", {url: ctx.pageUrl(title), active: false, parentId: ids[parent]})).id;
  }
  await until("titles", async () => (await call("tree.get")).filter(tab => ids[tab.title]).length === TABS.length);
  await call("tab.fold", {tabId: ids["Release checklist"], folded: true});
  await call("group.create", {tabIds: [ids.Flights, ids["Seat map"]], title: "Trip"});
  await call("tab.note.set", {tabId: ids["Fork of the endpoints"], note: "Compare both"});

  const row = title => `[data-tab-id="${ids[title]}"] > .row`;
  const folded = async title => (await call("tree.get")).find(tab => tab.id === ids[title]).folded === true;
  const active = async () => (await call("tree.get")).find(tab => tab.active)?.title;
  await until("rows", async () => (await sidebar.$(row("Seat map"))) && (await sidebar.$(".group-row")));

  // Same level, same column; a button covers neither a title nor another button, and stays inside its row.
  const checkLevels = async (page, where) => {
    const seen = await page.evaluate(() => {
      const rect = node => node.getBoundingClientRect();
      const tree = document.querySelector("#tree");
      return {
        overflow: tree.parentElement.scrollWidth - tree.parentElement.clientWidth,
        rows: [...tree.querySelectorAll("[data-tab-id]")].map(entry => {
          const own = entry.querySelector(":scope > .row");
          const twist = own.querySelector(".twist");
          const title = rect(own.querySelector(".tab-title"));
          const button = twist && rect(twist);
          const at = ({left, right, top, bottom}) =>
            document.elementFromPoint((left + right) / 2, (top + bottom) / 2)?.closest(".twist, .tab")?.className;
          return {
            title: own.querySelector(".tab-title").textContent,
            level: `${entry.getAttribute("aria-level")}${entry.closest(".tab-group") ? " in a group" : ""}`,
            icon: Math.round(rect(own.querySelector(".site-icon")).left * 10) / 10,
            titleWidth: Math.round(title.width),
            coversTitle: !!button && button.right > title.left && button.left < title.right,
            touchesClose: !!button && button.right > rect(own.querySelector(".close-tab")).left,
            middleOfIcon: at(rect(own.querySelector(".site-icon"))),
            middleOfButton: button ? at(button) : "twist",
            outside: !!button && (button.top < rect(own).top || button.bottom > rect(own).bottom),
          };
        }),
      };
    });
    log(`levels ${where}`, seen);
    const columns = {};
    for (const {level, icon} of seen.rows) columns[level] = (columns[level] ?? new Set()).add(icon);
    for (const [level, icons] of Object.entries(columns)) {
      assert.equal(icons.size, 1, `${where}: icons on level ${level} are at ${[...icons]}`);
    }
    const [root] = columns["1"];
    const [child] = columns["2"];
    const [grandchild] = columns["3"];
    assert.ok(root < child && child < grandchild, `${where}: deeper levels are further in`);
    for (const {title, middleOfIcon, middleOfButton} of seen.rows) {
      assert.deepEqual([middleOfIcon, middleOfButton], ["tab", "twist"], `${where}: what a click on ${title} meets`);
    }
    for (const {title, coversTitle, touchesClose, outside} of seen.rows) {
      assert.deepEqual(
        {coversTitle, touchesClose, outside},
        {coversTitle: false, touchesClose: false, outside: false},
        `${where}: ${title}`,
      );
    }
    assert.equal(seen.overflow, 0, `${where}: nothing sticks out`);
  };
  const store = values => sidebar.evaluate(changes => browser.storage.local.set(changes), values);
  const narrow = await ctx.openExtensionPage("sidebar.html", {width: 200, height: 640});
  await until("narrow rows", async () => narrow.$(row("Seat map")));
  for (const place of ["icon", "count"]) {
    for (const density of ["compact", "comfortable", "default"]) {
      await store({"sidebarFoldButton.v1": place, "sidebarDensity.v1": density});
      for (const [page, width] of [
        [sidebar, 340],
        [narrow, 200],
      ]) {
        await page.waitForFunction(
          (p, d) => {
            const {foldButton, density: shown} = document.querySelector("#tree").dataset;
            return foldButton === p && shown === d;
          },
          {},
          place,
          density,
        );
        await checkLevels(page, `${place} ${density} ${width}px`);
        await ctx.shot(page, `${place}-${density}-${width}`);
      }
    }
  }
  await ctx.colorScheme(sidebar, "light");
  await ctx.shot(sidebar, "count-light");
  await store({"sidebarFoldButton.v1": "icon"});
  await sidebar.waitForFunction(() => document.querySelector("#tree").dataset.foldButton === "icon");
  await ctx.shot(sidebar, "icon-light");
  await narrow.close();

  // Under the pointer, the box keeps its sign and gets a ring.
  const lookOf = selector =>
    sidebar.$eval(selector, node => {
      const {backgroundImage, backgroundSize, boxShadow} = getComputedStyle(node);
      return {sign: `${backgroundImage} ${backgroundSize}`.replace(/rgba?\([^)]*\)|color\([^)]*\)/g, "ink"), boxShadow};
    });
  for (const scheme of ["light", "dark"]) {
    await ctx.colorScheme(sidebar, scheme);
    for (const [name, box] of [
      ["expanded", `${row(PARENT)} > .twist`],
      ["collapsed", `${row("Release checklist")} > .twist`],
      ["group", ".group-row > .twist"],
    ]) {
      await sidebar.mouse.move(1, 1);
      const rest = await lookOf(box);
      await (await sidebar.$(box)).hover();
      await sidebar.waitForFunction(selector => document.querySelector(selector).matches(":hover"), {}, box);
      const hover = await lookOf(box);
      log(`hover ${name} ${scheme}`, {rest, hover});
      await ctx.shot(sidebar, `hover-${name}-${scheme}`);
      assert.match(rest.sign, /gradient/);
      assert.equal(hover.sign, rest.sign, `${name} ${scheme}: the sign stays under the pointer`);
      assert.equal(rest.boxShadow, "none");
      assert.notEqual(hover.boxShadow, "none", `${name} ${scheme}: the box gets a ring`);
    }
  }

  // Clicks. The sidebar is a tab here, so a real click on it makes it the active tab. Clicks on the current tab are
  // therefore dispatched, as in the sidebar panel, where the page stays active.
  const click = async (title, options) => {
    await ctx.refocus(sidebar);
    await (await sidebar.$(`${row(title)} .tab-title`)).click(options);
    await ctx.settle(400);
  };
  const asPanel = async (title, clicks) =>
    sidebar.evaluate(
      async (selector, times) => {
        const target = document.querySelector(selector);
        for (let detail = 1; detail <= times; detail++) {
          target.dispatchEvent(new MouseEvent("click", {bubbles: true, detail}));
          await new Promise(resolve => setTimeout(resolve, 250));
        }
      },
      `${row(title)} .tab-title`,
      clicks,
    );
  await click(PARENT);
  assert.equal(await active(), PARENT, "a click on another tab shows it");
  assert.equal(await folded(PARENT), false, "and doesn't fold it");
  await sidebar.waitForFunction(selector => document.querySelector(selector).dataset.clickFolds, {}, row(PARENT));
  assert.ok(
    (await sidebar.$eval(`${row(PARENT)} .tab`, node => node.title)).endsWith(await label("sidebarClickCollapses")),
  );
  await asPanel(PARENT, 1);
  await until("the click on the current tab folds it", () => folded(PARENT));
  assert.equal(await sidebar.$(row("Network fixes")), null);
  await ctx.shot(sidebar, "open-tab-folded");
  await asPanel(PARENT, 1);
  await until("the next click expands it", async () => !(await folded(PARENT)));

  await asPanel("Second try", 1);
  assert.equal(await active(), "Second try");
  await asPanel(PARENT, 2);
  assert.equal(await active(), PARENT);
  assert.equal(await folded(PARENT), false, "a double click only shows the tab");

  // A click on the site icon is a click on the tab, also in search results, where the button is off.
  const clickIcon = async title => {
    await ctx.refocus(sidebar);
    await (await sidebar.$(`${row(title)} .site-icon`)).click();
    await until(`the icon of ${title} shows its tab`, async () => (await active()) === title);
    assert.equal(await folded(title), false);
  };
  await asPanel("Second try", 1);
  await clickIcon(PARENT);
  await asPanel("Second try", 1);
  await ctx.refocus(sidebar);
  await sidebar.type("#filter", "Network");
  await sidebar.waitForSelector(`${row(PARENT)} .twist:disabled`);
  await clickIcon(PARENT);
  await ctx.refocus(sidebar);
  await sidebar.click("#clear-filter");
  await sidebar.waitForSelector(`${row(PARENT)} .twist:not(:disabled)`);

  await asPanel("Second try", 1);
  await click(PARENT);
  await ctx.refocus(sidebar);
  await (await sidebar.$(`${row(PARENT)} .twist`)).click();
  await until("the button folds", () => folded(PARENT));
  await sidebar.focus(`[data-tab-id="${ids[PARENT]}"]`);
  await sidebar.keyboard.press("ArrowRight");
  await until("Right expands", async () => !(await folded(PARENT)));
  await sidebar.waitForSelector(`[data-tab-id="${ids[PARENT]}"][aria-expanded="true"]`);
  await sidebar.keyboard.press("ArrowLeft");
  await until("Left folds", () => folded(PARENT));
  await sidebar.waitForSelector(`[data-tab-id="${ids[PARENT]}"][aria-expanded="false"]`);
  await sidebar.keyboard.press("ArrowRight");
  await until("Right expands again", async () => !(await folded(PARENT)));
  assert.match(await ctx.focused(sidebar), /^li/);

  // Settings, by keyboard.
  const settings = await ctx.openExtensionPage("options.html#appearance", {width: 1000, height: 900});
  await settings.waitForSelector("#click-folds:not([disabled])");
  await settings.focus("#fold-button");
  const trace = [await ctx.focused(settings), ...(await ctx.tab(settings))];
  await settings.keyboard.press("Space");
  trace.push(await ctx.focused(settings));
  log("settings focus", trace);
  assert.match(trace.at(-1), /^input#click-folds/);
  assert.equal(await settings.$eval("#click-folds", node => node.checked), false);
  assert.equal(
    await settings.evaluate(
      async () => (await browser.storage.local.get("sidebarClickFolds.v1"))["sidebarClickFolds.v1"],
    ),
    false,
  );
  await settings.select("#fold-button", "count");
  await sidebar.waitForFunction(
    selector =>
      document.querySelector("#tree").dataset.foldButton === "count" &&
      !document.querySelector(selector).dataset.clickFolds,
    {},
    row(PARENT),
  );
  await ctx.settle(300);
  await ctx.shot(settings, "settings");
  await settings.close();
  await asPanel(PARENT, 1);
  assert.equal(await active(), PARENT);
  await asPanel(PARENT, 1);
  assert.equal(await folded(PARENT), false, "off: a click on the current tab only shows it");

  // The palette turns the click back on.
  const palette = async command => {
    const page = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
    await page.waitForFunction(() => document.querySelectorAll("#results [role=option]").length > 0);
    await page.type("#search", `>${await label(command)}`);
    await ctx.settle(200);
    await ctx.shot(page, `palette-${command}`);
    await page.keyboard.press("Enter");
    await ctx.settle(400);
  };
  await palette("commandClickFoldsOn");
  assert.equal(
    await sidebar.evaluate(
      async () => (await browser.storage.local.get("sidebarClickFolds.v1"))["sidebarClickFolds.v1"],
    ),
    true,
  );
}
