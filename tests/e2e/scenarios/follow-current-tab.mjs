// The real sidebar panel scrolls to the tab that becomes current outside it (#343): the least needed, to the row that
// holds a hidden tab, and not while the user searches, renames, edits a note, selects tabs, or has a menu open. A row
// clicked in the sidebar leaves the list where it is. The sidebar opens at the current tab.
export default async function followCurrentTab(ctx) {
  const {assert, log} = ctx;
  const control = await ctx.openExtensionPage("options.html", {width: 900, height: 700});
  const windowId = await control.evaluate(async () => (await browser.windows.getCurrent()).id);
  const titles = Array.from({length: 40}, (_, index) => `Page ${String(index + 1).padStart(2, "0")}`);
  await control.evaluate(
    async urls => {
      for (const url of urls) await browser.tabs.create({url, active: false});
    },
    titles.map(title => ctx.pageUrl(title)),
  );

  // Runs in the real panel, which the harness reaches only through another page of the extension.
  const inSidebar = (fn, ...args) =>
    control.evaluate(
      (source, values) => {
        const [view] = browser.extension.getViews({type: "sidebar"});
        return new view.Function("args", `return (${source})(...args)`)(values);
      },
      fn.toString(),
      args,
    );
  const until = async (what, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await ctx.settle(50);
    }
    assert.fail(`Timed out: ${what}`);
  };
  if (!(await control.evaluate(id => browser.sidebarAction.isOpen({windowId: id}), windowId))) {
    assert.fail("the sidebar is open at start");
  }
  const loaded = title =>
    inSidebar(
      title =>
        [...document.querySelectorAll("#tree [role=treeitem]")].some(row => row.ariaLabel?.startsWith(title)) &&
        !document.querySelector("#tree .row")?.matches(":empty"),
      title,
    );
  await until("every tab has its row", () => loaded(titles.at(-1)));

  const tabs = await ctx.call(control, "tree.get", {windowId});
  const node = title => tabs.find(tab => tab.title === title);
  const switchTo = async title => {
    await control.evaluate(id => browser.tabs.update(id, {active: true}), node(title).tabId);
    // The sidebar waits up to 300 ms for other tab events before it shows the switch.
    await ctx.settle(500);
  };
  const place = title =>
    inSidebar(id => {
      const list = document.querySelector("main");
      const row = document.querySelector(`[data-tab-id="${id}"]`)?.querySelector(".row").getBoundingClientRect();
      const {top, bottom} = list.getBoundingClientRect();
      return {
        top: list.scrollTop,
        visible: !!row && row.height > 0 && row.top >= top - 1 && row.bottom <= bottom + 1,
        scrolls: list.scrollHeight > list.clientHeight,
      };
    }, node(title).id);
  const quiet = () => ctx.settle(700);

  assert.equal((await place("Page 01")).scrolls, true);
  await quiet();
  await switchTo("Page 40");
  const bottom = await place("Page 40");
  log("last tab", bottom);
  assert.equal(bottom.visible, true, "the last tab's row is visible");
  await switchTo("Page 38");
  assert.deepEqual(await place("Page 38"), bottom, "a visible row moves nothing");
  await switchTo("Page 02");
  const second = await place("Page 02");
  assert.equal(second.visible, true, "back up");
  assert.ok(second.top > 0, "only as far as needed");
  await ctx.call(control, "tab.previous", {windowId});
  await until("Go to previous tab shows its row", async () => (await place("Page 38")).visible);

  // A folded branch at the other end of the list.
  await ctx.call(control, "tab.place", {
    windowId,
    tabId: node("Page 03").id,
    targetId: node("Page 02").id,
    position: "inside",
  });
  await ctx.call(control, "tab.fold", {windowId, tabId: node("Page 02").id, folded: true});
  await until("the branch folds", () =>
    inSidebar(id => !document.querySelector(`#tree [data-tab-id="${id}"]`), node("Page 03").id),
  );
  assert.equal((await place("Page 02")).visible, false);
  await switchTo("Page 03");
  assert.equal((await place("Page 02")).visible, true, "the folded parent's row shows");
  assert.equal(await inSidebar(id => window.rowVisible(id), node("Page 03").id), false, "and it stays folded");

  // The list keeps its place while the user does something in it, at the top with the last tab becoming current.
  const top = async () => (await place("Page 02")).top;
  const states = {
    search: [
      () => {
        const filter = document.querySelector("#filter");
        filter.value = "page";
        filter.dispatchEvent(new Event("input"));
      },
      () => {
        const filter = document.querySelector("#filter");
        filter.value = "";
        filter.dispatchEvent(new Event("input"));
      },
    ],
    rename: [() => document.querySelector("#rename").click(), () => document.querySelector("#cancel-rename").click()],
    menu: [
      id => {
        const row = document.querySelector(`[data-tab-id="${id}"] .row`);
        row.dispatchEvent(new MouseEvent("contextmenu", {bubbles: true, cancelable: true, clientX: 60, clientY: 300}));
      },
      () => window.closeTabMenu(),
    ],
    selection: [
      () => {
        window.toggleSelectionMode();
        for (const row of [...document.querySelectorAll("#tree .tab")].slice(0, 2)) row.click();
      },
      () => window.toggleSelectionMode(),
    ],
    note: [
      id => {
        const key = {key: "i", code: "KeyI", ctrlKey: true, bubbles: true, cancelable: true};
        document.querySelector(`[data-tab-id="${id}"]`).dispatchEvent(new KeyboardEvent("keydown", key));
      },
      () => document.querySelector("#cancel-note").click(),
      () => document.querySelector("#note-dialog").open,
    ],
  };
  for (const [name, [start, end, stays]] of Object.entries(states)) {
    await switchTo("Page 02");
    await inSidebar(start, node("Page 04").id);
    await quiet();
    if (stays) await until(`${name} is open`, () => inSidebar(stays));
    const before = await top();
    await switchTo("Page 40");
    await quiet();
    assert.equal(await top(), before, `the list stays during: ${name}`);
    if (name === "menu") assert.equal(await inSidebar(() => document.querySelector("#tab-menu").hidden), false);
    await inSidebar(end);
    await quiet();
    // Without the search the list has other rows, so its place says nothing.
    if (name !== "search") assert.equal(await top(), before, `and after: ${name}`);
    log(name, before);
  }

  // A click on a row that shows only in part.
  const clicked = "Page 20";
  await inSidebar(id => {
    const list = document.querySelector("main");
    const row = document.querySelector(`[data-tab-id="${id}"] .row`).getBoundingClientRect();
    list.scrollTop += row.top - list.getBoundingClientRect().bottom + 10;
  }, node(clicked).id);
  await quiet();
  const before = await place(clicked);
  assert.equal(before.visible, false);
  await inSidebar(id => document.querySelector(`[data-tab-id="${id}"] .tab`).click(), node(clicked).id);
  await until("the clicked tab is current", () =>
    inSidebar(id => document.querySelector(`[data-tab-id="${id}"]`).ariaCurrent === "true", node(clicked).id),
  );
  await quiet();
  assert.deepEqual(await place(clicked), before, "a click moves nothing");

  await switchTo("Page 40");
  assert.equal((await place("Page 40")).visible, true, "the next switch outside is followed again");

  // Notes make the rows above higher. The list still opens at the current tab, and stays there.
  for (const title of titles.slice(4, 12)) {
    await ctx.call(control, "tab.note.set", {windowId, tabId: node(title).id, note: "One\nTwo\nThree\nFour\nFive"});
  }
  await control.evaluate(() => browser.storage.local.set({"sidebarAlwaysShowNotes.v1": true}));
  await ctx.settle(500);
  await inSidebar(() => {
    window.old = true;
    location.reload();
  });
  const placeOpened = async () => {
    try {
      return (await inSidebar(() => !window.old)) && (await place("Page 40"));
    } catch {
      return null;
    }
  };
  let opened;
  await until("the reloaded sidebar shows its rows", async () => {
    opened = await placeOpened();
    return opened?.scrolls;
  });
  assert.equal(opened.visible, true, "the current tab shows as soon as there are rows");
  await quiet();
  assert.deepEqual(await place("Page 40"), opened, "and the list does not move after that");
}
