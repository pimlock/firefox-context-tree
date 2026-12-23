// A fresh install opens the getting-started steps once, and each step is checked off when it really happened: a
// window named in the sidebar, a link opened in a new tab, a tab moved with the keyboard, a context parked. The harness
// loads the extension as a temporary add-on, which opens nothing, so this also installs it as a user does.
// Works with --locale pl, and with --pref browser.display.document_color_use=2 for forced colors.

// Installs the extension's folder for good, in place of the temporary add-on with the same ID.
async function install(ctx, version) {
  return ctx.inFirefox(`(async () => {
    const {AddonManager} = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
    Services.prefs.setBoolPref("xpinstall.signatures.required", false);
    Services.prefs.setBoolPref("extensions.webextensions.keepUuidOnUninstall", true);
    const file = path => {
      const item = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      item.initWithPath(path);
      return item;
    };
    const xpi = file(${JSON.stringify(ctx.outDir)});
    xpi.append("context-tree-${version}.xpi");
    const zip = Cc["@mozilla.org/zipwriter;1"].createInstance(Ci.nsIZipWriter);
    zip.open(xpi, 0x02 | 0x08 | 0x20);
    const add = (folder, prefix) => {
      for (const entry of folder.directoryEntries) {
        const name = prefix + entry.leafName;
        if (entry.isDirectory()) add(entry, name + "/");
        else if (name !== "manifest.json") zip.addEntryFile(name, 9, entry, false);
      }
    };
    const folder = file(${JSON.stringify(ctx.extensionDir)});
    add(folder, "");
    const manifest = JSON.parse(await IOUtils.readUTF8(PathUtils.join(folder.path, "manifest.json")));
    manifest.version = ${JSON.stringify(version)};
    const changed = file(${JSON.stringify(ctx.outDir)});
    changed.append("manifest-${version}.json");
    await IOUtils.writeUTF8(changed.path, JSON.stringify(manifest));
    zip.addEntryFile("manifest.json", 9, changed, false);
    zip.close();
    changed.remove(false);
    const id = "context-tree@pimlock.github.io";
    const old = await AddonManager.getAddonByID(id);
    if (old?.temporarilyInstalled) await old.uninstall();
    const installing = await AddonManager.getInstallForFile(xpi);
    await installing.install();
    const addon = await AddonManager.getAddonByID(id);
    xpi.remove(false);
    return [addon.version, addon.temporarilyInstalled].join(" ");
  })()`);
}

const restart = ctx =>
  ctx.inFirefox(`(async () => {
    const {AddonManager} = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
    const addon = await AddonManager.getAddonByID("context-tree@pimlock.github.io");
    await addon.disable();
    await addon.enable();
    return addon.isActive;
  })()`);

async function textZoom(ctx, page, value) {
  const tabId = await page.evaluate(async () => (await browser.tabs.getCurrent()).id);
  await ctx.inFirefox(`{
    const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const tab = ExtensionParent.apiManager.global.tabTracker.getTab(${tabId});
    tab.linkedBrowser.browsingContext.textZoom = ${value};
  }`);
  await ctx.settle(300);
}

