"use strict";

// Settings, the event log, and analytics can also be open as ordinary tabs of a context. Following a link there
// would change that tab's URL or add a tab, and an action request for the context could no longer be approved.
async function openSettingsPage(path) {
  const reply = await browser.runtime.sendMessage({settingsWindow: path});
  if (!reply.ok) throw new Error(replyError(reply));
}

function showSettingsSection(id) {
  const section = document.getElementById(id);
  section.scrollIntoView();
  section.tabIndex = -1;
  section.focus({preventScroll: true});
}

document.addEventListener("click", event => {
  const link = event.target.closest?.("a[href]");
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const path = link.getAttribute("href");
  if (path.startsWith("#")) showSettingsSection(path.slice(1));
  else openSettingsPage(path).catch(console.error);
});
