"use strict";

const placeholder = new URLSearchParams(location.hash.slice(1));
const placeholderUrl = placeholder.get("url") ?? "";
const placeholderTitle = placeholder.get("title") || placeholderUrl || "Saved page";

function showPlaceholderStatus(text) {
  document.getElementById("placeholder-status").textContent = text;
}

async function copyPlaceholderUrl() {
  await navigator.clipboard.writeText(placeholderUrl);
  showPlaceholderStatus("URL copied.");
}

// Firefox refuses to open this URL from an extension, so open an empty child tab with the
// address bar focused and the URL on the clipboard, ready to paste.
async function openPlaceholderChild() {
  await navigator.clipboard.writeText(placeholderUrl);
  const current = await browser.tabs.getCurrent();
  await browser.tabs.create({windowId: current.windowId, index: current.index + 1, openerTabId: current.id, active: true});
  showPlaceholderStatus("URL copied. Paste it into the new tab's address bar and press Enter.");
}

function reportPlaceholderError(error) {
  showPlaceholderStatus(error?.message || String(error));
}

document.title = placeholderTitle;
document.getElementById("placeholder-title").textContent = placeholderTitle;
document.getElementById("placeholder-url").textContent = placeholderUrl;
document.getElementById("placeholder-open").addEventListener("click", () => openPlaceholderChild().catch(reportPlaceholderError));
document.getElementById("placeholder-copy").addEventListener("click", () => copyPlaceholderUrl().catch(reportPlaceholderError));
