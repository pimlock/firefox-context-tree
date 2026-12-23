"use strict";

// On Windows and Linux, Alt with the underlined letter of a Firefox menu opens that menu, with or without Shift, also
// while the menu bar is hidden, and an extension with the same key does not get it. The letters depend on Firefox's
// language, spelled here as browser.i18n.getUILanguage() returns it: es-ES has other letters than es-MX.
//
// Letter -> the languages Firefox ships in which it opens a menu. From menubar.ftl in
// mozilla-firefox/firefox (English) at 7126cdcb52a1a16f49217e9fbaab8791fe364406 and
// mozilla-l10n/firefox-l10n (all others) at 56736c8b57a6592bd5c74598672e0ca936532430.
// To update, run `node scripts/firefox-menu-keys.mjs` and put its rows and commits here.
const FIREFOX_MENU_KEYS = {
  A: "ach ast az ca ca-valencia cs de es-AR es-CL es-ES es-MX et fr ga-IE gl ia id it kab lij lt ms nl oc pt-BR rm sc sv-SE tr uz",
  B: "af bn bs da de dsb en-CA en-GB en-US et ff fy-NL gn gu-IN hi-IN hr hsb id is ja km kn ko lij mr ms my nb-NO ne-NP nl nn-NO pa-IN ro sco si skr son sv-SE ta te tl trs ur vi xh zh-CN zh-TW",
  C: "an cy de dsb fur ga-IE gd ia it lij pl rm sc",
  D: "az de dsb eo fy-NL hr hsb lv rm sl tr",
  E: "af an ast bn br bs ca ca-valencia en-CA en-GB en-US eo es-AR es-CL es-ES es-MX eu fr fur fy-NL ga-IE gd gl gn gu-IN hi-IN hr hu id is it ja km kn ko mr ms my nb-NO ne-NP nn-NO oc pa-IN pl pt-BR pt-PT ro sco si skr szl ta te tl trs ur vi zh-CN zh-TW",
  F: "an ast az bn bs ca ca-valencia cy da en-CA en-GB en-US et eu ff fr fur gd gl gn gu-IN hi-IN hu ia is it ja kab km kn ko lij lt mr ms my nb-NO ne-NP nn-NO oc pa-IN pt-BR pt-PT ro sat sco si skr son sq ta te tl trs ur uz vi zh-CN zh-TW",
  G: "ach az cy hr lv nl sc son tr",
  H: "af bn cs cy da de dsb en-CA en-GB en-US eo es-AR es-CL es-MX eu fa ff fr fy-NL ga-IE gd gl gu-IN hi-IN hsb is ja km kn ko mr my nb-NO ne-NP nl nn-NO pa-IN pl pt-BR ro sat sco si sk skr sq sv-SE ta te trs ur vi xh zh-CN zh-TW",
  I: "cak da eo eu ga-IE gd ia kab lij pt-PT sc xh",
  J: "et fur ms xh",
  K: "ach af az ff fi hu is sq uz",
  L: "af br de eo eu ff ga-IE lv nl",
  M: "ast es-AR es-CL es-ES es-MX eu ff fi fr gl hu ia id it kab oc pt-PT rm sc sl sq tr",
  N: "ach br ca ca-valencia cak cs dsb fi fr hsb hu id pl sk sq szl",
  O: "br cs cy fi fr ia pl sk sl sv-SE",
  P: "ach af an ast az bn br bs ca ca-valencia cak cs cy da de dsb en-CA en-GB en-US eo es-AR es-CL es-ES es-MX et eu ff fi fr fur fy-NL ga-IE gd gl gn gu-IN hi-IN hr hsb hu hy-AM ia id it ja km kn ko lij lt lv mk mr ms my nb-NO ne-NP nl nn-NO oc pa-IN pl pt-BR pt-PT rm ro sat sc sco si sk skr sl son sq sv-SE szl ta te tl tr trs ur uz vi xh zh-CN zh-TW",
  R: "az br ca ca-valencia da dsb eo et id kab lt lv nb-NO nn-NO sk sv-SE tr uz",
  S: "af an ast bn br bs ca ca-valencia cs en-CA en-GB en-US es-CL es-ES fi fur fy-NL gd gn gu-IN hi-IN hr hu is it ja km kn ko lij lv mr my nb-NO ne-NP nn-NO oc pa-IN rm ro sc sco si sk skr sq sv-SE szl ta te tl trs ur vi zh-CN zh-TW",
  T: "an bn bs cak cy en-CA en-GB en-US es-AR es-CL es-ES es-MX et eu ff fi gl gn gu-IN hi-IN hr hsb id ja kab km kn ko lij lt mr my ne-NP pa-IN pt-PT ro sat sco si skr son ta te tl trs ur uz vi zh-CN zh-TW",
  U: "ach af an da es-ES ga-IE lt oc pt-BR pt-PT rm sk sl xh",
  V: "an ast bn ca ca-valencia cs da en-CA en-GB en-US eo es-AR es-CL es-ES es-MX et fur gl gn gu-IN hi-IN ia is it ja km kn ko lv mr my nb-NO ne-NP nn-NO pa-IN pt-BR pt-PT rm ro sc sco si skr sl sv-SE ta te trs ur vi zh-CN zh-TW",
  W: "br fy-NL nl pl",
  X: "de nl pt-BR uz",
  Y: "ach cak es-AR es-MX fi fy-NL tr uz",
  Z: "cs hsb hu pl sk sl szl tr",
};

// Whether a shortcut, in browser.commands' format, opens a Firefox menu instead of running its command.
function opensFirefoxMenu(shortcut, mac, language = browser.i18n.getUILanguage()) {
  if (mac) return false;
  const letter = /^(?:Shift\+)?Alt\+(?:Shift\+)?([A-Z])$/.exec(shortcut ?? "")?.[1];
  return FIREFOX_MENU_KEYS[letter]?.split(" ").includes(language) === true;
}
