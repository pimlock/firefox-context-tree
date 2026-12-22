import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";

// ctx.consoleErrors has every console.error, uncaught error and unhandled rejection of the extension's own pages and
// background script, once each, and nothing from anyone else (#239). The errors are injected into the unchanged pages.
export default async function extensionErrors(ctx) {
  const {assert} = ctx;
  const expected = ctx.expectedErrors;
  // The injected code's own file and line tell nothing here.
  const recorded = () => ctx.consoleErrors.map(line => line.replace(/ \([^()]*:\d+\)$/, "")).sort();
  const expect = (source, marker) =>
    ctx.expectErrors(
      `[${source}] ${marker} console Error: reason {"tabs":2}`,
      `[${source}] uncaught: Error: ${marker} thrown`,
      `[${source}] unhandled rejection: Error: ${marker} rejected`,
      `[${source}] unhandled rejection: ${marker} rejected text`,
    );
  const check = async () => {
    await ctx.flushConsoleErrors();
    assert.deepEqual(recorded(), [...expected].sort());
  };
  // Fails in one of the extension's documents, reached from `page`, as that document's own script would.
  const fail = (page, view, marker, {close = false} = {}) =>
    page.evaluate(
      (type, name, closing) => {
        const window =
          type === "page"
            ? globalThis
            : type === "background"
              ? browser.extension.getBackgroundPage()
              : browser.extension.getViews({type})[0];
        const code = `
          console.error(marker + " console", new Error("reason"), {tabs: 2});
          Promise.reject(new Error(marker + " rejected"));
          Promise.reject(marker + " rejected text");
          setTimeout(() => {
            if (closing) window.close();
            throw new Error(marker + " thrown");
          });`;
        new window.Function("marker", "closing", code)(name, closing);
        // Until the timeout above has run.
        if (!closing) return new Promise(done => window.setTimeout(done));
      },
      view,
      marker,
      close,
    );

  await ctx.flushConsoleErrors();
  assert.deepEqual(ctx.consoleErrors, [], "starting the extension reports nothing");

  for (const path of ["sidebar.html", "contexts.html", "options.html#tools", "tabs.html#github.com"]) {
    const page = await ctx.openExtensionPage(path);
    await fail(page, "page", path);
    expect(path, path);
    await check();
    await page.close();
  }

  const settings = await ctx.openExtensionPage("options.html");
  await fail(settings, "background", "in the background");
  expect("background script", "in the background");
  await check();

  // The real sidebar panel and toolbar popup, which are not tabs.
  await settings.evaluate(() =>
    document.addEventListener("click", () => browser.sidebarAction.open(), {once: true, capture: true}),
  );
  await settings.click("h1");
  await ctx.inFirefox(`Services.prefs.setBoolPref("extensions.openPopupWithoutUserGesture.enabled", true)`);
  await ctx.refocus(settings);
  for (const [view, path] of [
    ["sidebar", "sidebar.html"],
    ["popup", "contexts.html"],
  ]) {
    if (view === "popup") await settings.evaluate(() => browser.browserAction.openPopup());
    await settings.waitForFunction(
      type => browser.extension.getViews({type})[0]?.document.readyState === "complete",
      {timeout: 10000},
      view,
    );
    await fail(settings, view, `real ${view}`);
    expect(path, `real ${view}`);
    await check();
  }

  // Errors of a page that closes in the same moment.
  for (let index = 0; index < 5; index++) {
    const url = ctx.url(`tabs.html#closing-${index}`);
    await settings.evaluate(target => browser.tabs.create({url: target, active: false}), url);
    const page = await ctx.openedPage(url);
    // The page can be gone before it answers.
    await fail(page, "page", `closing ${index}`, {close: true}).catch(() => {});
    expect(`tabs.html#closing-${index}`, `closing ${index}`);
    await settings.waitForFunction(
      async target => !(await browser.tabs.query({})).some(tab => tab.url === target),
      {timeout: 5000},
      url,
    );
    await check();
  }

  // Errors in a page's last handlers. Firefox reports a rejection there without its value.
  for (let index = 0; index < 5; index++) {
    const page = `tabs.html#leaving-${index}`;
    const leaving = await ctx.openExtensionPage(page);
    await leaving.evaluate(() => {
      window.addEventListener("pagehide", () => {
        console.error("leaving console");
        throw new Error("leaving thrown");
      });
      window.addEventListener("pagehide", async () => {
        throw new Error("leaving rejected");
      });
      // Still running when the page closes, which Firefox reports in a message of its own.
      browser.runtime.sendMessage({v: 1, method: "context.list"});
      window.close();
    });
    ctx.expectErrors(
      `[${page}] leaving console`,
      `[${page}] uncaught: Error: leaving thrown`,
      `[${page}] unhandled rejection: Error: leaving rejected`,
    );
  }
  const unloadedMessages = () =>
    ctx.inFirefox(
      `Services.console.getMessageArray().filter(({message}) => message.includes("after context unloaded")).length`,
    );
  for (let tries = 0; !(await unloadedMessages()) && tries < 50; tries++) await ctx.settle(100);
  assert.ok(await unloadedMessages(), "Firefox wrote its own message about a closed page");
  await check();

  // Scripts that don't exist.
  for (const [view, source] of [
    ["page", "options.html"],
    ["background", "background script"],
  ]) {
    await settings.evaluate(
      type =>
        new Promise(done => {
          const {document} = type === "page" ? window : browser.extension.getBackgroundPage();
          const script = document.createElement("script");
          script.src = "missing.js";
          script.onerror = done;
          document.head.append(script);
        }).then(() => {}),
      view,
    );
    ctx.expectErrors(`[${source}] script: Loading failed for the <script> with source “${ctx.url("missing.js")}”.`);
    await check();
  }

  // Errors reach the list without a flush too, and keep coming when the first window has closed.
  await settings.evaluate(async () => {
    const {id, windowId} = await browser.tabs.getCurrent();
    await browser.windows.create({tabId: id});
    await browser.windows.remove(windowId);
  });
  await fail(settings, "page", "second window");
  expect("options.html", "second window");
  for (let tries = 0; ctx.consoleErrors.length < expected.length && tries < 50; tries++) await ctx.settle(100);
  assert.deepEqual(recorded(), [...expected].sort());

  // Another extension, Firefox itself, and messages Firefox writes about a page that did not fail.
  const other = mkdtempSync(join(ctx.outDir, "other-extension-"));
  try {
    const manifest = {manifest_version: 2, name: "Other", version: "1", background: {scripts: ["background.js"]}};
    writeFileSync(join(other, "manifest.json"), JSON.stringify(manifest));
    writeFileSync(
      join(other, "background.js"),
      `console.error("other"); Promise.reject(new Error("other")); throw new Error("other");`,
    );
    await ctx.browser.installExtension(other);
  } finally {
    rmSync(other, {recursive: true, force: true});
  }
  await ctx.inFirefox(`{
    console.error("Firefox");
    Promise.reject(new Error("Firefox"));
    setTimeout(() => { throw new Error("Firefox"); });
    null;
  }`);
  await settings.evaluate(() => {
    browser.i18n.getMessage("noSuchMessage");
    console.warn("a warning");
    Promise.reject(new Error("handled")).catch(() => {});
  });
  await ctx.settle(500);
  await check();

  // A web page's errors are recorded too, under its address.
  const url = ctx.pageUrl("Web page");
  const web = await ctx.openTab(url);
  await web.evaluate(() => console.error("from the web page"));
  ctx.expectErrors(`[${url}] from the web page`);
  for (let tries = 0; ctx.consoleErrors.length < expected.length && tries < 50; tries++) await ctx.settle(100);
  await check();
}
