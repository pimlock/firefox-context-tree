#!/usr/bin/env node
// Prints the table in extension/menu-keys.js from Firefox's translation files:
//   node scripts/firefox-menu-keys.mjs [COMMIT]    a commit of mozilla-l10n/firefox-l10n; default: the newest
// It covers the letters of the default keys in extension/manifest.json and the languages that Firefox ships.
import {readFileSync} from "node:fs";

const L10N = "mozilla-l10n/firefox-l10n";
const SHIPPED = "https://raw.githubusercontent.com/mozilla-firefox/firefox/main/browser/locales/shipped-locales";
// The menu bar's menus. The Profiles menu is hidden unless the user has several profiles.
const MENUS = /^menu-(?:file|edit|view|history|bookmarks-menu|tools|help) =.*\n(?:[ \t]+.*\n?)*/gm;

async function text(url) {
  const reply = await fetch(url);
  if (!reply.ok) throw new Error(`${reply.status} ${url}`);
  return reply.text();
}

const commit =
  process.argv[2] ?? JSON.parse(await text(`https://api.github.com/repos/${L10N}/commits?per_page=1`))[0].sha;
const {commands} = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"));
const letters = new Set(Object.values(commands).map(command => command.suggested_key.default.split("+").at(-1)));
const table = Object.fromEntries([...letters].sort().map(letter => [letter, []]));

for (const language of (await text(SHIPPED)).split(/\s+/).filter(name => name && name !== "en-US")) {
  const file = await text(
    `https://raw.githubusercontent.com/${L10N}/${commit}/${language}/browser/browser/menubar.ftl`,
  );
  const menus = file.match(MENUS) ?? [];
  if (!menus.length) throw new Error(`No menus found for ${language}: did the names in menubar.ftl change?`);
  const keys = menus.map(menu => /\.accesskey = (\S)/.exec(menu)?.[1].toUpperCase());
  for (const letter of letters) if (keys.includes(letter)) table[letter].push(language);
}
console.log(`// ${commit}`);
for (const [letter, languages] of Object.entries(table)) console.log(`  ${letter}: ${JSON.stringify(languages)},`);
