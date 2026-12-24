"use strict";

// Settings → Tools and agents: says when tools get nothing because Firefox's data permission is missing, and asks for
// it. Needs data-consent.js.

const consentNotice = document.getElementById("data-consent");
const consentAllow = document.getElementById("data-consent-allow");
const consentStatus = document.getElementById("data-consent-status");
const consentAsked = document.getElementById("data-consent-asked");
const settingsPage = document.getElementById("settings-main");
let askingFirefox = false;
let noticeShown = false;
let consentExpiry;
// Set while this is the page that the background opened (DataConsent.askOnce).
const openedForConsent = () => location.hash === "#data-consent";

async function showDataConsent() {
  const {allowed, blocked, askedBy, until} = await DataConsent.status();
  clearTimeout(consentExpiry);
  if (until) consentExpiry = setTimeout(refreshDataConsent, until - Date.now());
  const focused = consentNotice.contains(document.activeElement);
  // A request to pair says what Firefox will ask.
  settingsPage.dataset.consent = allowed ? "given" : "needed";
  const appears = blocked && !noticeShown;
  noticeShown = blocked;
  consentNotice.hidden = !blocked;
  consentAsked.hidden = !openedForConsent();
  // The name comes from the tool.
  consentAsked.replaceChildren();
  appendNamed(consentAsked, askedBy ? t("dataConsentAsked", "{0}") : t("dataConsentAskedUnnamed"), [askedBy]);
  if (openedForConsent()) {
    if (appears) consentNotice.focus();
    // Nothing is left to say, so the tab gets the page's own title.
    if (!blocked) {
      history.replaceState(null, "", "#tools");
      showSettings();
    }
  }
  consentAllow.disabled = !blocked;
  if (!blocked) consentStatus.textContent = "";
  // Hiding the button drops the focus on it.
  if (!blocked && focused) document.getElementById("bridge-enabled").focus({preventScroll: true});
}

function refreshDataConsent() {
  return showDataConsent().catch(error => {
    document.getElementById("clients-status").textContent = error.message;
  });
}

// Asks in the user's click, before anything is awaited. Returns whether the tools may have the data, or null while
// Firefox's question is already open.
async function askFirefox() {
  if (askingFirefox) return null;
  askingFirefox = true;
  try {
    const granted = await DataConsent.request();
    await refreshDataConsent();
    return granted;
  } finally {
    askingFirefox = false;
  }
}

consentAllow.onclick = async () => {
  consentStatus.textContent = "";
  const granted = await askFirefox();
  if (granted === null) return;
  if (granted) document.getElementById("clients-status").textContent = t("dataConsentAllowed");
  else consentStatus.textContent = t("dataConsentRefused");
};
function noteOpenedForConsent() {
  if (openedForConsent()) settingsPage.dataset.openedFor = "data-consent";
  else delete settingsPage.dataset.openedFor;
}
noteOpenedForConsent();
window.addEventListener("hashchange", () => {
  noteOpenedForConsent();
  refreshDataConsent();
});
// The user can also change the permission in Firefox's Add-ons Manager.
browser.permissions.onAdded.addListener(refreshDataConsent);
browser.permissions.onRemoved.addListener(refreshDataConsent);
browser.storage.onChanged.addListener(changes => {
  if ([DataConsent.key, "apiClients.v1", "reviewAccess.v1"].some(key => changes[key])) refreshDataConsent();
});
refreshDataConsent();
