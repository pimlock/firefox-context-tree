// Modal dialogs are fully keyboard operable (issue #35): focus starts inside, Tab and Shift+Tab stay
// inside, Enter activates, Esc cancels and returns focus to where it came from.
const focused = page =>
  page.evaluate(() => {
    const node = document.activeElement;
    return node?.id || node?.textContent?.trim() || node?.tagName;
  });
const openDialog = page => page.evaluate(() => document.querySelector("dialog[open]")?.id ?? null);

async function tabs(page, count, shift = false) {
  const seen = [];
  if (shift) await page.keyboard.down("Shift");
  for (let i = 0; i < count; i++) {
    await page.keyboard.press("Tab");
    seen.push(await focused(page));
  }
  if (shift) await page.keyboard.up("Shift");
  return seen;
}

async function savedContext(ctx, page, name) {
  const windowId = await page.evaluate(() =>
    browser.windows.create({url: "https://example.invalid/"}).then(win => win.id),
  );
  await ctx.settle(800);
  await ctx.call(page, "context.park", {windowId, name});
}

async function paletteDialogs(ctx) {
  const {assert} = ctx;
  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await savedContext(ctx, palette, "Old project");
  await savedContext(ctx, palette, "Scratch");
  palette.reload().catch(() => {});
  await ctx.settle(1500);
  await palette.waitForFunction(() => document.querySelector("#status")?.textContent !== "Loading…");

  await palette.type("#search", "Old project");
  await ctx.settle();
  await palette.keyboard.press("ArrowRight");
  await palette.type("#search", "Delete");
  await ctx.settle();
  await palette.keyboard.press("Enter");
  await ctx.settle();
  assert.equal(await openDialog(palette), "park-dialog");
  assert.equal(await focused(palette), "Cancel", "focus starts on the safe choice");
  await ctx.shot(palette, "palette-delete-confirm-cancel-focused");

  assert.deepEqual(await tabs(palette, 4), ["park-confirm", "Cancel", "park-confirm", "Cancel"]);
  assert.deepEqual(await tabs(palette, 3, true), ["park-confirm", "Cancel", "park-confirm"]);
  await ctx.shot(palette, "palette-delete-confirm-delete-focused");

  await palette.keyboard.press("Escape");
  await ctx.settle();
  assert.equal(await openDialog(palette), null);
  assert.equal(await focused(palette), "search", "Esc returns focus to the search field");
  let names = (await ctx.call(palette, "context.list")).map(context => context.name);
  assert.ok(names.includes("Old project"), "Esc keeps the context");
  await ctx.shot(palette, "palette-after-esc");

  await palette.keyboard.press("Escape");
  await palette.evaluate(() => {
    const search = document.querySelector("#search");
    search.value = "";
    search.dispatchEvent(new Event("input"));
  });
  await palette.type("#search", "Scratch");
  await ctx.settle();
  await palette.keyboard.press("ArrowRight");
  await palette.type("#search", "Delete");
  await ctx.settle();
  await palette.keyboard.press("Enter");
  await ctx.settle();
  assert.equal(await openDialog(palette), "park-dialog");
  assert.equal(await focused(palette), "Cancel");
  await palette.keyboard.press("Tab");
  assert.equal(await focused(palette), "park-confirm");
  await palette.keyboard.press("Enter");
  await ctx.settle(800);
  assert.equal(await openDialog(palette), null);
  assert.equal(await focused(palette), "search");
  assert.match(await ctx.text(palette, "#status"), /Scratch/);
  names = (await ctx.call(palette, "context.list")).map(context => context.name);
  assert.ok(!names.includes("Scratch"), "Enter on Delete permanently deletes the context");
  await ctx.shot(palette, "palette-after-delete");
}

async function sidebarMenuItem(ctx, page, label) {
  await page.focus("#tree [role=treeitem]");
  // WebDriver BiDi has no ContextMenu key; dispatch the event that key (or Shift+F10) produces.
  await page.evaluate(() =>
    document.activeElement.dispatchEvent(new MouseEvent("contextmenu", {bubbles: true, cancelable: true})),
  );
  await ctx.settle();
  for (let i = 0; i < 20 && !(await focused(page)).startsWith(label); i++) await page.keyboard.press("ArrowDown");
  ctx.assert.ok((await focused(page)).startsWith(label), `menu has ${label}`);
  await page.keyboard.press("Enter");
  await ctx.settle(500);
}

