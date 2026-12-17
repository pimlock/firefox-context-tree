"use strict";

const bookmarkSetting = document.getElementById("search-bookmarks");
const bookmarkStatus = document.getElementById("search-status");
let searchSettingsRevision = 0;

async function refreshSearchSettings() {
  const revision = ++searchSettingsRevision;
  try {
    const enabled = await SearchPreferences.load();
    if (revision === searchSettingsRevision) bookmarkSetting.checked = enabled;
  } catch (error) {
    if (revision === searchSettingsRevision) bookmarkStatus.textContent = error.message;
  }
}

bookmarkSetting.onchange = async () => {
  ++searchSettingsRevision;
  bookmarkSetting.disabled = true;
  bookmarkStatus.textContent = "";
  try {
    await SearchPreferences.set(bookmarkSetting.checked);
  } catch (error) {
    bookmarkStatus.textContent = error.message;
    await refreshSearchSettings();
  } finally {
    bookmarkSetting.disabled = false;
  }
};

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && SearchPreferences.key in changes) void refreshSearchSettings();
});
void refreshSearchSettings();

const shortcutStatus = document.getElementById("search-shortcuts-status");
const shortcutReset = document.getElementById("search-shortcuts-reset");
const shortcutFields = Object.fromEntries(
  Object.keys(SearchShortcuts.defaults).map(source => [source, document.getElementById(`shortcut-${source}`)]),
);
let sourceShortcuts;
let recordingSource;
let onMac = false;

function showSourceShortcuts() {
  for (const [source, button] of Object.entries(shortcutFields)) {
    const recording = source === recordingSource;
    const shortcut = sourceShortcuts[source];
    const keys = shortcut && !recording ? shortcutKeys(shortcut, onMac) : [];
    button.replaceChildren(keys.length ? keyCaps(keys) : recording ? t("optionsPressKeys") : t("optionsNotAssigned"));
    const label = document.getElementById(`shortcut-${source}-label`).textContent;
    button.setAttribute(
      "aria-label",
      recording
        ? t("optionsPressKeysFor", label)
        : t("optionsChangeShortcut", [label, spokenKeys(keys) || t("optionsNotAssigned")]),
    );
  }
  const {defaults} = SearchShortcuts;
  shortcutReset.hidden = Object.keys(defaults).every(source => sourceShortcuts[source] === defaults[source]);
}

async function saveSourceShortcuts(change) {
  shortcutStatus.textContent = "";
  try {
    const next = {...(await SearchShortcuts.load()), ...change};
    await SearchShortcuts.save(next);
    sourceShortcuts = next;
  } catch (error) {
    shortcutStatus.textContent = error.message;
  }
  showSourceShortcuts();
}

function recordShortcut(source) {
  if (recordingSource === source) return;
  recordingSource = source;
  showSourceShortcuts();
}

for (const [source, button] of Object.entries(shortcutFields)) {
  button.onclick = () => recordShortcut(source);
  button.onblur = () => {
    if (recordingSource === source) recordShortcut(undefined);
  };
  button.onkeydown = event => {
    if (recordingSource !== source || event.isComposing) return;
    const cancel = event.key === "Escape";
    const shortcut = event.key === "Backspace" || event.key === "Delete" ? "" : SearchShortcuts.fromEvent(event);
    if (shortcut === null && !cancel) return;
    event.preventDefault();
    event.stopPropagation();
    recordShortcut(undefined);
    if (!cancel) return saveSourceShortcuts({[source]: shortcut});
  };
}

shortcutReset.onclick = async () => {
  await saveSourceShortcuts(SearchShortcuts.defaults);
  if (shortcutReset.hidden) shortcutFields.bookmarks.focus();
};

Promise.all([SearchShortcuts.load(), browser.runtime.getPlatformInfo()]).then(([shortcuts, platform]) => {
  onMac = platform.os === "mac";
  sourceShortcuts = shortcuts;
  showSourceShortcuts();
  for (const button of Object.values(shortcutFields)) button.disabled = false;
});
