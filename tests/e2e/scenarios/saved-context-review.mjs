// A paired CLI client closes the tabs of closed PRs in a parked context, over the real bridge.
import {writeFileSync} from "node:fs";
import {join} from "node:path";

// Stands in for `gh pr view`.
const PULLS = {101: "open", 102: "merged", 103: "closed", 104: "open"};

export default async function savedContextReview(ctx) {
  const {assert, log} = ctx;
  const cli = async (...args) => {
    const {status, stdout, stderr} = await ctx.bridge(...args);
    return {status, stderr, stdout, reply: stdout.startsWith("{") ? JSON.parse(stdout) : null};
  };
  const review = async () => {
    const {status, reply, stderr} = await cli("review");
    assert.equal(status, 0, stderr || reply?.error);
    return reply.result;
  };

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
  const pairing = await cli("pair-review");
  assert.equal(pairing.status, 0, pairing.stderr);
  const code = pairing.stdout.match(/Pairing code: (\S+)/)[1];
  await settings.waitForFunction(
    expected => document.querySelector("#review-fingerprint").textContent.includes(expected),
    {},
    code,
  );
  assert.equal((await cli("review")).status, 1, "nothing is readable before approval");
  assert.equal(await settings.$eval("#review-saved", input => input.checked), false);
  await settings.click(`#review-contexts input[value="${prs}"]`);
  await settings.click(`#review-contexts input[value="${open}"]`);
  await scrollTo("#review-saved");
  await ctx.shot(settings, "pairing-saved-contexts-off");
  await settings.click("#review-approve");
  await settings.waitForFunction(() => document.querySelector("#review-fingerprint").hidden);

  const withoutOptIn = await review();
  log("review without the opt-in", withoutOptIn);
  assert.deepEqual(
    withoutOptIn.map(({id, state}) => [id, state]),
    [[open, "open"]],
  );
  assert.doesNotMatch(JSON.stringify(withoutOptIn), /PR reviews|Private plans|acme/);

  // Opt in with the keyboard only.
  await settings.focus("#review-contexts label:last-child input");
  const trail = await ctx.tab(settings);
  assert.match(trail[0], /input#review-saved/);
  await settings.keyboard.press("Space");
  assert.equal(await settings.$eval("#review-saved", input => input.checked), true);
  await scrollTo("#review-saved");
  await ctx.shot(settings, "saved-contexts-checked-focus");
  assert.deepEqual(
    (await review()).map(({id}) => id),
    [open],
    "checking the box does nothing until it is saved",
  );
  trail.push(...(await ctx.tab(settings, {times: 2})));
  log("focus trail", trail);
  assert.match(trail[2], /button#review-approve/);
  await settings.keyboard.press("Enter");
  const savedState = await message("reviewStateSaved");
  await settings.waitForFunction(
    text => document.querySelector("#review-state").textContent.includes(text),
    {},
    savedState,
  );
  await settings.waitForFunction(() => document.activeElement.id === "review-approve");
  await scrollTo("#review-state");
  await ctx.shot(settings, "access-saved");

  const listed = await review();
  log("review with the opt-in", listed);
  assert.deepEqual(
    listed.map(({id, state}) => [id, state]),
    [
      [open, "open"],
      [prs, "parked"],
    ],
  );
  const parked = listed[1];
  assert.deepEqual(
    parked.tabs.map(tab => new URL(tab.url).pathname),
    ["/acme/app/pulls", ...Object.keys(PULLS).map(number => `/acme/app/pull/${number}`)],
  );
  assert.ok(parked.tabs.every(tab => !/[?#]/.test(tab.url) && !("note" in tab)));
  assert.deepEqual(await windowIds(), windowsBefore, "reading a parked context opens no window");

  const isFinished = tab => ["merged", "closed"].includes(PULLS[tab.url.match(/\/pull\/(\d+)$/)?.[1]]);
  const finished = parked.tabs.filter(isFinished);
  assert.equal(finished.length, 2);
  const plan = join(ctx.bridgeDir, "plan.json");
  writeFileSync(plan, JSON.stringify([{type: "close", context: parked.id, tabIds: finished.map(tab => tab.id)}]));
  const proposal = await cli("propose", plan);
  assert.equal(proposal.status, 0, proposal.stderr);
  assert.equal(proposal.reply.result.state, "pending");
  const requestId = proposal.reply.result.id;
  assert.equal((await cli("execute", requestId)).status, 1, "a pending batch cannot run");
  await settings.waitForFunction(() => !document.querySelector("#action-approve").hidden);
  await scrollTo("#action-details");
  const details = await ctx.text(settings, ".pending-approvals");
  assert.match(details, /Pull request 102/);
  assert.match(details, /Pull request 103/);
  assert.doesNotMatch(details, /Pull request 10[14]/);
  await ctx.shot(settings, "batch-waiting-for-approval");
  await settings.click("#action-approve");
  await settings.waitForFunction(() => document.querySelector("#action-approve").hidden);
  const executed = await cli("execute", requestId);
  log("receipt", executed.reply);
  assert.equal(executed.reply.result.state, "succeeded");

  const [, after] = await review();
  log("review after the batch", after);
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

  await settings.click("#review-notes");
  await settings.click("#review-approve");
  await ctx.settle();
  assert.equal((await review())[1].tabs[1].note, "waiting for CI");

  await settings.click("#review-saved");
  await settings.click("#review-approve");
  await ctx.settle();
  assert.deepEqual(
    (await review()).map(({id}) => id),
    [open],
    "opting out hides parked contexts again",
  );

  const palette = await ctx.openExtensionPage("contexts.html", {width: 900, height: 600});
  await palette.waitForSelector("#results [role=option]");
  await palette.type("#search", `>${await message("commandReadOnlyAccess")}`);
  await ctx.settle();
  assert.match(await ctx.text(palette, "#results"), new RegExp(await message("commandReadOnlyAccess")));
  await ctx.shot(palette, "palette-read-only-access");
  await palette.keyboard.press("Enter");
  await settings.waitForFunction(async () =>
    (await browser.tabs.query({})).some(tab => tab.url.endsWith("options.html#review-heading")),
  );

  assert.deepEqual(ctx.consoleErrors, []);
}
