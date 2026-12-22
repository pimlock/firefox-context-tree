"use strict";

// Remembers each web tab's page title for when the page fails to load. Firefox then shows its own error page at the
// page's address and titles the tab in its UI language ("Problem loading page"), so saving that title would lose the
// real one.

// The icons of Firefox's error pages: failed loads and HTTPS-Only, certificate errors, and blocked sites. A web page
// cannot use a chrome:// icon, and Firefox's PDF viewer has its own.
const ERROR_PAGE_ICONS = new Set(["info", "warning", "blocked"].map(name => `chrome://global/skin/icons/${name}.svg`));
// Firefox cuts tab titles at this length.
const MAX_TAB_TITLE = 256;
// tabId -> {url, shown, icon, title, before, failed}: what the tab showed last, the last known title of the page at that
// URL, the title before it, and whether the tab shows an error page instead.
const pageTitles = new Map();

// An address without its scheme and "www.", as Firefox titles a tab whose page has no title.
function shortAddress(url) {
  const {host, pathname, search, hash} = new URL(url);
  return host.replace(/^www\./, "") + pathname + search + hash;
}

function isAddressTitle(title, url) {
  if (isUrlTitle(title, url)) return true;
  if (!URL.canParse(`http://${title}`)) return false;
  const [short, full] = [shortAddress(`http://${title}`), shortAddress(url)];
  return title.length >= MAX_TAB_TITLE ? full.startsWith(short) : short === full;
}

function rememberPageTitle({id, url, title: shown, favIconUrl: icon}) {
  const known = pageTitles.get(id);
  // Every read of a window's tree comes here for each of its tabs, so an unchanged tab costs no URL parsing.
  if (known?.url === url && known.shown === shown && known.icon === icon) return;
  if (!/^https?:/.test(url)) return;
  const last = known?.url === url ? known : {title: null, before: null, failed: false};
  let {title, before} = last;
  const failed = ERROR_PAGE_ICONS.has(icon);
  if (failed) {
    // Firefox sets the error page's title before its icon, so that title may have been taken for the page's.
    if (!last.failed && title === shown) title = before;
    before = null;
  } else if (shown && shown !== title && !isAddressTitle(shown, url)) {
    before = title;
    title = shown;
  }
  pageTitles.set(id, {url, shown, icon, title, before, failed});
}

function forgetPageTitle(tabId) {
  pageTitles.delete(tabId);
}

// A tree node as it is stored: a page that failed to load keeps its own title, from this session or from the same tab
// in the saved context, and falls back to its URL when that is unknown.
function savedTreeNode({tabId, ...node}, savedTabs = []) {
  const known = pageTitles.get(tabId);
  if (!known?.failed || known.url !== node.url) return node;
  const saved = savedTabs.find(tab => tab.id === node.id && tab.url === node.url);
  const savedTitle = saved && savedPageTitle(saved);
  // Earlier versions could save the error page's title.
  const pageTitle = known.title ?? (savedTitle === node.pageTitle ? null : savedTitle) ?? null;
  return {...node, pageTitle, title: node.label || pageTitle || node.url};
}
