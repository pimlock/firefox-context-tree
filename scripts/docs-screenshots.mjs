#!/usr/bin/env node
/**
 * Captures macOS Firefox documentation screenshots into docs/src/assets/screenshots/.
 *
 * Uses a disposable Firefox Developer Edition / Nightly profile (never touches the user's
 * everyday profile or native host) and macOS screencapture on that process's window ID.
 *
 * Usage:
 *   node scripts/docs-screenshots.mjs                  # capture all docs screenshots
 *   node scripts/docs-screenshots.mjs --only NAME      # capture one shot by filename stem
 *   node scripts/docs-screenshots.mjs --list           # list registered screenshots
 */
import {execFileSync} from "node:child_process";
import {existsSync, mkdirSync, mkdtempSync, rmSync} from "node:fs";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {dirname, join, resolve} from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION_DIR = join(REPO_ROOT, "extension");
const EXTENSION_ID = "context-tree@pimlock.github.io";
const SIDEBAR_COMMAND_ID = "context-tree_pimlock_github_io-sidebar-action";
const OUT_DIR = join(REPO_ROOT, "docs/src/assets/screenshots");
const WIDTH = 1280;
const HEIGHT = 800;

const SHOTS = ["quickstart-named-context", "quickstart-contexts-switcher", "quickstart-vertical-tabs"];

const FIREFOX_CANDIDATES = [
  "/Applications/Firefox Developer Edition.app/Contents/MacOS/firefox",
  "/Applications/Firefox Nightly.app/Contents/MacOS/firefox",
  "/Applications/Firefox.app/Contents/MacOS/firefox",
];

const sleep = ms => new Promise(done => setTimeout(done, ms));

function parseArgs(argv) {
  let only = null;
  let list = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--list") list = true;
    else if (arg === "--only") only = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (only && !SHOTS.includes(only)) {
    throw new Error(`Unknown screenshot "${only}". Available: ${SHOTS.join(", ")}`);
  }
  return {only, list};
}

function findFirefox() {
  if (process.env.FIREFOX_BIN) return process.env.FIREFOX_BIN;
  const found = FIREFOX_CANDIDATES.find(path => existsSync(path));
  if (!found) {
    throw new Error(`No macOS Firefox found. Install Firefox Developer Edition or set FIREFOX_BIN.`);
  }
  return found;
}

function loadPuppeteer() {
  const require = createRequire(join(REPO_ROOT, "tests/e2e/package.json"));
  try {
    return require("puppeteer-core");
  } catch {
    throw new Error("Missing puppeteer-core. Run `npm --prefix tests/e2e ci` first.");
  }
}

function findWindowInfo(pid) {
  const swift = `
import CoreGraphics
let targetPid = Int32(${pid})
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
// CGWindowListCopyWindowInfo returns windows in front-to-back order; pick the frontmost normal window.
for w in list {
  guard let ownerPid = w[kCGWindowOwnerPID as String] as? Int32, ownerPid == targetPid,
        let layer = w[kCGWindowLayer as String] as? Int, layer == 0,
        let id = w[kCGWindowNumber as String] as? Int,
        let bounds = w[kCGWindowBounds as String] as? [String: Any],
        let x = bounds["X"] as? Double,
        let y = bounds["Y"] as? Double,
        let width = bounds["Width"] as? Double,
        let height = bounds["Height"] as? Double,
        width >= 800, height >= 500 else { continue }
  print("\\(id) \\(Int(x)) \\(Int(y)) \\(Int(width)) \\(Int(height))")
  break
}
`;
  const out = execFileSync("swift", ["-e", swift], {encoding: "utf8"}).trim();
  if (!out) throw new Error(`No on-screen macOS window found for Firefox PID ${pid}`);
  const [id, x, y, w, h] = out.split(/\s+/).map(Number);
  return {id, x, y, w, h};
}

function captureWindow(pid, outPath, {includePopups = false} = {}) {
  const win = findWindowInfo(pid);
  if (includePopups) {
    execFileSync("screencapture", ["-x", "-R", `${win.x},${win.y},${win.w},${win.h}`, outPath]);
  } else {
    execFileSync("screencapture", ["-x", "-o", "-l", String(win.id), outPath]);
  }
  // Normalize Retina 2x captures to exact 1280x800 PNGs.
  execFileSync("sips", ["--resampleHeightWidth", String(HEIGHT), String(WIDTH), outPath], {
    stdio: "ignore",
  });
}

