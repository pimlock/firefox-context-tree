"use strict";

// Remembers each web tab's page title for when the page fails to load. Firefox then shows its own error page at the
// page's address and titles the tab in its UI language ("Problem loading page"), so saving that title would lose the
// real one. A crashed tab has no such icon, so it can only be guessed (see `crash`).

// The icons of Firefox's error pages: failed loads and HTTPS-Only, certificate errors, and blocked sites.
// Firefox's PDF viewer has an icon of its own. Firefox 163 refuses a chrome:// icon in a web page. Firefox 140 allows it,
// so there a page that names one of these on purpose is taken for a failed one.
const ERROR_PAGE_ICONS = new Set(["info", "warning", "blocked"].map(name => `chrome://global/skin/icons/${name}.svg`));
// Firefox cuts tab titles at this length.
const MAX_TAB_TITLE = 256;
// tabId -> {url, title, before, failed, crash}: the last title of the page at that URL, the title it had when the current
// load began, and whether the tab shows an error page instead. `crash` is true once the tab shows its address without
// loading, and then the title that followed, which can be that of Firefox's page for a crashed tab.
const pageTitles = new Map();

// An address without its scheme and "www.", as Firefox titles a tab whose page has no title.
function shortAddress(url) {
  const {host, pathname, search, hash} = new URL(url);
  return host.replace(/^www\./, "") + pathname + search + hash;
}

function isAddressTitle(title, url) {
  if (isUrlTitle(title, url)) return true;
  if (!URL.canParse(url) || !URL.canParse(`http://${title}`)) return false;
  const [short, full] = [shortAddress(`http://${title}`), shortAddress(url)];
  return title.length >= MAX_TAB_TITLE ? full.startsWith(short) : short === full;
}

// Takes each change of a tab's title, icon and loading status, in order. A failing load shows the address, then one or
// two error titles, and only then the error page's icon, so the titles since the address were not the page's. A tab that
// crashes shows the address and then Firefox's title, without an icon and without loading. A page can do the same with
// its own titles, so only one title is ignored: a crashed tab has no other.
function rememberPageTitle({id, url, title: shown, favIconUrl: icon, status}) {
  if (!/^https?:/.test(url)) return;
  const known = pageTitles.get(id);
  let {title, before, failed, crash} = known?.url === url ? known : {title: null, before: null, failed: false};
  if (status !== "complete") crash = null;
  const isAddress = !shown || isAddressTitle(shown, url);
  if (ERROR_PAGE_ICONS.has(icon)) {
    // Earlier versions could save the error page's title.
    if (!failed || crash) title = before === shown ? null : before;
    failed = true;
    crash = null;
  } else if (!isAddress && !icon && (crash === true || crash === shown)) {
    title = before;
    failed = true;
    crash = shown;
  } else {
    crash = isAddress && title && status === "complete" ? true : null;
    failed = false;
    if (isAddress) before = title;
    else title = shown;
  }
  pageTitles.set(id, {url, title, before, failed, crash});
}

// A tab read from Firefox only adds what no event has told: the read can be older than the latest event.
function learnPageTitle(tab) {
  if (tab.status !== "loading" && pageTitles.get(tab.id)?.url !== tab.url) rememberPageTitle(tab);
}

// The title of a page opened from a saved tab. The page can already be failing when its tab's ID is known.
function seedPageTitle(id, url, title) {
  const known = pageTitles.get(id);
  const {failed = false, crash = null} = known?.url === url ? known : {};
  pageTitles.set(id, {url, title, before: title, failed, crash});
}

// Whether the tab surely shows Firefox's error page instead of the page at its URL. What may be a crashed tab can also be
// a working page with a new title, so the sidebar and the palette show that title. Only what is saved keeps the old one.
function pageFailed({tabId, url}) {
  const known = pageTitles.get(tabId);
  return known?.url === url && known.failed && !known.crash;
}

// The tabs as the sidebar and the palette show them: a failed one with its page's own title, or its URL when that is
// unknown, and marked as `failed`.
async function withEarlierTitles(windowId, tree) {
  if (!tree.some(pageFailed)) return tree;
  let savedTabs = [];
  if (tree.some(node => pageFailed(node) && !pageTitles.get(node.tabId).title)) {
    const [contextId, items] = await Promise.all([browser.sessions.getWindowValue(windowId, WINDOW_KEY), contexts()]);
    savedTabs = items[contextId]?.tabs ?? [];
  }
  return tree.map(node =>
    pageFailed(node) ? {...savedTreeNode(node, savedTabs), tabId: node.tabId, failed: true} : node,
  );
}

function forgetPageTitle(tabId) {
  pageTitles.delete(tabId);
}

// A tree node as it is stored: a page that failed to load, or that has not sent its title yet, keeps its own title, from
// this session or from the same tab in the saved context. A failed page falls back to its URL when that is unknown.
function savedTreeNode({tabId, ...node}, savedTabs = []) {
  const remembered = pageTitles.get(tabId);
  const known = remembered?.url === node.url ? remembered : null;
  const untitled = !node.pageTitle || isAddressTitle(node.pageTitle, node.url);
  if (!known?.failed && !untitled) return node;
  const saved = savedTabs.find(tab => tab.id === node.id && tab.url === node.url);
  const savedTitle = saved && savedPageTitle(saved);
  // Earlier versions could save the error page's title.
  const pageTitle = known?.title ?? (savedTitle === node.pageTitle ? null : savedTitle) ?? null;
  if (!known?.failed && !pageTitle) return node;
  return {...node, pageTitle, title: node.label || pageTitle || node.url};
}
