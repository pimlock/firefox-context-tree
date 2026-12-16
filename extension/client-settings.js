"use strict";

// Settings → Clients and the approval queue: pairing requests with their access choices, paired clients with
// edit and revoke, and each client's pending batch, which runs as soon as it is approved.

const clientPairings = document.getElementById("client-pairings");
const clientList = document.getElementById("client-list");
const clientStatus = document.getElementById("clients-status");
const actionQueue = document.getElementById("action-queue");
// The approval screen hides the Clients section, so a batch's outcome is shown under the queue.
const actionStatus = document.getElementById("action-status");
// A batch that takes another's place in the queue waits this long before its buttons work, so a click aimed at the
// card that just left cannot approve the new one.
const ACTION_ARM_MS = 1000;
let clientUpdating = false;
let clientExpiry;

async function clientCall(action, params = {}) {
  const reply = await browser.runtime.sendMessage({apiSettings: action, ...params});
  if (!reply.ok) throw new Error(replyError(reply));
  return reply.result;
}

function clientElement(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function clientCheck(label, checked, value) {
  const row = clientElement("label", undefined, "review-check");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  if (value !== undefined) input.value = value;
  row.append(input, label);
  return {row, input};
}

// The access choices for one client. Write applies only to the contexts it may read.
function scopeForm(scopes, contexts) {
  const form = clientElement("div", undefined, "client-scopes");
  const all = clientCheck(t("reviewAllContexts"), scopes.allContexts);
  const list = clientElement("fieldset");
  list.append(clientElement("legend", t("reviewContextsLegend")));
  const boxes = [...contexts]
    .sort((a, b) => a.name.localeCompare(b.name, uiLanguage))
    .map(context => clientCheck(context.name, scopes.contextIds.includes(context.id), context.id));
  list.append(...boxes.map(box => box.row));
  list.hidden = scopes.allContexts;
  all.input.onchange = () => {
    list.hidden = all.input.checked;
  };
  const parked = clientCheck(t("reviewSavedContexts"), scopes.parked);
  const notes = clientCheck(t("reviewNotes"), scopes.notes);
  const write = clientCheck(t("clientWrite"), scopes.write);
  form.append(all.row, list, parked.row, notes.row, write.row);
  return {
    form,
    scopes: () => ({
      allContexts: all.input.checked,
      contextIds: boxes.filter(box => box.input.checked).map(box => box.input.value),
      parked: parked.input.checked,
      notes: notes.input.checked,
      write: write.input.checked,
    }),
  };
}

function scopeSummary(scopes) {
  return [
    scopes.allContexts ? t("clientAllContexts") : tp("clientSomeContexts", scopes.contextIds.length),
    scopes.parked ? t("clientParked") : t("clientOpenOnly"),
    ...(scopes.notes ? [t("clientNotes")] : []),
    scopes.write ? t("clientProposes") : t("clientReadsOnly"),
  ].join(" · ");
}

function clientButton(label, className, run) {
  const button = clientElement("button", label, className);
  button.type = "button";
  button.onclick = run;
  return button;
}

async function changeClients(action, params, message, status = clientStatus) {
  if (clientUpdating) return;
  clientUpdating = true;
  status.textContent = "";
  try {
    const result = await clientCall(action, params);
    await renderClients();
    status.textContent = typeof message === "function" ? message(result) : message;
  } catch (error) {
    await renderClients().catch(() => {});
    status.textContent = error.message;
  } finally {
    clientUpdating = false;
  }
}

// A request from a paired client for different access starts from what that client may do now.
function pairingCard(client, contexts, current) {
  const card = clientElement("div", undefined, "client-card pairing");
  const none = {allContexts: false, contextIds: [], parked: false, notes: false, write: false};
  const start = current?.scopes ?? none;
  const choices = scopeForm({...start, write: start.write || client.write === true}, contexts);
  card.append(
    clientElement("h4", client.name),
    clientElement("p", t("clientPairingCode", client.code), "client-code"),
    clientElement("p", client.write ? t("clientAsksWrite") : t("clientAsksRead"), "description"),
    ...(current ? [clientElement("p", t("clientAlreadyHas", scopeSummary(current.scopes)), "description")] : []),
    choices.form,
  );
  const actions = clientElement("div", undefined, "actions");
  actions.append(
    clientButton(t("clientApprove"), "primary", () =>
      changeClients("approve-pairing", {clientId: client.id, scopes: choices.scopes()}, t("clientPaired", client.name)),
    ),
    clientButton(t("clientReject"), "quiet", () =>
      changeClients("reject-pairing", {clientId: client.id}, t("clientRejected", client.name)),
    ),
  );
  card.append(actions);
  return card;
}

function clientCard(client, contexts) {
  const card = clientElement("div", undefined, "client-card");
  card.clientId = client.id;
  card.append(clientElement("h4", client.name), clientElement("p", scopeSummary(client.scopes), "description"));
  const edit = clientElement("details");
  const choices = scopeForm(client.scopes, contexts);
  edit.append(clientElement("summary", t("clientEdit")), choices.form);
  const actions = clientElement("div", undefined, "actions");
  const save = clientButton(t("reviewSave"), "primary", () =>
    changeClients("update-client", {clientId: client.id, scopes: choices.scopes()}, t("clientSaved")),
  );
  actions.append(save);
  edit.append(actions);
  card.edit = edit;
  card.save = save;
  card.append(
    edit,
    clientButton(t("clientRevoke"), "danger quiet", () =>
      changeClients("revoke-client", {clientId: client.id}, t("clientRevoked", client.name)),
    ),
  );
  return card;
}

function actionCard(record) {
  const card = clientElement("div", undefined, "client-card action-card");
  card.actionId = record.id;
  card.append(clientElement("h4", t("actionFromClient", record.clientName)));
  if (record.reason) card.append(clientElement("p", t("actionReason", record.reason), "action-reason"));
  card.append(
    clientElement("p", t("actionCompareCode", record.code)),
    ...actionStepGroups(record),
    clientElement("p", t("actionExpiry", formatDate(record.expiresAt, {timeStyle: "medium"}))),
    clientElement("p", t("actionRunsNow"), "persistent-warning"),
  );
  const actions = clientElement("div", undefined, "actions");
  card.buttons = [
    clientButton(t("actionApproveRun"), "primary", () =>
      changeClients(
        "approve-action",
        {actionId: record.id},
        result => (result.state === "succeeded" ? t("actionRan") : t("actionRunFailed", result.error?.message ?? "")),
        actionStatus,
      ),
    ),
    clientButton(t("actionReject"), "quiet", () =>
      changeClients("reject-action", {actionId: record.id}, t("actionRejected"), actionStatus),
    ),
  ];
  actions.append(...card.buttons);
  card.append(actions);
  return card;
}

function armedCard(card, delayed) {
  if (!delayed) return card;
  for (const button of card.buttons) button.disabled = true;
  setTimeout(() => {
    for (const button of card.buttons) button.disabled = false;
  }, ACTION_ARM_MS);
  return card;
}

// Updates from other clients or batches rebuild the list, so a card whose data is unchanged is kept as it is, with
// any access choices not yet saved.
function reusedCard(list, data, build) {
  const key = JSON.stringify(data);
  const card = [...list.children].find(item => item.key === key) ?? build();
  card.key = key;
  return card;
}

async function renderClients() {
  const {clients, actions, contexts} = await clientCall("status");
  const pending = clients.filter(client => client.state === "pending");
  const paired = clients.filter(client => client.state === "paired");
  const badge = document.getElementById("clients-badge");
  badge.textContent = pending.length
    ? tp("clientsBadgeWaiting", pending.length)
    : paired.length
      ? tp("clientsBadgePaired", paired.length)
      : t("reviewBadgeDisconnected");
  badge.className = `badge ${pending.length ? "badge-warning" : paired.length ? "badge-success" : "badge-neutral"}`;
  const byId = new Map(paired.map(client => [client.id, client]));
  clientPairings.replaceChildren(
    ...pending.map(client => {
      const current = byId.get(client.replaces);
      return reusedCard(clientPairings, [client, current, contexts], () => pairingCard(client, contexts, current));
    }),
  );
  // A card whose client changed elsewhere is rebuilt; keep its "Edit access" open and its save button focused.
  const before = [...clientList.children];
  const open = new Set(before.filter(card => card.edit?.open).map(card => card.clientId));
  const focused = before.find(card => card.contains?.(document.activeElement))?.clientId;
  clientList.replaceChildren(
    ...paired.map(client => reusedCard(clientList, [client, contexts], () => clientCard(client, contexts))),
  );
  for (const card of clientList.children) {
    if (!open.has(card.clientId) || before.includes(card)) continue;
    card.edit.open = true;
    if (card.clientId === focused) card.save.focus();
  }
  document.getElementById("clients-empty").hidden = clients.length > 0;
  const shown = new Map([...actionQueue.children].map(card => [card.actionId, card]));
  if (actions.some(record => !shown.has(record.id))) actionStatus.textContent = "";
  actionQueue.replaceChildren(
    ...actions.map(record => shown.get(record.id) ?? armedCard(actionCard(record), shown.size > 0)),
  );
  clearTimeout(clientExpiry);
  const next = Math.min(...pending.map(client => client.expiresAt), ...actions.map(record => record.expiresAt));
  if (Number.isFinite(next)) clientExpiry = setTimeout(refreshClients, Math.max(0, next - Date.now()));
}

function refreshClients() {
  return renderClients().catch(error => {
    clientStatus.textContent = error.message;
  });
}

browser.storage.onChanged.addListener(changes => {
  if ((changes["apiClients.v1"] || changes["apiActions.v1"]) && !clientUpdating) refreshClients();
});
refreshClients();
