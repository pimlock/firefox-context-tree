"use strict";

// On Windows and Linux, Alt with the underlined letter of a Firefox menu opens that menu, with or without Shift, also
// while the menu bar is hidden, and an extension with the same key does not get it. The letters depend on Firefox's
// language, spelled here as browser.i18n.getUILanguage() returns it: es-ES has another letter than es-MX.
//
// Letters of our default keys -> the languages Firefox ships in which the letter opens a menu.
// Source: browser/browser/menubar.ftl in mozilla-l10n/firefox-l10n at 56736c8b57a6592bd5c74598672e0ca936532430.
// To update, run `node scripts/firefox-menu-keys.mjs` and put its result and commit here.
const FIREFOX_MENU_KEYS = {
  J: ["et", "fur", "ms", "xh"],
  K: ["ach", "af", "az", "ff", "fi", "hu", "is", "sq", "uz"],
  L: ["af", "br", "de", "eo", "eu", "ff", "ga-IE", "lv", "nl"],
  U: ["ach", "af", "an", "da", "es-ES", "ga-IE", "lt", "oc", "pt-BR", "pt-PT", "rm", "sk", "sl", "xh"],
};

// The shortcuts, in browser.commands' format, that open a Firefox menu instead.
function menuShortcuts(shortcuts, language, os) {
  if (os === "mac") return [];
  return shortcuts.filter(shortcut => {
    const letter = /^(?:Shift\+)?Alt\+(?:Shift\+)?([A-Z])$/.exec(shortcut ?? "")?.[1];
    return FIREFOX_MENU_KEYS[letter]?.includes(language) === true;
  });
}
