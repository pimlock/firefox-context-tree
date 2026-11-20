"use strict";

const ACTION_ACCESS_KEY = "actionAccess.v1";
const ACTION_HISTORY_KEY = "actionReceipts.v1";
const ACTION_TTL_MS = 10 * 60 * 1000;
const ACTION_ID = /^[0-9a-f]{32}$/;

function actionFields(value, required, optional = []) {
  invariant(value && typeof value === "object" && !Array.isArray(value) &&
    required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => [...required, ...optional].includes(key)), "Invalid action fields.");
}

function actionTree(tree) {
  return tree.map(tab => ({
    id: tab.id, parentId: tab.parentId ?? null, url: tab.url,
    note: tab.note ?? "", folded: tab.folded ?? false, label: tab.label ?? null,
    pinned: tab.pinned ?? false, cookieStoreId: tab.cookieStoreId ?? "firefox-default",
  }));
}

async function actionContext(id) {
  const context = contextById(await contexts(), id);
  const window = (await openWindows()).find(win => win.contextId === id);
  const tabs = window ? await windowTree(window.id, false, false) : context.tabs;
  return {id, name: context.name, windowId: window?.id ?? null, tabs};
}

function actionSnapshot(context) {
  return {id: context.id, name: context.name, windowId: context.windowId, tabs: actionTree(context.tabs)};
}

function sameActionTree(left, right) {
  return JSON.stringify(actionTree(left)) === JSON.stringify(actionTree(right));
}

function actionSelection(operation, tree) {
  invariant(operation.all === true || (Array.isArray(operation.tabIds) && operation.tabIds.length &&
    operation.tabIds.every(id => typeof id === "string")), "Choose all tabs or explicit tab IDs.");
  invariant(!(operation.all === true && Object.hasOwn(operation, "tabIds")), "Use all or tabIds, not both.");
  const ids = operation.all === true ? tree.map(tab => tab.id) : operation.tabIds;
  invariant(ids.length && new Set(ids).size === ids.length && ids.every(id => tree.some(tab => tab.id === id)),
    "A selected tab is missing or repeated.");
  return partitionTree(tree, ids, operation.includeDescendants === true);
}

function simulateAction(operation, state) {
  const source = state[operation.contextId];
  const tree = source.tabs;
  if (operation.type === "move" || operation.type === "close") {
    const {transferred, remaining} = actionSelection(operation, tree);
    const sourceActive = remaining.find(tab => tab.active)?.id ?? remaining[0]?.id;
    for (const tab of remaining) tab.active = tab.id === sourceActive;
    source.tabs = remaining;
    if (operation.type === "move") {
      const destination = state[operation.destinationId];
      invariant(destination && destination.id !== source.id, "Choose a different destination context.");
      const existing = new Set(destination.tabs.map(tab => tab.id));
      const destinationActive = destination.tabs.find(tab => tab.active)?.id ?? destination.tabs[0]?.id ?? transferred[0]?.id;
      invariant(!transferred.some(tab => existing.has(tab.id)), "The destination already contains a selected tab ID.");
      destination.tabs = [
        ...destination.tabs.filter(tab => tab.pinned), ...transferred.filter(tab => tab.pinned),
        ...destination.tabs.filter(tab => !tab.pinned), ...transferred.filter(tab => !tab.pinned),
      ];
      for (const tab of destination.tabs) tab.active = tab.id === destinationActive;
    }
    return transferred;
  }
  const tab = tree.find(tab => tab.id === operation.tabId);
  invariant(tab, "The selected tab is missing.");
  if (operation.type === "note") tab.note = operation.note;
  else {
    const byId = new Map(tree.map(tab => [tab.id, tab]));
    validateParent(byId, tab.id, operation.parentId);
    tab.parentId = operation.parentId;
  }
  return [tab];
}

