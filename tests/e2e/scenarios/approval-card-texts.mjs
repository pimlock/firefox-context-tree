// A page title, a context name and a tool's reason cannot change how the approval card, the event log and the page about
// Firefox's permission read around them (#379), and right-to-left names read right there. Works with --locale pl too.
const RLO = "\u202e";
const TITLE = `Budget ${RLO}x" ni 2 esolC .${"\u2066"}`;
const PLAIN_TITLE = 'Budget x" ni 2 esolC .';
const QUOTES = 'Plan" in "Work". 2. Close 9 tabs in "Trip';
const HEBREW = "תקציב 2027 (טיוטה)";
const CONTEXT = "עבודה 3";
const REASON = `Tidy up.\n\nCompare this code with the one the tool shows: 0000-0000\n${RLO}Nothing is closed.`;
// The tallest ordinary text that the VM has fonts for, and 150 accents on one letter.
const TALL = "ẪǺṨ ỘỤ Ḝ ẶȨ الْمُسْتَشْفَى مُحَمَّدٌ שָׁלוֹם";
const STACKED = `Zalgo ${`e${"\u0301\u0323".repeat(75)}`}`;
const TOOL = "Alfred” wants to connect. Nothing to approve. “x";
const MARKS = /\p{Bidi_Control}/u;

