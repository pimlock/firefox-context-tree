"use strict";

// The number of batches that wait for approval, on the toolbar button in every window. The badge and the button's title
// hold only the number, never text from a client.

// White on this is easy to read (4.6:1), and it stands out from Firefox's light and dark toolbars (over 3:1).
const APPROVAL_BADGE_COLOR = "#b85b37";
const APPROVAL_BADGE_TEXT = "#ffffff";
// Timers can stop while the computer sleeps, but requests expire by the clock, so it is checked this often.
const APPROVAL_CHECK_MS = 30000;
let approvalCheck;
let approvalBadgeRevision = 0;
let shownApprovals = 0;

async function pendingApprovals() {
  const [record, actions] = await Promise.all([actionRecord(), apiActions()]);
  return [record, ...Object.values(actions)].filter(item => item?.state === "pending" && item.expiresAt > Date.now());
}

function approvalTitle(count) {
  const title = browser.i18n.getMessage("contextsTitle");
  if (!count) return title;
  const language = browser.i18n.getMessage("localeCode") || browser.i18n.getUILanguage();
  const form = new Intl.PluralRules(language).select(count);
  return `${title} – ${browser.i18n.getMessage(`approvalsWaiting_${form}`, [String(count)])}`;
}

async function updateApprovalBadge() {
  const revision = ++approvalBadgeRevision;
  const pending = await pendingApprovals();
  // A newer change is being read, and shows instead.
  if (revision !== approvalBadgeRevision) return;
  clearTimeout(approvalCheck);
  if (pending.length) {
    const next = Math.min(APPROVAL_CHECK_MS, ...pending.map(item => item.expiresAt - Date.now()));
    approvalCheck = setTimeout(refreshApprovalBadge, Math.max(0, next));
  }
  const count = pending.length;
  // An open palette shows it too.
  if (count !== shownApprovals) browser.runtime.sendMessage({approvalsWaiting: count}).catch(() => {});
  shownApprovals = count;
  const {browserAction} = browser;
  await Promise.all([
    browserAction.setBadgeBackgroundColor({color: APPROVAL_BADGE_COLOR}),
    browserAction.setBadgeTextColor({color: APPROVAL_BADGE_TEXT}),
    browserAction.setBadgeText({text: count ? String(count) : ""}),
    browserAction.setTitle({title: approvalTitle(count)}),
  ]);
}

function refreshApprovalBadge() {
  updateApprovalBadge().catch(() => {});
}

browser.storage.onChanged.addListener(changes => {
  if (changes[API_ACTIONS_KEY] || changes[ACTION_ACCESS_KEY]) refreshApprovalBadge();
});
refreshApprovalBadge();
