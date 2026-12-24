"use strict";

// Counts for the "Your tabs" page and Settings' Home, from the open tabs the background lists with "tab.overview":
// {windowId, url, title, failed, discarded, openedAt}. Everything is read from tab addresses; no site is contacted.

const NEW_TAB_DAYS = 7;
const BLANK_PAGES = new Set(["", "about:blank", "about:newtab", "about:home"]);

// First path segments on github.com that are GitHub's own pages, not an owner.
const GITHUB_PAGES = new Set(
  (
    "about account apps codespaces collections contact copilot customer-stories dashboard discussions enterprise " +
    "events explore features issues login logout marketplace new notifications organizations orgs pricing pulls " +
    "readme resources search security sessions settings signup site solutions sponsors stars team topics trending " +
    "users watching"
  ).split(" "),
);
const GITHUB_CODE = new Set(["tree", "blob", "blame", "commit", "commits", "compare", "branches", "tags", "find"]);
const GITHUB_KINDS = new Map([
  ["pull", "pullRequests"],
  ["pulls", "pullRequests"],
  ["issues", "issues"],
]);
const GOOGLE_DOCS_KINDS = new Map([
  ["document", "documents"],
  ["spreadsheets", "spreadsheets"],
  ["presentation", "presentations"],
  ["forms", "forms"],
]);

function githubPage(segments) {
  const inRepository = segments.length >= 2 && !GITHUB_PAGES.has(segments[0]);
  const section = segments[inRepository ? 2 : 0];
  const code = inRepository && (section === undefined || GITHUB_CODE.has(section));
  return {
    // GitHub ignores case in owner and repository names.
    repository: inRepository ? `${segments[0]}/${segments[1]}`.toLowerCase() : null,
    kind: GITHUB_KINDS.get(section) ?? (code ? "code" : "other"),
  };
}

// Sites with a deeper breakdown: each group names what it counts, and `of` reads that from a tab's path segments.
// A group's `named` values are shown as they are (null: none); the others are kinds the page has a label for.
const KNOWN_SITES = {
  "github.com": [
    {id: "repository", named: true, of: segments => githubPage(segments).repository},
    {id: "kind", of: segments => githubPage(segments).kind},
  ],
  "docs.google.com": [{id: "kind", of: segments => GOOGLE_DOCS_KINDS.get(segments[0]) ?? "other"}],
};

// The site of a web page, without "www." and with its port if it has one, or null for a page that is not on the web (about:, file:, extension pages).
function tabSite(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) return null;
  return parsed.host.replace(/^www\./, "");
}

function hasBreakdown(site) {
  return Object.hasOwn(KNOWN_SITES, site);
}

// [{name, count}], most tabs first, then by name. A null name sorts last among equals.
function rankedCounts(names) {
  const counts = new Map();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return Array.from(counts, ([name, count]) => ({name, count})).sort(
    (a, b) =>
      b.count - a.count || (a.name === null) - (b.name === null) || String(a.name).localeCompare(String(b.name)),
  );
}

function tabStats(tabs, now) {
  const pages = new Map();
  for (const tab of tabs) {
    if (BLANK_PAGES.has(tab.url ?? "")) continue;
    const copies = pages.get(tab.url) ?? [];
    copies.push(tab);
    pages.set(tab.url, copies);
  }
  const duplicatePages = [...pages.values()]
    .filter(copies => copies.length > 1)
    .map(copies => {
      const {url} = copies[0];
      // A copy that loaded has the page's latest title. A failed one without a known title has the address.
      const named = copies.find(tab => !tab.failed) ?? copies.find(tab => tab.title !== url) ?? copies[0];
      return {
        url,
        title: named.title || url,
        ...(named.failed && {failed: true}),
        site: tabSite(url),
        tabs: copies.length,
        windows: new Set(copies.map(tab => tab.windowId)).size,
      };
    })
    .sort((a, b) => b.tabs - a.tabs || a.title.localeCompare(b.title));
  const sites = rankedCounts(tabs.map(tab => tabSite(tab.url)).filter(Boolean)).map(({name, count}) => ({
    site: name,
    count,
    known: hasBreakdown(name),
  }));
  return {
    open: tabs.length,
    windows: new Set(tabs.map(tab => tab.windowId)).size,
    loaded: tabs.filter(tab => !tab.discarded).length,
    newThisWeek: tabs.filter(
      tab => Number.isFinite(tab.openedAt) && tab.openedAt > 0 && now - tab.openedAt < NEW_TAB_DAYS * 86400000,
    ).length,
    duplicates: duplicatePages.reduce((sum, page) => sum + page.tabs - 1, 0),
    duplicatePages,
    sites,
  };
}

// The breakdown of a known site's open tabs: {site, count, groups: [{id, named, rows: [{name, count}]}]}, or null.
function siteBreakdown(site, tabs) {
  if (!hasBreakdown(site)) return null;
  const paths = tabs
    .filter(tab => tabSite(tab.url) === site)
    .map(tab => new URL(tab.url).pathname.split("/").filter(Boolean));
  return {
    site,
    count: paths.length,
    groups: KNOWN_SITES[site].map(({id, named = false, of}) => ({id, named, rows: rankedCounts(paths.map(of))})),
  };
}
