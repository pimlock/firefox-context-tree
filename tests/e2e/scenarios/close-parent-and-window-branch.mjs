// Closing a parent, from Firefox (Ctrl+W, the tab's close button) or with Context Tree's Close tab, moves its
// children up to the grandparent, and reopening the parent brings them back under it (#103). Undo close branch
// after a branch closed its whole window leaves nothing for Firefox's Reopen Closed Window to open a second
// time (#125). Reordering the children while their parent is closed keeps them its children (#135), Firefox's tab
// bar follows the tree when the parent reopens next to a tab opened while it was closed (#136), and once Firefox's
// Reopen Closed Window brings back a closed branch, Undo close branch has nothing left to do (#134). A parent that
// Reopen Closed Window brings back is handled at the reopen, not on a later unrelated change (#146).
export default async function closeParentAndWindowBranch(ctx) {
  const {assert} = ctx;
  const failures = [];
  const soft = async (label, check) => {
    try {
      await check();
      ctx.log(`ok: ${label}`);
    } catch (error) {
      failures.push(`${label}: ${error.message}`);
      ctx.log(`FAILED: ${label}`, error.message);
    }
  };
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const until = async (label, check, attempts = 50) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${label}`);
  };
  const tree = () => ctx.call(sidebar, "tree.get", {windowId});
  const native = id => sidebar.evaluate(win => browser.tabs.query({windowId: win}), id);

  // Root
  // └─ Mid
  //    ├─ Leaf
  //    └─ Leaf2
  // Neighbour
  const titles = ["Root", "Mid", "Leaf", "Leaf2", "Neighbour"];
  const opened = {};
  for (const title of titles) {
    opened[title] = await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl(title), active: false});
  }
  await ctx.call(sidebar, "tab.reparent", {windowId, tabId: opened.Mid.id, parentId: opened.Root.id});
  await ctx.call(sidebar, "tab.reparent", {windowId, tabId: opened.Leaf.id, parentId: opened.Mid.id});
  await ctx.call(sidebar, "tab.reparent", {windowId, tabId: opened.Leaf2.id, parentId: opened.Mid.id});
  await until("pages loaded", async () => {
    const tabs = await native(windowId);
    return titles.every(title => tabs.some(tab => tab.title === title && tab.status === "complete"));
  });
  const names = new Map(titles.map(title => [opened[title].id, title]));
  const rows = async () =>
    (
      await sidebar.$$eval("#tree [role=treeitem]", items =>
        items.map(row => [row.dataset.tabId, row.getAttribute("aria-level")]),
      )
    )
      .filter(([id]) => names.has(id))
      .map(([id, level]) => `${names.get(id)}/${level}`);
  const showsRows = async expected => {
    let last;
    await until(`sidebar shows ${expected}`, async () => {
      last = await rows();
      return JSON.stringify(last) === JSON.stringify(expected);
    }).catch(error => {
      throw new Error(`${error.message}; shows ${last}`);
    });
  };
  // Firefox's tab bar lists the scenario's tabs in the order the sidebar shows them.
  const strip = async () => {
    const byTab = new Map((await tree()).map(node => [node.tabId, node.id]));
    return (await native(windowId)).map(tab => names.get(byTab.get(tab.id))).filter(Boolean);
  };
  const stripFollowsTree = async () => {
    let last;
    await until("the tab bar follows the tree", async () => {
      last = {strip: await strip(), rows: (await rows()).map(row => row.split("/")[0])};
      return JSON.stringify(last.strip) === JSON.stringify(last.rows);
    }).catch(error => {
      throw new Error(`${error.message}; tab bar ${last.strip}, sidebar ${last.rows}`);
    });
  };
  const full = ["Root/1", "Mid/2", "Leaf/3", "Leaf2/3", "Neighbour/1"];
  const promoted = ["Root/1", "Leaf/2", "Leaf2/2", "Neighbour/1"];
  await showsRows(full);
  await ctx.shot(sidebar, "tree");

  // Runs Firefox's own code in the sidebar tab's window, from Firefox's chrome scope.
  const inFirefox = async code => {
    const tabId = await sidebar.evaluate(async () => (await browser.tabs.getCurrent()).id);
    const {connection} = ctx.browser;
    const {result: chrome} = await connection.send("browsingContext.getTree", {"moz:scope": "chrome"});
    const {result: reply} = await connection.send("script.evaluate", {
      expression: `{
        const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
        const tabTracker = ExtensionParent.apiManager.global.tabTracker;
        const win = tabTracker.getTab(${tabId}).ownerDocument.defaultView;
        ${code}
      }`,
      target: {context: chrome.contexts[0].context},
      awaitPromise: false,
    });
    assert.notEqual(reply.type, "exception", JSON.stringify(reply.exceptionDetails));
  };
  const nativeId = async title => (await tree()).find(node => node.id === opened[title].id).tabId;
  const rightClick = async title => {
    const selector = `#tree [data-tab-id="${opened[title].id}"] > .row`;
    await sidebar.waitForSelector(selector);
    await ctx.contextMenu(sidebar, selector);
    await sidebar.waitForSelector("#tab-menu:not([hidden])");
  };
  const choose = async label => {
    for (let i = 0; i < 25 && !(await ctx.focused(sidebar)).includes(`"${label}"`); i++)
      await sidebar.keyboard.press("ArrowDown");
    assert.equal(await ctx.focused(sidebar), `button[role=menuitem] "${label}"`);
    await sidebar.keyboard.press("Enter");
  };
  const reopenFromMenu = async () => {
    await ctx.refocus(sidebar);
    await rightClick("Neighbour");
    await choose("Reopen closed tab");
  };
  const reopenInFirefox = () => inFirefox(`win.document.getElementById("History:UndoCloseTab").doCommand();`);
  const parentCase = async (label, close, reopen) => {
    await soft(`${label}: children move up to the grandparent`, async () => {
      await close();
      await showsRows(promoted);
      await ctx.refocus(sidebar);
      await ctx.shot(sidebar, `${label}-closed`);
    });
    await soft(`${label}: children go back under the reopened parent`, async () => {
      if ((await rows()).length !== promoted.length) throw new Error("Mid did not close");
      await reopen();
      await showsRows(full);
      await stripFollowsTree();
      await ctx.refocus(sidebar);
      await ctx.shot(sidebar, `${label}-reopened`);
    });
    if ((await rows()).length !== full.length) {
      throw new Error(`${label}: the tree is not whole again; later cases would not be comparable`);
    }
  };

  // Ctrl+W on Mid: Firefox's Close Tab command on the selected tab.
  await parentCase(
    "ctrl-w",
    async () =>
      inFirefox(`
        win.gBrowser.selectedTab = tabTracker.getTab(${await nativeId("Mid")});
        win.document.getElementById("cmd_close").doCommand();
      `),
    reopenInFirefox,
  );
  // The close button of Mid's tab in Firefox's tab bar.
  await parentCase(
    "tab-bar",
    async () => inFirefox(`win.gBrowser.removeTab(tabTracker.getTab(${await nativeId("Mid")}), {animate: false});`),
    reopenFromMenu,
  );
  // Context Tree's Close tab, from the sidebar's tab menu with the keyboard.
  await parentCase(
    "close-tab",
    async () => {
      await ctx.refocus(sidebar);
      await rightClick("Mid");
      await choose("Close tab");
    },
    reopenFromMenu,
  );

  const closeMidInFirefox = async () =>
    inFirefox(`
      win.gBrowser.selectedTab = tabTracker.getTab(${await nativeId("Mid")});
      win.document.getElementById("cmd_close").doCommand();
    `);
  const placeWithKeys = async (title, key) => {
    await ctx.refocus(sidebar);
    await rightClick(title);
    await sidebar.keyboard.press("Escape");
    assert.match(await ctx.focused(sidebar), new RegExp(`^li\\[role=treeitem\\] "${title}`));
    await sidebar.keyboard.down("Alt");
    await sidebar.keyboard.down("Shift");
    await sidebar.keyboard.press(key);
    await sidebar.keyboard.up("Shift");
    await sidebar.keyboard.up("Alt");
  };

  // #135: while Mid is closed, Alt+Shift+Up moves Leaf2 above Leaf; both go back under Mid in the new order.
  await soft("reorder: both children go back under the reopened parent in the new order", async () => {
    await closeMidInFirefox();
    await showsRows(promoted);
    await placeWithKeys("Leaf2", "ArrowUp");
    await showsRows(["Root/1", "Leaf2/2", "Leaf/2", "Neighbour/1"]);
    await stripFollowsTree();
    await ctx.shot(sidebar, "reorder-closed");
    await ctx.refocus(sidebar);
    await reopenInFirefox();
    await showsRows(["Root/1", "Mid/2", "Leaf2/3", "Leaf/3", "Neighbour/1"]);
    await stripFollowsTree();
    await ctx.refocus(sidebar);
    await ctx.shot(sidebar, "reorder-reopened");
  });
  await ctx.call(sidebar, "tab.place", {windowId, tabId: opened.Leaf2.id, targetId: opened.Leaf.id, position: "after"});
  await showsRows(full);

  // #136: while Mid is closed, New tab below on Leaf opens Below between Leaf and Leaf2; once Mid reopens, Below
  // comes after Mid's branch in Firefox's tab bar too.
  await soft("new tab below: the tab bar follows the tree when the parent reopens", async () => {
    await closeMidInFirefox();
    await showsRows(promoted);
    const before = new Set((await tree()).map(node => node.id));
    await ctx.refocus(sidebar);
    await rightClick("Leaf");
    await choose("New tab below");
    let below;
    await until("a new tab", async () => {
      below = (await tree()).find(node => !before.has(node.id));
      return below;
    });
    names.set(below.id, "Below");
    await showsRows(["Root/1", "Leaf/2", "Below/2", "Leaf2/2", "Neighbour/1"]);
    await stripFollowsTree();
    await ctx.refocus(sidebar);
    await reopenInFirefox();
    await showsRows(["Root/1", "Mid/2", "Leaf/3", "Leaf2/3", "Below/2", "Neighbour/1"]);
    await stripFollowsTree();
    await ctx.refocus(sidebar);
    await ctx.shot(sidebar, "new-tab-below-reopened");
    await ctx.call(sidebar, "tab.close", {windowId, tabIds: [below.id]});
    await showsRows(full);
  });

  // #136: while Mid is closed, B's branch moves above Root (Alt+Shift+Up twice); when Mid reopens, it and its
  // children go back after Root in Firefox's tab bar too, not where Firefox reopened Mid inside B's branch.
  for (const [title, parent] of [
    ["B", null],
    ["B1", "B"],
  ]) {
    opened[title] = await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl(title), active: false});
    names.set(opened[title].id, title);
    if (parent)
      await ctx.call(sidebar, "tab.reparent", {windowId, tabId: opened[title].id, parentId: opened[parent].id});
  }
  await showsRows([...full, "B/1", "B1/2"]);
  await soft("moved branch: the reopened parent's group follows the tree in the tab bar", async () => {
    await closeMidInFirefox();
    await showsRows([...promoted, "B/1", "B1/2"]);
    await placeWithKeys("B", "ArrowUp");
    await showsRows(["Root/1", "Leaf/2", "Leaf2/2", "B/1", "B1/2", "Neighbour/1"]);
    await placeWithKeys("B", "ArrowUp");
    await showsRows(["B/1", "B1/2", "Root/1", "Leaf/2", "Leaf2/2", "Neighbour/1"]);
    await stripFollowsTree();
    await ctx.refocus(sidebar);
    await reopenInFirefox();
    await showsRows(["B/1", "B1/2", "Root/1", "Mid/2", "Leaf/3", "Leaf2/3", "Neighbour/1"]);
    await stripFollowsTree();
    await ctx.refocus(sidebar);
    await ctx.shot(sidebar, "moved-branch-reopened");
  });

  // A named window whose tabs are all one branch: Alpha root > Alpha child.
  const alphaPages = ["Alpha root", "Alpha child"];
  const alphaWindow = await sidebar.evaluate(
    async urls => (await browser.windows.create({url: urls, focused: false})).id,
    alphaPages.map(title => ctx.pageUrl(title)),
  );
  await until("Alpha pages loaded", async () => {
    const tabs = await native(alphaWindow);
    return alphaPages.every(title => tabs.some(tab => tab.title === title && tab.status === "complete"));
  });
  const alphaTree = await ctx.call(sidebar, "tree.get", {windowId: alphaWindow});
  await ctx.call(sidebar, "tab.reparent", {windowId: alphaWindow, tabId: alphaTree[1].id, parentId: alphaTree[0].id});
  const {id: alphaId} = await ctx.call(sidebar, "context.bind", {windowId: alphaWindow, name: "Alpha"});

  // Every open window: its tabs' titles and the context it is bound to.
  const windows = () =>
    sidebar.evaluate(async () =>
      Promise.all(
        (await browser.windows.getAll({populate: true})).map(async win => ({
          context: (await browser.sessions.getWindowValue(win.id, "context").catch(() => null)) ?? null,
          titles: win.tabs.map(tab => tab.title),
        })),
      ),
    );
  const alphaWindows = async () => (await windows()).filter(win => win.context === alphaId);
  const openAlphaPages = async () =>
    (await windows()).flatMap(win => win.titles).filter(title => alphaPages.includes(title));

  const openPalette = async hash => {
    await ctx.refocus(sidebar);
    const palette = await ctx.openExtensionPage(`contexts.html${hash}`, {width: 900, height: 600});
    await palette.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
    await palette.evaluate(() => {
      window.close = () => {};
    });
    return palette;
  };

  // Palette → #Alpha root → its actions → Close branch.
  const closer = await openPalette("");
  await closer.keyboard.type("#Alpha root");
  await closer.waitForFunction(() => document.querySelectorAll("#results [role=option]").length === 1);
  await closer.keyboard.press("ArrowRight");
  await closer.keyboard.type("Close branch");
  await ctx.settle(200);
  assert.equal((await ctx.text(closer, "#results [aria-selected=true] .label")).trim(), "Close branch");
  await ctx.shot(closer, "close-whole-window-branch");
  await closer.keyboard.press("Enter");
  await until("the Alpha window closed", async () => (await alphaWindows()).length === 0);
  const closedWindows = () =>
    sidebar.evaluate(async () =>
      (await browser.sessions.getRecentlyClosed()).flatMap(({window}) =>
        window ? [window.tabs.map(tab => tab.title)] : [],
      ),
    );
  ctx.log("closed windows after Close branch", await closedWindows());
  await closer.close();

  // Palette → Undo close branch.
  const undo = await openPalette("#commands");
  await undo.type("#search", "Undo close branch");
  assert.equal((await ctx.text(undo, "#results [aria-selected=true] .label")).trim(), "Undo close branch");
  await undo.keyboard.press("Enter");
  await until("Undo close branch reopened Alpha", async () => (await openAlphaPages()).length === alphaPages.length);
  ctx.log("closed windows after undo", await closedWindows());
  await undo.close().catch(() => {});

  // Firefox's Reopen Closed Window (Ctrl+Shift+N).
  await ctx.refocus(sidebar);
  await inFirefox(`win.document.getElementById("History:UndoCloseWindow").doCommand();`);
  await ctx.settle(3000);
  const after = await windows();
  ctx.log("windows after Reopen Closed Window", after);
  await soft("Reopen Closed Window opens no second copy of the branch", async () => {
    assert.deepEqual((await openAlphaPages()).sort(), [...alphaPages].sort());
  });
  await soft("one window is bound to the context", async () => {
    assert.equal((await alphaWindows()).length, 1);
  });

  // #134: Close branch on a window whose tabs are all one branch, then Firefox's Reopen Closed Window brings the
  // tabs back. Undo close branch has nothing left to do: the palette no longer lists it, and it opens no copy.
  const reopenedWindowCase = async (label, named) => {
    const pages = [`${label} root`, `${label} child`];
    const openPages = async () =>
      (await windows())
        .flatMap(win => win.titles)
        .filter(title => pages.includes(title))
        .sort();
    const created = await sidebar.evaluate(
      async urls => (await browser.windows.create({url: urls, focused: false})).id,
      pages.map(title => ctx.pageUrl(title)),
    );
    await until(`${label} pages loaded`, async () => {
      const tabs = await native(created);
      return pages.every(title => tabs.some(tab => tab.title === title && tab.status === "complete"));
    });
    const nodes = await ctx.call(sidebar, "tree.get", {windowId: created});
    await ctx.call(sidebar, "tab.reparent", {windowId: created, tabId: nodes[1].id, parentId: nodes[0].id});
    if (named) await ctx.call(sidebar, "context.bind", {windowId: created, name: label});

    const palette = await openPalette("");
    await palette.keyboard.type(`#${label} root`);
    await palette.waitForFunction(() => document.querySelectorAll("#results [role=option]").length === 1);
    await palette.keyboard.press("ArrowRight");
    await palette.keyboard.type("Close branch");
    await ctx.settle(200);
    assert.equal((await ctx.text(palette, "#results [aria-selected=true] .label")).trim(), "Close branch");
    await palette.keyboard.press("Enter");
    await until(`the ${label} window closed`, async () => (await openPages()).length === 0);
    await palette.close();

    await ctx.refocus(sidebar);
    await inFirefox(`win.document.getElementById("History:UndoCloseWindow").doCommand();`);
    await until(`Firefox reopened the ${label} window`, async () => (await openPages()).length === pages.length);

    const commands = await openPalette("#commands");
    await commands.type("#search", "Undo");
    await ctx.settle(300);
    const listed = (await commands.$$eval("#results [role=option] .label", labels => labels.map(l => l.textContent)))
      .map(text => text.trim())
      .includes("Undo close branch");
    await ctx.shot(commands, `${label.toLowerCase()}-reopened-window-commands`);
    await soft(`${label}: Undo close branch is no longer listed once Firefox reopened the window`, async () => {
      assert.equal(listed, false);
    });
    if (listed) {
      await commands.type("#search", " close branch");
      await commands.keyboard.press("Enter");
    } else {
      const reply = await sidebar.evaluate(() => browser.runtime.sendMessage({v: 1, method: "branch.undo"}));
      ctx.log(`${label}: branch.undo after Reopen Closed Window`, reply);
      await soft(`${label}: Undo close branch says there is no closed branch`, async () => {
        assert.equal(reply.code, "noClosedBranch");
      });
    }
    await ctx.settle(2000);
    await commands.close().catch(() => {});
    await soft(`${label}: Undo close branch opens no second copy of the branch`, async () => {
      assert.deepEqual(await openPages(), [...pages].sort());
    });
  };
  await reopenedWindowCase("Bravo", false);
  await reopenedWindowCase("Charlie", true);

  // #146: Close branch on Kilo root closes its whole window, and another branch is closed and undone, so no undo
  // record is pending. Firefox's Reopen Closed Window brings Kilo back, and Kilo root is handled then: a tab opened
  // between it and its children stays there when a tab closes in another window.
  await soft("Kilo: a parent reopened with its window does not move on a later unrelated close", async () => {
    const pages = ["Kilo root", "Kilo child", "Kilo child2"];
    const kiloWindow = () =>
      sidebar.evaluate(
        async title => (await browser.tabs.query({})).find(tab => tab.title === title)?.windowId,
        pages[0],
      );
    const created = await sidebar.evaluate(
      async urls => (await browser.windows.create({url: urls, focused: false})).id,
      pages.map(title => ctx.pageUrl(title)),
    );
    await until("Kilo pages loaded", async () => {
      const tabs = await native(created);
      return pages.every(title => tabs.some(tab => tab.title === title && tab.status === "complete"));
    });
    const nodes = await ctx.call(sidebar, "tree.get", {windowId: created});
    const rootId = nodes[0].id;
    for (const child of nodes.slice(1))
      await ctx.call(sidebar, "tab.reparent", {windowId: created, tabId: child.id, parentId: rootId});
    const remembered = async () =>
      (
        (await sidebar.evaluate(
          async () => (await browser.storage.local.get("closedTabParents.v1"))["closedTabParents.v1"],
        )) ?? []
      ).some(([id]) => id === rootId);

    const closeBranch = async title => {
      const palette = await openPalette("");
      await palette.keyboard.type(`#${title}`);
      await palette
        .waitForFunction(
          name => document.querySelector("#results [aria-selected=true] .label")?.textContent.trim() === name,
          {timeout: 5000},
          title,
        )
        .catch(async error => {
          await ctx.shot(palette, `kilo-search-${title}`);
          throw new Error(`${error.message}; ${title} is not the selected result`);
        });
      await palette.keyboard.press("ArrowRight");
      await palette.keyboard.type("Close branch");
      await ctx.settle(200);
      assert.equal((await ctx.text(palette, "#results [aria-selected=true] .label")).trim(), "Close branch");
      await palette.keyboard.press("Enter");
      return palette;
    };
    const kiloCloser = await closeBranch("Kilo root");
    await until("the Kilo window closed", async () => !(await kiloWindow()));
    await kiloCloser.close();
    await until("Kilo root remembered as a closed parent", remembered);

    for (const [title, parent] of [
      ["Oscar", null],
      ["Oscar leaf", "Oscar"],
    ]) {
      opened[title] = await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl(title), active: false});
      names.set(opened[title].id, title);
      if (parent)
        await ctx.call(sidebar, "tab.reparent", {windowId, tabId: opened[title].id, parentId: opened[parent].id});
    }
    const withOscar = ["B/1", "B1/2", "Root/1", "Mid/2", "Leaf/3", "Leaf2/3", "Neighbour/1", "Oscar/1", "Oscar leaf/2"];
    await showsRows(withOscar);
    const oscarCloser = await closeBranch("Oscar");
    await showsRows(withOscar.slice(0, -2));
    await oscarCloser.close();
    const undoOscar = await openPalette("#commands");
    await undoOscar.type("#search", "Undo close branch");
    assert.equal((await ctx.text(undoOscar, "#results [aria-selected=true] .label")).trim(), "Undo close branch");
    await undoOscar.keyboard.press("Enter");
    await showsRows(withOscar);
    await undoOscar.close().catch(() => {});
    const undoRecord = await sidebar.evaluate(
      async () => (await browser.storage.local.get("branchUndo.v1"))["branchUndo.v1"] ?? null,
    );
    assert.equal(undoRecord, null, "no undo record is pending");
    assert.equal(await remembered(), true);

    await ctx.refocus(sidebar);
    await inFirefox(`win.document.getElementById("History:UndoCloseWindow").doCommand();`);
    await until("Firefox reopened the Kilo window", async () => Boolean(await kiloWindow()));
    const reopened = await kiloWindow();
    const handled = await until("Kilo root handled at the reopen", async () => !(await remembered())).then(
      () => true,
      () => false,
    );
    ctx.log("Kilo root handled at the reopen", handled);
    const kiloTitles = async () => (await native(reopened)).map(tab => tab.title);
    assert.deepEqual(await kiloTitles(), pages);

    // A tab opened between the root and its children, as a drag in Firefox's tab bar can do.
    const zulu = await sidebar.evaluate(
      async ({windowId, url}) => (await browser.tabs.create({windowId, url, active: false, index: 1})).id,
      {windowId: reopened, url: ctx.pageUrl("Zulu")},
    );
    await until("Zulu loaded", async () =>
      (await native(reopened)).some(tab => tab.id === zulu && tab.status === "complete"),
    );
    const before = ["Kilo root", "Zulu", "Kilo child", "Kilo child2"];
    assert.deepEqual(await kiloTitles(), before);

    // Ctrl+W on a tab of the sidebar's window.
    const temp = await ctx.call(sidebar, "tab.open", {windowId, url: ctx.pageUrl("Temp"), active: false});
    names.set(temp.id, "Temp");
    await until("Temp loaded", async () =>
      (await native(windowId)).some(tab => tab.title === "Temp" && tab.status === "complete"),
    );
    await inFirefox(`
      win.gBrowser.selectedTab = tabTracker.getTab(${(await tree()).find(node => node.id === temp.id).tabId});
      win.document.getElementById("cmd_close").doCommand();
    `);
    await until("Temp closed", async () => !(await rows()).some(row => row.startsWith("Temp/")));
    await ctx.settle(1500);
    const after = await kiloTitles();
    ctx.log("Kilo window tab bar after an unrelated Ctrl+W", after);
    assert.deepEqual(after, before);
    assert.equal(handled, true, "Kilo root is handled at the reopen");

    // The sidebar page opened as a tab of the Kilo window shows that window's tree.
    const kiloUrl = ctx.url("sidebar.html#kilo");
    await sidebar.evaluate(async ({windowId, url}) => browser.tabs.create({windowId, url, active: true}), {
      windowId: reopened,
      url: kiloUrl,
    });
    let kiloSidebar;
    await until(
      "the Kilo window's sidebar page",
      async () => {
        for (const candidate of await ctx.browser.pages()) {
          const ready = await candidate
            .evaluate(
              url => location.href === url && document.querySelectorAll("#tree [role=treeitem]").length === 5,
              kiloUrl,
            )
            .catch(() => false);
          if (ready) kiloSidebar = candidate;
        }
        return kiloSidebar;
      },
      150,
    );
    const kiloRows = await kiloSidebar.$$eval("#tree [role=treeitem]", items =>
      items.map(row => `${row.querySelector(".tab-title")?.textContent.trim()}/${row.getAttribute("aria-level")}`),
    );
    await ctx.shot(kiloSidebar, "kilo-unrelated-close");
    assert.deepEqual(kiloRows, ["Kilo root/1", "Kilo child/2", "Kilo child2/2", "Zulu/1", "Context Tree/1"]);
  });

  const contextsList = await openPalette("#contexts");
  await ctx.shot(contextsList, "contexts-after-reopen-closed-window");
  ctx.log("failures", failures);
  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
