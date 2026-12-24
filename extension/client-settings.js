"use strict";

// Settings → Tools and agents: pairing requests with their access choices, what each paired client may do, and each
// client's pending batch, which runs as soon as it is approved. A change to a paired client is saved at once.

const clientPairings = document.getElementById("client-pairings");
const clientList = document.getElementById("client-list");
const clientStatus = document.getElementById("clients-status");
const actionQueue = document.getElementById("action-queue");
const actionStatus = document.getElementById("action-status");
const CHANGE_TYPES = ["move", "close", "note", "reparent"];
// A batch that takes another's place in the queue waits this long before its buttons work, so a click aimed at the
// card that just left cannot approve the new one.
const ACTION_ARM_MS = 1000;
const clientChanges = new Set();
// The paired clients with every change made so far, also the ones still being saved.
let pairedClients = new Map();
let clientUpdates = 0;
let showPairedClients = () => {};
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

function clientCheck(label, checked, focusKey, value) {
  const row = clientElement("label", undefined, "check");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  input.focusKey = focusKey;
  if (value !== undefined) input.value = value;
  row.append(input, label);
  return {row, input};
}

function changeTypeLabel(type) {
  return {
    move: t("actionCapabilityMove"),
    close: t("actionCapabilityClose"),
    note: t("actionCapabilityNotes"),
    reparent: t("actionCapabilityParents"),
  }[type];
}

// How a client's changes are handled: it makes none, each batch asks first, or they all run without asking.
function accessLevel({scopes, autoApprove = []}) {
  if (!scopes.write) return "read";
  return autoApprove.length === CHANGE_TYPES.length ? "auto" : "ask";
}

function levelAccess(level) {
  return {write: level !== "read", autoApprove: level === "auto" ? [...CHANGE_TYPES] : []};
}

function levelLabel(level) {
  return {read: t("accessRead"), ask: t("accessAsk"), auto: t("accessAuto")}[level];
}

// The contexts and details a client may read, shared by pairing requests and paired clients.
function scopeChoices(scopes, contexts) {
  const all = clientCheck(t("scopeAllContexts"), scopes.allContexts, "all");
  const list = clientElement("fieldset", undefined, "context-choices");
  list.append(clientElement("legend", t("reviewContextsLegend")));
  const boxes = [...contexts]
    .sort((a, b) => a.name.localeCompare(b.name, uiLanguage))
    .map(context =>
      clientCheck(context.name, scopes.contextIds.includes(context.id), `context-${context.id}`, context.id),
    );
  list.append(...boxes.map(box => box.row));
  list.hidden = scopes.allContexts || !boxes.length;
  const parked = clientCheck(t("scopeParked"), scopes.parked, "parked");
  const notes = clientCheck(t("scopeNotes"), scopes.notes, "notes");
  return {all, list, boxes, parked, notes, rows: [all.row, list, parked.row, notes.row]};
}

function scopeSummary(scopes) {
  return [
    scopes.allContexts ? t("clientAllContexts") : tp("clientSomeContexts", scopes.contextIds.length),
    scopes.parked ? t("clientParked") : t("clientOpenOnly"),
    ...(scopes.notes ? [t("clientNotes")] : []),
  ].join(" · ");
}

function accessSummary(client) {
  const {autoApprove = []} = client;
  const some = accessLevel(client) === "ask" && autoApprove.length > 0;
  return [
    scopeSummary(client.scopes),
    ...(some ? [t("clientSkips", autoApprove.map(changeTypeLabel).join(", "))] : []),
  ].join(" · ");
}

function clientButton(label, className, run) {
  const button = clientElement("button", label, className);
  button.type = "button";
  button.onclick = run;
  return button;
}

// A change is sent at once, also while a batch runs, so that taking access away can stop that batch. The background
// saves changes in the order they were sent. The same button pressed twice counts once. `message` is a text, or a message
// for showNamed and the tool's name.
async function changeClients(action, params, message, status = clientStatus) {
  const key = action === "update-client" ? Symbol(action) : `${action} ${params.clientId ?? params.actionId}`;
  if (clientChanges.has(key)) return;
  clientChanges.add(key);
  const pressed = document.activeElement;
  status.textContent = "";
  try {
    const result = await clientCall(action, params);
    await renderClients();
    if (Array.isArray(message)) showNamed(status, ...message);
    else status.textContent = typeof message === "function" ? message(result) : message;
  } catch (error) {
    await renderClients().catch(() => {});
    status.textContent = error.message;
  } finally {
    clientChanges.delete(key);
    // Answering a request or removing a tool takes the pressed button away.
    if (pressed?.isConnected === false && document.activeElement === document.body) {
      document.querySelector(".pane:not([hidden]) h1")?.focus({preventScroll: true});
    }
  }
}

