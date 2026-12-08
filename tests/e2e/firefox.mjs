import {existsSync, mkdirSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {execFileSync} from "node:child_process";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import puppeteer from "puppeteer-core";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const EXTENSION_DIR = resolve(process.env.CT_EXTENSION_DIR ?? join(REPO_ROOT, "extension"));
export const EXTENSION_ID = "context-tree@pimlock.github.io";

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
    throw new Error(`No Firefox found. Install Firefox 140+ or set FIREFOX_BIN. Tried: ${FIREFOX_CANDIDATES.join(", ")}`);
  }
  return found;
}

export function firefoxVersion(path = findFirefox()) {
  return execFileSync(path, ["--version"], {encoding: "utf8"}).trim();
}

const sleep = ms => new Promise(done => setTimeout(done, ms));

// Firefox's BiDi never reports the load of a moz-extension:// navigation to Puppeteer, so goto() would
// hang until timeout. Start the navigation and wait for the document ourselves.
async function gotoExtensionPage(page, url) {
  page.goto(url, {timeout: 0}).catch(() => {});
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(
      target => location.href === target && document.readyState === "complete",
      url,
    ).catch(() => false);
    if (ready) return;
    await sleep(100);
  }
  throw new Error(`Timed out loading ${url}`);
}

export async function launch({headless = true, outDir, viewport = {width: 1200, height: 800}} = {}) {
  const uuid = randomUUID();
  const executablePath = findFirefox();
  const browser = await puppeteer.launch({
    browser: "firefox",
    executablePath,
    headless,
    defaultViewport: viewport,
    // Allows BiDi to navigate tabs to moz-extension:// pages.
    env: {...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1"},
    extraPrefsFirefox: {
      "extensions.webextensions.uuids": JSON.stringify({[EXTENSION_ID]: uuid}),
      "browser.shell.checkDefaultBrowser": false,
      "datareporting.policy.dataSubmissionEnabled": false,
    },
  });
  await browser.installExtension(EXTENSION_DIR);
  const base = `moz-extension://${uuid}/`;
  const consoleErrors = [];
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
    consoleErrors,
    executablePath,
    url: path => base + path.replace(/^\//, ""),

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
      const page = watch(await browser.newPage(), path);
      if (width && height) await page.setViewport({width, height});
      await gotoExtensionPage(page, session.url(path));
      return page;
    },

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

    async close() {
      await browser.close().catch(() => {});
    },
  };
  return session;
}
