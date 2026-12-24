"use strict";

// Translation helpers for Context Tree's pages. A classic script with no build
// step (ADR 0003): load it first in every page. Messages live in
// _locales/<lang>/messages.json and are read with browser.i18n.getMessage.
//
// Markup: data-i18n fills the text, and data-i18n-title, data-i18n-aria-label
// and data-i18n-placeholder fill those attributes. data-i18n-keywords fills
// data-keywords, the words that find a block in Settings' search.
// Script: t(key, subs) returns a message, tp(key, count, subs) picks the plural
// form, and the format helpers use the browser's UI language.

// Dates and numbers follow the browser's language. Text and plural rules follow the translation
// Firefox picked, which falls back to English when the browser's language has no translation.
const uiLanguage = browser.i18n.getUILanguage();
const messageLanguage = browser.i18n.getMessage("localeCode") || uiLanguage;
const i18nPluralRules = new Intl.PluralRules(messageLanguage);
const i18nNumberFormat = new Intl.NumberFormat(uiLanguage);
const I18N_ATTRIBUTES = {
  "data-i18n-title": "title",
  "data-i18n-aria-label": "aria-label",
  "data-i18n-placeholder": "placeholder",
  "data-i18n-keywords": "data-keywords",
};

// Letters written from right to left: Hebrew, Arabic and the scripts beside them in Unicode.
const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
const [ISOLATE, END_ISOLATE] = ["\u2068", "\u2069"];

// Whether each start of an isolated part has its end, as in a message that is put into another one.
function isolatesMatch(text) {
  let open = 0;
  for (const char of text) {
    if (char === ISOLATE) open++;
    if (char === END_ISOLATE && --open < 0) return false;
  }
  return open === 0;
}

// A text to put among our own words: a title, a name, an address. Websites, tools and the user write them, so the marks
// that reorder text go. One with right-to-left letters reads in its own direction, and leaves the words around it theirs.
function isolated(text) {
  const line = text.replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/gu, " ");
  const kept = isolatesMatch(line) ? /(?![\u2068\u2069])[\p{Cc}\p{Bidi_Control}]/gu : /[\p{Cc}\p{Bidi_Control}]/gu;
  const plain = line.replace(kept, "");
  return RIGHT_TO_LEFT.test(plain) ? ISOLATE + plain + END_ISOLATE : plain;
}

// Texts beside each other on one line, without the empty ones.
function joinTexts(texts) {
  return texts
    .filter(Boolean)
    .map(text => isolated(String(text)))
    .join(" · ");
}

function messageSubstitutions(subs) {
  return (Array.isArray(subs) ? subs : [subs]).map(value => isolated(String(value ?? "")));
}

// Returns the message for `key`, with each of `subs` isolated, or the key itself so a missing message is visible.
function t(key, subs = []) {
  return browser.i18n.getMessage(key, messageSubstitutions(subs)) || key;
}

// Plural messages have one key per CLDR category: key_one, key_few, key_many, key_other …
// The formatted count is $1; `subs` follow as $2, $3 ….
function tp(key, count, subs = []) {
  const values = [i18nNumberFormat.format(count), ...messageSubstitutions(subs)];
  return (
    browser.i18n.getMessage(`${key}_${i18nPluralRules.select(count)}`, values) ||
    browser.i18n.getMessage(`${key}_other`, values) ||
    key
  );
}

// Translates a background error or warning code (see errors.js). A number as the first param is a count, which picks the
// plural form. Firefox logs an error for every key it does not find, so this looks up only the form the message has.
// Falls back to the English text the background sent.
function codedMessage(code, params = [], fallback = "") {
  if (typeof code !== "string" || !/^\w+$/.test(code)) return fallback;
  const key = `error_${code}`;
  const [count, ...rest] = params;
  const message = typeof count === "number" ? tp(key, count, rest) : t(key, params);
  return message === key ? fallback : message;
}

// The message for a failed reply: {ok: false, error, code?, params?}.
function replyError(reply) {
  return codedMessage(reply?.code, reply?.params, reply?.error ?? "");
}

// What a website or a tool wrote, without the marks that reorder text and without control characters.
function plainLines(text) {
  return (text ?? "").replace(/\p{Bidi_Control}|(?![\n\t])\p{Cc}/gu, "");
}

// The same on one line, for a title, a name or a reason.
function plainText(text) {
  return plainLines((text ?? "").replace(/\s+/gu, " ")).trim();
}

// The params of an error that a batch stopped with, for codedMessage. They can be titles and names.
function plainParams(params = []) {
  return params.map(value => (typeof value === "string" ? plainText(value) : value));
}

// Adds a message to an element, with an element for each of `names` in place of its {0}, {1} …. There a right-to-left
// name reads right, and no name changes how our own words around it read.
function appendNamed(element, message, names) {
  const pieces = message.split(/\{(\d)\}/).map((piece, index) => {
    if (index % 2 === 0) return piece;
    const name = document.createElement("bdi");
    name.className = "named";
    name.textContent = plainText(names[piece]);
    return name;
  });
  element.append(...pieces.filter(piece => piece !== ""));
  return element;
}

// Shows a message with names as the element's only text, for a question whose names must not be mistaken for our words.
function showNamed(element, message, ...names) {
  element.replaceChildren();
  return appendNamed(element, message, names);
}

function formatNumber(value) {
  return i18nNumberFormat.format(value);
}

function formatDate(value, options = {dateStyle: "medium", timeStyle: "short"}) {
  return new Intl.DateTimeFormat(uiLanguage, options).format(value);
}

const i18nRelativeTime = new Intl.RelativeTimeFormat(uiLanguage, {numeric: "auto"});

// "5 minutes ago", "yesterday" … in the UI language.
function formatRelativeTime(time, now = Date.now()) {
  const minutes = Math.round((time - now) / 60000);
  if (Math.abs(minutes) < 60) return i18nRelativeTime.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return i18nRelativeTime.format(hours, "hour");
  return i18nRelativeTime.format(Math.round(hours / 24), "day");
}

function localizePage(root = document) {
  for (const element of root.querySelectorAll("[data-i18n]")) element.textContent = t(element.dataset.i18n);
  for (const [data, attribute] of Object.entries(I18N_ATTRIBUTES)) {
    for (const element of root.querySelectorAll(`[${data}]`))
      element.setAttribute(attribute, t(element.getAttribute(data)));
  }
}

if (typeof document !== "undefined" && document.documentElement && typeof document.querySelectorAll === "function") {
  document.documentElement.lang = messageLanguage;
  document.documentElement.dir = browser.i18n.getMessage("@@bidi_dir") || "ltr";
  localizePage();
}
