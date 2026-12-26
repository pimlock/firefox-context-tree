"use strict";

const ACTION_ACCESS_KEY = "actionAccess.v1";
const ACTION_HISTORY_KEY = "actionReceipts.v1";
const ACTION_WINDOW_KEY = "actionWindow.v1";
const ACTION_POLICY_KEY = "actionPolicy.v2";
const ACTION_WINDOW_MS = 5 * 60 * 1000;
const ACTION_TTL_MS = 10 * 60 * 1000;
const ACTION_ID = /^[0-9a-f]{32}$/;
const ACTION_TYPES = ["move", "close", "note", "reparent"];
const revokedActionWindows = new Set();
const revokedActionPolicies = new Set();
let actionPolicyOffsWaiting = 0;

function activeActionPolicy(policy) {
  return (
    !actionPolicyOffsWaiting &&
    policy?.enabled === true &&
    typeof policy.id === "string" &&
    ACTION_ID.test(policy.id) &&
    !revokedActionPolicies.has(policy.id)
  );
}

// Turning automatic approval off counts from the moment it is asked, for whichever policy is saved by then. It stops a
// running batch before its next operation and covers requests that wait behind it. Returns the save to queue.
function turnActionPolicyOff(id, save) {
  if (typeof id === "string" && ACTION_ID.test(id)) revokedActionPolicies.add(id);
  actionPolicyOffsWaiting++;
  return async () => {
    try {
      return await save();
    } finally {
      actionPolicyOffsWaiting--;
    }
  };
}

// Settings → Approve everything automatically: every paired client may read and change all contexts without asking.
// What one client may do without asking is stored with the client (see api-v3.js).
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
  invariant(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      required.every(key => Object.hasOwn(value, key)) &&
      Object.keys(value).every(key => [...required, ...optional].includes(key)),
    "invalidActionFields",
  );
}

function actionTree(tree) {
  return tree.map(tab => ({
    id: tab.id,
    parentId: tab.parentId ?? null,
    url: tab.url,
    note: tab.note ?? "",
    folded: tab.folded ?? false,
    label: tab.label ?? null,
    pinned: tab.pinned ?? false,
    cookieStoreId: tab.cookieStoreId ?? "firefox-default",
  }));
}

// A tab that Context Tree opened counts with its address, also before its site answers. The addresses are copied first:
// one is forgotten when its page shows, which can happen while the window is read.
async function actionContext(id) {
  const addresses = new Map(openedAddresses);
  const {context, windowId, tabs} = await contextTabTree({contextId: id}, false);
  // A batch is stored with these tabs, and a parked context gets them, so they don't say that an open page failed.
  const titled = () => withEarlierTitles(tabs).map(({failed, ...tab}) => tab);
  return {
    id,
    name: context.name,
    note: context.note ?? "",
    windowId,
    // The titles are only for the approval and the receipt: what must not change is compared without them.
    tabs: windowId === null ? tabs : withKnownAddresses(titled(), addresses),
  };
}

function actionSnapshot(context) {
  return {
    id: context.id,
    name: context.name,
    note: context.note ?? "",
    windowId: context.windowId,
    tabs: actionTree(context.tabs),
  };
}

function sameActionTree(left, right) {
  return JSON.stringify(actionTree(left)) === JSON.stringify(actionTree(right));
}

// Like sameActionTree, but a deleted container counts as none: a tab saved in one opens without it.
async function sameOpenedTree(left, right) {
  const known = await containerIds();
  const opened = tabs => tabs.map(tab => (known.has(tab.cookieStoreId) ? tab : {...tab, cookieStoreId: NO_CONTAINER}));
  return sameActionTree(opened(left), opened(right));
}

// The tabs with the addresses they have in `expected`, except where `matters` says that the tab's own address counts.
// An address is a page's own business, so it tells nothing about a tab that a step has just opened.
function withAddressesOf(expected, tabs, matters = () => false) {
  const addresses = new Map(expected.map(({id, url}) => [id, url]));
  return tabs.map(tab => (matters(tab) ? tab : {...tab, url: addresses.get(tab.id) ?? tab.url}));
}

// Whether a step goes by this tab's address. The user approved closing the page on the card and no other. For the rest,
// a tab that the batch itself opened counts by where it arrived: `landed`, tab ID -> address.
function addressMatters({type, tabIds = [], tabId, parentId}, landed) {
  const named = new Set([...tabIds, tabId, parentId]);
  return ({id, url}) => (type === "archive" || named.has(id) ? type === "close" || landed.get(id) !== url : false);
}

// Parks a context that a step opened. Its page can go to another address between saving and closing the window.
async function parkAgain(contextId, tries = 3) {
  const live = (await openWindows()).find(w => w.contextId === contextId);
  if (!live) return;
  try {
    await park(contextById(await contexts(), contextId), live, await contexts());
  } catch (error) {
    if (error.code !== "tabsChangedWhileSaving" || tries === 1) throw error;
    await parkAgain(contextId, tries - 1);
  }
}

