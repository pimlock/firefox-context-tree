"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {FakeEvent, loadScript, settle} = require("./helpers/firefox");

const KEY = "sidebarAppearance.v1";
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

test("appearance defaults to today's sidebar: default density and no tab dividers", async () => {
  const {run} = preferences();
  assert.deepEqual(structuredClone(await run("AppearancePreferences.load()")), {
    density: "default",
    tabDividers: false,
  });
});

test("unknown or malformed stored appearance values fall back to the defaults one by one", async () => {
  for (const [stored, expected] of [
    [
      {density: "huge", tabDividers: "yes"},
      {density: "default", tabDividers: false},
    ],
    [{density: "compact"}, {density: "compact", tabDividers: false}],
    [{tabDividers: true}, {density: "default", tabDividers: true}],
    ["compact", {density: "default", tabDividers: false}],
    [null, {density: "default", tabDividers: false}],
  ]) {
    const {run} = preferences({[KEY]: stored});
    assert.deepEqual(structuredClone(await run("AppearancePreferences.load()")), expected, JSON.stringify(stored));
  }
});

test("saving one appearance preference persists it and keeps the other, ignoring invalid values", async () => {
  const {run, values} = preferences();
  await run(`AppearancePreferences.save({density: "comfortable"})`);
  await run("AppearancePreferences.save({tabDividers: true})");
  assert.deepEqual(values[KEY], {density: "comfortable", tabDividers: true});
  assert.deepEqual(structuredClone(await run("AppearancePreferences.load()")), {
    density: "comfortable",
    tabDividers: true,
  });
  await run(`AppearancePreferences.save({density: "huge", tabDividers: "no"})`);
  assert.deepEqual(values[KEY], {density: "comfortable", tabDividers: true}, "invalid values change nothing");
});

test("a watched page shows the stored appearance and follows later changes live", async () => {
  const {run, sandbox, values} = preferences({[KEY]: {density: "compact", tabDividers: true}});
  sandbox.root = {dataset: {}};
  await run("AppearancePreferences.watch(root)");
  assert.deepEqual({...sandbox.root.dataset}, {density: "compact", tabDividers: "true"});

  await run(`AppearancePreferences.save({density: "comfortable", tabDividers: false})`);
  assert.deepEqual({...sandbox.root.dataset}, {density: "comfortable", tabDividers: "false"});

  for (const listener of sandbox.browser.storage.onChanged.listeners) {
    listener({[KEY]: {newValue: {density: "compact"}}}, "sync");
    listener({other: {newValue: 1}}, "local");
  }
  assert.deepEqual({...sandbox.root.dataset}, {density: "comfortable", tabDividers: "false"});

  delete values[KEY];
  for (const listener of sandbox.browser.storage.onChanged.listeners) listener({[KEY]: {oldValue: {}}}, "local");
  assert.deepEqual({...sandbox.root.dataset}, {density: "default", tabDividers: "false"});
});

class Control {
  constructor(id, extra = {}) {
    this.id = id;
    this.checked = false;
    this.disabled = false;
    this.textContent = "";
    Object.assign(this, extra);
  }
}

function settings(values) {
  const fake = storage(values);
  const radios = ["compact", "default", "comfortable"].map(value => new Control(`density-${value}`, {value}));
  const controls = Object.fromEntries(
    [...radios, new Control("tab-dividers"), new Control("appearance-fields", {disabled: true})]
      .concat(new Control("appearance-status"))
      .map(control => [control.id, control]),
  );
  const document = {
    getElementById: id => controls[id],
    querySelectorAll: selector => (selector === 'input[name="density"]' ? radios : []),
  };
  loadScript(["appearance-preferences.js", "appearance-settings.js"], {browser: fake.browser, document});
  const density = () => radios.find(radio => radio.checked)?.value;
  return {...fake, controls, radios, density};
}

test("Settings shows the stored appearance, saves each change, and follows changes from elsewhere", async () => {
  const {controls, radios, density, values, browser} = settings({[KEY]: {density: "compact", tabDividers: false}});
  await settle();
  assert.equal(controls["appearance-fields"].disabled, false);
  assert.equal(density(), "compact");
  assert.equal(controls["tab-dividers"].checked, false);

  for (const radio of radios) radio.checked = radio.value === "comfortable";
  radios[0].onchange();
  radios[2].onchange();
  await settle();
  assert.deepEqual(values[KEY], {density: "comfortable", tabDividers: false});

  controls["tab-dividers"].checked = true;
  controls["tab-dividers"].onchange();
  await settle();
  assert.deepEqual(values[KEY], {density: "comfortable", tabDividers: true});

  await browser.storage.local.set({[KEY]: {density: "default", tabDividers: false}});
  assert.equal(density(), "default");
  assert.equal(controls["tab-dividers"].checked, false);
  assert.equal(controls["appearance-status"].textContent, "");
});

test("Settings starts on the defaults when nothing is stored", async () => {
  const {controls, density} = settings();
  await settle();
  assert.equal(density(), "default");
  assert.equal(controls["tab-dividers"].checked, false);
});

test("the settings controls and the sidebar both load the appearance preferences", () => {
  const scripts = page => [...read(page).matchAll(/<script src="([^"]+)"/g)].map(match => match[1]);
  const options = scripts("options.html");
  assert.ok(options.indexOf("appearance-preferences.js") < options.indexOf("appearance-settings.js"));
  const sidebar = scripts("sidebar.html");
  assert.ok(sidebar.includes("appearance-preferences.js"));
  assert.ok(sidebar.indexOf("appearance-preferences.js") < sidebar.indexOf("sidebar.js"));
  assert.match(read("sidebar.js"), /AppearancePreferences\.watch\(document\.documentElement\)/);

  const html = read("options.html");
  for (const value of ["compact", "default", "comfortable"]) {
    assert.match(html, new RegExp(`<input id="density-${value}" type="radio" name="density" value="${value}"`));
  }
  assert.match(html, /<input id="tab-dividers" type="checkbox"/);
});

test("sidebar CSS overrides the row metrics for compact and comfortable only, and draws dividers on request", () => {
  const css = read("sidebar.css");
  assert.doesNotMatch(css, /data-density="default"/, "the default density is the unchanged base style");
  for (const density of ["compact", "comfortable"]) {
    const rule = new RegExp(`:root\\[data-density="${density}"\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
    for (const property of ["--row-height", "--row-gap", "--indent", "--tree-font-size"]) {
      assert.match(rule, new RegExp(`${property}:`), `${density} sets ${property}`);
    }
  }
  assert.match(css, /:root\[data-tab-dividers="true"\] #tree li/);
});
