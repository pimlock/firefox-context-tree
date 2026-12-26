// The pictures of the docs and of the store listing, taken from the real product: whole Firefox windows with the real
// sidebar panel and toolbar popup, Settings, and a tool's request over the real context-tree binary. The people, places
// and sites are made up (tests/e2e/pictures). `node scripts/docs-screenshots.mjs` runs this and puts them in place.
//
// Firefox draws the pictures itself (drawSnapshot), so they are as sharp as the scale it is given. It draws a popup
// apart from its window, so the two are put together here, where Firefox shows the popup. The store's second picture
// shows the sidebars of three windows next to each other.
import {mkdirSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {ARCHIVED, FLAT, PARKED, REPORT, TRIP, savedContext} from "../pictures/data.mjs";
import {startSites, urlOf} from "../pictures/pages.mjs";

// Window pixels. The store's size is 1280×800, so its pictures are this window, a bit enlarged.
const WINDOW = {width: 1152, height: 720};
const STORE = {width: 1280, height: 800};
const STORE_SCALE = STORE.width / WINDOW.width;
const SIDEBAR_WIDTH = 350;
// The docs show a window about 700 pixels wide, and the other pictures at their own size.
const DOCS_WINDOW_SCALE = 1.5;
const DOCS_SCALE = 2;

const TOOLS = `
  const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
  const {tabTracker, windowTracker} = ExtensionParent.apiManager.global;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const canvasOf = (win, width, height) => {
    const canvas = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    return Object.assign(canvas, {width: Math.round(width), height: Math.round(height)});
  };
  const draw = (win, context, {x, y, width, height}, scale) =>
    context.currentWindowGlobal.drawSnapshot(new win.DOMRect(x, y, width, height), scale, "white");
  const png = canvas => canvas.toDataURL("image/png").split(",")[1];
`;

export default async function pictures(ctx) {
  const all = [TRIP, FLAT, REPORT, ...PARKED];
  const titles = new Map(all.flatMap(context => context.tabs.map(tab => [urlOf(tab), tab.title])));
  const sites = await startSites(titles);
  try {
    await takePictures(ctx, all, sites);
  } finally {
    // Firefox keeps connections open, and the run would wait for them.
    sites.close();
  }
}

async function takePictures(ctx, all, sites) {
  const {assert} = ctx;
  const until = async (what, done) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await done()) return;
      await ctx.settle(100);
    }
    throw new Error(`Timed out: ${what}`);
  };
  const inFirefox = body => ctx.inFirefox(`(async () => {${TOOLS}${body}})()`);
  for (const folder of ["docs", "store"]) mkdirSync(join(ctx.outDir, folder), {recursive: true});
  const save = (name, image) => writeFileSync(join(ctx.outDir, `${name}.png`), Buffer.from(image, "base64"));

  // The made-up sites come from the server above, and Firefox trusts them. What a new profile, a Developer Edition or a
  // test adds to the window is hidden.
  await inFirefox(`
    Cc["@mozilla.org/security/x509certdb;1"].getService(Ci.nsIX509CertDB).addCertFromBase64("${sites.authority}", "C,,");
    Services.prefs.setCharPref("network.proxy.ssl", "127.0.0.1");
    Services.prefs.setIntPref("network.proxy.ssl_port", ${sites.port});
    Services.prefs.setIntPref("network.proxy.type", 1);
    Services.prefs.setBoolPref("extensions.openPopupWithoutUserGesture.enabled", true);
    Services.prefs.setBoolPref("sidebar.verticalTabs.dragToPinPromo.dismissed", true);
    const {CustomizableUI} = ChromeUtils.importESModule("moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs");
    CustomizableUI.removeWidgetFromArea("developer-button");
  `);

  const control = await ctx.openExtensionPage("options.html", {width: 900, height: 700});
  const now = Date.now();
  await control.evaluate(
    saved => browser.storage.local.set({"contexts.v1": saved}),
    Object.fromEntries(all.map(context => [context.id, savedContext(context, now, urlOf)])),
  );
  await control.evaluate(
    (archived, steps) => browser.storage.local.set({"archivedContexts.v1": archived, "firstRun.v1": steps}),
    Object.fromEntries(
      ARCHIVED.map((context, index) => [
        context.id,
        {...savedContext(context, now, urlOf), archivedAt: now - context.lastUsed * 86400000 - index},
      ]),
    ),
    {done: ["name", "child"]},
  );
  const windows = {};
  for (const context of [REPORT, FLAT, TRIP]) {
    const {windowId} = await ctx.call(control, "context.open", {contextId: context.id});
    windows[context.id] = windowId;
    await control.evaluate(async id => {
      for (const tab of await browser.tabs.query({windowId: id})) await browser.tabs.reload(tab.id);
    }, windowId);
    await until(`${context.name} to load`, () =>
      control.evaluate(
        async (id, count) => {
          const tabs = await browser.tabs.query({windowId: id});
          return (
            tabs.length === count && tabs.every(tab => tab.status === "complete" && !tab.discarded && tab.favIconUrl)
          );
        },
        windowId,
        context.tabs.length,
      ),
    );
    await inFirefox(`
      const win = windowTracker.getWindow(${windowId});
      win.resizeBy(${WINDOW.width} - win.innerWidth, ${WINDOW.height} - win.innerHeight);
      const {SidebarController} = win;
      await SidebarController.show([...SidebarController.sidebars.keys()].find(key => key.startsWith("context-tree")));
      win.document.getElementById("sidebar-box").style.width = "${SIDEBAR_WIDTH}px";
    `);
  }

  // The text of a window's tree, and how much empty space the sidebar has below its New tab button.
  const sidebarState = windowId =>
    control.evaluate(async id => {
      for (const view of browser.extension.getViews({type: "sidebar"})) {
        if ((await view.browser.windows.getCurrent()).id !== id) continue;
        const {bottom} = view.document.querySelector("#new-tab").getBoundingClientRect();
        return {text: view.document.querySelector("#tree").innerText, below: view.innerHeight - bottom};
      }
      return {text: ""};
    }, windowId);
  for (const context of [REPORT, FLAT, TRIP]) {
    const last = context.tabs.at(-1).title;
    await until(`${context.name} in the sidebar`, async () =>
      (await sidebarState(windows[context.id])).text.includes(last),
    );
  }

  const setTheme = theme =>
    inFirefox(`
      const {AddonManager} = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      await (await AddonManager.getAddonByID("firefox-compact-${theme}@mozilla.org")).enable();
      await pause(1000);
    `);
  const store = (key, value) => control.evaluate(items => browser.storage.local.set(items), {[key]: value});
  const showNotes = async shown => {
    await store("sidebarAlwaysShowNotes.v1", shown);
    await ctx.settle(600);
  };
  const focusWindow = async id => {
    await control.evaluate(windowId => browser.windows.update(windowId, {focused: true}), id);
    await ctx.settle(500);
  };
  const showTab = async (windowId, title) => {
    await control.evaluate(
      async (id, name) => {
        const tab = (await browser.tabs.query({windowId: id})).find(item => item.title === name);
        await browser.tabs.update(tab.id, {active: true});
      },
      windowId,
      title,
    );
    await ctx.settle(700);
  };

  // A whole window, with the toolbar popup when it is open. Marionette's marks on the address bar are not part of it.
  const windowPicture = async (name, windowId, scale) =>
    save(
      name,
      await inFirefox(`
        const win = windowTracker.getWindow(${windowId});
        win.document.documentElement.removeAttribute("remotecontrol");
        await pause(200);
        const [width, height] = [win.innerWidth, win.innerHeight];
        const canvas = canvasOf(win, width * ${scale}, height * ${scale});
        const paint = canvas.getContext("2d");
        paint.drawImage(await draw(win, win.browsingContext, {x: 0, y: 0, width, height}, ${scale}), 0, 0);
        const popup = win.document.querySelector(".webextension-popup-browser");
        if (popup) {
          const box = popup.getBoundingClientRect();
          const [x, y, w, h] = [box.x, box.y, box.width, box.height].map(value => Math.round(value * ${scale}));
          paint.beginPath();
          paint.roundRect(x, y, w, h, 12 * ${scale});
          paint.shadowColor = "rgba(0, 0, 0, .45)";
          paint.shadowBlur = 28 * ${scale};
          paint.shadowOffsetY = 8 * ${scale};
          paint.fill();
          paint.shadowColor = "transparent";
          paint.save();
          paint.clip();
          const content = {x: 0, y: 0, width: box.width, height: box.height};
          paint.drawImage(await draw(win, popup.browsingContext, content, ${scale}), x, y, w, h);
          paint.restore();
          paint.strokeStyle = "rgba(128, 128, 128, .5)";
          paint.lineWidth = ${scale};
          paint.stroke();
        }
        return png(canvas);
      `),
    );
  const popupPicture = async (name, windowId, scale) =>
    save(
      name,
      await inFirefox(`
        const win = windowTracker.getWindow(${windowId});
        const popup = win.document.querySelector(".webextension-popup-browser");
        const {width, height} = popup.getBoundingClientRect();
        const canvas = canvasOf(win, width * ${scale}, height * ${scale});
        canvas.getContext("2d").drawImage(await draw(win, popup.browsingContext, {x: 0, y: 0, width, height}, ${scale}), 0, 0);
        return png(canvas);
      `),
    );
  const SIDEBAR = `
    const sidebarOf = (win, scale) =>
      draw(win, win.browsingContext, win.document.getElementById("sidebar-box").getBoundingClientRect(), scale);
  `;
  const resize = async (windowId, height) => {
    await inFirefox(`
      const win = windowTracker.getWindow(${windowId});
      win.resizeBy(${WINDOW.width} - win.innerWidth, ${height} - win.innerHeight);
    `);
    await ctx.settle(700);
  };
  // The whole sidebar with Firefox's header, down to its New tab button.
  const sidebarPicture = async (name, windowId, scale) => {
    await resize(windowId, 1000);
    const {below} = await sidebarState(windowId);
    const image = await inFirefox(`${SIDEBAR}
      const win = windowTracker.getWindow(${windowId});
      const image = await sidebarOf(win, ${scale});
      const canvas = canvasOf(win, image.width, image.height - ${Math.max(0, below - 12)} * ${scale});
      canvas.getContext("2d").drawImage(image, 0, 0);
      return png(canvas);
    `);
    await resize(windowId, WINDOW.height);
    save(name, image);
  };
  // The menu of a tab in the sidebar, with the rows above it.
  const menuPicture = async (name, windowId, title, scale) => {
    await resize(windowId, 1000);
    const bottom = await control.evaluate(
      async (id, text) => {
        for (const view of browser.extension.getViews({type: "sidebar"})) {
          if ((await view.browser.windows.getCurrent()).id !== id) continue;
          const row = [...view.document.querySelectorAll("#tree .row")].find(item => item.innerText.includes(text));
          const {left, bottom: y} = row.getBoundingClientRect();
          const at = {clientX: left + 60, clientY: y - 6, button: 2, bubbles: true, cancelable: true};
          row.querySelector(".tab").dispatchEvent(new view.MouseEvent("contextmenu", at));
          await new Promise(resolve => setTimeout(resolve, 300));
          return view.innerHeight - view.document.querySelector("#tab-menu").getBoundingClientRect().bottom;
        }
      },
      windowId,
      title,
    );
    const image = await inFirefox(`${SIDEBAR}
      const win = windowTracker.getWindow(${windowId});
      const image = await sidebarOf(win, ${scale});
      const canvas = canvasOf(win, image.width, image.height - ${Math.max(0, bottom - 16)} * ${scale});
      canvas.getContext("2d").drawImage(image, 0, 0);
      return png(canvas);
    `);
    await control.evaluate(async id => {
      for (const view of browser.extension.getViews({type: "sidebar"})) {
        if ((await view.browser.windows.getCurrent()).id !== id) continue;
        const key = {key: "Escape", bubbles: true, cancelable: true};
        view.document.activeElement.dispatchEvent(new view.KeyboardEvent("keydown", key));
      }
    }, windowId);
    await resize(windowId, WINDOW.height);
    save(name, image);
  };
  const pagePicture = async (name, page, scale, selector) => {
    const tabId = await page.evaluate(async () => (await browser.tabs.getCurrent()).id);
    const rect = await page.evaluate(target => {
      if (!target) return {x: 0, y: 0, width: innerWidth, height: innerHeight};
      const {x, y, width, height} = document.querySelector(target).getBoundingClientRect();
      return {x: x + scrollX - 16, y: y + scrollY - 16, width: width + 32, height: height + 32};
    }, selector);
    save(
      name,
      await inFirefox(`
        const {linkedBrowser} = tabTracker.getTab(${tabId});
        const win = linkedBrowser.ownerDocument.defaultView;
        const image = await draw(win, linkedBrowser.browsingContext, ${JSON.stringify(rect)}, ${scale});
        const canvas = canvasOf(win, image.width, image.height);
        canvas.getContext("2d").drawImage(image, 0, 0);
        return png(canvas);
      `),
    );
  };

  // The real toolbar popup. The harness can't type into it, so its keys and text are events from the control page.
  const openPalette = async windowId => {
    // “used just now” and the order of the contexts must not depend on how long the run takes.
    const used = Date.now();
    await store("contextUsage.v1", {[TRIP.id]: used, [FLAT.id]: used - 1000, [REPORT.id]: used - 2000});
    await focusWindow(windowId);
    await control.evaluate(id => browser.browserAction.openPopup({windowId: id}), windowId);
    await ctx.paletteLoaded(control, {popup: true});
    // Firefox without a screen never fades its scrollbars out.
    await inPalette(() => {
      const style = document.createElement("style");
      style.textContent = "* { scrollbar-width: none; }";
      document.head.append(style);
    });
  };
  const inPalette = (body, ...args) =>
    control.evaluate(
      (source, values) => {
        const [view] = browser.extension.getViews({type: "popup"});
        return new view.Function("args", `return (${source})(...args)`)(values);
      },
      body.toString(),
      args,
    );
  const searchPalette = async (scope, query) => {
    await inPalette(id => document.getElementById(id).click(), `scope-${scope}`);
    await inPalette(text => {
      const input = document.getElementById("search");
      input.focus();
      input.value = text;
      input.dispatchEvent(new InputEvent("input", {bubbles: true}));
    }, query);
    await ctx.settle(700);
  };
  const highlight = async label => {
    const current = () => inPalette(() => document.querySelector("#results [aria-selected=true] .label")?.textContent);
    for (let presses = 0; (await current()) !== label; presses++) {
      assert.ok(presses < 20, `the palette lists “${label}”`);
      await inPalette(() =>
        document
          .getElementById("search")
          .dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowDown", bubbles: true, cancelable: true})),
      );
      await ctx.settle(100);
    }
    await ctx.settle(500);
  };
  const closePalette = async () => {
    await inPalette(() => window.close()).catch(() => {});
    await until("the palette to close", () =>
      control.evaluate(() => !browser.extension.getViews({type: "popup"}).length),
    );
  };

  // In the first window, so that no context gets these pages as tabs.
  await ctx.refocus(control);
  const settings = await ctx.openExtensionPage("options.html#appearance", {width: 900, height: 640});
  const welcome = await ctx.openExtensionPage("options.html#welcome", {width: 900, height: 730});
  const archive = await ctx.openExtensionPage("archive.html", {width: 900, height: 660});
  await archive.waitForSelector("#archive-list summary");
  await archive.click("#archive-list summary");
  await archive.waitForSelector("#archive-list details[open] li");
  // The day of the run would change the picture.
  await archive.evaluate(() => {
    const days = [...document.querySelectorAll("#archive-list *")].filter(
      ({children, textContent}) => !children.length && /^Archived /.test(textContent),
    );
    for (const [index, day] of days.entries()) day.textContent = ["Archived Mar 2", "Archived Sep 23"][index];
  });
  for (const theme of ["light", "dark"]) {
    await setTheme(theme);
    const docs = name => `docs/${name}-${theme}`;

    await windowPicture(docs("quickstart-named-context"), windows.trip, DOCS_WINDOW_SCALE);
    await openPalette(windows.trip);
    await windowPicture(docs("quickstart-contexts-switcher"), windows.trip, DOCS_WINDOW_SCALE);
    await searchPalette("all", "park");
    await popupPicture(docs("palette"), windows.trip, DOCS_SCALE);
    await closePalette();
    await showNotes(true);
    await sidebarPicture(docs("sidebar"), windows.trip, DOCS_SCALE);
    await showNotes(false);
    await menuPicture(docs("tab-menu"), windows.trip, "Alfama apartment", DOCS_SCALE);
    await pagePicture(docs("settings"), settings, DOCS_SCALE);
    await pagePicture(docs("getting-started"), welcome, DOCS_SCALE);
    await pagePicture(docs("archive"), archive, DOCS_SCALE);
  }

  // Two pages that are open twice, in the window that the other pictures don't show.
  await ctx.refocus(control);
  for (const url of [TRIP.tabs.find(({id}) => id === "packing"), TRIP.tabs.find(({id}) => id === "flights")].map(
    urlOf,
  )) {
    await ctx.openTab(url);
  }
  const yourTabs = await ctx.openExtensionPage("tabs.html", {width: 900, height: 960});
  await yourTabs.waitForSelector("#tabs-duplicates li");
  for (const theme of ["light", "dark"]) {
    await setTheme(theme);
    await pagePicture(`docs/your-tabs-${theme}`, yourTabs, DOCS_SCALE);
  }
  await yourTabs.close();

  // The store's pictures, in the order they tell the story.
  await setTheme("light");
  await windowPicture("store/1-tabs-as-a-tree", windows.trip, STORE_SCALE);
  save(
    "store/2-a-context-for-each-task",
    await inFirefox(`${SIDEBAR}
      const wins = [${[windows.trip, windows.flat, windows.report]}].map(id => windowTracker.getWindow(id));
      const [win] = wins;
      const canvas = canvasOf(win, ${STORE.width}, ${STORE.height});
      const paint = canvas.getContext("2d");
      const back = paint.createLinearGradient(0, 0, canvas.width, canvas.height);
      back.addColorStop(0, "#d5efe4");
      back.addColorStop(1, "#f3efd2");
      paint.fillStyle = back;
      paint.fillRect(0, 0, canvas.width, canvas.height);
      const scale = 1.05;
      const width = ${SIDEBAR_WIDTH} * scale;
      const gap = (canvas.width - 3 * width) / 4;
      for (const [index, each] of wins.entries()) {
        const image = await sidebarOf(each, scale);
        const [x, y] = [gap + index * (width + gap), (canvas.height - image.height) / 2];
        paint.save();
        paint.beginPath();
        paint.roundRect(x, y, image.width, image.height, 14);
        paint.shadowColor = "rgba(20, 60, 50, .3)";
        paint.shadowBlur = 30;
        paint.shadowOffsetY = 10;
        paint.fill();
        paint.clip();
        paint.shadowColor = "transparent";
        paint.drawImage(image, x, y);
        paint.restore();
      }
      return png(canvas);
    `),
  );
  await openPalette(windows.flat);
  await highlight(PARKED[0].name);
  await windowPicture("store/3-put-away-and-back", windows.flat, STORE_SCALE);
  await closePalette();
  await setTheme("dark");
  await openPalette(windows.trip);
  await inPalette(() => document.getElementById("scope-all").click());
  await inPalette(() => document.getElementById("toggle-saved").click());
  await searchPalette("all", "garden");
  await windowPicture("store/4-find-anything", windows.trip, STORE_SCALE);
  await inPalette(() => document.getElementById("toggle-saved").click());
  await closePalette();
  await setTheme("light");
  await showNotes(true);
  await showTab(windows.trip, "Alfama apartment with a terrace");
  await windowPicture("store/5-notes-and-groups", windows.trip, STORE_SCALE);
  await showTab(windows.trip, "Lisbon city guide");
  await showNotes(false);

  // Firefox's own tabs as icons at the side, as the quick start suggests.
  await inFirefox(`
    Services.prefs.setBoolPref("sidebar.verticalTabs", true);
    await pause(1500);
    const win = windowTracker.getWindow(${windows.trip});
    win.SidebarController.updateUIState({expanded: false});
    await pause(1000);
    win.document.getElementById("sidebar-box").style.width = "${SIDEBAR_WIDTH}px";
  `);
  for (const theme of ["light", "dark"]) {
    await setTheme(theme);
    await windowPicture(`docs/quickstart-vertical-tabs-${theme}`, windows.trip, DOCS_WINDOW_SCALE);
  }

  // A tool pairs and proposes a batch, and waits for the user's approval.
  await ctx.refocus(control);
  await control.waitForFunction(async () => (await browser.runtime.sendMessage({bridge: "connect"})).ok);
  const cli = async (...args) => {
    const {status, stdout, stderr} = await ctx.bridge(...args, "--client", "helper");
    assert.equal(status, 0, stderr);
    return JSON.parse(stdout);
  };
  const pairing = await ctx.bridge("pair", "helper", "--write", "--no-wait", "--name", "Travel helper");
  assert.equal(pairing.status, 0, pairing.stderr);
  await control.waitForSelector("#client-pairings .client-card");
  for (const box of await control.$$("#client-pairings .client-scopes > label input")) await box.click();
  await control.click("#client-pairings .actions button.primary");
  await ctx.answerFirefox(true);
  await control.waitForFunction(() => !document.querySelector("#client-pairings .client-card"));
  const {tabs} = await cli("context", TRIP.name, "--json");
  const tab = title => tabs.find(item => item.title === title).id;
  const done = [tab("Flights to Lisbon, 8–12 May"), tab("Cabin bag sizes")];
  const plan = [{type: "close", context: TRIP.name, tabIds: done}];
  const reason = "The flights are booked, so these two tabs can go.";
  const proposed = await ctx.bridgeWithInput(
    JSON.stringify(plan),
    "apply",
    "-",
    "--client",
    "helper",
    "--wait",
    "0",
    "--json",
    "--reason",
    reason,
  );
  assert.equal(proposed.status, 4, proposed.stderr);
  const approval = await ctx.openExtensionPage("options.html#approval-screen", {width: 720, height: 900});
  await approval.waitForSelector("#action-queue .action-card");
  // The same code and time in every run, so that taking the pictures again changes only what changed in the product.
  await approval.evaluate(code => {
    const texts = [...document.querySelectorAll("#action-queue .action-card p")];
    const replace = (from, to) => {
      const line = texts.find(({textContent}) => textContent.match(from));
      line.textContent = line.textContent.replace(from, to);
    };
    replace(code, "4f2a-91c0");
    replace(/\d+:\d+:\d+\s[AP]M/, "10:30:00 AM");
  }, JSON.parse(proposed.stdout).code);
  for (const theme of ["light", "dark"]) {
    await setTheme(theme);
    await pagePicture(`docs/approval-${theme}`, approval, DOCS_SCALE, "#approval-screen");
  }
}
