// Firefox updates the extension while it runs, from a local update server, and closes the extension's own pages. The new
// version opens them again: group pages, the pages that stand for about: addresses, and Settings, each once and in place,
// without changing the current tab or taking the keyboard from the address bar. A page that the user closed stays closed.
// Then a second update follows, a park right after a third, and turning the extension off and on, which opens nothing.
//
// It updates from the --extension folder to this checkout, so `--extension` with the last release checks the real update.
// Without it, both are this checkout.
import {readFileSync} from "node:fs";
import {createServer} from "node:http";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const ID = "context-tree@pimlock.github.io";
const NEW_EXTENSION = fileURLToPath(new URL("../../../extension", import.meta.url));

const J = JSON.stringify;

export default async function updateKeepsOwnPages(ctx) {
  let served = null;
  const server = createServer((request, response) => {
    if (request.url === "/new.xpi") {
      response.setHeader("content-type", "application/x-xpinstall");
      response.end(readFileSync(served.file));
      return;
    }
    const link = `http://127.0.0.1:${server.address().port}/new.xpi`;
    const updates = served ? [{version: served.version, update_link: link}] : [];
    response.setHeader("content-type", "application/json");
    response.end(J({addons: {[ID]: {updates}}}));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  try {
    await checkUpdates(ctx, `http://127.0.0.1:${server.address().port}/updates.json`, update => {
      served = update;
    });
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function checkUpdates(ctx, updateUrl, serve) {
  const {assert, log, inFirefox} = ctx;

  // A package of the folder with this version, made by Firefox. The harness has no zip library.
  const pack = async (folder, version) => {
    const file = join(ctx.bridgeDir, `${version}.xpi`);
    await inFirefox(`(async () => {
      const {FileUtils} = ChromeUtils.importESModule("resource://gre/modules/FileUtils.sys.mjs");
      const writer = Cc["@mozilla.org/zipwriter;1"].createInstance(Ci.nsIZipWriter);
      writer.open(new FileUtils.File(${J(file)}), 0x02 | 0x08 | 0x20);
      const add = async (folder, prefix) => {
        for (const path of await IOUtils.getChildren(folder)) {
          const name = prefix + PathUtils.filename(path);
          if ((await IOUtils.stat(path)).type === "directory") await add(path, name + "/");
          else if (name === "manifest.json") {
            const manifest = await IOUtils.readJSON(path);
            manifest.version = ${J(version)};
            manifest.browser_specific_settings.gecko.update_url = ${J(updateUrl)};
            const changed = ${J(`${file}.manifest.json`)};
            await IOUtils.writeJSON(changed, manifest);
            writer.addEntryFile(name, 0, new FileUtils.File(changed), false);
          } else writer.addEntryFile(name, 0, new FileUtils.File(path), false);
        }
      };
      await add(${J(folder)}, "");
      writer.close();
      return 1;
    })()`);
    return file;
  };
  const addons = `ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs").AddonManager`;
  const running = version =>
    inFirefox(`(async () => {
    for (let i = 0; i < 200; i++) {
      const {version, extension} = WebExtensionPolicy.getByID(${J(ID)}) ?? {};
      if (extension?.version === ${J(version)} && extension.backgroundState === "running") return "running";
      await new Promise(done => setTimeout(done, 50));
    }
    return "not running";
  })()`);

  // The harness installs a temporary add-on, which Firefox never updates.
  const old = await pack(ctx.extensionDir, "0.30.0");
  const update = {};
  for (const version of ["0.31.0", "0.32.0", "0.33.0"]) update[version] = await pack(NEW_EXTENSION, version);
  await inFirefox(`(async () => {
    for (const pref of ["xpinstall.signatures.required", "extensions.checkUpdateSecurity"]) {
      Services.prefs.setBoolPref(pref, false);
    }
    await (await ${addons}.getAddonByID(${J(ID)})).uninstall();
    Services.prefs.setStringPref("extensions.webextensions.uuids", ${J(J({[ID]: ctx.uuid}))});
    await (await ${addons}.getInstallForURL(${J(`file://${old}`)})).install();
    return 1;
  })()`);
  assert.equal(await running("0.30.0"), "running");
  const updateTo = async version => {
    serve({version, file: update[version]});
    const found = await inFirefox(`(async () => {
      const addon = await ${addons}.getAddonByID(${J(ID)});
      const install = await new Promise(done =>
        addon.findUpdates({
          onUpdateAvailable: (_addon, install) => done(install),
          onUpdateFinished: () => done(null),
        }, ${addons}.UPDATE_WHEN_PERIODIC_UPDATE));
      await install?.install();
      return install ? "updated" : "no update";
    })()`);
    assert.equal(found, "updated");
    assert.equal(await running(version), "running");
  };

  let control = await ctx.openExtensionPage("options.html#tabs");
  await ctx.settle(1000);
  const call = (method, params) => ctx.call(control, method, params);
  const home = await control.evaluate(async () => (await browser.windows.getCurrent()).id);
  const container = await control.evaluate(async () => {
    const {cookieStoreId} = await browser.contextualIdentities.create({name: "Test", color: "blue", icon: "circle"});
    return cookieStoreId;
  });
  const own = path => ctx.url(path);
  const stands = (url, title) => own(`placeholder.html#${new URLSearchParams({url, title})}`);
  // A window with these tabs: [title, url, {parent, name, note, group, container, pinned}].
  const makeWindow = async specs => {
    const tabs = await control.evaluate(async specs => {
      const {id} = await browser.windows.create({url: specs[0][1]});
      const [first] = await browser.tabs.query({windowId: id});
      const ids = [first.id];
      for (const [, url, {container, pinned} = {}] of specs.slice(1)) {
        const options = {windowId: id, url, active: false, ...(container && {cookieStoreId: container})};
        const tab = await browser.tabs.create(options);
        if (pinned) await browser.tabs.update(tab.id, {pinned});
        ids.push(tab.id);
      }
      return {windowId: id, ids};
    }, specs);
    const {windowId} = tabs;
    await ctx.settle(1500);
    const nodes = await call("tree.get", {windowId});
    const id = Object.fromEntries(
      specs.map(([title], i) => [title, nodes.find(node => node.tabId === tabs.ids[i]).id]),
    );
    for (const [title, , {parent}] of specs.map(spec => [spec[0], spec[1], spec[2] ?? {}])) {
      if (parent) await call("tab.place", {windowId, tabId: id[title], targetId: id[parent], position: "inside"});
    }
    for (const [title, , {name, note} = {}] of specs) {
      if (name) await call("tab.name.set", {windowId, tabId: id[title], name});
      if (note) await call("tab.note.set", {windowId, tabId: id[title], note});
    }
    for (const title of new Set(specs.flatMap(([, , {group} = {}]) => group ?? []))) {
      const tabIds = specs.filter(([, , options]) => options?.group === title).map(spec => id[spec[0]]);
      const {id: groupId} = await call("group.create", {windowId, tabIds, title, color: "green"});
      if (title === "Trip") await call("group.update", {windowId, groupId, collapsed: true});
    }
    return {windowId, id};
  };
  const page = title => ctx.pageUrl(title);
  const work = await makeWindow([
    ["Alpha", page("Alpha")],
    ["Pinned", stands("about:config", "Advanced"), {pinned: true}],
    ["Research", own("group.html#Research"), {parent: "Alpha", note: "Read first"}],
    ["Beta", page("Beta"), {parent: "Research"}],
    ["Gamma", page("Gamma"), {parent: "Research"}],
    ["Preferences", stands("about:preferences", "Settings"), {name: "My settings", note: "Fonts", container}],
    ["Delta", page("Delta"), {group: "Trip"}],
    ["Inner", own("group.html#Inner"), {group: "Trip"}],
    ["First", own("group.html#First"), {group: "Ours"}],
    ["Second", own("group.html#Second"), {group: "Ours"}],
    ["Archive", own("archive.html")],
    ["Last", page("Last")],
    ["Closed by the user", own("group.html#Closed")],
  ]);
  const current = await makeWindow([
    ["One", page("One")],
    ["Shown", own("group.html#Shown")],
    ["Next to it", own("group.html#Next")],
    ["Two", page("Two")],
  ]);
  await call("context.bind", {windowId: work.windowId, name: "Work"});
  await control.evaluate(
    async (tabs, windowId) => {
      const native = async (windowId, title) =>
        (await browser.tabs.query({windowId})).find(tab => tab.title === title).id;
      await browser.tabs.update(await native(tabs, "Shown"), {active: true});
      await browser.windows.update(windowId, {focused: true});
    },
    current.windowId,
    work.windowId,
  );

  const state = async () => {
    const windows = {};
    for (const [name, windowId] of Object.entries({Work: work.windowId, Current: current.windowId})) {
      const groups = new Map((await call("group.list", {windowId})).map(group => [group.id, group]));
      windows[name] = (await call("tree.get", {windowId})).map(tab => ({
        id: tab.id,
        parentId: tab.parentId,
        title: tab.title,
        url: tab.url,
        note: tab.note,
        label: tab.label,
        pinned: tab.pinned,
        container: tab.cookieStoreId,
        active: tab.active,
        group: tab.groupId ? [groups.get(tab.groupId).title, groups.get(tab.groupId).collapsed] : null,
      }));
    }
    return windows;
  };
  const saved = async () => {
    const items = await control.evaluate(async () => (await browser.storage.local.get("contexts.v1"))["contexts.v1"]);
    return Object.values(items)
      .find(context => context.name === "Work")
      .tabs.map(tab => tab.id);
  };
  // What the user sees and types in, read without opening a page.
  const seen = () =>
    inFirefox(`JSON.stringify((() => {
      const windows = [...Services.wm.getEnumerator("navigator:browser")];
      const win = windows.find(win => [...win.gBrowser.tabs].some(tab => tab.label === "Alpha"));
      return {
        front: Services.focus.activeWindow === win,
        shown: windows
          .filter(win => [...win.gBrowser.tabs].some(tab => ["Alpha", "One"].includes(tab.label)))
          .map(win => win.gBrowser.selectedTab.label).sort(),
        addressBar: [win.gURLBar.focused, win.gURLBar.value],
      };
    })())`).then(JSON.parse);

  await call("tab.close", {windowId: work.windowId, tabIds: [work.id["Closed by the user"]]});
  await ctx.settle(700);
  await call("context.save", {windowId: work.windowId});
  const before = await state();
  await inFirefox(`{
    const win = [...Services.wm.getEnumerator("navigator:browser")]
      .find(win => [...win.gBrowser.tabs].some(tab => tab.label === "Alpha"));
    win.focus();
    win.gURLBar.focus();
    win.gURLBar.inputField.setUserInput("weather in");
    1;
  }`);
  await ctx.settle(500);
  const seenBefore = await seen();
  log("before", {before, seenBefore});
  assert.deepEqual(seenBefore.addressBar, [true, "weather in"]);

  const compare = async name => {
    await ctx.settle(3000);
    const now = await seen();
    // The harness opens its page in the window in front.
    await inFirefox(`{
      [...Services.wm.getEnumerator("navigator:browser")]
        .find(win => ![...win.gBrowser.tabs].some(tab => ["Alpha", "One"].includes(tab.label))).focus();
      1;
    }`);
    await ctx.settle(300);
    control = await ctx.openExtensionPage("options.html#tabs");
    const after = await state();
    log(name, {after, now, times: await times()});
    assert.deepEqual(now, seenBefore, `${name}: the current tabs, the window in front and the address bar`);
    assert.deepEqual(after, before, `${name}: every tab is back once, in place, with all it had`);
    return after;
  };
  const times = () =>
    control.evaluate(async () => {
      const closed = (await browser.sessions.getRecentlyClosed({})).flatMap(({tab}) => tab?.title ?? []);
      const parents = (await browser.storage.local.get("closedTabParents.v1"))["closedTabParents.v1"] ?? [];
      return {closed, parents: parents.length, reopening: await browser.storage.local.get("reopeningOwnPages.v1")};
    });

  await updateTo("0.31.0");
  await compare("after the update");
  const settings = await control.evaluate(
    async (windowId, url) => (await browser.tabs.query({windowId})).filter(tab => tab.url === url).length,
    home,
    own("options.html#tabs"),
  );
  assert.equal(settings, 2, "Settings is back too, next to the page that this scenario opened");

  // The address bar again, as the harness took the focus.
  await inFirefox(`{
    const win = [...Services.wm.getEnumerator("navigator:browser")]
      .find(win => [...win.gBrowser.tabs].some(tab => tab.label === "Alpha"));
    win.focus();
    win.gURLBar.focus();
    1;
  }`);
  await ctx.settle(500);
  await updateTo("0.32.0");
  await compare("after a second update");

  // The user closes a page right before the next update, and parks right after it.
  const closed = before.Work.find(tab => tab.title.startsWith("Archive")).id;
  const ids = before.Work.map(tab => tab.id).filter(id => id !== closed);
  await call("tab.close", {windowId: work.windowId, tabIds: [closed]});
  await ctx.settle(200);
  await updateTo("0.33.0");
  control = await ctx.openExtensionPage("options.html#tabs");
  await call("context.park", {windowId: work.windowId});
  assert.deepEqual(await saved(), ids, "the context keeps them");

  // Off and on again is no update, and the user turned the pages off.
  await inFirefox(`(async () => {
    const addon = await ${addons}.getAddonByID(${J(ID)});
    await addon.disable();
    await addon.enable();
    return 1;
  })()`);
  await ctx.settle(3000);
  const open = await inFirefox(`[...Services.wm.getEnumerator("navigator:browser")]
    .flatMap(win => [...win.gBrowser.tabs])
    .filter(tab => tab.linkedBrowser.currentURI.schemeIs("moz-extension")).length`);
  assert.equal(open, 0, "nothing opens after the extension was off");
}