// Closes the window if it is still there and has only an untouched blank tab, which Firefox puts there instead of closing
// it when browser.tabs.closeWindowWithLastTab is false. Returns whether the window is gone.
async function closeBlankWindow(windowId, waitMs = 1000) {
  if (!(await openWindows()).some(win => win.id === windowId)) return true;
  const [tab, ...others] = await browser.tabs.query({windowId});
  if (others.length) return false;
  // A new tab loads for a moment, and so does an address that the user has just typed there.
  if (tab.status === "loading" || awaitsSite(tab)) {
    if (waitMs <= 0) return false;
    await new Promise(resolve => setTimeout(resolve, ADDRESS_POLL_MS));
    return closeBlankWindow(windowId, waitMs - ADDRESS_POLL_MS);
  }
  if (!isBlankTab((await windowTree(windowId))[0])) return false;
  await browser.windows.remove(windowId);
  return true;
}

// The tabs a move or close takes. Only selectable tabs can be named or taken by `all` or with their descendants.
function actionSelection(operation, tree, selectable) {
  invariant(
    operation.all === true ||
      (Array.isArray(operation.tabIds) &&
        operation.tabIds.length &&
        operation.tabIds.every(id => typeof id === "string")),
    "actionSelection",
  );
  invariant(!(operation.all === true && Object.hasOwn(operation, "tabIds")), "actionAllOrIds");
  const ids = operation.all === true ? tree.filter(selectable).map(tab => tab.id) : operation.tabIds;
  invariant(ids.length && new Set(ids).size === ids.length, "actionTabRepeated");
  invariant(
    ids.every(id => tree.some(tab => tab.id === id && selectable(tab))),
    "actionTabMissing",
  );
  const chosen = new Set(ids);
  if (operation.includeDescendants === true) {
    for (const id of descendantIds(tree, chosen)) {
      if (selectable(tree.find(tab => tab.id === id))) chosen.add(id);
    }
  }
  // Firefox moves both tabs of a split view, so the user approves both.
  if (operation.type === "move") {
    for (const id of withSplits(tree, chosen, false)) {
      invariant(selectable(tree.find(tab => tab.id === id)), "actionSplitTab");
      chosen.add(id);
    }
  }
  return partitionTree(tree, [...chosen], false);
}

function simulateAction(operation, state, selectable) {
  const source = state[operation.contextId];
  const tree = source.tabs;
  invariant(![operation.contextId, operation.destinationId].some(id => state[id]?.archived), "actionArchived");
  if (operation.type === "archive") {
    source.archived = true;
    return tree;
  }
  if (operation.type === "move" || operation.type === "close") {
    const {transferred: chosen, remaining} = actionSelection(operation, tree, selectable);
    const transferred = wholeGroupsOnly(joinSplits(chosen), tree);
    const sourceActive = remaining.find(tab => tab.active)?.id ?? remaining[0]?.id;
    for (const tab of remaining) tab.active = tab.id === sourceActive;
    source.tabs = remaining;
    if (operation.type === "move") {
      const destination = state[operation.destinationId];
      invariant(destination && destination.id !== source.id, "actionSameDestination");
      const existing = new Set(destination.tabs.map(tab => tab.id));
      const destinationActive =
        destination.tabs.find(tab => tab.active)?.id ?? destination.tabs[0]?.id ?? transferred[0]?.id;
      invariant(!transferred.some(tab => existing.has(tab.id)), "actionDuplicateTab");
      destination.tabs = [
        ...destination.tabs.filter(tab => tab.pinned),
        ...transferred.filter(tab => tab.pinned),
        ...destination.tabs.filter(tab => !tab.pinned),
        ...transferred.filter(tab => !tab.pinned),
      ];
      destination.tabs = gatherOrder(destination.tabs, new Set(transferred.map(tab => tab.id)));
      for (const tab of destination.tabs) tab.active = tab.id === destinationActive;
    }
    return transferred;
  }
  if (operation.type === "note" && !operation.tabId) {
    source.note = operation.note;
    return [];
  }
  const tab = tree.find(tab => tab.id === operation.tabId);
  invariant(tab && selectable(tab), "actionTabMissing");
  if (operation.type === "note") tab.note = operation.note;
  else {
    const byId = new Map(tree.map(tab => [tab.id, tab]));
    invariant(
      operation.parentId === null || !byId.has(operation.parentId) || selectable(byId.get(operation.parentId)),
      "parentNotFound",
    );
    validateParent(byId, tab.id, operation.parentId);
    validatePinnedParent(tab, byId.get(operation.parentId));
    invariant(
      operation.parentId === null || byId.get(operation.parentId).groupId === tab.groupId,
      "actionAcrossGroups",
    );
    tab.parentId = operation.parentId;
    source.tabs = gatherOrder(source.tabs, new Set([tab.id]));
  }
  return [tab];
}