function startDemoServer() {
  const iconSvg = color =>
    `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${color}"/></svg>`,
    )}`;

  const pages = {
    "/release-2.4": {
      title: "Release 2.4 — Checklist",
      icon: "#35a87d",
      eyebrow: "Milestone · v2.4.0",
      heading: "Release 2.4 checklist",
      body: `
        <p class="lead">Track final polish, documentation updates, and verification before publishing v2.4 to addons.mozilla.org.</p>
        <div class="card">
          <h2>Ready for review</h2>
          <ul>
            <li class="done">Keyboard-first command palette filtering &amp; Polish locale fixes</li>
            <li class="done">Preserve tab identity and titles across parked window restores</li>
            <li class="done">Tab group names and colors restored when reopening a context</li>
            <li class="todo">Refresh Getting Started docs with macOS screenshots</li>
            <li class="todo">Final smoke pass on Firefox 140+</li>
          </ul>
        </div>
        <div class="grid">
          <div class="stat"><span class="label">Open issues</span><span class="value">2</span></div>
          <div class="stat"><span class="label">Checks passing</span><span class="value">14 / 14</span></div>
          <div class="stat"><span class="label">Target Firefox</span><span class="value">140+</span></div>
        </div>
      `,
    },
    "/pr-284": {
      title: "PR #284: Sidebar polish",
      icon: "#6f42c1",
      eyebrow: "Pull Request · #284",
      heading: "fix(sidebar): tighten spacing and focus rings",
      body: `<p class="lead">Improves keyboard focus visibility and narrow-sidebar layout across dark and light themes.</p>`,
    },
    "/mdn-sidebar": {
      title: "sidebarAction — MDN Web Docs",
      icon: "#3b82f6",
      eyebrow: "MDN Web Docs · WebExtensions",
      heading: "sidebarAction",
      body: `<p class="lead">A sidebar is a pane displayed at the side of the browser window, next to the web page.</p>`,
    },
    "/mdn-manifest": {
      title: "Manifest V2 permissions — MDN",
      icon: "#3b82f6",
      eyebrow: "MDN Web Docs · Manifest",
      heading: "permissions",
      body: `<p class="lead">Use the permissions key to request special powers for your extension.</p>`,
    },
    "/canopy-palette": {
      title: "Canopy theme palette",
      icon: "#c3ee62",
      eyebrow: "Design System · Tokens",
      heading: "Canopy color tokens",
      body: `<p class="lead">Botanical editorial palette used across the sidebar, command palette, and documentation.</p>`,
    },
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const page = pages[url.pathname] ?? {
      title: url.searchParams.get("title") || "Page",
      icon: "#35a87d",
      eyebrow: "Demo page",
      heading: url.searchParams.get("title") || "Page",
      body: "",
    };
    res.writeHead(200, {"content-type": "text/html; charset=utf-8"});
    res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${page.title}</title>
  <link rel="icon" href="${iconSvg(page.icon)}" />
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background: #121715;
      color: #e4f0e8;
      font: 400 15px/1.6 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
      padding: 44px 52px;
    }
    .wrap { max-width: 720px; }
    .eyebrow {
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #6fd3a7;
      margin-bottom: 10px;
    }
    h1 {
      margin: 0 0 12px;
      font-size: 32px;
      line-height: 1.15;
      letter-spacing: -0.02em;
      color: #f3faf5;
    }
    .lead { margin: 0 0 28px; color: #a7bbb0; font-size: 16px; }
    .card {
      background: #18201d;
      border: 1px solid #28352f;
      border-radius: 12px;
      padding: 20px 24px;
      margin-bottom: 20px;
    }
    .card h2 { margin: 0 0 12px; font-size: 15px; color: #dce8e0; }
    ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 10px; }
    li { display: flex; align-items: center; gap: 10px; color: #d3e2d9; }
    li::before {
      content: "";
      width: 16px;
      height: 16px;
      border-radius: 4px;
      flex: none;
      border: 1.5px solid #4d6056;
    }
    li.done::before {
      background: #2b8a66;
      border-color: #35a87d;
    }
    li.done { color: #96ada0; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
    .stat {
      background: #18201d;
      border: 1px solid #28352f;
      border-radius: 10px;
      padding: 14px 16px;
    }
    .stat .label { display: block; font-size: 12px; color: #8ea398; margin-bottom: 4px; }
    .stat .value { font-size: 20px; font-weight: 600; color: #f3faf5; }
  </style>
</head>
<body>
  <main class="wrap">
    <div class="eyebrow">${page.eyebrow}</div>
    <h1>${page.heading}</h1>
    ${page.body}
  </main>
</body>
</html>`);
  });

  return new Promise(done => {
    server.listen(0, "127.0.0.1", () => {
      const {port} = server.address();
      done({
        server,
        url: path => `http://127.0.0.1:${port}${path}`,
      });
    });
  });
}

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