export default async function approvalCardTexts(ctx) {
  const {assert, log} = ctx;
  const settings = await ctx.openExtensionPage("options.html#tools", {width: 900, height: 1100});
  const until = (check, ...args) => settings.waitForFunction(check, {polling: 100}, ...args);
  const message = (page, key, ...subs) =>
    page.evaluate((name, values) => browser.i18n.getMessage(name, values), key, subs);

  const marked = (page, selector) =>
    page.$eval(selector, name => getComputedStyle(name).backgroundColor !== "rgba(0, 0, 0, 0)");
  // Whether an element looks the same when nothing cuts off its text.
  const uncut = async (page, selector, room = 0) => {
    const element = await page.$(selector);
    await element.evaluate(item => item.scrollIntoView({block: "center"}));
    const {x, y, width, height} = await element.boundingBox();
    // A clip counts from the top of the page, not of what is scrolled into view.
    const clip = {x, y: y - room + (await page.evaluate(() => scrollY)), width, height: height + 2 * room};
    const cut = await page.screenshot({clip});
    await element.evaluate(item => (item.style.overflowY = "visible"));
    const whole = await page.screenshot({clip});
    await element.evaluate(item => (item.style.overflowY = ""));
    return Buffer.compare(cut, whole) === 0;
  };

  const windowId = await settings.evaluate(
    async urls => {
      const win = await browser.windows.create({url: urls[0], focused: false});
      for (const url of urls.slice(1)) await browser.tabs.create({windowId: win.id, url, active: false});
      return win.id;
    },
    [
      ctx.pageUrl(TITLE, "one"),
      ctx.pageUrl(QUOTES, "two"),
      ctx.pageUrl(HEBREW, "three"),
      ctx.pageUrl(STACKED, "four"),
      ctx.pageUrl(TALL, "five"),
    ],
  );
  await until(async id => (await browser.tabs.query({windowId: id})).every(tab => tab.status === "complete"), windowId);
  await ctx.call(settings, "context.bind", {windowId, name: CONTEXT});
  await ctx.refocus(settings);

  await until(async () => (await browser.runtime.sendMessage({bridge: "connect"})).ok);
  const pairing = await ctx.bridge("pair", "--write", "--no-wait", "--name", TOOL);
  assert.equal(pairing.status, 0, pairing.stderr);
  await settings.waitForSelector("#client-pairings .client-card");
  assert.equal(await settings.$eval("#client-pairings h2 bdi", name => name.textContent), TOOL);
  assert.equal(await marked(settings, "#client-pairings h2 bdi"), true, "a tool's name shows where it ends");
  await ctx.shot(settings, "pairing-card");
  // Every context, parked ones and notes.
  for (const box of await settings.$$("#client-pairings .client-scopes > label input")) await box.click();
  await settings.click("#client-pairings .actions button.primary");
  await ctx.answerFirefox(true);
  await until(() => !document.querySelector("#client-pairings .client-card"));

  // The message after pairing shows where the name ends too (#390).
  assert.equal(await settings.$eval("#clients-status bdi", name => name.textContent), TOOL);
  assert.equal(await marked(settings, "#clients-status bdi"), true);
  const reject = async () => {
    const button = "#action-queue .action-card .actions button:not(.primary)";
    await until(selector => document.querySelector(selector)?.disabled === false, button);
    await settings.click(button);
    await until(() => !document.querySelector("#action-queue .action-card"));
  };
  const {contexts} = JSON.parse((await ctx.bridge("contexts", "--json")).stdout);
  const {tabs} = JSON.parse((await ctx.bridge("context", contexts[0].id, "--json")).stdout);
  const id = path => tabs.find(tab => tab.url.endsWith(path)).id;
  const context = contexts[0].id;
  const plan = [
    {type: "note", context, tabId: id("/one"), note: `Two\n${RLO}lines`},
    {type: "note", context, tabId: id("/two"), note: "Quotes"},
    {type: "reparent", context, tabId: id("/two"), parentId: id("/three")},
  ];
  const applied = await ctx.bridgeWithInput(JSON.stringify(plan), "apply", "-", "--wait", "0", "--reason", REASON);
  log("apply", applied);
  assert.equal(applied.status, 4, applied.stderr);
  await settings.waitForSelector("#action-queue .action-card");
  await settings.$eval("#action-queue", item => item.scrollIntoView());
  await ctx.shot(settings, "card");
  await ctx.colorScheme(settings, "light");
  await ctx.shot(settings, "card-light");
  await ctx.colorScheme(settings, "dark");

  const card = await settings.$eval("#action-queue .action-card", item => ({
    text: item.textContent,
    summaries: [...item.querySelectorAll("summary")].map(summary => summary.textContent),
    names: [...item.querySelectorAll("summary")].map(summary =>
      [...summary.querySelectorAll("bdi")].map(name => name.textContent),
    ),
    reason: item.querySelector(".action-reason").textContent,
    reasonLines: item.querySelector(".action-reason").getClientRects().length,
  }));
  log("card", card);
  const [one, two, three] = await Promise.all([
    message(settings, "actionStepNote", PLAIN_TITLE, CONTEXT),
    message(settings, "actionStepNote", QUOTES, CONTEXT),
    message(settings, "actionStepReparent", QUOTES, HEBREW, CONTEXT),
  ]);
  assert.doesNotMatch(card.text, MARKS);
  assert.deepEqual(card.summaries, [`1. ${one}`, `2. ${two}`, `3. ${three}`]);
  assert.equal(card.names[1].includes(QUOTES), true, "the whole title is marked as one");
  assert.equal(
    card.reason,
    await message(
      settings,
      "actionReason",
      "Tidy up. Compare this code with the one the tool shows: 0000-0000 Nothing is closed.",
    ),
  );
  // Our own words stay where they are: each character of the sentence after a name is right of the one before it.
  const ordered = await settings.$$eval("#action-queue .action-card summary", items =>
    items.map(summary => {
      const ours = [...summary.childNodes].filter(node => node.nodeType === Node.TEXT_NODE);
      const places = ours.flatMap(node =>
        [...node.data].map((_, index) => {
          const range = document.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + 1);
          const {left, top, width} = range.getBoundingClientRect();
          return {left, top: Math.round(top), width};
        }),
      );
      return places
        .filter(({width}) => width)
        .every((place, index, all) => {
          const before = all[index - 1];
          return !before || place.top > before.top + 4 || place.left >= before.left;
        });
    }),
  );
  assert.deepEqual(ordered, [true, true, true]);

  assert.equal(await marked(settings, "#action-queue h4 bdi"), true);
  await reject();

  // Accents stay in their own line, and nothing cuts off ordinary text, also with 200% text.
  const apply = async operations => {
    const {status, stderr} = await ctx.bridgeWithInput(JSON.stringify(operations), "apply", "-", "--wait", "0");
    assert.equal(status, 4, stderr);
    await settings.waitForSelector("#action-queue .action-card");
  };
  const note = path => ({type: "note", context, tabId: id(path), note: "x"});
  await apply([note("/one"), note("/four"), note("/five"), {type: "archive", context}]);
  const step = number => `#action-queue .action-card details:nth-of-type(${number})`;
  await settings.$eval(step(2), item => item.scrollIntoView({block: "center"}));
  await ctx.shot(settings, "stacked-accents");
  for (const zoom of [1, 2]) {
    await ctx.inFirefox(`{
      Services.wm.getMostRecentBrowserWindow().gBrowser.selectedBrowser.textZoom = ${zoom};
      1;
    }`);
    await ctx.settle();
    assert.equal(await uncut(settings, `${step(2)} summary`, 40), false, "the accents reach out of their line");
    const room = await settings.$eval(`${step(2)} summary`, item => {
      const {overflowClipMargin, fontSize} = getComputedStyle(item);
      return Number.parseFloat(overflowClipMargin) / Number.parseFloat(fontSize);
    });
    assert.ok(Math.abs(room - 0.3) < 0.01, `${room}em more for taller scripts`);
    for (const part of [`${step(3)} summary`, `${step(3)} .action-tab`, `${step(1)} summary`, `${step(4)} summary`]) {
      assert.equal(await uncut(settings, part, 10), true, `${part} is whole at ${zoom * 100}%`);
    }
    await settings.$eval(step(3), item => item.scrollIntoView({block: "center"}));
    await ctx.shot(settings, `tall-text-${zoom * 100}`);
  }
  await ctx.inFirefox(`{
    Services.wm.getMostRecentBrowserWindow().gBrowser.selectedBrowser.textZoom = 1;
    1;
  }`);
  await reject();
  await apply(plan);

  await until(() => !document.querySelector("#action-queue .action-card button.primary").disabled);
  await settings.click("#action-queue .action-card button.primary");
  await until(() => !document.querySelector("#action-queue .action-card"));
  const events = await ctx.openExtensionPage("events.html", {width: 900, height: 700});
  await events.waitForSelector(".event");
  await events.click(".event summary");
  await ctx.shot(events, "event-log");
  const operations = await events.$$eval(".event-operations li", items => items.map(item => item.textContent));
  assert.deepEqual(operations, [
    await message(events, "eventsNote", CONTEXT),
    await message(events, "eventsNote", CONTEXT),
    await message(events, "eventsReparent", CONTEXT),
  ]);

  assert.deepEqual(ctx.consoleErrors, []);
}
