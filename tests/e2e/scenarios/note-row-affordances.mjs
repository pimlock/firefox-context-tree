// A note shown in its row acts like the rest of the row: pointer cursor, the row's tooltip, no text selection, and a
// drag can start from it. Headless Firefox fires dragstart and dragover but never drop, so this checks that a drag
// from the note starts and highlights a drop target; the drop itself is covered by the unit tests and the desktop.
export default async function noteRowAffordances(ctx) {
  const {assert, log} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const opened = {};
  for (const title of ["Hosting quotes", "Mail", "Calendar"]) {
    opened[title] = await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl(title), active: false});
  }
  const until = async (label, check) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await check()) return;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${label}`);
  };
  await until("titles loaded", async () => {
    const text = await ctx.text(sidebar, "#tree");
    return Object.keys(opened).every(title => text.includes(title));
  });
  await ctx.call(sidebar, "tab.note.set", {
    windowId,
    tabId: opened["Hosting quotes"].id,
    note: "Compare before Friday",
  });
  await sidebar.evaluate(() => browser.storage.local.set({"sidebarAlwaysShowNotes.v1": true}));
  const note = `#tree [data-tab-id="${opened["Hosting quotes"].id}"] > .row > .note-preview`;
  await until("note shown", () => sidebar.$eval(note, el => !!el.offsetParent).catch(() => false));

  const look = await sidebar.$eval(note, el => {
    const style = getComputedStyle(el);
    return {
      cursor: style.cursor,
      userSelect: style.userSelect,
      draggable: el.draggable,
      sameTooltip: el.title !== "" && el.title === el.parentElement.querySelector(".tab").title,
    };
  });
  log("note look", look);
  assert.deepEqual(look, {cursor: "pointer", userSelect: "none", draggable: true, sameTooltip: true});

  const box = await sidebar.$eval(note, el => {
    const {left, top, width, height} = el.getBoundingClientRect();
    return {x: left + width / 2, y: top + height / 2};
  });
  await sidebar.mouse.click(box.x, box.y, {clickCount: 3});
  assert.equal(await sidebar.evaluate(() => String(getSelection())), "", "triple-clicking the note selects no text");

  const target = await sidebar.$eval(`#tree [data-tab-id="${opened.Calendar.id}"] > .row`, row => {
    const {left, top, width, height} = row.getBoundingClientRect();
    return {x: left + width / 2, y: top + height / 2};
  });
  await sidebar.mouse.move(box.x, box.y);
  await sidebar.mouse.down();
  await sidebar.mouse.move(target.x, target.y, {steps: 8});
  await ctx.settle(100);
  const during = await sidebar.evaluate(() => {
    const row = document.querySelector("#tree .row[data-drop-target]");
    return {dropTarget: row?.parentElement.dataset.tabId ?? null, position: row?.dataset.dropTarget ?? null};
  });
  during.dragged = await sidebar.evaluate("draggedTabId");
  log("drag from the note", during);
  await ctx.shot(sidebar, "drag-from-note");
  await sidebar.mouse.up();
  assert.deepEqual(during, {dragged: opened["Hosting quotes"].id, dropTarget: opened.Calendar.id, position: "inside"});

  assert.deepEqual(ctx.consoleErrors, []);
}
