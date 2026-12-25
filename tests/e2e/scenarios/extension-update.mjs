// Firefox updates the extension while it runs, from a local update server (#421). With a group page open the update waits:
// the page stays, and a restart of Firefox installs the new version and brings the page back. With no page of the
// extension open, the next update is installed at once. It uses a Firefox of its own, with an installed package and a
// profile that outlives the restart, as the harness has a temporary add-on, which is never updated.
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import puppeteer from "puppeteer-core";

const ID = "context-tree@pimlock.github.io";
const J = JSON.stringify;
const ADDONS = `ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs").AddonManager`;

export default async function extensionUpdate(ctx) {
  const {assert, log} = ctx;
  const folder = mkdtempSync(join(tmpdir(), "ct-update-"));
  let offered;
  const server = createServer((request, response) => {
    if (request.url === "/new.xpi") return response.end(readFileSync(join(folder, `${offered}.xpi`)));
    const link = `http://127.0.0.1:${server.address().port}/new.xpi`;
    return response.end(J({addons: {[ID]: {updates: [{version: offered, update_link: link}]}}}));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));

  // The extension with this version, zipped by Firefox: the harness has nothing else for it.
  const pack = version =>
    ctx.inFirefox(`(async () => {
      const {FileUtils} = ChromeUtils.importESModule("resource://gre/modules/FileUtils.sys.mjs");
      const writer = Cc["@mozilla.org/zipwriter;1"].createInstance(Ci.nsIZipWriter);
      writer.open(new FileUtils.File(${J(join(folder, `${version}.xpi`))}), 0x02 | 0x08 | 0x20);
      const add = async (folder, prefix) => {
        for (const path of await IOUtils.getChildren(folder)) {
          const name = prefix + PathUtils.filename(path);
          if ((await IOUtils.stat(path)).type === "directory") await add(path, name + "/");
          else writer.addEntryFile(name, 0, new FileUtils.File(name === "manifest.json" ? manifest : path), false);
        }
      };
      const manifest = ${J(join(folder, `${version}.json`))};
      await add(${J(ctx.extensionDir)}, "");
      writer.close();
      return 1;
    })()`);
  const manifest = JSON.parse(readFileSync(join(ctx.extensionDir, "manifest.json"), "utf8"));
  const gecko = manifest.browser_specific_settings.gecko;
  gecko.update_url = `http://127.0.0.1:${server.address().port}/updates.json`;
  for (const version of ["1.0.0", "1.1.0", "1.2.0"]) {
    writeFileSync(join(folder, `${version}.json`), J({...manifest, version}));
    await pack(version);
  }

  const profile = join(folder, "profile");
  mkdirSync(join(profile, "extensions"), {recursive: true});
  writeFileSync(join(profile, "extensions", `${ID}.xpi`), readFileSync(join(folder, "1.0.0.xpi")));
  let firefox;
  const start = async () => {
    firefox = await puppeteer.launch({
      browser: "firefox",
      executablePath: ctx.executablePath,
      headless: true,
      userDataDir: profile,
      env: {...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1"},
      extraPrefsFirefox: {
        "extensions.webextensions.uuids": J({[ID]: ctx.uuid}),
        "xpinstall.signatures.required": false,
        "extensions.checkUpdateSecurity": false,
        "extensions.autoDisableScopes": 0,
        "extensions.startupScanScopes": 15,
        // Restores the last session.
        "browser.startup.page": 3,
        "browser.warnOnQuit": false,
      },
    });
  };
  // Runs in the chrome scope of that Firefox.
  const inIt = async expression => {
    const {connection} = firefox;
    const {result: tree} = await connection.send("browsingContext.getTree", {"moz:scope": "chrome", maxDepth: 0});
    const target = {context: tree.contexts[0].context};
    const {result: reply} = await connection.send("script.evaluate", {expression, target, awaitPromise: true});
    if (reply.type === "exception") throw new Error(`In Firefox's chrome scope: ${reply.exceptionDetails.text}`);
    return reply.result.value;
  };
  const quit = async () => {
    const child = firefox.process();
    const gone = new Promise(done => child.once("exit", done));
    void inIt("Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit); 1").catch(() => {});
    await gone;
  };
  const running = () =>
    inIt(`(() => {
      const extension = WebExtensionPolicy.getByID(${J(ID)})?.extension;
      return extension?.backgroundState === "running" ? extension.version : "none";
    })()`);
  const until = async (what, done, expected) => {
    let actual;
    for (let i = 0; i < 150; i++) {
      actual = await done().catch(error => error.message);
      if (actual === expected) return;
      await sleep(100);
    }
    assert.equal(actual, expected, what);
  };
  const urls = async () =>
    JSON.parse(await inIt("JSON.stringify(gBrowser.tabs.map(tab => tab.linkedBrowser.currentURI.spec))"));
  const openTab = url => inIt(`gBrowser.addTrustedTab(${J(url)}); 1`);
  // What Firefox does with an update it finds in the background: "postponed" or "installed".
  const update = async version => {
    offered = version;
    return inIt(`(async () => {
      const addon = await ${ADDONS}.getAddonByID(${J(ID)});
      const install = await new Promise(done =>
        addon.findUpdates({
          onUpdateAvailable: (_addon, install) => done(install),
          onUpdateFinished: () => done(null),
        }, ${ADDONS}.UPDATE_WHEN_PERIODIC_UPDATE));
      if (!install) return "no update";
      return new Promise(done => {
        install.addListener({
          onInstallPostponed: () => setTimeout(() => done("postponed"), 4000),
          onInstallEnded: () => done("installed"),
          onInstallFailed: () => done("failed"),
        });
        install.install().catch(() => {});
      });
    })()`);
  };

  try {
    await start();
    await until("the first version runs", running, "1.0.0");
    const web = ctx.pageUrl("Alpha");
    const group = ctx.url("group.html#Research");
    await openTab(web);
    await openTab(group);
    await until("both pages load", async () => (await urls()).filter(url => [web, group].includes(url)).length, 2);
    await inIt(`window.groupTab = gBrowser.tabs.find(tab => tab.linkedBrowser.currentURI.spec === ${J(group)}); 1`);
    await sleep(2000);

    log("with a group page open", await update("1.1.0"));
    assert.equal(await running(), "1.0.0", "the update waits");
    assert.equal(await inIt("window.groupTab.isConnected && !window.groupTab.closing"), true, "the page stays open");

    await quit();
    await start();
    await until("the restart installs the update", running, "1.1.0");
    await until("the page is back, once", async () => (await urls()).filter(url => url === group).length, 1);
    assert.equal(await inIt('gBrowser.tabs.filter(tab => tab.label === "Alpha").length'), 1, "with the other tab");

    await inIt(`for (const tab of [...gBrowser.tabs]) {
      if (tab.linkedBrowser.currentURI.schemeIs("moz-extension")) gBrowser.removeTab(tab);
    }
    1`);
    await sleep(2000);
    log("with no page open", await update("1.2.0"));
    await until("the update is installed at once", running, "1.2.0");
    assert.equal(await inIt('gBrowser.tabs.filter(tab => tab.label === "Alpha").length'), 1, "the other tab stays");
  } finally {
    await quit().catch(() => {});
    server.close();
    server.closeAllConnections();
    rmSync(folder, {recursive: true, force: true, maxRetries: 5});
  }
}
