"use strict";

// The addresses of tabs whose site has not answered yet. Until it does, Firefox reports about:blank as the tab's URL, or
// the new tab or start page for an address typed there. The address is at most in the tab's title, without its scheme and
// "www.", and cut off at 256 characters, so a title only tells that such a tab waits. The exact address is known for the
// tabs that Context Tree opened.

const ADDRESS_WAIT_MS = 2000;
const ADDRESS_POLL_MS = 50;
// chrome://…/blanktab.html is the start page when the homepage is set to blank.
const BLANK_URL = /^(about:(blank|newtab|home)|chrome:\/\/browser\/content\/blanktab\.html)$/;
// A title that Firefox made from an address: a host with a dot, an IPv6 address, or any name with a port or a path.
const ADDRESS_TITLE = /^(\S+@)?(\[[\da-f:]+\]|[^\s/?#:]+\.[^\s/?#:]+|[^\s/?#:]+(?=[:/]))(:\d+)?([/?#]\S*)?$/i;
// Native tab ID -> the URL that Context Tree opened it with, until Firefox reports the tab's own.
const openedAddresses = new Map();

function rememberAddress(tabId, url) {
  if (url && !BLANK_URL.test(url)) openedAddresses.set(tabId, url);
}

function forgetAddress(tabId) {
  openedAddresses.delete(tabId);
}

// While a tab waits, Firefox titles it with the address that it loads. Another address than the known one means that the
// user went elsewhere in the tab, and only the site's answer tells where exactly.
function forgetReplacedAddress({id, url, title}) {
  const address = knownAddress({id, url});
  if (!address || !ADDRESS_TITLE.test(title ?? "") || isAddressTitle(title, address)) return;
  if (title !== pageTitles.get(id)?.title) forgetAddress(id);
}

function knownAddress({id, url}, addresses = openedAddresses) {
  return BLANK_URL.test(url) ? addresses.get(id) : undefined;
}

// Whether the tab has an address that Firefox does not report. Just after a tab opens, Firefox 140 still calls it
// complete, so its title counts too. By its title, a link's tab that was stopped or unloaded before its site answered still
// waits: it loads when it is reloaded or selected.
function awaitsSite({url, status, title}) {
  return BLANK_URL.test(url) && (status === "loading" || ADDRESS_TITLE.test(title ?? ""));
}

// Saved tabs of a window: a waiting tab whose address is known gets it. Its title until then is not the page's.
function withKnownAddresses(nodes, addresses) {
  return nodes.map(node => {
    const address = knownAddress({id: node.tabId, url: node.url}, addresses);
    if (!address) return node;
    const url = treeUrl(address);
    return {...node, url, pageTitle: null, title: node.label || url};
  });
}

// The first tabs' titles, for a message.
function tabNames(tabs) {
  const names = tabs.slice(0, 3).map(({title, url}) => {
    const name = title || url;
    return name.length > 60 ? `${name.slice(0, 60)}…` : name;
  });
  return names.join(", ") + (tabs.length > names.length ? ", …" : "");
}

// Before the window's tabs are saved and closed: gives waiting tabs a moment, then fails if an address is still unknown,
// because closing the tab would lose it. `tabIds` limits it to these native tabs. `beforeWait` runs once, if it has to wait.
async function waitForAddresses(windowId, tabIds, beforeWait) {
  for (let waited = 0; ; waited += ADDRESS_POLL_MS) {
    const waiting = (await browser.tabs.query({windowId})).filter(
      tab => (!tabIds || tabIds.has(tab.id)) && !removedTabIds.has(tab.id) && awaitsSite(tab) && !knownAddress(tab),
    );
    if (!waiting.length) return;
    invariant(waited < ADDRESS_WAIT_MS, "tabsNotLoaded", tabNames(waiting));
    if (!waited) {
      browser.runtime.sendMessage({waitingForTabs: windowId}).catch(() => {});
      await beforeWait?.();
    }
    await new Promise(resolve => setTimeout(resolve, ADDRESS_POLL_MS));
  }
}
