// A tool's name with direction marks or control characters does not scramble Settings (#373): not on the card of a tool
// that asks to pair, not on the card of one that an earlier version stored, and not in the sentence on the page about
// Firefox's data permission. Right-to-left names pair and work. Works with --locale pl too.

// Shows the text after the first mark backwards, up to the end of the line.
const SCRAMBLED = "Helper \u202e(1) tpircs \u2066evil\u200f\n\u0007";
const CLEAN = "Helper (1) tpircs evil";
const HEBREW = "עוזר הדפדפן 2";
const MARKS = /[\p{Cc}\p{Bidi_Control}]/u;

export default async function toolNames(ctx) {
  const {assert, log} = ctx;
  const settings = await ctx.openExtensionPage("options.html#tools", {width: 1200, height: 900});
  const until = (check, ...args) => settings.waitForFunction(check, {polling: 100}, ...args);
  const text = (page, key, ...values) =>
    page.evaluate((name, subs) => browser.i18n.getMessage(name, subs), key, values);
  const failures = [];
  const check = (name, actual, expected) => {
    log(name, actual);
    if (actual !== expected || MARKS.test(actual)) failures.push({name, actual, expected});
  };
  await until(async () => (await browser.runtime.sendMessage({bridge: "connect"})).ok);

  // One tool uses the socket itself, the other the context-tree command.
  const params = {name: SCRAMBLED, digest: "c".repeat(64)};
  const raw = await ctx.bridge("call", "client.pair", JSON.stringify(params));
  assert.equal(raw.status, 0, raw.stderr);
  const pairing = await ctx.bridge("pair", "--no-wait", "--name", HEBREW);
  assert.equal(pairing.status, 0, pairing.stderr);
  await until(() => document.querySelectorAll("#client-pairings .client-card").length === 2);
  const [first, second] = await settings.$$eval("#client-pairings h2", items => items.map(item => item.textContent));
  await ctx.shot(settings, "two-requests");
  check("a scrambled name", first, await text(settings, "clientWantsAccess", CLEAN));
  check("a right-to-left name", second, await text(settings, "clientWantsAccess", HEBREW));

  // Joiners show nothing by themselves.
  const invisible = await ctx.bridge(
    "call",
    "client.pair",
    JSON.stringify({name: "\u200b\u200d", digest: "d".repeat(64)}),
  );
  log("an invisible name", invisible);
  assert.notEqual(invisible.status, 0);
  assert.match(invisible.stdout + invisible.stderr, /invalid_params|Invalid parameters/);
  assert.equal(await settings.$$eval("#client-pairings .client-card", cards => cards.length), 2);

  await settings.click("#client-pairings .client-card:nth-child(2) .client-scopes > label:first-child input");
  await settings.click("#client-pairings .client-card:nth-child(2) .actions button.primary");
  await ctx.answerFirefox(true);
  await until(() => document.querySelectorAll("#client-list .client-card h3").length === 1);
  const status = await ctx.bridge("status");
  log("status", status.stdout);
  assert.ok(status.stdout.includes(HEBREW), status.stdout);
  assert.equal((await ctx.bridge("contexts")).status, 0, "the right-to-left tool reads");

  // As an earlier version stored them.
  await settings.evaluate(async name => {
    const {"apiClients.v1": clients} = await browser.storage.local.get("apiClients.v1");
    for (const client of Object.values(clients)) client.name = name;
    await browser.storage.local.set({"apiClients.v1": clients, "dataConsent.v1": {refused: false, askedBy: name}});
  }, SCRAMBLED);
  await ctx.settle(300);
  await settings.$eval("#client-list .client-card h3", item => item.scrollIntoView({block: "center"}));
  await ctx.shot(settings, "stored-names");
  check("a stored name", await settings.$eval("#client-list .client-card h3", item => item.textContent), CLEAN);
  check(
    "a stored name of a request",
    await settings.$eval("#client-pairings h2", item => item.textContent),
    await text(settings, "clientWantsAccess", CLEAN),
  );
  assert.equal((await ctx.bridge("contexts")).status, 0, "the stored pairing still works");

  // The page that opens for a tool that was paired before Firefox's permission existed.
  await ctx.inFirefox(`(async () => {
    const {ExtensionPermissions} = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
    const {extension} = WebExtensionPolicy.getByID("context-tree@pimlock.github.io");
    const data_collection = ["browsingActivity", "websiteContent"];
    await ExtensionPermissions.remove(extension.id, {permissions: [], origins: [], data_collection}, extension);
    return true;
  })()`);
  const page = await ctx.openExtensionPage("options.html#data-consent", {width: 1200, height: 900});
  await page.waitForFunction(() => document.querySelector("#data-consent-asked").checkVisibility());
  await ctx.shot(page, "permission-page");
  const background = await page.$eval("#data-consent-asked bdi", item => getComputedStyle(item).backgroundColor);
  assert.notEqual(background, "rgba(0, 0, 0, 0)", "the name shows where it ends");
  check(
    "the sentence on the permission page",
    await page.$eval("#data-consent-asked", item => item.textContent),
    await text(page, "dataConsentAsked", CLEAN),
  );

  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
