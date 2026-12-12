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
