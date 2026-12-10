"use strict";

const AppearancePreferences = {
  key: "sidebarAppearance.v1",
  densities: Object.freeze(["compact", "default", "comfortable"]),
  defaults: Object.freeze({density: "default", tabDividers: false}),
  normalize(stored, fallback = this.defaults) {
    return {
      density: this.densities.includes(stored?.density) ? stored.density : fallback.density,
      tabDividers: typeof stored?.tabDividers === "boolean" ? stored.tabDividers : fallback.tabDividers,
    };
  },
  async load() {
    return this.normalize((await browser.storage.local.get(this.key))[this.key]);
  },
  async save(changes) {
    const preferences = this.normalize(changes, await this.load());
    await browser.storage.local.set({[this.key]: preferences});
    return preferences;
  },
  apply(root, preferences) {
    root.dataset.density = preferences.density;
    root.dataset.tabDividers = String(preferences.tabDividers);
  },
  async watch(root) {
    browser.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && this.key in changes) this.apply(root, this.normalize(changes[this.key].newValue));
    });
    this.apply(root, await this.load());
  },
};
