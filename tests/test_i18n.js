"use strict";

// Translation coverage: every message the pages use exists, locales stay in sync, page markup has
// no hard-coded text, background error codes have messages, and the UI works in Polish.

const assert = require("node:assert/strict");
const {readFileSync, readdirSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {createFirefox, loadBackground} = require("./helpers/firefox");
const {
  fakeI18n,
  localeNames,
  pageContext,
  readMessages,
  resolvePlaceholders,
  DEFAULT_LOCALE,
} = require("./helpers/i18n");

const EXTENSION = join(__dirname, "..", "extension");
const read = file => readFileSync(join(EXTENSION, file), "utf8");
const pages = readdirSync(EXTENSION).filter(file => file.endsWith(".html"));
const scripts = readdirSync(EXTENSION).filter(file => file.endsWith(".js"));
const english = readMessages(DEFAULT_LOCALE);
const PLURAL = /^(.+)_(zero|one|two|few|many|other)$/;

function errorMessages() {
  const sandbox = vm.createContext({});
  vm.runInContext(`${read("errors.js")}; this.messages = ERROR_MESSAGES;`, sandbox);
  return sandbox.messages;
}

function analyticsKeys() {
  const sandbox = vm.createContext({});
  vm.runInContext(`${read("analytics.js")}; this.keys = [...ANALYTICS_ACTIONS.values()];`, sandbox);
  return [...sandbox.keys];
}

// Keys a locale needs for a plural message: one per CLDR category of that language.
function pluralKeys(base, locale) {
  return new Intl.PluralRules(locale).resolvedOptions().pluralCategories.map(category => `${base}_${category}`);
}

function pluralBases(messages) {
  return new Set(
    Object.keys(messages)
      .map(key => PLURAL.exec(key)?.[1])
      .filter(Boolean),
  );
}

// Message keys passed as string literals to t(), getMessage(), tp() and codedMessage() in the scripts.
function scriptKeys() {
  const keys = {t: new Set(), tp: new Set(), codes: new Set()};
  for (const file of scripts) {
    const source = read(file);
    for (const [, key] of source.matchAll(/\b(?:t|getMessage)\(\s*"(\w+)"/g)) keys.t.add(key);
    for (const [, key] of source.matchAll(/\btp\(\s*"(\w+)"/g)) keys.tp.add(key);
    for (const [, code] of source.matchAll(/\bcodedMessage\(\s*"(\w+)"/g)) keys.codes.add(code);
  }
  return keys;
}

function htmlKeys(html) {
  return [...html.matchAll(/\sdata-i18n(?:-title|-aria-label|-placeholder|-keywords)?="([^"]*)"/g)].map(
    match => match[1],
  );
}

// Returns the top-level arguments of every `name(...)` call as source strings.
function callArguments(source, name) {
  const calls = [];
  for (const match of source.matchAll(new RegExp(`\\b${name}\\(`, "g"))) {
    const args = [];
    let depth = 0;
    let quote = null;
    let current = "";
    for (let index = match.index + match[0].length; index < source.length; index++) {
      const char = source[index];
      if (quote) {
        current += char;
        if (char === "\\") current += source[++index];
        else if (char === quote) quote = null;
        continue;
      }
      if (char === '"' || char === "'" || char === "`") quote = char;
      if ("([{".includes(char)) depth++;
      if (")]}".includes(char)) {
        if (depth === 0) {
          args.push(current.trim());
          break;
        }
        depth--;
      }
      if (char === "," && depth === 0) {
        args.push(current.trim());
        current = "";
      } else {
        current += char;
      }
    }
    calls.push(args);
  }
  return calls;
}

test("every locale has the same messages, with the plural forms its language needs", () => {
  const locales = localeNames();
  assert.ok(locales.includes(DEFAULT_LOCALE) && locales.length >= 2, `locales: ${locales}`);
  const plain = messages =>
    Object.keys(messages)
      .filter(key => !PLURAL.test(key))
      .sort();
  for (const locale of locales) {
    const messages = readMessages(locale);
    assert.deepEqual(plain(messages), plain(english), `${locale} has different messages`);
    assert.deepEqual(
      [...pluralBases(messages)].sort(),
      [...pluralBases(english)].sort(),
      `${locale} has different plurals`,
    );
    for (const base of pluralBases(english)) {
      const forms = Object.keys(messages)
        .filter(key => PLURAL.exec(key)?.[1] === base)
        .sort();
      assert.deepEqual(forms, pluralKeys(base, locale).sort(), `${locale} plural forms of ${base}`);
    }
  }
});

test("placeholders are defined, used, and the same in every locale", () => {
  const placeholderNames = entry =>
    Object.entries(entry.placeholders ?? {})
      .map(([name, {content}]) => `${name}=${content}`)
      .sort();
  for (const locale of localeNames()) {
    const messages = readMessages(locale);
    for (const [key, entry] of Object.entries(messages)) {
      assert.equal(typeof entry.message, "string", `${locale} ${key}`);
      const defined = Object.keys(entry.placeholders ?? {}).map(name => name.toLowerCase());
      const used = [...entry.message.matchAll(/\$(\w+)\$/g)].map(match => match[1].toLowerCase());
      for (const name of used) assert.ok(defined.includes(name), `${locale} ${key} uses undefined $${name}$`);
      // A plural form may leave out its count, as in English "Move tab".
      const optional = PLURAL.test(key)
        ? new Set(defined.filter(name => entry.placeholders[name].content === "$1"))
        : new Set();
      for (const name of defined) {
        assert.ok(used.includes(name) || optional.has(name), `${locale} ${key} never uses $${name}$`);
      }
      assert.doesNotMatch(resolvePlaceholders(entry).replace(/\$[1-9]/g, ""), /\$/, `${locale} ${key} has a stray $`);
      const reference = english[key] ?? english[`${PLURAL.exec(key)?.[1]}_other`];
      assert.deepEqual(
        placeholderNames(entry),
        placeholderNames(reference),
        `${locale} ${key} placeholders differ from en`,
      );
    }
  }
});

test("a group page without a name is not called a tab group, which is Firefox's own (GLOSSARY.md)", () => {
  const keys = [...read("group.html").matchAll(/data-i18n="(\w+)"/g)].map(([, key]) => key);
  assert.ok(keys.includes("groupTitle"));
  for (const locale of localeNames()) {
    const messages = readMessages(locale);
    const [, firefoxTerm] = messages.sidebarGroupLabel.message.split(", ");
    for (const key of keys) {
      assert.ok(
        !messages[key].message.toLowerCase().includes(firefoxTerm),
        `${locale} ${key}: ${messages[key].message}`,
      );
    }
  }
});

test("translations are not left in English", () => {
  const same = Object.keys(english).filter(key => readMessages("pl")[key]?.message === english[key].message);
  // Names and key labels that Polish also writes this way, and messages that are only placeholders.
  assert.deepEqual(
    same.filter(key => /[a-z]{3}/i.test(english[key].message.replace(/\$\w+\$/g, ""))),
    ["extensionName", "keyEscape"],
  );
});

test("every message the pages and manifest use exists in the default locale", () => {
  const missing = [];
  const need = (key, where) => {
    if (!english[key]) missing.push(`${where}: ${key}`);
  };
  for (const page of pages) for (const key of htmlKeys(read(page))) need(key, page);
  const keys = scriptKeys();
  for (const key of keys.t) need(key, "t()");
  for (const base of keys.tp) for (const key of pluralKeys(base, DEFAULT_LOCALE)) need(key, "tp()");
  for (const code of keys.codes) {
    if (!english[`error_${code}`] && !english[`error_${code}_other`]) missing.push(`codedMessage(): ${code}`);
  }
  for (const key of analyticsKeys()) need(key, "analytics.js");
  for (const [, key] of read("manifest.json").matchAll(/__MSG_(\w+)__/g)) need(key, "manifest.json");
  assert.deepEqual(missing, []);
});

test("every message in the default locale is used", () => {
  const used = new Set([
    ...analyticsKeys(),
    ...[...read("manifest.json").matchAll(/__MSG_(\w+)__/g)].map(match => match[1]),
  ]);
  for (const page of pages) for (const key of htmlKeys(read(page))) used.add(key);
  const keys = scriptKeys();
  for (const key of keys.t) used.add(key);
  for (const base of keys.tp) used.add(base);
  for (const code of Object.keys(errorMessages())) used.add(`error_${code}`);
  const unused = Object.keys(english).filter(key => !used.has(key) && !used.has(PLURAL.exec(key)?.[1]));
  assert.deepEqual(unused, []);
});

test("page markup has no hard-coded visible text or labels", () => {
  for (const page of pages) {
    const html = read(page)
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/g, "")
      // Commands are typed exactly as shown.
      .replace(/<code\b[^>]*>[\s\S]*?<\/code>/g, "");
    const texts = [...html.matchAll(/>([^<]*)</g)]
      .map(match => match[1].replace(/&\w+;/g, "").trim())
      .filter(text => /\p{L}/u.test(text));
    assert.deepEqual(texts, [], `${page} has untranslated text`);
    const attributes = [...html.matchAll(/\s(title|aria-label|placeholder|alt)="([^"]*)"/g)]
      .filter(([, , value]) => /\p{L}/u.test(value))
      .map(([attribute]) => attribute.trim());
    assert.deepEqual(attributes, [], `${page} has untranslated attributes`);
    const first = /<script src="([^"]+)"/.exec(read(page))?.[1];
    assert.equal(first, "i18n.js", `${page} must load i18n.js first`);
  }
});

