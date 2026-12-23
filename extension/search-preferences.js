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
    if (enabled && !(await browser.permissions.request({permissions: ["bookmarks"]}))) {
      throw new Error(t("searchBookmarkPermission"));
    }
    await browser.storage.local.set({[this.key]: enabled});
    return enabled;
  },
};

// The keys that turn the palette's search sources on and off. Only the ones the user chose are stored.
const SearchShortcuts = {
  key: "searchShortcuts.v2",
  // Before v2, changing one key stored all three, so an old default stored there is no choice.
  oldKey: "searchShortcuts.v1",
  oldDefaults: Object.freeze({bookmarks: "Control+B", saved: "Control+Shift+1", closed: "Control+Shift+2"}),
  defaults(mac) {
    return Object.fromEntries(Object.keys(this.oldDefaults).map(source => [source, pageKey(source, mac)]));
  },
  // The key of each source, and as `replaced` the chosen keys that the palette now uses for an action. Those sources have
  // their default instead. When another source has the new default, a source keeps its old one, or none.
  async read(mac) {
    const stored = await browser.storage.local.get([this.key, this.oldKey]);
    const isChoice = stored[this.key] ? () => true : (source, key) => key !== this.oldDefaults[source];
    const choices = Object.entries(stored[this.key] ?? stored[this.oldKey] ?? {}).filter(
      ([source, key]) => Object.hasOwn(this.oldDefaults, source) && typeof key === "string" && isChoice(source, key),
    );
    const taken = paletteKeys(mac);
    const chosen = Object.fromEntries(choices.filter(([, key]) => !taken.includes(key)));
    const free = key => !Object.values(chosen).includes(key);
    return {
      shortcuts: Object.fromEntries(
        Object.entries(this.defaults(mac)).map(([source, key]) => [
          source,
          chosen[source] ?? [key, this.oldDefaults[source]].find(free) ?? "",
        ]),
      ),
      replaced: choices.filter(([, key]) => taken.includes(key)),
    };
  },
  async load(mac) {
    return (await this.read(mac)).shortcuts;
  },
  async save(shortcuts, mac) {
    const assigned = Object.values(shortcuts).filter(Boolean);
    if (assigned.length !== new Set(assigned).size) throw new Error(t("searchDuplicateShortcut"));
    const taken = assigned.find(key => paletteKeys(mac).includes(key));
    if (taken) throw new Error(t("searchShortcutTaken", shortcutText(taken, mac)));
    const defaults = this.defaults(mac);
    const chosen = Object.fromEntries(Object.entries(shortcuts).filter(([source, key]) => key !== defaults[source]));
    await browser.storage.local.set({[this.key]: chosen});
  },
  // The source a key turns on or off. The old keys with digits still work for a source that has its default.
  sourceFor(shortcut, shortcuts, mac) {
    const sources = Object.keys(shortcuts);
    const defaults = this.defaults(mac);
    return (
      sources.find(source => shortcuts[source] === shortcut) ??
      ["saved", "closed"].find(
        source => this.oldDefaults[source] === shortcut && shortcuts[source] === defaults[source],
      )
    );
  },
};
