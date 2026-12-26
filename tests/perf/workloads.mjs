const GROUP = 20;
const CLOSED_PARENTS = 20;
const REOPENED = 10;
const SEARCH = "page 0";
const LARGE_BRANCH = 300;

/** Throws unless every size is a positive multiple of 20 and repeats is a whole number of at least 1. */
export function checkRunOptions(sizes, repeats) {
  const bad = sizes.filter(size => !Number.isInteger(size) || size <= 0 || size % GROUP);
  if (!sizes.length || bad.length) {
    throw new Error(`--sizes takes positive multiples of ${GROUP}, got ${bad.length ? bad.join(", ") : "none"}`);
  }
  if (!Number.isInteger(repeats) || repeats < 1)
    throw new Error(`--repeats takes a whole number of at least 1, got ${repeats}`);
}

/**
 * The Firefox sessions of a run, in order: `{size, side, repeats}`. With a reference, each size splits its repeats into
 * two sessions per side, around each other (reference, head, head, reference), so a machine that gets slower or faster
 * during the run moves both sides alike. Every other size starts with the head.
 */
export function planSessions(sizes, repeats, withReference = false) {
  if (!withReference) return sizes.map(size => ({size, side: "head", repeats}));
  const halves = [Math.ceil(repeats / 2), Math.floor(repeats / 2)];
  return sizes.flatMap((size, index) => {
    const [first, second] = index % 2 ? ["head", "reference"] : ["reference", "head"];
    return [
      {size, side: first, repeats: halves[0]},
      {size, side: second, repeats: halves[0]},
      {size, side: second, repeats: halves[1]},
      {size, side: first, repeats: halves[1]},
    ].filter(session => session.repeats);
  });
}

/**
 * Runs `measure` for each session of planSessions, one after the other. A session of the reference that fails ends only
 * the reference's part. Returns its error in one line, or `error` when the reference is known to be missing, or null.
 */
export async function runSessions(sessions, measure, {error = null, log = console.error} = {}) {
  let failed = error;
  for (const session of sessions) {
    if (session.side === "reference" && failed) continue;
    try {
      await measure(session);
    } catch (problem) {
      if (session.side !== "reference") throw problem;
      log(`The reference failed: ${problem.stack ?? problem.message}`);
      failed = problem.message.split(/[\r\n]/)[0].slice(0, 300) || "unknown error";
    }
  }
  return failed;
}

/**
 * A saved context of `size` tabs in groups of 20: a root, four children, and 15 grandchildren spread over the children.
 * Every group is a 20-tab branch. Tab 0 is active.
 */
export function syntheticContext(size, pageUrl) {
  if (size % GROUP) throw new Error(`size must be a multiple of ${GROUP}, got ${size}`);
  const tabs = [];
  for (let index = 0; index < size; index++) {
    const group = Math.floor(index / GROUP);
    const offset = index % GROUP;
    const id = `t${index}`;
    const parent = offset === 0 ? null : offset <= 4 ? group * GROUP : group * GROUP + 1 + ((offset - 5) % 4);
    const title = `Synthetic page ${String(index).padStart(4, "0")} group ${group}`;
    tabs.push({
      id,
      title,
      url: pageUrl(title, `synthetic-${index}`),
      parentId: parent === null ? null : `t${parent}`,
      active: index === 0,
      pinned: false,
      folded: false,
      containerId: null,
    });
  }
  return tabs;
}

/** A saved context of `size` tabs: an active one, a parent with up to 300 children, single tabs, and one for a group. */
export function largeBranchContext(size, pageUrl) {
  const children = Math.min(LARGE_BRANCH, size - 4);
  return syntheticContext(size, pageUrl).map((tab, index) => ({
    ...tab,
    title: `Large ${tab.title}`,
    url: pageUrl(`Large ${tab.title}`, `large-${index}`),
    parentId: index > 1 && index < children + 2 ? "t1" : null,
  }));
}

/** Grandchildren outside `skipGroup`, one group after another, so each has a different parent where possible. */
export function leafIndexes(size, skipGroup, count = REOPENED) {
  const groups = [...Array(size / GROUP).keys()].filter(group => group !== skipGroup);
  const picked = [];
  for (let offset = 5; offset < GROUP && picked.length < count; offset++) {
    for (const group of groups) {
      if (picked.length < count) picked.push(group * GROUP + offset);
    }
  }
  return picked;
}

