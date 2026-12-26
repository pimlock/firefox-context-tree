"use strict";

// Protocol 3 of the local API (api/v3.schema.json, api/README.md). The host relays each client request as a
// ticket; this file checks it against the schema, finds the paired client by its token's digest, applies its
// scopes, and answers. Reads follow review-access.js's privacy rules. Batches use action-access.js's planning and
// execution, with one pending batch per client, execution on approval, and a snapshot of only the touched tabs.

const API_PROTOCOL = 3;
const API_CLIENTS_KEY = "apiClients.v1";
const API_ACTIONS_KEY = "apiActions.v1";
const API_OLD_POLICY_KEY = "actionPolicy.v1";
const API_PAIR_MS = 10 * 60 * 1000;
const API_PENDING_PAIRINGS = 5;
const API_ACTION_LIMIT = 100;
const API_DEFAULT_WAIT_MS = 20000;
const API_NEXT_WAIT_MS = 120000;
const API_REPLY_MS = 25000;
const API_REPLY_BYTES = 900000;
const API_DETAIL_ERRORS = 20;
const API_SEARCH_LIMIT = 50;
const NO_SCOPES = {allContexts: false, contextIds: [], notes: false, parked: false, write: false};
const API_TICKET = /^[0-9a-f]{32}$/;
const API_OPEN_STATES = new Set(["pending", "approved", "running"]);
const API_HOW_TO =
  "Run “Approve action” in the Context Tree command palette, or open Context Tree Settings → Tools and agents.";
const API_ERROR_CODES = new Map([
  ["apiInvalidRequest", "invalid_request"],
  ["apiUnknownMethod", "unknown_method"],
  ["apiInvalidParams", "invalid_params"],
  ["apiIdempotencyReused", "invalid_params"],
  ["actionAllOrIds", "invalid_params"],
  ["actionSelection", "invalid_params"],
  ["actionSameDestination", "invalid_params"],
  ["actionTooLarge", "invalid_params"],
  ["ownBranch", "invalid_params"],
  ["pinnedParent", "invalid_params"],
  ["actionAcrossGroups", "invalid_params"],
  ["apiUnauthorized", "unauthorized"],
  ["apiPairingPending", "unauthorized"],
  ["apiNoWrite", "forbidden"],
  ["apiNoNotes", "forbidden"],
  ["apiNoParked", "forbidden"],
  ["apiAccessChanged", "forbidden"],
  ["apiAccessLost", "forbidden"],
  ["dataNotAllowed", "forbidden"],
  ["apiContextNotFound", "not_found"],
  ["apiTabNotFound", "not_found"],
  ["apiActionNotFound", "not_found"],
  ["actionTabRepeated", "not_found"],
  ["actionTabMissing", "not_found"],
  ["parentNotFound", "not_found"],
  ["contextNotFound", "not_found"],
  ["apiAlreadyPaired", "conflict"],
  ["apiTooManyPairings", "conflict"],
  ["apiActionPending", "conflict"],
  ["apiCannotCancel", "conflict"],
  ["actionDuplicateTab", "conflict"],
  ["actionSplitTab", "conflict"],
  ["savedTabsNotOpen", "conflict"],
  ["policyRestored", "conflict"],
  ["windowExpired", "conflict"],
  ["tabsChangedIn", "stale_snapshot"],
  ["tabsChangedDuringExecution", "stale_snapshot"],
  ["tabsChangedWhileOpening", "stale_snapshot"],
  ["moveTabClosed", "stale_snapshot"],
  ["moveTabMissing", "stale_snapshot"],
  ["apiTooLarge", "invalid_params"],
]);
const API_RETRYABLE = new Set(["apiTooManyPairings", "apiActionPending", "tabsChangedIn"]);
// actionId -> callbacks to run when the batch's record changes.
const apiWaiters = new Map();
// ticket -> {cancelled, actionId, wake} for requests still being answered.
const apiTickets = new Map();
// clientId -> a promise of {state, scopes, autoApprove} for each access change made in Settings that is not saved yet,
// because it waits for the batch that is running. They limit that batch, and the client's other requests, right away.
// A change that Settings would refuse resolves to null and limits nothing.
const apiNarrowed = new Map();

function apiId() {
  return crypto.randomUUID().replaceAll("-", "");
}

