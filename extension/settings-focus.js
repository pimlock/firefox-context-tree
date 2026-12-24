"use strict";

// How the palette leads to a control on Settings and gives it the focus. An address alone never does (settings-pages.js),
// as an imported context can hold any address of Settings, and one press of Space or Enter would then use the control.
// So the palette leaves a note in the extension's storage, which no address, tool or imported file can write. Settings
// takes it once, for that control only.

const SettingsFocus = {
  key: "settingsFocus.v1",
  // A note that no page took, for example because the tab did not open.
  lifetime: 10000,
  controls: ["approve-everything", "data-consent-allow"],
  async open(id) {
    await browser.storage.local.set({[this.key]: {id, at: Date.now()}});
    return browser.tabs.create({url: browser.runtime.getURL(`options.html#${id}`)});
  },
  async take(id) {
    if (!this.controls.includes(id)) return false;
    const {[this.key]: note} = await browser.storage.local.get(this.key);
    if (note?.id !== id) return false;
    await browser.storage.local.remove(this.key);
    return Date.now() - note.at < this.lifetime;
  },
};
