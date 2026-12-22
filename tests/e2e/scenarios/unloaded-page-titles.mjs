// Page titles of unloaded tabs (#105). A window converted by bridge/sidebery.py is imported and opened: a tab with a
// custom title keeps its page title in Firefox's tab strip, its row's tooltip and description, and both rename views.
// A tab from an older import file, which has no page title, never shows its URL as one, and parking it before it
// loads does not save the URL as one. Works with --locale pl. The conversion needs uv.

import {execFileSync} from "node:child_process";
import {readFileSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));

// Python writes the session file, because Node has no LZ4.
const writeSession = `
import json, sys, lz4.block
data = json.load(sys.stdin)
open(sys.argv[1], "wb").write(b"mozLz40\\0" + lz4.block.compress(json.dumps(data).encode()))
`;

function convertedWindow(ctx, tabs) {
  const session = join(ctx.outDir, "sessionstore.jsonlz4");
  const output = join(ctx.bridgeDir, "import.json");
  const key = "extension:{3c078156-979c-498b-8990-85f7987dd929}:data";
  const rows = tabs.map(({url, title, customTitle}, id) => ({
    entries: [{url, title}],
    index: 1,
    extData: {[key]: JSON.stringify({id, customTitle})},
  }));
  const python = (args, options) =>
    execFileSync("uv", ["run", "--locked", "python", ...args], {
      cwd: root,
      ...options,
      stdio: ["pipe", "pipe", "inherit"],
    });
  python(["-c", writeSession, session], {input: JSON.stringify({windows: [{tabs: rows, selected: 1}]})});
  python(["bridge/sidebery.py", session, "--name", "Imported", "--output", output]);
  return JSON.parse(readFileSync(output, "utf8"));
}