// Plans normalized operations ({type, contextId, destinationId, ...}) against the contexts as they are now: the
// snapshots of every context they name, and for each step its exact tabs and the trees before and after it.
// `selectable` limits the tabs a step may name or take, such as to those a local client can read.
async function actionSteps(normalized, state = {}, selectable = () => true) {
  for (const operation of normalized) {
    for (const id of [operation.contextId, operation.destinationId]) {
      if (id && !state[id]) state[id] = await actionContext(id);
    }
  }
  const snapshots = Object.values(state).map(actionSnapshot);
  const model = structuredClone(state);
  const steps = normalized.map(operation => {
    const ids = [operation.contextId, ...(operation.destinationId ? [operation.destinationId] : [])];
    const before = ids.map(id => ({id, note: model[id].note ?? "", tabs: structuredClone(model[id].tabs)}));
    const selected = simulateAction(operation, model, selectable);
    const {all, ...exact} = operation;
    return {
      operation: {
        ...exact,
        ...(["move", "close"].includes(operation.type)
          ? {
              tabIds: selected.map(tab => tab.id),
              includeDescendants: false,
            }
          : {}),
      },
      tabs: selected.map(({id, title, url}) => ({id, title, url})),
      before,
      after: ids.map(id => ({id, note: model[id].note ?? "", tabs: structuredClone(model[id].tabs)})),
    };
  });
  // The card says that archiving closes every window of the context.
  const windows = steps.some(step => step.operation.type === "archive") ? await openWindows() : [];
  for (const step of steps) {
    const count = windows.filter(win => win.contextId === step.operation.contextId).length;
    if (step.operation.type === "archive" && count > 1) step.windows = count;
  }
  return {snapshots, steps, state};
}

// The contexts that a batch leaves without tabs at any step, with how many saved tabs that loses: {id, name, tabs,
// unlisted}. `unlisted` counts those that no step names, because they are saved but not open. Tabs that the batch moves
// away, that stay open in a window, or that another context has saved are not lost. No tab is counted twice.
async function lostSavedTabs(steps) {
  const emptied = steps.flatMap(({operation, after}) =>
    ["move", "close"].includes(operation.type) && !after.find(({id}) => id === operation.contextId).tabs.length
      ? [operation.contextId]
      : [],
  );
  if (!emptied.length) return [];
  const items = await contexts();
  const final = new Map(steps.flatMap(step => step.after.map(({id, tabs}) => [id, tabs])));
  const closing = steps.filter(({operation}) => operation.type === "close");
  const closed = new Set(closing.flatMap(({operation}) => operation.tabIds));
  const savedIds = new Set([...final.keys()].flatMap(id => items[id].tabs.map(tab => tab.id)));
  const kept = new Set([
    ...[...final.values()].flat().map(tab => tab.id),
    ...Object.values(items).flatMap(({id, tabs}) => (final.has(id) ? [] : tabs.map(tab => tab.id))),
    ...[...(await openTabNodeIds())].filter(id => !closed.has(id)),
  ]);
  const count = (contextId, ids) => {
    const lost = [...new Set(ids)].filter(id => !kept.has(id));
    for (const id of lost) kept.add(id);
    return {id: contextId, tabs: lost.length, unlisted: lost.filter(id => !closed.has(id)).length};
  };
  const own = [...new Set(emptied)].map(id =>
    count(
      id,
      items[id].tabs.map(tab => tab.id),
    ),
  );
  // Tabs that came from a context which keeps others, and were closed here.
  return own.flatMap(({id, tabs, unlisted}) => {
    const moved = closing
      .filter(({operation}) => operation.contextId === id)
      .flatMap(({operation}) => operation.tabIds);
    const total =
      tabs +
      count(
        id,
        moved.filter(tabId => savedIds.has(tabId)),
      ).tabs;
    return total ? [{id, name: items[id].name, tabs: total, unlisted}] : [];
  });
}

// The first context where the number of unlisted tabs, which the approval card shows only as a number, has changed. A
// listed tab can be saved while the request waits. The card shows it either way, so that changes nothing for the user.
async function changedLoss(shown = [], steps) {
  const lost = await lostSavedTabs(steps);
  const unlisted = (list, id) => list.find(item => item.id === id)?.unlisted ?? 0;
  return [...lost, ...shown].find(({id}) => unlisted(lost, id) !== unlisted(shown, id));
}