// Saving waits for a running batch. Show a paired client's new access now, so that the next change starts from it.
function showAccess(clientId, {scopes, autoApprove}) {
  const client = pairedClients.get(clientId);
  if (!client) return;
  pairedClients.set(clientId, {...client, scopes, autoApprove});
  clientUpdates++;
  showPairedClients();
}

// Saves a change to a paired client's access. It starts from the changes made before it, saved or not.
function updateClient(clientId, change) {
  const client = pairedClients.get(clientId);
  if (!client) return;
  const {autoApprove, ...scopes} = change({...client.scopes, autoApprove: client.autoApprove ?? []});
  showAccess(clientId, {scopes, autoApprove});
  return changeClients("update-client", {clientId, scopes, autoApprove}, "");
}

// A request from a paired client for different access starts from what that client may do now.
function pairingCard(client, contexts, current, approvesEverything) {
  const card = clientElement("div", undefined, "card client-card pairing");
  const none = {allContexts: false, contextIds: [], parked: false, notes: false, write: false};
  const start = current?.scopes ?? none;
  const write = start.write || client.write === true;
  const choices = scopeChoices(start, contexts);
  choices.all.input.onchange = () => {
    choices.list.hidden = choices.all.input.checked || !contexts.length;
  };
  const level = clientElement("select");
  for (const value of ["read", "ask", "auto"]) {
    const option = clientElement("option", levelLabel(value));
    option.value = value;
    level.append(option);
  }
  level.value = accessLevel({scopes: {write}, autoApprove: current?.autoApprove});
  const levelRow = clientElement("label", undefined, "level-choice");
  levelRow.append(t("clientMay"), level);
  const form = clientElement("div", undefined, "client-scopes");
  form.append(...choices.rows, levelRow);
  // While everything is approved automatically, there is nothing to choose. This is what the client has afterwards.
  const later = {
    scopes: {...(current ? start : {...none, allContexts: true}), write},
    autoApprove: current?.autoApprove ?? [],
  };
  const access = () => {
    if (approvesEverything) return later;
    const {write: mayWrite, autoApprove} = levelAccess(level.value);
    return {
      scopes: {
        allContexts: choices.all.input.checked,
        contextIds: choices.boxes.filter(box => box.input.checked).map(box => box.input.value),
        parked: choices.parked.input.checked,
        notes: choices.notes.input.checked,
        write: mayWrite,
      },
      autoApprove:
        level.value === "ask" && current && accessLevel(current) === "ask" ? (current.autoApprove ?? []) : autoApprove,
    };
  };
  card.append(
    appendNamed(clientElement("h2"), t("clientWantsAccess", "{0}"), [client.name]),
    clientElement("p", t("clientPairingCode", client.code), "client-code"),
    clientElement("p", client.write ? t("clientAsksWrite") : t("clientAsksRead"), "description"),
    ...(current
      ? [
          clientElement(
            "p",
            t("clientAlreadyHas", `${levelLabel(accessLevel(current))} · ${accessSummary(current)}`),
            "description",
          ),
        ]
      : []),
    ...(approvesEverything
      ? [
          clientElement("p", t("clientGetsEverything"), "warning"),
          clientElement(
            "p",
            t("clientKeepsAccess", `${levelLabel(accessLevel(later))} · ${accessSummary(later)}`),
            "description",
          ),
        ]
      : [form]),
  );
  card.append(clientElement("p", t("clientFirefoxAsks"), "description firefox-asks"));
  const refused = clientElement("p", "", "warning");
  refused.setAttribute("role", "status");
  card.append(refused);
  const actions = clientElement("div", undefined, "actions");
  actions.append(
    clientButton(t("clientApprove"), "primary", async () => {
      const approved = access();
      // Before anything is awaited: Firefox shows its question only while it handles the click.
      const granted = await askFirefox();
      if (granted === null) return;
      if (granted) refused.textContent = "";
      else showNamed(refused, t("clientNotPaired", "{0}"), client.name);
      if (!granted) return;
      showAccess(client.replaces, approved);
      return changeClients("approve-pairing", {clientId: client.id, ...approved}, [
        t("clientPaired", "{0}"),
        client.name,
      ]);
    }),
    clientButton(t("clientReject"), "", () =>
      changeClients("reject-pairing", {clientId: client.id}, [t("clientRejected", "{0}"), client.name]),
    ),
  );
  card.append(actions);
  return card;
}

