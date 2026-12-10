"use strict";

const densityInputs = [...document.querySelectorAll('input[name="density"]')];
const tabDividersInput = document.getElementById("tab-dividers");
const appearanceFields = document.getElementById("appearance-fields");
const appearanceStatus = document.getElementById("appearance-status");

function showAppearance(preferences) {
  for (const input of densityInputs) input.checked = input.value === preferences.density;
  tabDividersInput.checked = preferences.tabDividers;
}

async function saveAppearance(changes) {
  appearanceStatus.textContent = "";
  try {
    showAppearance(await AppearancePreferences.save(changes));
  } catch (error) {
    appearanceStatus.textContent = error.message;
    showAppearance(await AppearancePreferences.load().catch(() => AppearancePreferences.defaults));
  }
}

for (const input of densityInputs) {
  input.onchange = () => {
    if (input.checked) void saveAppearance({density: input.value});
  };
}
tabDividersInput.onchange = () => void saveAppearance({tabDividers: tabDividersInput.checked});

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && AppearancePreferences.key in changes) {
    showAppearance(AppearancePreferences.normalize(changes[AppearancePreferences.key].newValue));
  }
});
AppearancePreferences.load()
  .then(preferences => {
    showAppearance(preferences);
    appearanceFields.disabled = false;
  })
  .catch(error => {
    appearanceStatus.textContent = error.message;
  });