test("background error codes all exist, and each English message matches the API text", () => {
  const messages = errorMessages();
  for (const [code, template] of Object.entries(messages)) {
    const forms = english[`error_${code}`]
      ? [english[`error_${code}`]]
      : pluralKeys(`error_${code}`, DEFAULT_LOCALE).map(key => english[key]);
    for (const entry of forms) {
      assert.ok(entry, `error_${code} is missing`);
      assert.equal(resolvePlaceholders(entry), template, `error_${code} differs from errors.js`);
    }
  }
  const errorKeys = Object.keys(english)
    .filter(key => key.startsWith("error_"))
    .map(key => (PLURAL.exec(key)?.[1] ?? key).slice("error_".length));
  assert.deepEqual(
    [...new Set(errorKeys)].filter(code => !messages[code]),
    [],
  );
  const unknown = [];
  for (const file of scripts) {
    const source = read(file);
    const codes = [
      ...callArguments(source, "invariant").map(args => args[1]),
      ...callArguments(source, "contextTreeError").map(args => args[0]),
    ];
    for (const code of codes) {
      const literal = /^"(\w+)"$/.exec(code ?? "")?.[1];
      if (code === "code" && file === "errors.js") continue;
      if (!literal || !messages[literal]) unknown.push(`${file}: ${code}`);
    }
    for (const [, message, code] of source.matchAll(/new Error\("([^"]+)"\), \{code: "(\w+)"/g)) {
      assert.equal(messages[code], message, `${file} ${code}`);
    }
  }
  assert.deepEqual(unknown, []);
});

