// Tools get tab data only with Firefox's own permission: Approve asks for it, a refusal pairs nothing, taking the
// permission back stops every tool, and someone with tools paired before the permission existed is asked once. Also
// checks that nothing starts the native host before the user turns the connection on.

const QUESTION = /Context Tree.*browsing activity.*website content/i;
const REFUSED = /Firefox does not allow Context Tree to share tabs with paired tools/;

export default async function dataConsent(ctx) {
  const {assert, log} = ctx;
  // What the switches under "Permissions and data" in Firefox's Add-ons Manager do.
  const takeBack = () =>
    ctx.inFirefox(`(async () => {
      const {ExtensionPermissions} = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
      const {extension} = WebExtensionPolicy.getByID("context-tree@pimlock.github.io");
      const data_collection = ["browsingActivity", "websiteContent"];
      await ExtensionPermissions.remove(extension.id, {permissions: [], origins: [], data_collection}, extension);
      return true;
    })()`);
  const settings = await ctx.openExtensionPage("options.html#tools", {width: 1200, height: 900});
  let texts = settings;
  const text = (key, ...values) => texts.evaluate((name, subs) => browser.i18n.getMessage(name, subs), key, values);
  const shown = selector => settings.$eval(selector, element => element.checkVisibility());
  const until = (check, ...args) => settings.waitForFunction(check, {polling: 100}, ...args);
  const noticeIs = visible =>
    until(value => document.querySelector("#data-consent").checkVisibility() === value, visible);
  const settingsTabs = () =>
    settings.evaluate(
      async url => (await browser.tabs.query({})).filter(tab => tab.url === url).length,
      ctx.url("options.html#tools"),
    );

  // The host is registered and could start.
  assert.equal(await settings.$eval("#settings-main", main => main.dataset.bridge), "off");
  assert.equal((await ctx.bridge("contexts")).status, 3, "no host runs before the user turns the connection on");
  await settings.click("#bridge-enabled");
  await until(() => document.querySelector("#settings-main").dataset.bridge === "connected");
  assert.equal(await shown("#data-consent"), false, "nothing to say before a tool is paired");

  const work = await settings.evaluate(
    async url => {
      const win = await browser.windows.create({url, focused: false});
      return win.id;
    },
    ctx.pageUrl("Fix login", "acme/app/pull/101"),
  );
  await until(async id => (await browser.tabs.query({windowId: id}))[0].status === "complete", work);
  await ctx.call(settings, "context.bind", {windowId: work, name: "PR reviews"});
  await ctx.refocus(settings);

  await ctx.bridge("pair", "--no-wait", "--name", "Demo CLI");
  const approve = "#client-pairings .client-card .actions button.primary";
  await settings.waitForSelector(approve);
  await settings.click("#client-pairings .client-scopes > label:first-child input");
  await until(() => document.querySelector("#client-pairings .firefox-asks").checkVisibility());
  await ctx.shot(settings, "pairing-request");

  // Refused, with the keyboard, then dismissed with Escape.
  for (const [answer, name] of [
    [false, "denied"],
    ["escape", "dismissed"],
  ]) {
    await settings.focus(approve);
    await settings.keyboard.press("Enter");
    const question = await ctx.answerFirefox(answer);
    log(`question, then ${name}`, question);
    assert.match(question, QUESTION);
    await until(
      said => document.querySelector("#client-pairings").innerText.includes(said),
      await text("clientNotPaired", "Demo CLI"),
    );
    await noticeIs(true);
    log(`focus when ${name}`, await ctx.focused(settings));
    assert.equal(await ctx.focused(settings), `button "${await text("clientApprove")}"`);
    assert.equal((await ctx.bridge("contexts")).status, 5);
    await ctx.shot(settings, `pairing-${name}`);
  }

  // The palette says why, and leads to the button.
  const palette = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
  await ctx.paletteLoaded(palette);
  await palette.type("#search", await text("commandAllowToolData"));
  await palette.waitForFunction(() => document.querySelectorAll("#results [role=option]").length === 1);
  await ctx.shot(palette, "palette-says-why");
  assert.ok((await ctx.text(palette)).includes(await text("commandAllowToolDataDetail")));
  await palette.keyboard.press("Enter");
  const linked = await ctx.openedPage(ctx.url("options.html#data-consent-allow"));
  await linked.waitForFunction(() => document.activeElement?.id === "data-consent-allow", {polling: 100});
  await linked.close();
  await ctx.refocus(settings);

  await settings.click(approve);
  assert.match(await ctx.answerFirefox(true), QUESTION);
  await until(() => !document.querySelector("#client-pairings .client-card"));
  await noticeIs(false);
  const read = await ctx.bridge("contexts");
  assert.equal(read.status, 0, read.stderr);
  assert.match(read.stdout, /PR reviews/);
  await ctx.shot(settings, "paired");

  // Taken back in Firefox: refused, said in Settings, and no page opens for a choice the user just made.
  await takeBack();
  await noticeIs(true);
  for (const args of [["contexts"], ["search", "login"], ["context", "PR reviews"]]) {
    const refused = await ctx.bridge(...args);
    log(args.join(" "), refused);
    assert.equal(refused.status, 5);
    assert.match(refused.stderr, REFUSED);
    assert.doesNotMatch(refused.stdout + refused.stderr, /Fix login|acme/);
  }
  assert.equal(await settingsTabs(), 1);
  assert.equal(await settings.$$eval("#client-list .client-card", cards => cards.length), 1, "the tool stays paired");
  await settings.$eval("#data-consent", element => element.scrollIntoView({block: "center"}));
  await ctx.shot(settings, "taken-back");
  await settings.focus("#data-consent-allow");
  await settings.keyboard.press("Enter");
  assert.match(await ctx.answerFirefox(false), QUESTION);
  await until(
    said => document.querySelector("#data-consent-status").textContent === said,
    await text("dataConsentRefused"),
  );
  assert.match(await ctx.focused(settings), /^button#data-consent-allow/);
  await ctx.shot(settings, "allow-denied");
  await settings.keyboard.press("Enter");
  await ctx.answerFirefox(true);
  await noticeIs(false);
  assert.match(await ctx.focused(settings), /^input#bridge-enabled/);
  assert.equal((await ctx.bridge("contexts")).status, 0);

  // As after the update that brought the permission: a paired tool with a batch that waits for approval, and the user was
  // never asked. The user looks at another page.
  await settings.click("#client-list .segmented button:nth-child(2)");
  await until(() => document.querySelector("#client-list .segmented button:nth-child(2)").ariaPressed === "true");
  const plan = JSON.stringify([{type: "close", context: "PR reviews", all: true}]);
  const batch = await ctx.bridgeWithInput(plan, "apply", "-", "--reason", "Close what is merged");
  log("apply", batch);
  await until(() => document.querySelector("#action-queue .action-card"));
  await takeBack();
  await settings.evaluate(() => browser.storage.local.remove("dataConsent.v1"));
  const reading = await ctx.openExtensionPage("tabs.html", {width: 1000, height: 683});
  await settings.close();
  texts = reading;
  const first = await ctx.bridge("contexts");
  assert.equal(first.status, 5);
  assert.match(first.stderr, REFUSED);
  await ctx.bridge("search", "login");
  await ctx.settle(500);
  const consentTabs = () =>
    reading.evaluate(
      async url => (await browser.tabs.query({url: `${url}*`})).map(({title, active}) => ({title, active})),
      ctx.url("options.html"),
    );
  const pageTitle = await text("dataConsentPageTitle");
  assert.deepEqual(await consentTabs(), [{title: pageTitle, active: false}], "one tab, behind the user's own");
  assert.equal(await reading.evaluate(() => document.visibilityState), "visible");
  for (const command of ["status", "doctor"]) {
    const said = await ctx.bridge(command);
    log(command, said);
    assert.notEqual(said.status, 0);
    assert.match(said.stdout + said.stderr, /choose “Allow in Firefox”/);
  }

  // The palette's command goes to that tab. It is second, so Enter still runs the most used command.
  const way = await ctx.openExtensionPage("contexts.html#commands", {width: 780, height: 580});
  await ctx.paletteLoaded(way);
  const second = await way.$$eval("#results [role=option]", rows => rows[1].innerText);
  assert.ok(second.includes(await text("commandAllowToolData")), second);
  await ctx.shot(way, "palette-second");
  await way.keyboard.press("ArrowDown");
  await way.keyboard.press("Enter");
  const asked = await ctx.openedPage(ctx.url("options.html#data-consent"), {
    ready: () => document.querySelector("#data-consent").checkVisibility() && document.visibilityState === "visible",
  });
  await asked.waitForFunction(() => document.querySelector("#action-queue .action-card"), {polling: 100});
  await ctx.settle();
  await ctx.shot(asked, "asked-once-after-update");
  assert.equal(await ctx.text(asked, "#data-consent-asked"), await text("dataConsentAsked", "Demo CLI"));
  const seen = await asked.$eval("#data-consent-allow", button => {
    const {top, bottom} = button.getBoundingClientRect();
    return top >= 0 && bottom <= innerHeight;
  });
  assert.equal(seen, true, "the reason is in view, also with a batch that waits");
  assert.match(await ctx.focused(asked), /^div#data-consent/);
  assert.match((await ctx.tab(asked))[0], /^button#data-consent-allow/);
  await asked.keyboard.press("Enter");
  await ctx.answerFirefox(false);
  await asked.waitForFunction(() => document.querySelector("#data-consent-status").textContent, {polling: 100});
  assert.equal(await ctx.text(asked, "#data-consent-asked"), await text("dataConsentAsked", "Demo CLI"));
  await asked.keyboard.press("Enter");
  assert.match(await ctx.answerFirefox(true), QUESTION);
  await asked.waitForFunction(() => !document.querySelector("#data-consent").checkVisibility(), {polling: 100});
  assert.equal(await asked.evaluate(() => location.hash), "#tools");
  assert.notEqual(await asked.title(), pageTitle);
  const again = await ctx.bridge("contexts");
  assert.match(again.stdout, /PR reviews/);
  await ctx.shot(asked, "allowed-again");

  // Without any tool, there is nothing to allow.
  await takeBack();
  const notice = visible =>
    asked.waitForFunction(
      value => document.querySelector("#data-consent").checkVisibility() === value,
      {polling: 100},
      visible,
    );
  await notice(true);
  await asked.click("#client-list summary");
  await asked.click("#client-list details .danger");
  await notice(false);
  await ctx.bridge("pair", "--force", "--no-wait", "--name", "Demo CLI");
  await asked.waitForSelector(approve);
  await asked.click("#client-pairings .client-scopes > label:first-child input");
  await asked.click(approve);
  await ctx.answerFirefox(false);
  await notice(true);
  await asked.click("#client-pairings .actions button:not(.primary)");
  await notice(false);
  await ctx.shot(asked, "no-tool-left");
}
