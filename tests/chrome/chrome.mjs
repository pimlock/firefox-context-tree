// Drives the Chrome build in a real, headed Chromium (under Xvfb in tests/chrome/image) over CDP. Mirrors the ctx
// of tests/e2e/firefox.mjs where Chrome allows, and adds what Firefox's harness cannot reach: the real side panel,
// real presses of manifest shortcuts, and screenshots of the whole screen.
import assert from "node:assert/strict";
import {execFile, execFileSync, spawnSync} from "node:child_process";
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import puppeteer from "puppeteer-core";
import {refuseOnMac} from "../e2e/guard.mjs";
import {paletteLoaded} from "../e2e/palette.mjs";

export const EXTENSION_ID = "dlnnjcldaipfcbliieliajbkgbbkhfpb";
const BINARY = resolve(import.meta.dirname, "../../native-rs/target/release/context-tree");
const sleep = ms => new Promise(done => setTimeout(done, ms));

async function startPageServer() {
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const title = url.searchParams.get("title") || decodeURIComponent(url.pathname.slice(1)) || "Page";
    const escaped = title.replace(/[&<>"]/g, char => `&#${char.charCodeAt(0)};`);
    const link = url.searchParams.get("link");
    const anchor = link ? `<a id="child" href="${link.replace(/"/g, "&quot;")}" target="_blank">open child</a>` : "";
    response.writeHead(200, {"content-type": "text/html; charset=utf-8"});
    response.end(`<!doctype html><title>${escaped}</title><h1>${escaped}</h1>${anchor}`);
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const {port} = server.address();
  return {
    server,
    pageUrl: (title, path = title.toLowerCase().replace(/\W+/g, "-"), extra = {}) => {
      const query = new URLSearchParams({title, ...extra});
      return `http://127.0.0.1:${port}/${path}?${query}`;
    },
  };
}

// Chromium reads the user's native messaging hosts from <user data dir>/NativeMessagingHosts on Linux.
function nativeHost(userDataDir, root) {
  const home = join(root, "home");
  mkdirSync(home, {recursive: true});
  const env = {HOME: home, CONTEXT_TREE_SOCKET: join(root, "api.sock")};
  const manifests = join(userDataDir, "NativeMessagingHosts");
  mkdirSync(manifests, {recursive: true});
  writeFileSync(
    join(manifests, "context_tree.json"),
    JSON.stringify({
      name: "context_tree",
      description: "Context Tree e2e host",
      path: BINARY,
      type: "stdio",
      allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
    }),
  );
  return {
    env,
    manifest: join(manifests, "context_tree.json"),
    run: (args, input) =>
      new Promise(done => {
        const child = execFile(BINARY, args, {env: {...process.env, ...env}}, (error, stdout, stderr) =>
          done({status: error ? (error.code ?? 1) : 0, stdout, stderr}),
        );
        // The command may exit before reading its input; the pipe's EPIPE would otherwise crash the whole run.
        child.stdin.on("error", error => {
          if (error.code !== "EPIPE") throw error;
        });
        child.stdin.end(input ?? "");
      }),
  };
}

// attachWorker: false leaves the service worker alone, as DevTools attached to it stops Chrome from stopping and
// restarting it normally; its console errors are then not collected.
// keepWelcome: true leaves the Getting started page open, which a fresh install opens; ctx.welcome is that page.
export async function launch({extensionDir, outDir, viewport = null, attachWorker = true, keepWelcome = false} = {}) {
  refuseOnMac("node tests/e2e/vm.mjs run --browser chrome SCENARIO");
  const root = mkdtempSync(join(tmpdir(), "ct-chrome-"));
  // Chromium's default place in the temporary home, so `context-tree setup --browser chromium` registers with it.
  const userDataDir = join(root, "home", ".config", "chromium");
  mkdirSync(userDataDir, {recursive: true});
  const host = nativeHost(userDataDir, root);
  const start = () =>
    puppeteer.launch({
      executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
      headless: false,
      pipe: true,
      enableExtensions: [extensionDir],
      userDataDir,
      defaultViewport: viewport,
      ...(!attachWorker && {targetFilter: target => target.type() !== "service_worker"}),
      env: {...process.env, ...host.env},
      args: [
        "--no-sandbox",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-dev-shm-usage",
        "--window-position=0,0",
        "--window-size=1280,860",
      ],
    });
  let browser = await start();
  const pages = await startPageServer();
  const base = `chrome-extension://${EXTENSION_ID}/`;
  const consoleErrors = [];
  const steps = [];
  let shotIndex = 0;
  mkdirSync(outDir, {recursive: true});

  const watch = (page, label) => {
    page.on("console", message => {
      if (message.type() === "error") consoleErrors.push(`[${label}] ${message.text()}`);
    });
    page.on("pageerror", error => consoleErrors.push(`[${label}] uncaught: ${error.message}`));
    return page;
  };

  let worker = null;
  if (attachWorker) {
    const workerTarget = await browser.waitForTarget(
      target => target.type() === "service_worker" && target.url().startsWith(base),
      {timeout: 15000},
    );
    worker = await workerTarget.worker();
    worker.on("console", message => {
      if (message.type() === "error") consoleErrors.push(`[service worker] ${message.text()}`);
    });
    worker.on("error", error => consoleErrors.push(`[service worker] uncaught: ${error.message}`));
  }

  const findPage = async (predicate, timeout = 10000) => {
    const target = await browser.waitForTarget(target => predicate(target.url()), {timeout});
    const page = await target.asPage();
    return watch(page, target.url().replace(base, ""));
  };

  const welcome = await findPage(url => url === `${base}options.html#welcome`);
  // Closed while it loads, it can leave every later page of the extension without its messages.
  await welcome.waitForSelector("#welcome-steps details[open]");
  if (!keepWelcome) await welcome.close();

  const session = {
    browser,
    worker,
    welcome: keepWelcome ? welcome : null,
    base,
    assert,
    consoleErrors,
    steps,
    outDir,
    url: path => base + path.replace(/^\//, ""),
    pageUrl: pages.pageUrl,
    hostManifest: host.manifest,
    hostEnv: host.env,
    bridge: (...args) => host.run(args),
    bridgeWithInput: (input, ...args) => host.run(args, input),
    log(step, data) {
      steps.push({step, data});
      console.log(`  · ${step}${data === undefined ? "" : `: ${JSON.stringify(data)}`}`);
    },

    async openTab(url) {
      const page = watch(await browser.newPage(), url);
      await page.goto(url, {waitUntil: "load"}).catch(() => {});
      return page;
    },

    async openExtensionPage(path, {width, height} = {}) {
      const page = watch(await browser.newPage(), path);
      if (width && height) await page.setViewport({width, height});
      await page.goto(session.url(path), {waitUntil: "load"});
      return page;
    },

    findPage,

    paletteLoaded,

    async call(page, method, params = {}) {
      const reply = await page.evaluate(
        (m, p) => browser.runtime.sendMessage({v: 1, method: m, params: p}),
        method,
        params,
      );
      if (!reply?.ok) throw new Error(`${method}: ${reply?.error ?? "no reply"}`);
      return reply.result;
    },

    async shot(page, name) {
      shotIndex += 1;
      const path = join(outDir, `${String(shotIndex).padStart(2, "0")}-${name}.png`);
      await page.screenshot({path});
      return path;
    },

    /** The whole X screen, with Chromium's own UI: the toolbar, the side panel, popups. */
    screen(name) {
      shotIndex += 1;
      const path = join(outDir, `${String(shotIndex).padStart(2, "0")}-${name}.png`);
      execFileSync("maim", [path]);
      return path;
    },

    /** Presses keys on the focused Chromium window, as a person would (X11 key names, e.g. ctrl+shift+comma). */
    xkey(keys) {
      // Searching finds any of the browser's windows, so it is only for when none of them has focus.
      const focused = spawnSync("xdotool", ["getactivewindow", "getwindowname"], {encoding: "utf8"}).stdout;
      if (!/ Chromium$/.test(focused.trim())) {
        execFileSync("xdotool", ["search", "--onlyvisible", "--class", "chromium", "windowactivate", "--sync"]);
      }
      execFileSync("xdotool", ["key", "--clearmodifiers", keys]);
    },

    async text(page, selector = "body") {
      return page.$eval(selector, element => element.innerText);
    },

    async settle(ms = 300) {
      await sleep(ms);
    },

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

    async contextMenu(page, selector) {
      const element = typeof selector === "string" ? await page.$(selector) : selector;
      await element.click({button: "right"});
    },

    async colorScheme(page, scheme) {
      await page.emulateMediaFeatures([{name: "prefers-color-scheme", value: scheme}]);
      await page.waitForFunction(value => matchMedia(`(prefers-color-scheme: ${value})`).matches, {}, scheme);
    },

    /** Firefox asks the user before a tool is paired; Chrome has no such question. */
    async answerFirefox() {
      return "";
    },

    /** Stops the extension's service worker, as Chrome does after 30 s idle; the next event starts it again. */
    async stopServiceWorker(page) {
      const cdp = await page.createCDPSession();
      await cdp.send("ServiceWorker.enable");
      await cdp.send("ServiceWorker.stopAllWorkers");
      await cdp.detach();
    },

    /**
     * Quits Chromium, starts it again with the same profile and opens an extension page. Only for a scenario with
     * attachWorker: false.
     */
    async restart(path) {
      await browser.close();
      browser = await start();
      session.browser = browser;
      const page = watch(await browser.newPage(), path);
      // Until Chromium has loaded the extension, it blocks its pages. A second tab would end up among the closed ones.
      for (let attempt = 1; ; attempt += 1) {
        try {
          await page.goto(session.url(path), {waitUntil: "load"});
          return page;
        } catch (error) {
          if (attempt === 50 || !error.message.includes("ERR_BLOCKED_BY_CLIENT")) throw error;
          await sleep(100);
        }
      }
    },

    async refocus(page) {
      await page.evaluate(async () => {
        const tab = await browser.tabs.getCurrent();
        await browser.windows.update(tab.windowId, {focused: true});
        await browser.tabs.update(tab.id, {active: true});
      });
      await page.bringToFront();
      await sleep(200);
    },

    async close() {
      await browser.close().catch(() => {});
      pages.server.close();
      rmSync(root, {recursive: true, force: true, maxRetries: 10, retryDelay: 100});
    },
  };
  return session;
}
