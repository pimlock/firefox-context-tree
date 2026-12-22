import {createServer} from "node:http";

// Sidebar → tab menu → Move to…: filter destinations by typing, keyboard only, then move.
const LONG_NAME = "Long running research notes about distributed systems and consensus protocols";
const DESTINATIONS = [
  "Project Alpha",
  "Trip planning",
  "Alpha research",
  LONG_NAME,
  ...["Budget", "Garden", "Hiring", "Kitchen remodel", "Music", "Taxes"].map(name => `Errands ${name}`),
];
// None of them has been used, so they are listed by name.
const LISTED = [...DESTINATIONS].sort((a, b) => a.localeCompare(b, "en"));
// A short name, then the longest allowed (80 characters) with and without spaces.
const LONGEST_NAME = "Quarterly planning and research notes for the autumn release 2026 second draft x";
const NEW_NAMES = ["Fresh", LONGEST_NAME, LONGEST_NAME.replaceAll(" ", "_")];

function pageServer() {
  const server = createServer((request, response) => {
    const title = decodeURIComponent(request.url.slice(1)) || "Page";
    response.writeHead(200, {"content-type": "text/html; charset=utf-8"});
    response.end(`<!doctype html><title>${title}</title><p>${title}</p>`);
  });
  return new Promise(done => server.listen(0, "127.0.0.1", () => done(server)));
}

