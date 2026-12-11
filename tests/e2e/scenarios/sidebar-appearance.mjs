// Sidebar appearance (#20): Settings → General → Sidebar changes density and tab dividers, an open sidebar follows each
// change without a reload, and a newly opened sidebar and Settings page show the saved choice. Works with --locale pl.
const METRICS = {
  compact: {row: 24, font: "12px"},
  default: {row: 28, font: "13px"},
  comfortable: {row: 32, font: "14px"},
};

export default async function sidebarAppearance(ctx) {
  const {assert, log} = ctx;
  let sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 560});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const opened = {};
  for (const [title, parent] of [
    ["Reading list"],
    ["Article one", "Reading list"],
    ["Article two", "Reading list"],
    ["Footnote", "Article two"],
    ["Mail"],
    ["Calendar"],
  ]) {
    opened[title] = await ctx.call(sidebar, "tab.open", {
      windowId,
      parentId: opened[parent]?.id,
      url: ctx.pageUrl(title),
      active: false,
    });
  }

  const until = async (label, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${label}`);
  };
  await until("titles loaded", async () => {
    const text = await ctx.text(sidebar, "#tree");
    return Object.keys(opened).every(title => text.includes(title));
  });

  const look = page =>
    page.evaluate(() => {
      const tree = document.querySelector("#tree");
      const items = [...tree.querySelectorAll("[role=treeitem]")];
      const row = items[1].querySelector(".row");
      return {
        density: tree.dataset.density,
        dividersOn: tree.classList.contains("tab-dividers"),
        agesHidden: tree.classList.contains("hide-tab-age"),
        row: row.getBoundingClientRect().height,
        font: getComputedStyle(row).fontSize,
        dividers: items.slice(1).map(item => getComputedStyle(item).boxShadow !== "none"),
        firstDivider: getComputedStyle(items[0]).boxShadow !== "none",
      };
    });
  const shows = async (page, density, dividers) => {
    await until(`sidebar shows ${density}, dividers ${dividers}`, async () => {
      const current = await look(page);
      return current.density === density && current.dividersOn === dividers;
    });
    const current = await look(page);
    log(`sidebar ${density} dividers=${dividers}`, current);
    assert.equal(current.row, METRICS[density].row);
    assert.equal(current.font, METRICS[density].font);
    assert.ok(
      current.dividers.every(shown => shown === dividers),
      "every row after the first has a divider when on",
    );
    assert.equal(current.firstDivider, false, "the first row never has a divider");
    assert.equal(current.agesHidden, false, "tab ages stay on");
  };

  await shows(sidebar, "default", false);
  await ctx.shot(sidebar, "sidebar-default");

  const settings = await ctx.openExtensionPage("options.html", {width: 1000, height: 900});
  await settings.waitForSelector("#tab-dividers:not([disabled])");
  const controls = () =>
    settings.evaluate(() => ({
      density: document.querySelector("input[name=density]:checked")?.value,
      dividers: document.querySelector("#tab-dividers").checked,
      ages: document.querySelector("#show-tab-age").checked,
    }));
  assert.deepEqual(await controls(), {density: "default", dividers: false, ages: true});
  await settings.$eval("#sidebar-settings-heading", heading => heading.scrollIntoView({block: "start"}));
  await ctx.shot(settings, "settings-default");

  await settings.click("label[for=density-compact]");
  assert.deepEqual(await controls(), {density: "compact", dividers: false, ages: true});
  await shows(sidebar, "compact", false);
  await ctx.shot(sidebar, "sidebar-compact");

  const focusTrace = [await ctx.focused(settings)];
  assert.match(focusTrace[0], /^input#density-compact/);
  for (const expected of ["default", "comfortable"]) {
    await settings.keyboard.press("ArrowDown");
    focusTrace.push(await ctx.focused(settings));
    assert.match(focusTrace.at(-1), new RegExp(`^input#density-${expected}`));
  }
  assert.deepEqual(await controls(), {density: "comfortable", dividers: false, ages: true});
  await shows(sidebar, "comfortable", false);
  await ctx.shot(sidebar, "sidebar-comfortable");

  focusTrace.push(...(await ctx.tab(settings, {shift: true})));
  assert.match(focusTrace.at(-1), /^input#tab-dividers/);
  await settings.keyboard.press("Space");
  focusTrace.push(await ctx.focused(settings));
  assert.match(focusTrace.at(-1), /^input#tab-dividers/);
  log("keyboard focus trace", focusTrace);
  assert.deepEqual(await controls(), {density: "comfortable", dividers: true, ages: true});
  await ctx.shot(settings, "settings-keyboard-dividers");
  await shows(sidebar, "comfortable", true);
  await ctx.shot(sidebar, "sidebar-comfortable-dividers");

  await settings.click("label[for=density-default]");
  await shows(sidebar, "default", true);
  await ctx.shot(sidebar, "sidebar-default-dividers");
  await settings.click("label[for=density-compact]");
  await shows(sidebar, "compact", true);
  await ctx.shot(sidebar, "sidebar-compact-dividers");
  await ctx.shot(settings, "settings-compact-dividers");

  const stored = await settings.evaluate(() =>
    browser.storage.local.get(["sidebarDensity.v1", "sidebarTabDividers.v1"]),
  );
  log("stored", stored);
  assert.deepEqual(stored, {"sidebarDensity.v1": "compact", "sidebarTabDividers.v1": true});

  await sidebar.close();
  sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 560});
  await until("tree rendered", async () => (await ctx.text(sidebar, "#tree")).includes("Calendar"));
  await shows(sidebar, "compact", true);
  await settings.close();
  const reopened = await ctx.openExtensionPage("options.html", {width: 1000, height: 900});
  await reopened.waitForSelector("#tab-dividers:not([disabled])");
  assert.deepEqual(
    await reopened.evaluate(() => ({
      density: document.querySelector("input[name=density]:checked")?.value,
      dividers: document.querySelector("#tab-dividers").checked,
    })),
    {density: "compact", dividers: true},
  );

  await ctx.refocus(sidebar);
  await ctx.colorScheme(sidebar, "light");
  await ctx.shot(sidebar, "sidebar-compact-dividers-light");
  await ctx.refocus(reopened);
  await ctx.colorScheme(reopened, "light");
  await reopened.$eval("#sidebar-settings-heading", heading => heading.scrollIntoView({block: "start"}));
  await ctx.shot(reopened, "settings-light");

  assert.deepEqual(ctx.consoleErrors, []);
}