test("pages translate coded errors and warnings, and fall back to the English text", () => {
  for (const [locale, expected] of [
    ["en", "Context not found."],
    ["pl", "Nie znaleziono kontekstu."],
  ]) {
    const sandbox = pageContext({}, locale);
    sandbox.reply = {ok: false, error: "Context not found.", code: "contextNotFound", params: []};
    assert.equal(vm.runInContext("replyError(reply)", sandbox), expected);
  }
  const sandbox = pageContext({}, "pl");
  const run = code => vm.runInContext(code, sandbox);
  assert.equal(run('replyError({ok: false, error: "Invalid tab ID: 7"})'), "Invalid tab ID: 7");
  assert.equal(run('replyError({ok: false, error: "Odd", code: "notACode", params: []})'), "Odd");
  assert.equal(run('replyError({ok: false, error: "Odd", code: "<b>", params: []})'), "Odd");
  assert.equal(
    run('replyError({error: "x", code: "tabsChangedIn", params: ["Praca"]})'),
    "Karty w „Praca” się zmieniły. Wyślij nowe żądanie.",
  );
});

// An i18n that records the keys Firefox would log as "Unknown localization message". No error counts something yet,
// so `error_exampleCount` stands for one that does, with the forms of another message.
function recordingI18n(locale) {
  const i18n = fakeI18n(locale);
  const unknown = [];
  const getMessage = (key, substitutions) => {
    const text = i18n.getMessage(key.replace("error_exampleCount", "sidebarClosedTabs"), substitutions);
    if (!text) unknown.push(key);
    return text;
  };
  return {unknown, sandbox: pageContext({browser: {i18n: {...i18n, getMessage}}}, locale)};
}

