"use strict";

const ACTION_ACCESS_KEY = "actionAccess.v1";
const ACTION_HISTORY_KEY = "actionReceipts.v1";
const ACTION_WINDOW_KEY = "actionWindow.v1";
const ACTION_POLICY_KEY = "actionPolicy.v1";
const ACTION_WINDOW_MS = 5 * 60 * 1000;
const ACTION_TTL_MS = 10 * 60 * 1000;
const ACTION_ID = /^[0-9a-f]{32}$/;
const revokedActionWindows = new Set();
const revokedActionPolicies = new Set();

function activeActionPolicy(policy) {
  return policy?.enabled === true && typeof policy.id === "string" && ACTION_ID.test(policy.id) && !revokedActionPolicies.has(policy.id);
}

function requestActionPolicyRevocation(id) {
  if (typeof id === "string" && ACTION_ID.test(id)) revokedActionPolicies.add(id);
}

async function actionPolicy() {
  return (await browser.storage.local.get(ACTION_POLICY_KEY))[ACTION_POLICY_KEY];
}

function activeActionWindow(grant) {
  return grant && grant.expiresAt > Date.now() && !revokedActionWindows.has(grant.id);
}

function requestActionWindowRevocation(id) {
  if (typeof id === "string" && ACTION_ID.test(id)) revokedActionWindows.add(id);
}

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

async function prepareAction(operations, digest, windowToken) {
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
      // Socket clients may be unpaired, so name the reference they sent instead of tab titles.
      invariant(state[id].tabs.every(tab => canReopen(tab.url)),
        `"${reference}" contains pages Firefox cannot reopen from Context Tree. Move or close them in Firefox first.`);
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
    createdAt: new Date().toISOString(),
    expiresAt: Date.now() + ACTION_TTL_MS, snapshots, steps, completed: 0,
  };
  const policy = await actionPolicy();
  if (activeActionPolicy(policy)) {
    Object.assign(record, {state: "approved", approvedAt: new Date().toISOString(), autoApproved: true,
      approvalMode: "unrestricted", approvalPolicyId: policy.id});
  }
  if (windowToken !== undefined) invariant(typeof windowToken === "string" && REVIEW_DIGEST.test(windowToken), "Invalid approval window credential.");
  const grant = await actionWindow();
  if (!activeActionPolicy(policy) && activeActionWindow(grant) &&
      (grant.scope === "all-clients" || (windowToken !== undefined && await tokenDigest(windowToken) === grant.digest)) && activeActionWindow(grant)) {
    Object.assign(record, {state: "approved", approvedAt: new Date().toISOString(), autoApproved: true,
      approvalMode: "window", approvalWindowId: grant.id, approvalScope: grant.scope ?? "client", expiresAt: grant.expiresAt});
  }
  invariant(JSON.stringify(record).length <= 500000, "This request is too large. Submit a smaller batch.");
  const history = (await browser.storage.local.get(ACTION_HISTORY_KEY))[ACTION_HISTORY_KEY] ?? [];
  if (existing) history.push({...actionReceipt(existing), digest: existing.digest});
  await browser.storage.local.set({[ACTION_ACCESS_KEY]: record, [ACTION_HISTORY_KEY]: history.slice(-50)});
  return {id: record.id, code: pairingCode(digest), state: record.state, expiresAt: record.expiresAt,
    ...(record.approvalMode && {approvalMode: record.approvalMode, autoApproved: record.autoApproved})};
}

async function actionWindow() {
  return (await browser.storage.local.get(ACTION_WINDOW_KEY))[ACTION_WINDOW_KEY];
}

