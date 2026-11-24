"use strict";

let actionRequestId;
let actionUpdating = false;
let actionExpiry;
let actionWindowId;
let actionPolicyId;
let actionSettingsRevision = 0;
let canApproveWindow = false;

async function callActionSettings(action, params = {}) {
  const reply = await browser.runtime.sendMessage({actionSettings: action, ...params});
  if (!reply.ok) throw new Error(reply.error);
  return reply.result;
}

function actionText(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

async function renderActionSettings() {
  const revision = ++actionSettingsRevision;
  const [record, policy, grant] = await Promise.all([callActionSettings("status"), callActionSettings("policy"), callActionSettings("window-status")]);
  if (revision !== actionSettingsRevision) return;
  const approvalsDisabled = policy?.enabled === true;
  actionPolicyId = policy?.id ?? null;
  document.getElementById("action-disable-approvals").checked = approvalsDisabled;
  const details = document.getElementById("action-details");
  const approve = document.getElementById("action-approve");
  const approveWindow = document.getElementById("action-approve-window");
  const reject = document.getElementById("action-reject");
  const state = document.getElementById("action-state");
  clearTimeout(actionExpiry);
  const activeWindow = !approvalsDisabled && grant?.expiresAt > Date.now();
  const badge = document.getElementById("action-badge");
  badge.textContent = approvalsDisabled ? "Always allowed" : activeWindow ? "Temporarily allowed" : "Approval required";
  badge.className = `badge ${approvalsDisabled || activeWindow ? "badge-warning" : "badge-neutral"}`;
  document.getElementById("action-mode").textContent = approvalsDisabled
    ? "Automatic approval is on. Turn it off below to require approval again."
    : activeWindow ? "Automatic approval is active for a limited time. You can stop it below."
    : "Each batch waits for your approval. Allow repeated changes with either option below.";
  document.getElementById("action-window").hidden = !activeWindow;
  actionWindowId = activeWindow ? grant.id : undefined;
  if (activeWindow) {
    const scope = grant.scope === "all-clients" ? "all local clients with socket access" : "the previously authorized CLI client";
    document.getElementById("action-window-state").textContent = `Automatic approval for ${scope} is enabled until ${new Date(grant.expiresAt).toLocaleTimeString()}.`;
  }
  details.replaceChildren();
  const pending = !approvalsDisabled && record?.state === "pending" && record.expiresAt > Date.now();
  canApproveWindow = !approvalsDisabled && !activeWindow;
  details.hidden = !pending;
  approve.hidden = true;
  approveWindow.hidden = false;
  approveWindow.disabled = actionUpdating || !canApproveWindow;
  reject.hidden = true;
  document.getElementById("action-window-help").textContent = approvalsDisabled
    ? "Turn off Approve all automatically to use a five-minute window."
    : activeWindow ? "The approval window is active. It ends automatically at the time shown below."
    : "Ends automatically after five minutes. No pending request is required.";
  actionRequestId = undefined;
  if (!pending) {
    state.textContent = approvalsDisabled ? "Approval prompts are disabled. Supported CLI actions require no confirmation." : "No actions awaiting approval.";
    if (activeWindow) actionExpiry = setTimeout(refreshActionSettings, Math.max(0, grant.expiresAt - Date.now()));
    return;
  }
  actionRequestId = record.id;
  state.textContent = `Request ${record.id}: ${record.steps.length} ${record.steps.length === 1 ? "step" : "steps"} awaiting approval.`;
  details.append(actionText("p", `Compare this code with the CLI: ${record.code}`));
  const contexts = new Map(record.snapshots.map(c => [c.id, c.name]));
  const names = new Map(record.steps.flatMap(step => step.before.flatMap(c => c.tabs.map(t => [t.id, t.title ?? t.url]))));
  for (const [index, step] of record.steps.entries()) {
    const op = step.operation;
    const context = contexts.get(op.contextId);
    const summaries = {
      move: `Move ${step.tabs.length} tabs from "${context}" to "${contexts.get(op.destinationId)}". Preserve links between selected tabs.`,
      close: `Close ${step.tabs.length} tabs in "${context}". Keep other tabs, including unselected children.`,
      note: `Replace the note on "${names.get(op.tabId)}" in "${context}".`,
      reparent: `Place "${names.get(op.tabId)}" under ${op.parentId === null ? "the context root" : `"${names.get(op.parentId)}"`} in "${context}".`,
    };
    const group = document.createElement("details");
    group.open = true;
    group.append(actionText("summary", `${index + 1}. ${summaries[op.type]}`));
    const tabs = document.createElement("ul");
    for (const tab of step.tabs) {
      const row = actionText("li", `${tab.title || tab.url}\n${tab.url}`);
      row.className = "action-tab";
      tabs.append(row);
    }
    group.append(tabs);
    if (op.type === "note") {
      const original = step.before[0].tabs.find(t => t.id === op.tabId)?.note ?? "";
      group.append(actionText("p", "Current note:"), actionText("pre", original || "(empty)"));
      group.append(actionText("p", "Replacement note:"), actionText("pre", op.note || "(clear note)"));
    }
    details.append(group);
  }
  details.append(actionText("p", `Expires at ${new Date(record.expiresAt).toLocaleTimeString()}. Changes to the selected contexts invalidate approval. Execution may open parked contexts temporarily. Completed steps cannot be rolled back as a batch.`));
  approve.hidden = false;
  reject.hidden = false;
  actionExpiry = setTimeout(refreshActionSettings, Math.max(0, Math.min(record.expiresAt, activeWindow ? grant.expiresAt : Infinity) - Date.now()));
}

function refreshActionSettings() {
  return renderActionSettings().catch(error => { document.getElementById("action-status").textContent = error.message; });
}

async function changeActionSettings(action) {
  if (actionUpdating) return;
  actionUpdating = true;
  const buttons = ["action-approve", "action-approve-window", "action-reject", "action-window-revoke", "action-disable-approvals"].map(id => document.getElementById(id));
  buttons.forEach(button => { button.disabled = true; });
  const status = document.getElementById("action-status");
  status.textContent = "";
  try {
    const params = action === "set-policy" ? {enabled: document.getElementById("action-disable-approvals").checked, policyId: actionPolicyId}
      : action === "revoke-window" ? {windowId: actionWindowId} : action === "approve-window" ? {scope: "all-clients"} : {id: actionRequestId};
    await callActionSettings(action, params);
    await renderActionSettings();
    const messages = {approve: "Action approved.", "approve-window": "Automatic approval enabled for five minutes.",
      "revoke-window": "Automatic approval stopped.", reject: "Request rejected.",
      "set-policy": document.getElementById("action-disable-approvals").checked ? "Approval prompts disabled until you turn them back on." : "Approval prompts restored."};
    status.textContent = messages[action];
  } catch (error) {
    await renderActionSettings().catch(() => {});
    status.textContent = error.message;
  } finally {
    actionUpdating = false;
    buttons.forEach(button => { button.disabled = button === document.getElementById("action-approve-window") && !canApproveWindow; });
  }
}

document.getElementById("action-approve").onclick = () => changeActionSettings("approve");
document.getElementById("action-approve-window").onclick = () => changeActionSettings("approve-window");
document.getElementById("action-window-revoke").onclick = () => changeActionSettings("revoke-window");
document.getElementById("action-reject").onclick = () => changeActionSettings("reject");
document.getElementById("action-disable-approvals").onchange = () => changeActionSettings("set-policy");
browser.storage.onChanged.addListener(changes => {
  if ((changes["actionAccess.v1"] || changes["actionWindow.v1"] || changes["actionPolicy.v1"]) && !actionUpdating) {
    document.getElementById("action-status").textContent = "";
    refreshActionSettings();
  }
});
refreshActionSettings();
