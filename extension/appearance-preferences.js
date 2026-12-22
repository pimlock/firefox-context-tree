"use strict";

const SidebarDensityPreference = {
  key: "sidebarDensity.v1",
  values: Object.freeze(["compact", "default", "comfortable"]),
  async load() {
    const stored = (await browser.storage.local.get(this.key))[this.key];
    return this.values.includes(stored) ? stored : "default";
  },
  async set(density) {
    if (!this.values.includes(density)) return this.load();
    await browser.storage.local.set({[this.key]: density});
    return density;
  },
};

const TabDividersPreference = {
  key: "sidebarTabDividers.v1",
  async load() {
    return (await browser.storage.local.get(this.key))[this.key] === true;
  },
  async set(shown) {
    await browser.storage.local.set({[this.key]: shown});
    return shown;
  },
};

const AlwaysShowNotesPreference = {
  key: "sidebarAlwaysShowNotes.v1",
  async load() {
    return (await browser.storage.local.get(this.key))[this.key] === true;
  },
  async set(shown) {
    await browser.storage.local.set({[this.key]: shown});
    return shown;
  },
};

// Where a tab with child tabs has its collapse button: a small box on the site icon, or a count at the end of the row.
const FoldButtonPreference = {
  key: "sidebarFoldButton.v1",
  values: Object.freeze(["icon", "count"]),
  async load() {
    const stored = (await browser.storage.local.get(this.key))[this.key];
    return this.values.includes(stored) ? stored : "icon";
  },
  async set(place) {
    if (!this.values.includes(place)) return this.load();
    await browser.storage.local.set({[this.key]: place});
    return place;
  },
};

// Whether a click on the active tab's row folds or expands its branch.
const ClickFoldsPreference = {
  key: "sidebarClickFolds.v1",
  async load() {
    return (await browser.storage.local.get(this.key))[this.key] !== false;
  },
  async set(on) {
    await browser.storage.local.set({[this.key]: on});
    return on;
  },
};
