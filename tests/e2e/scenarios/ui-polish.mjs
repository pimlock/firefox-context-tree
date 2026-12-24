// The window's menu below the tabs (#284), one cap per shortcut key in the palette (#287), and connected tools that
// look the same in Settings (#288).
export default async function uiPolish(ctx) {
  const {assert, log} = ctx;
  await ctx.openTab(ctx.pageUrl("Alpha page"));
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  await sidebar.waitForSelector("#tree [role=treeitem]");
  await sidebar.waitForSelector("#new-tab:not(:disabled)");

  // ---- #284
  const items = () =>
    sidebar.$$eval("#tab-menu:not([hidden]) [role=menuitem]", buttons => buttons.map(button => button.textContent));
  const choose = async label => {
    const buttons = await sidebar.$$("#tab-menu [role=menuitem]");
    for (const button of buttons) {
      if ((await button.evaluate(node => node.textContent)) === label) return button.click();
    }
    throw new Error(`No menu item ${label}`);
  };
  await ctx.contextMenu(sidebar, "main");
  assert.deepEqual(await items(), [
    "New tab",
    "New tab in container…",
    "Reopen closed tab",
    "Select tabs",
    "Name this window",
    "Park context",
  ]);
  await ctx.shot(sidebar, "menu-unnamed-window");
  await sidebar.keyboard.press("ArrowDown");
  log("after ArrowDown", await ctx.focused(sidebar));
  await sidebar.keyboard.press("Escape");
  assert.deepEqual(await items(), []);
  assert.match(await ctx.focused(sidebar), /#new-tab/);

  await ctx.contextMenu(sidebar, "main");
  await choose("Name this window");
  assert.match(await ctx.focused(sidebar), /#name/);
  await sidebar.keyboard.type("Trip");
  await sidebar.keyboard.press("Enter");
  await sidebar.waitForFunction(() => document.querySelector("#context-name").textContent === "Trip");

  await ctx.contextMenu(sidebar, "#new-tab");
  assert.deepEqual((await items()).slice(-4), [
    "Rename context",
    "Add context note",
    "Park context",
    "Archive context…",
  ]);
  await ctx.shot(sidebar, "menu-named-window");
  await choose("Add context note");
  await sidebar.waitForSelector("#note-dialog[open]");
  assert.match(await ctx.focused(sidebar), /#tab-note/);
  await sidebar.keyboard.press("Escape");

  await ctx.contextMenu(sidebar, "main");
  await choose("Park context");
  await sidebar.waitForSelector("#park-dialog[open]");
  await ctx.shot(sidebar, "park-from-menu");
  await sidebar.keyboard.press("Escape");
  await ctx.settle();

  await ctx.contextMenu(sidebar, "main");
  await choose("Select tabs");
  await sidebar.waitForSelector("#selection-actions:not([hidden])");
  await sidebar.click("#select-mode");

  await ctx.contextMenu(sidebar, "#tree [role=treeitem]");
  assert.ok((await items()).includes("Close tab"), "a tab keeps its own menu");
  await sidebar.keyboard.press("Escape");

  const count = () => sidebar.evaluate(async () => (await browser.tabs.query({currentWindow: true})).length);
  const before = await count();
  await ctx.contextMenu(sidebar, "main");
  await choose("New tab");
  await ctx.settle(500);
  assert.equal(await count(), before + 1);

  // ---- #287
  const palette = await ctx.openExtensionPage("contexts.html#all", {width: 780, height: 580});
  await ctx.call(palette, "context.import", {
    name: "Documentation",
    tabs: [
      {
        id: "1",
        parentId: null,
        title: "Guide",
        url: ctx.pageUrl("Guide"),
        active: true,
        pinned: false,
        folded: false,
        containerId: null,
      },
    ],
  });
  await palette.close();
  const search = await ctx.openExtensionPage("contexts.html#all", {width: 780, height: 580});
  await search.waitForSelector("#results [role=option]");
  await search.type("#search", "Documentation");
  await search.waitForFunction(() => document.querySelector("#preview h2")?.textContent.includes("Documentation"));
  const caps = await search.$$eval("#preview .actions .keys", keys =>
    keys.map(key => [...key.children].map(cap => [cap.textContent, Math.round(cap.getBoundingClientRect().height)])),
  );
  log("caps", caps);
  assert.ok(caps.some(keys => keys.length === 2));
  assert.ok(caps.flat().every(([, height]) => height >= 19));
  const rows = await search.$$eval(
    "#preview .actions button",
    buttons => new Set(buttons.map(button => Math.round(button.getBoundingClientRect().top))).size,
  );
  assert.equal(rows, 1, "a saved context's buttons share one row");
  for (const scheme of ["light", "dark"]) {
    await ctx.colorScheme(search, scheme);
    await ctx.shot(search, `palette-keys-${scheme}`);
  }

  // ---- Tab ages in search results: readable on every background
  await search.keyboard.press("Escape");
  await search.click("#scope-tabs");
  await search.waitForSelector("#results .tab-age[data-age=recent]");
  for (const scheme of ["light", "dark"]) {
    await ctx.colorScheme(search, scheme);
    const contrasts = await search.$$eval("#results .tab-age", badges => {
      const canvas = document.createElement("canvas").getContext("2d", {willReadFrequently: true});
      const paint = colors => {
        for (const color of colors) {
          canvas.fillStyle = color;
          canvas.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map(value => {
          const part = value / 255;
          return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const style = node => getComputedStyle(node);
      return badges.flatMap(badge =>
        ["recent", "week", "older"].map(age => {
          badge.dataset.age = age;
          const behind = [
            style(document.documentElement).backgroundColor,
            style(badge.closest(".option")).backgroundColor,
            style(badge).backgroundColor,
          ];
          const [low, high] = [paint(behind), paint([...behind, style(badge).color])].sort((a, b) => a - b);
          badge.dataset.age = "recent";
          return Math.round(((high + 0.05) / (low + 0.05)) * 10) / 10;
        }),
      );
    });
    log(`tab age contrast, ${scheme}`, contrasts);
    assert.ok(Math.min(...contrasts) >= 4.5, `${scheme}: ${contrasts}`);
    await ctx.shot(search, `tab-ages-${scheme}`);
  }

  // ---- #288
  const settings = await ctx.openExtensionPage("options.html#tools", {width: 1000, height: 800});
  await settings.click("#bridge-enabled");
  await settings.waitForSelector('#settings-main[data-bridge="connected"]');
  for (const width of [740, 320]) {
    const cards = await settings.evaluate(cardWidth => {
      const list = document.querySelector("#client-list");
      list.style.width = `${cardWidth}px`;
      list.replaceChildren(
        ...["Command line", "Alfred"].map(name => window.connectedCard({id: name, name, state: "paired", scopes: {}})),
      );
      return [...list.children].map(card => {
        const icon = card.querySelector(".client-icon").getBoundingClientRect();
        const text = card.querySelector(".row-text").getBoundingClientRect();
        return {beside: text.left >= icon.right && text.top < icon.bottom, left: Math.round(text.left)};
      });
    }, width);
    log(`cards at ${width}`, cards);
    assert.ok(cards.every(card => card.beside));
    assert.equal(cards[0].left, cards[1].left);
    await ctx.shot(settings, `connected-tools-${width}`);
  }
}
