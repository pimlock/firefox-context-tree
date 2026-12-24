"use strict";

// Firefox's permission to send tab data out of the browser, which Mozilla's add-on policies also require for programs
// on this computer. The background, Settings and the palette share this file.
// https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/

const DataConsent = {
  // What paired tools can read: tab addresses with their times, and tab titles and notes. The manifest offers the same.
  types: ["browsingActivity", "websiteContent"],
  // Stored once the user was asked: {refused: whether the last answer in Firefox was no}.
  key: "dataConsent.v1",
  // Chrome, and Firefox with the feature turned off, list no data permissions. There, approving a pairing is the consent.
  async allowed() {
    const {data_collection: granted} = await browser.permissions.getAll();
    return granted === undefined || this.types.every(type => granted.includes(type));
  },
  // `blocked`: a tool is paired, or was refused a pairing, and the permission is missing.
  async status() {
    const [allowed, stored] = await Promise.all([
      this.allowed(),
      browser.storage.local.get([this.key, "apiClients.v1", "reviewAccess.v1"]),
    ]);
    const paired =
      Object.values(stored["apiClients.v1"] ?? {}).some(client => client.state === "paired") ||
      stored["reviewAccess.v1"]?.grant !== undefined;
    return {
      allowed,
      paired,
      asked: stored[this.key] !== undefined,
      blocked: !allowed && (paired || stored[this.key]?.refused === true),
    };
  },
  // Shows Firefox's question, unless the user allowed it before. Call it in a click or key press, before any await.
  // The background checks the permission again, so a browser that has no such question counts as a yes here.
  async request() {
    let granted;
    try {
      granted = await browser.permissions.request({data_collection: this.types});
    } catch {
      return true;
    }
    await browser.storage.local.set({[this.key]: {refused: !granted}});
    return granted;
  },
  // For tools paired before the permission existed: shows Settings once, when one of them first asks for data.
  async askOnce() {
    const {paired, asked} = await this.status();
    if (!paired || asked) return;
    await browser.tabs.create({url: browser.runtime.getURL("options.html#tools")});
    await browser.storage.local.set({[this.key]: {refused: false}});
  },
};

let askingForData;

// Every request that can return a client's data passes here before it runs, and again before its answer leaves.
async function requireDataConsent() {
  if (await DataConsent.allowed()) return;
  askingForData ??= DataConsent.askOnce()
    .catch(() => {})
    .finally(() => {
      askingForData = undefined;
    });
  throw contextTreeError("dataNotAllowed");
}

// Runs a client's request with that check on both sides.
async function withDataConsent(run) {
  await requireDataConsent();
  return Promise.resolve(run()).finally(requireDataConsent);
}