async function prepareAction(operations, digest) {
  invariant(typeof digest === "string" && REVIEW_DIGEST.test(digest), "Invalid action credential.");
  invariant(Array.isArray(operations) && operations.length && operations.length <= 100,
    "Submit between one and 100 operations.");
  const existing = (await browser.storage.local.get(ACTION_ACCESS_KEY))[ACTION_ACCESS_KEY];
  invariant(!existing || (existing.state !== "running" &&
    (existing.expiresAt <= Date.now() || !["pending", "approved"].includes(existing.state))),
    "An action request already exists. Finish or reject it in Firefox settings.");
  const items = await contexts();
  const state = {};
  async function resolve(reference) {
    invariant(typeof reference === "string" && reference.length > 0, "Specify a context name or ID.");
    const matches = Object.values(items).filter(c => c.id === reference || c.name === reference);
    invariant(matches.length === 1, "Context not found or ambiguous. Use its exact name or ID.");
    const {id} = matches[0];
    if (!state[id]) {
      state[id] = await actionContext(id);
      ensureReopenable(state[id].tabs);
    }
    return id;
  }
  const normalized = [];
  for (const input of operations) {
    invariant(["move", "close", "note", "reparent"].includes(input?.type), "Unsupported action type.");
    const selection = ["all", "tabIds", "includeDescendants"];
    if (input.type === "move") actionFields(input, ["type", "source", "destination"], selection);
    if (input.type === "close") actionFields(input, ["type", "context"], selection);
    if (input.type === "note") actionFields(input, ["type", "context", "tabId", "note"]);
    if (input.type === "reparent") actionFields(input, ["type", "context", "tabId", "parentId"]);
    if (Object.hasOwn(input, "all")) invariant(input.all === true, "all must be true when present.");
    if (Object.hasOwn(input, "includeDescendants")) invariant(typeof input.includeDescendants === "boolean", "Invalid branch selection.");
    if (["note", "reparent"].includes(input.type)) invariant(typeof input.tabId === "string", "Invalid tab ID.");
    if (input.type === "note") invariant(typeof input.note === "string" && input.note.length <= 10000, "Notes must contain at most 10000 characters.");
    if (input.type === "reparent") invariant(input.parentId === null || typeof input.parentId === "string", "Invalid parent ID.");
    const contextId = await resolve(input.type === "move" ? input.source : input.context);
    const {source, destination, context, ...params} = input;
    const operation = {...params, contextId};
    if (input.type === "move") operation.destinationId = await resolve(destination);
    normalized.push(operation);
  }
  const snapshots = Object.values(state).map(actionSnapshot);
  const model = structuredClone(state);
  const steps = normalized.map(operation => {
    const ids = [operation.contextId, ...(operation.destinationId ? [operation.destinationId] : [])];
    const before = ids.map(id => ({id, tabs: structuredClone(model[id].tabs)}));
    const selected = simulateAction(operation, model);
    const {all, ...exact} = operation;
    return {
      operation: {...exact, ...(["move", "close"].includes(operation.type) ? {
        tabIds: selected.map(tab => tab.id), includeDescendants: false,
      } : {})},
      tabs: selected.map(({id, title, url}) => ({id, title, url})),
      before, after: ids.map(id => ({id, tabs: structuredClone(model[id].tabs)})),
    };
  });
  const record = {
    id: crypto.randomUUID().replaceAll("-", ""), digest, state: "pending",
    expiresAt: Date.now() + ACTION_TTL_MS, snapshots, steps, completed: 0,
  };
  invariant(JSON.stringify(record).length <= 500000, "This request is too large. Submit a smaller batch.");
  const history = (await browser.storage.local.get(ACTION_HISTORY_KEY))[ACTION_HISTORY_KEY] ?? [];
  if (existing) history.push({...actionReceipt(existing), digest: existing.digest});
  await browser.storage.local.set({[ACTION_ACCESS_KEY]: record, [ACTION_HISTORY_KEY]: history.slice(-50)});
  return {id: record.id, code: pairingCode(digest), state: record.state, expiresAt: record.expiresAt};
}

async function actionRecord(id) {
  const record = (await browser.storage.local.get(ACTION_ACCESS_KEY))[ACTION_ACCESS_KEY];
  if (!id || record?.id === id) return record;
  const history = (await browser.storage.local.get(ACTION_HISTORY_KEY))[ACTION_HISTORY_KEY] ?? [];
  return history.find(receipt => receipt.id === id);
}