test("translating an error asks Firefox for no unknown message, with and without a plural form", () => {
  const params = ["2024", "b", "c", "d", "e"];
  for (const locale of localeNames()) {
    const {unknown, sandbox} = recordingI18n(locale);
    const messages = readMessages(locale);
    for (const code of Object.keys(errorMessages())) {
      sandbox.reply = {ok: false, error: "fallback", code, params};
      const expected = resolvePlaceholders(messages[`error_${code}`]).replace(
        /\$(\d)/g,
        (_, index) => params[index - 1],
      );
      assert.equal(vm.runInContext("replyError(reply)", sandbox), expected, `${locale} ${code}`);
    }
    assert.deepEqual(unknown, [], locale);
  }

  const counted = locale => {
    const {unknown, sandbox} = recordingI18n(locale);
    const texts = [1, 2, 5, 12, 22, 25].map(count => {
      sandbox.reply = {ok: false, error: "fallback", code: "exampleCount", params: [count]};
      return vm.runInContext("replyError(reply)", sandbox);
    });
    assert.deepEqual(unknown, [], locale);
    return texts;
  };
  assert.deepEqual(counted("en").slice(0, 2), ["Closed 1 tab.", "Closed 2 tabs."]);
  assert.deepEqual(counted("pl"), [
    "Zamknięto 1 kartę.",
    "Zamknięto 2 karty.",
    "Zamknięto 5 kart.",
    "Zamknięto 12 kart.",
    "Zamknięto 22 karty.",
    "Zamknięto 25 kart.",
  ]);
});

test("an error keeps a count as a number, so that pages can pick its plural form", () => {
  const h = loadBackground(createFirefox());
  const error = h.run('contextTreeError("moveFocusFailed", 5, {toString: () => "x"})');
  assert.deepEqual([...error.params], [5, "x"]);
  assert.equal(error.message, "Tabs moved to 5, but Firefox could not focus its window: x");
});

test("Polish plurals pick the one, few and many forms", () => {
  const sandbox = pageContext({}, "pl");
  const closed = count => vm.runInContext(`tp("sidebarClosedTabs", ${count})`, sandbox);
  assert.deepEqual([1, 2, 4, 5, 12, 22, 25, 1000].map(closed), [
    "Zamknięto 1 kartę.",
    "Zamknięto 2 karty.",
    "Zamknięto 4 karty.",
    "Zamknięto 5 kart.",
    "Zamknięto 12 kart.",
    "Zamknięto 22 karty.",
    "Zamknięto 25 kart.",
    "Zamknięto 1000 kart.",
  ]);
  const english = pageContext({}, "en");
  assert.equal(vm.runInContext('tp("sidebarClosedTabs", 1)', english), "Closed 1 tab.");
  assert.equal(vm.runInContext('tp("sidebarClosedTabs", 1200)', english), "Closed 1,200 tabs.");
  assert.equal(vm.runInContext('tp("eventsProgress", 3, "2")', english), "2 of 3 steps verified complete.");
});

test("localizePage fills text and attributes and sets the page language", () => {
  const element = data => ({
    dataset: {i18n: data["data-i18n"]},
    attributes: {},
    textContent: "",
    getAttribute: name => data[name],
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
  });
  const heading = element({"data-i18n": "settingsTitle"});
  const search = element({"data-i18n-placeholder": "sidebarSearch", "data-i18n-aria-label": "sidebarSearch"});
  const selectors = {"[data-i18n]": [heading], "[data-i18n-placeholder]": [search], "[data-i18n-aria-label]": [search]};
  const document = {documentElement: {}, querySelectorAll: selector => selectors[selector] ?? []};
  pageContext({document}, "pl");
  assert.equal(heading.textContent, "Ustawienia");
  assert.deepEqual(search.attributes, {placeholder: "Szukaj w tym oknie", "aria-label": "Szukaj w tym oknie"});
  assert.deepEqual(document.documentElement, {lang: "pl", dir: "ltr"});
});

