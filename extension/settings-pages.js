"use strict";

// Settings' pages, one per address hash, and the search across them. Needs search-match.js
// and settings-focus.js.
// Home shows rows that belong to other pages. Each control exists once and moves between the two, so both places
// always show the same state.

const settingsMain = document.getElementById("settings-main");
const settingsPanes = [...settingsMain.querySelectorAll(".pane")];
const settingsSearch = document.getElementById("settings-search");
const settingsLinks = [...document.querySelectorAll('.settings-nav a[href^="#"]')];
const settingsMessages = document.getElementById("settings-messages");
const homePane = document.getElementById("home");
const activityResults = document.getElementById("activity-results");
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
  return SearchMatch.fold(`${title} ${pane.dataset.keywords ?? ""} ${row.dataset.keywords ?? row.textContent}`);
}

// Whether a title in the row that is not hidden passes the test.
function hasTitle(row, test) {
  return [...row.querySelectorAll("h2, h3, strong, summary")].some(
    title =>
      title.dataset.i18n && !row.contains(title.closest("[hidden]")) && test(SearchMatch.fold(title.textContent)),
  );
}

// A block with a word list is also found by its titles, but only from their start. A word inside one, such as "short"
// in "Approve everything for a short while", would add the whole block to searches for something else.
function matchesRow(pane, row, words) {
  const text = rowText(pane, row);
  return (
    words.every(word => text.includes(word)) ||
    hasTitle(row, title => SearchMatch.terms(title).join(" ").startsWith(words.join(" ")))
  );
}

// The event log and analytics are pages of their own, so a search that names one shows its link.
function showActivityResults(words) {
  const links = [...document.querySelectorAll(".activity-nav a")].filter(link =>
    words.every(word => SearchMatch.fold(link.textContent).includes(word)),
  );
  activityResults.replaceChildren(
    ...links.map(link => {
      const copy = link.cloneNode(true);
      copy.className = "row";
      return copy;
    }),
  );
  activityResults.hidden = !links.length || !words.length;
  return !activityResults.hidden;
}

// Shows the rows that match and the pages they are on. Returns whether there are any.
function showRows(matches) {
  let found = false;
  for (const pane of settingsPanes) {
    const rows = pane === homePane ? [] : [...pane.querySelectorAll("[data-search]")];
    for (const row of rows) row.classList.toggle("no-match", !matches(pane, row));
    pane.hidden = !rows.some(row => !row.classList.contains("no-match"));
    found ||= !pane.hidden;
  }
  return found;
}

function showSearchResults(words) {
  const activity = showActivityResults(words);
  let found = showRows((pane, row) => matchesRow(pane, row, words)) || activity;
  // Words inside a title count only when nothing else was found.
  found ||= showRows((_pane, row) => hasTitle(row, title => words.every(word => title.includes(word))));
  document.getElementById("settings-empty").textContent = found ? "" : t("optionsNoMatches");
}

// The page an address points to: its own page, the page that holds the element, or the tools page for a request.
function linkedPane(element) {
  if (!element) return homePane;
  return element.closest(".pane") ?? document.getElementById("tools");
}

// The ID that the address names. The browser finds an element also by an encoded one, such as #%74ools.
function addressId() {
  const id = location.hash.slice(1);
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

function showSettings() {
  const words = SearchMatch.terms(SearchMatch.fold(settingsSearch.value));
  const id = addressId();
  const active = document.activeElement;
  placeSharedRows("");
  const element = document.getElementById(id);
  const pane = linkedPane(element);
  settingsMain.dataset.view = words.length ? "search" : pane.id;
  // Two tabs with different pages can be told apart. Home and the approval screen have the page's general title.
  document.title =
    id === "data-consent"
      ? t("dataConsentPageTitle")
      : pane === homePane || id === "approval-screen"
        ? t("optionsPageTitle")
        : t("optionsOpenPageTitle", pane.querySelector("h1").textContent);
  if (words.length) {
    showSearchResults(words);
  } else {
    document.getElementById("settings-empty").textContent = "";
    showActivityResults([]);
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

// A linked control can be hidden or disabled until its state has loaded. Focuses it then, unless the user went on.
let linkedControl;
function focusLinkedControl(element) {
  element.focus({preventScroll: true});
  if (document.activeElement === element) return;
  linkedControl = new MutationObserver(() => {
    if (document.activeElement === document.body) {
      element.focus({preventScroll: true});
      if (document.activeElement === element) element.scrollIntoView({block: "center"});
    }
    if (document.activeElement !== document.body) linkedControl.disconnect();
  });
  linkedControl.observe(settingsMain, {attributeFilter: ["disabled", "data-bridge"], subtree: true});
}

function openSettingsLink() {
  linkedControl?.disconnect();
  settingsSearch.value = "";
  clearSettingsMessages();
  const {element, pane} = showSettings();
  if (!element || element === pane) return window.scrollTo(0, 0);
  element.scrollIntoView({block: "center"});
  if (element.matches(CONTROLS)) void linkToControl(element);
}

const CONTROLS = "input, select, textarea, button, a, summary";
// The control the palette led to.
let askedControl;

// An address shows a control, but does not give it the focus: only the palette's commands do (settings-focus.js).
async function linkToControl(element) {
  askedControl = undefined;
  dropAddressFocus();
  if (!(await SettingsFocus.take(element.id).catch(() => false))) return;
  askedControl = element;
  focusLinkedControl(element);
}

// The browser itself focuses the control that an address names, at the latest when the page has loaded.
function dropAddressFocus() {
  const active = document.activeElement;
  if (active?.id && active !== askedControl && active.id === addressId() && active.matches(CONTROLS)) active.blur();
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
window.addEventListener("load", () => setTimeout(dropAddressFocus));
// A link to the page that is already in the address fires no hashchange, but it still ends a search.
document.addEventListener("click", event => {
  const link = event.target.closest?.('a[href^="#"]');
  if (link && link.hash === location.hash) openSettingsLink();
});
openSettingsLink();
