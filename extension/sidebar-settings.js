"use strict";

// Needs tab-age.js and appearance-preferences.js.
const showTabAge = document.getElementById("show-tab-age");
const tabDividers = document.getElementById("tab-dividers");
const alwaysShowNotes = document.getElementById("always-show-notes");
const densityChoice = document.getElementById("density");
const foldButtonChoice = document.getElementById("fold-button");
const clickFolds = document.getElementById("click-folds");
const sidebarSettingsStatus = document.getElementById("sidebar-settings-status");
document.getElementById("show-tab-age-description").textContent = t("optionsShowTabAgeDescription", ageExamples());

function showDensity(density) {
  densityChoice.value = density;
}

function showFoldButton(place) {
  foldButtonChoice.value = place;
}

async function loadSidebarSettings() {
  try {
    const [ages, dividers, notes, density, foldButton, folds] = await Promise.all([
      TabAgePreference.load(),
      TabDividersPreference.load(),
      AlwaysShowNotesPreference.load(),
      SidebarDensityPreference.load(),
      FoldButtonPreference.load(),
      ClickFoldsPreference.load(),
    ]);
    showTabAge.checked = ages;
    tabDividers.checked = dividers;
    alwaysShowNotes.checked = notes;
    showDensity(density);
    showFoldButton(foldButton);
    clickFolds.checked = folds;
    for (const input of [showTabAge, tabDividers, alwaysShowNotes, densityChoice, foldButtonChoice, clickFolds]) {
      input.disabled = false;
    }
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
densityChoice.onchange = () =>
  saveSidebarSetting(
    () => SidebarDensityPreference.set(densityChoice.value),
    () => SidebarDensityPreference.load().then(showDensity, () => {}),
  );
foldButtonChoice.onchange = () =>
  saveSidebarSetting(
    () => FoldButtonPreference.set(foldButtonChoice.value),
    () => FoldButtonPreference.load().then(showFoldButton, () => {}),
  );
clickFolds.onchange = () =>
  saveSidebarSetting(
    () => ClickFoldsPreference.set(clickFolds.checked),
    () => {
      clickFolds.checked = !clickFolds.checked;
    },
  );
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[TabAgePreference.key]) showTabAge.checked = changes[TabAgePreference.key].newValue !== false;
  if (changes[TabDividersPreference.key]) tabDividers.checked = changes[TabDividersPreference.key].newValue === true;
  if (changes[AlwaysShowNotesPreference.key]) {
    alwaysShowNotes.checked = changes[AlwaysShowNotesPreference.key].newValue === true;
  }
  if (changes[SidebarDensityPreference.key]) SidebarDensityPreference.load().then(showDensity, () => {});
  if (changes[FoldButtonPreference.key]) FoldButtonPreference.load().then(showFoldButton, () => {});
  if (changes[ClickFoldsPreference.key]) clickFolds.checked = changes[ClickFoldsPreference.key].newValue !== false;
});
void loadSidebarSettings();