test("the command palette is fully translated in Polish and keeps its English labels", () => {
  const labels = (locale, selected) => {
    const sandbox = pageContext({document: {getElementById: () => ({})}, browser: {}}, locale);
    const source = read("contexts.js");
    vm.runInContext(read("note-links.js"), sandbox);
    vm.runInContext(read("tab-actions.js"), sandbox);
    vm.runInContext(read("container-marks.js"), sandbox);
    vm.runInContext(read("tab-age.js"), sandbox);
    vm.runInContext(read("host-commands.js"), sandbox);
    vm.runInContext(read("shortcuts.js"), sandbox);
    vm.runInContext(read("search-preferences.js"), sandbox);
    vm.runInContext(source.slice(0, source.indexOf("// ---------- Steps ----------")), sandbox);
    sandbox.selected = selected;
    return vm.runInContext(
      "selection = selected; commandEntries().flatMap(entry => [entry.label, entry.detail])",
      sandbox,
    );
  };
  const keyLike = /^[a-z]+[A-Z]\w*$/;
  for (const selected of [[], [{id: "a"}], [{id: "a"}, {id: "b"}]]) {
    const polish = labels("pl", selected);
    const english = labels("en", selected);
    assert.equal(
      polish.some(text => keyLike.test(text)),
      false,
      polish.join(" | "),
    );
    assert.equal(polish.filter(text => english.includes(text)).length, 0);
  }
  assert.ok(labels("en", []).includes("Close tab"));
  assert.ok(labels("en", [{id: "a"}, {id: "b"}]).includes("Copy selected tabs as Markdown"));
  assert.ok(labels("pl", []).includes("Zamknij kartę"));
});

test("tab ages and dates follow the UI language", () => {
  const sandbox = pageContext({document: {createElement: () => ({dataset: {}})}}, "pl");
  vm.runInContext(read("tab-age.js"), sandbox);
  const run = code => vm.runInContext(code, sandbox);
  assert.deepEqual(
    [0, 5, 180, 2880].map(minutes => run(`ageLabel(0, ${minutes * 60000})`)),
    ["teraz", "5 min", "3 h", "2 d."],
  );
  const badge = run(`tabAge({openedAt: ${Date.UTC(2026, 0, 1, 9)}}, ${Date.UTC(2026, 0, 1, 12)})`);
  assert.match(badge.title, /^Otwarto .*2026.*\(3 godziny temu\)$/);
});

test("the local socket keeps English-only error replies", async () => {
  const h = loadBackground(createFirefox());
  assert.deepEqual(await h.socket("tab.explode"), {
    ok: false,
    error: "This socket accepts paired read-only requests and supported action requests only.",
  });
  assert.deepEqual(await h.request("context.get", {contextId: "missing"}), {
    ok: false,
    error: "Context not found.",
    code: "contextNotFound",
    params: [],
  });
});

test("the fake i18n follows Firefox's fallback and substitution rules", () => {
  const i18n = fakeI18n("pl");
  assert.equal(i18n.getMessage("SETTINGSTITLE"), "Ustawienia");
  assert.equal(i18n.getMessage("missingKey"), "");
  assert.equal(i18n.getMessage("sidebarSaved", ["A $1 B"]), "Zapisano „A $1 B”.");
});

