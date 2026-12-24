// Installing the Chrome build opens the getting-started steps, without the one about Firefox's own tab bar and
// without Firefox's name. They are checked off in Chrome too, also after its service worker has stopped.
export const launchOptions = {keepWelcome: true, attachWorker: false};

export default async function gettingStarted(ctx) {
  const {assert} = ctx;
  const page = ctx.welcome;
  const steps = () => page.$$eval("#welcome-steps > li", items => items.map(item => item.className));
  const waitForSteps = async expected => {
    for (let attempt = 0; attempt < 50 && (await steps()).join() !== expected.join(); attempt++) await ctx.settle(100);
    assert.deepEqual(await steps(), expected);
  };
  await page.waitForSelector("#welcome-steps details[open]");
  await waitForSteps(["", "", "", ""]);
  const text = await page.$eval("#welcome", element => element.textContent);
  ctx.log("text", text);
  assert.doesNotMatch(text, /Firefox/);
  assert.match(await ctx.text(page, "#welcome-sidebar"), /Alt\s*Shift\s*S/, "Chrome's own key for the sidebar");
  await ctx.shot(page, "fresh-install");

  await ctx.stopServiceWorker(page);
  // Not openExtensionPage: Puppeteer's tabs start as about:blank, and with the current
  // tab as opener, which makes it a child tab.
  await page.evaluate(() => browser.tabs.create({url: browser.runtime.getURL("sidebar.html")}));
  const sidebar = await ctx.findPage(url => url === ctx.url("sidebar.html"));
  await sidebar.waitForSelector("#rename:not(:disabled)");
  await sidebar.click("#rename");
  await sidebar.type("#name", "Morning");
  await sidebar.keyboard.press("Enter");
  await waitForSteps(["done", "", "", ""]);

  // A new tab is no child tab, although Chrome gives it an opener.
  ctx.xkey("ctrl+t");
  await ctx.settle(1000);
  await waitForSteps(["done", "", "", ""]);

  await ctx.stopServiceWorker(sidebar);
  const news = await ctx.openTab(ctx.pageUrl("Front page", "front-page", {link: ctx.pageUrl("Story")}));
  await news.click("#child");
  await waitForSteps(["done", "done", "", ""]);
  await ctx.refocus(page);
  await ctx.shot(page, "two-done");
  assert.deepEqual(ctx.consoleErrors, []);
}
