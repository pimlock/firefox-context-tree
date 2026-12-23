// Text typed before the palette has loaded: it gives results by itself in every view, and keys pressed that early run
// nothing. A highlight the user moved stays on its result when the tabs arrive later. On first run the typed text
// starts the name, and only a second Enter saves it.
// Holding Ctrl+X, Shift+Delete, Shift+Backspace or Enter closes one tab at most.
// The real toolbar popup is checked only with --pref extensions.openPopupWithoutUserGesture.enabled=true
const SIZE = {width: 780, height: 580};

export default async function paletteEarlyTyping(ctx) {
  const {assert, log} = ctx;
  const failures = [];
  const check = (name, actual, expected) => {
    log(name, actual);
    try {
      assert.deepEqual(actual, expected);
    } catch {
      failures.push({name, actual, expected});
    }
  };
  const settings = await ctx.openExtensionPage("options.html");
  const names = async () => (await ctx.call(settings, "context.list")).map(({name}) => name);
  // Keeps the background busy, so the next palette stays on Loading… for a while.
  const keepBusy = () =>
    settings.evaluate(() => {
      for (let i = 0; i < 8000; i++)
        browser.runtime.sendMessage({v: 1, method: "context.list", params: {}}).catch(() => {});
    });
  const state = page =>
    page.evaluate(() => ({
      scope: document.querySelector("#scopes [aria-selected=true]")?.dataset.scope ?? null,
      text: document.querySelector("#search").value,
      first: document.querySelector("#results [role=option] .label")?.textContent ?? null,
      empty: document.querySelector("#results .empty")?.textContent ?? null,
      step: document.body.dataset.step ?? null,
    }));
  const isLoading = page =>
    page.evaluate(() => document.querySelector("#status").textContent === browser.i18n.getMessage("loading"));
  const loaded = page =>
    page.waitForFunction(
      () =>
        document.querySelector("#status").textContent !== browser.i18n.getMessage("loading") &&
        document.querySelector("#results > li"),
    );

  // ---- First run
  await keepBusy();
  let page = await ctx.openExtensionPage("contexts.html", SIZE);
  await page.type("#search", "work");
  await page.keyboard.press("Enter");
  check("first run: typed while it was loading", await isLoading(page), true);
  await ctx.shot(page, "first-run-still-loading");
  await loaded(page);
  await ctx.settle(300);
  check("first run: an early Enter opens nothing", (await state(page)).step, null);
  await page.keyboard.press("Enter");
  await ctx.settle();
  check(
    "first run: the typed text starts the name",
    [(await state(page)).step, (await state(page)).text],
    ["rename", "work"],
  );
  check(
    "and is selected",
    await page.$eval("#search", field => field.value.slice(field.selectionStart, field.selectionEnd)),
    "work",
  );
  assert.match(await ctx.focused(page), /^input#search/);
  await ctx.shot(page, "first-run-name");
  await page.$eval("#search", field => {
    for (const init of [{isComposing: true}, {repeat: true}])
      field.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true, cancelable: true, ...init}));
  });
  await ctx.settle(300);
  check("composing and holding Enter name nothing", await names(), []);
  await page.keyboard.press("Escape");
  await ctx.settle();
  check("Esc returns to the typed text", (await state(page)).text, "work");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await ctx.settle();
  check("with nothing typed the field is empty", [(await state(page)).step, (await state(page)).text], ["rename", ""]);
  await ctx.shot(page, "first-run-name-empty");
  await page.keyboard.press("Escape");
  await page.keyboard.type("Trip");
  await page.keyboard.press("Enter");
  await ctx.settle();
  check("nothing is named before the second Enter", await names(), []);
  await page.keyboard.press("Enter");
  await ctx.settle(500);
  check("the second Enter names the window", await names(), ["Trip"]);

  // ---- Every view
  await ctx.openTab(ctx.pageUrl("Trip plans"));
  const command = await settings.evaluate(() => browser.i18n.getMessage("settingsTitle"));
  const views = [
    ["", "trip", "contexts", "Trip"],
    ["", "#trip plans", "tabs", "Trip plans"],
    ["", `>${command}`, "commands", command],
    ["#all", "trip", "all", "Trip"],
    ["#tabs", "trip plans", "tabs", "Trip plans"],
    ["#commands", command, "commands", command],
    ["#contexts", "trip", "contexts", "Trip"],
  ];
  for (const [hash, text, scope, first] of views) {
    await keepBusy();
    page = await ctx.openExtensionPage(`contexts.html${hash}`, SIZE);
    await page.type("#search", text);
    await page.keyboard.press("Enter");
    check(`typed ${text} while it was loading`, await isLoading(page), true);
    const early = await state(page);
    await loaded(page);
    await page
      .waitForFunction(() => document.querySelector("#results [role=option]"), {timeout: 10000})
      .catch(() => {});
    await ctx.settle(300);
    const after = await state(page);
    check(
      `${hash || "toolbar"} ${text}`,
      {
        early: [early.first, early.empty],
        scope: after.scope,
        first: after.first,
        step: after.step,
      },
      {early: [null, null], scope, first, step: null},
    );
    if (text.startsWith("#")) await ctx.shot(page, "typed-early-tabs");
    await page.close();
  }

  // ---- Tabs that arrive after the rest: the background holds back its reply until `release`.
  const hold = () =>
    settings.evaluate(() => {
      const background = browser.extension.getBackgroundPage();
      const read = background.paletteTabs;
      const released = new Promise(resolve => {
        window.release = resolve;
      });
      background.paletteTabs = async (...args) => {
        await released;
        background.paletteTabs = read;
        return read(...args);
      };
    });
  const release = async () => {
    await settings.evaluate(() => window.release());
    await page.waitForFunction(() => document.querySelector("#results [data-kind=tab]"));
    await ctx.settle();
  };
  const highlighted = () => page.$eval("#results [aria-selected=true] .label", label => label.textContent);
  const inView = () =>
    page.evaluate(() => {
      const row = document.querySelector("#results [aria-selected=true]").getBoundingClientRect();
      const list = document.querySelector("#results").getBoundingClientRect();
      return row.top >= list.top && row.bottom <= list.bottom;
    });
  for (const keys of [["ArrowDown", "ArrowDown"], []]) {
    await hold();
    page = await ctx.openExtensionPage("contexts.html#all", SIZE);
    await page.waitForSelector("#results [role=option]");
    if (!keys.length) await page.type("#search", "plans");
    for (const key of keys) await page.keyboard.press(key);
    await ctx.settle();
    const before = keys.length ? await highlighted() : "Trip plans";
    if (keys.length) await ctx.shot(page, "highlight-before-tabs");
    await release();
    check(
      keys.length ? "a moved highlight stays on its result" : "otherwise the best match is highlighted",
      [await highlighted(), await inView()],
      [before, true],
    );
    assert.match(await ctx.focused(page), /^input#search/);
    if (keys.length) await ctx.shot(page, "highlight-after-tabs");
    await page.close();
  }

  // ---- Keys that close, held: from before loading, then on a result, then pressed again
  const webTabs = () =>
    settings.evaluate(async () =>
      (await browser.tabs.query({}))
        .map(tab => tab.title)
        .filter(title => title.startsWith("Web "))
        .sort(),
    );
  for (let i = 1; i <= 11; i++) await ctx.openTab(ctx.pageUrl(`Web ${i}`));
  await ctx.settle(500);
  // Every further `down` without an `up` is a key repeat, as from a key that is held.
  const repeat = async (key, times) => {
    for (let i = 0; i < times; i++) {
      await page.keyboard.down(key);
      await ctx.settle(30);
    }
  };
  const listed = () => page.$$eval("#results [role=option]", rows => rows.length);
  let left = 11;
  for (const [modifier, key] of [
    ["Control", "x"],
    ["Shift", "Delete"],
    ["Shift", "Backspace"],
  ]) {
    const name = `${modifier}+${key}`;
    await keepBusy();
    page = await ctx.openExtensionPage("contexts.html#tabs", SIZE);
    await page.type("#search", "web");
    await page.evaluate(() => {
      window.repeats = 0;
      addEventListener("keydown", event => (window.repeats += event.repeat ? 1 : 0), true);
    });
    await page.keyboard.down(modifier);
    await page.keyboard.down(key);
    check(`${name} held while it was loading`, await isLoading(page), true);
    for (let i = 0; i < 400 && !(await page.$("#results [role=option]")); i++) await repeat(key, 1);
    await repeat(key, 20);
    assert.ok((await page.evaluate(() => window.repeats)) >= 20, "the key repeats");
    await page.keyboard.up(key);
    await ctx.settle(300);
    check(`${name} held since before loading closes nothing`, (await webTabs()).length, left);
    await ctx.shot(page, `held-${key.toLowerCase()}-from-loading`);

    // Shift+Backspace edits the text, and closes only once the field is empty.
    await page.$eval("#search", field => field.select());
    await page.keyboard.up(modifier);
    await page.keyboard.type("web");
    await ctx.settle();
    await page.keyboard.down(modifier);
    await repeat(key, 20);
    await page.keyboard.up(key);
    await ctx.settle(300);
    if (key === "Backspace") {
      check("Shift+Backspace held deletes the text and closes nothing", (await webTabs()).length, left);
      await page.keyboard.up(modifier);
      // Tabs are listed by when they were last viewed, so a web tab is first once this page's own row is not.
      while (!(await highlighted()).startsWith("Web ")) await page.keyboard.press("ArrowDown");
      await page.keyboard.down(modifier);
      await repeat(key, 20);
      await page.keyboard.up(key);
      await ctx.settle(300);
    }
    left--;
    check(
      `${name} held on a result closes only that one`,
      [(await webTabs()).length, key === "Backspace" || (await listed())],
      [left, key === "Backspace" || left],
    );
    assert.match(await ctx.focused(page), /^input#search/);
    await page.keyboard.press(key);
    await ctx.settle(300);
    left--;
    check(`${name} pressed again closes the next`, [(await webTabs()).length], [left]);
    await page.keyboard.up(modifier);

    // Enter on Close tab, in the tab's actions.
    if (key === "Backspace") {
      await page.keyboard.type("web");
      await ctx.settle();
    }
    await page.keyboard.press("ArrowRight");
    await page.waitForSelector("body[data-step=actions]");
    const closeTab = await page.evaluate(() => browser.i18n.getMessage("menuCloseTab"));
    await page.keyboard.type(closeTab);
    await ctx.settle();
    // "Close branch" matches too, when the tab has children.
    for (let i = 0; i < 5 && (await highlighted()) !== closeTab; i++) await page.keyboard.press("ArrowDown");
    assert.equal(await highlighted(), closeTab);
    await repeat("Enter", 20);
    await page.keyboard.up("Enter");
    await ctx.settle(300);
    left--;
    check(`Enter held on Close tab closes only that one (${name})`, (await webTabs()).length, left);
    await page.close();
  }

  // ---- The real toolbar popup, driven from an extension page
  const popup = await settings.evaluate(async () => {
    const wait = ms => new Promise(done => setTimeout(done, ms));
    const {id} = await browser.windows.getCurrent();
    for (let i = 0; i < 8000; i++)
      browser.runtime.sendMessage({v: 1, method: "context.list", params: {}}).catch(() => {});
    try {
      await browser.browserAction.openPopup({windowId: id});
    } catch (error) {
      return {skipped: error.message};
    }
    let view;
    let field;
    for (let i = 0; i < 500 && !field?.onkeydown; i++) {
      await wait(10);
      [view] = browser.extension.getViews({type: "popup"});
      field = view?.document.querySelector("#search");
    }
    if (!field?.onkeydown) return {skipped: "the popup did not open"};
    const status = view.document.querySelector("#status");
    const loading = browser.i18n.getMessage("loading");
    field.value = "#trip plans";
    field.dispatchEvent(new view.Event("input"));
    field.dispatchEvent(new view.KeyboardEvent("keydown", {key: "Enter", bubbles: true, cancelable: true}));
    const early = status.textContent === loading;
    for (let i = 0; i < 1000 && !view.document.querySelector("#results [role=option]"); i++) await wait(10);
    await wait(300);
    const open = browser.extension.getViews({type: "popup"}).length === 1;
    const first = view.document.querySelector("#results [role=option] .label")?.textContent;
    view.close();
    return {early, open, first};
  });
  if (popup.skipped) log("toolbar popup not checked", popup.skipped);
  else check("the toolbar popup", popup, {early: true, open: true, first: "Trip plans"});

  assert.deepEqual(failures, []);
}
