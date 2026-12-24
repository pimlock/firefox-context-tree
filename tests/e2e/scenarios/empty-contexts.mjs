// Closing every tab of a named window empties its saved context, whether the close came from the sidebar's Close
// branch, a palette command or a palette tab result, and Undo close branch saves the tabs again (#160). Closing the last
// tabs in the sidebar without a branch, or a whole group, keeps the saved tabs. Removing the
// last tab of a saved context says that the context is empty (#142). An empty context opens as a window with a blank
// tab from the palette and from a client, stays empty until a page loads there, and takes moved tabs (#162).
export default async function emptyContexts(ctx) {
  const {assert, log} = ctx;
  const failures = [];
  const soft = async (label, check) => {
    try {
      await check();
      log(`ok: ${label}`);
    } catch (error) {
      failures.push(`${label}: ${error.message}`);
      log(`FAILED: ${label}`, error.message);
    }
  };
  const until = async (what, check, attempts = 80) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };

  const control = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
  const home = await control.evaluate(async () => (await browser.windows.getCurrent()).id);
  await ctx.call(control, "context.bind", {windowId: home, name: "Home base"});
  const message = (key, ...args) => control.evaluate(`t(${[key, ...args].map(arg => JSON.stringify(arg)).join(", ")})`);
  const plural = (key, count) => control.evaluate(`tp(${JSON.stringify(key)}, ${count})`);
  const stored = async id => (await ctx.call(control, "context.get", {contextId: id})).tabs.map(tab => tab.title);
  const windowOf = async id =>
    (await ctx.call(control, "context.list")).find(context => context.id === id)?.windowId ?? null;
  const native = windowId => control.evaluate(id => browser.tabs.query({windowId: id}), windowId);
  const pageTitles = async windowId => (await native(windowId)).map(tab => tab.title);
  const closeWindow = async id => {
    const windowId = await windowOf(id);
    if (windowId === null) return;
    await control.evaluate(win => browser.windows.remove(win), windowId);
    await until("the window closed", async () => (await windowOf(id)) === null);
  };

  const inChrome = async expression => {
    const {connection} = ctx.browser;
    const {result: chrome} = await connection.send("browsingContext.getTree", {"moz:scope": "chrome"});
    const {result: reply} = await connection.send("script.evaluate", {
      expression,
      target: {context: chrome.contexts[0].context},
      awaitPromise: false,
    });
    assert.notEqual(reply.type, "exception", JSON.stringify(reply.exceptionDetails));
  };
  // Lets this scenario open the real toolbar palette without a click.
  await inChrome(`Services.prefs.setBoolPref("extensions.openPopupWithoutUserGesture.enabled", true)`);

  const openPalette = async (query = "") => {
    await ctx.refocus(control);
    const page = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
    await ctx.paletteLoaded(page);
    await page.evaluate(() => {
      window.close = () => {
        window.closed_ = true;
      };
    });
    if (query) await page.keyboard.type(query);
    await ctx.settle(300);
    return page;
  };
  const status = page => ctx.text(page, "#status");
  const selected = async page => (await ctx.text(page, "#results [aria-selected=true] .label")).trim();
  // Chooses an action of the selected result with the keyboard.
  const act = async (page, label) => {
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(label);
    await ctx.settle(200);
    assert.equal(await selected(page), label);
    await page.keyboard.press("Enter");
  };

  // A named window whose two pages form one branch.
  const namedWindow = async name => {
    const pages = [`${name} root`, `${name} leaf`];
    const windowId = await control.evaluate(
      async urls => (await browser.windows.create({url: urls, focused: false})).id,
      pages.map(title => ctx.pageUrl(title)),
    );
    await until(`${name} pages loaded`, async () =>
      (await native(windowId)).every((tab, i) => tab.title === pages[i] && tab.status === "complete"),
    );
    const [root, leaf] = await ctx.call(control, "tree.get", {windowId});
    await ctx.call(control, "tab.reparent", {windowId, tabId: leaf.id, parentId: root.id});
    const {id} = await ctx.call(control, "context.bind", {windowId, name});
    assert.deepEqual(await stored(id), pages);
    return {id, name, windowId, pages, rootId: root.id};
  };

  // Alpha: the sidebar's Close branch. The sidebar page is a tab of Alpha's window, inside the branch.
  const alpha = await namedWindow("Alpha");
  await control.evaluate(id => browser.windows.update(id, {focused: true}).then(() => {}), alpha.windowId);
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
  assert.equal(await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id), alpha.windowId);
  await sidebar.waitForFunction(() => document.querySelectorAll("#tree [role=treeitem]").length === 3);
  const own = (await ctx.call(control, "tree.get", {windowId: alpha.windowId})).at(-1);
  await ctx.call(control, "tab.reparent", {windowId: alpha.windowId, tabId: own.id, parentId: alpha.rootId});
  await ctx.refocus(sidebar);
  await ctx.contextMenu(sidebar, `#tree [data-tab-id="${alpha.rootId}"] > .row`);
  await sidebar.waitForSelector("#tab-menu:not([hidden])");
  const closeBranch = await message("menuCloseBranch");
  for (let i = 0; i < 25 && !(await ctx.focused(sidebar)).includes(`"${closeBranch}"`); i++)
    await sidebar.keyboard.press("ArrowDown");
  assert.equal(await ctx.focused(sidebar), `button[role=menuitem] "${closeBranch}"`);
  await ctx.shot(sidebar, "sidebar-close-branch");
  // The page closes with its window, so the key press may get no answer.
  await Promise.race([sidebar.keyboard.press("Enter").catch(() => {}), ctx.settle(2000)]);
  await until("Alpha's window closed", async () => (await windowOf(alpha.id)) === null);
  await soft("the sidebar's Close branch empties the context", async () =>
    assert.deepEqual(await stored(alpha.id), []),
  );

  // Bravo: Close tab in the real toolbar palette's commands, on the folded root.
  const bravo = await namedWindow("Bravo");
  const closeTab = await message("commandCloseCurrent");
  const closeFromCommands = async windowId => {
    const [root] = await ctx.call(control, "tree.get", {windowId});
    await ctx.call(control, "tab.fold", {windowId, tabId: root.id, folded: true});
    await ctx.call(control, "tab.focus", {windowId, tabId: root.id});
    await control.evaluate(async id => {
      await browser.windows.update(id, {focused: true});
      await browser.browserAction.openPopup({windowId: id});
    }, windowId);
    const popup = (fn, ...args) =>
      control.evaluate(
        (code, values) => {
          const [view] = browser.extension.getViews({type: "popup"});
          return view ? new view.Function("args", `return (${code})(...args)`)(values) : null;
        },
        fn.toString(),
        args,
      );
    await until("the toolbar palette", () => popup(() => Boolean(document.querySelector("#results [role=option]"))));
    const chosen = await popup(query => {
      const search = document.querySelector("#search");
      search.value = "";
      search.dispatchEvent(new Event("input", {bubbles: true}));
      search.value = query;
      search.dispatchEvent(new Event("input", {bubbles: true}));
      return document.querySelector("#results [aria-selected=true] .label")?.textContent.trim();
    }, `>${closeTab}`);
    assert.equal(chosen, closeTab);
    await popup(() => {
      document
        .querySelector("#search")
        .dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true, cancelable: true}));
    });
  };
  await closeFromCommands(bravo.windowId);
  await until("Bravo's window closed", async () => (await windowOf(bravo.id)) === null);
  await soft("the palette's close command empties the context", async () =>
    assert.deepEqual(await stored(bravo.id), []),
  );
  await soft("Undo close branch brings the tabs back and saves them", async () => {
    const undoLabel = await message("commandUndo");
    const undo = await openPalette(`>${undoLabel}`);
    assert.equal(await selected(undo), undoLabel);
    await undo.keyboard.press("Enter");
    await until("Bravo is back", async () => (await windowOf(bravo.id)) !== null);
    await until("Bravo is saved", async () => (await stored(bravo.id)).length === 2);
    assert.deepEqual(await stored(bravo.id), bravo.pages);
    await undo.close().catch(() => {});
    await closeFromCommands(await windowOf(bravo.id));
    await until("Bravo's window closed again", async () => (await windowOf(bravo.id)) === null);
    assert.deepEqual(await stored(bravo.id), []);
  });

  // Charlie: Close branch on a palette tab result.
  const charlie = await namedWindow("Charlie");
  const closer = await openPalette("#Charlie root");
  await act(closer, closeBranch);
  await until("Charlie's window closed", async () => (await windowOf(charlie.id)) === null);
  await soft("Close branch on a tab result empties the context", async () =>
    assert.deepEqual(await stored(charlie.id), []),
  );
  await closer.close();

  const savedNone = await plural("paletteSavedTabs", 0);
  const list = await openPalette("@");
  const metas = await list.$$eval("#results [role=option]", rows =>
    rows.map(row => [row.querySelector(".label").textContent.trim(), row.querySelector(".meta")?.textContent.trim()]),
  );
  log("contexts after closing each window", metas);
  await ctx.shot(list, "three-emptied-contexts");
  await soft("all three contexts read as empty", async () => {
    for (const name of ["Alpha", "Bravo", "Charlie"])
      assert.equal(metas.find(([label]) => label === name)?.[1], savedNone, name);
  });
  await list.close();

  // Charlie is open again, empty, when its branch comes back.
  const openEmpty = async ({id, name}, shot) => {
    const palette = await openPalette(`@${name}`);
    assert.equal(await selected(palette), name);
    if (shot) await ctx.shot(palette, `${shot}-before`);
    await palette.keyboard.press("Enter");
    await ctx.settle(1500);
    const text = await status(palette);
    if (shot) await ctx.shot(palette, `${shot}-after`);
    const windowId = await windowOf(id);
    const focused = await control.evaluate(async () => (await browser.windows.getLastFocused()).id);
    log(`${name} opened from the palette`, {
      status: text,
      closed: await palette.evaluate(() => window.closed_ === true),
      tabs: windowId === null ? null : (await native(windowId)).map(tab => tab.url),
    });
    await palette.close();
    assert.equal(text, "");
    assert.notEqual(windowId, null, `${name} has a window`);
    assert.deepEqual(
      (await native(windowId)).map(tab => tab.url),
      ["about:blank"],
    );
    assert.equal(focused, windowId, `${name}'s window is in front`);
    return windowId;
  };
  const undoInto = async ({id, pages}, windowId) => {
    const undo = await openPalette(`>${await message("commandUndo")}`);
    await undo.keyboard.press("Enter");
    await until("the branch's pages are back", async () => {
      const titles = await pageTitles(windowId);
      return pages.every(title => titles.includes(title));
    });
    assert.equal(await windowOf(id), windowId);
    await undo.close().catch(() => {});
  };
  await soft("Undo close branch fills the reopened empty window and saves the branch at once", async () => {
    const windowId = await openEmpty(charlie);
    await undoInto(charlie, windowId);
    const saved = await stored(charlie.id);
    log("Charlie right after the undo", {saved, open: await pageTitles(windowId)});
    assert.deepEqual(saved, charlie.pages);
    await until("the blank tab is gone", async () => (await native(windowId)).length === charlie.pages.length);
    assert.deepEqual(await pageTitles(windowId), charlie.pages);
    await closeWindow(charlie.id);
    assert.deepEqual(await stored(charlie.id), charlie.pages);
  });
  await closeWindow(charlie.id);

  await soft("Undo close branch keeps a page that loaded in the reopened context", async () => {
    const echo = await namedWindow("Echo");
    const palette = await openPalette("#Echo root");
    await act(palette, closeBranch);
    await until("Echo's window closed", async () => (await windowOf(echo.id)) === null);
    await palette.close();
    const windowId = await openEmpty(echo);
    const [blank] = await native(windowId);
    await control.evaluate(({id, url}) => browser.tabs.update(id, {url}).then(() => {}), {
      id: blank.id,
      url: ctx.pageUrl("Echo page"),
    });
    await until("the page is saved with its title", async () => (await stored(echo.id))[0] === "Echo page");
    await undoInto(echo, windowId);
    await closeWindow(echo.id);
    const saved = await stored(echo.id);
    log("Echo after the undo and closing its window", saved);
    assert.deepEqual([...saved].sort(), [...echo.pages, "Echo page"].sort());
  });

  // Delta: three of four tabs close in Firefox, then the sidebar's × closes the last. The saved tabs are the only copy.
  // Then all tabs are selected and closed. The sidebar page is a tab of the window, and it is not saved.
  for (const [name, how] of [
    ["Delta", "×"],
    ["Foxtrot", "Close selected"],
  ]) {
    await soft(`${how} on a window's last tabs keeps the saved tabs`, async () => {
      const {id, windowId, pages, rootId} = await namedWindow(name);
      await control.evaluate(id => browser.windows.update(id, {focused: true}).then(() => {}), windowId);
      const page = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 600});
      await page.waitForFunction(() => document.querySelectorAll("#tree [role=treeitem]").length === 3);
      if (how === "×") {
        await control.evaluate(
          ids => browser.tabs.remove(ids),
          (await native(windowId)).filter(tab => pages.includes(tab.title)).map(tab => tab.id),
        );
        await page.waitForFunction(() => document.querySelectorAll("#tree [role=treeitem]").length === 1);
        await page.hover("#tree [role=treeitem] > .row");
        await ctx.shot(page, "last-tab-in-sidebar");
        await Promise.race([page.click("#tree .close-tab").catch(() => {}), ctx.settle(2000)]);
      } else {
        assert.equal(
          await page.$eval(`#tree [data-tab-id="${rootId}"]`, row => row.getAttribute("aria-expanded")),
          "true",
        );
        await page.click("#select-mode");
        await page.click("#select-visible");
        await ctx.shot(page, "all-tabs-selected-in-sidebar");
        await Promise.race([page.click("#close-selected").catch(() => {}), ctx.settle(2000)]);
      }
      await until(`${name}'s window closed`, async () => (await windowOf(id)) === null);
      // This scenario's sidebar page is a tab of the window too. An auto-save adds it when it is open for long enough.
      assert.deepEqual(
        (await stored(id)).filter(title => title !== "Context Tree"),
        pages,
      );
    });
  }

  await soft("Close group on a window's only group keeps the saved tabs, also after undo", async () => {
    const {id, windowId, pages, rootId} = await namedWindow("Golf");
    const [, leaf] = await ctx.call(control, "tree.get", {windowId});
    await control.evaluate(tab => browser.tabs.remove(tab), leaf.tabId);
    await until("one tab is left", async () => (await native(windowId)).length === 1);
    const group = await ctx.call(control, "group.create", {windowId, tabIds: [rootId], title: "Trip"});
    await ctx.call(control, "group.close", {windowId, groupId: group.id});
    await until("Golf's window closed", async () => (await windowOf(id)) === null);
    assert.deepEqual(await stored(id), pages);
    const {windowId: restored} = await ctx.call(control, "branch.undo");
    assert.equal((await ctx.call(control, "group.list", {windowId: restored}))[0].title, "Trip");
    await closeWindow(id);
    assert.deepEqual(await stored(id), pages);
  });

  await soft("an empty context's Open action says that it is empty", async () => {
    const palette = await openPalette("@Alpha");
    await palette.keyboard.press("ArrowRight");
    await ctx.settle(200);
    assert.equal(await selected(palette), await message("paletteOpenInNewWindow"));
    const text = await ctx.text(palette);
    await ctx.shot(palette, "empty-context-actions");
    assert.ok(text.includes(await message("paletteOpenEmptyDetail")), text);
    await palette.close();
  });

  // Alpha: opening the empty context with the keyboard, and closing its window untouched.
  await soft("an empty context opens as a window with a blank tab", async () => {
    await openEmpty(alpha, "open-empty-context");
    // Longer than the wait for a reopened window's about:blank tab, with a tab opened elsewhere meanwhile.
    await ctx.call(control, "tab.open", {windowId: home, url: ctx.pageUrl("Elsewhere"), active: false});
    await ctx.settle(11000);
    assert.deepEqual(await stored(alpha.id), [], "the blank tab is not saved");
    await closeWindow(alpha.id);
    assert.deepEqual(await stored(alpha.id), []);
  });
  await soft("parking an untouched empty context keeps it empty", async () => {
    await openEmpty(alpha);
    const palette = await openPalette("@Alpha");
    await act(palette, await message("parkContext"));
    await ctx.settle(300);
    await ctx.shot(palette, "park-empty-context");
    assert.match((await ctx.tab(palette))[0], /^button#park-confirm/);
    await palette.keyboard.press("Enter");
    await until("Alpha is parked", async () => (await windowOf(alpha.id)) === null);
    await until("the palette lists Alpha as parked", async () => (await status(palette)) !== "");
    await ctx.settle(300);
    await ctx.shot(palette, "parked-empty-context");
    assert.equal((await ctx.text(palette, "#preview")).includes("New Tab"), false, "no blank tab in the preview");
    await palette.close();
    assert.deepEqual(await stored(alpha.id), []);
  });
  await soft("the first page that loads in an opened empty context is saved", async () => {
    const windowId = await openEmpty(alpha);
    const [blank] = await native(windowId);
    await control.evaluate(({id, url}) => browser.tabs.update(id, {url}).then(() => {}), {
      id: blank.id,
      url: ctx.pageUrl("First page"),
    });
    // It is saved at once, and again when its title arrives.
    await until("the first page is saved with its title", async () => (await stored(alpha.id))[0] === "First page");
    assert.deepEqual(await stored(alpha.id), ["First page"]);
  });
  await closeWindow(alpha.id);

  // Bravo: Move here from a tab of the Home base window, with the keyboard. No blank tab is left with the moved page.
  await soft("moving a tab to an empty context leaves no blank tab", async () => {
    await ctx.call(control, "tab.open", {windowId: home, url: ctx.pageUrl("Traveller"), active: false});
    await until("Traveller loaded", async () => (await pageTitles(home)).includes("Traveller"));
    const mover = await openPalette("#Traveller");
    await act(mover, await message("sidebarMoveTo"));
    await mover.keyboard.type("Bravo");
    await ctx.settle(300);
    await mover.keyboard.press("Enter");
    await ctx.settle(1500);
    log("status after the move", await status(mover));
    await mover.close().catch(() => {});
    const windowId = await windowOf(bravo.id);
    assert.notEqual(windowId, null, "Bravo has a window");
    assert.deepEqual(await pageTitles(windowId), ["Traveller"]);
    assert.deepEqual(await stored(bravo.id), ["Traveller"]);
  });
  await closeWindow(bravo.id);

  // Solo: removing the only tab of a saved context from tab results. The name is long, to check that the message fits.
  const soloName = "Solo weekend trip to the lakes with a rather long name";
  const {id: soloId} = await ctx.call(control, "context.import", {
    name: soloName,
    containers: [],
    tabs: ["Ferry times", "Hotel list"].map((title, i) => ({
      id: String(i),
      parentId: null,
      title,
      url: ctx.pageUrl(title),
      active: i === 0,
      pinned: false,
      folded: false,
      containerId: null,
    })),
  });
  await control.evaluate(() => browser.storage.local.set({"searchIncludeSavedContexts.v1": true}));
  const remover = await openPalette();
  const removeTab = async title => {
    await remover.$eval("#search", input => {
      input.value = "";
      input.dispatchEvent(new Event("input", {bubbles: true}));
    });
    await remover.keyboard.type(`#${title}`);
    await ctx.settle(300);
    assert.equal(await selected(remover), title);
    await remover.keyboard.press("ArrowRight");
    await remover.waitForSelector("body[data-step=actions]");
    await remover.keyboard.type(await remover.evaluate(() => browser.i18n.getMessage("paletteRemoveSavedTab")));
    await ctx.settle(200);
    await remover.keyboard.press("Enter");
    await until("the message", async () => (await status(remover)) !== "");
    assert.match(await ctx.focused(remover), /^input#search/);
    return status(remover);
  };
  const first = await removeTab("Ferry times");
  const last = await removeTab("Hotel list").then(async () => {
    await until("the tab is removed", async () => (await stored(soloId)).length === 0);
    await ctx.settle(300);
    return status(remover);
  });
  log("messages", {first, last});
  await ctx.shot(remover, "last-saved-tab-removed-dark");
  await ctx.colorScheme(remover, "light");
  await ctx.shot(remover, "last-saved-tab-removed-light");
  await soft("removing the last saved tab says that the context is empty", async () => {
    assert.notEqual(first, last);
    assert.equal(last, await message("paletteRemovedLastSavedTab", soloName));
  });
  await remover.close();

  // A paired client opens the empty context over native messaging. Only macOS runs start this checkout's host.
  if (process.platform === "darwin") {
    await soft("context-tree open opens the empty context", async () => {
      const settings = await ctx.openExtensionPage("options.html", {width: 1200, height: 900});
      await settings.waitForFunction(async () => (await browser.runtime.sendMessage({bridge: "connect"})).ok);
      await ctx.bridge("pair", "--no-wait", "--name", "Demo CLI");
      const card = "#client-pairings .client-card";
      await settings.waitForSelector(card);
      await settings.$eval(card, element => element.scrollIntoView({block: "center"}));
      const boxes = await settings.$$(`${card} .client-scopes > label input`);
      for (const box of boxes.slice(0, 2)) await box.click(); // all contexts, parked ones too
      await settings.click(`${card} .actions button.primary`);
      await ctx.answerFirefox(true);
      await settings.waitForFunction(() => !document.querySelector("#client-pairings .client-card"));
      const reply = await ctx.bridge("open", soloName, "--json");
      log("context-tree open", reply);
      assert.equal(reply.status, 0, reply.stderr);
      assert.equal(JSON.parse(reply.stdout).opened, true);
      const windowId = await windowOf(soloId);
      assert.notEqual(windowId, null);
      assert.equal((await native(windowId)).length, 1);
    });
  }

  log("failures", failures);
  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