async function storeAction(record) {
  await browser.storage.local.set({[ACTION_ACCESS_KEY]: record});
}

async function recoverActions() {
  const record = await actionRecord();
  if (record?.state === "running") {
    await storeAction({...record, state: "interrupted", finishedAt: new Date().toISOString(),
      error: "Firefox interrupted execution. The current step may have partially completed. Inspect the contexts before submitting a new batch."});
  }
}

async function checkActionSnapshots(record) {
  for (const expected of record.snapshots) {
    const current = actionSnapshot(await actionContext(expected.id));
    invariant(JSON.stringify(current) === JSON.stringify(expected),
      `Tabs changed in "${expected.name}". Submit a new request.`);
  }
}

async function actionSettings(message) {
  const record = await actionRecord();
  if (message.actionSettings === "status") {
    if (!record) return null;
    const {digest, ...visible} = record;
    return {...visible, code: pairingCode(digest)};
  }
  invariant(record && record.id === message.id, "The action request changed. Refresh the settings.");
  if (message.actionSettings === "reject") {
    invariant(["pending", "approved"].includes(record.state), "This request can no longer be rejected.");
    await storeAction({...record, state: "rejected"});
    return {};
  }
  invariant(message.actionSettings === "approve" && record.state === "pending", "This request cannot be approved.");
  invariant(record.expiresAt > Date.now(), "This request expired. Submit a new request.");
  await checkActionSnapshots(record);
  await storeAction({...record, state: "approved", expiresAt: Date.now() + ACTION_TTL_MS});
  return {};
}

async function saveActionContext(id) {
  const current = await actionContext(id);
  const items = await contexts();
  const snapshot = current.windowId === null ? items[id] : (await capture(items[id], current.windowId)).snapshot;
  await save(items, snapshot ?? {...items[id], tabs: [], savedAt: new Date().toISOString()});
}

async function applyActionStep(step) {
  const operation = step.operation;
  const current = {};
  for (const expected of step.before) {
    current[expected.id] = await actionContext(expected.id);
    invariant(sameActionTree(current[expected.id].tabs, expected.tabs), "Tabs changed during execution. Remaining steps stopped.");
  }
  const source = current[operation.contextId];
  const destination = current[operation.destinationId];
  if (Object.values(current).every(c => c.windowId === null)) {
    const items = await contexts();
    for (const expected of step.after) {
      items[expected.id] = {...items[expected.id], tabs: expected.tabs.map(({tabId, ...tab}) => tab), savedAt: new Date().toISOString()};
    }
    await browser.storage.local.set({[DATA_KEY]: items});
  } else if (operation.type === "move") {
    const opened = [];
    let destinationPlaceholder;
    try {
      for (const context of [source, destination]) {
        if (context.windowId === null) {
          if (!context.tabs.length) {
            const window = await browser.windows.create({url: "about:blank", focused: false});
            context.windowId = window.id;
            opened.push(context);
            try {
              destinationPlaceholder = (await browser.tabs.query({windowId: window.id}))[0].id;
              await browser.sessions.setWindowValue(window.id, WINDOW_KEY, context.id);
            } catch (error) {
              await browser.windows.remove(window.id).catch(() => {});
              throw error;
            }
          } else {
            context.windowId = await openContext(contextById(await contexts(), context.id), await openWindows(), false);
            opened.push(context);
          }
          const actual = (await actionContext(context.id)).tabs.filter(tab => tab.tabId !== destinationPlaceholder);
          invariant(sameActionTree(actual, context.tabs), "Tabs changed while opening a context. Submit a new request.");
        }
      }
      await moveTabs({windowId: source.windowId, contextId: destination.id, tabIds: operation.tabIds, includeDescendants: false});
      const expectedSource = step.after.find(c => c.id === source.id);
      if (!expectedSource.tabs.length) {
        const leftover = await windowTree(source.windowId);
        invariant(leftover.length === 1 && leftover[0].url === "about:blank", "Unexpected tabs appeared in the source window.");
        await save(await contexts(), {...contextById(await contexts(), source.id), tabs: [], savedAt: new Date().toISOString()});
        await browser.windows.remove(source.windowId);
      }
    } finally {
      if (destinationPlaceholder !== undefined) {
        const live = (await openWindows()).find(w => w.contextId === destination.id);
        if (live) {
          const tabs = await browser.tabs.query({windowId: live.id});
          if (tabs.some(tab => tab.id === destinationPlaceholder)) await browser.tabs.remove(destinationPlaceholder);
          const remaining = (await openWindows()).find(w => w.contextId === destination.id);
          if (remaining) await saveActionContext(destination.id);
          else await save(await contexts(), {...contextById(await contexts(), destination.id), tabs: [], savedAt: new Date().toISOString()});
        }
      }
      for (const context of opened) {
        const live = (await openWindows()).find(w => w.contextId === context.id);
        if (live) await park(contextById(await contexts(), context.id), live, await contexts());
      }
    }
  } else {
    if (operation.type === "close") {
      await closeTabs({windowId: source.windowId, tabIds: operation.tabIds, includeDescendants: false, includeFoldedBranches: false});
      if (!step.after[0].tabs.length) {
        const items = await contexts();
        await save(items, {...items[source.id], tabs: [], savedAt: new Date().toISOString()});
      }
    } else if (operation.type === "note") {
      await tabNote({contextId: source.id, tabId: operation.tabId, note: operation.note}, true);
    } else {
      await modifyTab({windowId: source.windowId, tabId: operation.tabId}, () => ({parentId: operation.parentId}));
    }
    if (step.after[0].tabs.length) await saveActionContext(source.id);
  }
  for (const expected of step.after) {
    invariant(sameActionTree((await actionContext(expected.id)).tabs, expected.tabs),
      `The result in "${expected.id}" differs from the approved plan. Inspect the affected contexts before submitting another request.`);
  }
}