const sleep = ms => new Promise(done => setTimeout(done, ms));

async function chrome(session, expression) {
  const {connection} = session.browser;
  const {result: tree} = await connection.send("browsingContext.getTree", {"moz:scope": "chrome"});
  const {result} = await connection.send("script.evaluate", {
    expression,
    target: {context: tree.contexts[0].context},
    awaitPromise: true,
  });
  if (result.type === "exception") throw new Error(`chrome scope: ${JSON.stringify(result.exceptionDetails)}`);
  return result.result?.value;
}

/** Sends `method` from an extension page and returns the result and how long the reply took in that page. */
function timed(page, method, params) {
  return page.evaluate(
    async (m, p) => {
      const start = performance.now();
      const reply = await browser.runtime.sendMessage({v: 1, method: m, params: p});
      if (!reply?.ok) throw new Error(`${m}: ${reply?.error}`);
      return {ms: performance.now() - start, result: reply.result};
    },
    method,
    params,
  );
}

/**
 * Waits in the page until tree.get for `windowId` has `count` tabs, each `[url, parentUrl]` of `required` under its
 * parent, and returns the time since `start` (a performance.now() of that page).
 */
function waitForTree(page, windowId, count, start, required = []) {
  return page.evaluate(
    async (id, expected, startedAt, urls) => {
      const deadline = performance.now() + 120000;
      while (performance.now() < deadline) {
        const reply = await browser.runtime.sendMessage({v: 1, method: "tree.get", params: {windowId: id}});
        if (reply?.ok && reply.result.length === expected) {
          const byId = new Map(reply.result.map(node => [node.id, node]));
          const placed = urls.every(([url, parentUrl]) => {
            const node = reply.result.find(item => item.url === url);
            return node && byId.get(node.parentId)?.url === parentUrl;
          });
          if (placed) return performance.now() - (startedAt ?? performance.now());
        }
        await new Promise(done => setTimeout(done, 10));
      }
      throw new Error(`tree.get never showed ${expected} tabs in window ${id}`);
    },
    windowId,
    count,
    start,
    required,
  );
}

async function treeSize(page, windowId) {
  return (await timed(page, "tree.get", {windowId})).result.length;
}

/** Memory of this extension's pages as Firefox's memory reporters see them, after a full GC and CC. */
async function memory(session, hostUrlPart) {
  const raw = await chrome(
    session,
    `(async () => {
      const manager = Cc["@mozilla.org/memory-reporter-manager;1"].getService(Ci.nsIMemoryReporterManager);
      await new Promise(done => manager.minimizeMemoryUsage(done));
      const sums = {background: 0, host: 0};
      await new Promise(done => manager.getReports((process, path, kind, units, amount) => {
        if (units !== Ci.nsIMemoryReporter.UNITS_BYTES || !path.startsWith("explicit/window-objects/top(")) return;
        if (!path.includes(${JSON.stringify(session.uuid)})) return;
        const top = path.slice(0, path.indexOf(")/"));
        if (top.includes("_generated_background_page.html")) sums.background += amount;
        if (top.includes(${JSON.stringify(hostUrlPart)})) sums.host += amount;
      }, null, done, null, false));
      const info = await ChromeUtils.requestProcInfo();
      const process = info.children.find(child => child.type === "extension");
      return JSON.stringify({...sums, extensionProcess: process?.memory ?? null});
    })()`,
  );
  return JSON.parse(raw);
}

/**
 * Waits until an auto-save has stored all `count` tabs of the context. It comes about half a second after the last tab, or
 * some seconds later on a slow machine, and what is stored before it is up to 30% smaller (#443).
 */
async function waitForSave(page, contextId, count) {
  const deadline = Date.now() + 60000;
  for (;;) {
    const saved = await page.evaluate(
      async id => (await browser.storage.local.get("contexts.v1"))["contexts.v1"][id].tabs.length,
      contextId,
    );
    if (saved >= count) return;
    if (Date.now() > deadline) throw new Error(`Only ${saved} of ${count} tabs were saved`);
    await sleep(100);
  }
}

