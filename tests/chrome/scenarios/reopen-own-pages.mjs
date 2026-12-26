// A context reopens Context Tree's own pages in Chrome, such as Settings, instead of a placeholder that names their
// address. A page of the browser still gets the placeholder, as in Firefox. So does a page of another extension, whose
// address anyone can know in Chrome: from an imported context, it must not run.
import {mkdirSync, writeFileSync} from "node:fs";
import {join} from "node:path";

export default async function reopenOwnPages(ctx) {
  const {assert} = ctx;
  const page = await ctx.openExtensionPage("analytics.html");
  const tabs = id => page.evaluate(windowId => browser.tabs.query({windowId}), id);
  const until = async (label, check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${label}`);
  };
  const urls = [
    ctx.pageUrl("Recipes"),
    ctx.url("options.html#tabs"),
    ctx.url("group.html#Reading%20list"),
    "chrome://version/",
  ];
  const work = await page.evaluate(async url => (await browser.windows.create({url})).id, urls);
  await until("the pages loaded", async () => {
    const opened = await tabs(work);
    return opened.length === urls.length && opened.every(tab => tab.status === "complete");
  });
  await ctx.call(page, "context.park", {windowId: work, name: "Work"});

  // From the palette, with the keyboard.
  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await ctx.paletteLoaded(palette);
  await palette.keyboard.type("@Work");
  await ctx.settle();
  await palette.keyboard.press("Enter").catch(() => {});
  let windowId;
  await until("Work open", async () => {
    windowId = (await ctx.call(page, "context.list")).find(context => context.name === "Work").windowId;
    return windowId && (await tabs(windowId)).filter(tab => tab.status === "complete").length === urls.length;
  });
  await ctx.settle();
  const reopened = await tabs(windowId);
  ctx.log(
    "reopened",
    reopened.map(({title, url}) => ({title, url})),
  );
  const settings = reopened.find(tab => tab.url.includes("options.html"));
  if (settings) await page.evaluate(id => browser.tabs.update(id, {active: true}), settings.id);
  await ctx.settle(800);
  ctx.screen("settings-reopened");
  assert.deepEqual(
    reopened.slice(0, 3).map(tab => tab.url),
    urls.slice(0, 3),
  );
  assert.ok(reopened[3].url.startsWith(ctx.url("placeholder.html#")), reopened[3].url);
  const saved = (await ctx.call(page, "tree.get", {windowId})).map(tab => tab.url);
  assert.deepEqual(saved, urls, "the tree keeps the address behind the placeholder");

  const folder = join(ctx.outDir, "other-extension");
  mkdirSync(folder);
  writeFileSync(join(folder, "manifest.json"), '{"manifest_version": 3, "name": "Other", "version": "1.0"}');
  writeFileSync(join(folder, "page.html"), '<title>Other page</title><script src="page.js"></script>');
  writeFileSync(join(folder, "page.js"), 'document.title = "It ran";');
  const other = await ctx.browser.installExtension(folder);
  const url = `chrome-extension://${other.id}/page.html#delete`;
  const row = {title: "Other page", parentId: null, pinned: false, folded: false, containerId: null};
  const shared = await ctx.call(page, "context.import", {name: "Shared", tabs: [{...row, id: "a", url, active: true}]});
  const opened = await ctx.call(page, "context.open", {contextId: shared.id});
  await until("the shared context loaded", async () => (await tabs(opened.windowId))[0]?.status === "complete");
  const [tab] = await tabs(opened.windowId);
  ctx.log("a page of another extension", {title: tab.title, url: tab.url});
  assert.ok(tab.url.startsWith(ctx.url("placeholder.html#")), tab.url);
  assert.equal(tab.title, "Other page");
  assert.deepEqual(ctx.consoleErrors, []);
}