// What the context-tree clients are for. Others show only the name they paired with.
function clientAbout(name) {
  return (
    {"Command line": ["cli", t("clientAboutCli")], Alfred: ["search", t("clientAboutAlfred")]}[name] ?? ["plug", ""]
  );
}

function clientHeading(client) {
  const [icon, about] = clientAbout(client.name);
  const heading = clientElement("div", undefined, "client-heading");
  const names = clientElement("div", undefined, "row-text");
  names.append(clientElement("h3", client.name), ...(about ? [clientElement("p", about, "description")] : []));
  heading.append(clientElement("span", undefined, `client-icon icon-${icon}`), names);
  return heading;
}

function removeButton(client) {
  const button = clientButton(t("clientRevoke"), "danger quiet", () =>
    changeClients("revoke-client", {clientId: client.id}, [t("clientRevoked", "{0}"), client.name]),
  );
  button.setAttribute("aria-label", t("clientRevokeName", client.name));
  button.focusKey = "remove";
  return button;
}

// While everything is approved automatically, a tool's own access does not apply.
function connectedCard(client) {
  const card = clientElement("div", undefined, "card client-card client-summary");
  card.clientId = client.id;
  card.append(clientHeading(client), removeButton(client));
  return card;
}

function clientCard(client, contexts) {
  const card = clientElement("div", undefined, "card client-card");
  const current = accessLevel(client);
  card.clientId = client.id;
  const levels = clientElement("div", undefined, "segmented");
  levels.setAttribute("role", "group");
  levels.setAttribute("aria-label", t("clientChangesBy", client.name));
  for (const level of ["read", "ask", "auto"]) {
    const button = clientButton(levelLabel(level), "", () => {
      if (level !== current) return updateClient(client.id, access => ({...access, ...levelAccess(level)}));
    });
    button.setAttribute("aria-pressed", String(level === current));
    button.focusKey = level === current ? "level" : `level-${level}`;
    levels.append(button);
  }
  const heading = clientHeading(client);
  heading.append(levels);

  const choices = scopeChoices(client.scopes, contexts);
  const save = (input, change) => {
    input.onchange = () => {
      const {checked} = input;
      return updateClient(client.id, access => change(access, checked));
    };
  };
  // Turning this off keeps every context there is now, so the list starts from what the client already reads.
  save(choices.all.input, (access, allContexts) => ({
    ...access,
    allContexts,
    contextIds: allContexts ? [] : contexts.map(context => context.id),
  }));
  for (const {input} of choices.boxes) {
    save(input, (access, checked) => ({
      ...access,
      contextIds: [...access.contextIds.filter(id => id !== input.value), ...(checked ? [input.value] : [])],
    }));
  }
  save(choices.parked.input, (access, parked) => ({...access, parked}));
  save(choices.notes.input, (access, notes) => ({...access, notes}));

  const details = clientElement("details");
  const summary = clientElement("summary", accessSummary(client));
  summary.focusKey = "summary";
  const columns = clientElement("div", undefined, "client-access");
  const sees = clientElement("div");
  sees.append(clientElement("h4", t("clientSees")), ...choices.rows);
  columns.append(sees);
  if (current === "ask") {
    const skips = clientElement("div");
    skips.append(clientElement("h4", t("clientSkipAsking")));
    for (const type of CHANGE_TYPES) {
      const {row, input} = clientCheck(changeTypeLabel(type), client.autoApprove?.includes(type) === true, type);
      save(input, (access, checked) => ({
        ...access,
        autoApprove: CHANGE_TYPES.filter(item => (item === type ? checked : access.autoApprove.includes(item))),
      }));
      skips.append(row);
    }
    columns.append(skips);
  }
  details.append(summary, columns, removeButton(client));
  card.edit = details;
  card.append(heading, ...(current === "auto" ? [clientElement("p", t("clientAutoWarning"), "warning")] : []), details);
  return card;
}

// Moving a card drops the focus inside it.
function replaceCards(list, cards) {
  if (cards.length === list.children.length && cards.every((card, index) => card === list.children[index])) return;
  const active = document.activeElement;
  list.replaceChildren(...cards);
  if (active?.isConnected && active !== document.activeElement) active.focus({preventScroll: true});
}

function descendants(element) {
  return [...(element.children ?? [])].flatMap(child => [child, ...descendants(child)]);
}

