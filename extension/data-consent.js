"use strict";

// Firefox's permission to send tab data out of the browser, which Mozilla's add-on policies also require for programs
// on this computer. The background, Settings and the palette share this file.
// https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/

// The name a tool gave itself, without what would reorder or break the text around it: direction marks and control
// characters. Right-to-left letters need no marks. Empty if nothing visible is left; joiners stay in other names.
function toolName(name = "") {
  const plain = name
    .replace(/\s/gu, " ")
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, "")
    .trim();
  // Braille's blank and the marks of annotations show nothing either, and are not in Unicode's own list.
  return /[^\s\p{Default_Ignorable_Code_Point}\u2800\ufff9-\ufffb]/u.test(plain) ? plain : "";
}

const DataConsent = {
  // What paired tools can read: tab addresses with their times, and tab titles and notes. The manifest offers the same.
  types: ["browsingActivity", "websiteContent"],
  // Stored once the user was asked: {refused: whether the last answer in Firefox was no, askedBy: the name of the tool
  // whose request opened Settings}.
  key: "dataConsent.v1",
  page: "options.html#data-consent",
  // Chrome, and Firefox with the feature turned off, list no data permissions. There, approving a pairing is the consent.
  async allowed() {
    const {data_collection: granted} = await browser.permissions.getAll();
    return granted === undefined || this.types.every(type => granted.includes(type));
  },
  // `blocked`: the permission is missing, and a tool is paired, or waits to be paired after the user refused.
  // `until`: when the last request to pair ends, if `blocked` is only for those.
  async status() {
    const [allowed, stored] = await Promise.all([
      this.allowed(),
      browser.storage.local.get([this.key, "apiClients.v1", "reviewAccess.v1"]),
    ]);
    const clients = Object.values(stored["apiClients.v1"] ?? {});
    const {grant, pending} = stored["reviewAccess.v1"] ?? {};
    const {refused, askedBy} = stored[this.key] ?? {};
    const paired = clients.some(client => client.state === "paired") || grant !== undefined;
    const requests = [...clients.filter(client => client.state === "pending"), ...(pending ? [pending] : [])];
    const until = Math.max(0, ...requests.map(request => request.expiresAt));
    const waiting = refused === true && until > Date.now();
    return {
      allowed,
      paired,
      asked: stored[this.key] !== undefined,
      askedBy: toolName(askedBy),
      blocked: !allowed && (paired || waiting),
      ...(waiting && !paired && {until}),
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
    const {askedBy} = (await browser.storage.local.get(this.key))[this.key] ?? {};
    await browser.storage.local.set({[this.key]: {refused: !granted, ...(askedBy && {askedBy})}});
    return granted;
  },
  // For tools paired before the permission existed: opens Settings once, when one of them first asks for data. It opens
  // in the background, since the user may be typing or watching something in full screen.
  async askOnce(askedBy) {
    const {paired, asked} = await this.status();
    if (!paired || asked) return;
    await browser.tabs.create({url: browser.runtime.getURL(this.page), active: false});
    await browser.storage.local.set({[this.key]: {refused: false, ...(askedBy && {askedBy})}});
  },
  // Shows the tab that askOnce opened, or else a new one at the button.
  async show() {
    const url = browser.runtime.getURL(this.page);
    const open = (await browser.tabs.query({})).find(tab => tab.url === url);
    if (!open) return browser.tabs.create({url: browser.runtime.getURL("options.html#data-consent-allow")});
    await browser.tabs.update(open.id, {active: true});
    await browser.windows.update(open.windowId, {focused: true});
  },
};

let askingForData;

// Every request that can return a client's data passes here before it runs, and again before its answer leaves.
async function requireDataConsent(clientName) {
  if (await DataConsent.allowed()) return;
  askingForData ??= DataConsent.askOnce(clientName)
    .catch(() => {})
    .finally(() => {
      askingForData = undefined;
    });
  throw contextTreeError("dataNotAllowed");
}

// Runs a client's request with that check on both sides.
async function withDataConsent(run, clientName) {
  await requireDataConsent(clientName);
  return Promise.resolve(run()).finally(() => requireDataConsent(clientName));
}
