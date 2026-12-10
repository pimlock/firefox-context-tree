"use strict";

// Needs tab-age.js.
const showTabAge = document.getElementById("show-tab-age");
const sidebarSettingsStatus = document.getElementById("sidebar-settings-status");

async function loadSidebarSettings() {
  try {
    showTabAge.checked = await TabAgePreference.load();
    showTabAge.disabled = false;
  } catch (error) {
    sidebarSettingsStatus.textContent = error.message;
  }
}

// Disabling the checkbox while saving would move keyboard focus to the page.
showTabAge.onchange = async () => {
  sidebarSettingsStatus.textContent = "";
  try {
    await TabAgePreference.set(showTabAge.checked);
  } catch (error) {
    showTabAge.checked = !showTabAge.checked;
    sidebarSettingsStatus.textContent = error.message;
  }
};
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[TabAgePreference.key]) {
    showTabAge.checked = changes[TabAgePreference.key].newValue !== false;
  }
});
void loadSidebarSettings();