async function main() {
  const {only, list} = parseArgs(process.argv.slice(2));
  if (list) {
    for (const name of SHOTS) console.log(join("docs/src/assets/screenshots", `${name}.png`));
    return;
  }
  if (process.platform !== "darwin") {
    throw new Error("Documentation screenshots must be captured on macOS.");
  }

  const wanted = new Set(only ? [only] : SHOTS);
  const puppeteer = loadPuppeteer();
  const executablePath = findFirefox();
  const uuid = "11111111-2222-3333-4444-555555555555";
  const tempHome = mkdtempSync(join(tmpdir(), "ct-docs-shots-"));
  mkdirSync(join(tempHome, "Downloads"), {recursive: true});
  mkdirSync(OUT_DIR, {recursive: true});

  const demo = await startDemoServer();
  let browser;
  try {
    browser = await puppeteer.launch({
      browser: "firefox",
      executablePath,
      headless: false,
      defaultViewport: null,
      env: {
        ...process.env,
        CFFIXED_USER_HOME: tempHome,
        CONTEXT_TREE_SOCKET: join(tempHome, "api.sock"),
        MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1",
      },
      extraPrefsFirefox: {
        "extensions.webextensions.uuids": JSON.stringify({[EXTENSION_ID]: uuid}),
        "extensions.openPopupWithoutUserGesture.enabled": true,
        "browser.aboutwelcome.enabled": false,
        "browser.shell.checkDefaultBrowser": false,
        "browser.toolbars.bookmarks.visibility": "never",
        "datareporting.policy.dataSubmissionEnabled": false,
        "ui.systemUsesDarkTheme": 1,
        "sidebar.revamp": true,
        "sidebar.verticalTabs": false,
      },
    });

    await browser.installExtension(EXTENSION_DIR);
    await sleep(600);

    // Use a temporary extension page in its own background window to arrange the main window cleanly.
    const helper = await browser.newPage();
    await gotoExtensionPage(helper, `moz-extension://${uuid}/options.html`);

    const mainWinId = await helper.evaluate(
      async ({urls, width, height}) => {
        const call = (method, params = {}) => browser.runtime.sendMessage({v: 1, method, params});

        const mainWin = await browser.windows.create({
          url: urls.release,
          width,
          height,
          left: 80,
          top: 60,
          focused: true,
        });
        const [releaseTab] = await browser.tabs.query({windowId: mainWin.id});

        await browser.tabs.create({
          windowId: mainWin.id,
          url: urls.pr,
          openerTabId: releaseTab.id,
          active: false,
        });
        const mdnSidebar = await browser.tabs.create({
          windowId: mainWin.id,
          url: urls.mdnSidebar,
          openerTabId: releaseTab.id,
          active: false,
        });
        await browser.tabs.create({
          windowId: mainWin.id,
          url: urls.mdnManifest,
          openerTabId: mdnSidebar.id,
          active: false,
        });
        const canopyTab = await browser.tabs.create({
          windowId: mainWin.id,
          url: urls.canopy,
          active: false,
        });

        await new Promise(r => setTimeout(r, 400));

        // Name the main window and add a helpful note
        await call("context.bind", {windowId: mainWin.id, name: "Release 2.4"});
        await call("tab.note.set", {
          windowId: mainWin.id,
          tabId: canopyTab.id,
          note: "Check light-mode contrast before tagging",
        });

        // Tuck the helper window behind the main window so it never peeks out in region captures.
        const helperWin = await browser.windows.getCurrent();
        await browser.windows.update(helperWin.id, {width: 420, height: 320, left: 160, top: 140});

        // Seed two realistic parked contexts for the switcher screenshot
        const parkContext = async (name, tabUrls) => {
          const win = await browser.windows.create({url: tabUrls, focused: false});
          await new Promise(r => setTimeout(r, 400));
          await call("context.park", {windowId: win.id, name});
        };
        await parkContext("Apartment hunt", [
          `${urls.base}/demo?title=Saved+listings+%E2%80%94+Midtown`,
          `${urls.base}/demo?title=Transit+commute+map`,
          `${urls.base}/demo?title=Viewing+checklist`,
        ]);
        await parkContext("Q3 roadmap", [
          `${urls.base}/demo?title=Q3+goals+%26+milestones`,
          `${urls.base}/demo?title=Customer+interviews`,
          `${urls.base}/demo?title=AMO+launch+plan`,
          `${urls.base}/demo?title=Startup+benchmark+notes`,
        ]);

        await browser.tabs.update(releaseTab.id, {active: true});
        await browser.windows.update(mainWin.id, {focused: true, width, height, left: 80, top: 60});
        return mainWin.id;
      },
      {
        width: WIDTH,
        height: HEIGHT,
        urls: {
          base: demo.url(""),
          release: demo.url("/release-2.4"),
          pr: demo.url("/pr-284"),
          mdnSidebar: demo.url("/mdn-sidebar"),
          mdnManifest: demo.url("/mdn-manifest"),
          canopy: demo.url("/canopy-palette"),
        },
      },
    );

    const inMainWindow = async expression => {
      const {connection} = browser;
      const {result: tree} = await connection.send("browsingContext.getTree", {
        "moz:scope": "chrome",
        maxDepth: 0,
      });
      // Main window is the newest chrome window
      const targetContext = tree.contexts[tree.contexts.length - 1].context;
      const {result: reply} = await connection.send("script.evaluate", {
        expression,
        target: {context: targetContext},
        awaitPromise: true,
      });
      if (reply.type === "exception") {
        throw new Error(`Firefox chrome error: ${reply.exceptionDetails.text}`);
      }
      return reply.result.value;
    };

    await inMainWindow(`(async () => {
      // Remove the BiDi remote-control chrome stripes so the address bar looks like normal Firefox.
      document.documentElement.removeAttribute("remotecontrol");
      const rc = document.getElementById("remote-control-box");
      if (rc) rc.hidden = true;
      window.moveTo(80, 60);
      window.resizeTo(${WIDTH}, ${HEIGHT});
      await SidebarController.show("${SIDEBAR_COMMAND_ID}");
      window.focus();
    })()`);
    await sleep(900);

    const pid = browser.process().pid;

    if (wanted.has("quickstart-named-context")) {
      const out = join(OUT_DIR, "quickstart-named-context.png");
      captureWindow(pid, out);
      console.log("captured", out);
    }

    if (wanted.has("quickstart-contexts-switcher")) {
      // Open the real Contexts toolbar popup on the main window via browserAction.openPopup()
      await helper.evaluate(async windowId => {
        await browser.windows.update(windowId, {focused: true});
        await browser.browserAction.openPopup({windowId});
        for (let i = 0; i < 40; i++) {
          const [popup] = browser.extension.getViews({type: "popup"});
          const results = popup?.document?.querySelectorAll("#results [role=option]");
          if (results && results.length >= 3) break;
          await new Promise(r => setTimeout(r, 50));
        }
      }, mainWinId);
      await sleep(300);
      const out = join(OUT_DIR, "quickstart-contexts-switcher.png");
      captureWindow(pid, out, {includePopups: true});
      console.log("captured", out);
      // Dismiss popup
      await inMainWindow(`(() => {
        const panel = document.getElementById("customizationui-widget-panel");
        if (panel && panel.hidePopup) panel.hidePopup();
      })()`);
      await sleep(300);
    }

    if (wanted.has("quickstart-vertical-tabs")) {
      await inMainWindow(`(async () => {
        Services.prefs.setBoolPref("sidebar.verticalTabs", true);
        await new Promise(r => setTimeout(r, 350));
        if (SidebarController.updateUIState) {
          SidebarController.updateUIState({ expanded: false });
        }
        await SidebarController.show("${SIDEBAR_COMMAND_ID}");
        window.resizeTo(${WIDTH}, ${HEIGHT});
      })()`);
      await sleep(700);
      const out = join(OUT_DIR, "quickstart-vertical-tabs.png");
      captureWindow(pid, out);
      console.log("captured", out);
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    demo.server.close();
    try {
      rmSync(tempHome, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
    } catch {
      // macOS can attach a deny-delete ACL to tempHome/Library; ignore cleanup errors in /tmp.
    }
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
