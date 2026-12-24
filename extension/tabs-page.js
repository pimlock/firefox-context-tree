"use strict";

// The "Your tabs" page: counts, sites with the most tabs, pages open more than once, and the breakdown of a known
// site, whose name is the address hash (tabs.html#github.com). Needs i18n.js, tab-failed.js, tab-stats.js and
// tab-counts.js.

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

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

// Shows `rows` as the children of `parent`. A row that is shown already, by its key, keeps its element, and the element
// with the focus is never moved, because moving it would drop the focus.
function syncRows(parent, rows, keyOf, build, update) {
  const shown = new Map(Array.from(parent.children, node => [node.rowKey, node]));
  const nodes = rows.map(row => {
    const key = keyOf(row);
    const node = shown.get(key) ?? build(row);
    node.rowKey = key;
    update(node, row);
    return node;
  });
  for (const node of shown.values()) if (!nodes.includes(node)) node.remove();
  const focused = nodes.findIndex(node => node.contains(document.activeElement));
  const fixed = focused < 0 ? nodes.length : focused;
  for (let index = fixed - 1; index >= 0; index--) {
    const next = nodes[index + 1] ?? null;
    if (nodes[index].parentNode !== parent || nodes[index].nextSibling !== next)
      parent.insertBefore(nodes[index], next);
  }
  for (let index = fixed + 1; index < nodes.length; index++) {
    if (nodes[index - 1].nextSibling !== nodes[index]) parent.insertBefore(nodes[index], nodes[index - 1].nextSibling);
  }
}

// A row of a bar chart: name, bar, count. With `href`, the row is a link to the breakdown.
function buildBarRow({label, href}) {
  const item = element("li");
  const row = element(href ? "a" : "div", "tab-bar");
  if (href) row.href = href;
  const track = element("span", "tab-bar-track");
  track.setAttribute("aria-hidden", "true");
  track.append(element("span"));
  const arrow = element("span", href ? "chevron" : "");
  arrow.setAttribute("aria-hidden", "true");
  row.append(element("span", "tab-bar-name", label), track, element("span", "tab-bar-count"), arrow);
  item.append(row);
  return item;
}

function updateBarRow(item, {label, count, href}, most) {
  const row = item.firstElementChild;
  const [, track, number] = row.children;
  if (href) row.setAttribute("aria-label", t("yourTabsSiteDetails", [label, tp("yourTabsOpenCount", count)]));
  track.firstElementChild.style.width = `${(count / most) * 100}%`;
  setText(number, formatNumber(count));
}

function showBars(list, rows) {
  const most = Math.max(1, ...rows.map(row => row.count));
  syncRows(
    list,
    rows,
    row => row.label,
    buildBarRow,
    (item, row) => updateBarRow(item, row, most),
  );
}

function buildDuplicateRow() {
  const item = element("li", "row");
  const text = element("span", "row-text");
  text.append(element("strong"), element("span", "description"));
  item.append(text);
  return item;
}

function updateDuplicateRow(item, page) {
  const [title, where] = item.firstElementChild.children;
  const copies = [page.site, tp("yourTabsCopies", page.tabs), tp("yourTabsCopiesWindows", page.windows)];
  // The mark goes with the text, so that a change of either draws both.
  const shown = JSON.stringify([page.title, page.failed]);
  if (item.shownPage !== shown) {
    item.shownPage = shown;
    title.replaceChildren(...[failedMark(page), element("bdi", "", page.title)].filter(Boolean));
  }
  setText(where, copies.filter(Boolean).join(" · "));
}

function showOverview(stats) {
  showTabCounts($("tab-counts"), stats);
  const sites = stats.sites.slice(0, SITES_SHOWN);
  showBars(
    $("tabs-sites"),
    sites.map(({site, count, known}) => ({label: site, count, href: known ? `#${site}` : undefined})),
  );
  const elsewhere = stats.open - sites.reduce((sum, row) => sum + row.count, 0);
  $("tabs-sites-empty").hidden = sites.length > 0;
  $("tabs-sites-more").hidden = elsewhere === 0 || sites.length === 0;
  $("tabs-sites-more").textContent = tp("yourTabsElsewhere", elsewhere);
  syncRows($("tabs-duplicates"), stats.duplicatePages, page => page.url, buildDuplicateRow, updateDuplicateRow);
  $("tabs-duplicates-empty").hidden = stats.duplicatePages.length > 0;
}

function buildGroup(group) {
  const section = element("section");
  const list = element("ul", "tab-bars");
  list.setAttribute("role", "list");
  const card = element("div", "card");
  card.append(list);
  section.append(element("h3", "", GROUP_TITLES[group.id]()), card);
  return section;
}

function updateGroup(section, group) {
  const label = name => (group.named ? (name ?? t("yourTabsNoRepository")) : KIND_LABELS[name]());
  showBars(
    section.querySelector("ul"),
    group.rows.map(row => ({label: label(row.name), count: row.count})),
  );
}

function showSite(breakdown) {
  setText($("tabs-site-heading"), t("yourTabsSiteHeading", [breakdown.site, tp("yourTabsOpenCount", breakdown.count)]));
  syncRows($("tabs-site-groups"), breakdown.groups, group => group.id, buildGroup, updateGroup);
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

const isShown = node => node.isConnected && !node.closest("[hidden]");
let shownSite = "";
let shownHash;

// Shows the open tabs. The focus moves only when the user went to another view, or when its control went away.
function show(navigated) {
  const focused = document.activeElement;
  const previousSite = shownSite;
  const breakdown = render();
  shownSite = breakdown?.site ?? "";
  shownHash = location.hash;
  const changedView = shownSite !== previousSite;
  if (changedView) window.scrollTo(0, 0);
  if (isShown(focused) && !(navigated && changedView)) return;
  if (breakdown) {
    $("tabs-site-heading").focus();
    return;
  }
  // Never another site's row: an Enter meant for the one that went away would open it.
  const row = [...$("tabs-sites").querySelectorAll("a")].find(link => link.hash === `#${previousSite}`);
  // Going back shows the row; a refresh does not scroll.
  (row ?? $("tabs-sites-heading")).focus({preventScroll: !changedView});
}

window.addEventListener("hashchange", () => {
  if (openTabs) show(true);
});

watchOpenTabs(
  tabs => {
    openTabs = tabs;
    // The address can still name a site whose tabs were all closed. If one opens again while the user is in the
    // overview, stay there. An address not shown yet is a row the user has just opened.
    const inOverview = isShown($("tabs-overview")) && $("tabs-overview").contains(document.activeElement);
    if (inOverview && location.hash && location.hash === shownHash) {
      history.replaceState(null, "", location.pathname);
    }
    show(false);
  },
  () => {
    openTabs = undefined;
    const focused = document.activeElement;
    $("tabs-overview").hidden = true;
    $("tabs-site").hidden = true;
    $("tabs-status").textContent = t("yourTabsLoadFailed");
    if (!isShown(focused)) $("tabs-title").focus();
  },
  {titles: true},
);
