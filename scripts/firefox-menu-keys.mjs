#!/usr/bin/env node
// Prints the table in extension/menu-keys.js from Firefox's own texts and translations:
//   node scripts/firefox-menu-keys.mjs [FIREFOX_COMMIT L10N_COMMIT]    default: the newest of each
// The commits are of mozilla-firefox/firefox (English, and the list of languages) and mozilla-l10n/firefox-l10n.

const FIREFOX = "mozilla-firefox/firefox";
const L10N = "mozilla-l10n/firefox-l10n";
// The menu bar's menus. Firefox shows Profiles only while its profiles feature is on, as it is by default. The Window
// menu is only on macOS.
const MENUS = ["file", "edit", "view", "history", "bookmarks-menu", "profiles-menu", "tools", "help"];

async function text(url) {
  const reply = await fetch(url);
  if (!reply.ok) throw new Error(`${reply.status} ${url}`);
  return reply.text();
}
const raw = (repository, commit, path) => text(`https://raw.githubusercontent.com/${repository}/${commit}/${path}`);
const newest = async repository =>
  JSON.parse(await text(`https://api.github.com/repos/${repository}/commits?per_page=1`))[0].sha;

// Each menu's letter. A menu that is not translated has none here.
function menuLetters(ftl) {
  return MENUS.map(menu => {
    const message = new RegExp(`^menu-${menu} =.*\\n(?:[ \\t]+.*\\n?)*`, "m").exec(ftl)?.[0];
    return message && (/\.accesskey = (\S)/.exec(message)?.[1] ?? "");
  });
}

const [firefox = await newest(FIREFOX), l10n = await newest(L10N)] = process.argv.slice(2);
const english = menuLetters(await raw(FIREFOX, firefox, "browser/locales/en-US/browser/menubar.ftl"));
if (!english.every(Boolean)) throw new Error("A menu has no letter in English: did the names in menubar.ftl change?");
const shipped = (await raw(FIREFOX, firefox, "browser/locales/shipped-locales")).split(/\s+/).filter(Boolean);
const table = {};
// ja-JP-mac is Japanese for macOS, where menus have no letters.
for (const language of shipped.filter(name => name !== "ja-JP-mac").sort()) {
  const own =
    language === "en-US" ? english : menuLetters(await raw(L10N, l10n, `${language}/browser/browser/menubar.ftl`));
  // Firefox shows an untranslated menu in English. Shortcuts can only have the letters A to Z.
  const letters = own.map((letter, index) => letter ?? english[index]).filter(letter => /^[a-z]$/i.test(letter));
  for (const letter of new Set(letters.map(item => item.toUpperCase()))) {
    table[letter] ??= [];
    table[letter].push(language);
  }
}
console.log(`// Firefox ${firefox}\n// Translations ${l10n}`);
for (const letter of Object.keys(table).sort()) console.log(`  ${letter}: "${table[letter].join(" ")}",`);