async function prepareAction(operations, digest, windowToken) {
  invariant(typeof digest === "string" && REVIEW_DIGEST.test(digest), "invalidActionCredential");
  invariant(Array.isArray(operations) && operations.length && operations.length <= 100, "actionCount");
  const existing = (await browser.storage.local.get(ACTION_ACCESS_KEY))[ACTION_ACCESS_KEY];
  invariant(
    !existing ||
      (existing.state !== "running" &&
        (existing.expiresAt <= Date.now() || !["pending", "approved"].includes(existing.state))),
    "actionExists",
  );
  const items = await contexts();
  const state = {};
  async function resolve(reference) {
    invariant(typeof reference === "string" && reference.length > 0, "contextReference");
    const matches = Object.values(items).filter(c => c.id === reference || c.name === reference);
    invariant(matches.length === 1, "contextAmbiguous");
    const {id} = matches[0];
    if (!state[id]) state[id] = await actionContext(id);
    return id;
  }
  const normalized = [];
  for (const input of operations) {
    invariant(["move", "close", "note", "reparent"].includes(input?.type), "actionType");
    const selection = ["all", "tabIds", "includeDescendants"];
    if (input.type === "move") actionFields(input, ["type", "source", "destination"], selection);
    if (input.type === "close") actionFields(input, ["type", "context"], selection);
    if (input.type === "note") actionFields(input, ["type", "context", "note"], ["tabId"]);
    if (input.type === "reparent") actionFields(input, ["type", "context", "tabId", "parentId"]);
    if (Object.hasOwn(input, "all")) invariant(input.all === true, "actionAll");
    if (Object.hasOwn(input, "includeDescendants"))
      invariant(typeof input.includeDescendants === "boolean", "invalidBranchSelection");
    if (input.type === "reparent" || (input.type === "note" && Object.hasOwn(input, "tabId")))
      invariant(typeof input.tabId === "string" && input.tabId.length > 0, "invalidTabId");
    if (input.type === "note")
      invariant(typeof input.note === "string" && input.note.length <= 10000, "actionNoteLength");
    if (input.type === "reparent")
      invariant(input.parentId === null || typeof input.parentId === "string", "invalidParentId");
    const contextId = await resolve(input.type === "move" ? input.source : input.context);
    const {source, destination, context, ...params} = input;
    const operation = {...params, contextId};
    if (input.type === "move") operation.destinationId = await resolve(destination);
    normalized.push(operation);
  }
  const {snapshots, steps} = await actionSteps(normalized, state);
  const record = {
    id: crypto.randomUUID().replaceAll("-", ""),
    digest,
    state: "pending",
    createdAt: new Date().toISOString(),
    expiresAt: Date.now() + ACTION_TTL_MS,
    snapshots,
    steps,
    lost: await lostSavedTabs(steps),
    completed: 0,
  };
  const policy = await actionPolicy();
  if (activeActionPolicy(policy)) {
    Object.assign(record, {
      state: "approved",
      approvedAt: new Date().toISOString(),
      autoApproved: true,
      approvalMode: "unrestricted",
      approvalPolicyId: policy.id,
    });
  }
  if (windowToken !== undefined)
    invariant(typeof windowToken === "string" && REVIEW_DIGEST.test(windowToken), "invalidWindowCredential");
  const grant = await actionWindow();
  if (
    record.state === "pending" &&
    activeActionWindow(grant) &&
    (grant.scope === "all-clients" ||
      (windowToken !== undefined && (await tokenDigest(windowToken)) === grant.digest)) &&
    activeActionWindow(grant)
  ) {
    Object.assign(record, {
      state: "approved",
      approvedAt: new Date().toISOString(),
      autoApproved: true,
      approvalMode: "window",
      approvalWindowId: grant.id,
      approvalScope: grant.scope ?? "client",
      expiresAt: grant.expiresAt,
    });
  }
  invariant(JSON.stringify(record).length <= 500000, "actionTooLarge");
  const history = (await browser.storage.local.get(ACTION_HISTORY_KEY))[ACTION_HISTORY_KEY] ?? [];
  if (existing) history.push({...actionReceipt(existing), ...actionLogDetails(existing), digest: existing.digest});
  await browser.storage.local.set({[ACTION_ACCESS_KEY]: record, [ACTION_HISTORY_KEY]: history.slice(-50)});
  return {
    id: record.id,
    code: pairingCode(digest),
    state: record.state,
    expiresAt: record.expiresAt,
    ...(record.approvalMode && {approvalMode: record.approvalMode, autoApproved: record.autoApproved}),
  };
}

async function actionWindow() {
  return (await browser.storage.local.get(ACTION_WINDOW_KEY))[ACTION_WINDOW_KEY];
}

async function checkActionAuthorization(record) {
  if (record.approvalMode === "unrestricted") {
    const policy = await actionPolicy();
    invariant(activeActionPolicy(policy) && policy.id === record.approvalPolicyId, "policyRestored");
    return;
  }
  if (record.approvalMode !== "window") return;
  const grant = await actionWindow();
  invariant(activeActionWindow(grant) && grant.id === record.approvalWindowId, "windowExpired");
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
    await storeAction({
      ...record,
      state: "interrupted",
      finishedAt: new Date().toISOString(),
      error: ERROR_MESSAGES.executionInterrupted,
      errorCode: "executionInterrupted",
      errorParams: [],
    });
  }
}

async function checkActionSnapshots(record) {
  for (const expected of record.snapshots) {
    const current = actionSnapshot(await actionContext(expected.id));
    // Rebuilt in one key order: Chrome's storage gives stored objects back with their keys sorted.
    invariant(JSON.stringify(current) === JSON.stringify(actionSnapshot(expected)), "tabsChangedIn", expected.name);
  }
  const changed = await changedLoss(record.lost, record.steps);
  invariant(!changed, "tabsChangedIn", changed?.name);
}

// A request whose tabs changed can never run, so it ends and a new one can take its place.
async function endIfStale(record) {
  try {
    await checkActionSnapshots(record);
  } catch (error) {
    if (error.code === "tabsChangedIn") {
      await storeAction({
        ...record,
        state: "rejected",
        finishedAt: new Date().toISOString(),
        error: error.message,
        errorCode: error.code,
        errorParams: error.params,
      });
    }
    throw error;
  }
}

