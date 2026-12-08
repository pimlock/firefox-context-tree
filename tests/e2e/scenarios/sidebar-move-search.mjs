import {createServer} from "node:http";

// Sidebar → tab menu → Move to…: filter destinations by typing, keyboard only, then move.
const LONG_NAME = "Long running research notes about distributed systems and consensus protocols";
const DESTINATIONS = ["Project Alpha", "Trip planning", "Alpha research", LONG_NAME,
  ...["Budget", "Garden", "Hiring", "Kitchen remodel", "Music", "Taxes"].map(name => `Errands ${name}`)];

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

    const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
    await sidebar.waitForSelector("#tree [role=treeitem]");
    for (const name of DESTINATIONS) {
      await ctx.call(sidebar, "context.import", {name, tabs: [{id: "1", parentId: null, title: `${name} home`,
        url: `${origin}/${encodeURIComponent(name)}`, active: true, pinned: false, folded: false, containerId: null}]});
    }
    await ctx.settle(500);

    const focused = () => sidebar.evaluate(() => document.activeElement?.outerHTML.slice(0, 160) ?? "");
    const options = () => sidebar.$$eval("#move-context [role=option] .move-name", nodes => nodes.map(node => node.textContent));
    const highlighted = () => sidebar.$eval("#move-context", list =>
      list.querySelector("[aria-selected=true] .move-name")?.textContent ?? null);
    const dialogOpen = () => sidebar.$eval("#move-dialog", dialog => dialog.open);
    const descendants = () => sidebar.$eval("#move-children", box => box.checked);
    const count = async name => (await ctx.call(sidebar, "context.list")).find(context => context.name === name)?.tabs;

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
    assert.deepEqual(await options(), DESTINATIONS);
    assert.equal(await highlighted(), "Project Alpha");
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
      return {left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, bar: list.offsetWidth - list.clientWidth};
    });
    assert.ok(box.bar > 0, "the list shows a scrollbar");
    await sidebar.mouse.click(box.left + 2, box.bottom - 2);
    assert.match(await focused(), /id="move-search"/);
    const barX = box.right - 1 - box.bar / 2;
    await sidebar.mouse.move(barX, box.top + 12);
    await sidebar.mouse.down();
    await sidebar.mouse.move(barX, box.bottom - 12, {steps: 5});
    await sidebar.mouse.up();
    assert.ok(await sidebar.$eval("#move-context", list => list.scrollTop) > 0, "dragging the scrollbar scrolls");
    assert.match(await focused(), /id="move-search"/);
    await sidebar.$eval("#move-context", list => { list.scrollTop = 0; });

    // AC2: typing filters with the palette's rules (any order, prefix matches first).
    await sidebar.keyboard.type("alpha");
    await ctx.settle(100);
    assert.deepEqual(await options(), ["Alpha research", "Project Alpha"]);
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

    // AC3: no match shows the empty state and disables Move.
    await sidebar.click("#move-search", {count: 3});
    await sidebar.keyboard.type("zzz");
    await ctx.settle(100);
    assert.deepEqual(await options(), []);
    assert.equal(await sidebar.$eval("#move-empty", node => !node.hidden && node.offsetHeight > 0), true);
    assert.match(await ctx.text(sidebar, "#move-empty"), /No destinations match/);
    assert.equal(await sidebar.$eval("#move-submit", button => button.disabled), true);
    await sidebar.keyboard.press("Enter");
    assert.equal(await dialogOpen(), true);
    await ctx.shot(sidebar, "move-dialog-no-match");

    // AC4: a long name is truncated with an ellipsis and its full name is in the tooltip.
    await sidebar.click("#move-search", {count: 3});
    await sidebar.keyboard.type("consensus");
    await ctx.settle(100);
    const long = await sidebar.$eval("#move-context [role=option]", option => {
      const name = option.querySelector(".move-name");
      const style = getComputedStyle(name);
      return {title: option.title, overflow: name.scrollWidth > name.clientWidth, ellipsis: style.textOverflow,
        fits: option.getBoundingClientRect().right <= document.querySelector("#move-dialog").getBoundingClientRect().right};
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
    assert.deepEqual(await options(), ["Project Alpha"]);
    await sidebar.keyboard.press("Enter");
    await sidebar.waitForFunction(() => /Moved 1 tab to Project Alpha/.test(document.querySelector("#status").textContent));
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

    assert.deepEqual(ctx.consoleErrors, []);
  } finally {
    server.close();
  }
}
