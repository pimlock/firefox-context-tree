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

const SearchShortcuts = {
  key: "searchShortcuts.v1",
  defaults: Object.freeze({bookmarks: "Control+B", saved: "Control+Shift+1", closed: "Control+Shift+2"}),
  async load() {
    const stored = (await browser.storage.local.get(this.key))[this.key];
    return Object.fromEntries(
      Object.entries(this.defaults).map(([source, fallback]) => [
        source,
        typeof stored?.[source] === "string" ? stored[source] : fallback,
      ]),
    );
  },
  async save(shortcuts) {
    const assigned = Object.values(shortcuts).filter(Boolean);
    if (assigned.length !== new Set(assigned).size) throw new Error(t("searchDuplicateShortcut"));
    await browser.storage.local.set({[this.key]: shortcuts});
  },
  fromEvent(event) {
    if (event.isComposing || event.getModifierState?.("AltGraph") || !(event.ctrlKey || event.altKey || event.metaKey))
      return null;
    const key =
      /^Digit([0-9])$/.exec(event.code)?.[1] ??
      (/^[a-z0-9]$/i.test(event.key) ? event.key.toUpperCase() : /^Key([A-Z])$/.exec(event.code)?.[1]);
    if (!key) return null;
    return [event.ctrlKey && "Control", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Meta", key]
      .filter(Boolean)
      .join("+");
  },
  label(shortcut) {
    return shortcut.replace("Control+", "Ctrl+");
  },
};
