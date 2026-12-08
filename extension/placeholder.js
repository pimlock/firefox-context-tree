"use strict";

const placeholder = new URLSearchParams(location.hash.slice(1));
const placeholderUrl = placeholder.get("url") ?? "";
const placeholderTitle = placeholder.get("title") || placeholderUrl || "Saved page";

function showPlaceholderStatus(text) {
  document.getElementById("placeholder-status").textContent = text;
}

async function copyPlaceholderUrl() {
  await navigator.clipboard.writeText(placeholderUrl);
  showPlaceholderStatus("URL copied. Paste it into the address bar and press Enter.");
}

function reportPlaceholderError(error) {
  showPlaceholderStatus(error?.message || String(error));
}

document.title = placeholderTitle;
document.getElementById("placeholder-title").textContent = placeholderTitle;
document.getElementById("placeholder-url").textContent = placeholderUrl;
document.getElementById("placeholder-copy").addEventListener("click", () => copyPlaceholderUrl().catch(reportPlaceholderError));