async function sidebarDialogs(ctx) {
  const {assert} = ctx;
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  await sidebar.waitForSelector("#tree [role=treeitem]");
  await sidebar.click("#rename");
  await sidebar.type("#name", "Main");
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForFunction(() => document.querySelector("#context-name").textContent === "Main");
  await ctx.settle(500);

  await sidebarMenuItem(ctx, sidebar, "Move tab to");
  assert.equal(await openDialog(sidebar), "move-dialog");
  assert.equal(await focused(sidebar), "move-search");
  assert.deepEqual(await tabs(sidebar, 5), [
    "move-children",
    "cancel-move",
    "move-submit",
    "move-search",
    "move-children",
  ]);
  assert.deepEqual(await tabs(sidebar, 5, true), [
    "move-search",
    "move-submit",
    "cancel-move",
    "move-children",
    "move-search",
  ]);
  await ctx.shot(sidebar, "sidebar-move-dialog");
  await sidebar.keyboard.press("Escape");
  await ctx.settle();
  assert.equal(await openDialog(sidebar), null);
  assert.equal(await sidebar.evaluate(() => document.activeElement.getAttribute("role")), "treeitem");

  await sidebarMenuItem(ctx, sidebar, "Add note");
  assert.equal(await openDialog(sidebar), "note-dialog");
  assert.equal(await focused(sidebar), "tab-note");
  await sidebar.keyboard.type("Keyboard note");
  assert.deepEqual(await tabs(sidebar, 3), ["cancel-note", "save-note", "tab-note"]);
  assert.deepEqual(await tabs(sidebar, 2, true), ["save-note", "cancel-note"]);
  await sidebar.keyboard.press("Tab");
  assert.equal(await focused(sidebar), "save-note");
  await ctx.shot(sidebar, "sidebar-note-dialog");
  await sidebar.keyboard.press("Enter");
  await ctx.settle(800);
  assert.equal(await openDialog(sidebar), null);
  const windowId = await sidebar.evaluate(() => browser.windows.getCurrent().then(win => win.id));
  const tree = await ctx.call(sidebar, "tree.get", {windowId});
  assert.ok(
    tree.some(tab => tab.note === "Keyboard note"),
    "Enter on Save note saves the note",
  );
  await ctx.shot(sidebar, "sidebar-note-saved");

  await sidebarMenuItem(ctx, sidebar, "Edit note");
  assert.equal(await openDialog(sidebar), "note-dialog");
  assert.equal(await focused(sidebar), "tab-note");
  const mac = await sidebar.evaluate(() => /Mac/.test(navigator.platform));
  assert.deepEqual(
    await sidebar.evaluate(() => [...document.querySelectorAll("#save-note-key .key")].map(cap => cap.textContent)),
    mac ? ["⌘", "↵"] : ["Ctrl", "↵"],
  );
  await sidebar.keyboard.press("End");
  await sidebar.keyboard.press("Enter");
  await sidebar.keyboard.type("Second line");
  await ctx.shot(sidebar, "sidebar-note-shortcut-hint");
  assert.equal(await openDialog(sidebar), "note-dialog", "plain Enter adds a line instead of saving");
  assert.deepEqual(
    await sidebar.evaluate(() =>
      ["cancel-note", "save-note"].map(id => document.getElementById(id).getBoundingClientRect().height),
    ),
    await sidebar.evaluate(() => {
      const {height} = document.getElementById("cancel-note").getBoundingClientRect();
      return [height, height];
    }),
    "Save note with its keycap is as tall as Cancel",
  );
  await sidebar.keyboard.press("Tab");
  assert.equal(await focused(sidebar), "cancel-note");
  const modifier = mac ? "Meta" : "Control";
  await sidebar.keyboard.down(modifier);
  await sidebar.keyboard.press("Enter");
  await sidebar.keyboard.up(modifier);
  await ctx.settle(800);
  assert.equal(await openDialog(sidebar), null);
  const edited = await ctx.call(sidebar, "tree.get", {windowId});
  assert.ok(
    edited.some(tab => tab.note === "Keyboard note\nSecond line"),
    `${modifier}+Enter saves the note even with Cancel focused`,
  );

  await sidebar.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.id = "non-modal";
    dialog.innerHTML = "<button id='only'>Only</button>";
    document.body.append(dialog);
    dialog.show();
    document.getElementById("only").focus();
  });
  await sidebar.keyboard.press("Tab");
  assert.notEqual(await focused(sidebar), "only", "a non-modal dialog does not trap Tab");
  await sidebar.evaluate(() => document.getElementById("non-modal").remove());
}

export default async function dialogKeyboard(ctx) {
  await ctx.openTab("data:text/html,<title>Alpha page</title>alpha");
  await paletteDialogs(ctx);
  await sidebarDialogs(ctx);
  ctx.assert.deepEqual(ctx.consoleErrors, []);
}
