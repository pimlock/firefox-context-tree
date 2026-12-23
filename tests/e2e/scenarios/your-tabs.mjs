// "Your tabs": the counts on Settings' Home and on the page, sites with the most tabs, duplicates, and the GitHub
// breakdown, by keyboard. Text is compared with the locale's own messages, so it runs under --locale pl.
// Tabs on real sites are created unloaded, so nothing is fetched from them.
const PULL = "https://github.com/acme/app/pull/7";
const SITE_TABS = [
  [PULL, "Fix login by acme · Pull Request #7"],
  [PULL, "Fix login by acme · Pull Request #7"],
  ["https://github.com/acme/app/issues/12", "Crash on start · Issue #12"],
  ["https://github.com/acme/app/blob/main/README.md", "app/README.md"],
  ["https://github.com/acme/site", "acme/site"],
  ["https://github.com/notifications", "Notifications"],
  ["https://docs.google.com/document/d/1/edit", "Quarterly planning"],
  ["https://docs.google.com/spreadsheets/d/2/edit", "Budget"],
  ["https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/query", "tabs.query() - MDN"],
];

export default async function yourTabs(ctx) {
  const {assert, log} = ctx;
  await ctx.openTab(ctx.pageUrl("Alpha page"));
  await ctx.openTab(ctx.pageUrl("Beta page"));

  const settings = await ctx.openExtensionPage("options.html", {width: 1000, height: 900});
  const message = (key, subs) => settings.evaluate((k, s) => browser.i18n.getMessage(k, s), key, subs ?? []);
  const numbers = (page, list) =>
    page.$$eval(`${list} li .tab-count`, counts => counts.map(count => Number(count.textContent)));
  const labels = (page, list) => page.$$eval(`${list} li`, items => items.map(item => item.children[1].textContent));

  await settings.waitForSelector("#home-tab-counts li");
  const before = await numbers(settings, "#home-tab-counts");
  log("Home counts before", before);

  // Setup: unloaded tabs on known sites, and one more copy of the pull request in a second window.
  const second = await settings.evaluate(
    async (tabs, pull) => {
      for (const [url, title] of tabs) await browser.tabs.create({url, title, discarded: true, active: false});
      const win = await browser.windows.create({url: "about:blank", focused: false});
      await browser.tabs.create({windowId: win.id, url: pull, title: "Fix login", discarded: true, active: false});
      return win.id;
    },
    SITE_TABS,
    PULL,
  );
  await ctx.refocus(settings);
  const added = SITE_TABS.length + 2;
  await settings.waitForFunction(
    open => Number(document.querySelector("#home-tab-counts .tab-count")?.textContent) === open,
    {},
    before[0] + added,
  );
  const home = await numbers(settings, "#home-tab-counts");
  log("Home counts after", home);
  assert.deepEqual(home, [before[0] + added, before[1] + 1, 2, before[3] + added], "open, loaded, duplicates, new");
  assert.deepEqual(await labels(settings, "#home-tab-counts"), [
    await message("yourTabsOpen"),
    await message("yourTabsLoaded"),
    await message("yourTabsDuplicates"),
    await message("yourTabsNew"),
  ]);
  const menu = await settings.$$eval(".activity-nav a", links =>
    links.map(link => [link.getAttribute("href"), link.target, Boolean(link.querySelector(".external-icon"))]),
  );
  assert.deepEqual(menu[0], ["tabs.html", "_blank", true], "the menu links the page with the external-link icon");
  await settings.$eval("#home-tab-counts", list => list.scrollIntoView({block: "center"}));
  await ctx.shot(settings, "settings-home-counts");

  // Settings' search finds the page by name.
  await settings.type("#settings-search", await message("yourTabsTitle"));
  await settings.waitForSelector("#activity-results:not([hidden]) a[href='tabs.html']");
  await ctx.shot(settings, "settings-search-your-tabs");

  // The palette command opens the page.
  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await palette.waitForFunction(() => !document.querySelector("#status").textContent.includes("…"));
  await palette.type("#search", `>${await message("yourTabsTitle")}`);
  await ctx.settle();
  assert.match(await ctx.text(palette, "#results"), new RegExp(await message("yourTabsTitle")));
  await ctx.shot(palette, "palette-your-tabs");
  await palette.keyboard.press("Enter");
  const opened = await ctx.openedPage(ctx.url("tabs.html"));
  // Closing the selected tab would select an unloaded tab next to it. Firefox would then load that site, and the page
  // below would render again in the middle of a check.
  await ctx.refocus(settings);
  await opened.close();

  // The page itself.
  const page = await ctx.openExtensionPage("tabs.html", {width: 1000, height: 1000});
  await page.waitForSelector("#tab-counts li");
  // The page renders again 250 ms after a tab changes, and its own opening is such a change. Start once it
  // has not rendered for a second, so that the counts below are of the tabs that are open now.
  await page.evaluate(
    () =>
      new Promise(done => {
        let timer;
        const observer = new MutationObserver(() => restart());
        const restart = () => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            observer.disconnect();
            done();
          }, 1000);
        };
        observer.observe(document.querySelector("#tab-counts"), {childList: true});
        restart();
      }),
  );
  const all = await page.evaluate(() => browser.tabs.query({}));
  const counts = await numbers(page, "#tab-counts");
  log("page counts", counts);
  assert.equal(counts[0], all.length, "every open tab is counted");
  assert.equal(counts[1], all.filter(tab => !tab.discarded).length);
  assert.equal(counts[2], 2, "two extra copies of the pull request");
  assert.ok(counts[3] >= added && counts[3] <= counts[0], "tabs opened in this run are new, also the unloaded ones");
  const sites = await page.$$eval("#tabs-sites li", rows =>
    rows.map(row => [
      row.querySelector(".tab-bar-name").textContent,
      Number(row.querySelector(".tab-bar-count").textContent),
      row.firstElementChild.tagName,
    ]),
  );
  log("sites", sites);
  assert.deepEqual(sites, [
    ["github.com", 7, "A"],
    [new URL(ctx.pageUrl("x")).host, 2, "DIV"],
    ["docs.google.com", 2, "A"],
    ["developer.mozilla.org", 1, "DIV"],
  ]);
  const duplicates = await page.$$eval("#tabs-duplicates li", rows => rows.map(row => row.innerText));
  assert.equal(duplicates.length, 1);
  assert.match(duplicates[0], /Fix login by acme · Pull Request #7\n+github\.com · 3 .+ · 2 /);
  await ctx.shot(page, "your-tabs-overview");

  // Keyboard: Tab reaches the GitHub row, Enter opens its breakdown, and focus lands on its heading.
  await page.focus(".activity-nav a:last-child");
  const trail = await ctx.tab(page);
  log("Tab from the sidebar's last link", trail);
  assert.match(trail[0], /^a "github\.com, 7 /);
  await page.keyboard.press("Enter");
  await page.waitForSelector("#tabs-site:not([hidden])");
  assert.match(await ctx.focused(page), /^h2#tabs-site-heading "github\.com · 7 /);
  assert.equal(await page.$eval("#tabs-overview", element => element.hidden), true);
  const groups = await page.$$eval("#tabs-site-groups section", sections =>
    sections.map(section => [
      section.querySelector("h3").textContent,
      [...section.querySelectorAll("li")].map(row => [
        row.querySelector(".tab-bar-name").textContent,
        Number(row.querySelector(".tab-bar-count").textContent),
      ]),
    ]),
  );
  log("GitHub breakdown", groups);
  assert.deepEqual(groups, [
    [
      await message("yourTabsByRepository"),
      [
        ["acme/app", 5],
        ["acme/site", 1],
        [await message("yourTabsNoRepository"), 1],
      ],
    ],
    [
      await message("yourTabsByKind"),
      [
        [await message("yourTabsKindPullRequests"), 3],
        [await message("yourTabsKindCode"), 2],
        [await message("yourTabsKindIssues"), 1],
        [await message("yourTabsKindOther"), 1],
      ],
    ],
  ]);
  await ctx.shot(page, "your-tabs-github");

  // Shift+Tab goes to "All sites"; Enter returns to the overview with focus back on the GitHub row.
  const back = await ctx.tab(page, {shift: true});
  log("Shift+Tab from heading", back);
  assert.match(back[0], /^a#tabs-site-back/);
  // Read the focus as soon as the page sets it. The new address makes the page render again 250 ms later; whether the
  // focus stays through that is checked below.
  await page.evaluate(() => {
    const record = () => {
      window.focusAfterBack = document.activeElement.getAttribute("aria-label");
    };
    window.addEventListener("hashchange", record, {once: true});
  });
  await page.keyboard.press("Enter");
  await page.waitForSelector("#tabs-overview:not([hidden])");
  assert.match(await page.evaluate(() => window.focusAfterBack), /^github\.com, 7 /);
  assert.equal(await page.evaluate(() => location.hash), "");

  // The page still refreshes for what happened before. Wait until it no longer does, so that only the tab that closes
  // next can change the counts. The focus stays on the row meanwhile.
  await page.evaluate(() => {
    window.lastRefresh = performance.now();
    const read = window.readOpenTabs;
    window.readOpenTabs = () => {
      window.lastRefresh = performance.now();
      return read();
    };
  });
  await page.waitForFunction(() => performance.now() - window.lastRefresh > 1500, {polling: 100});
  assert.match(await ctx.focused(page), /^a "github\.com, 7 /, "focus once the page has settled");
  assert.deepEqual(await numbers(page, "#tab-counts"), counts, "nothing has changed yet");

  // The counts follow the tabs: closing the second window's copy leaves one extra copy, and the focus stays.
  await page.evaluate(id => browser.windows.remove(id), second);
  await page.waitForFunction(() => document.querySelectorAll("#tab-counts .tab-count")[2].textContent === "1", {
    timeout: 5000,
  });
  assert.equal((await numbers(page, "#tab-counts"))[0], all.length - 2);
  assert.match(await ctx.focused(page), /^a "github\.com, 6 /, "focus after a refresh");
  await ctx.refocus(page);

  for (const scheme of ["light", "dark"]) {
    await ctx.colorScheme(page, scheme);
    await ctx.shot(page, `your-tabs-${scheme}`);
    await ctx.refocus(settings);
    await settings.$eval("#settings-search", input => {
      input.value = "";
      input.dispatchEvent(new Event("input"));
    });
    await ctx.colorScheme(settings, scheme);
    await settings.$eval("#home-tab-counts", list => list.scrollIntoView({block: "center"}));
    await ctx.shot(settings, `settings-home-${scheme}`);
    await ctx.refocus(page);
  }

  // The other pages outside Settings share its sidebar: logo, a link back, and the three pages.
  for (const path of ["archive.html", "events.html", "analytics.html"]) {
    const other = await ctx.openExtensionPage(path, {width: 1000, height: 700});
    await other.waitForSelector(".settings-sidebar .brand img");
    assert.deepEqual(await other.$$eval(".settings-sidebar a", links => links.map(link => link.getAttribute("href"))), [
      "options.html",
      "options.html",
      ...(path === "events.html" ? ["options.html#action-heading"] : []),
      "tabs.html",
      "archive.html",
      "events.html",
      "analytics.html",
    ]);
    assert.equal(await other.$eval(".activity-nav [aria-current=page]", link => link.getAttribute("href")), path);
    assert.equal(await other.$("#settings-search"), null, "no search outside Settings");
    await ctx.settle();
    await ctx.shot(other, path.replace(".html", "-sidebar"));
    await other.close();
  }

  // Narrow windows: the counts wrap to two columns and nothing overflows sideways.
  for (const [path, name, ready] of [
    ["tabs.html", "your-tabs-narrow", "#tab-counts li"],
    ["tabs.html#github.com", "your-tabs-github-narrow", "#tabs-site:not([hidden])"],
    // A hash that names no site with open tabs, or cannot be decoded, shows the overview.
    ["tabs.html#example.org", "your-tabs-unknown-site", "#tab-counts li"],
    ["tabs.html#%", "your-tabs-bad-address", "#tab-counts li"],
    ["options.html", "settings-home-narrow", "#home-tab-counts li"],
    ["events.html", "events-narrow", "main h1"],
    ["analytics.html", "analytics-narrow", "main h1"],
  ]) {
    const narrow = await ctx.openExtensionPage(path, {width: 380, height: 900});
    await narrow.waitForSelector(ready);
    await narrow.$eval(ready, element => element.scrollIntoView({block: "center"}));
    await ctx.settle();
    const overflow = await narrow.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    assert.equal(overflow, 0, `${name} does not scroll sideways`);
    await ctx.shot(narrow, name);
    await narrow.close();
  }

  const loadedSites = await page.evaluate(
    async urls => {
      const tabs = await browser.tabs.query({});
      return tabs.filter(tab => urls.includes(tab.url) && !tab.discarded).map(tab => tab.url);
    },
    SITE_TABS.map(([url]) => url),
  );
  assert.deepEqual(loadedSites, [], "no tab on a real site was loaded");
  assert.deepEqual(ctx.consoleErrors, []);
}