async function storageBytes(page) {
  return page.evaluate(
    async () => new TextEncoder().encode(JSON.stringify(await browser.storage.local.get(null))).length,
  );
}

/** Opens `count` tabs at once with tabs.create in `windowId`, then times the next tree.get reply. */
function openTabsAtOnce(page, windowId, count) {
  return page.evaluate(
    async (id, n) => {
      const start = performance.now();
      const tabs = await Promise.all(
        [...Array(n)].map(() => browser.tabs.create({windowId: id, url: "about:blank", active: false})),
      );
      const created = performance.now() - start;
      const asked = performance.now();
      const reply = await browser.runtime.sendMessage({v: 1, method: "tree.get", params: {windowId: id}});
      if (!reply?.ok) throw new Error(`tree.get: ${reply?.error}`);
      return {created, queue: performance.now() - asked, tabIds: tabs.map(tab => tab.id)};
    },
    windowId,
    count,
  );
}

/** Opens a window of `count` tabs with windows.create, then times the next tree.get reply for it. */
function openWindowAtOnce(page, count) {
  return page.evaluate(async n => {
    const start = performance.now();
    const win = await browser.windows.create({url: [...Array(n)].map(() => "about:blank"), focused: false});
    const created = performance.now() - start;
    const asked = performance.now();
    const reply = await browser.runtime.sendMessage({v: 1, method: "tree.get", params: {windowId: win.id}});
    if (!reply?.ok) throw new Error(`tree.get: ${reply?.error}`);
    return {created, queue: performance.now() - asked, windowId: win.id};
  }, count);
}

/**
 * Loads `src` in an iframe of the host tab at `hostUrl` and times until it is ready: for "rows", the sidebar shows
 * `arg` rows; for "palette", the palette lists tabs and no longer says `arg` (its loading message). `page` is any
 * extension page: it reaches the host through extension.getViews, since Puppeteer does not reliably see tabs that
 * context.open creates.
 */
function frameLoad(page, hostUrl, src, kind, arg) {
  return page.evaluate(
    async (host, url, mode, expected) => {
      const view = browser.extension.getViews({type: "tab"}).find(item => item.location.href === host);
      const check = doc => {
        if (mode === "rows") return doc.querySelectorAll("#tree [role=treeitem]").length >= expected;
        const results = doc.getElementById("results");
        return !!results?.querySelector("[role=option]") && !results.innerText.includes(expected);
      };
      const frame = view.document.createElement("iframe");
      frame.style.cssText = "position:fixed;inset:0 auto auto 0;width:360px;height:700px;border:0;z-index:9";
      const start = performance.now();
      frame.src = url;
      view.document.body.append(frame);
      const deadline = start + 60000;
      while (performance.now() < deadline) {
        const doc = frame.contentDocument;
        if (doc?.readyState !== "loading" && doc?.location.href === url && check(doc)) {
          const ms = performance.now() - start;
          return {ms};
        }
        await new Promise(done => setTimeout(done, 2));
      }
      throw new Error(`${url} never became ready`);
    },
    hostUrl,
    src,
    kind,
    arg,
  );
}

const removeFrames = (page, hostUrl) =>
  page.evaluate(host => {
    const view = browser.extension.getViews({type: "tab"}).find(item => item.location.href === host);
    for (const frame of view.document.querySelectorAll("iframe")) frame.remove();
  }, hostUrl);

/** Opens the host tab at `url` in `windowId` and waits until its sidebar shows `rows` rows. */
function openHost(page, windowId, url, rows) {
  return page.evaluate(
    async (id, host, expected) => {
      await browser.tabs.create({windowId: id, url: host, active: true});
      const deadline = performance.now() + 60000;
      while (performance.now() < deadline) {
        const view = browser.extension.getViews({type: "tab"}).find(item => item.location.href === host);
        if (view?.document.querySelectorAll("#tree [role=treeitem]").length >= expected) {
          return (await view.browser.tabs.getCurrent()).id;
        }
        await new Promise(done => setTimeout(done, 50));
      }
      throw new Error(`${host} never showed ${expected} rows`);
    },
    windowId,
    url,
    rows,
  );
}

