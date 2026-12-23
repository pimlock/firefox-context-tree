"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {FakeEvent, loadScript, settle} = require("./helpers/firefox");

const DENSITY = "sidebarDensity.v1";
const DIVIDERS = "sidebarTabDividers.v1";
const NOTES = "sidebarAlwaysShowNotes.v1";
const FOLD_BUTTON = "sidebarFoldButton.v1";
const CLICK_FOLDS = "sidebarClickFolds.v1";
const read = file => readFileSync(join(__dirname, "..", "extension", file), "utf8");

function storage(values = {}) {
  const onChanged = new FakeEvent();
  const local = {
    get: async key => (key in values ? {[key]: structuredClone(values[key])} : {}),
    set: async changes => {
      const event = {};
      for (const [key, newValue] of Object.entries(changes)) {
        event[key] = {oldValue: values[key], newValue: structuredClone(newValue)};
        values[key] = structuredClone(newValue);
      }
      for (const listener of onChanged.listeners) listener(event, "local");
    },
  };
  return {values, browser: {storage: {local, onChanged}}};
}

function preferences(values) {
  const fake = storage(values);
  return {...fake, ...loadScript("appearance-preferences.js", {browser: fake.browser})};
}

test("appearance defaults to today's sidebar: default density, no tab dividers, and notes behind their icon", async () => {
  const {run} = preferences();
  assert.equal(await run("SidebarDensityPreference.load()"), "default");
  assert.equal(await run("TabDividersPreference.load()"), false);
  assert.equal(await run("AlwaysShowNotesPreference.load()"), false);
});

test("Always show notes persists, and anything stored but true reads as off", async () => {
  const {run, values} = preferences();
  assert.equal(await run("AlwaysShowNotesPreference.set(true)"), true);
  assert.deepEqual(values, {[NOTES]: true});
  assert.equal(await run("AlwaysShowNotesPreference.load()"), true);
  for (const stored of ["yes", 1, null, {on: true}]) {
    const other = preferences({[NOTES]: stored});
    assert.equal(await other.run("AlwaysShowNotesPreference.load()"), false, JSON.stringify(stored));
  }
});

test("unknown or malformed stored appearance values fall back to the defaults", async () => {
  for (const [density, dividers] of [
    ["huge", "yes"],
    [{density: "compact"}, 1],
    [null, null],
  ]) {
    const {run} = preferences({[DENSITY]: density, [DIVIDERS]: dividers});
    assert.equal(await run("SidebarDensityPreference.load()"), "default", JSON.stringify(density));
    assert.equal(await run("TabDividersPreference.load()"), false, JSON.stringify(dividers));
  }
});

test("appearance preferences persist, and an unknown density changes nothing", async () => {
  const {run, values} = preferences();
  assert.equal(await run(`SidebarDensityPreference.set("comfortable")`), "comfortable");
  assert.equal(await run("TabDividersPreference.set(true)"), true);
  assert.deepEqual(values, {[DENSITY]: "comfortable", [DIVIDERS]: true});
  assert.equal(await run("SidebarDensityPreference.load()"), "comfortable");
  assert.equal(await run("TabDividersPreference.load()"), true);
  assert.equal(await run(`SidebarDensityPreference.set("huge")`), "comfortable");
  assert.equal(values[DENSITY], "comfortable");
});

class Control {
  constructor(id, extra = {}) {
    this.id = id;
    this.checked = false;
    this.disabled = true;
    this.textContent = "";
    Object.assign(this, extra);
  }
}

// Firefox's Intl writes a narrow minute as "3min", where Node writes "3m".
const firefoxIntl = Object.create(Intl, {
  NumberFormat: {
    value: function NumberFormat(locale, options) {
      return options?.unit === "minute" ? {format: value => `${value}min`} : new Intl.NumberFormat(locale, options);
    },
  },
});

function settings(values, globals = {}) {
  const fake = storage(values);
  const controls = Object.fromEntries(
    [
      new Control("density"),
      new Control("fold-button"),
      new Control("click-folds"),
      new Control("show-tab-age"),
      new Control("show-tab-age-description"),
      new Control("tab-dividers"),
      new Control("always-show-notes"),
      new Control("sidebar-settings-status"),
    ].map(control => [control.id, control]),
  );
  const document = {getElementById: id => controls[id]};
  loadScript(["tab-age.js", "appearance-preferences.js", "sidebar-settings.js"], {
    browser: fake.browser,
    document,
    ...globals,
  });
  return {...fake, controls, density: () => controls.density.value};
}

test("the Sidebar settings show the stored appearance, save each change, and follow changes from elsewhere", async () => {
  const {controls, density, values, browser} = settings({[DENSITY]: "compact"});
  await settle();
  assert.ok([controls.density, controls["tab-dividers"]].every(control => !control.disabled));
  assert.equal(density(), "compact");
  assert.equal(controls["tab-dividers"].checked, false);

  controls.density.value = "comfortable";
  await controls.density.onchange();
  assert.equal(values[DENSITY], "comfortable");

  controls["tab-dividers"].checked = true;
  await controls["tab-dividers"].onchange();
  assert.equal(values[DIVIDERS], true);
  assert.equal(values["sidebarShowTabAge.v1"], undefined, "the tab age setting is untouched");

  await browser.storage.local.set({[DENSITY]: "default", [DIVIDERS]: false});
  await settle();
  assert.equal(density(), "default");
  assert.equal(controls["tab-dividers"].checked, false);
  assert.equal(controls["sidebar-settings-status"].textContent, "");
});

