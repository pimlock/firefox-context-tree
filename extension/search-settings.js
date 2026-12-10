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

const shortcutFields = document.getElementById("search-shortcuts-fields");
const shortcutStatus = document.getElementById("search-shortcuts-status");
const shortcutInputs = Object.fromEntries(
  Object.keys(SearchShortcuts.defaults).map(source => [source, document.getElementById(`shortcut-${source}`)]),
);
let shortcutDraft;

function showShortcutDraft(shortcuts) {
  shortcutDraft = {...shortcuts};
  for (const [source, input] of Object.entries(shortcutInputs)) {
    input.value = SearchShortcuts.label(shortcutDraft[source]);
  }
}

for (const [source, input] of Object.entries(shortcutInputs)) {
  input.onkeydown = event => {
    if (!shortcutDraft || shortcutFields.disabled || event.isComposing) return;
    const shortcut = event.key === "Backspace" || event.key === "Delete" ? "" : SearchShortcuts.fromEvent(event);
    if (shortcut === null) return;
    event.preventDefault();
    event.stopPropagation();
    shortcutDraft[source] = shortcut;
    input.value = SearchShortcuts.label(shortcut);
    shortcutStatus.textContent = "";
  };
}

document.getElementById("search-shortcuts-form").onsubmit = async event => {
  event.preventDefault();
  if (!shortcutDraft || shortcutFields.disabled) return;
  shortcutFields.disabled = true;
  try {
    await SearchShortcuts.save(shortcutDraft);
    shortcutStatus.textContent = t("searchShortcutsSaved");
  } catch (error) {
    shortcutStatus.textContent = error.message;
  } finally {
    shortcutFields.disabled = false;
  }
};

document.getElementById("search-shortcuts-reset").onclick = () => {
  showShortcutDraft(SearchShortcuts.defaults);
  shortcutStatus.textContent = t("searchShortcutsDefaults");
};

SearchShortcuts.load()
  .then(shortcuts => {
    showShortcutDraft(shortcuts);
    shortcutFields.disabled = false;
  })
  .catch(error => {
    shortcutStatus.textContent = error.message;
  });
