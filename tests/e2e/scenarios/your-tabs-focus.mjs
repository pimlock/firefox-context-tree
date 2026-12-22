// The keyboard focus and the scroll position on "Your tabs" stay where they are while the page follows the tabs.
// Only a control that goes away passes its focus on, to a heading, so that Enter never opens another site. Tabs on
// real sites are created unloaded, so nothing is fetched from them.
const GITHUB = "https://github.com/acme/app/pull/7";
const DOCS = "https://docs.google.com/document/d/1/edit";

export default async function yourTabsFocus(ctx) {
  const {assert, log} = ctx;
  const problems = [];
  const check = (label, actual, expected) => {
    log(label, actual);
    const ok = expected instanceof RegExp ? expected.test(actual) : actual === expected;
    if (!ok) problems.push(`${label}: ${actual}, not ${expected}`);
  };

  // Another extension page makes the changes, so they come from outside the page under test.
  const setup = await ctx.openExtensionPage("options.html", {width: 1000, height: 700});
  const open = (...urls) =>
    setup.evaluate(async list => {
      for (const url of list) await browser.tabs.create({url, title: url, discarded: true, active: false});
    }, urls);
  const close = pattern =>
    setup.evaluate(async source => {
      const tabs = await browser.tabs.query({});
      await browser.tabs.remove(tabs.filter(tab => new RegExp(source).test(tab.url)).map(tab => tab.id));
    }, pattern.source);

  // Counts the page's refreshes, each once it is on screen.
  const watch = page =>
    page.evaluate(() => {
      window.refreshes = 0;
      const read = window.readOpenTabs;
      window.readOpenTabs = async () => {
        setTimeout(() => window.refreshes++, 100);
        if (window.failReads) throw new Error("no answer");
        return read();
      };
    });
  const refreshes = page => page.evaluate(() => window.refreshes);
  const quiet = async page => {
    for (let last = -1, now = await refreshes(page); now !== last; now = await refreshes(page)) {
      last = now;
      await ctx.settle(800);
    }
  };
  // Makes a change and waits until the page has followed it.
  const after = async (page, change) => {
    const before = await refreshes(page);
    await change();
    await page.waitForFunction(count => window.refreshes > count, {timeout: 5000}, before);
    await quiet(page);
  };
  const names = page =>
    page.$$eval("#tabs-sites .tab-bar-name", cells => cells.map(cell => cell.textContent).join(" "));
  const visible = (page, selector) => page.$eval(selector, element => !element.closest("[hidden]"));
  const inView = page =>
    page.evaluate(() => {
      const {top, bottom} = document.activeElement.getBoundingClientRect();
      return document.activeElement !== document.body && top >= 0 && bottom <= innerHeight;
    });

  await open(GITHUB, `${GITHUB}/files`, "https://github.com/acme/site", DOCS);

  // The page refreshes once more after it opens. Tab from the sidebar's last link reaches the first site.
  const page = await ctx.openExtensionPage("tabs.html", {width: 1000, height: 900});
  await watch(page);
  await page.waitForSelector("#tabs-sites a");
  await page.focus(".activity-nav a:last-child");
  await ctx.tab(page);
  check("GitHub row", await ctx.focused(page), /^a "github\.com, 3 /);
  await quiet(page);
  check("GitHub row once the page has opened", await ctx.focused(page), /^a "github\.com, 3 /);

  // Overview: tabs open, close and change.
  await after(page, () => open("https://github.com/acme/other"));
  check("GitHub row after a tab opened", await ctx.focused(page), /^a "github\.com, 4 /);
  check("its count", await page.$eval("#tabs-sites a .tab-bar-count", cell => cell.textContent), "4");
  await after(page, () => close(/acme\/other/));
  check("GitHub row after a tab closed", await ctx.focused(page), /^a "github\.com, 3 /);
  const web = await ctx.openTab(ctx.pageUrl("Alpha page"));
  await ctx.refocus(page);
  await quiet(page);
  await after(page, () => web.goto(ctx.pageUrl("Beta page")));
  check("GitHub row after a tab changed", await ctx.focused(page), /^a "github\.com, 3 /);
  await ctx.shot(page, "overview-after-refresh");

  // The focused row moves up, and is passed.
  await ctx.tab(page);
  check("Google Docs row", await ctx.focused(page), /^a "docs\.google\.com, 1 /);
  await page.evaluate(() => {
    window.blurs = 0;
    document.addEventListener("focusout", () => window.blurs++);
  });
  await after(page, () => open(...Array.from({length: 4}, (_, index) => DOCS.replace("/1/", `/2${index}/`))));
  check("order", await names(page), /^docs\.google\.com github\.com /);
  check("Google Docs row after it moved up", await ctx.focused(page), /^a "docs\.google\.com, 5 /);
  await ctx.shot(page, "focused-row-moved-up");
  await after(page, () => close(/document\/d\/2/));
  check("Google Docs row after it moved down", await ctx.focused(page), /^a "docs\.google\.com, 1 /);
  check("times the focus left the row", await page.evaluate(() => window.blurs), 0);

  // The sidebar's links are left alone.
  await page.focus(".activity-nav a:last-child");
  await after(page, () => open("https://github.com/acme/other"));
  const href = await page.evaluate(() => document.activeElement.getAttribute("href"));
  check("sidebar link after a refresh", href, "analytics.html");
  await after(page, () => close(/acme\/other/));

  // The breakdown: its heading, then "All sites".
  await ctx.tab(page);
  await page.keyboard.press("Enter");
  await page.waitForSelector("#tabs-site:not([hidden])");
  check("heading", await ctx.focused(page), /^h2#tabs-site-heading "github\.com · 3 /);
  await after(page, () => open("https://github.com/acme/other"));
  check("heading after a refresh", await ctx.focused(page), /^h2#tabs-site-heading "github\.com · 4 /);
  await ctx.tab(page, {shift: true});
  await after(page, () => close(/acme\/other/));
  check("All sites after a refresh", await ctx.focused(page), /^a#tabs-site-back/);
  await ctx.shot(page, "breakdown-after-refresh");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#tabs-overview:not([hidden])");
  check("GitHub row after All sites", await ctx.focused(page), /^a "github\.com, 3 /);
  await after(page, () => open("https://github.com/acme/other"));
  check("GitHub row after All sites and a refresh", await ctx.focused(page), /^a "github\.com, 4 /);
  await ctx.shot(page, "all-sites-after-refresh");

  // The site's last tab closes while its breakdown is open. The overview takes over and keeps the focus, also when
  // the site comes back, and the site's row still opens it.
  await page.keyboard.press("Enter");
  await page.waitForSelector("#tabs-site:not([hidden])");
  await ctx.tab(page, {shift: true});
  await after(page, () => close(/^https:..github\.com/));
  check("overview shown for a site without tabs", await visible(page, "#tabs-overview"), true);
  check("focus once the open site has no tabs", await ctx.focused(page), /^h2#tabs-sites-heading /);
  await ctx.shot(page, "open-site-has-no-tabs");
  await after(page, () => open(GITHUB));
  check("overview stays when the site is back", await visible(page, "#tabs-overview"), true);
  check("focus when the site is back", await ctx.focused(page), /^h2#tabs-sites-heading /);
  for (let presses = 0; presses < 3 && !(await ctx.focused(page)).startsWith('a "github'); presses++) {
    await ctx.tab(page);
  }
  await page.keyboard.press("Enter");
  await ctx.settle();
  check("heading of the site that came back", await ctx.focused(page), /^h2#tabs-site-heading "github\.com · 1 /);
  await ctx.tab(page, {shift: true});
  await page.keyboard.press("Enter");
  await ctx.settle();

  // The focused row goes away while another site can still be opened: Enter must not open that one.
  check("GitHub row before it goes away", await ctx.focused(page), /^a "github\.com, 1 /);
  await after(page, () => close(/^https:..github\.com/));
  check("focus after the GitHub row went away", await ctx.focused(page), /^h2#tabs-sites-heading /);
  await ctx.shot(page, "row-went-away");
  await page.keyboard.press("Enter");
  await ctx.settle();
  check("overview after Enter", await visible(page, "#tabs-overview"), true);
  check("next Tab stop", (await ctx.tab(page))[0], /^a "docs\.google\.com, 1 /);
  await after(page, () => close(/^https:..docs\.google/));
  check("focus after the last link went away", await ctx.focused(page), /^h2#tabs-sites-heading /);
  await ctx.shot(page, "last-link-went-away");

  // "All sites" from a site that is not among the ten in the list.
  await after(page, () => open(GITHUB, ...Array.from({length: 11}, (_, index) => `https://a${index + 10}.example/`)));
  const eleventh = await ctx.openExtensionPage("tabs.html#github.com", {width: 1000, height: 420});
  await watch(eleventh);
  await eleventh.waitForSelector("#tabs-site:not([hidden])");
  await quiet(eleventh);
  await eleventh.focus("#tabs-site-back");
  await eleventh.keyboard.press("Enter");
  await eleventh.waitForSelector("#tabs-overview:not([hidden])");
  check("GitHub is not listed", (await names(eleventh)).includes("github.com"), false);
  check("focus after All sites without a row", await ctx.focused(eleventh), /^h2#tabs-sites-heading /);

  // A short window: refreshes don't scroll, also when a row appears above what is on screen, and going back shows
  // the row that has the focus.
  await after(eleventh, () => close(/a1\d\.example/));
  await after(eleventh, () =>
    open(...["one", "two", "three", "four"].flatMap(path => Array(2).fill(`https://copies.example/${path}`))),
  );
  await ctx.refocus(eleventh);
  await eleventh.focus("#tabs-sites a");
  await eleventh.evaluate(() => document.querySelector("#tabs-duplicates li:nth-child(2)").scrollIntoView());
  await ctx.settle();
  const position = () =>
    eleventh.$eval("#tabs-duplicates li:nth-child(2)", row => Math.round(row.getBoundingClientRect().top));
  const place = await position();
  const scrolled = await eleventh.evaluate(() => scrollY);
  assert.ok(scrolled > 0, "the page is scrolled");
  await after(eleventh, () => open("https://b.example/"));
  check("place of the row on screen after a site was added above", await position(), place);
  await ctx.shot(eleventh, "scrolled-after-refresh");
  await after(eleventh, () => close(/b\.example/));
  check("place of the row on screen after that site left", await position(), place);
  await after(eleventh, () => close(/^https:..github\.com/));
  check("scroll position stays when the focus moves", (await eleventh.evaluate(() => scrollY)) > 0, true);
  check("focus of the row that went away off screen", await ctx.focused(eleventh), /^h2#tabs-sites-heading /);
  await after(eleventh, () => open(DOCS));
  await eleventh.focus("#tabs-sites a");
  await eleventh.keyboard.press("Enter");
  await eleventh.waitForSelector("#tabs-site:not([hidden])");
  await ctx.tab(eleventh, {shift: true});
  await eleventh.keyboard.press("Enter");
  await eleventh.waitForSelector("#tabs-overview:not([hidden])");
  await ctx.settle();
  check("Google Docs row after All sites", await ctx.focused(eleventh), /^a "docs\.google\.com, 1 /);
  check("that row is on screen", await inView(eleventh), true);
  await ctx.shot(eleventh, "all-sites-short-window");

  // The tabs cannot be read, then they can.
  await ctx.refocus(page);
  await page.focus("#tabs-sites a");
  await page.evaluate(() => (window.failReads = true));
  await after(page, () => open("https://b.example/"));
  check("focus when the tabs cannot be read", await ctx.focused(page), /^h1#tabs-title /);
  await ctx.shot(page, "tabs-not-read");
  await page.evaluate(() => (window.failReads = false));
  await after(page, () => close(/b\.example/));
  check("focus once they can", await ctx.focused(page), /^h1#tabs-title /);

  assert.deepEqual(problems, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
