"use strict";

// Settings → Tabs and contexts, shared by Settings and the command palette. The background reads the same keys.

const FollowMovesPreference = {
  key: "followMovedTabs.v1",
  async load() {
    return (await browser.storage.local.get(this.key))[this.key] === true;
  },
  async set(follow) {
    await browser.storage.local.set({[this.key]: follow});
    return follow;
  },
};

// Where Firefox's new tab button and shortcut place a tab.
const NewTabPositionPreference = {
  key: "newTabPosition.v1",
  values: Object.freeze(["root", "child", "below"]),
  normalize(value) {
    return this.values.includes(value) ? value : "root";
  },
  async load() {
    return this.normalize((await browser.storage.local.get(this.key))[this.key]);
  },
  async set(position) {
    const value = this.normalize(position);
    await browser.storage.local.set({[this.key]: value});
    return value;
  },
};
