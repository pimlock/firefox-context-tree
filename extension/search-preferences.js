"use strict";

const SearchPreferences = {
  key: "searchIncludeBookmarks.v1",
  async load() {
    const [values, granted] = await Promise.all([
      browser.storage.local.get(this.key),
      browser.permissions.contains({permissions: ["bookmarks"]}),
    ]);
    return values[this.key] === true && granted;
  },
  async set(enabled) {
    if (enabled && !await browser.permissions.request({permissions: ["bookmarks"]})) {
      throw new Error("Allow bookmark access to include bookmarks in search.");
    }
    await browser.storage.local.set({[this.key]: enabled});
    return enabled;
  },
};
