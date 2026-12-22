// Records errors from the extension's own pages and its background script. BiDi and Puppeteer report none for
// moz-extension:// documents, so this listens inside Firefox, in the processes where those documents run.

/** Where the parent process keeps the collector, in Firefox's chrome scope. */
const ERRORS = "Services.ppmm.contextTreeErrors";

/**
 * Runs in every Firefox process that shows pages, as a process script. It is sent as source text, so it can use nothing
 * from this module. Only documents of the extension count: their addresses are noted when they are created, since an
 * error can be delivered after its page has closed.
 */
function listenInProcess(base) {
  // Pages never run in the parent process, and its console only repeats the errors of the others.
  if (Services.appinfo.processType === Services.appinfo.PROCESS_TYPE_DEFAULT) return;
  const documents = new Map();
  const isOurs = url => String(url).startsWith(base);
  const send = entry => sendAsyncMessage("context-tree-e2e:error", entry);

  Services.obs.addObserver(window => {
    const id = window.windowGlobalChild?.innerWindowId;
    if (id && isOurs(window.location.href)) documents.set(id, window.location.href);
  }, "content-document-global-created");

  // Prefers the page's address now, which can have another #hash than when the document was created.
  const addressOf = id => {
    const url = Services.wm.getCurrentInnerWindowWithId(id)?.location.href;
    return url && isOurs(url) ? url : documents.get(id);
  };

  const describe = value => {
    if (typeof value === "string") return value;
    try {
      const text = String(value);
      return text.startsWith("[object ") ? JSON.stringify(Cu.waiveXrays(value)) : text;
    } catch {
      return "(value that can't be shown)";
    }
  };

  Cc["@mozilla.org/consoleAPI-storage;1"].getService(Ci.nsIConsoleAPIStorage).addLogEventListener(event => {
    if (event.level !== "error") return;
    const page = addressOf(event.innerID);
    if (!page) return;
    const text = Array.from(event.arguments, describe).join(" ");
    send({page, kind: "console.error", text, file: event.filename, line: event.lineNumber});
  }, Services.scriptSecurityManager.getSystemPrincipal());

  Services.console.registerListener({
    observe(error) {
      if (!(error instanceof Ci.nsIScriptError)) return;
      // An uncaught error carries the value that was thrown. So does a rejection, except while its page is going away.
      // Anything else is a message Firefox's own code wrote about the page, e.g. that it closed while a browser.* call
      // was still running. Of those, only a script that failed to load counts.
      const failedToLoad = error.category === "Script Loader";
      if (!error.hasException && !error.isPromiseRejection && !failedToLoad) return;
      // Some errors name no document; they count when they come from one of the extension's scripts.
      const page = error.innerWindowID ? addressOf(error.innerWindowID) : isOurs(error.sourceName) && base;
      if (!page) return;
      const kind = failedToLoad ? "script" : error.isPromiseRejection ? "unhandled rejection" : "uncaught";
      send({page, kind, text: error.errorMessage, file: error.sourceName, line: error.lineNumber});
    },
  });

  // Firefox hands errors to console listeners in a later task, so answer after the ones already queued.
  addMessageListener("context-tree-e2e:sync", ({data}) =>
    Services.tm.dispatchToMainThread(() => sendAsyncMessage("context-tree-e2e:synced", data)),
  );
}

