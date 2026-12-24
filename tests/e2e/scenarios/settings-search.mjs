// Settings' search finds every setting by the title it shows, typed with the keyboard, and shows its row. A word that
// is only inside a title on Tools and agents finds that page when nothing else matches, and else adds nothing.
export default async function settingsSearch(ctx) {
  const {assert, log} = ctx;
  const settings = await ctx.openExtensionPage("options.html", {width: 1100, height: 900});
  const polish = (await settings.evaluate(() => document.documentElement.lang)) === "pl";
  const bridge = state =>
    settings.waitForFunction(value => document.querySelector("#settings-main").dataset.bridge === value, {}, state);
  await bridge("off");
  await settings.click("#bridge-enabled");
  await bridge("connected");

  const panes = () =>
    settings.$$eval(".pane", items => items.filter(item => item.checkVisibility()).map(item => item.id));
  const search = async text => {
    await settings.focus("#settings-search");
    await settings.keyboard.press("Escape");
    await settings.keyboard.type(text);
    assert.match(await ctx.focused(settings), /^input#settings-search/, "typing stays in the field");
  };

  // The titles as each page shows them, with the tools connected.
  const titles = [];
  for (const id of ["appearance", "tabs", "search", "shortcuts", "tools"]) {
    await settings.click(`.settings-nav a[href="#${id}"]`);
    await settings.waitForFunction(pane => !document.getElementById(pane).hidden, {}, id);
    const shown = await settings.$$eval(`#${id} [data-search]`, rows =>
      rows.flatMap(row => {
        const found = [...row.querySelectorAll("strong, h2, summary")].filter(item => item.checkVisibility());
        return (found.length ? found : [row.querySelector("span")]).map(item => item.textContent.trim());
      }),
    );
    titles.push(...shown.map(title => ({id, title})));
  }
  const missing = [];
  for (const {id, title} of titles) {
    await search(title);
    const visible = await settings.$$eval(
      ".pane [data-search] :is(strong, h2, summary, span)",
      (items, text) => items.some(item => item.checkVisibility() && item.textContent.trim() === text),
      title,
    );
    if (!visible || !(await panes()).includes(id)) missing.push(title);
  }
  log("titles", titles);
  log("not found", missing);

  const name = await settings.$eval("#bridge-heading", item => item.textContent);
  await search(name);
  await ctx.shot(settings, "connection-switch");
  assert.deepEqual(missing, []);
  assert.deepEqual(await panes(), ["tools"]);
  assert.equal(await settings.$eval("#bridge-enabled", input => input.checkVisibility()), true);

  // The page's switch is reached and used with the keyboard.
  await settings.evaluate(() => browser.runtime.sendMessage({bridge: "disconnect"}));
  await bridge("off");
  assert.deepEqual(await panes(), ["tools"], "it is also found while the connection is off");
  await ctx.settle();
  await ctx.shot(settings, "connection-off");
  let focused = "";
  for (let presses = 0; presses < 20 && !focused.startsWith("input#bridge-enabled"); presses++) {
    [focused] = await ctx.tab(settings);
    assert.doesNotMatch(focused, /^body/);
  }
  assert.match(focused, /^input#bridge-enabled/);
  await settings.keyboard.press("Space");
  await bridge("connected");

  await search(polish ? "każde" : "short");
  log("a word inside a title", await panes());
  assert.ok((await panes()).length);
  assert.ok(!(await panes()).includes("tools"));
  await ctx.shot(settings, "word-inside-a-title");

  const empty = () => ctx.text(settings, "#settings-empty");
  const inside = polish
    ? ["wszystko przez", "kolejne", "narzędziom na tym", "narzedziom na tym"]
    : ["approvals", "another", "use Context Tree"];
  for (const text of inside) {
    await search(text);
    log(`only inside a title: ${text}`, await panes());
    assert.deepEqual(await panes(), ["tools"], text);
    assert.equal(await empty(), "", text);
  }
  await ctx.shot(settings, "only-inside-a-title");
  for (const text of ["alfred", "another zzz"]) {
    await search(text);
    assert.deepEqual(await panes(), [], text);
    assert.notEqual(await empty(), "", text);
  }
  await ctx.shot(settings, "no-match");
  assert.deepEqual(ctx.consoleErrors, []);
}
