import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {execFile, execFileSync} from "node:child_process";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import puppeteer from "puppeteer-core";
import {recordExtensionErrors} from "./extension-errors.mjs";
import {refuseOnMac} from "./guard.mjs";
import {paletteLoaded} from "./palette.mjs";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const EXTENSION_DIR = resolve(process.env.CT_EXTENSION_DIR ?? join(REPO_ROOT, "extension"));
export const EXTENSION_ID = "context-tree@pimlock.github.io";

const VM_COMMAND = "node tests/e2e/vm.mjs run SCENARIO";

const FIREFOX_CANDIDATES = [
  "/Applications/Firefox Developer Edition.app/Contents/MacOS/firefox",
  "/Applications/Firefox Nightly.app/Contents/MacOS/firefox",
  "/Applications/Firefox.app/Contents/MacOS/firefox",
  "/usr/bin/firefox",
  "/usr/local/bin/firefox",
];

export function findFirefox() {
  if (process.env.FIREFOX_BIN) return process.env.FIREFOX_BIN;
  const found = FIREFOX_CANDIDATES.find(path => existsSync(path));
  if (!found) {
    throw new Error(
      `No Firefox found. Install Firefox 140+ or set FIREFOX_BIN. Tried: ${FIREFOX_CANDIDATES.join(", ")}`,
    );
  }
  return found;
}

export function firefoxVersion(path = findFirefox()) {
  refuseOnMac(VM_COMMAND);
  return execFileSync(path, ["--version"], {encoding: "utf8"}).trim();
}

const sleep = ms => new Promise(done => setTimeout(done, ms));
/** How long Firefox gets to quit before it is killed. */
const QUIT_MS = 10000;

/**
 * Runs in the sidebar page once its tab is current, after `refocus` began to record when the list scrolls. Waits until the
 * list shows that tab as current and is at rest: it can scroll to the tab up to 0.5 s later, and for 0.6 s after that it
 * ignores a press, which a user can have meant for what was there before.
 */
async function listAtRest() {
  const pause = ms => new Promise(done => setTimeout(done, ms));
  const list = document.querySelector("main");
  const {id: windowId} = await browser.windows.getCurrent();
  const {result} = await browser.runtime.sendMessage({v: 1, method: "tree.get", params: {windowId}});
  const current = result?.find(tab => tab.active)?.id;
  // A folded branch or a search can leave out its row.
  for (let left = 30; left; left--) {
    if (document.querySelector(`#tree [data-tab-id="${current}"]`)?.ariaCurrent === "true") break;
    await pause(50);
  }
  if (list.scrollHeight <= list.clientHeight) return;
  await pause(600);
  while (performance.now() - window.listScrolledAt < 700) await pause(50);
}

// Firefox's BiDi never reports the load of a moz-extension:// navigation to Puppeteer, so goto() would
// hang until timeout. Start the navigation and wait for the document ourselves.
async function gotoExtensionPage(page, url) {
  page.goto(url, {timeout: 0}).catch(() => {});
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const ready = await page
      .evaluate(target => location.href === target && document.readyState === "complete", url)
      .catch(() => false);
    if (ready) return;
    await sleep(100);
  }
  throw new Error(`Timed out loading ${url}`);
}

// Puppeteer's page for a browsing context from Firefox's own list. Firefox can leave out the contextCreated event of a
// tab that opens straight on an extension page: such a tab starts in one browsing context and moves to another within
// milliseconds, and Firefox sends no event if that happens before its 10 ms poll sees the first one ready. Puppeteer
// then never lists the page, so report the context to it, as Puppeteer does for the tabs that exist when it connects.
async function pageOfContext(browser, info) {
  const find = async () => (await browser.pages()).find(page => page.mainFrame()._id === info.context);
  const listed = await find();
  if (listed) return listed;
  browser.connection.emit("browsingContext.contextCreated", info);
  return find();
}

// Firefox picks the extension locale from its UI language, and headless Firefox has only en-US. To render
// another locale, copy the extension and put that locale's messages in place of the default locale's.
function localizedExtension(locale) {
  const manifest = JSON.parse(readFileSync(join(EXTENSION_DIR, "manifest.json"), "utf8"));
  const source = join(EXTENSION_DIR, "_locales", locale, "messages.json");
  if (!existsSync(source)) throw new Error(`No messages for locale "${locale}" in ${EXTENSION_DIR}/_locales`);
  const copy = mkdtempSync(join(tmpdir(), `ct-ext-${locale}-`));
  cpSync(EXTENSION_DIR, copy, {recursive: true});
  cpSync(source, join(copy, "_locales", manifest.default_locale ?? "en", "messages.json"));
  return copy;
}

