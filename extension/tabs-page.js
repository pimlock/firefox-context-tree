"use strict";

// The "Your tabs" page: counts, sites with the most tabs, pages open more than once, and the breakdown of a known
// site, whose name is the address hash (tabs.html#github.com). Needs i18n.js, tab-stats.js and tab-counts.js.

const $ = id => document.getElementById(id);
const SITES_SHOWN = 10;
const GROUP_TITLES = {
  repository: () => t("yourTabsByRepository"),
  kind: () => t("yourTabsByKind"),
};
const KIND_LABELS = {
  pullRequests: () => t("yourTabsKindPullRequests"),
  issues: () => t("yourTabsKindIssues"),
  code: () => t("yourTabsKindCode"),
  documents: () => t("yourTabsKindDocuments"),
  spreadsheets: () => t("yourTabsKindSpreadsheets"),
  presentations: () => t("yourTabsKindPresentations"),
  forms: () => t("yourTabsKindForms"),
  other: () => t("yourTabsKindOther"),
};
// Undefined until the open tabs have been read, and again after a read failed.
let openTabs;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// A row of a bar chart: name, bar, count. With `href`, the row is a link to the breakdown.
function barRow(label, count, max, href) {
  const item = element("li");
  const row = element(href ? "a" : "div", "tab-bar");
  if (href) {
    row.href = href;
    row.setAttribute("aria-label", t("yourTabsSiteDetails", [label, tp("yourTabsOpenCount", count)]));
  }
  const track = element("span", "tab-bar-track");
  track.setAttribute("aria-hidden", "true");
  const bar = element("span");
  bar.style.width = `${(count / max) * 100}%`;
  track.append(bar);
  const arrow = element("span", href ? "chevron" : "");
  arrow.setAttribute("aria-hidden", "true");
  row.append(
    element("span", "tab-bar-name", label),
    track,
    element("span", "tab-bar-count", formatNumber(count)),
    arrow,
  );
  item.append(row);
  return item;
}

function duplicateRow(page) {
  const item = element("li", "row");
  const text = element("span", "row-text");
  const where = [page.site, tp("yourTabsCopies", page.tabs), tp("yourTabsCopiesWindows", page.windows)];
  text.append(element("strong", "", page.title), element("span", "description", where.filter(Boolean).join(" · ")));
  item.append(text);
  return item;
}

function showOverview(stats) {
  showTabCounts($("tab-counts"), stats);
  const sites = stats.sites.slice(0, SITES_SHOWN);
  const most = Math.max(1, ...sites.map(row => row.count));
  $("tabs-sites").replaceChildren(
    ...sites.map(row => barRow(row.site, row.count, most, row.known ? `#${row.site}` : undefined)),
  );
  const elsewhere = stats.open - sites.reduce((sum, row) => sum + row.count, 0);
  $("tabs-sites-empty").hidden = sites.length > 0;
  $("tabs-sites-more").hidden = elsewhere === 0 || sites.length === 0;
  $("tabs-sites-more").textContent = tp("yourTabsElsewhere", elsewhere);
  $("tabs-duplicates").replaceChildren(...stats.duplicatePages.map(duplicateRow));
  $("tabs-duplicates-empty").hidden = stats.duplicatePages.length > 0;
}

function showSite(breakdown) {
  $("tabs-site-heading").textContent = t("yourTabsSiteHeading", [
    breakdown.site,
    tp("yourTabsOpenCount", breakdown.count),
  ]);
  $("tabs-site-groups").replaceChildren(
    ...breakdown.groups.map(group => {
      const section = element("section");
      const list = element("ul", "tab-bars");
      list.setAttribute("role", "list");
      const most = Math.max(1, ...group.rows.map(row => row.count));
      const label = name => (group.named ? (name ?? t("yourTabsNoRepository")) : KIND_LABELS[name]());
      list.append(...group.rows.map(row => barRow(label(row.name), row.count, most)));
      const card = element("div", "card");
      card.append(list);
      section.append(element("h3", "", GROUP_TITLES[group.id]()), card);
      return section;
    }),
  );
}

// The breakdown the address asks for, while that site still has open tabs.
function requestedBreakdown() {
  let site;
  try {
    site = decodeURIComponent(location.hash.slice(1));
  } catch {
    return null;
  }
  const breakdown = siteBreakdown(site, openTabs);
  return breakdown?.count ? breakdown : null;
}

function render() {
  const breakdown = requestedBreakdown();
  if (breakdown) showSite(breakdown);
  else showOverview(tabStats(openTabs, Date.now()));
  $("tabs-status").textContent = "";
  $("tabs-overview").hidden = Boolean(breakdown);
  $("tabs-site").hidden = !breakdown;
  return breakdown;
}

let shownSite = "";
window.addEventListener("hashchange", () => {
  if (!openTabs) return;
  const breakdown = render();
  if (breakdown) $("tabs-site-heading").focus();
  else [...$("tabs-sites").querySelectorAll("a")].find(link => link.hash === `#${shownSite}`)?.focus();
  shownSite = breakdown?.site ?? "";
  window.scrollTo(0, 0);
});

watchOpenTabs(
  tabs => {
    openTabs = tabs;
    shownSite = render()?.site ?? "";
  },
  () => {
    openTabs = undefined;
    $("tabs-overview").hidden = true;
    $("tabs-site").hidden = true;
    $("tabs-status").textContent = t("yourTabsLoadFailed");
  },
  {titles: true},
);
