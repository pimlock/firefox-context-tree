"use strict";

// Settings' pages, one per address hash, and the search across them. Needs search-match.js.
// Home shows rows that belong to other pages. Each control exists once and moves between the two, so both places
// always show the same state.

const settingsMain = document.getElementById("settings-main");
const settingsPanes = [...settingsMain.querySelectorAll(".pane")];
const settingsSearch = document.getElementById("settings-search");
const settingsLinks = [...document.querySelectorAll('.settings-nav a[href^="#"]')];
const settingsMessages = document.getElementById("settings-messages");
const homePane = document.getElementById("home");
const SHARED_ROWS = {
  home: {
    "home-often": ["density-row", "show-tab-age-row", "ask-before-parking-row", "search-bookmarks-row"],
    "home-tools": ["tools-access"],
  },
  "approval-screen": {"approval-window-slot": ["action-window", "action-window-row"]},
};
const sharedRows = Object.entries(SHARED_ROWS).flatMap(([view, slots]) =>
  Object.entries(slots).flatMap(([slot, ids]) =>
    ids.map(id => {
      const row = document.getElementById(id);
      const place = document.createComment(id);
      row.before(place);
      return {view, slot: document.getElementById(slot), row, place};
    }),
  ),
);

function placeSharedRows(view) {
  for (const {row, place} of sharedRows) place.after(row);
  for (const shared of sharedRows) if (shared.view === view) shared.slot.append(shared.row);
}

function rowText(pane, row) {
  const title = pane.querySelector("h1").textContent;
  return `${title} ${row.dataset.keywords ?? row.textContent}`.toLowerCase();
}

function showSearchResults(words) {
  let found = false;
  for (const pane of settingsPanes) {
    const rows = pane === homePane ? [] : [...pane.querySelectorAll("[data-search]")];
    for (const row of rows) {
      const text = rowText(pane, row);
      row.classList.toggle("no-match", !words.every(word => text.includes(word)));
    }
    pane.hidden = !rows.some(row => !row.classList.contains("no-match"));
    found ||= !pane.hidden;
  }
  document.getElementById("settings-empty").textContent = found ? "" : t("optionsNoMatches");
}

// The page an address points to: its own page, the page that holds the element, or the tools page for a request.
function linkedPane(element) {
  if (!element) return homePane;
  return element.closest(".pane") ?? document.getElementById("tools");
}

function showSettings() {
  const words = SearchMatch.terms(settingsSearch.value);
  const id = location.hash.slice(1);
  const active = document.activeElement;
  placeSharedRows("");
  const element = document.getElementById(id);
  const pane = linkedPane(element);
  settingsMain.dataset.view = words.length ? "search" : pane.id;
  if (words.length) {
    showSearchResults(words);
  } else {
    document.getElementById("settings-empty").textContent = "";
    for (const row of settingsMain.querySelectorAll(".no-match")) row.classList.remove("no-match");
    for (const item of settingsPanes) item.hidden = item !== pane;
    placeSharedRows(id === "approval-screen" ? id : pane.id);
  }
  // Moving a row drops the focus inside it.
  if (active?.isConnected && active !== document.activeElement) active.focus({preventScroll: true});
  for (const link of settingsLinks) {
    if (!words.length && link.hash === `#${pane.id}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  return {element, pane};
}

function clearSettingsMessages() {
  for (const message of settingsMessages.children) if (message.textContent) message.textContent = "";
}

function openSettingsLink() {
  settingsSearch.value = "";
  clearSettingsMessages();
  const {element, pane} = showSettings();
  if (!element || element === pane) return window.scrollTo(0, 0);
  element.scrollIntoView({block: "center"});
  if (element.matches("input, select, button")) element.focus({preventScroll: true});
}

// Messages lie over the end of the page, so they go away by themselves. The approval screen keeps its result.
const MESSAGE_MS = 10000;
let messagesExpiry;
new MutationObserver(() => {
  clearTimeout(messagesExpiry);
  if (location.hash !== "#approval-screen") messagesExpiry = setTimeout(clearSettingsMessages, MESSAGE_MS);
}).observe(settingsMessages, {childList: true, characterData: true, subtree: true});

settingsSearch.oninput = showSettings;
settingsSearch.onkeydown = event => {
  if (event.key !== "Escape" || event.isComposing || !settingsSearch.value) return;
  event.preventDefault();
  settingsSearch.value = "";
  showSettings();
};
window.addEventListener("hashchange", openSettingsLink);
// A link to the page that is already in the address fires no hashchange, but it still ends a search.
document.addEventListener("click", event => {
  const link = event.target.closest?.('a[href^="#"]');
  if (link && link.hash === location.hash) openSettingsLink();
});
openSettingsLink();