async function checkActionAuthorization(record) {
  if (record.approvalMode === "unrestricted") {
    const policy = await actionPolicy();
    invariant(activeActionPolicy(policy) && policy.id === record.approvalPolicyId,
      "Approval prompts were restored. Request fresh approval.");
    return;
  }
  if (record.approvalMode !== "window") return;
  const grant = await actionWindow();
  invariant(activeActionWindow(grant) && grant.id === record.approvalWindowId,
    "Automatic approval expired or was revoked. Request fresh approval.");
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
  if (message.actionSettings === "window-status") {
    const grant = await actionWindow();
    return activeActionWindow(grant) ? {id: grant.id, expiresAt: grant.expiresAt, scope: grant.scope ?? "client"} : null;
  }
  if (message.actionSettings === "approve-window") {
    invariant(!activeActionPolicy(await actionPolicy()), "Turn off Approve all automatically before starting a timed window.");
    invariant(!activeActionWindow(await actionWindow()), "A five-minute approval window is already active.");
    const record = await actionRecord();
    const allClients = message.scope === "all-clients";
    invariant(message.scope === undefined || allClients, "Invalid approval window scope.");
    if (!allClients) {
      invariant(record && record.id === message.id && record.state === "pending" && record.expiresAt > Date.now(),
        "Submit a request before approving a client-specific window.");
      await checkActionSnapshots(record);
    }
    const grant = {id: crypto.randomUUID().replaceAll("-", ""), expiresAt: Date.now() + ACTION_WINDOW_MS,
      ...(allClients ? {scope: "all-clients"} : {digest: record.digest})};
    const changes = {[ACTION_WINDOW_KEY]: grant};
    if (record?.state === "pending" && record.expiresAt > Date.now()) {
      changes[ACTION_ACCESS_KEY] = {...record, state: "approved", approvedAt: new Date().toISOString(),
        expiresAt: Math.min(record.expiresAt, grant.expiresAt), approvalMode: "window", approvalWindowId: grant.id,
        approvalScope: allClients ? "all-clients" : "client", autoApproved: allClients};
    }
    await browser.storage.local.set(changes);
    return {};
  }
  if (message.actionSettings === "policy") {
    const policy = await actionPolicy();
    return {enabled: !!activeActionPolicy(policy), id: policy?.id ?? null, enabledAt: policy?.enabledAt ?? null};
  }
  if (message.actionSettings === "set-policy") {
    invariant(typeof message.enabled === "boolean", "Invalid approval policy.");
    const previous = await actionPolicy();
    invariant((message.policyId ?? null) === (previous?.id ?? null), "The approval policy changed. Refresh the settings.");
    const policy = {id: crypto.randomUUID().replaceAll("-", ""), enabled: message.enabled,
      ...(message.enabled && {enabledAt: new Date().toISOString()})};
    const record = await actionRecord();
    const changes = {[ACTION_POLICY_KEY]: policy};
    if (message.enabled && ["pending", "approved"].includes(record?.state) && record.expiresAt > Date.now()) {
      changes[ACTION_ACCESS_KEY] = {...record, state: "approved", approvedAt: new Date().toISOString(), autoApproved: true,
        approvalMode: "unrestricted", approvalPolicyId: policy.id};
    } else if (record?.state === "approved" && record.approvalMode === "unrestricted") {
      changes[ACTION_ACCESS_KEY] = {...record, state: "rejected", revokedAt: new Date().toISOString()};
    }
    await browser.storage.local.set(changes);
    await browser.storage.local.remove(ACTION_WINDOW_KEY);
    if (previous) revokedActionPolicies.delete(previous.id);
    return {};
  }
  if (message.actionSettings === "history") {
    const stored = await browser.storage.local.get([ACTION_ACCESS_KEY, ACTION_HISTORY_KEY]);
    const record = stored[ACTION_ACCESS_KEY];
    const history = stored[ACTION_HISTORY_KEY] ?? [];
    return [...history, ...(record ? [record] : [])]
      .filter(entry => entry.approvedAt || entry.startedAt || ["approved", "running", "succeeded", "failed", "interrupted"].includes(entry.state))
      .reverse().map(actionReceipt);
  }
  const record = await actionRecord();
  if (message.actionSettings === "status") {
    if (!record) return null;
    const {digest, ...visible} = record;
    const grant = await actionWindow();
    return {...visible, code: pairingCode(digest),
      approvalWindow: activeActionWindow(grant) ? {id: grant.id, expiresAt: grant.expiresAt} : null};
  }
  if (message.actionSettings === "revoke-window") {
    const grant = await actionWindow();
    invariant(grant && grant.id === message.windowId, "The approval window changed. Refresh the settings.");
    await browser.storage.local.remove(ACTION_WINDOW_KEY);
    if (record?.state === "approved" && record.approvalWindowId === grant.id) {
      await storeAction({...record, state: "rejected", revokedAt: new Date().toISOString()});
    }
    revokedActionWindows.delete(grant.id);
    return {};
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
  await storeAction({...record, state: "approved", approvedAt: new Date().toISOString(), expiresAt: Date.now() + ACTION_TTL_MS});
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
  const names = new Map((record.snapshots ?? []).map(context => [context.id, context.name]));
  return {
    id: record.id, state: expired ? "expired" : record.state, expiresAt: record.expiresAt,
    completed: record.completed, total: record.total ?? record.steps.length,
    operations: record.operations ?? (record.steps ?? []).map(({operation, tabs}) => ({
      type: operation.type, context: names.get(operation.contextId) ?? operation.contextId,
      tabs: tabs.length,
      ...(operation.destinationId && {destination: names.get(operation.destinationId) ?? operation.destinationId}),
    })),
    ...(record.createdAt && {createdAt: record.createdAt}),
    ...(record.approvedAt && {approvedAt: record.approvedAt}),
    ...(record.approvalMode && {approvalMode: record.approvalMode, approvalWindowId: record.approvalWindowId, autoApproved: record.autoApproved}),
    ...(record.approvalPolicyId && {approvalPolicyId: record.approvalPolicyId}),
    ...(record.approvalScope && {approvalScope: record.approvalScope}),
    ...(record.revokedAt && {revokedAt: record.revokedAt}),
    ...(record.startedAt && {startedAt: record.startedAt}),
    ...(record.finishedAt && {finishedAt: record.finishedAt}),
    ...(record.error && {error: record.error}),
    ...(record.state === "running" && {warning: "Execution started. If interrupted, inspect the contexts; this request cannot run again."}),
  };
}

async function actionResponse(record) {
  const receipt = actionReceipt(record);
  const grant = await actionWindow();
  if (activeActionWindow(grant) && ((grant.scope === "all-clients" && record.approvalWindowId === grant.id) || grant.digest === record.digest)) {
    receipt.approvalWindow = {id: grant.id, expiresAt: grant.expiresAt, scope: grant.scope ?? "client"};
  }
  return receipt;
}

async function actionRequest(request) {
  if (request.method === "action.prepare") {
    actionFields(request, ["v", "method", "digest", "operations"], ["windowToken"]);
    return prepareAction(request.operations, request.digest, request.windowToken);
  }
  actionFields(request, ["v", "method", "id", "token"]);
  const record = await actionRecord(request.id);
  invariant(record && typeof request.id === "string" && ACTION_ID.test(request.id) && record.id === request.id &&
    typeof request.token === "string" && REVIEW_DIGEST.test(request.token) && await tokenDigest(request.token) === record.digest,
  "Action request or credential not found.");
  if (request.method === "action.status") return actionResponse(record);
  invariant(request.method === "action.execute", "Unknown action method.");
  if (["running", "succeeded", "failed", "interrupted"].includes(record.state)) return actionResponse(record);
  invariant(record.state === "approved", "Approve this exact request in Firefox settings before executing it.");
  invariant(record.expiresAt > Date.now(), "This approval expired. Submit a new request.");
  await checkActionAuthorization(record);
  await checkActionSnapshots(record);
  invariant(record.expiresAt > Date.now(), "This approval expired. Submit a new request.");
  record.state = "running";
  record.startedAt = new Date().toISOString();
  await storeAction(record);
  try {
    for (const step of record.steps) {
      await checkActionAuthorization(record);
      await applyActionStep(step);
      record.completed++;
      await storeAction(record);
      await recordAnalytics(TOOL_ANALYTICS_ACTIONS.get(step.operation.type));
    }
    record.state = "succeeded";
  } catch (error) {
    record.state = "failed";
    record.error = `${error.message} The current step may have partially completed. Do not repeat it without inspecting the contexts.`;
  }
  record.finishedAt = new Date().toISOString();
  await storeAction(record);
  return actionResponse(record);
}
