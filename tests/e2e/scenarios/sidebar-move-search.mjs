import {createServer} from "node:http";

// Direct Move palette (#move?tab=...): filter destinations by typing, keyboard only, then move.
const LONG_NAME = "Long running research notes about distributed systems and consensus protocols";
const DESTINATIONS = [
  "Project Alpha",
  "Trip planning",
  "Alpha research",
  LONG_NAME,
  ...["Budget", "Garden", "Hiring", "Kitchen remodel", "Music", "Taxes"].map(name => `Errands ${name}`),
];
// None of them has been used, so they are listed by name.
const LISTED = [...DESTINATIONS].sort((a, b) => a.localeCompare(b, "en"));

function pageServer() {
  const server = createServer((request, response) => {
    const title = decodeURIComponent(request.url.slice(1)) || "Page";
    response.writeHead(200, {"content-type": "text/html; charset=utf-8"});
    response.end(`<!doctype html><title>${title}</title><p>${title}</p>`);
  });
  return new Promise(done => server.listen(0, "127.0.0.1", () => done(server)));
}

export default async function sidebarMoveSearch(ctx) {
  const {assert} = ctx;
  const server = await pageServer();
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const sidebar = await ctx.openExtensionPage("sidebar.html", {width: 360, height: 700});
    const windowId = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
    const alpha = await ctx.call(sidebar, "tab.open", {windowId, url: `${origin}/Alpha%20page`, active: false});
    const beta = await ctx.call(sidebar, "tab.open", {windowId, url: `${origin}/Beta%20page`, active: false});
    for (const name of DESTINATIONS) {
      await ctx.call(sidebar, "context.import", {
        name,
        tabs: [
          {
            id: "1",
            parentId: null,
            title: `${name} home`,
            url: `${origin}/${encodeURIComponent(name)}`,
            active: true,
            pinned: false,
            folded: false,
            containerId: null,
          },
        ],
      });
    }
    await ctx.settle(500);

    const openMove = async (ids, descendants = false) => {
      const params = new URLSearchParams();
      for (const id of ids) params.append("tab", id);
      if (descendants) params.set("descendants", "1");
      const page = await ctx.openExtensionPage(`contexts.html#move?${params}`, {width: 780, height: 580});
      await page.waitForFunction(() => document.body.dataset.step === "move");
      await ctx.settle(200);
      return page;
    };
    const options = page => page.$$eval("#results [role=option] .label", nodes => nodes.map(node => node.textContent));
    const highlighted = page => page.$eval("#results [aria-selected=true] .label", node => node.textContent);
    const count = async name => (await ctx.call(sidebar, "context.list")).find(context => context.name === name).tabs;

    // 1. Direct Move lists all destinations, filters by query, and creates a new context or moves to a match.
    const palette = await openMove([beta.id]);
    assert.match(await ctx.focused(palette), /^input#search/);
    assert.deepEqual(await options(palette), LISTED);
    assert.equal(await highlighted(palette), LISTED[0]);
    await ctx.shot(palette, "direct-move-open");

    await palette.keyboard.type("proj alp");
    await ctx.settle(100);
    assert.deepEqual(await options(palette), ["Project Alpha", "New context “proj alp”"]);
    assert.equal(await highlighted(palette), "Project Alpha");
    await ctx.shot(palette, "direct-move-filtered");
    await palette.keyboard.press("Enter").catch(() => {});
    await ctx.settle(1000);
    assert.equal(await count("Project Alpha"), 2);

    // 2. Direct Move with descendants=1 pre-checks Include descendants and Back reaches the full palette.
    const branchPalette = await openMove([alpha.id], true);
    assert.equal(await branchPalette.$eval('#preview input[type="checkbox"]', box => box.checked), true);
    await branchPalette.click("#back");
    await branchPalette.waitForFunction(() => !document.body.dataset.step);
    await branchPalette.close();

    assert.deepEqual(ctx.consoleErrors, []);
  } finally {
    server.close();
  }
}
