"use strict";

const reviewForm = document.getElementById("review-form");
const reviewStatus = document.getElementById("review-status");
const reviewContexts = document.getElementById("review-contexts");
const reviewApprove = document.getElementById("review-approve");
const reviewNotes = document.getElementById("review-notes");
const reviewAllContexts = document.getElementById("review-all-contexts");
const reviewContextSelection = document.getElementById("review-context-selection");
let pairing;
let updatingReview = false;
let expiry;

async function reviewCall(action, params = {}) {
  const reply = await browser.runtime.sendMessage({reviewSettings: action, ...params});
  if (!reply.ok) throw new Error(reply.error);
  return reply.result;
}

async function renderReviewAccess() {
  const {pending, grant, contexts} = await reviewCall("status");
  pairing = pending;
  const badge = document.getElementById("review-badge");
  badge.textContent = pending ? "Pairing requested" : grant ? "Connected" : "Not connected";
  badge.className = `badge ${pending ? "badge-warning" : grant ? "badge-success" : "badge-neutral"}`;
  const state = document.getElementById("review-state");
  const fingerprint = document.getElementById("review-fingerprint");
  state.textContent = pending
    ? "A client is requesting access. Compare its code and choose permissions below."
    : grant
    ? grant.allContexts
      ? "The connected client can read all named contexts, including contexts created later."
      : "The connected client can read the selected contexts."
    : "No client has access. Start pairing with the CLI to grant access.";
  fingerprint.hidden = !pending;
  fingerprint.textContent = pending ? `Check that this code matches the CLI before approving: ${pending.code}` : "";
  reviewForm.hidden = !pending && !grant;
  document.getElementById("read-pair-help").hidden = !!grant || !!pending;
  document.getElementById("read-legacy-tags").hidden = !(grant?.includeTags && !grant?.includeNotes);
  document.getElementById("review-cancel").hidden = !pending;
  document.getElementById("review-revoke").hidden = !grant;
  reviewApprove.textContent = pending ? "Approve read-only access" : "Save access";
  const selected = new Set(grant?.contextIds ?? []);
  reviewContexts.replaceChildren(...contexts.sort((a, b) => a.name.localeCompare(b.name)).map(context => {
    const label = document.createElement("label");
    label.className = "review-check";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = context.id;
    checkbox.checked = selected.has(context.id);
    label.append(checkbox, context.name);
    return label;
  }));
  reviewNotes.checked = grant?.includeNotes === true;
  reviewAllContexts.checked = grant?.allContexts ?? false;
  reviewContextSelection.hidden = reviewAllContexts.checked;
  clearTimeout(expiry);
  if (pending) expiry = setTimeout(refreshReviewAccess, Math.max(0, pending.expiresAt - Date.now()));
}

function refreshReviewAccess() {
  return renderReviewAccess().catch(error => { reviewStatus.textContent = error.message; });
}

async function changeReviewAccess(action, params, message) {
  if (updatingReview) return;
  updatingReview = true;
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
  }
}

reviewForm.onsubmit = event => {
  event.preventDefault();
  const contextIds = [...reviewContexts.querySelectorAll("input:checked")].map(input => input.value);
  changeReviewAccess(pairing ? "approve" : "update",
    {contextIds, allContexts: reviewAllContexts.checked, digest: pairing?.digest, includeNotes: reviewNotes.checked, includeTags: false}, "Read-only access saved.");
};
reviewAllContexts.onchange = () => { reviewContextSelection.hidden = reviewAllContexts.checked; };
document.getElementById("review-select-all").onclick = () => {
  for (const input of reviewContexts.querySelectorAll("input")) input.checked = true;
};
document.getElementById("review-deselect-all").onclick = () => {
  for (const input of reviewContexts.querySelectorAll("input")) input.checked = false;
};
document.getElementById("review-revoke").onclick = () => changeReviewAccess("revoke", {}, "Access revoked.");
document.getElementById("review-cancel").onclick = () => changeReviewAccess("cancel", {}, "Pairing canceled.");
browser.storage.onChanged.addListener(changes => {
  if (changes["reviewAccess.v1"] && !updatingReview) refreshReviewAccess();
});
refreshReviewAccess();
