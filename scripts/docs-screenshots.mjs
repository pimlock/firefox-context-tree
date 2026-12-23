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
  const wikiIconSvg = `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#f1f5f9"/><text x="8" y="12.2" text-anchor="middle" font-family="Georgia,serif" font-size="11" font-weight="700" fill="#111827">W</text></svg>`,
  )}`;
  const parkIconSvg = `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#1f6f4a"/><path d="M8 2.5 L12.5 9.5 H9.8 L11.8 13 H4.2 L6.2 9.5 H3.5 Z" fill="#dcfce7"/></svg>`,
  )}`;

  const pages = {
    "/wiki/Coast_redwood": {
      title: "Coast redwood — Wikipedia",
      icon: wikiIconSvg,
      heading: "Coast redwood",
      subtitle: "From Wikipedia, the free encyclopedia",
      body: `
        <div class="wiki-layout">
          <div class="wiki-main">
            <p><strong><em>Sequoia sempervirens</em></strong> is the sole living species of the genus <em>Sequoia</em> in the cypress family Cupressaceae. Common names include <strong>coast redwood</strong>, <strong>coastal redwood</strong>, and <strong>California redwood</strong>.</p>
            <p>It is an evergreen, long-lived, monoecious tree living 1,200–2,200 years or more. This species includes the tallest living trees on Earth, reaching up to 115.9&nbsp;m (380.3&nbsp;ft) in height and up to 8.9&nbsp;m (29&nbsp;ft) in diameter at breast height.</p>
            <h2>Distribution and habitat</h2>
            <p>Coast redwoods occupy a narrow strip of land approximately 750&nbsp;km (470&nbsp;mi) in length and 8–75&nbsp;km (5–47&nbsp;mi) in width along the Pacific coast of North America, where coastal fog supplies much of their summer moisture.</p>
            <h2>Ecology</h2>
            <p>Their thick, tannin-rich bark resists fire and insects. Fallen trunks act as nurse logs for ferns, huckleberries, and new saplings across the shaded forest floor.</p>
          </div>
          <aside class="infobox">
            <div class="infobox-title">Coast redwood</div>
            <div class="infobox-art" aria-hidden="true">
              <svg viewBox="0 0 180 110" width="180" height="110" xmlns="http://www.w3.org/2000/svg">
                <defs>
                  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="#17332b"/>
                    <stop offset="100%" stop-color="#0e1e1a"/>
                  </linearGradient>
                </defs>
                <rect width="180" height="110" rx="6" fill="url(#sky)"/>
                <polygon points="52,18 76,68 62,68 82,96 22,96 42,68 28,68" fill="#2d7a59"/>
                <polygon points="108,8 138,64 122,64 146,96 70,96 94,64 78,64" fill="#35a87d"/>
                <polygon points="148,34 166,74 156,74 170,96 126,96 140,74 130,74" fill="#246348"/>
                <rect x="103" y="92" width="10" height="18" fill="#5b3e2b"/>
              </svg>
            </div>
            <dl>
              <dt>Scientific name</dt><dd><em>Sequoia sempervirens</em></dd>
              <dt>Family</dt><dd>Cupressaceae</dd>
              <dt>Max height</dt><dd>115.9 m (380.3 ft)</dd>
              <dt>Lifespan</dt><dd>1,200–2,200+ years</dd>
              <dt>Status</dt><dd><span class="badge">Endangered</span></dd>
            </dl>
          </aside>
        </div>
      `,
    },
    "/wiki/General_Sherman_(tree)": {
      title: "General Sherman (tree) — Wikipedia",
      icon: wikiIconSvg,
      heading: "General Sherman (tree)",
      subtitle: "From Wikipedia, the free encyclopedia",
      body: `<p><strong>General Sherman</strong> is a giant sequoia tree located in the Giant Forest of Sequoia National Park in California. By volume, it is the largest known living single-stem tree on Earth.</p>`,
    },
    "/wiki/Hyperion_(tree)": {
      title: "Hyperion (tree) — Wikipedia",
      icon: wikiIconSvg,
      heading: "Hyperion (tree)",
      subtitle: "From Wikipedia, the free encyclopedia",
      body: `<p><strong>Hyperion</strong> is a coast redwood in California that was measured at 115.92&nbsp;m (380.3&nbsp;ft), making it the world's tallest known living tree.</p>`,
    },
    "/wiki/Redwood_National_and_State_Parks": {
      title: "Redwood National and State Parks",
      icon: parkIconSvg,
      heading: "Redwood National and State Parks",
      subtitle: "National Park Service · California",
      body: `<p>A complex of one national park and three state parks protecting 45% of all remaining coast redwood old-growth forests.</p>`,
    },
    "/wiki/Bonsai": {
      title: "Bonsai — Wikipedia",
      icon: wikiIconSvg,
      heading: "Bonsai",
      subtitle: "From Wikipedia, the free encyclopedia",
      body: `<p><strong>Bonsai</strong> is the Japanese and East Asian art of growing and training miniature trees in containers, developing the scale and character of mature trees in nature.</p>`,
    },
    "/wiki/Japanese_black_pine": {
      title: "Japanese black pine — Wikipedia",
      icon: wikiIconSvg,
      heading: "Japanese black pine",
      subtitle: "From Wikipedia, the free encyclopedia",
      body: `<p><strong><em>Pinus thunbergii</em></strong>, also called Japanese black pine, is a coastal pine native to Japan and South Korea and a classic species for bonsai cultivation.</p>`,
    },
    "/wiki/Bristlecone_pine": {
      title: "Bristlecone pine — Wikipedia",
      icon: wikiIconSvg,
      heading: "Bristlecone pine",
      subtitle: "From Wikipedia, the free encyclopedia",
      body: `<p><strong>Bristlecone pines</strong> are three species of pine trees native to the western United States. The Great Basin bristlecone pine includes the oldest known non-clonal living organisms on Earth.</p>`,
    },
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const page = pages[url.pathname] ?? {
      title: url.searchParams.get("title") || "Wikipedia",
      icon: wikiIconSvg,
      heading: url.searchParams.get("title") || "Article",
      subtitle: "From Wikipedia, the free encyclopedia",
      body: "",
    };
    res.writeHead(200, {"content-type": "text/html; charset=utf-8"});
    res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${page.title}</title>
  <link rel="icon" href="${page.icon}" />
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background: #101418;
      color: #e2e8f0;
      font: 400 14.5px/1.65 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
      padding: 28px 42px;
    }
    .wiki-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding-bottom: 14px;
      margin-bottom: 22px;
      border-bottom: 1px solid #26303b;
      font-size: 13px;
      color: #94a3b8;
    }
    .wiki-brand { font-family: Georgia, "Times New Roman", serif; font-size: 17px; color: #f1f5f9; letter-spacing: 0.04em; }
    .wiki-search {
      width: 240px;
      padding: 5px 10px;
      border-radius: 6px;
      border: 1px solid #2c3845;
      background: #161c23;
      color: #64748b;
      font-size: 12.5px;
    }
    h1 {
      margin: 0;
      padding-bottom: 6px;
      border-bottom: 1px solid #26303b;
      font-family: Georgia, "Times New Roman", serif;
      font-weight: 400;
      font-size: 30px;
      line-height: 1.2;
      color: #f8fafc;
    }
    .subtitle { margin: 6px 0 18px; font-size: 12.5px; color: #8b9bb0; }
    .wiki-layout { display: grid; grid-template-columns: minmax(0, 1fr) 224px; gap: 28px; align-items: start; }
    .wiki-main p { margin: 0 0 14px; color: #cbd5e1; }
    .wiki-main h2 {
      margin: 22px 0 10px;
      padding-bottom: 4px;
      border-bottom: 1px solid #26303b;
      font-family: Georgia, "Times New Roman", serif;
      font-weight: 400;
      font-size: 20px;
      color: #f1f5f9;
    }
    .infobox {
      background: #161c23;
      border: 1px solid #283340;
      border-radius: 8px;
      padding: 12px;
      font-size: 12.5px;
    }
    .infobox-title {
      text-align: center;
      font-weight: 700;
      font-size: 14px;
      padding: 5px 8px;
      margin-bottom: 10px;
      border-radius: 5px;
      background: #1d3a2f;
      color: #d8f5e6;
    }
    .infobox-art { display: flex; justify-content: center; margin-bottom: 10px; }
    .infobox dl { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: 6px 10px; }
    .infobox dt { color: #8b9bb0; font-weight: 600; }
    .infobox dd { margin: 0; color: #e2e8f0; }
    .badge {
      display: inline-block;
      padding: 1px 7px;
      border-radius: 999px;
      background: #422b18;
      color: #fbbf24;
      font-size: 11px;
      font-weight: 600;
    }
  </style>
</head>
<body>
  <header class="wiki-top">
    <span class="wiki-brand">WIKIPEDIA</span>
    <span class="wiki-search">Search Wikipedia</span>
  </header>
  <main>
    <h1>${page.heading}</h1>
    <div class="subtitle">${page.subtitle}</div>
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
        "browser.tabs.hoverPreview.enabled": false,
        "browser.tabs.hoverPreview.showThumbnails": false,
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
          url: urls.redwood,
          width,
          height,
          left: 80,
          top: 60,
          focused: true,
        });
        const [redwoodTab] = await browser.tabs.query({windowId: mainWin.id});

        await browser.tabs.create({
          windowId: mainWin.id,
          url: urls.sherman,
          openerTabId: redwoodTab.id,
          active: false,
        });
        const hyperionTab = await browser.tabs.create({
          windowId: mainWin.id,
          url: urls.hyperion,
          openerTabId: redwoodTab.id,
          active: false,
        });
        await browser.tabs.create({
          windowId: mainWin.id,
          url: urls.parks,
          openerTabId: hyperionTab.id,
          active: false,
        });
        const bonsaiTab = await browser.tabs.create({
          windowId: mainWin.id,
          url: urls.bonsai,
          active: false,
        });
        const blackPineTab = await browser.tabs.create({
          windowId: mainWin.id,
          url: urls.blackPine,
          openerTabId: bonsaiTab.id,
          active: false,
        });
        const bristleconeTab = await browser.tabs.create({
          windowId: mainWin.id,
          url: urls.bristlecone,
          active: false,
        });

        await new Promise(r => setTimeout(r, 400));

        // Put the two bonsai tabs into a real Firefox tab group in the main window
        const groupId = await browser.tabs.group({
          tabIds: [bonsaiTab.id, blackPineTab.id],
          createProperties: {windowId: mainWin.id},
        });
        await browser.tabGroups.update(groupId, {title: "Bonsai", color: "green"});

        // Name the main window and add a helpful note
        await call("context.bind", {windowId: mainWin.id, name: "Ancient trees"});
        await call("tab.note.set", {
          windowId: mainWin.id,
          tabId: bristleconeTab.id,
          note: "Compare growth rings with Methuselah",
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
        await parkContext("Autumn hike", [
          `${urls.base}/demo?title=Muir+Woods+trail+map`,
          `${urls.base}/demo?title=Pacific+Northwest+mosses+%E2%80%94+Wikipedia`,
          `${urls.base}/demo?title=Packing+checklist`,
        ]);
        await parkContext("Botanical gardens", [
          `${urls.base}/demo?title=Kew+Gardens+%E2%80%94+Wikipedia`,
          `${urls.base}/demo?title=Arboretum+%E2%80%94+Wikipedia`,
          `${urls.base}/demo?title=Ginkgo+biloba+%E2%80%94+Wikipedia`,
          `${urls.base}/demo?title=Japanese+maple+%E2%80%94+Wikipedia`,
        ]);

        await browser.tabs.update(redwoodTab.id, {active: true});
        await browser.windows.update(mainWin.id, {focused: true, width, height, left: 80, top: 60});
        return mainWin.id;
      },
      {
        width: WIDTH,
        height: HEIGHT,
        urls: {
          base: demo.url(""),
          redwood: demo.url("/wiki/Coast_redwood"),
          sherman: demo.url("/wiki/General_Sherman_(tree)"),
          hyperion: demo.url("/wiki/Hyperion_(tree)"),
          parks: demo.url("/wiki/Redwood_National_and_State_Parks"),
          bonsai: demo.url("/wiki/Bonsai"),
          blackPine: demo.url("/wiki/Japanese_black_pine"),
          bristlecone: demo.url("/wiki/Bristlecone_pine"),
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