function apiCanonical(value) {
  if (Array.isArray(value)) return `[${value.map(apiCanonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map(key => `${JSON.stringify(key)}:${apiCanonical(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function apiErrorWith(error, details) {
  return Object.assign(error, {details});
}

// The protocol 3 error for a thrown error: its code from API_ERROR_CODES, its English message and any details.
function apiFailure(error) {
  const code = API_ERROR_CODES.get(error?.code) ?? "internal";
  return {
    code,
    message: typeof error?.message === "string" && error.message ? error.message : "Internal error.",
    retryable: API_RETRYABLE.has(error?.code),
    ...(error?.details && {details: error.details}),
  };
}

function apiSchemaErrors(definition, value) {
  return SchemaCheck.errors(API_SCHEMA, definition, value);
}

// ---------- Clients ----------

// Older versions stored names as the tools sent them. A name with nothing to show gives way to the start of the
// client's id.
function shownName(name, clientId) {
  return toolName(name) || clientId.slice(0, 8);
}

async function apiClients() {
  const clients = (await browser.storage.local.get(API_CLIENTS_KEY))[API_CLIENTS_KEY] ?? {};
  return Object.fromEntries(
    Object.entries(clients).map(([id, client]) => [id, {...client, name: shownName(client.name, id)}]),
  );
}

function liveClient(client) {
  return client.state === "paired" || client.expiresAt > Date.now();
}

async function storeApiClients(clients) {
  const live = Object.fromEntries(Object.entries(clients).filter(([, client]) => liveClient(client)));
  await browser.storage.local.set({[API_CLIENTS_KEY]: live});
}

// The client a token belongs to. A protocol 2 read-only pairing still works as a read-only client.
async function apiClient(auth) {
  invariant(typeof auth === "string" && REVIEW_DIGEST.test(auth), "apiUnauthorized");
  const digest = await tokenDigest(auth);
  const client = Object.values(await apiClients()).find(item => item.digest === digest && liveClient(item));
  if (client) return client;
  const {grant} = await reviewAccess();
  invariant(grant?.digest === digest, "apiUnauthorized");
  return {
    id: "legacy",
    name: "Read-only client",
    state: "paired",
    digest,
    scopes: {
      allContexts: grant.allContexts === true,
      contextIds: grant.contextIds ?? [],
      notes: grant.includeNotes === true,
      parked: grant.includeSaved === true,
      write: false,
    },
  };
}

// What the client may do now: its own access, or everything while Settings approves everything automatically.
async function currentAccess(client) {
  if (client?.state !== "paired" || client.id === "legacy" || !activeActionPolicy(await actionPolicy())) return client;
  return {...client, scopes: {allContexts: true, contextIds: [], notes: true, parked: true, write: true}};
}

async function unsavedLimits(clientId) {
  return (await Promise.all(apiNarrowed.get(clientId) ?? [])).filter(Boolean);
}

// The client without anything that the changes in Settings still waiting to be saved take away from it.
function narrowedClient(client, limits) {
  if (client?.state !== "paired" || !limits.length) return client;
  invariant(!limits.some(limit => limit.state === "revoked"), "apiUnauthorized");
  const allows = (scopes, id) => scopes.allContexts || scopes.contextIds.includes(id);
  const all = [client, ...limits];
  const every = scope => all.every(({scopes}) => scopes[scope]);
  const write = every("write");
  return {
    ...client,
    scopes: {
      allContexts: every("allContexts"),
      contextIds: [...new Set(all.flatMap(({scopes}) => scopes.contextIds))].filter(id =>
        all.every(({scopes}) => allows(scopes, id)),
      ),
      notes: every("notes"),
      parked: every("parked"),
      write,
    },
    autoApprove: ACTION_TYPES.filter(type => write && all.every(({autoApprove}) => autoApprove?.includes(type))),
  };
}

// The client a token belongs to, with what it may do at this moment.
async function clientNow(auth, allowPending = false) {
  const client = await apiClient(auth);
  invariant(allowPending || client.state === "paired", "apiPairingPending");
  return currentAccess(narrowedClient(client, await unsavedLimits(client.id)));
}

// The operation types this client runs without asking, as chosen for it in Settings.
function autoApproved(client) {
  return ACTION_TYPES.filter(type => client.autoApprove?.includes(type));
}

// Archiving closes the context's window and can replace its note, so it runs without asking when those do. It loses
// less than closing does: the user can restore the context.
function approvalTypes({type, note}) {
  return type === "archive" ? ["close", ...(note === undefined ? [] : ["note"])] : [type];
}

function autoApproves(client, operations) {
  const allowed = autoApproved(client);
  return operations.flatMap(approvalTypes).every(type => allowed.includes(type));
}

// Before approvals were chosen per client, one policy named the types approved for all of them. Each client that may
// write keeps exactly those, and the policy ends, so that no client gains access.
async function migrateActionPolicy() {
  const policy = (await browser.storage.local.get(API_OLD_POLICY_KEY))[API_OLD_POLICY_KEY];
  if (!policy) return;
  if (policy.enabled === true) {
    const clients = await apiClients();
    for (const client of Object.values(clients)) {
      if (client.state === "paired" && client.scopes.write) {
        client.autoApprove = ACTION_TYPES.filter(type => policy.operations?.includes(type) ?? true);
      }
    }
    await storeApiClients(clients);
  }
  await browser.storage.local.remove(API_OLD_POLICY_KEY);
}

// A request sent with a paired client's token asks for different access for that client: Settings starts from its
// current access, and approving it updates that client, whose old token keeps working until then.
async function pairClient({name: given, digest, write}, auth) {
  const name = toolName(given);
  if (!name) {
    throw apiErrorWith(contextTreeError("apiInvalidParams"), schemaDetails([{path: "/name", keyword: "minLength"}]));
  }
  const replaces = auth === undefined ? null : await apiClient(auth);
  invariant(replaces === null || replaces.state === "paired", "apiUnauthorized");
  const clients = await apiClients();
  const existing = Object.values(clients).find(client => client.digest === digest && liveClient(client));
  invariant(existing?.state !== "paired", "apiAlreadyPaired");
  if (existing) return {code: pairingCode(digest), expiresAt: existing.expiresAt};
  const waiting = Object.values(clients).filter(client => client.state === "pending" && liveClient(client));
  invariant(waiting.length < API_PENDING_PAIRINGS, "apiTooManyPairings");
  const client = {
    id: apiId(),
    name,
    digest,
    state: "pending",
    write: write === true,
    ...(replaces && replaces.id !== "legacy" && {replaces: replaces.id}),
    createdAt: Date.now(),
    expiresAt: Date.now() + API_PAIR_MS,
  };
  await storeApiClients({...clients, [client.id]: client});
  return {code: pairingCode(digest), expiresAt: client.expiresAt};
}

// How this client's batches are approved right now.
async function approvalMode(client) {
  if (!client.scopes.write) return {mode: "manual", auto: false};
  const operations = activeActionPolicy(await actionPolicy()) ? [...ACTION_TYPES] : autoApproved(client);
  const grant = await actionWindow();
  if (operations.length < ACTION_TYPES.length && activeActionWindow(grant) && grant.scope === "all-clients") {
    return {mode: "window", auto: true, expiresAt: grant.expiresAt};
  }
  if (operations.length) return {mode: "policy", auto: true, operations};
  return {mode: "manual", auto: false};
}

async function clientStatus(client) {
  if (client.state === "pending") {
    return {state: "pending", name: client.name, code: pairingCode(client.digest), expiresAt: client.expiresAt};
  }
  return {
    state: "paired",
    name: client.name,
    scopes: client.scopes,
    approval: await approvalMode(client),
    ...(!(await DataConsent.allowed()) && {dataAllowed: false}),
  };
}

// ---------- Reads ----------

// Contexts in the client's scope: open ones, and parked ones only with the parked scope.
async function readableContexts(client, includeForbidden = false) {
  const {scopes} = client;
  const [items, windows] = await Promise.all([contexts(), openWindows()]);
  return Object.values(items)
    .filter(context => scopes.allContexts || scopes.contextIds.includes(context.id))
    .map(context => ({context, windowId: windows.find(win => win.contextId === context.id)?.id ?? null}))
    .filter(entry => includeForbidden || entry.windowId !== null || scopes.parked);
}

async function resolveContext(client, reference) {
  const matches = (await readableContexts(client, true)).filter(
    ({context}) => context.id === reference || context.name === reference,
  );
  invariant(matches.length === 1, "apiContextNotFound");
  invariant(matches[0].windowId !== null || client.scopes.parked, "apiNoParked");
  return matches[0];
}

async function contextTree({context, windowId}) {
  if (windowId === null) {
    return context.tabs.map(tab => ({...tab, title: tab.label || tab.title || tab.url, note: tab.note ?? ""}));
  }
  return withEarlierTitles(await windowTree(windowId, false, false));
}

// Tabs as a client sees them: web pages only, addresses without query, fragment or credentials, and notes only
// with the notes scope. Hidden tabs' children attach to their nearest shown ancestor.
function clientTabs(scopes, tree) {
  const links = new Map(tree.map(tab => [tab.id, reviewUrl(tab.url)]));
  return pruneTree(tree, id => !!links.get(id)).map(tab => ({
    id: tab.id,
    parentId: tab.parentId,
    title: String(reviewTitle(tab.title, tab.url, links.get(tab.id)) ?? ""),
    url: links.get(tab.id),
    ...(tab.failed && {failed: true}),
    ...(scopes.notes && {note: tab.note ?? "", workIssues: issueTags(tab.note ?? "")}),
    active: tab.active === true,
    pinned: tab.pinned === true,
    openedAt: tab.openedAt ?? null,
    lastUsedAt: tab.lastUsedAt ?? null,
  }));
}

// Whether a client may read a tab, and so name it in a batch: web pages only, as clientTabs shows them.
function clientCanSee(tab) {
  return !!reviewUrl(tab.url);
}

function contextSummary({context, windowId}, tabs, scopes) {
  return {
    id: context.id,
    name: context.name,
    state: windowId === null ? "parked" : "open",
    tabCount: tabs.length,
    ...(scopes?.notes && {note: context.note ?? ""}),
  };
}

async function listContexts(client) {
  const result = [];
  for (const entry of await readableContexts(client)) {
    result.push(contextSummary(entry, clientTabs(client.scopes, await contextTree(entry)), client.scopes));
  }
  return {contexts: result};
}

async function getContext(client, {context}) {
  const entry = await resolveContext(client, context);
  const {id, name, state, note} = contextSummary(entry, [], client.scopes);
  return {
    id,
    name,
    state,
    ...(note !== undefined && {note}),
    tabs: clientTabs(client.scopes, await contextTree(entry)),
  };
}

async function searchTabs(client, {query, limit = API_SEARCH_LIMIT}) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = [];
  for (const entry of await readableContexts(client)) {
    const tabs = clientTabs(client.scopes, await contextTree(entry));
    const byId = new Map(tabs.map(tab => [tab.id, tab]));
    const summary = contextSummary(entry, tabs, client.scopes);
    for (const tab of tabs) {
      const text = [tab.title, tab.url, client.scopes.notes ? tab.note : ""].join("\n").toLowerCase();
      if (!words.every(word => text.includes(word))) continue;
      const trail = [];
      for (let parent = byId.get(tab.parentId); parent; parent = byId.get(parent.parentId)) trail.unshift(parent.title);
      found.push({context: summary, tab, trail});
      if (found.length >= limit) return {tabs: found};
    }
  }
  return {tabs: found};
}

// Brings a context's window to the front, opening a parked context first. Returns the window and whether it opened.
async function showContext(entry) {
  if (entry.windowId !== null) {
    await browser.windows.update(entry.windowId, {focused: true});
    return {windowId: entry.windowId, opened: false};
  }
  return {windowId: await reopenContext(entry.context, await openWindows()), opened: true};
}

async function openClientContext(client, {context}) {
  const entry = await resolveContext(client, context);
  const {opened} = await showContext(entry);
  return {context: {id: entry.context.id, name: entry.context.name}, opened};
}

async function focusTab(client, {context, tabId}) {
  const entry = await resolveContext(client, context);
  const visible = clientTabs(client.scopes, await contextTree(entry));
  invariant(
    visible.some(tab => tab.id === tabId),
    "apiTabNotFound",
  );
  const {windowId, opened} = await showContext(entry);
  const node = (await windowTree(windowId, false, false)).find(tab => tab.id === tabId);
  invariant(node && reviewUrl(node.url), "apiTabNotFound");
  await browser.tabs.update(node.tabId, {active: true});
  await browser.windows.update(windowId, {focused: true});
  return {context: {id: entry.context.id, name: entry.context.name}, opened};
}

// ---------- Batches ----------

async function apiActions() {
  const actions = (await browser.storage.local.get(API_ACTIONS_KEY))[API_ACTIONS_KEY] ?? {};
  return Object.fromEntries(
    Object.entries(actions).map(([id, record]) => [
      id,
      {...record, clientName: shownName(record.clientName, record.clientId)},
    ]),
  );
}

async function apiAction(id) {
  return (await apiActions())[id];
}

// Approved is only ever a moment before running, so clients see it as running.
function actionState(record) {
  if (record.state === "pending" && record.expiresAt <= Date.now()) return "expired";
  return record.state;
}

// A batch that has ended keeps only what its receipt needs, not the plan it was approved or run from.
function endedRecord(record) {
  if (API_OPEN_STATES.has(actionState(record)) || !record.touched) return record;
  const {touched, lost, ...rest} = record;
  return {...rest, steps: rest.steps.map(({operation, tabs}) => ({operation, tabs}))};
}

async function storeApiAction(record) {
  const stored = Object.entries(await apiActions()).map(([id, item]) => [id, endedRecord(item)]);
  const actions = {...Object.fromEntries(stored), [record.id]: endedRecord(structuredClone(record))};
  const ids = Object.keys(actions);
  if (ids.length > API_ACTION_LIMIT) {
    const finished = ids
      .filter(id => !API_OPEN_STATES.has(actionState(actions[id])))
      .sort((a, b) => actions[a].createdAt - actions[b].createdAt);
    for (const id of finished.slice(0, ids.length - API_ACTION_LIMIT)) delete actions[id];
  }
  await browser.storage.local.set({[API_ACTIONS_KEY]: actions});
  for (const wake of apiWaiters.get(record.id) ?? []) wake();
}

// Contexts are named by id or exact name, and only within the client's scope. Notes need the notes scope.
async function normalizeOperation(client, input) {
  if (input.note !== undefined) invariant(client.scopes.notes, "apiNoNotes");
  const resolve = async reference => (await resolveContext(client, reference)).context.id;
  const {source, destination, context, ...params} = input;
  const operation = {...params, contextId: await resolve(input.type === "move" ? source : context)};
  if (input.type === "move") operation.destinationId = await resolve(destination);
  return operation;
}

// What a batch depends on in one context: the tabs it names, their branches, and the parents it attaches to, or
// every tab when it takes them all. Only these must stay unchanged until it runs.
function touchedTabs(tree, ids, all) {
  const present = new Set(tree.map(tab => tab.id));
  const chosen = all ? present : new Set(ids.filter(id => present.has(id)));
  for (const id of descendantIds(tree, chosen)) chosen.add(id);
  return tree
    .filter(tab => chosen.has(tab.id))
    .map(tab => ({
      id: tab.id,
      parentId: tab.parentId ?? null,
      url: tab.url,
      note: tab.note ?? "",
      pinned: tab.pinned ?? false,
      cookieStoreId: tab.cookieStoreId ?? "firefox-default",
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function touchedSnapshot(normalized, steps, state) {
  const touched = new Map();
  const add = (id, ids, all = false, note = false) => {
    const entry = touched.get(id) ?? {id, name: state[id].name, ids: [], all: false, note: false};
    entry.ids.push(...ids);
    entry.all ||= all;
    entry.note ||= note;
    touched.set(id, entry);
  };
  steps.forEach(({operation}, index) => {
    if (operation.type === "archive") add(operation.contextId, [], true, true);
    else if (["move", "close"].includes(operation.type))
      add(operation.contextId, operation.tabIds, !!normalized[index].all);
    else if (operation.type === "note" && !operation.tabId) add(operation.contextId, [], false, true);
    else add(operation.contextId, [operation.tabId, ...(operation.parentId ? [operation.parentId] : [])]);
    if (operation.destinationId) add(operation.destinationId, []);
  });
  return [...touched.values()].map(({note, ...entry}) => ({
    ...entry,
    ids: [...new Set(entry.ids)],
    tabs: touchedTabs(state[entry.id].tabs, entry.ids, entry.all),
    ...(note && {contextNote: state[entry.id].note ?? ""}),
  }));
}

async function contextRevision(tabs, note = "") {
  const payload = note ? {tabs: actionTree(tabs), note} : actionTree(tabs);
  return (await tokenDigest(JSON.stringify(payload))).slice(0, 16);
}

// The touched contexts whose touched tabs or context note changed since the batch was submitted, with their current revision.
async function changedContexts(record) {
  const changed = [];
  for (const expected of record.touched) {
    const current = await actionContext(expected.id).catch(() => null);
    if (!current) {
      changed.push({id: expected.id, name: expected.name});
    } else if (
      // Chrome's storage gives stored objects back with their keys sorted, so the order is not compared.
      apiCanonical(touchedTabs(current.tabs, expected.ids, expected.all)) !== apiCanonical(expected.tabs) ||
      (expected.contextNote !== undefined && (current.note ?? "") !== expected.contextNote)
    ) {
      changed.push({
        id: expected.id,
        name: expected.name,
        revision: await contextRevision(current.tabs, current.note),
      });
    }
  }
  return changed;
}

// The batch's own automatic approval, if everything is approved, its client runs every type in it without asking, or
// a five-minute window is open.
async function automaticApproval(client, operations) {
  const policy = await actionPolicy();
  if (activeActionPolicy(policy)) {
    return {
      approvalMode: "unrestricted",
      approvalPolicyId: policy.id,
      approval: {mode: "policy", auto: true, operations: [...ACTION_TYPES]},
    };
  }
  if (autoApproves(client, operations)) {
    return {approvalMode: "policy", approval: {mode: "policy", auto: true, operations: autoApproved(client)}};
  }
  const grant = await actionWindow();
  if (activeActionWindow(grant) && grant.scope === "all-clients") {
    return {
      approvalMode: "window",
      approvalWindowId: grant.id,
      approval: {mode: "window", auto: true, expiresAt: grant.expiresAt},
    };
  }
  return null;
}

function receiptTab({id, title, url}) {
  const link = reviewUrl(url);
  return link ? {id, title: String(reviewTitle(title, url, link) ?? ""), url: link} : {id};
}

async function finishedContexts(record) {
  const ids = [...new Set(record.steps.flatMap(({operation}) => [operation.contextId, operation.destinationId]))];
  const result = [];
  for (const id of ids.filter(Boolean)) {
    const current = await actionContext(id).catch(() => null);
    if (!current) continue;
    const tabCount = clientTabs({notes: false}, current.tabs).length;
    result.push({id, revision: await contextRevision(current.tabs, current.note), tabCount});
  }
  return result;
}

// Runs an approved batch. The final record gets the contexts' new revisions, and keeps only the receipt's parts of
// each step.
async function executeApiAction(record) {
  record.completed = 0;
  const stillAllowed = async current => {
    invariant(await clientMayRun(current), "apiAccessLost");
    if (current.approvalMode !== "policy") return;
    const stored = (await apiClients())[current.clientId];
    const client = narrowedClient(stored, await unsavedLimits(current.clientId));
    const operations = current.steps.map(({operation}) => operation);
    invariant(autoApproves(client, operations), "policyRestored");
  };
  await runActionSteps(
    record,
    record.steps,
    async current => {
      if (!API_OPEN_STATES.has(current.state)) {
        current.contexts = await finishedContexts(current).catch(() => []);
        current.steps = current.steps.map(({operation, tabs}) => ({operation, tabs}));
      }
      await storeApiAction(current);
    },
    stillAllowed,
  );
}

async function submitAction(client, params, handle = {}) {
  invariant(client.scopes.write, "apiNoWrite");
  const actions = Object.values(await apiActions()).filter(record => record.clientId === client.id);
  const request = apiCanonical(params.operations);
  const existing = actions.find(record => record.idempotencyKey === params.idempotencyKey);
  if (existing) {
    invariant(existing.request === request, "apiIdempotencyReused");
    return existing;
  }
  invariant(!actions.some(record => API_OPEN_STATES.has(actionState(record))), "apiActionPending");
  const normalized = [];
  for (const operation of params.operations) normalized.push(await normalizeOperation(client, operation));
  const {snapshots, steps, state} = await actionSteps(normalized, {}, clientCanSee);
  // Only the user can agree to lose saved tabs that an older window doesn't have.
  for (const {type, contextId} of normalized) {
    const live = type === "archive" && (await openWindows()).find(win => win.contextId === contextId);
    if (live) await checkParkingDrops(live.id, (await contexts())[contextId]);
  }
  const id = apiId();
  const record = {
    id,
    clientId: client.id,
    clientName: client.name,
    idempotencyKey: params.idempotencyKey,
    request,
    ...(params.reason && {reason: params.reason}),
    onDisconnect: params.onDisconnect ?? "keep",
    state: "pending",
    code: `${id.slice(0, 4)}-${id.slice(4, 8)}`,
    createdAt: Date.now(),
    expiresAt: Date.now() + ACTION_TTL_MS,
    snapshots: snapshots.map(({id: contextId, name}) => ({id: contextId, name})),
    touched: touchedSnapshot(normalized, steps, state),
    steps,
    lost: await lostSavedTabs(steps),
    completed: 0,
    approval: {mode: "manual", auto: false},
  };
  const automatic = await automaticApproval(client, normalized);
  invariant(JSON.stringify(record).length <= 500000, "actionTooLarge");
  if (!automatic) {
    await storeApiAction(record);
    return record;
  }
  Object.assign(record, automatic, {state: "approved", approvedAt: new Date().toISOString()});
  handle.id = id;
  await executeApiAction(record);
  return record;
}

// A batch whose touched tabs changed can never run as approved, so it ends with the contexts that changed.
async function endStaleAction(record) {
  const changed = await changedContexts(record);
  if (!changed.length) return;
  const error = apiErrorWith(contextTreeError("tabsChangedIn", changed[0].name), {
    contexts: changed.map(({id, revision}) => ({id, ...(revision && {revision})})),
  });
  await storeApiAction({
    ...record,
    state: "rejected",
    finishedAt: new Date().toISOString(),
    failure: apiFailure(error),
  });
  throw error;
}

// Whether the client that submitted a batch may still make every change in it, also with a change to its access that
// waits to be saved.
async function clientMayRun(record) {
  const client = (await apiClients())[record.clientId];
  for (const access of [client, ...(await unsavedLimits(record.clientId)).map(limit => ({...client, ...limit}))]) {
    if (!(await accessCovers(access, record))) return false;
  }
  return true;
}

// The client is paired with write access, and each context and note the batch still has to touch is within its scopes.
// A context that a completed step archived is out of every scope.
async function accessCovers(access, record) {
  const client = await currentAccess(access);
  if (client?.state !== "paired" || !client.scopes.write) return false;
  const readable = new Set((await readableContexts(client)).map(({context}) => context.id));
  return record.steps
    .slice(record.completed)
    .every(
      ({operation}) =>
        (operation.note === undefined || client.scopes.notes) &&
        [operation.contextId, operation.destinationId].filter(Boolean).every(id => readable.has(id)),
    );
}

async function rejectForAccess(record) {
  const error = contextTreeError("apiAccessChanged");
  await storeApiAction({
    ...record,
    state: "rejected",
    finishedAt: new Date().toISOString(),
    failure: apiFailure(error),
  });
  return error;
}

// Approving in Firefox runs the batch at once, whether or not its client is still waiting.
async function approveApiAction(id) {
  const record = await apiAction(id);
  invariant(record && record.state === "pending", "cannotApprove");
  invariant(actionState(record) === "pending", "requestExpired");
  if (!(await clientMayRun(record))) throw await rejectForAccess(record);
  await endStaleAction(record);
  let steps;
  try {
    ({steps} = await actionSteps(
      record.steps.map(step => step.operation),
      {},
      clientCanSee,
    ));
    // A tab put in a split view since then would take along the other one, which the card does not list.
    const joined = steps.find((step, index) => step.tabs.length > record.steps[index].tabs.length);
    const changed =
      record.snapshots.find(({id: contextId}) => contextId === joined?.operation.contextId) ??
      (await changedLoss(record.lost, steps));
    if (changed) {
      const {tabs, note} = await actionContext(changed.id);
      throw apiErrorWith(contextTreeError("tabsChangedIn", changed.name), {
        contexts: [{id: changed.id, revision: await contextRevision(tabs, note)}],
      });
    }
  } catch (error) {
    await storeApiAction({
      ...record,
      state: "rejected",
      finishedAt: new Date().toISOString(),
      failure: apiFailure(error),
    });
    throw error;
  }
  Object.assign(record, {
    state: "approved",
    approvedAt: new Date().toISOString(),
    approval: {mode: "manual", auto: false},
    steps,
  });
  await executeApiAction(record);
  return {...apiActionResult(record), ...actionLogDetails(record)};
}

async function endApiAction(id, state, clientId) {
  const record = await apiAction(id);
  invariant(record && (clientId === undefined || record.clientId === clientId), "apiActionNotFound");
  if (clientId === undefined) invariant(actionState(record) === "pending", "cannotReject");
  else invariant(actionState(record) === "pending", "apiCannotCancel");
  const ended = {...record, state, finishedAt: new Date().toISOString()};
  await storeApiAction(ended);
  return ended;
}

function receipts(record) {
  const names = new Map(record.snapshots.map(context => [context.id, context.name]));
  const label = id => ({id, name: names.get(id) ?? id});
  return record.steps.slice(0, record.completed).map(({operation, tabs}) => ({
    type: operation.type,
    context: label(operation.contextId),
    ...(operation.destinationId && {destination: label(operation.destinationId)}),
    tabs: tabs.map(receiptTab),
  }));
}

function apiActionResult(record) {
  const state = actionState(record);
  const base = {actionId: record.id, state: state === "approved" ? "running" : state};
  if (state === "pending") {
    return {
      ...base,
      executed: false,
      code: record.code,
      expiresAt: record.expiresAt,
      approval: {...record.approval, howTo: API_HOW_TO},
      next: {method: "action.wait", params: {actionId: record.id, waitMs: API_NEXT_WAIT_MS}},
    };
  }
  if (["rejected", "expired", "cancelled"].includes(state)) {
    return {...base, executed: false, ...(record.failure && {error: record.failure})};
  }
  return {
    ...base,
    executed: true,
    approval: record.approval,
    completed: record.completed,
    total: record.steps.length,
    operations: receipts(record),
    ...(record.contexts && {contexts: record.contexts}),
    ...(record.error && {
      error: {
        ...apiFailure({code: record.errorCode, message: record.error}),
        retryable: false,
      },
    }),
  };
}

async function ownAction(client, actionId) {
  const actions = Object.values(await apiActions()).filter(record => record.clientId === client.id);
  const record = actionId
    ? actions.find(item => item.id === actionId)
    : actions.sort((a, b) => b.createdAt - a.createdAt)[0];
  invariant(record, "apiActionNotFound");
  return record;
}

// Resolves when the batch is no longer waiting or running, when waitMs passes, or when the request is cancelled.
async function waitForAction(id, waitMs, ticket) {
  let timedOut = false;
  let wake = () => {};
  const deadline = setTimeout(() => {
    timedOut = true;
    wake();
  }, waitMs);
  try {
    for (;;) {
      const record = await apiAction(id);
      if (!API_OPEN_STATES.has(actionState(record)) || timedOut || ticket?.cancelled) return record;
      const until = record.state === "pending" ? record.expiresAt - Date.now() : Infinity;
      await new Promise(resolve => {
        const timer = until === Infinity ? undefined : setTimeout(done, Math.max(0, until));
        const waiters = apiWaiters.get(id) ?? new Set();
        function done() {
          clearTimeout(timer);
          waiters.delete(done);
          if (!waiters.size) apiWaiters.delete(id);
          resolve();
        }
        waiters.add(done);
        apiWaiters.set(id, waiters);
        wake = done;
        if (ticket) ticket.wake = done;
      });
    }
  } finally {
    clearTimeout(deadline);
  }
}

function pendingProgress(record) {
  return {state: "pending", actionId: record.id, code: record.code, expiresAt: record.expiresAt};
}

// Waits for approval when asked, telling the client the verification code first.
async function awaitAction(access, record, waitMs, ticket, progress) {
  if (ticket) ticket.actionId = record.id;
  if (actionState(record) === "pending") progress(pendingProgress(record));
  const latest = await waitForAction(record.id, waitMs, ticket);
  await access();
  return apiActionResult(latest);
}

// A batch that runs at once is answered when it finishes, or after API_REPLY_MS with state running, so the host
// does not give up first.
async function submitted(work, handle) {
  work.catch(() => {});
  let timer;
  const late = new Promise(resolve => {
    timer = setTimeout(resolve, API_REPLY_MS);
  });
  try {
    const record = await Promise.race([work, late]);
    return record ?? (handle.id && (await apiAction(handle.id))) ?? (await work);
  } finally {
    clearTimeout(timer);
  }
}

async function cancelForDisconnect(ticket) {
  if (!ticket?.actionId) return;
  const record = await apiAction(ticket.actionId);
  if (record?.onDisconnect === "cancel" && actionState(record) === "pending") {
    await serialize(() => endApiAction(record.id, "cancelled", record.clientId)).catch(() => {});
  }
}

// ---------- Dispatch ----------

// Runs a request's work in turn with other changes, unless the client stopped waiting for it in the meantime, for
// example after the host timed out and told it to retry. Starting it then could do the work twice.
function queued(ticket, work) {
  return serialize(() => {
    invariant(!ticket?.cancelled, "apiRequestCancelled");
    return work();
  });
}

// Like queued, for work that needs the client's access. Settings can change it while the request waits, so it is looked
// up when the work starts.
function queuedFor(access, ticket, work) {
  return queued(ticket, async () => work(await access()));
}

// Except for public methods, run gets a function that looks up the client with its access at that moment, and throws
// when the client has none. Call it again after any wait, before using or returning anything the client may not see.
const API_METHODS = {
  "client.pair": {public: true, run: (auth, params, ticket) => queued(ticket, () => pairClient(params, auth))},
  "client.status": {pending: true, run: async access => clientStatus(await access())},
  "system.describe": {
    public: true,
    run: async () => ({
      protocol: API_PROTOCOL,
      extensionVersion: browser.runtime.getManifest().version,
      methods: Object.keys(API_SCHEMA.methods),
    }),
  },
  "context.list": {run: (access, _params, ticket) => queuedFor(access, ticket, listContexts)},
  "context.get": {run: (access, params, ticket) => queuedFor(access, ticket, client => getContext(client, params))},
  "context.open": {
    run: (access, params, ticket) => queuedFor(access, ticket, client => openClientContext(client, params)),
  },
  "tab.search": {run: (access, params, ticket) => queuedFor(access, ticket, client => searchTabs(client, params))},
  "tab.focus": {run: (access, params, ticket) => queuedFor(access, ticket, client => focusTab(client, params))},
  "action.submit": {
    run: async (access, params, ticket, progress) => {
      const handle = {};
      const record = await submitted(
        queuedFor(access, ticket, client => submitAction(client, params, handle)),
        handle,
      );
      if (ticket) ticket.actionId = record.id;
      if (ticket?.cancelled) await cancelForDisconnect(ticket);
      await access();
      if (params.wait !== "approval" || actionState(record) !== "pending") return apiActionResult(record);
      return awaitAction(access, record, params.waitMs ?? API_DEFAULT_WAIT_MS, ticket, progress);
    },
  },
  "action.wait": {
    run: async (access, params, ticket, progress) => {
      const record = await ownAction(await access(), params.actionId);
      return awaitAction(access, record, params.waitMs ?? API_DEFAULT_WAIT_MS, ticket, progress);
    },
  },
  "action.get": {run: async (access, params) => apiActionResult(await ownAction(await access(), params.actionId))},
  "action.cancel": {
    run: async (access, params, ticket) => {
      await ownAction(await access(), params.actionId);
      const cancel = client => endApiAction(params.actionId, "cancelled", client.id);
      return apiActionResult(await queuedFor(access, ticket, cancel));
    },
  },
};

function paramsDefinition(method) {
  return API_SCHEMA.methods[method].params.$ref.replace("#/$defs/", "");
}

// The first schema errors, which are enough to fix a request, so a request with thousands of bad keys still gets a
// reply small enough to pass back to the client.
function schemaDetails(errors) {
  const shown = errors.slice(0, API_DETAIL_ERRORS);
  return {errors: shown, ...(errors.length > shown.length && {more: errors.length - shown.length})};
}

async function answer(request, ticket, progress) {
  const envelope = apiSchemaErrors("Request", request);
  if (envelope.length) {
    const unknown = envelope.some(error => error.path === "/method");
    const error = unknown ? contextTreeError("apiUnknownMethod") : contextTreeError("apiInvalidRequest");
    throw apiErrorWith(error, schemaDetails(envelope));
  }
  const method = API_METHODS[request.method];
  const errors = apiSchemaErrors(paramsDefinition(request.method), request.params);
  if (errors.length) throw apiErrorWith(contextTreeError("apiInvalidParams"), schemaDetails(errors));
  if (method.public) return method.run(request.auth, request.params, ticket, progress);
  // A client that may be pending gets only its own pairing's status, which has no tab data.
  if (method.pending) return method.run(() => clientNow(request.auth, true), request.params, ticket, progress);
  const access = async () => {
    const client = await clientNow(request.auth);
    await requireDataConsent(client.name);
    return client;
  };
  const {name} = await access(); // A client without access is refused at once, instead of after the work it would wait for.
  return withDataConsent(() => method.run(access, request.params, ticket, progress), name);
}

// Answers one protocol 3 request with its final Response, or null when the host cancelled its ticket first.
// progress(value) sends a progress line before the answer.
async function apiRequest(request, ticketId, progress = () => {}) {
  const id = typeof request?.id === "string" && /^[A-Za-z0-9._:-]{1,64}$/.test(request.id) ? request.id : null;
  const ticket = ticketId && {cancelled: false};
  if (ticket) apiTickets.set(ticketId, ticket);
  try {
    const result = await answer(request, ticket, progress);
    if (ticket?.cancelled) return null;
    const response = {id, ok: true, result};
    if (new TextEncoder().encode(JSON.stringify(response)).length > API_REPLY_BYTES) {
      return {id, ok: false, error: apiFailure(contextTreeError("apiTooLarge"))};
    }
    return response;
  } catch (error) {
    if (ticket?.cancelled) return null;
    const {details, ...failure} = apiFailure(error);
    const response = {id, ok: false, error: {...failure, ...(details && {details})}};
    return new TextEncoder().encode(JSON.stringify(response)).length > API_REPLY_BYTES
      ? {id, ok: false, error: failure}
      : response;
  } finally {
    if (ticket) apiTickets.delete(ticketId);
  }
}

// The host's cancel frame: the client went away. Its batch ends only if it asked for that with onDisconnect.
function apiCancel(ticketId) {
  const ticket = apiTickets.get(ticketId);
  if (!ticket) return Promise.resolve();
  ticket.cancelled = true;
  ticket.wake?.();
  return cancelForDisconnect(ticket);
}

function apiDisconnected() {
  return Promise.all([...apiTickets.keys()].map(apiCancel));
}

function apiTicket(value) {
  return typeof value === "string" && API_TICKET.test(value);
}

async function recoverApiActions() {
  for (const record of Object.values(await apiActions())) {
    if (!["approved", "running"].includes(record.state)) continue;
    await storeApiAction({
      ...record,
      state: "interrupted",
      finishedAt: new Date().toISOString(),
      error: ERROR_MESSAGES.executionInterrupted,
      errorCode: "executionInterrupted",
      errorParams: [],
    });
  }
}

// Batches that were approved or ran, in the event log's receipt shape, with the client's name.
async function apiHistory() {
  const iso = time => time && new Date(time).toISOString();
  return Object.values(await apiActions())
    .filter(record => record.approvedAt || record.startedAt)
    .reverse()
    .map(record => {
      const names = new Map(record.snapshots.map(context => [context.id, context.name]));
      return {
        id: record.id,
        client: record.clientName,
        state: actionState(record),
        expiresAt: record.expiresAt,
        completed: record.completed,
        total: record.steps.length,
        operations: record.steps.map(({operation, tabs}) => ({
          type: operation.type,
          context: names.get(operation.contextId) ?? operation.contextId,
          tabs: tabs.length,
          ...(operation.destinationId && {destination: names.get(operation.destinationId) ?? operation.destinationId}),
        })),
        createdAt: iso(record.createdAt),
        approvedAt: record.approvedAt,
        ...(record.startedAt && {startedAt: record.startedAt}),
        ...(record.finishedAt && {finishedAt: record.finishedAt}),
        ...(record.approvalMode && {approvalMode: record.approvalMode}),
        ...(record.approvalMode === "window" && {approvalScope: "all-clients"}),
        ...(record.lostContainers && {lostContainers: record.lostContainers}),
        ...(record.droppedTabs && {droppedTabs: record.droppedTabs}),
        ...(record.error && {error: record.error, errorCode: record.errorCode, errorParams: record.errorParams ?? []}),
      };
    });
}

// ---------- Settings ----------

// Settings can still show a context deleted a moment ago, so unknown ids are left out instead of refused.
// A client left with no context, because its contexts were deleted, can still be changed without choosing one.
function clientScopes(input, items, current) {
  invariant(input && typeof input === "object", "invalidScopes");
  const {allContexts, contextIds = [], notes, parked, write} = input;
  invariant(
    [allContexts, notes, parked, write].every(value => typeof value === "boolean") &&
      Array.isArray(contextIds) &&
      contextIds.every(id => typeof id === "string"),
    "invalidScopes",
  );
  const existing = [...new Set(contextIds)].filter(id => Object.hasOwn(items, id));
  const hasNone = current?.allContexts === false && !current.contextIds.some(id => Object.hasOwn(items, id));
  invariant(allContexts || existing.length || hasNone, "chooseContext");
  return {allContexts, contextIds: allContexts ? [] : existing, notes, parked, write};
}

function clientAutoApprove(types = [], scopes = {}) {
  invariant(Array.isArray(types) && types.every(type => ACTION_TYPES.includes(type)), "invalidScopes");
  return scopes.write ? ACTION_TYPES.filter(type => types.includes(type)) : [];
}

// A chosen context can be deleted later, and its id then stays in the stored access.
function existingScopes(scopes, items) {
  return {...scopes, contextIds: scopes.contextIds.filter(id => Object.hasOwn(items, id))};
}

async function apiSettingsStatus() {
  const [clients, actions, items, policy] = await Promise.all([apiClients(), apiActions(), contexts(), actionPolicy()]);
  return {
    approvesEverything: activeActionPolicy(policy),
    clients: Object.values(clients)
      .filter(liveClient)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(({digest, ...client}) => ({
        ...client,
        ...(client.scopes && {scopes: existingScopes(client.scopes, items)}),
        code: pairingCode(digest),
      })),
    actions: Object.values(actions)
      .filter(record => actionState(record) === "pending")
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(({request, touched, ...record}) => record),
    contexts: Object.values(items).map(({id, name}) => ({id, name})),
  };
}

// What a change made in Settings leaves its client once it is saved, or null for a change that would be refused.
async function settingsLimit({apiSettings: action, clientId, scopes, autoApprove}) {
  try {
    const clients = await apiClients();
    const client = clients[clientId];
    const approve = action === "approve-pairing";
    invariant(client && liveClient(client), "clientChanged");
    if (action === "revoke-client") return {state: "revoked", scopes: NO_SCOPES, autoApprove: []};
    invariant(client.state === (approve ? "pending" : "paired"), "clientChanged");
    const target = approve ? clients[client.replaces] : client;
    invariant(target?.state === "paired", "clientChanged");
    const allowed = clientScopes(scopes, await contexts(), target.scopes);
    return {scopes: allowed, autoApprove: clientAutoApprove(autoApprove, allowed)};
  } catch {
    return null;
  }
}

// Saves a change made in Settings. One that takes access away stops the client's running batch before its next
// operation, and limits its other requests; saving it waits for that batch.
async function changeApiSettings(message, save) {
  const {apiSettings: action} = message;
  const clientId = action === "approve-pairing" ? (await apiClients())[message.clientId]?.replaces : message.clientId;
  if (!clientId || !["update-client", "revoke-client", "approve-pairing"].includes(action)) return save();
  const limit = settingsLimit(message);
  const limits = apiNarrowed.get(clientId) ?? new Set();
  apiNarrowed.set(clientId, limits.add(limit));
  try {
    return await save();
  } finally {
    limits.delete(limit);
    if (!limits.size && apiNarrowed.get(clientId) === limits) apiNarrowed.delete(clientId);
  }
}

async function apiSettings(message) {
  if (message.apiSettings === "status") return apiSettingsStatus();
  if (message.apiSettings === "approve-action") return approveApiAction(message.actionId);
  if (message.apiSettings === "reject-action") {
    await endApiAction(message.actionId, "rejected");
    return {};
  }
  const clients = await apiClients();
  const client = clients[message.clientId];
  if (message.apiSettings === "revoke-client" || message.apiSettings === "reject-pairing") {
    invariant(client && liveClient(client), "clientChanged");
    delete clients[client.id];
    await storeApiClients(clients);
    for (const record of Object.values(await apiActions())) {
      if (record.clientId === client.id && actionState(record) === "pending") {
        await storeApiAction({...record, state: "rejected", finishedAt: new Date().toISOString()});
      }
    }
    return {};
  }
  const approve = message.apiSettings === "approve-pairing";
  invariant(approve || message.apiSettings === "update-client", "unknownReviewAction");
  invariant(client && liveClient(client) && client.state === (approve ? "pending" : "paired"), "clientChanged");
  if (approve) invariant(await DataConsent.allowed(), "dataNotAllowed");
  const {expiresAt, replaces, ...rest} = client;
  // Approving a request for different access updates the client it came from, which keeps its id and batches.
  const id = approve && clients[replaces]?.state === "paired" ? replaces : client.id;
  const scopes = clientScopes(message.scopes, await contexts(), clients[id].scopes);
  const autoApprove = clientAutoApprove(message.autoApprove, scopes);
  delete clients[client.id];
  clients[id] = {...rest, id, state: "paired", scopes, autoApprove, ...(approve ? {pairedAt: Date.now()} : {})};
  await storeApiClients(clients);
  for (const record of Object.values(await apiActions())) {
    if (record.clientId === id && actionState(record) === "pending" && !(await clientMayRun(record))) {
      await rejectForAccess(record);
    }
  }
  return {};
}