test("the event log translates stored failures while socket receipts stay English", async () => {
  const firefox = createFirefox({
    storage: {
      "actionAccess.v1": {
        id: "a".repeat(32),
        digest: "d",
        state: "failed",
        steps: [],
        snapshots: [],
        completed: 0,
        total: 1,
        approvedAt: "2026-01-01T00:00:00.000Z",
        expiresAt: 0,
        error:
          'Tabs changed in "Work". Submit a new request. The current step may have partially completed. Do not repeat it without inspecting the contexts.',
        errorCode: "tabsChangedIn",
        errorParams: ["Work"],
      },
    },
  });
  const h = loadBackground(firefox);
  const [entry] = await h.call("actionSettings", {actionSettings: "history"});
  assert.deepEqual([entry.errorCode, [...entry.errorParams]], ["tabsChangedIn", ["Work"]]);
  const receipt = await h.call("actionResponse", firefox.storage["actionAccess.v1"]);
  assert.equal(receipt.errorCode, undefined);
  assert.equal(receipt.error, firefox.storage["actionAccess.v1"].error);

  const sandbox = pageContext(
    {
      document: {getElementById: () => ({children: []})},
      browser: {runtime: {sendMessage: () => new Promise(() => {})}, storage: {onChanged: {addListener() {}}}},
      setTimeout: () => 0,
      clearTimeout() {},
    },
    "pl",
  );
  vm.runInContext(read("events.js"), sandbox);
  sandbox.entry = JSON.parse(JSON.stringify(entry));
  assert.equal(
    vm.runInContext("eventError(entry)", sandbox),
    "Karty w „Work” się zmieniły. Wyślij nowe żądanie. Bieżący krok mógł zostać wykonany częściowo. Nie powtarzaj go bez sprawdzenia kontekstów.",
  );
  sandbox.entry = {state: "failed", error: "Firefox said no"};
  assert.equal(vm.runInContext("eventError(entry)", sandbox), "Firefox said no");
});

// A title from a website or a name from the user cannot reorder the words around it, in any message and wherever the
// message is shown (#390).
test("every message keeps the marks of a title inside it, and reads right-to-left ones in their own direction", () => {
  const sandbox = pageContext({});
  const t = (key, ...subs) => {
    sandbox.args = [key, subs];
    return vm.runInContext("t(...args)", sandbox);
  };
  assert.equal(
    t("paletteDeleteTitle", "Budget 2 (draft)"),
    "Permanently delete “Budget 2 (draft)”?",
    "plain text stays",
  );
  assert.equal(t("paletteDeleteTitle", "Budget\u202e\u200f?eteled\u2066\u0007"), "Permanently delete “Budget?eteled”?");
  assert.equal(t("paletteDeleteTitle", "Two\nlines\u2028here"), "Permanently delete “Two lines here”?");
  assert.equal(t("paletteDeleteTitle", "תקציב 2027 (טיוטה)"), "Permanently delete “\u2068תקציב 2027 (טיוטה)\u2069”?");
  assert.equal(t("paletteRenameTitle", "می‌خواهم 👩‍💻"), "Rename “\u2068می‌خواهم 👩‍💻\u2069”", "joiners stay");
  // A message inside another one keeps what it isolated, and a stray end cannot close it early.
  const inner = t("paletteUnder", "תקציב 3");
  assert.equal(t("sidebarRowWithHidden", inner, "2 hidden"), "\u2068under “\u2068תקציב 3\u2069”\u2069, 2 hidden");
  assert.equal(t("paletteRenameTitle", "\u2069ב\u2068"), "Rename “\u2068ב\u2069”");
  // Numbers and the marks that pages fill in themselves are left alone.
  assert.equal(t("paletteRenameTitle", "{0}"), "Rename “{0}”");
  assert.equal(t("paletteRenameTitle", "\ue000"), "Rename “\ue000”");
  assert.equal(
    vm.runInContext('tp("paletteRemovedSavedTabs", 2, "עבודה")', sandbox),
    "Removed 2 tabs from “\u2068עבודה\u2069”.",
  );
  assert.equal(
    vm.runInContext('joinTexts(["תקציב 2027", "", undefined, "5 min", "Work\u202e"])', sandbox),
    "\u2068תקציב 2027\u2069 · 5 min · Work",
  );
});

test("texts about tools say tool, not client or CLI (#398)", () => {
  // Tools read the first ones, whose word is the API's. The others name the command itself, or are words to search for.
  const kept =
    /^(error_api\w+|extensionDescription|commandConnectLocalClientsDetail(NoAlfred)?|commandToolsKeywords|optionsToolsKeywords)$/;
  for (const [locale, word] of [
    ["en", /\bclients?\b|\bCLI\b/i],
    ["pl", /klien[tc]|\bCLI\b/i],
  ]) {
    const found = Object.entries(readMessages(locale)).filter(([key, {message}]) => {
      const text = message.replace(/\$\w+\$/g, "");
      return word.test(text) && !kept.test(key);
    });
    assert.deepEqual(found, [], locale);
  }
});
