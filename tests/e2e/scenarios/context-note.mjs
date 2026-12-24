// The context's note in the sidebar: the note button opens it under the toolbar, the pencil beside it edits it, and
// Always show notes keeps it open. Links in context, tab and group notes open a tab. Works with --locale pl.
export default async function contextNote(ctx) {
  const {assert, log} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const until = async (label, check) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await check()) return;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${label}`);
  };
  const label = key => sidebar.evaluate(`t(${JSON.stringify(key)})`);
  const shown = () => sidebar.$eval("#context-note-view", view => view.checkVisibility());
  const urls = () =>
    sidebar.evaluate(async () => (await browser.tabs.query({currentWindow: true})).map(tab => tab.url));
  const [plan, review, spec] = ["Plan", "Review", "Spec"].map(title => ctx.pageUrl(title));

  await ctx.call(sidebar, "context.bind", {windowId, name: "Billing migration"});
  const params = {windowId, active: false};
  const work = await ctx.call(sidebar, "tab.open", {...params, url: ctx.pageUrl("Pull request")});
  const grouped = await ctx.call(sidebar, "tab.open", {...params, url: ctx.pageUrl("Grouped")});
  const {id: groupId} = await ctx.call(sidebar, "group.create", {windowId, tabIds: [grouped.id], title: "Docs"});
  await ctx.call(sidebar, "tab.note.set", {windowId, tabId: work.id, note: `Waiting on ${review}.`});
  await ctx.call(sidebar, "group.note.set", {windowId, groupId, note: `Spec: ${spec}`});
  await sidebar.waitForFunction(() => !document.querySelector("#context-note").disabled);

  // Without a note the button writes one; keyboard only.
  await sidebar.focus("#context-note");
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForSelector("#note-dialog[open]");
  await sidebar.type("#tab-note", `Ship before Friday.\nPlan: ${plan}`);
  await sidebar.click("#save-note");
  await sidebar.waitForSelector("#context-note.has-note");
  assert.equal(await shown(), false, "a new note stays behind its button, like a tab's");
  await ctx.shot(sidebar, "closed");

  await sidebar.focus("#context-note");
  await sidebar.keyboard.press("Enter");
  assert.equal(await shown(), true);
  assert.match(await ctx.focused(sidebar), /^button#context-note/);
  await ctx.shot(sidebar, "open-dark");
  await ctx.colorScheme(sidebar, "light");
  await ctx.shot(sidebar, "open-light");
  await ctx.colorScheme(sidebar, "dark");

  // Tab reaches the link and the pencil; Enter follows the link.
  const stops = await ctx.tab(sidebar, {times: 6});
  log("Tab from the note button", stops);
  assert.ok(
    stops.some(stop => /^a/.test(stop)),
    "the link is a Tab stop",
  );
  assert.ok(stops.some(stop => /^button#edit-context-note/.test(stop)));
  await sidebar.focus("#context-note-text a");
  await sidebar.keyboard.press("Enter");
  await until("context link opened", async () => (await urls()).includes(plan));
  assert.match(await sidebar.evaluate(() => location.pathname), /sidebar\.html/, "the sidebar itself stays");
  assert.equal((await urls()).filter(url => url === plan).length, 1, "one tab for one press");
  await ctx.refocus(sidebar);

  // Emptying the note from the pencil gives the focus to the note button.
  await sidebar.click("#edit-context-note");
  await sidebar.waitForSelector("#note-dialog[open]");
  await sidebar.$eval("#tab-note", input => {
    input.value = "";
  });
  await sidebar.click("#save-note");
  await until("note gone", async () => !(await shown()));
  assert.match(await ctx.focused(sidebar), /^button#context-note/);
  const long = Array.from({length: 40}, (_, line) => `Line ${line + 1}`).join("\n");
  const contextId = await sidebar.evaluate("savedContextId");
  await ctx.call(sidebar, "context.note.set", {contextId, note: `Plan: ${plan}\n${long}`});

  await sidebar.evaluate(() => browser.storage.local.set({"sidebarAlwaysShowNotes.v1": true}));
  await until("every note shows", async () => {
    const notes = await sidebar.$$eval(
      "#tree .note-preview",
      list => list.filter(note => note.checkVisibility()).length,
    );
    return (await shown()) && notes === 2;
  });
  assert.equal(await sidebar.$eval("#context-note", button => button.checkVisibility()), false);
  const text = await sidebar.$eval("#context-note-text", ({clientHeight, scrollHeight}) => ({
    clientHeight,
    scrollHeight,
  }));
  assert.ok(text.scrollHeight > text.clientHeight && text.clientHeight <= 160, "a long note scrolls");
  await ctx.shot(sidebar, "always-long");

  const active = () =>
    sidebar.evaluate(async () => (await browser.tabs.query({currentWindow: true, active: true}))[0].url);
  const before = await active();
  await sidebar.click(`#tree [data-tab-id="${work.id}"] .note-link`, {button: "middle"});
  await until("tab link opened", async () => (await urls()).includes(review));
  assert.equal(await active(), before, "a middle click opens the link in the background");
  assert.equal((await urls()).filter(url => url === review).length, 1, "and only once");
  const tree = await ctx.call(sidebar, "tree.get", {windowId});
  assert.equal(tree.find(tab => tab.url === review).parentId, work.id, "the page goes under the note's tab");
  await sidebar.click(`#tree .group-row .note-link`);
  await until("group link opened", async () => (await active()) === spec);
  const after = await ctx.call(sidebar, "tree.get", {windowId});
  assert.equal(after.find(tab => tab.url === spec).groupId, groupId, "the page joins the group");
  await ctx.refocus(sidebar);
  await ctx.shot(sidebar, "links-opened");

  await ctx.contextMenu(sidebar, "#new-tab");
  await sidebar.waitForSelector("#tab-menu:not([hidden])");
  const menu = await sidebar.$$eval("#tab-menu > button", items => items.map(item => item.textContent));
  log("window menu", menu);
  assert.ok(menu.includes(await label("contextNoteOpenLink")));
  await ctx.shot(sidebar, "window-menu");
  await sidebar.keyboard.press("Escape");

  const narrow = await ctx.openExtensionPage("sidebar.html", {width: 200, height: 520});
  await narrow.waitForFunction(() => document.querySelector("#context-note-view").checkVisibility());
  assert.equal(
    await narrow.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth),
    false,
    "nothing scrolls sideways",
  );
  await ctx.shot(narrow, "narrow");
}