/** Runs in the parent process, also as source text: keeps every process's errors until Node reads them. */
function collectInParent(processScript) {
  const entries = [];
  const answers = new Map();
  Services.ppmm.addMessageListener("context-tree-e2e:error", ({data}) => entries.push(data));
  Services.ppmm.addMessageListener("context-tree-e2e:synced", ({data, target}) => answers.get(data)?.add(target));
  Services.ppmm.loadProcessScript(processScript, true);
  let syncs = 0;
  return {
    since: index => JSON.stringify(entries.slice(index)),

    /** Waits until every error that has already happened is in `entries`. */
    async sync() {
      const id = ++syncs;
      const asked = new Set();
      const answered = new Set();
      answers.set(id, answered);
      const deadline = Date.now() + 10000;
      for (;;) {
        // Listed again each time: a process can start or go away while this waits.
        const children = Array.from({length: Services.ppmm.childCount}, (_, index) => Services.ppmm.getChildAt(index));
        const waiting = children.filter(child => !child.isInProcess && !answered.has(child));
        if (!waiting.length) break;
        if (Date.now() > deadline) {
          throw new Error(`no answer about errors from: ${waiting.map(child => child.remoteType).join(", ")}`);
        }
        for (const child of waiting) {
          if (asked.has(child)) continue;
          asked.add(child);
          child.sendAsyncMessage("context-tree-e2e:sync", id);
        }
        await new Promise(done => setTimeout(done, 10));
      }
      answers.delete(id);
    },
  };
}

function format({page, kind, text, file, line}, base) {
  const path = page.slice(base.length);
  const source = path === "_generated_background_page.html" ? "background script" : path || "extension";
  const message = kind === "console.error" ? text : `${kind}: ${text.replace(/^uncaught exception: /, "")}`;
  // Code that a scenario runs with page.evaluate has a long address that starts with "pptr:".
  const place = file?.startsWith("pptr:") ? "scenario" : file?.replace(base, "");
  return `[${source}] ${message}${place && line ? ` (${place}:${line})` : ""}`;
}

/**
 * Compares recorded errors with the ones a scenario expects, each `[page] message` without the `(file:line)`. Every
 * expected error accounts for one recorded error. Returns the recorded ones left over, and the expected ones not found.
 */
export function compareErrors(recorded, expected) {
  const missing = [...expected];
  const unexpected = recorded.filter(line => {
    const index = missing.findIndex(
      message => line.startsWith(message) && /^( \([^()]*:\d+\))?$/.test(line.slice(message.length)),
    );
    if (index >= 0) missing.splice(index, 1);
    return index < 0;
  });
  return {unexpected, missing};
}

/**
 * Starts recording; call it before the extension is installed, to include errors from its startup. `inFirefox` runs an
 * expression in Firefox's chrome scope. New errors are appended to `target` within about 100 ms; `flush` waits for all
 * that have already happened.
 */
export async function recordExtensionErrors({inFirefox, base, target}) {
  const processScript = `(${listenInProcess})(${JSON.stringify(base)});`;
  const processUrl = `data:application/javascript;charset=utf-8,${encodeURIComponent(processScript)}`;
  const parentScript = `(${collectInParent})(${JSON.stringify(processUrl)});`;
  // A sandbox of its own, because what a browser window's scope defines stops working when that window closes.
  await inFirefox(`{
    const sandbox = Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), {sandboxName: "context-tree-e2e"});
    sandbox.setTimeout = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs").setTimeout;
    ${ERRORS} = Cu.evalInSandbox(${JSON.stringify(parentScript)}, sandbox);
    null;
  }`);

  let read = 0;
  const pull = async (before = "") => {
    const from = read;
    const found = JSON.parse(await inFirefox(`(async () => { ${before} return ${ERRORS}.since(${from}); })()`));
    // Another pull can have read some of them in the meantime.
    for (const entry of found.slice(read - from)) target.push(format(entry, base));
    read = Math.max(read, from + found.length);
  };

  let stopped = false;
  const polling = (async () => {
    while (!stopped) {
      // Fails when the window it ran in closes; the next one runs in another window.
      await pull().catch(() => {});
      await new Promise(done => setTimeout(done, 100));
    }
  })();

  return {
    async flush() {
      for (let attempt = 1; ; attempt++) {
        try {
          return await pull(`await ${ERRORS}.sync();`);
        } catch (error) {
          // The window it ran in closed. Nothing is lost: another window reads the same list.
          if (attempt === 5 || !/no such frame|DiscardedBrowsingContext|no longer exist/i.test(error.message))
            throw error;
          await new Promise(done => setTimeout(done, 100));
        }
      }
    },
    async stop() {
      stopped = true;
      await polling;
    },
  };
}
