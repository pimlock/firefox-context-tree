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
