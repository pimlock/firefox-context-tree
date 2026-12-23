"use strict";

// The getting-started steps on Settings' page #welcome: opens them once after a fresh install, and checks a step off
// when it has really happened, whichever menu, key, drag or tool did it. Only what the user asked for counts, not the
// tabs and windows that Context Tree opens again or closes on its own.

// Stored as {done: [step, …], hidden?: true}. Nothing is stored for someone who installed before this existed.
const FIRST_RUN_KEY = "firstRun.v1";
// The step "tabs", about the browser's own tab bar, is not here: no extension can see it, so the user checks it.
const FIRST_RUN_NOTICED = ["name", "child", "move", "park"];
let firstRun = null;
// The steps still to notice. Empty once they are all done or the steps are hidden, and then nothing here does anything.
let firstRunWaiting = new Set();

function useFirstRun(state) {
  firstRun = state ?? null;
  const active = firstRun && !firstRun.hidden;
  firstRunWaiting = new Set(active ? FIRST_RUN_NOTICED.filter(step => !firstRun.done.includes(step)) : []);
}

async function loadFirstRun() {
  useFirstRun((await browser.storage.local.get(FIRST_RUN_KEY))[FIRST_RUN_KEY]);
}

async function saveFirstRun(state) {
  await browser.storage.local.set({[FIRST_RUN_KEY]: state});
  useFirstRun(state);
}

async function noteFirstRun(...steps) {
  const done = steps.filter(step => firstRunWaiting.has(step));
  if (!done.length) return;
  // What the user did has worked, so a failure here must not make it look failed. The next time counts.
  await saveFirstRun({...firstRun, done: [...firstRun.done, ...done]}).catch(() => {});
}

// Whether the tree shows the tab under another one.
async function isChildTab(windowId, id) {
  if (!firstRunWaiting.has("child")) return false;
  return Boolean((await windowTree(windowId)).find(tab => tab.id === id)?.parentId);
}

// A request of the extension's own pages that succeeded.
async function noteFirstRunRequest(method, params, result) {
  if (!firstRunWaiting.size) return;
  switch (method) {
    case "context.bind":
    case "context.create":
      return noteFirstRun("name");
    case "context.park":
      return noteFirstRun("park", ...(params.name === undefined ? [] : ["name"]));
    case "context.switch":
      return noteFirstRun("park");
    case "tab.open":
      if (await isChildTab(params.windowId, result.id)) await noteFirstRun("child");
      return;
    case "tab.place":
      return noteFirstRun("move", ...((await isChildTab(params.windowId, params.tabId)) ? ["child"] : []));
    case "tab.move":
    case "group.move": {
      const nested = params.position === "inside" && (await isChildTab(result.windowId, params.tabIds?.[0]));
      return noteFirstRun("move", ...(nested ? ["child"] : []), ...(params.newContextName ? ["name"] : []));
    }
    case "group.place":
      return noteFirstRun("move");
  }
}

// A completed operation of a tool's batch.
function noteFirstRunOperation({type, parentId}) {
  if (type === "move") return noteFirstRun("move");
  if (type === "reparent") return noteFirstRun("move", ...(parentId ? ["child"] : []));
}

// The page's own controls: `shown` shows or hides the steps, `tabs` checks the one step that nothing can notice.
async function setFirstRun({shown, tabs}) {
  const {hidden, done} = firstRun ?? {done: []};
  const others = done.filter(step => step !== "tabs");
  const hide = shown === undefined ? hidden : shown !== true;
  await saveFirstRun({
    done: tabs === undefined ? done : [...others, ...(tabs === true ? ["tabs"] : [])],
    ...(hide && {hidden: true}),
  });
  return {};
}

// Firefox reports an update and a browser start with other reasons. A temporary add-on, as in development and in the
// end-to-end tests, is installed again at every start, so it opens nothing.
async function startFirstRun({reason, temporary}) {
  if (reason !== "install" || temporary) return;
  if (firstRun || Object.keys(await contexts()).length) return;
  await saveFirstRun({done: []});
  await browser.tabs.create({url: browser.runtime.getURL("options.html#welcome")});
}

browser.runtime.onInstalled.addListener(details => {
  void serialize(() => startFirstRun(details)).catch(() => {});
});
