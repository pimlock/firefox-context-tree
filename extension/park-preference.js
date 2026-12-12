"use strict";

const ParkConfirmPreference = {
  key: "askBeforeParking.v1",
  async load() {
    return (await browser.storage.local.get(this.key))[this.key] !== false;
  },
  async set(ask) {
    await browser.storage.local.set({[this.key]: ask});
    return ask;
  },
};