export default async function sidebarMoveSearch(ctx) {
  const {assert} = ctx;
  const server = await pageServer();
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await ctx.openTab(`${origin}/Alpha%20page`);
    await ctx.openTab(`${origin}/Beta%20page`);

    let sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
    await sidebar.waitForSelector("#tree [role=treeitem]");
    for (const name of DESTINATIONS) {
      await ctx.call(sidebar, "context.import", {
        name,
        tabs: [
          {
            id: "1",
            parentId: null,
            title: `${name} home`,
            url: `${origin}/${encodeURIComponent(name)}`,
            active: true,
            pinned: false,
            folded: false,
            containerId: null,
          },
        ],
      });
    }
    await ctx.settle(500);

    const focused = () => sidebar.evaluate(() => document.activeElement?.outerHTML.slice(0, 160) ?? "");
    const options = () =>
      sidebar.$$eval("#move-context [role=option] .move-name", nodes => nodes.map(node => node.textContent));
    const highlighted = () =>
      sidebar.$eval(
        "#move-context",
        list => list.querySelector("[aria-selected=true] .move-name")?.textContent ?? null,
      );
    const dialogOpen = () => sidebar.$eval("#move-dialog", dialog => dialog.open);
    const descendants = () => sidebar.$eval("#move-children", box => box.checked);
    const count = async name => (await ctx.call(sidebar, "context.list")).find(context => context.name === name)?.tabs;

    const newContext = name => `New context “${name}”`;
    async function search(text) {
      await sidebar.click("#move-search", {count: 3});
      await sidebar.keyboard.type(text);
      await ctx.settle(100);
    }
    // Compares where the last row's text is painted with the boxes that clip it.
    const newContextRow = name =>
      sidebar.$eval(
        "#move-context [role=option]:last-child",
        (option, text) => {
          const label = option.querySelector(".move-name");
          const meta = option.querySelector(".move-meta");
          const inside = (inner, outer) =>
            inner.left >= outer.left - 1 &&
            inner.right <= outer.right + 1 &&
            inner.top >= outer.top - 1 &&
            inner.bottom <= outer.bottom + 1;
          const visible = (node, start, end) => {
            const range = document.createRange();
            range.setStart(node.firstChild, start);
            range.setEnd(node.firstChild, end);
            const rects = [...range.getClientRects()];
            return (
              rects.length > 0 &&
              rects.every(
                rect =>
                  rect.width > 0 &&
                  [node, option, option.parentElement].every(box => inside(rect, box.getBoundingClientRect())),
              )
            );
          };
          const start = label.textContent.indexOf(text);
          return {
            label: label.textContent,
            nameVisible: start >= 0 && visible(label, start, start + text.length),
            detailVisible: visible(meta, 0, meta.textContent.length),
          };
        },
        name,
      );

    async function openMoveFromMenu(title) {
      // Synthetic Shift+F10 fires no native contextmenu event, so open the row's menu by right-click.
      const row = await sidebar.$(`#tree [role=treeitem][aria-label="${title}"] .row`);
      await row.click({button: "right"});
      await sidebar.waitForSelector("#tab-menu:not([hidden])");
      for (let i = 0; i < 15 && !/Move tab to/.test(await focused()); i++) await sidebar.keyboard.press("ArrowDown");
      assert.match(await focused(), /Move tab to/);
      await sidebar.keyboard.press("Enter");
      await sidebar.waitForFunction(() => document.querySelector("#move-dialog").open);
    }

    // AC1: the dialog opens with the filter focused and every destination listed.
    await openMoveFromMenu("Beta page");
    assert.match(await focused(), /id="move-search"/);
    assert.deepEqual(await options(), LISTED);
    assert.equal(await highlighted(), "Alpha research");
    assert.equal(await descendants(), false);
    await ctx.shot(sidebar, "move-dialog-open");

    // A scrolling destination list is not a Tab stop: Tab goes from the field to the checkbox.
    assert.equal(await sidebar.$eval("#move-context", list => list.scrollHeight > list.clientHeight), true);
    await sidebar.keyboard.press("Tab");
    assert.match(await focused(), /id="move-children"/);
    await sidebar.keyboard.down("Shift");
    await sidebar.keyboard.press("Tab");
    await sidebar.keyboard.up("Shift");
    assert.match(await focused(), /id="move-search"/);

    // Pressing on the list's padding or its scrollbar keeps focus in the field, and the scrollbar still drags.
    const box = await sidebar.$eval("#move-context", list => {
      const rect = list.getBoundingClientRect();
      return {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        bar: list.offsetWidth - list.clientWidth,
      };
    });
    assert.ok(box.bar > 0, "the list shows a scrollbar");
    // Half-way down: the list's rounded corners are outside it, so a press there reaches the dialog instead.
    const padding = [box.left + 2, (box.top + box.bottom) / 2];
    assert.equal(await sidebar.evaluate((x, y) => document.elementFromPoint(x, y).id, ...padding), "move-context");
    await sidebar.mouse.click(...padding);
    assert.match(await focused(), /id="move-search"/);
    const barX = box.right - 1 - box.bar / 2;
    await sidebar.mouse.move(barX, box.top + 12);
    await sidebar.mouse.down();
    await sidebar.mouse.move(barX, box.bottom - 12, {steps: 5});
    await sidebar.mouse.up();
    assert.ok((await sidebar.$eval("#move-context", list => list.scrollTop)) > 0, "dragging the scrollbar scrolls");
    assert.match(await focused(), /id="move-search"/);
    await sidebar.$eval("#move-context", list => {
      list.scrollTop = 0;
    });

    // AC2: typing filters with the palette's rules (any order, prefix matches first).
    await sidebar.keyboard.type("alpha");
    await ctx.settle(100);
    assert.deepEqual(await options(), ["Alpha research", "Project Alpha", newContext("alpha")]);
    assert.equal(await highlighted(), "Alpha research");
    await sidebar.keyboard.press("ArrowDown");
    assert.equal(await highlighted(), "Project Alpha");
    await ctx.shot(sidebar, "move-dialog-filtered");

    // AC5: Alt+D toggles Include descendants from the filter field.
    await sidebar.keyboard.down("Alt");
    await sidebar.keyboard.press("KeyD");
    await sidebar.keyboard.up("Alt");
    assert.equal(await descendants(), true);
    assert.match(await focused(), /id="move-search"/);
    await ctx.shot(sidebar, "move-dialog-descendants");
    await sidebar.keyboard.down("Alt");
    await sidebar.keyboard.press("KeyD");
    await sidebar.keyboard.up("Alt");
    assert.equal(await descendants(), false);

    // A name no context uses is offered as a new context.
    await search("zzz");
    assert.deepEqual(await options(), [newContext("zzz")]);
    assert.equal(await highlighted(), newContext("zzz"));
    assert.equal(await sidebar.$eval("#move-empty", node => node.hidden), true);
    assert.equal(await sidebar.$eval("#move-submit", button => button.disabled), false);

    // An existing name, in any case, and blank text are not.
    await search("project ALPHA");
    assert.deepEqual(await options(), ["Project Alpha"]);
    await search("   ");
    assert.deepEqual(await options(), LISTED);

    // AC3: no match, with text too long for a new name, shows the empty state and disables Move.
    await search("z".repeat(81));
    assert.deepEqual(await options(), []);
    assert.equal(await sidebar.$eval("#move-empty", node => !node.hidden && node.offsetHeight > 0), true);
    assert.match(await ctx.text(sidebar, "#move-empty"), /No destinations match/);
    assert.equal(await sidebar.$eval("#move-submit", button => button.disabled), true);
    await sidebar.keyboard.press("Enter");
    assert.equal(await dialogOpen(), true);
    await ctx.shot(sidebar, "move-dialog-no-match");

    // AC4: a long name is truncated with an ellipsis and its full name is in the tooltip.
    await search("consensus");
    assert.deepEqual(await options(), [LONG_NAME, newContext("consensus")]);
    const long = await sidebar.$eval("#move-context [role=option]", option => {
      const name = option.querySelector(".move-name");
      const style = getComputedStyle(name);
      return {
        title: option.title,
        overflow: name.scrollWidth > name.clientWidth,
        ellipsis: style.textOverflow,
        fits:
          option.getBoundingClientRect().right <= document.querySelector("#move-dialog").getBoundingClientRect().right,
      };
    });
    assert.deepEqual(long, {title: LONG_NAME, overflow: true, ellipsis: "ellipsis", fits: true});
    await ctx.shot(sidebar, "move-dialog-long-name");

    // AC6: Esc closes without moving.
    await sidebar.keyboard.press("Escape");
    assert.equal(await dialogOpen(), false);
    assert.equal(await count("Project Alpha"), 1);
    assert.match(await ctx.text(sidebar, "#tree"), /Beta page/);

    // AC2: keyboard only via selection mode: Tab to Select tabs, Space on the row, Tab to Move to…
    async function tabTo(pattern, backwards = false) {
      if (backwards) await sidebar.keyboard.down("Shift");
      for (let i = 0; i < 25 && !pattern.test(await focused()); i++) await sidebar.keyboard.press("Tab");
      if (backwards) await sidebar.keyboard.up("Shift");
      assert.match(await focused(), pattern);
    }
    await sidebar.keyboard.press("/");
    await tabTo(/id="select-mode"/);
    await sidebar.keyboard.press("Enter");
    await tabTo(/role="treeitem"|class="row/);
    await sidebar.keyboard.type("Beta");
    await ctx.settle(200);
    assert.match(await focused(), /Beta page/);
    await sidebar.keyboard.press("Space");
    await tabTo(/id="move-selected"/, true);
    await sidebar.keyboard.press("Enter");
    await sidebar.waitForFunction(() => document.querySelector("#move-dialog").open);
    assert.match(await focused(), /id="move-search"/);
    assert.equal(await sidebar.$eval("#move-search", input => input.value), "");
    await sidebar.keyboard.type("proj alp");
    await ctx.settle(100);
    assert.deepEqual(await options(), ["Project Alpha", newContext("proj alp")]);
    assert.equal(await highlighted(), "Project Alpha");
    await sidebar.keyboard.press("Enter");
    await sidebar.waitForFunction(() =>
      /Moved 1 tab to “Project Alpha”/.test(document.querySelector("#status").textContent),
    );
    assert.equal(await dialogOpen(), false);
    await sidebar.waitForFunction(() => !/Beta page/.test(document.querySelector("#tree").innerText));
    assert.equal(await count("Project Alpha"), 2);
    await ctx.shot(sidebar, "after-move");

    // Light theme check of the filtered dialog.
    // emulateMediaFeatures needs CDP; the styles use light-dark(), so forcing color-scheme is equivalent.
    await sidebar.addStyleTag({content: ":root { color-scheme: light !important; }"});
    // The move parks and re-opens windows, which can take focus from the sidebar's tab in the harness.
    await sidebar.evaluate(async () => {
      const tab = await browser.tabs.getCurrent();
      await browser.windows.update(tab.windowId, {focused: true});
      await browser.tabs.update(tab.id, {active: true});
    });
    await ctx.settle(300);
    if (await sidebar.$eval("#select-mode", button => button.getAttribute("aria-pressed") === "true")) {
      await sidebar.click("#select-mode");
    }
    await openMoveFromMenu("Alpha page");
    await sidebar.keyboard.type("a");
    await sidebar.keyboard.press("ArrowDown");
    await ctx.shot(sidebar, "move-dialog-light");
    await sidebar.keyboard.press("Escape");

    // The new context's whole name is visible at narrow sidebar widths.
    const rows = [];
    for (const width of [300, 360]) {
      sidebar = await ctx.openExtensionPage("sidebar.html", {width, height: 700});
      await sidebar.waitForSelector("#tree [role=treeitem]");
      await ctx.settle(500);
      assert.equal(await sidebar.evaluate(() => innerWidth), width);
      await openMoveFromMenu("Alpha page");
      for (const [index, name] of NEW_NAMES.entries()) {
        await search(name);
        rows.push({width, name, ...(await newContextRow(name))});
        await ctx.shot(sidebar, `move-dialog-new-context-${width}-${index + 1}`);
      }
      await sidebar.keyboard.press("Escape");
    }
    ctx.log("new context rows", rows);
    assert.deepEqual(
      rows,
      rows.map(({width, name}) => ({width, name, label: newContext(name), nameVisible: true, detailVisible: true})),
    );

    assert.deepEqual(ctx.consoleErrors, []);
  } finally {
    server.close();
  }
}
