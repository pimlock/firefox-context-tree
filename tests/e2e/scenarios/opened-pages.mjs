// The harness finds every extension page that opens in a tab of its own. Firefox often sends no event for such a tab
// (see pageOfContext in firefox.mjs), so ctx.browser.pages() alone misses some of these (#222).
export default async function openedPages(ctx) {
  const {assert} = ctx;
  const settings = await ctx.openExtensionPage("options.html");
  const listed = [];
  for (let index = 0; index < 20; index++) {
    const url = ctx.url(`tabs.html#opened-${index}`);
    const id = await settings.evaluate(
      async target => (await browser.tabs.create({url: target, active: false})).id,
      url,
    );
    const page = await ctx.openedPage(url, {ready: () => document.querySelector("#tab-counts li") !== null});
    assert.equal(await page.evaluate(async () => (await browser.tabs.getCurrent()).id), id);
    const pages = await ctx.browser.pages();
    listed.push(pages.filter(candidate => candidate === page).length);
    await settings.evaluate(tab => browser.tabs.remove(tab), id);
    await assert.rejects(ctx.openedPage(url, {timeout: 0}), /Firefox has no such tab/);
  }
  assert.deepEqual(listed, Array(20).fill(1), "each page is listed once");

  await settings.evaluate(target => browser.tabs.create({url: target, active: false}), ctx.url("tabs.html#never"));
  await assert.rejects(
    ctx.openedPage(ctx.url("tabs.html#never"), {ready: () => false, timeout: 2000}),
    /the page is open but not ready/,
  );
  assert.deepEqual(ctx.consoleErrors, []);
}
