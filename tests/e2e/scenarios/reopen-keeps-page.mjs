import {createServer} from "node:http";

// A single tab closed in the background and brought back, by the sidebar's undo or by Reopen closed tab: its typed text
// and scroll position are kept, and it does not count as viewed, so Go to previous tab goes where it would have gone.
export default async function reopenKeepsPage(ctx) {
  const {assert, log} = ctx;
  const until = async (what, test) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await test()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const failures = [];
  const check = (name, actual, expected) => {
    log(name, actual);
    try {
      assert.deepEqual(actual, expected);
    } catch {
      failures.push({name, actual, expected});
    }
  };
  await ctx.openTab(ctx.pageUrl("Oak and yew"));
  const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  const tree = () => ctx.call(sidebar, "tree.get", {windowId, appearance: true});
  const named = async title => (await tree()).find(tab => tab.title === title);
  const current = () =>
    sidebar.evaluate(async () => (await browser.tabs.query({currentWindow: true, active: true}))[0].title);

  // Typed text and the scroll position, which the page tells in its title.
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(`<!doctype html><title>Form</title><textarea id="text"></textarea><p style="height: 5000px">
      <script>setInterval(() => { document.title = \`\${text.value}, \${Math.round(scrollY)}\`; }, 100)</script>`);
  });
  // A failed check must not leave the run waiting for the server.
  server.unref();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const form = await ctx.openTab(`http://127.0.0.1:${server.address().port}/`);
  await form.click("#text");
  await form.keyboard.type("Water weekly");
  // Typing scrolls the text box into view, so the page scrolls only once the text is there.
  await until("the text", () => named("Water weekly, 0"));
  await until("the title", async () => {
    await form.evaluate(() => scrollTo(0, 1200));
    return named("Water weekly, 1200");
  });
  const nativeForm = (await named("Water weekly, 1200")).tabId;
  const show = async tab => {
    await sidebar.evaluate(id => browser.tabs.update(id, {active: true}).then(() => {}), tab);
    await ctx.settle(700);
  };
  // Viewed in this order: the form, Oak and yew, the sidebar.
  await show(nativeForm);
  await show((await named("Oak and yew")).tabId);
  await ctx.refocus(sidebar);
  await ctx.settle(700);
  // Reopen closed tab finds no tab in the Chrome build, as Chrome does not say which window a closed tab was in.
  const chrome = await sidebar.evaluate(() => navigator.userAgent.includes("Chrome"));
  for (const way of ["Ctrl+Z", ...(chrome ? [] : ["Reopen closed tab"])]) {
    const {id: formId, lastUsedAt} = await named("Water weekly, 1200");
    const {record} = await ctx.call(sidebar, "tab.close", {windowId, tabIds: [formId], record: true});
    await ctx.settle(1000);
    if (way === "Ctrl+Z") await ctx.call(sidebar, "branch.undo", {record});
    else await ctx.call(sidebar, "tab.closed.restore", {windowId, latest: true});
    await ctx.settle(1000);
    const back = (await tree()).find(tab => tab.id === formId);
    check(`${way}: last viewed`, back.lastUsedAt, lastUsedAt);
    await ctx.call(sidebar, "tab.previous", {windowId});
    check(`${way}: the previous tab`, await current(), "Oak and yew");
    await show(back.tabId);
    await until("the page", () => named("Water weekly, 1200")).catch(() => {});
    check(`${way}: text and scroll position`, await current(), "Water weekly, 1200");
    await show((await named("Oak and yew")).tabId);
    await ctx.refocus(sidebar);
    await ctx.settle(700);
  }
  server.closeAllConnections();
  server.close();
  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
