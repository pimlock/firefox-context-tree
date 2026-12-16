"use strict";

const reviewForm = document.getElementById("review-form");
const reviewStatus = document.getElementById("review-status");
const reviewContexts = document.getElementById("review-contexts");
const reviewApprove = document.getElementById("review-approve");
const reviewNotes = document.getElementById("review-notes");
const reviewSavedContexts = document.getElementById("review-saved");
const reviewAllContexts = document.getElementById("review-all-contexts");
const reviewContextSelection = document.getElementById("review-context-selection");
let pairing;
let updatingReview = false;
let expiry;

async function reviewCall(action, params = {}) {
  const reply = await browser.runtime.sendMessage({reviewSettings: action, ...params});
  if (!reply.ok) throw new Error(replyError(reply));
  return reply.result;
}

async function renderReviewAccess() {
  const {pending, grant, contexts} = await reviewCall("status");
  pairing = pending;
  const badge = document.getElementById("review-badge");
  badge.textContent = pending
    ? t("reviewBadgePairing")
    : grant
      ? t("reviewBadgeConnected")
      : t("reviewBadgeDisconnected");
  badge.className = `badge ${pending ? "badge-warning" : grant ? "badge-success" : "badge-neutral"}`;
  // Only protocol 2 bridges use this single shared grant; hide it once nothing depends on it.
  const legacy = !!pending || !!grant;
  document.getElementById("review-section").hidden = !legacy;
  document.getElementById("review-nav").hidden = !legacy;
  const state = document.getElementById("review-state");
  const fingerprint = document.getElementById("review-fingerprint");
  state.textContent = pending
    ? t("reviewStatePairing")
    : grant
      ? `${grant.allContexts ? t("reviewStateAll") : t("reviewStateSelected")} ${
          grant.includeSaved ? t("reviewStateSaved") : t("reviewStateOpenOnly")
        }`
      : t("reviewStateNone");
  fingerprint.hidden = !pending;
  fingerprint.textContent = pending ? t("reviewFingerprint", pending.code) : "";
  reviewForm.hidden = !pending && !grant;
  document.getElementById("read-pair-help").hidden = !!grant || !!pending;
  document.getElementById("read-legacy-tags").hidden = !(grant?.includeTags && !grant?.includeNotes);
  document.getElementById("review-cancel").hidden = !pending;
  document.getElementById("review-revoke").hidden = !grant;
  reviewApprove.textContent = pending ? t("reviewApprove") : t("reviewSave");
  const selected = new Set(grant?.contextIds ?? []);
  reviewContexts.replaceChildren(
    ...contexts
      .sort((a, b) => a.name.localeCompare(b.name, uiLanguage))
      .map(context => {
        const label = document.createElement("label");
        label.className = "review-check";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.value = context.id;
        checkbox.checked = selected.has(context.id);
        label.append(checkbox, context.name);
        return label;
      }),
  );
  reviewNotes.checked = grant?.includeNotes === true;
  reviewSavedContexts.checked = grant?.includeSaved === true;
  reviewAllContexts.checked = grant?.allContexts ?? false;
  reviewContextSelection.hidden = reviewAllContexts.checked;
  clearTimeout(expiry);
  if (pending) expiry = setTimeout(refreshReviewAccess, Math.max(0, pending.expiresAt - Date.now()));
}

function refreshReviewAccess() {
  return renderReviewAccess().catch(error => {
    reviewStatus.textContent = error.message;
  });
}

async function changeReviewAccess(action, params, message) {
  if (updatingReview) return;
  updatingReview = true;
  const hadFocus = document.activeElement === reviewApprove;
  reviewApprove.disabled = true;
  reviewStatus.textContent = "";
  try {
    await reviewCall(action, params);
    await renderReviewAccess();
    reviewStatus.textContent = message;
  } catch (error) {
    reviewStatus.textContent = error.message;
  } finally {
    updatingReview = false;
    reviewApprove.disabled = false;
    if (hadFocus && document.activeElement === document.body) reviewApprove.focus();
  }
}

reviewForm.onsubmit = event => {
  event.preventDefault();
  const contextIds = [...reviewContexts.querySelectorAll("input:checked")].map(input => input.value);
  changeReviewAccess(
    pairing ? "approve" : "update",
    {
      contextIds,
      allContexts: reviewAllContexts.checked,
      digest: pairing?.digest,
      includeNotes: reviewNotes.checked,
      includeSaved: reviewSavedContexts.checked,
      includeTags: false,
    },
    t("reviewSaved"),
  );
};
reviewAllContexts.onchange = () => {
  reviewContextSelection.hidden = reviewAllContexts.checked;
};
document.getElementById("review-select-all").onclick = () => {
  for (const input of reviewContexts.querySelectorAll("input")) input.checked = true;
};
document.getElementById("review-deselect-all").onclick = () => {
  for (const input of reviewContexts.querySelectorAll("input")) input.checked = false;
};
document.getElementById("review-revoke").onclick = () => changeReviewAccess("revoke", {}, t("reviewRevoked"));
document.getElementById("review-cancel").onclick = () => changeReviewAccess("cancel", {}, t("reviewCanceled"));
browser.storage.onChanged.addListener(changes => {
  if (changes["reviewAccess.v1"] && !updatingReview) refreshReviewAccess();
});
refreshReviewAccess();