async function actionSettings(message) {
  if (message.actionSettings === "window-status") {
    const grant = await actionWindow();
    return activeActionWindow(grant)
      ? {id: grant.id, expiresAt: grant.expiresAt, scope: grant.scope ?? "client"}
      : null;
  }
  if (message.actionSettings === "approve-window") {
    invariant(!activeActionPolicy(await actionPolicy()), "policyActive");
    invariant(!activeActionWindow(await actionWindow()), "windowActive");
    const record = await actionRecord();
    const allClients = message.scope === "all-clients";
    invariant(message.scope === undefined || allClients, "invalidWindowScope");
    if (!allClients) {
      invariant(
        record && record.id === message.id && record.state === "pending" && record.expiresAt > Date.now(),
        "clientWindowRequest",
      );
      await checkActionSnapshots(record);
    }
    const grant = {
      id: crypto.randomUUID().replaceAll("-", ""),
      expiresAt: Date.now() + ACTION_WINDOW_MS,
      ...(allClients ? {scope: "all-clients"} : {digest: record.digest}),
    };
    const changes = {[ACTION_WINDOW_KEY]: grant};
    if (record?.state === "pending" && record.expiresAt > Date.now()) {
      changes[ACTION_ACCESS_KEY] = {
        ...record,
        state: "approved",
        approvedAt: new Date().toISOString(),
        expiresAt: Math.min(record.expiresAt, grant.expiresAt),
        approvalMode: "window",
        approvalWindowId: grant.id,
        approvalScope: allClients ? "all-clients" : "client",
        autoApproved: allClients,
      };
    }
    await browser.storage.local.set(changes);
    return {};
  }
  if (message.actionSettings === "policy") {
    const policy = await actionPolicy();
    return {
      enabled: !!activeActionPolicy(policy),
      id: policy?.id ?? null,
      enabledAt: policy?.enabledAt ?? null,
    };
  }
  if (message.actionSettings === "set-policy") {
    const {enabled} = message;
    invariant(typeof enabled === "boolean", "invalidPolicy");
    // It was turned off again while this waited.
    if (enabled && actionPolicyOffsWaiting) return {};
    const previous = await actionPolicy();
    invariant(!enabled || (message.policyId ?? null) === (previous?.id ?? null), "policyChanged");
    const kept = enabled && activeActionPolicy(previous);
    const policy = {
      id: kept ? previous.id : crypto.randomUUID().replaceAll("-", ""),
      enabled,
      ...(enabled && {enabledAt: kept ? previous.enabledAt : new Date().toISOString()}),
    };
    const record = await actionRecord();
    const changes = {[ACTION_POLICY_KEY]: policy};
    if (enabled && ["pending", "approved"].includes(record?.state) && record.expiresAt > Date.now()) {
      changes[ACTION_ACCESS_KEY] = {
        ...record,
        state: "approved",
        approvedAt: new Date().toISOString(),
        autoApproved: true,
        approvalMode: "unrestricted",
        approvalPolicyId: policy.id,
      };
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
      .filter(
        entry =>
          entry.approvedAt ||
          entry.startedAt ||
          ["approved", "running", "succeeded", "failed", "interrupted"].includes(entry.state),
      )
      .reverse()
      .map(entry => ({...actionReceipt(entry), ...actionLogDetails(entry)}))
      .concat(await apiHistory())
      .map((entry, order) => ({entry, order, time: Date.parse(entry.startedAt ?? entry.approvedAt ?? entry.createdAt)}))
      .sort((a, b) => (b.time || 0) - (a.time || 0) || a.order - b.order)
      .map(({entry}) => entry);
  }
  const record = await actionRecord();
  if (message.actionSettings === "status") {
    if (!record) return null;
    const {digest, ...visible} = record;
    const grant = await actionWindow();
    return {
      ...visible,
      code: pairingCode(digest),
      approvalWindow: activeActionWindow(grant) ? {id: grant.id, expiresAt: grant.expiresAt} : null,
    };
  }
  if (message.actionSettings === "revoke-window") {
    const grant = await actionWindow();
    invariant(grant && grant.id === message.windowId, "windowChanged");
    await browser.storage.local.remove(ACTION_WINDOW_KEY);
    if (record?.state === "approved" && record.approvalWindowId === grant.id) {
      await storeAction({...record, state: "rejected", revokedAt: new Date().toISOString()});
    }
    revokedActionWindows.delete(grant.id);
    return {};
  }
  invariant(record && record.id === message.id, "requestChanged");
  if (message.actionSettings === "reject") {
    invariant(["pending", "approved"].includes(record.state), "cannotReject");
    await storeAction({...record, state: "rejected"});
    return {};
  }
  invariant(message.actionSettings === "approve" && record.state === "pending", "cannotApprove");
  invariant(record.expiresAt > Date.now(), "requestExpired");
  await endIfStale(record);
  await storeAction({
    ...record,
    state: "approved",
    approvedAt: new Date().toISOString(),
    expiresAt: Date.now() + ACTION_TTL_MS,
  });
  return {};
}

// Saves what a step changed in an open context, and nothing else.
async function saveActionChange(id, change) {
  const {windowId} = await actionContext(id);
  const items = await contexts();
  if (windowId !== null) await save(items, await captureChange(items[id], windowId, change));
}

async function saveActionContext(id) {
  const current = await actionContext(id);
  const items = await contexts();
  const snapshot = current.windowId === null ? items[id] : (await capture(items[id], current.windowId)).snapshot;
  await save(items, snapshot ?? {...items[id], tabs: [], savedAt: new Date().toISOString()});
}

// How many saved tabs go with a context that a step leaves empty, of those that were not among its tabs, `listed` for the
// user. One that is open elsewhere, or that another context has saved, is not gone.
async function unlistedSavedTabs(contextId, listed) {
  const items = await contexts();
  const others = Object.values(items).flatMap(({id, tabs}) => (id === contextId ? [] : tabs));
  const kept = new Set([...(await openTabNodeIds()), ...[...listed, ...others].map(tab => tab.id)]);
  return items[contextId].tabs.filter(tab => !kept.has(tab.id)).length;
}

// Calls `lost` with the number of tabs that opened without their container, because it was deleted, and `dropped` with
// that of saved tabs that weren't open and are gone, because the step left their context empty. Adds to
// `landed` the addresses at which the tabs arrived that the step opened.
async function applyActionStep(step, lost = () => {}, dropped = () => {}, landed = new Map()) {
  const operation = step.operation;
  const current = {};
  for (const expected of step.before) {
    current[expected.id] = await actionContext(expected.id);
    const {tabs} = current[expected.id];
    const known = withAddressesOf(expected.tabs, tabs, addressMatters(operation, landed));
    invariant(await sameOpenedTree(known, expected.tabs), "tabsChangedDuringExecution");
    if (expected.note !== undefined) {
      invariant((current[expected.id].note ?? "") === expected.note, "tabsChangedDuringExecution");
    }
  }
  if (operation.type === "archive") {
    await archiveContext(operation);
    return;
  }
  const source = current[operation.contextId];
  const destination = current[operation.destinationId];
  if (operation.type === "note" && !operation.tabId) {
    await contextNote({contextId: source.id, note: operation.note}, true);
  } else if (Object.values(current).every(c => c.windowId === null)) {
    const items = await contexts();
    const saved = step.after.flatMap(expected => items[expected.id].groups ?? []);
    // An earlier step may have opened and parked a context, which gave its groups new IDs after this step was planned.
    const groupIds = new Map(step.after.flatMap(({id}) => items[id].tabs.map(tab => [tab.id, tab.groupId])));
    // A page can have gone on since the batch was planned, and was saved where it arrived.
    const saves = new Map(step.after.flatMap(({id}) => items[id].tabs.map(tab => [tab.id, tab])));
    const movedOn = ({id, url}) => {
      const now = saves.get(id);
      return now && now.url !== url ? {url: now.url, title: now.title, pageTitle: now.pageTitle} : {};
    };
    for (const expected of step.after) {
      const {groups: _, ...rest} = items[expected.id];
      const tabs = expected.tabs.map(({tabId, splitId, groupId, ...tab}) => ({
        ...tab,
        ...movedOn(tab),
        ...(groupId && groupIds.get(tab.id) && {groupId: groupIds.get(tab.id)}),
      }));
      const groups = groupsOf(tabs, saved);
      items[expected.id] = {
        ...rest,
        ...(groups.length && {groups}),
        tabs,
        savedAt: new Date().toISOString(),
      };
    }
    await browser.storage.local.set({[DATA_KEY]: items});
  } else if (operation.type === "move") {
    // Another window of the context still has its tabs. They stay saved, also when that window closes from now on.
    const isElsewhere = (await openWindows()).some(win => win.contextId === source.id && win.id !== source.windowId);
    // Firefox would move a tab along that the user has put in a split view since, and did not approve.
    const approved = new Set(operation.tabIds);
    invariant(withSplits(source.tabs, approved, false).size === approved.size, "tabsChangedDuringExecution");
    // A parked destination is parked again after the move, which a tab without a known address would stop half way.
    if (source.windowId !== null && destination.windowId === null) {
      const moving = new Set(operation.tabIds);
      const native = source.tabs.filter(tab => moving.has(tab.id)).map(tab => tab.tabId);
      await waitForAddresses(source.windowId, new Set(native));
    }
    const opened = [];
    let moved = false;
    let destinationPlaceholder;
    try {
      for (const context of [source, destination]) {
        if (context.windowId === null) {
          if (!context.tabs.length) {
            const window = await openBlankWindow();
            context.windowId = window.id;
            opened.push(context);
            context.opened = true;
            try {
              destinationPlaceholder = (await browser.tabs.query({windowId: window.id}))[0].id;
              await browser.sessions.setWindowValue(window.id, WINDOW_KEY, context.id);
            } catch (error) {
              await browser.windows.remove(window.id).catch(() => {});
              throw error;
            }
          } else {
            context.windowId = await openContext(
              contextById(await contexts(), context.id),
              await openWindows(),
              false,
              true,
            );
            opened.push(context);
            context.opened = true;
            // This window closes again, so the event log says it instead.
            lost(takeLostContainers(context.windowId).tabs);
          }
          const actual = (await actionContext(context.id)).tabs.filter(tab => tab.tabId !== destinationPlaceholder);
          const known = withAddressesOf(context.tabs, actual);
          invariant(await sameOpenedTree(known, context.tabs), "tabsChangedWhileOpening");
        }
      }
      // Opening a window takes a moment, in which the user can close a tab.
      const moving = source.tabs.filter(tab => tab.tabId !== undefined && operation.tabIds.includes(tab.id));
      invariant(!(await anyClosed(moving)), "moveTabClosed");
      await moveTabs({
        windowId: source.windowId,
        contextId: destination.id,
        tabIds: operation.tabIds,
        includeDescendants: false,
        onlyListed: true,
        savesPlaceholder: !isElsewhere,
      });
      moved = true;
      const expectedSource = step.after.find(c => c.id === source.id);
      const leftover = expectedSource.tabs.length ? [] : await windowTree(source.windowId);
      // Tabs that the user opened there meanwhile stay.
      if (leftover.length === 1 && leftover[0].url === "about:blank") {
        const unlisted = await unlistedSavedTabs(source.id, step.before.find(c => c.id === source.id).tabs);
        const saved = contextById(await contexts(), source.id);
        if (!isElsewhere) await save(await contexts(), {...saved, tabs: [], savedAt: new Date().toISOString()});
        // Closing the blank tab closes the window, unless the user has just opened another tab there.
        await browser.tabs.remove(leftover[0].tabId);
        const isClosed = await closeBlankWindow(source.windowId);
        if (!isClosed || isElsewhere) {
          if (!isElsewhere) await save(await contexts(), saved);
          // `moveTabs` has taken out the moved tabs, except those that another window of the context has too.
          if ((await actionContext(source.id)).windowId !== null)
            await saveActionChange(source.id, {removed: leftover});
          else {
            const items = await contexts();
            const tabs = pruneTree(items[source.id].tabs, id => id !== leftover[0].id);
            await save(items, {...items[source.id], tabs, savedAt: new Date().toISOString()});
          }
        } else dropped(unlisted);
      }
    } finally {
      if (destinationPlaceholder !== undefined) {
        const live = (await openWindows()).find(w => w.contextId === destination.id);
        if (live) {
          const tabs = await browser.tabs.query({windowId: live.id});
          if (tabs.some(tab => tab.id === destinationPlaceholder)) await browser.tabs.remove(destinationPlaceholder);
          const remaining = (await openWindows()).find(w => w.contextId === destination.id);
          if (remaining) await saveActionContext(destination.id);
          else
            await save(await contexts(), {
              ...contextById(await contexts(), destination.id),
              tabs: [],
              savedAt: new Date().toISOString(),
            });
        }
      }
      for (const context of opened) {
        // A page can keep its window open, as when it asks before it is left. The move is made all the same.
        await parkAgain(context.id).catch(error => {
          if (!moved) throw error;
        });
      }
    }
  } else {
    const closing = source.tabs.filter(tab => operation.tabIds?.includes(tab.id));
    if (operation.type === "close") {
      await closeTabs({
        windowId: source.windowId,
        tabIds: operation.tabIds,
        includeDescendants: false,
        includeFoldedBranches: false,
      });
      const live = (await openWindows()).find(win => win.contextId === source.id);
      // The user can have opened a tab in the window meanwhile.
      const others = live ? (await windowTree(live.id)).filter(tab => !isBlankTab(tab)) : [];
      if (!step.after[0].tabs.length && !others.length) {
        dropped(await unlistedSavedTabs(source.id, step.before[0].tabs));
        const items = await contexts();
        await save(items, {...items[source.id], tabs: [], savedAt: new Date().toISOString()});
      } else if (!step.after[0].tabs.length) await saveActionChange(source.id, {removed: closing});
    } else if (operation.type === "note") {
      await tabNote({contextId: source.id, tabId: operation.tabId, note: operation.note}, true);
    } else {
      await reparentTab({windowId: source.windowId, tabId: operation.tabId}, () => ({parentId: operation.parentId}));
    }
    if (step.after[0].tabs.length) {
      const {type, tabId} = operation;
      const change =
        type === "close" ? {removed: closing} : {changed: {[tabId]: [type === "note" ? "note" : "parentId"]}};
      await saveActionChange(source.id, change);
    }
  }
  const reopened = Object.values(current).filter(context => context.opened);
  const opened = new Set(reopened.flatMap(({tabs}) => tabs.map(tab => tab.id)));
  for (const expected of step.after) {
    const actual = await actionContext(expected.id);
    for (const {id, url} of actual.tabs) if (opened.has(id)) landed.set(id, url);
    if (["move", "close"].includes(operation.type)) {
      const isDestination = expected.id === operation.destinationId;
      const present = new Set(actual.tabs.map(tab => tab.id));
      invariant(
        operation.tabIds.every(id => present.has(id) === isDestination),
        "resultDiffers",
        actual.name,
      );
      continue;
    }
    // Only what the step set. The user can have closed the tab or its new parent since.
    const {type, tabId, note, parentId} = operation;
    const tab = tabId ? actual.tabs.find(({id}) => id === tabId) : actual;
    const made =
      !tab ||
      (type === "note"
        ? (tab.note ?? "") === note
        : (tab.parentId ?? null) === parentId || (parentId !== null && !actual.tabs.some(({id}) => id === parentId)));
    invariant(made, "resultDiffers", actual.name);
  }
}

// Runs approved steps in order, stopping at the first failure or when `check` throws before a step. Each completed step is stored before the next starts,
// so a receipt never claims more than was done.
async function runActionSteps(record, steps, store, check = async () => {}) {
  record.state = "running";
  record.startedAt = new Date().toISOString();
  await store(record);
  const landed = new Map();
  try {
    for (const step of steps) {
      await checkActionAuthorization(record);
      await check(record);
      const count = field => tabs => {
        if (tabs) record[field] = (record[field] ?? 0) + tabs;
      };
      await applyActionStep(step, count("lostContainers"), count("droppedTabs"), landed);
      record.completed++;
      await store(record);
      const analyticsAction =
        step.operation.type === "note" && !step.operation.tabId
          ? "context.note.set"
          : TOOL_ANALYTICS_ACTIONS.get(step.operation.type);
      await recordAnalytics(analyticsAction);
    }
    record.state = "succeeded";
  } catch (error) {
    record.state = "failed";
    record.error = `${error.message} ${ERROR_MESSAGES.stepMayBePartial}`;
    if (error.code) Object.assign(record, {errorCode: error.code, errorParams: error.params});
  }
  record.finishedAt = new Date().toISOString();
  await store(record);
}

function actionReceipt(record) {
  const expired = ["pending", "approved"].includes(record.state) && record.expiresAt <= Date.now();
  const names = new Map((record.snapshots ?? []).map(context => [context.id, context.name]));
  return {
    id: record.id,
    state: expired ? "expired" : record.state,
    expiresAt: record.expiresAt,
    completed: record.completed,
    total: record.total ?? record.steps.length,
    operations:
      record.operations ??
      (record.steps ?? []).map(({operation, tabs}) => ({
        type: operation.type,
        context: names.get(operation.contextId) ?? operation.contextId,
        tabs: tabs.length,
        ...(operation.destinationId && {destination: names.get(operation.destinationId) ?? operation.destinationId}),
      })),
    ...(record.createdAt && {createdAt: record.createdAt}),
    ...(record.approvedAt && {approvedAt: record.approvedAt}),
    ...(record.approvalMode && {
      approvalMode: record.approvalMode,
      approvalWindowId: record.approvalWindowId,
      autoApproved: record.autoApproved,
    }),
    ...(record.approvalPolicyId && {approvalPolicyId: record.approvalPolicyId}),
    ...(record.approvalScope && {approvalScope: record.approvalScope}),
    ...(record.revokedAt && {revokedAt: record.revokedAt}),
    ...(record.startedAt && {startedAt: record.startedAt}),
    ...(record.finishedAt && {finishedAt: record.finishedAt}),
    ...(record.error && {error: record.error}),
    ...(record.state === "running" && {warning: ERROR_MESSAGES.executionStarted}),
  };
}

// What only the event log shows: the code of a stored failure, to translate it, as socket receipts keep only the
// English error, and the tabs that lost their container.
function actionLogDetails(record) {
  return {
    ...(record.errorCode && {errorCode: record.errorCode, errorParams: record.errorParams ?? []}),
    ...(record.lostContainers && {lostContainers: record.lostContainers}),
    ...(record.droppedTabs && {droppedTabs: record.droppedTabs}),
  };
}

async function actionResponse(record) {
  const receipt = actionReceipt(record);
  const grant = await actionWindow();
  if (
    activeActionWindow(grant) &&
    ((grant.scope === "all-clients" && record.approvalWindowId === grant.id) || grant.digest === record.digest)
  ) {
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
  invariant(
    record &&
      typeof request.id === "string" &&
      ACTION_ID.test(request.id) &&
      record.id === request.id &&
      typeof request.token === "string" &&
      REVIEW_DIGEST.test(request.token) &&
      (await tokenDigest(request.token)) === record.digest,
    "actionNotFound",
  );
  if (request.method === "action.status") return actionResponse(record);
  invariant(request.method === "action.execute", "unknownActionMethod");
  if (["running", "succeeded", "failed", "interrupted"].includes(record.state)) return actionResponse(record);
  invariant(record.state === "approved", "approveBeforeExecute");
  invariant(record.expiresAt > Date.now(), "approvalExpired");
  await checkActionAuthorization(record);
  await endIfStale(record);
  invariant(record.expiresAt > Date.now(), "approvalExpired");
  await runActionSteps(record, record.steps, storeAction);
  return actionResponse(record);
}
