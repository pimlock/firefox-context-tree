"use strict";

let actionRequestId;
let actionUpdating = false;
let actionExpiry;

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
  const record = await callActionSettings("status");
  const details = document.getElementById("action-details");
  const approve = document.getElementById("action-approve");
  const reject = document.getElementById("action-reject");
  const state = document.getElementById("action-state");
  clearTimeout(actionExpiry);
  details.replaceChildren();
  const pending = record?.state === "pending" && record.expiresAt > Date.now();
  details.hidden = !pending;
  approve.hidden = true;
  reject.hidden = true;
  actionRequestId = undefined;
  if (!pending) {
    state.textContent = "No actions awaiting approval.";
    return;
  }
  actionRequestId = record.id;
  state.textContent = `Request ${record.id}: ${record.steps.length} steps awaiting approval.`;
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
  actionExpiry = setTimeout(refreshActionSettings, Math.max(0, record.expiresAt - Date.now()));
}

function refreshActionSettings() {
  return renderActionSettings().catch(error => { document.getElementById("action-status").textContent = error.message; });
}

async function changeActionSettings(action) {
  if (actionUpdating) return;
  actionUpdating = true;
  const buttons = [document.getElementById("action-approve"), document.getElementById("action-reject")];
  buttons.forEach(button => { button.disabled = true; });
  const status = document.getElementById("action-status");
  status.textContent = "";
  try {
    await callActionSettings(action, {id: actionRequestId});
    await renderActionSettings();
    status.textContent = action === "approve" ? "Action approved." : "Request rejected.";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    actionUpdating = false;
    buttons.forEach(button => { button.disabled = false; });
  }
}

document.getElementById("action-approve").onclick = () => changeActionSettings("approve");
document.getElementById("action-reject").onclick = () => changeActionSettings("reject");
browser.storage.onChanged.addListener(changes => {
  if (changes["actionAccess.v1"] && !actionUpdating) {
    document.getElementById("action-status").textContent = "";
    refreshActionSettings();
  }
});
refreshActionSettings();
