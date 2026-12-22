// The palette on first run, with a very long tab title, with a long connection error, and its key names.
// Run it with --locale pl too. For Windows and Linux key names on a Mac, add
//   --pref general.platform.override=Win32
// The real toolbar popup is checked only with --pref extensions.openPopupWithoutUserGesture.enabled=true
import {rmSync} from "node:fs";
import {join} from "node:path";

const TEXTS = {
  en: {
    noContexts: "No contexts yet. Name this window to create one.",
    typeName: "Type a name to create a context.",
  },
  pl: {
    noContexts: "Nie ma jeszcze kontekstów. Nazwij to okno, aby utworzyć pierwszy.",
    typeName: "Wpisz nazwę, aby utworzyć kontekst.",
  },
};
const SIZE = {width: 780, height: 580};
const LONG_TITLE = "Quarterly planning and research notes ".repeat(27).trim();

export default async function palettePolish(ctx) {
  const {assert, log} = ctx;
  // Checks are collected, so a run against an older version reports every one that fails.
  const failures = [];
  const check = (name, actual, expected = true) => {
    log(name, actual);
    try {
      assert.deepEqual(actual, expected);
    } catch {
      failures.push({name, actual, expected});
    }
  };

  await ctx.openTab(ctx.pageUrl("Alpha page"));
  let page = await ctx.openExtensionPage("contexts.html", SIZE);
  await page.waitForSelector("#results > li");
  const locale = await page.evaluate(() => document.documentElement.lang);
  const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
  const texts = TEXTS[locale];
  const message = (...args) => page.evaluate((...values) => browser.i18n.getMessage(...values), ...args);
  const empty = () => page.$$eval("#results .empty", items => items.map(item => item.textContent));
  const selected = () =>
    page.evaluate(() => document.querySelector("#results [aria-selected=true] .label")?.textContent ?? null);
  const type = async text => {
    await page.keyboard.type(text);
    await ctx.settle();
  };
  const onSearch = async when => assert.match(await ctx.focused(page), /^input#search/, when);
  // The footer's hints without their keys, and the preview's buttons.
  const offers = () =>
    page.evaluate(() => ({
      hints: [...document.querySelectorAll("#key-hints > *")]
        .filter(hint => hint.offsetWidth)
        .map(hint => hint.lastChild.textContent.trim()),
      buttons: document.querySelectorAll("#preview button").length,
    }));
  log("page", {locale, mac});

  // ---- #116: first run
  const nameWindow = await message("paletteNameWindow");
  check("Contexts explains that there are none", await empty(), [texts.noContexts]);
  check("and offers to name this window", await selected(), nameWindow);
  check(
    "nothing says there is no preview",
    !(await ctx.text(page, "#preview")).includes(await message("paletteNothingToPreview")),
  );
  await onSearch("on opening");
  await ctx.shot(page, "first-run-contexts");
  await type("work");
  check("a query changes nothing", [await empty(), await selected()], [[texts.noContexts], nameWindow]);
  await page.keyboard.press("Escape");
  await ctx.colorScheme(page, "light");
  await ctx.shot(page, "first-run-contexts-light");
  await ctx.colorScheme(page, "dark");

  const popup = await page.evaluate(async () => {
    const {id} = await browser.windows.getCurrent();
    try {
      await browser.browserAction.openPopup({windowId: id});
    } catch (error) {
      return {skipped: error.message};
    }
    for (let i = 0; i < 50; i++) {
      const [view] = browser.extension.getViews({type: "popup"});
      if (view?.document.querySelector("#results > li")) {
        const found = {
          empty: view.document.querySelector("#results .empty")?.textContent,
          selected: view.document.querySelector("#results [aria-selected=true] .label")?.textContent,
        };
        view.close();
        return found;
      }
      await new Promise(done => setTimeout(done, 100));
    }
    return {skipped: "the popup did not load"};
  });
  if (popup.skipped) log("toolbar popup not checked", popup.skipped);
  else check("the toolbar popup says the same", popup, {empty: texts.noContexts, selected: nameWindow});
  await ctx.refocus(page);

  // ---- #116: Move without a context
  await type(">");
  await type(await message("commandMoveCurrent"));
  await page.keyboard.press("Enter");
  await page.waitForSelector("body[data-step=move]");
  await ctx.settle();
  check("Move asks for a name", await empty(), [texts.typeName]);
  check("and shows the tab that moves", (await page.$$("#preview .targets li")).length, 1);
  await onSearch("in the move step");
  check("with nothing to choose, Enter is not offered", await offers(), {
    hints: [await message("hintBack")],
    buttons: 0,
  });
  await ctx.shot(page, "first-run-move");
  await page.keyboard.down("Alt");
  await page.keyboard.press("KeyD");
  await page.keyboard.up("Alt");
  check("the descendants key works", await page.$eval("#preview", box => !!box.querySelector("input")?.checked));
  await onSearch("after the descendants key");
  await type("Fresh");
  check(
    "a name offers the new context",
    [await empty(), await selected()],
    [[], await message("paletteMoveToNewContext", ["Fresh"])],
  );
  check("with a name, Enter is offered", (await offers()).hints.length, 2);
  await ctx.shot(page, "first-run-move-named");
  await page.keyboard.press("Escape");
  await onSearch("back on Commands");

  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  await sidebar.waitForSelector("#tree [role=treeitem]");
  await ctx.contextMenu(sidebar, '#tree [role=treeitem][aria-label="Alpha page"] .row');
  await sidebar.waitForSelector("#tab-menu:not([hidden])");
  const moveLabel = await message("menuMoveTab");
  const items = await sidebar.$$("#tab-menu [role=menuitem]");
  const labels = await Promise.all(items.map(item => item.evaluate(node => node.textContent)));
  log("tab menu", labels);
  await items[labels.findIndex(label => label.includes(moveLabel))].click();
  await sidebar.waitForSelector("#move-dialog[open]");
  check("the sidebar's Move dialog asks for a name", await ctx.text(sidebar, "#move-empty"), texts.typeName);
  assert.match(await ctx.focused(sidebar), /^input#move-search/);
  await ctx.shot(sidebar, "first-run-sidebar-move");
  await sidebar.keyboard.type("Fresh");
  await ctx.settle();
  assert.equal(await sidebar.$eval("#move-empty", node => node.hidden), true);
  await sidebar.keyboard.press("Escape");
  await sidebar.close();

  // ---- #116: the offered action names the window
  await page.close();
  page = await ctx.openExtensionPage("contexts.html", SIZE);
  await page.waitForSelector("#results > li");
  await page.keyboard.press("Enter");
  await ctx.settle();
  const naming = await page.evaluate(() => document.body.dataset.step ?? null);
  check("Enter starts naming this window", naming, "rename");
  if (naming) {
    await onSearch("in the naming step");
    await type("Research");
    await ctx.shot(page, "first-run-naming");
    // Saving closes the palette.
    await page.keyboard.press("Enter");
    await ctx.settle(500);
  }
  page = await ctx.openExtensionPage("contexts.html", SIZE);
  await page.waitForSelector("#results > li");
  const names = (await ctx.call(page, "context.list")).map(({name}) => name);
  check("the context exists", names, ["Research"]);
  check("and is listed without the explanation", [await empty(), await selected()], [[], "Research"]);

  // ---- #226: the back link beside a very long title
  await ctx.openTab(ctx.pageUrl(LONG_TITLE, "long"));
  await page.close();
  page = await ctx.openExtensionPage("contexts.html#tabs", SIZE);
  await page.waitForSelector("#results [role=option]");
  await type("quarterly");
  await page.keyboard.press("ArrowRight");
  await page.waitForSelector("body[data-step=actions]");
  for (const [name, action, step] of [
    ["rename", await message("menuRenameTab"), "tab-name"],
    ["move", await message("sidebarMoveTo"), "move"],
  ]) {
    await type(action);
    await page.keyboard.press("Enter");
    await page.waitForSelector(`body[data-step=${step}]`);
    const crumb = await page.evaluate(() => {
      const back = document.querySelector("#back");
      const range = document.createRange();
      range.selectNodeContents(back);
      const title = document.querySelector("#crumb-title");
      return {
        text: back.textContent,
        lines: new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size,
        whole: back.scrollWidth <= back.clientWidth,
        titleShortened: title.scrollWidth > title.clientWidth,
        inside: title.getBoundingClientRect().right <= innerWidth,
      };
    });
    check(`the back link is on one line (${name})`, crumb, {
      text: `‹ ${await message("paletteActions")}`,
      lines: 1,
      whole: true,
      titleShortened: true,
      inside: true,
    });
    await ctx.shot(page, `long-title-${name}`);
    if (step === "move") {
      check(
        "the move step names its key",
        await page.evaluate(() => {
          const key = document.querySelector("#preview .option-row kbd");
          return key && [key.textContent, key.ariaLabel];
        }),
        mac ? ["⌥D", "Option D"] : ["Alt+D", "Alt D"],
      );
    }
    await page.keyboard.press("Escape");
    await page.waitForSelector("body[data-step=actions]");
    await page.$eval("#search", field => field.select());
  }

  // ---- #97: key names in the footer and beside commands
  await page.evaluate(() => browser.commands.update({name: "search-tabs", shortcut: "Ctrl+Alt+Period"}));
  await page.close();
  page = await ctx.openExtensionPage("contexts.html#all", SIZE);
  await page.waitForSelector("#results [role=option]");
  const chips = await page.$$eval(".chip", items =>
    items.map(chip => [chip.querySelector("kbd").textContent, chip.title.split(": ")[1]]),
  );
  check(
    "footer keys",
    chips,
    mac
      ? [
          ["⌃B", "Control+B"],
          ["⌃⇧1", "Control+Shift+1"],
          ["⌃⇧2", "Control+Shift+2"],
        ]
      : [
          ["Ctrl+B", "Ctrl+B"],
          ["Ctrl+Shift+1", "Ctrl+Shift+1"],
          ["Ctrl+Shift+2", "Ctrl+Shift+2"],
        ],
  );
  await ctx.shot(page, "footer-keys");
  // The hints name the highlighted result's action, so their width changes from row to row.
  const footer = [];
  const count = (await page.$$("#results [role=option]")).length;
  for (let i = 0; i < count; i++) {
    footer.push(
      await page.evaluate(() => {
        const rect = node => node.getBoundingClientRect();
        const hints = rect(document.querySelector("#key-hints"));
        const visible = [...document.querySelectorAll("#key-hints > :not(.optional)")].map(node => {
          const {top, bottom, left, right} = rect(node);
          if (top >= hints.bottom) return "dropped";
          return left >= hints.left - 1 && right <= hints.right + 1 && bottom <= hints.bottom + 1 ? "whole" : "cut";
        });
        const parts = [...document.querySelectorAll(".chip, #key-hints, #settings")].map(rect);
        return {
          action: document.querySelector("#key-hints").firstChild.textContent,
          oneRow:
            parts.every(({top, bottom}) => Math.abs((top + bottom - parts[0].top - parts[0].bottom) / 2) < 3) &&
            parts.every(({left}, index) => left >= (parts[index - 1]?.right ?? 0)) &&
            parts.at(-1).right <= innerWidth,
          hints: visible,
        };
      }),
    );
    await page.keyboard.press("ArrowDown");
  }
  log("footer per result", footer);
  check(
    "the footer is one row, and its hints are whole",
    footer.filter(({oneRow, hints}) => !oneRow || hints[0] !== "whole" || hints.includes("cut")),
    [],
  );
  check(
    "the actions hint fits beside the chips",
    footer.filter(({hints}) => hints.includes("dropped")).map(({action}) => action),
    [],
  );
  await page.keyboard.press("PageUp");
  await page.keyboard.press("PageUp");
  check(
    "the close key",
    await page.$$eval("#preview .actions kbd", keys => keys.map(key => [key.textContent, key.ariaLabel])[1]),
    mac ? ["⇧⌫", "Shift Backspace"] : ["Shift+Del", "Shift Delete"],
  );
  await type("zzzz");
  check("without a match, Enter is not offered", await offers(), {hints: [], buttons: 0});
  await ctx.shot(page, "no-match");
  await page.keyboard.press("Escape");
  await type(">");
  await type(await message("commandSearchTabs"));
  check(
    "a command's key",
    await page.$eval("#results [aria-selected=true] .meta", key => [key.textContent, key.ariaLabel]),
    mac ? ["⌥⌘.", "Option Command ."] : ["Ctrl+Alt+.", "Ctrl Alt ."],
  );
  await ctx.shot(page, "command-key");

  // ---- #210: the whole connection error
  rmSync(join(ctx.bridgeDir, "home/Library/Application Support/Mozilla/NativeMessagingHosts/context_tree.json"), {
    force: true,
  });
  await page.evaluate(() => browser.runtime.sendMessage({bridge: "disconnect"}));
  await page.$eval("#search", field => field.select());
  await type(await message("commandConnectLocalClients"));
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#status").textContent.includes("doctor"));
  await ctx.settle();
  const error = await page.$eval("#status", status => {
    const range = document.createRange();
    range.selectNodeContents(status);
    const rects = [...range.getClientRects()];
    const box = status.getBoundingClientRect();
    return {
      text: status.textContent,
      lines: new Set(rects.map(rect => Math.round(rect.top))).size,
      whole:
        status.scrollHeight <= status.clientHeight &&
        rects.every(rect => rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1 && rect.bottom <= innerHeight),
    };
  });
  log("connection error", error);
  check("the whole connection error shows", error.whole);
  check(
    "the result and its preview stay above it",
    await page.evaluate(() => {
      const bottom = id => document.querySelector(id).getBoundingClientRect().bottom;
      return (
        bottom("#results [aria-selected=true]") <= document.querySelector("#preview").getBoundingClientRect().top &&
        bottom("#preview") <= document.querySelector("footer").getBoundingClientRect().top + 1
      );
    }),
  );
  await onSearch("after the error");
  await ctx.shot(page, "connection-error");
  await ctx.colorScheme(page, "light");
  await ctx.shot(page, "connection-error-light");

  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
