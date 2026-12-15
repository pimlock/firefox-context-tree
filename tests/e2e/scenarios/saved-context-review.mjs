// A paired client closes the tabs of closed PRs in a parked context, over the real context-tree binary (protocol 3).
// Parked contexts and notes are per-client opt-ins, and reading a parked context opens no window.

// Stands in for `gh pr view`.
const PULLS = {101: "open", 102: "merged", 103: "closed", 104: "open"};

export default async function savedContextReview(ctx) {
  const {assert, log} = ctx;
  const cli = async (args, input) => {
    const {status, stdout, stderr} =
      input === undefined ? await ctx.bridge(...args) : await ctx.bridgeWithInput(input, ...args);
    return {status, stdout, stderr, json: stdout.trim().startsWith("{") ? JSON.parse(stdout) : null};
  };
  const read = async (...args) => {
    const {status, stderr, json} = await cli([...args, "--json"]);
    assert.equal(status, 0, stderr);
    return json;
  };
  const listed = async () => (await read("contexts")).contexts.map(({id, state}) => [id, state]);

  const settings = await ctx.openExtensionPage("options.html", {width: 1200, height: 900});
  const windowIds = () => settings.evaluate(async () => (await browser.windows.getAll()).map(win => win.id).sort());
  const message = key => settings.evaluate(name => browser.i18n.getMessage(name), key);
  const scrollTo = selector => settings.$eval(selector, element => element.scrollIntoView({block: "center"}));

  const park = async (name, urls, note) => {
    const windowId = await settings.evaluate(async addresses => {
      const win = await browser.windows.create({url: addresses[0], focused: false});
      const [root] = await browser.tabs.query({windowId: win.id});
      for (const url of addresses.slice(1))
        await browser.tabs.create({windowId: win.id, url, openerTabId: root.id, active: false});
      return win.id;
    }, urls);
    await settings.waitForFunction(
      async id =>
        (await browser.tabs.query({windowId: id})).every(
          tab => tab.status === "complete" && tab.url.startsWith("http"),
        ),
      {},
      windowId,
    );
    if (note) {
      const tabs = await ctx.call(settings, "tree.get", {windowId});
      await ctx.call(settings, "tab.note.set", {windowId, tabId: tabs[1].id, note});
    }
    return (await ctx.call(settings, "context.park", {windowId, name})).id;
  };
  const prs = await park(
    "PR reviews",
    [
      ctx.pageUrl("Pull requests", "acme/app/pulls"),
      ...Object.keys(PULLS).map(number => ctx.pageUrl(`Pull request ${number}`, `acme/app/pull/${number}`)),
    ],
    "waiting for CI",
  );
  const plans = await park("Private plans", [ctx.pageUrl("Plans")]);
  const settingsWindow = await settings.evaluate(async () => (await browser.windows.getCurrent()).id);
  await ctx.openTab(ctx.pageUrl("Current work"));
  const open = (await ctx.call(settings, "context.bind", {windowId: settingsWindow, name: "Open work"})).id;
  await ctx.refocus(settings);
  const windowsBefore = await windowIds();

  await settings.waitForFunction(async () => (await browser.runtime.sendMessage({bridge: "connect"})).ok);
  const pairing = await cli(["pair", "--write", "--no-wait", "--name", "PR sweeper"]);
  assert.equal(pairing.status, 0, pairing.stderr);
  const code = pairing.stdout.match(/[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}/)[0];
  const request = "#client-pairings .client-card";
  await settings.waitForFunction(
    (selector, expected) => document.querySelector(selector)?.textContent.includes(expected),
    {},
    request,
    code,
  );
  assert.equal((await cli(["contexts"])).status, 5, "nothing is readable before approval");
  const scopeBox = async (card, label) => {
    const handle = await settings.evaluateHandle(
      (selector, text) =>
        [...document.querySelectorAll(`${selector} .client-scopes label`)]
          .find(row => row.textContent === text)
          .querySelector("input"),
      card,
      label,
    );
    return handle.asElement();
  };
  const savedLabel = await message("reviewSavedContexts");
  assert.equal(await (await scopeBox(request, savedLabel)).evaluate(input => input.checked), false);
  await (await scopeBox(request, "PR reviews")).click();
  await (await scopeBox(request, "Open work")).click();
  await scrollTo(request);
  await ctx.shot(settings, "pairing-saved-contexts-off");
  await settings.click(`${request} .actions button.primary`);
  await settings.waitForFunction(selector => !document.querySelector(selector), {}, request);

  const withoutOptIn = await read("contexts");
  log("contexts without the opt-in", withoutOptIn);
  assert.deepEqual(await listed(), [[open, "open"]]);
  assert.doesNotMatch(JSON.stringify(withoutOptIn), /PR reviews|Private plans|acme/);
  assert.equal((await cli(["context", "PR reviews"])).status, 5, "a parked context stays unreadable");

  // Opt in with the keyboard only, in the client's "Edit access".
  const client = "#client-list .client-card";
  await settings.focus(`${client} summary`);
  await settings.keyboard.press("Enter");
  await settings.waitForFunction(selector => document.querySelector(`${selector} details`).open, {}, client);
  await (await scopeBox(client, "Private plans")).focus();
  await ctx.tab(settings);
  const focusedLabel = () => settings.evaluate(() => document.activeElement.closest("label")?.textContent);
  assert.equal(await focusedLabel(), savedLabel);
  await settings.keyboard.press("Space");
  assert.equal(await (await scopeBox(client, savedLabel)).evaluate(input => input.checked), true);
  await scrollTo(client);
  await ctx.shot(settings, "saved-contexts-checked-focus");
  assert.deepEqual(await listed(), [[open, "open"]], "checking the box does nothing until it is saved");
  const trail = await ctx.tab(settings, {times: 3});
  log("focus trail", trail);
  assert.match(trail[2], new RegExp(`^button "${await message("reviewSave")}"`));
  await settings.keyboard.press("Enter");
  const savedState = await message("clientSaved");
  await settings.waitForFunction(
    text => document.querySelector("#clients-status").textContent === text,
    {},
    savedState,
  );
  assert.match(
    await ctx.focused(settings),
    new RegExp(`^button "${await message("reviewSave")}"`),
    "saving keeps Edit access open and focus on Save",
  );
  await scrollTo(client);
  await ctx.shot(settings, "access-saved");

  assert.deepEqual(
    (await listed()).sort(),
    [
      [open, "open"],
      [prs, "parked"],
    ].sort(),
  );
  const parked = await read("context", prs);
  log("parked context", parked);
  assert.deepEqual(
    parked.tabs.map(tab => new URL(tab.url).pathname),
    ["/acme/app/pulls", ...Object.keys(PULLS).map(number => `/acme/app/pull/${number}`)],
  );
  assert.ok(parked.tabs.every(tab => !/[?#]/.test(tab.url) && !("note" in tab)));
  assert.deepEqual(await windowIds(), windowsBefore, "reading a parked context opens no window");

  const isFinished = tab => ["merged", "closed"].includes(PULLS[tab.url.match(/\/pull\/(\d+)$/)?.[1]]);
  const finished = parked.tabs.filter(isFinished);
  assert.equal(finished.length, 2);
  const plan = JSON.stringify([{type: "close", context: prs, tabIds: finished.map(tab => tab.id)}]);
  const proposal = await cli(["apply", "-", "--reason", "Close merged and closed PRs", "--json"], plan);
  log("proposal", proposal.json);
  assert.equal(proposal.status, 4, proposal.stderr);
  assert.equal(proposal.json.executed, false);
  const actionId = proposal.json.actionId;
  const pending = await cli(["action", actionId, "--json"]);
  assert.deepEqual([pending.json.state, pending.json.executed], ["pending", false], "nothing runs before approval");
  const actionCard = "#action-queue .action-card";
  await settings.waitForSelector(actionCard);
  await scrollTo(actionCard);
  const details = await ctx.text(settings, actionCard);
  assert.match(details, /Pull request 102/);
  assert.match(details, /Pull request 103/);
  assert.doesNotMatch(details, /Pull request 10[14]/);
  await ctx.shot(settings, "batch-waiting-for-approval");
  await settings.click(`${actionCard} .actions button.primary`);
  await settings.waitForFunction(selector => !document.querySelector(selector), {}, actionCard);
  const executed = await cli(["wait", actionId, "--json"]);
  log("receipt", executed.json);
  assert.equal(executed.status, 0, executed.stderr);
  assert.equal(executed.json.state, "succeeded");

  const after = await read("context", prs);
  log("context after the batch", after);
  assert.equal(after.state, "parked");
  assert.deepEqual(
    after.tabs,
    parked.tabs.filter(tab => !isFinished(tab)),
  );
  assert.deepEqual(await windowIds(), windowsBefore, "the context was never opened");
  const contexts = await ctx.call(settings, "context.list");
  assert.deepEqual(
    contexts.filter(({id}) => id !== open).map(({id, windowId, tabs}) => [id, windowId, tabs]),
    [
      [prs, null, 3],
      [plans, null, 1],
    ],
  );

  const editAccess = async label => {
    await settings.$eval(`${client} details`, details => {
      details.open = true;
    });
    await (await scopeBox(client, label)).click();
    await settings.evaluate(() => {
      document.querySelector("#clients-status").textContent = "";
    });
    await settings.click(`${client} details .actions button.primary`);
    await settings.waitForFunction(
      text => document.querySelector("#clients-status").textContent === text,
      {},
      savedState,
    );
  };
  await editAccess(await message("reviewNotes"));
  assert.equal((await read("context", prs)).tabs[1].note, "waiting for CI");

  await editAccess(savedLabel);
  assert.deepEqual(await listed(), [[open, "open"]], "opting out hides parked contexts again");

  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await palette.waitForSelector("#results [role=option]");
  await palette.type("#search", `>${await message("commandLocalClients")}`);
  await ctx.settle();
  assert.match(await ctx.text(palette, "#results"), new RegExp(await message("commandLocalClients")));
  await ctx.shot(palette, "palette-local-clients");
  await palette.keyboard.press("Enter");
  await settings.waitForFunction(async () =>
    (await browser.tabs.query({})).some(tab => tab.url.endsWith("options.html#clients-heading")),
  );

  assert.deepEqual(ctx.consoleErrors, []);
}