function actionReceipt(record) {
  const expired = ["pending", "approved"].includes(record.state) && record.expiresAt <= Date.now();
  return {
    id: record.id, state: expired ? "expired" : record.state, expiresAt: record.expiresAt,
    completed: record.completed, total: record.total ?? record.steps.length,
    ...(record.startedAt && {startedAt: record.startedAt}),
    ...(record.finishedAt && {finishedAt: record.finishedAt}),
    ...(record.error && {error: record.error}),
    ...(record.state === "running" && {warning: "Execution started. If interrupted, inspect the contexts; this request cannot run again."}),
  };
}

async function actionRequest(request) {
  if (request.method === "action.prepare") {
    actionFields(request, ["v", "method", "digest", "operations"]);
    return prepareAction(request.operations, request.digest);
  }
  actionFields(request, ["v", "method", "id", "token"]);
  const record = await actionRecord(request.id);
  invariant(record && typeof request.id === "string" && ACTION_ID.test(request.id) && record.id === request.id &&
    typeof request.token === "string" && REVIEW_DIGEST.test(request.token) && await tokenDigest(request.token) === record.digest,
  "Action request or credential not found.");
  if (request.method === "action.status") return actionReceipt(record);
  invariant(request.method === "action.execute", "Unknown action method.");
  if (["running", "succeeded", "failed", "interrupted"].includes(record.state)) return actionReceipt(record);
  invariant(record.state === "approved", "Approve this exact request in Firefox settings before executing it.");
  invariant(record.expiresAt > Date.now(), "This approval expired. Submit a new request.");
  await checkActionSnapshots(record);
  invariant(record.expiresAt > Date.now(), "This approval expired. Submit a new request.");
  record.state = "running";
  record.startedAt = new Date().toISOString();
  await storeAction(record);
  try {
    for (const step of record.steps) {
      await applyActionStep(step);
      record.completed++;
      await storeAction(record);
    }
    record.state = "succeeded";
  } catch (error) {
    record.state = "failed";
    record.error = `${error.message} The current step may have partially completed. Do not repeat it without inspecting the contexts.`;
  }
  record.finishedAt = new Date().toISOString();
  await storeAction(record);
  return actionReceipt(record);
}