test("the Always show notes checkbox shows the stored choice, saves changes, and follows changes from elsewhere", async () => {
  const {controls, values, browser} = settings({[NOTES]: true});
  await settle();
  const notes = controls["always-show-notes"];
  assert.equal(notes.disabled, false);
  assert.equal(notes.checked, true);
  notes.checked = false;
  await notes.onchange();
  assert.equal(values[NOTES], false);
  await browser.storage.local.set({[NOTES]: true});
  await settle();
  assert.equal(notes.checked, true);
  assert.equal(controls["sidebar-settings-status"].textContent, "");
});

test("the Sidebar settings start on the defaults when nothing is stored", async () => {
  const {controls, density} = settings();
  await settle();
  assert.equal(density(), "default");
  assert.equal(controls["tab-dividers"].checked, false);
  assert.equal(controls["show-tab-age"].checked, true);
  assert.equal(controls["always-show-notes"].checked, false);
});

test("the tab age example in Settings is written the way the badges are (#113)", () => {
  const {controls} = settings({}, {Intl: firefoxIntl});
  const description = controls["show-tab-age-description"].textContent;
  assert.match(description, /such as 5min or 2d, in the sidebar and the command palette\./);
  assert.doesNotMatch(description, /\b5m\b/);
});

test("the settings controls and the sidebar both load the appearance preferences", () => {
  const scripts = page => [...read(page).matchAll(/<script src="([^"]+)"/g)].map(match => match[1]);
  const options = scripts("options.html");
  assert.ok(options.indexOf("appearance-preferences.js") < options.indexOf("sidebar-settings.js"));
  const sidebar = scripts("sidebar.html");
  assert.ok(sidebar.includes("appearance-preferences.js"));
  assert.ok(sidebar.indexOf("appearance-preferences.js") < sidebar.indexOf("sidebar.js"));

  const html = read("options.html");
  const section = html.slice(html.indexOf('<section id="appearance"'), html.indexOf('<section id="tabs"'));
  assert.deepEqual(
    [...section.matchAll(/<option value="(\w+)"/g)].map(match => match[1]),
    ["compact", "default", "comfortable", "icon", "count"],
  );
  assert.match(section, /<input id="click-folds" type="checkbox"/);
  assert.match(section, /<input id="tab-dividers" type="checkbox"/);
  assert.match(section, /<input id="always-show-notes" type="checkbox"/);
  const palette = scripts("contexts.html");
  assert.ok(palette.indexOf("appearance-preferences.js") < palette.indexOf("contexts.js"));
});

test("sidebar CSS overrides the tree metrics for compact and comfortable only, and draws dividers on request", () => {
  const css = read("sidebar.css");
  assert.doesNotMatch(css, /data-density="default"/, "the default density is the unchanged base style");
  for (const density of ["compact", "comfortable"]) {
    const rule = new RegExp(`#tree\\[data-density="${density}"\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
    for (const property of ["--row-height", "--row-gap", "--indent", "font-size"]) {
      assert.match(rule, new RegExp(`${property}:`), `${density} sets ${property}`);
    }
  }
  assert.match(css, /#tree\.tab-dividers li/);
});

test("the collapse button is on the site icon and a click on the current tab folds it, until Settings say otherwise (#277)", async () => {
  const {run, values} = preferences();
  assert.equal(await run("FoldButtonPreference.load()"), "icon");
  assert.equal(await run("ClickFoldsPreference.load()"), true);
  assert.equal(await run(`FoldButtonPreference.set("count")`), "count");
  assert.equal(await run("ClickFoldsPreference.set(false)"), false);
  assert.deepEqual(values, {[FOLD_BUTTON]: "count", [CLICK_FOLDS]: false});
  assert.equal(await run(`FoldButtonPreference.set("left")`), "count");
  assert.equal(await run("ClickFoldsPreference.load()"), false);
  for (const stored of ["left", null, 1, {place: "count"}]) {
    const other = preferences({[FOLD_BUTTON]: stored, [CLICK_FOLDS]: stored});
    assert.equal(await other.run("FoldButtonPreference.load()"), "icon", JSON.stringify(stored));
    assert.equal(await other.run("ClickFoldsPreference.load()"), true, JSON.stringify(stored));
  }
});

test("Settings show, save and follow the collapse button and the click on the current tab (#277)", async () => {
  const {controls, values, browser} = settings({[FOLD_BUTTON]: "count", [CLICK_FOLDS]: false});
  await settle();
  const place = controls["fold-button"];
  const folds = controls["click-folds"];
  assert.deepEqual([place.disabled, place.value, folds.disabled, folds.checked], [false, "count", false, false]);
  place.value = "icon";
  await place.onchange();
  folds.checked = true;
  await folds.onchange();
  assert.deepEqual([values[FOLD_BUTTON], values[CLICK_FOLDS]], ["icon", true]);
  await browser.storage.local.set({[FOLD_BUTTON]: "count", [CLICK_FOLDS]: false});
  await settle();
  assert.deepEqual([place.value, folds.checked], ["count", false]);
  assert.equal(controls["sidebar-settings-status"].textContent, "");
});