/** Serves `/<anything>?title=X` as a tiny page titled X, so tabs are real http pages that can be parked. */
async function startPageServer() {
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const title = url.searchParams.get("title") || decodeURIComponent(url.pathname.slice(1)) || "Page";
    const escaped = title.replace(/[&<>"]/g, char => `&#${char.charCodeAt(0)};`);
    // `redirect`, `replace` and `state` name an address that the page goes to: by the site's answer, by location.replace
    // and by history.replaceState.
    const {redirect, replace, state} = Object.fromEntries(url.searchParams);
    if (redirect) return response.writeHead(302, {location: redirect}).end();
    const go = replace
      ? `location.replace(${JSON.stringify(replace)})`
      : state
        ? `history.replaceState(null, "", ${JSON.stringify(state)})`
        : "";
    const script = go && `<script>${go.replaceAll("<", "\\u003c")}</script>`;
    // `slow=<ms>` answers late; until then Firefox does not report the page's address.
    setTimeout(
      () => {
        response.writeHead(200, {"content-type": "text/html; charset=utf-8"});
        response.end(`<!doctype html><title>${escaped}</title><h1>${escaped}</h1>${script}`);
      },
      Number(url.searchParams.get("slow")) || 0,
    );
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const {port} = server.address();
  return {
    server,
    pageUrl: (title, path = title.toLowerCase().replace(/\W+/g, "-")) =>
      `http://127.0.0.1:${port}/${path}?title=${encodeURIComponent(title)}`,
  };
}

/**
 * Registers this checkout's context-tree binary in a temporary home with its own socket. The extension
 * connects to the native host at startup, so without this every run would start the host installed for
 * the user, on the user's socket. Firefox finds the registration from CFFIXED_USER_HOME on macOS and from HOME on
 * Linux. CLI runs get the same HOME, so their client tokens stay in it too.
 */
function isolatedNativeHost() {
  const root = mkdtempSync(join(tmpdir(), "ct-host-"));
  const home = join(root, "home");
  const mac = process.platform === "darwin";
  const env = {[mac ? "CFFIXED_USER_HOME" : "HOME"]: home, CONTEXT_TREE_SOCKET: join(root, "api.sock")};
  const binary = join(REPO_ROOT, "native-rs/target/release/context-tree");
  if (!existsSync(binary)) throw new Error(`Build the bridge first: (cd native-rs && cargo build --release)`);
  const manifests = join(
    home,
    mac ? "Library/Application Support/Mozilla/NativeMessagingHosts" : ".mozilla/native-messaging-hosts",
  );
  const manifest = join(manifests, "context_tree.json");
  mkdirSync(manifests, {recursive: true});
  // If Firefox has to create Downloads, macOS adds a deny-delete ACL and the cleanup fails.
  mkdirSync(join(home, "Downloads"));
  writeFileSync(
    manifest,
    JSON.stringify({
      name: "context_tree",
      description: "Context Tree e2e host",
      path: binary,
      type: "stdio",
      allowed_extensions: [EXTENSION_ID],
    }),
  );
  return {
    root,
    env,
    manifest,
    run: (args, input) =>
      new Promise(done => {
        const child = execFile(binary, args, {env: {...process.env, ...env, HOME: home}}, (error, stdout, stderr) =>
          done({status: error ? (error.code ?? 1) : 0, stdout, stderr}),
        );
        // The command may exit before reading its input; the pipe's EPIPE would otherwise crash the whole run.
        child.stdin.on("error", error => {
          if (error.code !== "EPIPE") throw error;
        });
        child.stdin.end(input ?? "");
      }),
    // The host can still be exiting when Firefox closes.
    remove: () => rmSync(root, {recursive: true, force: true, maxRetries: 10, retryDelay: 100}),
  };
}

function extraPrefsFromEnv() {
  if (!process.env.CT_EXTRA_PREFS) return {};
  try {
    return JSON.parse(process.env.CT_EXTRA_PREFS);
  } catch (error) {
    throw new Error(`CT_EXTRA_PREFS must be a JSON object of Firefox prefs: ${error.message}`);
  }
}

/**
 * Quits Firefox as its menu does. Puppeteer's `browser.close()` sends WebDriver BiDi's browser.close instead, and Firefox
 * 163 then starts a process for every unloaded tab, about 15 a second. With hundreds of tabs that took all memory of the
 * test VM (#454).
 */
async function quit(browser, inFirefox) {
  const child = browser.process();
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise(done => child.once("exit", done));
  const kill = () => child.kill("SIGKILL");
  const late = setTimeout(kill, QUIT_MS);
  // The answer does not come when Firefox is gone first. Without an open window it can't be asked.
  inFirefox("Services.startup.quit(Ci.nsIAppStartup.eForceQuit); 1").catch(error => {
    if (/No Firefox window/.test(error.message)) kill();
  });
  await gone;
  clearTimeout(late);
}

export async function launch({
  headless = true,
  outDir,
  viewport = {width: 1200, height: 800},
  prefs = {},
  locale,
  // Another extension/ folder than EXTENSION_DIR, for the benchmark, which measures two in one run.
  extension = EXTENSION_DIR,
  // Off for timing runs: it checks Firefox for new errors ten times a second.
  recordErrors = true,
} = {}) {
  refuseOnMac(VM_COMMAND);
  const uuid = randomUUID();
  const executablePath = findFirefox();
  const host = isolatedNativeHost();
  const browser = await puppeteer.launch({
    browser: "firefox",
    executablePath,
    headless,
    defaultViewport: viewport,
    // Allows BiDi to navigate tabs to moz-extension:// pages.
    env: {...process.env, ...host.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1"},
    extraPrefsFirefox: {
      "extensions.webextensions.uuids": JSON.stringify({[EXTENSION_ID]: uuid}),
      "browser.shell.checkDefaultBrowser": false,
      "datareporting.policy.dataSubmissionEnabled": false,
      ...extraPrefsFromEnv(),
      ...prefs,
    },
  });
  // Runs an expression in Firefox's chrome scope, in the window that opened first, and returns its value.
  const inFirefox = async expression => {
    const {connection} = browser;
    const {result: tree} = await connection.send("browsingContext.getTree", {"moz:scope": "chrome", maxDepth: 0});
    if (!tree.contexts.length) {
      throw new Error("No Firefox window is open, so the harness can't reach Firefox. A scenario must keep one open.");
    }
    const {result: reply} = await connection.send("script.evaluate", {
      expression,
      target: {context: tree.contexts[0].context},
      awaitPromise: true,
    });
    if (reply.type === "exception") throw new Error(`In Firefox's chrome scope: ${reply.exceptionDetails.text}`);
    return reply.result.value;
  };
  const extensionDir = locale ? localizedExtension(locale) : extension;
  // Only the localized copy is ours to remove.
  const removeCopy = () => locale && rmSync(extensionDir, {recursive: true, force: true});
  const base = `moz-extension://${uuid}/`;
  const consoleErrors = [];
  const expectedErrors = [];
  const extensionErrors = recordErrors && (await recordExtensionErrors({inFirefox, base, target: consoleErrors}));
  try {
    await browser.installExtension(extensionDir);
  } catch (error) {
    await quit(browser, inFirefox);
    host.remove();
    removeCopy();
    throw error;
  }
  const pages = await startPageServer();
  let shotIndex = 0;
  if (outDir) mkdirSync(outDir, {recursive: true});

  const watch = (page, label) => {
    page.on("console", message => {
      if (message.type() === "error") consoleErrors.push(`[${label}] ${message.text()}`);
    });
    page.on("pageerror", error => consoleErrors.push(`[${label}] uncaught: ${error.message}`));
    return page;
  };

  const session = {
    browser,
    uuid,
    base,
    /**
     * `console.error`, uncaught errors and unhandled rejections: `[page] message (file:line)`, from the extension's own
     * pages and background script, and from the web pages openTab opened (without the place).
     */
    consoleErrors,

    /**
     * Names errors this scenario causes on purpose, each exactly as in consoleErrors but without the `(file:line)`.
     * The run fails on every error that is not expected, and on every expected one that did not happen.
     */
    expectErrors: (...messages) => expectedErrors.push(...messages),
    expectedErrors,

    /** Waits until consoleErrors has every error of the extension that has already happened. */
    async flushConsoleErrors() {
      if (extensionErrors) await extensionErrors.flush();
    },

    /** Runs a JavaScript expression in Firefox's chrome scope and returns its value (a string, number, boolean). */
    inFirefox,

    executablePath,
    extensionDir,
    outDir,
    url: path => base + path.replace(/^\//, ""),

    /** URL of a local http page titled `title`. Unlike data: URLs, these tabs can be parked and reopened. */
    pageUrl: pages.pageUrl,

    /** Private directory of this run's socket and credentials, for plan files. */
    bridgeDir: host.root,

    /** The native messaging manifest Firefox reads on every connection. Rewrite or remove it to replace the host. */
    hostManifest: host.manifest,

    /** Runs this checkout's context-tree CLI against this Firefox: `{status, stdout, stderr}`. */
    bridge: (...args) => host.run(args),

    /** Same, with `input` on stdin (for `apply -`). */
    bridgeWithInput: (input, ...args) => host.run(args, input),

    /** Opens a web page in a new tab of the current window. */
    async openTab(url) {
      const page = watch(await browser.newPage(), url);
      await page.goto(url, {waitUntil: "load"}).catch(() => {});
      return page;
    },

    /**
     * Opens an extension page (e.g. "sidebar.html", "contexts.html") in a new tab.
     * Pages that ask for the current window see the window this tab is in, so the page itself
     * shows up as one of that window's tabs.
     */
    async openExtensionPage(path, {width, height} = {}) {
      const page = await browser.newPage();
      if (width && height) await page.setViewport({width, height});
      await gotoExtensionPage(page, session.url(path));
      return page;
    },

    /**
     * Waits for an extension page that something else opened (a command, a link, `browser.tabs.create`) and returns
     * its Page. Use it instead of `browser.pages()`, which can miss such a page. `url` is the full URL, or a list of
     * accepted ones; `ready` runs in the page and must return true before the page counts as open. If several tabs
     * match, it returns the first ready one in Firefox's list, which need not be the newest.
     */
    async openedPage(url, {ready = () => true, timeout = 5000} = {}) {
      const urls = [url].flat();
      const deadline = Date.now() + timeout;
      let state = "Firefox has no such tab";
      do {
        const {result} = await browser.connection.send("browsingContext.getTree", {maxDepth: 0});
        for (const info of result.contexts.filter(context => urls.includes(context.url))) {
          const page = await pageOfContext(browser, info);
          try {
            const loaded = await page.evaluate(
              targets => targets.includes(location.href) && document.readyState === "complete",
              urls,
            );
            if (loaded && (await page.evaluate(ready))) return page;
            state = loaded ? "the page is open but not ready" : "the page is still loading";
          } catch (error) {
            state = `the page is open but: ${error.message}`;
          }
        }
        await sleep(100);
      } while (Date.now() < deadline);
      throw new Error(`Timed out waiting for ${urls.join(" or ")}: ${state}`);
    },

    paletteLoaded,

    /** Calls the extension's background API from an extension page (same as the UI does). */
    async call(page, method, params = {}) {
      const reply = await page.evaluate(
        (m, p) => browser.runtime.sendMessage({v: 1, method: m, params: p}),
        method,
        params,
      );
      if (!reply?.ok) throw new Error(`${method}: ${reply?.error ?? "no reply"}`);
      return reply.result;
    },

    /** Saves a PNG under outDir with a sortable numeric prefix and returns its path. */
    async shot(page, name, options = {}) {
      if (!outDir) throw new Error("shot() needs launch({outDir})");
      shotIndex += 1;
      const path = join(outDir, `${String(shotIndex).padStart(2, "0")}-${name}.png`);
      await page.screenshot({path, ...options});
      return path;
    },

    /** Text of the accessibility-relevant content, for asserting without screenshots. */
    async text(page, selector = "body") {
      return page.$eval(selector, element => element.innerText);
    },

    async settle(ms = 300) {
      await sleep(ms);
    },

    /** One-line description of the focused element, e.g. `button#save "Save"`. */
    async focused(page) {
      return page.evaluate(() => {
        const element = document.activeElement;
        if (!element || element === document.body) return "body";
        const id = element.id ? `#${element.id}` : "";
        const role = element.getAttribute("role") ? `[role=${element.getAttribute("role")}]` : "";
        const label = (element.getAttribute("aria-label") ?? element.textContent ?? element.value ?? "").trim();
        return `${element.tagName.toLowerCase()}${id}${role} "${label.slice(0, 40)}"`;
      });
    },

    /**
     * Presses Tab (or Shift+Tab) `times` times and returns the focused element after each press.
     * `keyboard.press("Shift+Tab")` does not work under BiDi, so Shift is held explicitly.
     */
    async tab(page, {shift = false, times = 1} = {}) {
      const trail = [];
      for (let i = 0; i < times; i += 1) {
        if (shift) await page.keyboard.down("Shift");
        await page.keyboard.press("Tab");
        if (shift) await page.keyboard.up("Shift");
        trail.push(await session.focused(page));
      }
      return trail;
    },

    /**
     * Waits for the question Firefox itself shows when the extension asks for a permission, in any window, and presses
     * "Allow" or "Deny" (`allow` true or false), or the Escape key (`"escape"`). Returns the question's text.
     */
    async answerFirefox(allow, {timeout = 5000} = {}) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const text = await inFirefox(`(async () => {
          for (const win of Services.wm.getEnumerator("navigator:browser")) {
            const panel = win.document.getElementById("notification-popup");
            const question = win.document.getElementById("addon-webext-permissions-notification");
            if (panel?.state !== "open" || !question) continue;
            const text = question.innerText || question.textContent;
            // Firefox ignores a press that comes right after the question appears.
            await new Promise(done => win.setTimeout(done, 1000));
            const answer = ${JSON.stringify(allow)};
            if (answer === "escape") panel.hidePopup();
            else (answer ? question.button : question.secondaryButton).click();
            return text.replace(/\\s+/g, " ").trim();
          }
          return "";
        })()`);
        if (text) return text;
        await sleep(100);
      }
      throw new Error("Firefox shows no permission question");
    },

    /** Opens the page's context menu on an element. There is no ContextMenu key, and Shift+F10 does nothing. */
    async contextMenu(page, selector) {
      const element = typeof selector === "string" ? await page.$(selector) : selector;
      await element.click({button: "right"});
    },

    /**
     * Makes this page's tab and window focused again. Needed after actions that focus another window
     * (moves, reopening contexts): without it, synthetic Enter stops activating buttons.
     */
    async refocus(page) {
      const sidebar = await page.evaluate(() => {
        if (!location.pathname.endsWith("/sidebar.html")) return false;
        const list = document.querySelector("main");
        window.listScroll?.abort();
        window.listScroll = new AbortController();
        window.listScrolledAt = -Infinity;
        const scrolled = () => {
          window.listScrolledAt = performance.now();
        };
        list.addEventListener("scroll", scrolled, {signal: window.listScroll.signal});
        return true;
      });
      await page.evaluate(async () => {
        const tab = await browser.tabs.getCurrent();
        await browser.windows.update(tab.windowId, {focused: true});
        await browser.tabs.update(tab.id, {active: true});
      });
      await sleep(200);
      if (sidebar) await page.evaluate(listAtRest);
    },

    /**
     * Switches this extension page's tab to "light" or "dark", for prefers-color-scheme and light-dark() alike.
     * BiDi's own media override refuses extension pages, so this sets the tab's override from Firefox's chrome scope.
     */
    async colorScheme(page, scheme) {
      const tabId = await page.evaluate(async () => (await browser.tabs.getCurrent()).id);
      await inFirefox(`{
        const {ExtensionParent} = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
        const tab = ExtensionParent.apiManager.global.tabTracker.getTab(${tabId});
        tab.linkedBrowser.browsingContext.prefersColorSchemeOverride = ${JSON.stringify(scheme)};
      }`);
      await page
        .waitForFunction(
          value => matchMedia(`(prefers-color-scheme: ${value})`).matches,
          {polling: 50, timeout: 5000},
          scheme,
        )
        .catch(cause => {
          throw new Error(`colorScheme: the page did not switch to "${scheme}"`, {cause});
        });
    },

    async close() {
      if (extensionErrors) await extensionErrors.stop();
      await quit(browser, inFirefox);
      pages.server.close();
      host.remove();
      removeCopy();
    },
  };
  return session;
}
