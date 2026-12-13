"use strict";

// Needs tab-age.js and appearance-preferences.js.
const showTabAge = document.getElementById("show-tab-age");
const tabDividers = document.getElementById("tab-dividers");
const alwaysShowNotes = document.getElementById("always-show-notes");
const densityInputs = [...document.querySelectorAll('input[name="density"]')];
const sidebarSettingsStatus = document.getElementById("sidebar-settings-status");
document.getElementById("show-tab-age-description").textContent = t("optionsShowTabAgeDescription", ageExamples());

function showDensity(density) {
  for (const input of densityInputs) input.checked = input.value === density;
}

async function loadSidebarSettings() {
  try {
    const [ages, dividers, notes, density] = await Promise.all([
      TabAgePreference.load(),
      TabDividersPreference.load(),
      AlwaysShowNotesPreference.load(),
      SidebarDensityPreference.load(),
    ]);
    showTabAge.checked = ages;
    tabDividers.checked = dividers;
    alwaysShowNotes.checked = notes;
    showDensity(density);
    for (const input of [showTabAge, tabDividers, alwaysShowNotes, ...densityInputs]) input.disabled = false;
  } catch (error) {
    sidebarSettingsStatus.textContent = error.message;
  }
}

// Disabling a control while saving would move keyboard focus to the page.
async function saveSidebarSetting(save, restore) {
  sidebarSettingsStatus.textContent = "";
  try {
    await save();
  } catch (error) {
    restore();
    sidebarSettingsStatus.textContent = error.message;
  }
}

showTabAge.onchange = () =>
  saveSidebarSetting(
    () => TabAgePreference.set(showTabAge.checked),
    () => {
      showTabAge.checked = !showTabAge.checked;
    },
  );
tabDividers.onchange = () =>
  saveSidebarSetting(
    () => TabDividersPreference.set(tabDividers.checked),
    () => {
      tabDividers.checked = !tabDividers.checked;
    },
  );
alwaysShowNotes.onchange = () =>
  saveSidebarSetting(
    () => AlwaysShowNotesPreference.set(alwaysShowNotes.checked),
    () => {
      alwaysShowNotes.checked = !alwaysShowNotes.checked;
    },
  );
for (const input of densityInputs) {
  input.onchange = () => {
    if (!input.checked) return;
    return saveSidebarSetting(
      () => SidebarDensityPreference.set(input.value),
      () => SidebarDensityPreference.load().then(showDensity, () => {}),
    );
  };
}
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[TabAgePreference.key]) showTabAge.checked = changes[TabAgePreference.key].newValue !== false;
  if (changes[TabDividersPreference.key]) tabDividers.checked = changes[TabDividersPreference.key].newValue === true;
  if (changes[AlwaysShowNotesPreference.key]) {
    alwaysShowNotes.checked = changes[AlwaysShowNotesPreference.key].newValue === true;
  }
  if (changes[SidebarDensityPreference.key]) SidebarDensityPreference.load().then(showDensity, () => {});
});
void loadSidebarSettings();
