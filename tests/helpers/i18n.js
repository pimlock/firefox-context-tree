"use strict";

// A browser.i18n stand-in that follows Firefox's rules for _locales/<lang>/messages.json:
// keys are case-insensitive, named $placeholders$ resolve to their content, then $1 … $9 take the
// substitutions, and a key missing from the locale falls back to default_locale (en).

const {readFileSync, readdirSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");

const EXTENSION = join(__dirname, "..", "..", "extension");
const LOCALES = join(EXTENSION, "_locales");
const DEFAULT_LOCALE = JSON.parse(readFileSync(join(EXTENSION, "manifest.json"), "utf8")).default_locale;

function localeNames() {
  return readdirSync(LOCALES).sort();
}

function readMessages(locale) {
  return JSON.parse(readFileSync(join(LOCALES, locale, "messages.json"), "utf8"));
}

// The message text with named placeholders replaced by their content ($1 …).
function resolvePlaceholders(entry) {
  const placeholders = Object.fromEntries(
    Object.entries(entry.placeholders ?? {}).map(([name, value]) => [name.toLowerCase(), value.content]),
  );
  return entry.message.replace(/\$([A-Za-z0-9_@]+)\$/g, (match, name) => placeholders[name.toLowerCase()] ?? match);
}

function substitute(text, substitutions) {
  return text.replace(/\$(?:([1-9])|(\$+))/g, (_match, index, dollars) =>
    index ? (substitutions[index - 1] ?? "") : dollars,
  );
}

// `edit` changes a locale's messages first, as chrome/build.mjs does.
function fakeI18n(locale = DEFAULT_LOCALE, edit = messages => messages) {
  const tables = [locale, DEFAULT_LOCALE].map(
    name =>
      new Map(
        Object.entries(edit(readMessages(name), name)).map(([key, entry]) => [
          key.toLowerCase(),
          resolvePlaceholders(entry),
        ]),
      ),
  );
  return {
    getUILanguage: () => locale,
    getMessage(key, substitutions = []) {
      if (key === "@@bidi_dir") return "ltr";
      if (key === "@@ui_locale") return locale;
      const text = tables.map(table => table.get(key.toLowerCase())).find(value => value !== undefined);
      if (text === undefined) return "";
      return substitute(text, [substitutions].flat().map(String));
    },
  };
}

// Gives a page sandbox browser.i18n and loads extension/i18n.js, as every page does first.
function loadI18n(sandbox, locale = DEFAULT_LOCALE) {
  sandbox.browser ??= {};
  sandbox.browser.i18n ??= fakeI18n(locale);
  sandbox.Intl ??= Intl;
  vm.runInContext(readFileSync(join(EXTENSION, "i18n.js"), "utf8"), sandbox, {filename: "i18n.js"});
  return sandbox;
}

// A vm context for page scripts, with i18n.js already loaded.
function pageContext(globals = {}, locale = DEFAULT_LOCALE) {
  return loadI18n(vm.createContext(globals), locale);
}

// The text of a fake element with everything in it, as textContent gives it in a browser.
function fullText(item) {
  return typeof item === "string" ? item : (item.textContent ?? "") + (item.children ?? []).map(fullText).join("");
}

module.exports = {
  fakeI18n,
  fullText,
  loadI18n,
  pageContext,
  localeNames,
  readMessages,
  resolvePlaceholders,
  DEFAULT_LOCALE,
};