export default async function unloadedPageTitles(ctx) {
  const {assert, log} = ctx;
  const problems = [];
  // Every difference is logged before the run fails, so a run against another build shows all of them.
  const check = (what, actual, expected) => {
    log(what, actual);
    try {
      assert.deepEqual(actual, expected, what);
    } catch (error) {
      problems.push(error.message);
    }
  };
  const until = async (what, done) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await done()) return;
      await ctx.settle(50);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const setup = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  const label = (key, ...subs) => setup.evaluate(`t(${JSON.stringify(key)}, ${JSON.stringify(subs)})`);

  const specUrl = ctx.pageUrl("Quarterly report");
  const oldUrl = ctx.pageUrl("Travel plans");
  const plainUrl = ctx.pageUrl("Reading list");
  const params = convertedWindow(ctx, [
    {url: ctx.pageUrl("Start"), title: "Start"},
    {url: specUrl, title: "Quarterly report", customTitle: "Q3 numbers"},
    {url: oldUrl, title: "Travel plans", customTitle: "Holiday"},
    {url: plainUrl, title: plainUrl},
  ]);
  // Import files written before page titles were kept do not have the field.
  delete params.tabs[2].pageTitle;
  writeFileSync(join(ctx.outDir, "import.json"), JSON.stringify(params, null, 2));
  const {id: contextId} = await ctx.call(setup, "context.import", params);

  const open = async () => {
    const {windowId} = await ctx.call(setup, "context.open", {contextId});
    await until("tabs opened", async () => {
      const tabs = await setup.evaluate(id => browser.tabs.query({windowId: id}), windowId);
      return tabs.length === 4 && tabs[0].status === "complete" && tabs[0].title === "Start";
    });
    return windowId;
  };
  let windowId = await open();
  const strip = await setup.evaluate(id => browser.tabs.query({windowId: id}), windowId);
  check(
    "Firefox's tab strip",
    strip.map(({title, discarded}) => [title, discarded]),
    [
      ["Start", false],
      ["Quarterly report", true],
      [oldUrl, true],
      [plainUrl, true],
    ],
  );

  // The sidebar shows its own window. The opened window is focused, so this page joins it until the context is parked.
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 640});
  assert.equal(await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id), windowId);
  const row = name =>
    sidebar.evaluate(text => {
      const item = [...document.querySelectorAll("#tree [role=treeitem]")].find(
        entry => entry.querySelector(".tab-title").textContent === text,
      );
      return item && {id: item.dataset.tabId, tip: item.querySelector(".tab").title, about: item.ariaDescription ?? ""};
    }, name);
  await until("imported rows", async () => !!(await row("Holiday")));
  const pageTitleLabel = await label("tabNamePageTitle", "");
  const titleLine = await label("tabNamePageTitle", "Quarterly report");
  const spec = await row("Q3 numbers");
  const holiday = await row("Holiday");
  check(
    "tooltip and description with a page title",
    [spec.tip.includes(titleLine), spec.about.includes(titleLine)],
    [true, true],
  );
  check(
    "tooltip and description without one",
    [holiday.tip.includes(pageTitleLabel.trim()), holiday.about.includes(pageTitleLabel.trim())],
    [false, false],
  );
  await ctx.shot(sidebar, "sidebar-imported");

  // Rename dialog, from each row's menu.
  const renameLabel = await label("menuRenameTab");
  const openRename = async id => {
    await ctx.contextMenu(sidebar, `#tree [data-tab-id="${id}"] > .row`);
    await sidebar.waitForSelector("#tab-menu:not([hidden])");
    for (let i = 0; i < 20 && (await ctx.focused(sidebar)) !== `button[role=menuitem] "${renameLabel}"`; i++) {
      await sidebar.keyboard.press("ArrowDown");
    }
    await sidebar.keyboard.press("Enter");
    await sidebar.waitForSelector("#tab-name-dialog[open]");
    assert.match(await ctx.focused(sidebar), /^input#tab-name/);
    return ctx.text(sidebar, "#tab-name-page");
  };
  const focusedRow = () => sidebar.evaluate(() => document.activeElement.closest?.("[role=treeitem]")?.dataset.tabId);
  const closed = () => until("dialog closed", () => sidebar.$eval("#tab-name-dialog", dialog => !dialog.open));
  check("rename dialog with a page title", await openRename(spec.id), titleLine);
  await ctx.shot(sidebar, "rename-with-page-title");
  await sidebar.keyboard.press("Escape");
  await closed();
  assert.equal(await focusedRow(), spec.id, "Escape puts focus back on the row");
  check("rename dialog without one", await openRename(holiday.id), "");
  await ctx.shot(sidebar, "rename-without-page-title");
  await sidebar.keyboard.press("Escape");
  await closed();

  // Saving an unnamed unloaded tab's URL unchanged leaves it unnamed.
  const plain = await row(plainUrl);
  await openRename(plain.id);
  await sidebar.keyboard.press("Enter");
  await closed();
  assert.equal(await focusedRow(), plain.id, "Enter puts focus back on the row");
  const tree = await ctx.call(sidebar, "tree.get", {windowId});
  check("URL saved unchanged as a name", tree.find(tab => tab.id === plain.id).label ?? null, null);

  // Park before the tabs load. The first one is selected again, so closing the sidebar page loads no other.
  await setup.evaluate(id => browser.tabs.update(id, {active: true}), strip[0].id);
  await sidebar.close();
  await ctx.refocus(setup);
  await ctx.call(setup, "context.park", {windowId});
  const saved = (await ctx.call(setup, "context.get", {contextId})).tabs;
  check(
    "saved page titles",
    saved.map(({pageTitle}) => pageTitle ?? null),
    ["Start", "Quarterly report", null, null],
  );

  // The palette's rename step for the parked tabs.
  await setup.evaluate(() => browser.storage.local.set({"searchIncludeSavedContexts.v1": true}));
  for (const [name, line] of [
    ["Q3 numbers", titleLine],
    ["Holiday", null],
  ]) {
    const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
    await palette.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
    await palette.type("#search", `#${name}`);
    await ctx.settle();
    await palette.keyboard.press("ArrowRight");
    await palette.keyboard.type(renameLabel.replace("…", ""));
    await ctx.settle();
    await palette.keyboard.press("Enter");
    await palette.waitForFunction(() => document.body.dataset.step === "tab-name");
    const preview = await ctx.text(palette, "#preview");
    check(
      `palette rename step for ${name}`,
      line ? preview.includes(line) : preview.includes(pageTitleLabel.trim()),
      !!line,
    );
    await ctx.shot(palette, `palette-rename-${line ? "with" : "without"}-page-title`);
    await palette.close();
  }

  // Reopened unloaded, the tabs show the same titles as before.
  await ctx.refocus(setup);
  windowId = await open();
  const again = await setup.evaluate(id => browser.tabs.query({windowId: id}), windowId);
  check(
    "Firefox's tab strip after parking",
    again.slice(1).map(({title}) => title),
    ["Quarterly report", oldUrl, plainUrl],
  );

  assert.deepEqual(problems, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