/** Types `text` into the palette in the host's iframe one key at a time, laying out after each, and times it all. */
function typeInPalette(page, hostUrl, text) {
  return page.evaluate(
    async (host, query) => {
      const view = browser.extension.getViews({type: "tab"}).find(item => item.location.href === host);
      const doc = view.document.querySelector("iframe").contentDocument;
      const search = doc.getElementById("search");
      const start = performance.now();
      for (const char of query) {
        search.value += char;
        search.dispatchEvent(new doc.defaultView.Event("input"));
        void doc.getElementById("results").offsetHeight;
      }
      const ms = performance.now() - start;
      return {ms, results: doc.querySelectorAll("#results [role=option]").length};
    },
    hostUrl,
    text,
  );
}

/** Sets up `size`-tab workloads in a fresh Firefox `session`, runs each `repeats` times after one warm-up, and records samples. */
export async function runWorkloads(session, {size, repeats, record, log}) {
  const sample = (name, unit, value) => record(`${name}@${size}`, unit, value);
  const sidebar = await session.openExtensionPage("sidebar.html", {width: 360, height: 700});
  const mainWindow = await sidebar.evaluate(async () => (await browser.windows.getCurrent()).id);
  await treeSize(sidebar, mainWindow);
  await sleep(1000);
  const startup = await memory(session, "sidebar.html?perf-host");
  record("memory.background.startup", "bytes", startup.background);

  // The window PR #143's review measured: tabs whose closed parents Context Tree remembers.
  const pairs = [];
  for (let i = 0; i < CLOSED_PARENTS; i++) {
    const parent = await session.call(sidebar, "tab.open", {
      windowId: mainWindow,
      url: session.pageUrl(`Parent ${i}`),
      active: false,
    });
    const child = await session.call(sidebar, "tab.open", {
      windowId: mainWindow,
      url: session.pageUrl(`Child ${i}`),
      active: false,
    });
    await session.call(sidebar, "tab.reparent", {windowId: mainWindow, tabId: child.id, parentId: parent.id});
    pairs.push(parent.id);
  }
  await session.call(sidebar, "tab.close", {windowId: mainWindow, tabIds: pairs});
  const baseTabs = await treeSize(sidebar, mainWindow);
  log(`size ${size}: main window has ${baseTabs} tabs`);

  for (let round = 0; round <= repeats; round++) {
    const opened = await openTabsAtOnce(sidebar, mainWindow, size);
    if (round > 0) {
      sample("open.tabs.create", "ms", opened.created);
      sample("open.tabs.queue", "ms", opened.queue);
    }
    await sidebar.evaluate(ids => browser.tabs.remove(ids), opened.tabIds);
    await waitForTree(sidebar, mainWindow, baseTabs);
    await sleep(300);
  }
  for (let round = 0; round <= repeats; round++) {
    const opened = await openWindowAtOnce(sidebar, size);
    if (round > 0) {
      sample("open.window.create", "ms", opened.created);
      sample("open.window.queue", "ms", opened.queue);
    }
    await sidebar.evaluate(id => browser.windows.remove(id), opened.windowId);
    await sleep(300);
  }

  const tabs = syntheticContext(size, session.pageUrl);
  const context = await session.call(sidebar, "context.import", {name: `Synthetic ${size}`, tabs});
  const opened = await timed(sidebar, "context.open", {contextId: context.id});
  sample("context.open", "ms", opened.ms);
  const contextWindow = opened.result.windowId;
  await waitForTree(sidebar, contextWindow, size);

  const hostUrl = session.url("sidebar.html?perf-host");
  const fullSize = size + 1;
  const hostTabId = await openHost(sidebar, contextWindow, hostUrl, fullSize);
  await waitForSave(sidebar, context.id, fullSize);
  await sleep(1000);

  const used = await memory(session, "sidebar.html?perf-host");
  sample("memory.background", "bytes", used.background);
  sample("memory.sidebar", "bytes", used.host);
  sample("memory.extensionProcess", "bytes", used.extensionProcess);
  sample("storage.local", "bytes", await storageBytes(sidebar));

  for (let round = 0; round < repeats * 4; round++) {
    sample("tree.get", "ms", (await timed(sidebar, "tree.get", {windowId: contextWindow})).ms);
  }

  for (let round = 0; round <= repeats; round++) {
    const {ms} = await frameLoad(sidebar, hostUrl, session.url("sidebar.html"), "rows", fullSize);
    if (round > 0) sample("sidebar.render", "ms", ms);
    await removeFrames(sidebar, hostUrl);
    await waitForTree(sidebar, contextWindow, fullSize);
  }

  const loading = await sidebar.evaluate(() => browser.i18n.getMessage("paletteLoadingTabs"));
  for (let round = 0; round <= repeats; round++) {
    const {ms} = await frameLoad(sidebar, hostUrl, session.url("contexts.html#tabs"), "palette", loading);
    const typed = await typeInPalette(sidebar, hostUrl, SEARCH);
    if (round > 0) {
      sample("palette.open", "ms", ms);
      sample("palette.search", "ms", typed.ms);
    }
    await removeFrames(sidebar, hostUrl);
    await waitForTree(sidebar, contextWindow, fullSize);
  }

  const urlOf = index => tabs[index].url;
  const branchGroup = Math.floor(size / GROUP / 2);
  for (let round = 0; round <= repeats; round++) {
    const tree = (await timed(sidebar, "tree.get", {windowId: contextWindow})).result;
    const root = tree.find(node => node.url === urlOf(branchGroup * GROUP));
    const closed = await timed(sidebar, "tab.close", {
      windowId: contextWindow,
      tabIds: [root.id],
      includeDescendants: true,
    });
    if (closed.result.closed !== GROUP) throw new Error(`Close branch closed ${closed.result.closed} tabs`);
    await waitForTree(sidebar, contextWindow, fullSize - GROUP);
    const undoStart = await sidebar.evaluate(() => performance.now());
    await timed(sidebar, "branch.undo", {});
    const undone = await waitForTree(sidebar, contextWindow, fullSize, undoStart);
    if (round > 0) {
      sample("branch.close", "ms", closed.ms);
      sample("branch.undo", "ms", undone);
    }
    await sleep(300);
  }

  const leaves = leafIndexes(size, branchGroup);
  const parentUrl = index => tabs.find(tab => tab.id === tabs[index].parentId).url;
  const expected = leaves.map(index => [urlOf(index), parentUrl(index)]);
  for (let round = 0; round <= repeats; round++) {
    const tree = (await timed(sidebar, "tree.get", {windowId: contextWindow})).result;
    const ids = leaves.map(index => tree.find(node => node.url === urlOf(index)).id);
    await timed(sidebar, "tab.close", {windowId: contextWindow, tabIds: ids});
    await waitForTree(sidebar, contextWindow, fullSize - leaves.length);
    await sleep(300);
    const start = await sidebar.evaluate(() => performance.now());
    await chrome(
      session,
      `{
        const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
        const win = ExtensionParent.apiManager.global.tabTracker.getTab(${hostTabId}).ownerDocument.defaultView;
        for (let i = 0; i < ${leaves.length}; i++) win.document.getElementById("History:UndoCloseTab").doCommand();
      }`,
    );
    const reopened = await waitForTree(sidebar, contextWindow, fullSize, start, expected);
    if (round > 0) sample("reopen.closedTabs", "ms", reopened);
    await sleep(300);
  }
  await sidebar.evaluate(id => browser.windows.remove(id), contextWindow);
  await sleep(1000);

  const large = await session.call(sidebar, "context.import", {
    name: `Large ${size}`,
    tabs: largeBranchContext(size, session.pageUrl),
  });
  const {windowId: largeWindow} = await session.call(sidebar, "context.open", {contextId: large.id});
  await waitForTree(sidebar, largeWindow, size);
  const [first, parent, ...rest] = (await timed(sidebar, "tree.get", {windowId: largeWindow})).result;
  const {id: groupId} = await session.call(sidebar, "group.create", {
    windowId: largeWindow,
    tabIds: [rest.at(-1).id],
    title: "Large",
  });
  for (let round = 0; round <= repeats; round++) {
    const params = {windowId: largeWindow, tabId: parent.id};
    const grouped = await timed(sidebar, "tab.place", {...params, targetGroupId: groupId, position: "inside"});
    await sleep(300);
    const ungrouped = await timed(sidebar, "tab.place", {...params, targetId: first.id, position: "after"});
    if (round > 0) {
      sample("branch.group", "ms", grouped.ms);
      sample("branch.ungroup", "ms", ungrouped.ms);
    }
    await sleep(300);
  }
}
