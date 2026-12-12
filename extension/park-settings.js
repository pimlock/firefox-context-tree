"use strict";

// Needs park-preference.js.
const askBeforeParking = document.getElementById("ask-before-parking");
const parkSettingsStatus = document.getElementById("park-settings-status");

async function loadParkSettings() {
  try {
    askBeforeParking.checked = await ParkConfirmPreference.load();
    askBeforeParking.disabled = false;
  } catch (error) {
    parkSettingsStatus.textContent = error.message;
  }
}

askBeforeParking.onchange = async () => {
  parkSettingsStatus.textContent = "";
  try {
    await ParkConfirmPreference.set(askBeforeParking.checked);
  } catch (error) {
    askBeforeParking.checked = !askBeforeParking.checked;
    parkSettingsStatus.textContent = error.message;
  }
};
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[ParkConfirmPreference.key]) {
    askBeforeParking.checked = changes[ParkConfirmPreference.key].newValue !== false;
  }
});
void loadParkSettings();