export default async function gettingStarted(ctx) {
  const {assert, log} = ctx;
  const welcomeUrl = ctx.url("options.html#welcome");
  const stored = page => page.evaluate(async () => (await browser.storage.local.get("firstRun.v1"))["firstRun.v1"]);
  const visible = (page, selector) => page.$eval(selector, element => element.checkVisibility());
  const checked = page => page.$$eval("#welcome-steps > .done", items => items.length);
  // waitForFunction can miss a change in a tab in the background.
  const waitForChecked = async (page, count) => {
    for (let attempt = 0; attempt < 50 && (await checked(page)) !== count; attempt++) await ctx.settle(100);
    assert.equal(await checked(page), count, "steps checked off");
  };
  const open = page => page.$$eval("#welcome-steps details", items => items.map(item => item.open).indexOf(true));
  const welcomePages = page =>
    page.evaluate(async url => (await browser.tabs.query({})).filter(tab => tab.url === url).length, welcomeUrl);
  const noSidewaysScroll = async page =>
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      "nothing scrolls sideways",
    );

  // 1. A temporary add-on opens nothing and stores nothing. The steps are there for whoever looks for them.
  const before = await ctx.openExtensionPage("options.html", {width: 1100, height: 800});
  await before.waitForFunction(() => !document.querySelector("#welcome-off").hidden);
  assert.equal(await welcomePages(before), 0);
  assert.equal(await stored(before), undefined);
  assert.equal(await visible(before, "#home-welcome"), false, "Home says nothing to people who did not ask");
  await before.click('.settings-nav a[href="#welcome"]');
  assert.equal(await visible(before, "#welcome-show"), true);
  await ctx.shot(before, "not-asked");
  await before.close();

  // 2. A fresh install opens the page once. A restart and an update do not.
  await ctx.openTab(ctx.pageUrl("Morning news"));
  log("installed", await install(ctx, "1.0.0"));
  const welcome = await ctx.openedPage(welcomeUrl, {
    ready: () => document.querySelector("#welcome-steps details[open]") !== null,
    timeout: 10000,
  });
  assert.equal(await welcome.evaluate(async () => (await browser.tabs.getCurrent()).active), true);
  assert.deepEqual(await stored(welcome), {done: []});
  assert.equal(await open(welcome), 0, "the first step is open");
  await ctx.shot(welcome, "fresh-install");
  await ctx.colorScheme(welcome, "light");
  await ctx.shot(welcome, "fresh-install-light");
  await ctx.colorScheme(welcome, "dark");
  await ctx.call(welcome, "first-run.set", {tabs: true});
  await waitForChecked(welcome, 1);

  // Both close the extension's pages.
  assert.equal(await restart(ctx), true);
  await ctx.settle(1000);
  log("updated", await install(ctx, "1.0.1"));
  await ctx.settle(1500);
  const page = await ctx.openExtensionPage("options.html", {width: 1100, height: 900});
  await page.waitForFunction(() => !document.querySelector("#home-welcome").hidden);
  assert.equal(await welcomePages(page), 0, "neither a restart nor an update opens the page again");
  assert.deepEqual(await stored(page), {done: ["tabs"]}, "progress survives an update");
  await ctx.shot(page, "home");

  // 3. By keyboard: from Home to the steps, open another step, and uncheck the one that nothing can detect.
  await page.focus("#home-welcome");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => location.hash === "#welcome");
  assert.equal(await open(page), 0, "the step to do next is open");
  await page.focus("#welcome-steps li:nth-child(4) summary");
  await page.keyboard.press("Enter");
  assert.equal(await open(page), 3);
  const trail = await ctx.tab(page, {times: 2});
  log("tab through the step about Firefox's tabs", trail);
  assert.match(trail[0], /^a/);
  assert.match(trail[1], /^input#welcome-tabs-done/);
  await page.keyboard.press("Space");
  await waitForChecked(page, 0);
  assert.match(await ctx.focused(page), /^input#welcome-tabs-done/);

  // 4. The other steps check themselves off from the sidebar and from a web page.
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  await sidebar.waitForSelector("#rename:not(:disabled)");
  await sidebar.click("#rename");
  await sidebar.type("#name", "Morning");
  await sidebar.keyboard.press("Enter");
  await waitForChecked(page, 1);

  const news = await ctx.openTab(ctx.pageUrl("Front page"));
  await news.evaluate(href => {
    document.body.insertAdjacentHTML("beforeend", '<p><a id="story">Story</a></p>');
    document.querySelector("#story").href = href;
  }, ctx.pageUrl("Story"));
  await news.keyboard.down("Control");
  await news.click("#story");
  await news.keyboard.up("Control");
  await waitForChecked(page, 2);

  await ctx.refocus(sidebar);
  // As the step says: click a tab in the sidebar, then press its keys.
  assert.match(await page.$eval("#welcome-steps li:nth-child(3)", item => item.textContent), /AltShift↑.*AltShift↓/);
  await sidebar.click('#tree [aria-current="true"] .tab');
  await sidebar.keyboard.down("Alt");
  await sidebar.keyboard.down("Shift");
  await sidebar.keyboard.press("ArrowUp");
  await sidebar.keyboard.up("Shift");
  await sidebar.keyboard.up("Alt");
  await waitForChecked(page, 3);
  await ctx.refocus(page);
  assert.equal(await open(page), 3);
  await ctx.shot(page, "own-tabs");
  await page.focus("#welcome-tabs-done");
  await page.keyboard.press("Space");
  await waitForChecked(page, 4);
  log("focus after checking", await ctx.focused(page));
  assert.ok(await page.evaluate(() => document.activeElement.matches("#welcome-steps li:nth-child(5) summary")));
  assert.equal(await open(page), 4);
  await ctx.shot(page, "last-step");

  // 5. Hide and show, with the keyboard and the palette. Hidden steps notice nothing.
  await page.focus("#welcome-hide");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.activeElement.id === "welcome-show");
  assert.deepEqual((await stored(page)).hidden, true);
  await ctx.shot(page, "hidden");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.activeElement.matches("#welcome-steps li:nth-child(5) summary"));

  const command = async (key, expected = true) => {
    const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
    await ctx.paletteLoaded(palette);
    const label = await palette.evaluate(name => browser.i18n.getMessage(name), key);
    await palette.type("#search", label);
    await ctx.settle();
    const labels = await palette.$$eval("#results .label", items => items.map(item => item.textContent));
    assert.equal(labels.includes(label), expected, `${label}: ${labels}`);
    return palette;
  };
  const hide = await command("commandWelcomeHide");
  await ctx.shot(hide, "palette");
  await hide.keyboard.press("Enter").catch(() => {});
  await page.waitForFunction(() => !document.querySelector("#welcome-off").hidden);
  await (await command("commandWelcomeHide", false)).close();
  await page.close();
  const start = await command("welcomeNav");
  await start.keyboard.press("Enter").catch(() => {});
  const found = await ctx.openedPage(welcomeUrl, {ready: () => !document.querySelector("#welcome-off").hidden});
  await found.click("#welcome-show");
  await waitForChecked(found, 4);

  // 6. A key the user changed shows as changed, and a command without a key has words instead.
  const hints = () => found.$$eval("#welcome-steps .step-texts", items => items.map(item => item.textContent));
  const setKeys = async keys => {
    await found.evaluate(async items => {
      for (const [name, shortcut] of items) await browser.commands.update({name, shortcut});
      document.dispatchEvent(new Event("visibilitychange"));
    }, keys);
    await ctx.settle();
    return hints();
  };
  assert.match((await hints())[0], /AltK/);
  const changed = await setKeys([
    ["open-command-palette", "Alt+Shift+Y"],
    ["_execute_browser_action", ""],
  ]);
  log("changed keys", changed);
  assert.match(changed[0], /AltShiftY/);
  assert.doesNotMatch(changed[4], /AltJ|\{0\}/);
  await found.evaluate(async () => {
    for (const name of ["open-command-palette", "_execute_browser_action"]) await browser.commands.reset(name);
    document.dispatchEvent(new Event("visibilitychange"));
  });

  // In German, Alt+Shift+L opens a menu of Firefox (menu-keys.js), so the page does not teach it. Only the language that
  // Firefox reports changes here, as in menu-keys-hint.mjs.
  const setLanguage = language =>
    ctx.inFirefox(`{
      Services.locale.availableLocales = ["en-US", "${language}"];
      Services.locale.requestedLocales = ["${language}"];
      Services.locale.appLocaleAsBCP47;
    }`);
  const sidebarHint = async language => {
    assert.equal(await setLanguage(language), language);
    const localized = await ctx.openExtensionPage("options.html#welcome", {width: 1000, height: 800});
    await localized.waitForSelector("#welcome-steps details[open]");
    const withoutKey = await localized.evaluate(() => browser.i18n.getMessage("welcomeSidebarNoKey"));
    const hint = await localized.$eval("#welcome-sidebar", element => element.textContent);
    await ctx.shot(localized, `sidebar-key-${language}`);
    await localized.close();
    return {hint, withoutKey};
  };
  const german = await sidebarHint("de");
  log("German", german.hint);
  assert.equal(german.hint, german.withoutKey);
  assert.match((await sidebarHint("en-US")).hint, /AltShiftL/);
  await ctx.refocus(found);

  // 7. Narrow, and with text at 200%.
  const narrow = await ctx.openExtensionPage("options.html#welcome", {width: 420, height: 1000});
  await narrow.waitForSelector("#welcome-steps details[open]");
  for (const step of [4, 5]) {
    await narrow.$eval(`#welcome-steps li:nth-child(${step}) details`, details => {
      details.open = true;
      details.scrollIntoView({block: "end"});
    });
    await noSidewaysScroll(narrow);
    await ctx.shot(narrow, `narrow-step-${step}`);
  }
  await textZoom(ctx, narrow, 2);
  await narrow.$eval("#welcome-title", title => title.scrollIntoView());
  await noSidewaysScroll(narrow);
  await ctx.shot(narrow, "narrow-200");
  await narrow.$eval("#welcome-steps li:nth-child(5)", item => item.scrollIntoView());
  await ctx.shot(narrow, "narrow-200-park");
  await narrow.close();

  // 8. Parking closes the window with this page in it. A skipped step about Firefox's tabs does not open again.
  await ctx.call(found, "first-run.set", {tabs: false});
  const windowId = await found.evaluate(async () => (await browser.windows.getCurrent()).id);
  await ctx.refocus(sidebar);
  await sidebar.click("#park");
  await sidebar.waitForSelector("#park-dialog[open]");
  await sidebar.click("#park-confirm").catch(() => {});
  let later;
  for (let attempt = 0; attempt < 50 && !later; attempt++) {
    await ctx.settle(200);
    if (sidebar.isClosed() || !(await sidebar.evaluate(() => true).catch(() => false))) {
      later = await ctx.openExtensionPage("options.html", {width: 1100, height: 900}).catch(() => null);
    }
  }
  assert.ok(later, "the window closed");
  assert.notEqual(await later.evaluate(async () => (await browser.windows.getCurrent()).id), windowId);
  await waitForChecked(later, 4);
  await later.click('.settings-nav a[href="#welcome"]');
  assert.equal(await open(later), -1, "nothing is left that has to be done");
  await ctx.shot(later, "skipped");
  await later.click("#welcome-steps li:nth-child(4) summary");
  await later.click("#welcome-tabs-done");
  await waitForChecked(later, 5);
  assert.equal(await later.$eval("#home-welcome", row => row.hidden), true, "Home stops showing the row");
  assert.equal(await visible(later, "#welcome-complete"), true);
  assert.equal(await visible(later, "#welcome-hide"), false);
  await ctx.shot(later, "complete");
  await ctx.colorScheme(later, "light");
  await ctx.shot(later, "complete-light");
  assert.equal(await checked(later), 5);
}
