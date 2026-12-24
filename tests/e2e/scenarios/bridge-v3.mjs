// A client pairs over the real context-tree binary, reads, and changes tabs with and without approval (protocol 3).

import {createServer} from "node:http";

export default async function bridgeV3(ctx) {
  const {assert, log} = ctx;
  const cli = async (args, input) => {
    const {status, stdout, stderr} =
      input === undefined ? await ctx.bridge(...args) : await ctx.bridgeWithInput(input, ...args);
    return {status, stdout, stderr, json: stdout.trim().startsWith("{") ? JSON.parse(stdout) : null};
  };

  const settings = await ctx.openExtensionPage("options.html", {width: 1200, height: 900});
  const park = async (name, urls) => {
    const windowId = await settings.evaluate(async addresses => {
      const win = await browser.windows.create({url: addresses[0], focused: false});
      for (const url of addresses.slice(1)) await browser.tabs.create({windowId: win.id, url, active: false});
      return win.id;
    }, urls);
    await settings.waitForFunction(
      async id => (await browser.tabs.query({windowId: id})).every(tab => tab.status === "complete"),
      {},
      windowId,
    );
    return {windowId, id: (await ctx.call(settings, "context.bind", {windowId, name})).id};
  };
  const prs = await park("PR reviews", [
    ctx.pageUrl("Pull request 101 · Fix login", "acme/app/pull/101"),
    ctx.pageUrl("Pull request 102 · Faster search", "acme/app/pull/102"),
  ]);
  const trip = await park("Trip", [ctx.pageUrl("Hotels in Lisbon", "hotels/lisbon")]);
  await ctx.call(settings, "context.park", {windowId: trip.windowId, name: "Trip"});
  await ctx.refocus(settings);

  await settings.waitForFunction(async () => (await browser.runtime.sendMessage({bridge: "connect"})).ok);
  assert.equal((await cli(["contexts"])).status, 5, "an unpaired client reads nothing");

  const pairing = await cli(["pair", "--write", "--no-wait", "--name", "Demo CLI"]);
  log("pair", pairing.stdout);
  const code = pairing.stdout.match(/[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}/)[0];
  await settings.waitForFunction(
    expected =>
      [...document.querySelectorAll("#client-pairings .client-card")].some(card => card.textContent.includes(expected)),
    {},
    code,
  );
  const card = "#client-pairings .client-card";
  await settings.$eval(card, element => element.scrollIntoView({block: "center"}));
  await settings.click(`${card} .client-scopes > label:first-child input`);
  const boxes = await settings.$$(`${card} .client-scopes > label input`);
  for (const box of boxes.slice(1, 3)) await box.click(); // parked contexts, notes
  await ctx.shot(settings, "pairing-request");
  await settings.click(`${card} .actions button.primary`);
  await ctx.answerFirefox(true);
  await settings.waitForFunction(() => !document.querySelector("#client-pairings .client-card"));
  await ctx.shot(settings, "client-paired");

  const status = await cli(["status"]);
  log("status", status.stdout);
  assert.equal(status.status, 0, status.stderr);
  const contexts = await cli(["contexts", "--json"]);
  log("contexts", contexts.json);
  assert.deepEqual(contexts.json.contexts.map(({name, state}) => [name, state]).sort(), [
    ["PR reviews", "open"],
    ["Trip", "parked"],
  ]);
  const search = await cli(["search", "faster", "search", "--json"]);
  log("search", search.json);
  assert.equal(search.json.tabs.length, 1);
  const target = search.json.tabs[0].tab;
  assert.match(target.url, /\/acme\/app\/pull\/102$/);

  const plan = JSON.stringify([{type: "close", context: "PR reviews", tabIds: [target.id]}]);
  const pending = await cli(["apply", "-", "--reason", "Close the merged PR", "--json"], plan);
  log("apply (manual)", pending.json);
  assert.equal(pending.status, 4, pending.stderr);
  assert.equal(pending.json.executed, false);
  const actionCard = "#action-queue .action-card";
  await settings.waitForSelector(actionCard);
  await settings.$eval(actionCard, element => element.scrollIntoView({block: "center"}));
  const queued = await ctx.text(settings, actionCard);
  assert.match(queued, /Demo CLI/);
  assert.match(queued, /Close the merged PR/);
  assert.match(queued, new RegExp(pending.json.code));
  await ctx.shot(settings, "approval-queue");
  await settings.click(`${actionCard} .actions button.primary`);
  await settings.waitForFunction(() => !document.querySelector("#action-queue .action-card"));
  const waited = await cli(["wait", pending.json.actionId, "--json"]);
  log("wait", waited.json);
  assert.equal(waited.status, 0, waited.stderr);
  assert.equal(waited.json.state, "succeeded");
  assert.equal(waited.json.executed, true);
  const remaining = await settings.evaluate(
    async id => (await browser.tabs.query({windowId: id})).map(tab => tab.title),
    prs.windowId,
  );
  assert.deepEqual(remaining, ["Pull request 101 · Fix login"]);

  // From now on this client may edit notes without asking.
  const skips = "#client-list .client-access > div:last-child";
  await settings.click('.settings-nav a[href="#tools"]');
  await settings.click("#client-list summary");
  await settings.click(`${skips} label:nth-of-type(3) input`);
  await settings.waitForFunction(
    selector =>
      document.querySelector("#clients-status").textContent === "" &&
      document.querySelector(`${selector} label:nth-of-type(3) input`).checked &&
      document.querySelector("#client-list summary").textContent.includes(":"),
    {},
    skips,
  );
  await ctx.shot(settings, "notes-without-asking");
  const [kept] = (await cli(["context", "PR reviews", "--json"])).json.tabs;
  const note = JSON.stringify([{type: "note", context: "PR reviews", tabId: kept.id, note: "review after lunch"}]);
  const automatic = await cli(["apply", "-", "--reason", "Remind me", "--json"], note);
  log("apply (auto-approved)", automatic.json);
  assert.equal(automatic.status, 0, automatic.stderr);
  assert.equal(automatic.json.executed, true);
  assert.equal(automatic.json.approval.auto, true);

  // A page whose site went away: its earlier title and `failed`. Closing it can be approved after it loads again.
  async function closeFailedPage() {
    const server = createServer((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.setHeader("cache-control", "no-store");
      response.end("<!doctype html><title>Release notes</title>");
    });
    server.unref();
    const listen = port => new Promise(resolve => server.listen(port, "127.0.0.1", resolve));
    await listen(0);
    const {port} = server.address();
    const release = await settings.evaluate(
      async (windowId, url) => (await browser.tabs.create({windowId, url, active: false})).id,
      prs.windowId,
      `http://127.0.0.1:${port}/notes`,
    );
    const named = async title =>
      (await cli(["context", "PR reviews", "--json"])).json.tabs.find(tab => tab.title === title);
    const until = async (what, done) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await done()) return;
        await ctx.settle(100);
      }
      throw new Error(`Timed out: ${what}`);
    };
    await until("the page's title", () => named("Release notes"));
    assert.equal("failed" in (await named("Release notes")), false);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    const reload = () => settings.evaluate(id => browser.tabs.reload(id), release);
    await reload();
    await until("the failure", async () => (await named("Release notes"))?.failed);
    const readable = await cli(["context", "PR reviews"]);
    log("a failed page", readable.stdout);
    assert.match(readable.stdout, /Release notes — 127\.0\.0\.1:\d+ {2}\[\S+\] \(couldn't load\)/);
    const {id: releaseId} = await named("Release notes");
    const closing = JSON.stringify([{type: "close", context: "PR reviews", tabIds: [releaseId]}]);
    const closePending = await cli(["apply", "-", "--reason", "Close the old notes", "--json"], closing);
    await settings.waitForSelector(actionCard);
    assert.match(await ctx.text(settings, actionCard), /Release notes/);
    await settings.$eval(actionCard, element => element.scrollIntoView({block: "center"}));
    await ctx.shot(settings, "approve-closing-a-failed-page");
    await listen(port);
    await reload();
    await until("the page again", async () => !(await named("Release notes"))?.failed);
    await settings.click(`${actionCard} .actions button.primary`);
    await settings.waitForFunction(() => !document.querySelector("#action-queue .action-card"));
    const closeDone = await cli(["wait", closePending.json.actionId, "--json"]);
    assert.equal(closeDone.json.state, "succeeded", closeDone.stdout);
    assert.equal(closeDone.json.operations[0].tabs[0].title, "Release notes");
    server.closeAllConnections();
    server.close();
  }

  // Tools see which tabs are pinned.
  const pinnedTabs = async () =>
    (await cli(["context", "PR reviews", "--json"])).json.tabs.filter(tab => tab.pinned).map(tab => tab.id);
  assert.deepEqual(await pinnedTabs(), []);
  await ctx.call(settings, "tab.pin", {windowId: prs.windowId, tabIds: [kept.id], pinned: true});
  assert.deepEqual(await pinnedTabs(), [kept.id]);
  assert.match((await cli(["context", "PR reviews"])).stdout, /Fix login .*\(pinned\)/);

  // Chrome gives a page that failed to load no icon that tells, so the extension can't mark it there.
  const chrome = await settings.evaluate(() => navigator.userAgent.includes("Chrome"));
  if (!chrome) await closeFailedPage();

  const opened = await cli(["open", "Trip", "--json"]);
  log("open parked", opened.json);
  assert.equal(opened.status, 0, opened.stderr);
  assert.equal(opened.json.opened, true);

  // The reopened tab has its title once it has loaded.
  await settings.waitForFunction(async () =>
    (await browser.tabs.query({})).some(tab => tab.title === "Hotels in Lisbon"),
  );
  const alfred = await cli(["alfred", "--client", "cli", "tabs", "lisbon"]);
  log("alfred tabs", alfred.stdout);
  assert.equal(alfred.status, 0, alfred.stderr);
  assert.match(JSON.parse(alfred.stdout).items[0].title, /Hotels in Lisbon/);

  assert.deepEqual(ctx.consoleErrors, []);
}