// A card whose client changed is rebuilt. Keep its details open and the focus on the same control, or on the level
// when the change removed that control.
function replaceClientCards(cards) {
  const before = [...clientList.children];
  const open = new Set(before.filter(card => card.edit?.open).map(card => card.clientId));
  const focused = before.find(card => card.contains?.(document.activeElement));
  const focusKey = document.activeElement?.focusKey;
  replaceCards(clientList, cards);
  for (const card of cards) {
    if (before.includes(card)) continue;
    if (card.edit && open.has(card.clientId)) card.edit.open = true;
    if (!focusKey || card.clientId !== focused?.clientId) continue;
    const controls = descendants(card);
    const control = key => controls.find(item => item.focusKey === key);
    (control(focusKey) ?? control("level") ?? control("remove")).focus();
  }
}

// How many tools ask first, never ask, or only read, for the link on Home.
function levelsSummary(clients) {
  const count = level => clients.filter(client => accessLevel(client) === level).length;
  const [ask, auto, read] = [count("ask"), count("auto"), count("read")];
  return [
    ...(ask ? [tp("toolsAsk", ask)] : []),
    ...(auto ? [tp("toolsAuto", auto)] : []),
    ...(read ? [tp("toolsRead", read)] : []),
  ].join(", ");
}

// Why an approved batch stopped, translated when the background knows the reason.
function stoppedBecause({error, errorCode, errorParams}) {
  const message = codedMessage(errorCode, plainParams(errorParams));
  return message ? `${message} ${codedMessage("stepMayBePartial")}` : plainText(error?.message);
}

function actionCard(record) {
  const card = clientElement("div", undefined, "client-card action-card");
  card.actionId = record.id;
  card.append(appendNamed(clientElement("h4"), t("actionFromClient", "{0}"), [record.clientName]));
  const warning = lostTabsWarning(record);
  if (plainText(record.reason)) {
    card.append(appendNamed(clientElement("p", undefined, "action-reason"), t("actionReason", "{0}"), [record.reason]));
  }
  card.append(
    clientElement("p", t("actionCompareCode", record.code)),
    ...actionStepGroups(record),
    ...(warning ? [warning] : []),
    clientElement("p", t("actionExpiry", formatDate(record.expiresAt, {timeStyle: "medium"}))),
    clientElement("p", t("actionRunsNow"), "description"),
  );
  const actions = clientElement("div", undefined, "actions");
  card.buttons = [
    clientButton(t("actionApproveRun"), "primary", () =>
      changeClients(
        "approve-action",
        {actionId: record.id},
        result => (result.state === "succeeded" ? t("actionRan") : t("actionRunFailed", stoppedBecause(result))),
        actionStatus,
      ),
    ),
    clientButton(t("actionReject"), "quiet", () =>
      changeClients("reject-action", {actionId: record.id}, t("actionRejected"), actionStatus),
    ),
  ];
  if (warning) card.buttons[0].setAttribute("aria-describedby", warning.id);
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
  const updates = clientUpdates;
  const {clients, actions, contexts, approvesEverything} = await clientCall("status");
  // A change made meanwhile is not in this answer. It renders again once it is saved.
  if (updates !== clientUpdates) return;
  const pending = clients.filter(client => client.state === "pending");
  const paired = clients.filter(client => client.state === "paired");
  pairedClients = new Map(paired.map(client => [client.id, client]));
  replaceCards(
    clientPairings,
    pending.map(client => {
      const current = pairedClients.get(client.replaces);
      return reusedCard(clientPairings, [client, current, contexts, approvesEverything], () =>
        pairingCard(client, contexts, current, approvesEverything),
      );
    }),
  );
  showPairedClients = () => {
    const shown = [...pairedClients.values()];
    replaceClientCards(
      shown.map(client =>
        reusedCard(clientList, [client, contexts, approvesEverything], () =>
          approvesEverything ? connectedCard(client) : clientCard(client, contexts),
        ),
      ),
    );
    document.getElementById("tools-summary").textContent = levelsSummary(shown);
  };
  showPairedClients();
  document.getElementById("clients-heading").textContent = approvesEverything
    ? t("clientsConnected")
    : t("clientsTitle");
  document.getElementById("clients-empty").hidden = paired.length > 0;
  document.getElementById("home-tools-link").hidden = approvesEverything === true || !paired.length;
  const shown = new Map([...actionQueue.children].map(card => [card.actionId, card]));
  if (actions.some(record => !shown.has(record.id))) actionStatus.textContent = "";
  replaceCards(
    actionQueue,
    actions.map(record => shown.get(record.id) ?? armedCard(actionCard(record), shown.size > 0)),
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
  if (!changes["apiClients.v1"] && !changes["apiActions.v1"] && !changes["actionPolicy.v2"]) return;
  if (!clientChanges.size) refreshClients();
});
refreshClients();
