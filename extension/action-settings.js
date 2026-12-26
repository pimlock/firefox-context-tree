"use strict";

let actionRequestId;
let actionUpdating = false;
let actionExpiry;
let actionWindowId;
let actionPolicyId;
let actionSettingsRevision = 0;
const approveEverything = document.getElementById("approve-everything");

async function callActionSettings(action, params = {}) {
  const reply = await browser.runtime.sendMessage({actionSettings: action, ...params});
  if (!reply.ok) throw new Error(replyError(reply));
  return reply.result;
}

function actionText(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

// The steps of a pending batch, as the approval card lists them: what each does and the exact tabs. Websites write the
// titles, and tools the notes.
function actionStepGroups(record) {
  const contexts = new Map(record.snapshots.map(c => [c.id, c.name]));
  const names = new Map(
    record.steps.flatMap(step => step.before.flatMap(c => c.tabs.map(t => [t.id, plainText(t.title) || t.url]))),
  );
  return record.steps.map((step, index) => {
    const op = step.operation;
    const shown = [
      contexts.get(op.contextId),
      contexts.get(op.destinationId),
      names.get(op.tabId),
      names.get(op.parentId),
    ];
    const [context, destination, tab, parent] = ["{0}", "{1}", "{2}", "{3}"];
    const summaries = {
      archive: () =>
        step.windows > 1 ? tp("actionStepArchiveWindows", step.windows, context) : t("actionStepArchive", context),
      move: () => tp("actionStepMove", step.tabs.length, [context, destination]),
      close: () => tp("actionStepClose", step.tabs.length, context),
      note: () => (op.tabId ? t("actionStepNote", [tab, context]) : t("actionStepContextNote", context)),
      reparent: () =>
        op.parentId === null
          ? t("actionStepReparentRoot", [tab, context])
          : t("actionStepReparent", [tab, parent, context]),
    };
    const group = document.createElement("details");
    group.open = true;
    const summary = t("actionStepNumber", [formatNumber(index + 1), summaries[op.type]()]);
    group.append(appendNamed(document.createElement("summary"), summary, shown));
    if (step.tabs.length) {
      const tabs = document.createElement("ul");
      for (const tab of step.tabs) {
        const row = appendNamed(document.createElement("li"), "{0}", [plainText(tab.title) || tab.url]);
        row.append(`\n${tab.url}`);
        row.className = "action-tab";
        tabs.append(row);
      }
      group.append(tabs);
    }
    if (op.note !== undefined) {
      const original = op.tabId
        ? (step.before[0].tabs.find(t => t.id === op.tabId)?.note ?? "")
        : (step.before[0].note ?? "");
      group.append(
        actionText("p", t("actionCurrentNote")),
        actionText("pre", plainLines(original) || t("actionEmptyNote")),
      );
      group.append(
        actionText("p", t("actionReplacementNote")),
        actionText("pre", plainLines(op.note) || t("actionClearNote")),
      );
    }
    return group;
  });
}

// What the approval card says for each context that the batch leaves without tabs, or null when no saved tab is lost.
function lostTabsWarning({lost, id}) {
  if (!lost?.length) return null;
  const warning = document.createElement("div");
  warning.id = `lost-tabs-${id}`;
  warning.className = "warning lost-tabs";
  for (const {name, tabs, unlisted} of lost) {
    const text =
      unlisted === tabs
        ? tp("actionLosesUnopenedTabs", tabs, "{0}")
        : [
            tp("actionLosesSavedTabs", tabs, "{0}"),
            ...(unlisted ? [tp("actionLosesAlsoUnopened", unlisted)] : []),
          ].join(" ");
    warning.append(appendNamed(document.createElement("p"), text, [name]));
  }
  return warning;
}

async function renderActionSettings() {
  const revision = ++actionSettingsRevision;
  const [record, policy, grant] = await Promise.all([
    callActionSettings("status"),
    callActionSettings("policy"),
    callActionSettings("window-status"),
  ]);
  if (revision !== actionSettingsRevision) return;
  const approvalsDisabled = policy?.enabled === true;
  actionPolicyId = policy?.id ?? null;
  approveEverything.checked = approvalsDisabled;
  approveEverything.disabled = false;
  document.getElementById("approve-everything-warning").hidden = !approvalsDisabled;
  const details = document.getElementById("action-details");
  const approve = document.getElementById("action-approve");
  const approveWindow = document.getElementById("action-approve-window");
  const reject = document.getElementById("action-reject");
  const state = document.getElementById("action-state");
  clearTimeout(actionExpiry);
  const activeWindow = !approvalsDisabled && grant?.expiresAt > Date.now();
  document.getElementById("action-window").hidden = !activeWindow;
  actionWindowId = activeWindow ? grant.id : undefined;
  if (activeWindow) {
    const until = formatDate(grant.expiresAt, {timeStyle: "medium"});
    document.getElementById("action-window-state").textContent =
      grant.scope === "all-clients" ? t("actionWindowStateAll", until) : t("actionWindowStateClient", until);
  }
  details.replaceChildren();
  const pending = !approvalsDisabled && record?.state === "pending" && record.expiresAt > Date.now();
  const canApproveWindow = !approvalsDisabled && !activeWindow;
  details.hidden = !pending;
  approve.hidden = true;
  approveWindow.disabled = actionUpdating;
  document.getElementById("action-window-row").hidden = !canApproveWindow;
  reject.hidden = true;
  actionRequestId = undefined;
  state.className = pending ? "status-panel" : "status-panel idle";
  if (!pending) {
    state.textContent = approvalsDisabled ? t("actionPromptsDisabled") : t("actionNonePending");
    if (activeWindow) actionExpiry = setTimeout(refreshActionSettings, Math.max(0, grant.expiresAt - Date.now()));
    return;
  }
  actionRequestId = record.id;
  state.textContent = tp("actionRequestSteps", record.steps.length, record.id);
  details.append(actionText("p", t("actionCompareCode", record.code)));
  const warning = lostTabsWarning(record);
  details.append(...actionStepGroups(record), ...(warning ? [warning] : []));
  approve.setAttribute("aria-describedby", warning?.id ?? "");
  details.append(
    actionText("p", t("actionExpiry", formatDate(record.expiresAt, {timeStyle: "medium"}))),
    actionText("p", t("actionExpiryNote")),
  );
  approve.hidden = false;
  reject.hidden = false;
  actionExpiry = setTimeout(
    refreshActionSettings,
    Math.max(0, Math.min(record.expiresAt, activeWindow ? grant.expiresAt : Infinity) - Date.now()),
  );
}

function refreshActionSettings() {
  return renderActionSettings().catch(error => {
    document.getElementById("action-status").textContent = error.message;
  });
}

// The switch's last state, when it was changed while another change was being saved.
let nextPolicy;
let turningPolicyOn = false;
let turnedPolicyOff;

async function changeActionSettings(action) {
  if (actionUpdating) {
    if (action === "set-policy") {
      nextPolicy = approveEverything.checked;
      // Saving can wait for a running batch. Turning it off must not, or a request waiting behind it runs unasked.
      if (turningPolicyOn && !nextPolicy) {
        turnedPolicyOff ??= callActionSettings("set-policy", {enabled: false, policyId: actionPolicyId});
      }
    }
    return;
  }
  actionUpdating = true;
  const buttons = ["action-approve", "action-approve-window", "action-reject", "action-window-revoke"].map(id =>
    document.getElementById(id),
  );
  buttons.forEach(button => {
    button.disabled = true;
  });
  const status = document.getElementById("action-status");
  status.textContent = "";
  try {
    const params =
      action === "set-policy"
        ? {enabled: approveEverything.checked, policyId: actionPolicyId}
        : action === "revoke-window"
          ? {windowId: actionWindowId}
          : action === "approve-window"
            ? {scope: "all-clients"}
            : {id: actionRequestId};
    turningPolicyOn = params.enabled === true;
    await callActionSettings(action, params);
    await turnedPolicyOff;
    await renderActionSettings();
    const messages = {
      approve: () => t("actionApproved"),
      "approve-window": () => t("actionWindowEnabled"),
      "revoke-window": () => t("actionWindowStopped"),
      reject: () => t("actionRejected"),
      "set-policy": () => (approveEverything.checked ? t("actionPolicyEnabled") : t("actionPolicyDisabled")),
    };
    status.textContent = messages[action]();
  } catch (error) {
    await renderActionSettings().catch(() => {});
    status.textContent = error.message;
  } finally {
    actionUpdating = false;
    turningPolicyOn = false;
    turnedPolicyOff = undefined;
    buttons.forEach(button => {
      button.disabled = false;
    });
    // Starting or stopping the five minutes swaps one button for the other.
    const next = {"approve-window": "action-window-revoke", "revoke-window": "action-approve-window"}[action];
    if (next) document.getElementById(next).focus();
    const wanted = nextPolicy;
    nextPolicy = undefined;
    if (wanted !== undefined && wanted !== approveEverything.checked) {
      approveEverything.checked = wanted;
      await changeActionSettings("set-policy");
    }
  }
}

document.getElementById("action-approve").onclick = () => changeActionSettings("approve");
document.getElementById("action-approve-window").onclick = () => changeActionSettings("approve-window");
document.getElementById("action-window-revoke").onclick = () => changeActionSettings("revoke-window");
document.getElementById("action-reject").onclick = () => changeActionSettings("reject");
approveEverything.onchange = () => changeActionSettings("set-policy");
browser.storage.onChanged.addListener(changes => {
  if ((changes["actionAccess.v1"] || changes["actionWindow.v1"] || changes["actionPolicy.v2"]) && !actionUpdating) {
    document.getElementById("action-status").textContent = "";
    refreshActionSettings();
  }
});
refreshActionSettings();
