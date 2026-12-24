"use strict";

const REVIEW_BRIDGE_PROTOCOL = 2;
const REVIEW_ACCESS_KEY = "reviewAccess.v1";
const REVIEW_PAIR_MS = 10 * 60 * 1000;
const REVIEW_DIGEST = /^[0-9a-f]{64}$/;

async function reviewAccess() {
  return (await browser.storage.local.get(REVIEW_ACCESS_KEY))[REVIEW_ACCESS_KEY] ?? {};
}

function activePairing(access) {
  return access.pending?.expiresAt > Date.now() ? access.pending : null;
}

function pairingCode(digest) {
  return digest.slice(0, 16).match(/.{4}/g).join("-");
}

async function setReviewAccess(access) {
  await browser.storage.local.set({[REVIEW_ACCESS_KEY]: access});
}

async function requestReviewPairing(digest) {
  invariant(typeof digest === "string" && REVIEW_DIGEST.test(digest), "invalidPairing");
  const access = await reviewAccess();
  const pending = activePairing(access);
  invariant(!pending || pending.digest === digest, "pairingWaiting");
  if (!pending) {
    await setReviewAccess({...access, pending: {digest, expiresAt: Date.now() + REVIEW_PAIR_MS}});
  }
  return {code: pairingCode(digest)};
}

async function reviewSettings(message) {
  const access = await reviewAccess();
  const pending = activePairing(access);
  if (message.reviewSettings === "status") {
    const items = await contexts();
    return {
      pending: pending && {code: pairingCode(pending.digest), digest: pending.digest, expiresAt: pending.expiresAt},
      grant: access.grant && {
        contextIds: access.grant.contextIds,
        allContexts: access.grant.allContexts === true,
        includeTags: access.grant.includeTags === true,
        includeNotes: access.grant.includeNotes === true,
        includeSaved: access.grant.includeSaved === true,
      },
      contexts: Object.values(items).map(({id, name}) => ({id, name})),
    };
  }

  if (message.reviewSettings === "revoke") {
    await browser.storage.local.remove(REVIEW_ACCESS_KEY);
    return {};
  }
  if (message.reviewSettings === "cancel") {
    await setReviewAccess(access.grant ? {grant: access.grant} : {});
    return {};
  }

  const approve = message.reviewSettings === "approve";
  invariant(approve || message.reviewSettings === "update", "unknownReviewAction");
  invariant(approve ? pending && pending.digest === message.digest : access.grant && !pending, "reviewChanged");
  if (approve) invariant(await DataConsent.allowed(), "dataNotAllowed");
  const items = await contexts();
  const contextIds = message.contextIds ?? [];
  invariant(message.allContexts === undefined || typeof message.allContexts === "boolean", "invalidContextScope");
  invariant(message.includeNotes === undefined || typeof message.includeNotes === "boolean", "invalidNotePermission");
  invariant(message.includeSaved === undefined || typeof message.includeSaved === "boolean", "invalidSavedPermission");
  invariant(
    Array.isArray(contextIds) &&
      (message.allContexts === true || contextIds.length) &&
      contextIds.every(id => typeof id === "string" && Object.hasOwn(items, id)),
    "chooseContext",
  );
  await setReviewAccess({
    grant: {
      digest: approve ? pending.digest : access.grant.digest,
      contextIds: [...new Set(contextIds)],
      allContexts: message.allContexts === true,
      includeTags: message.includeTags === true,
      includeNotes: message.includeNotes === true,
      includeSaved: message.includeSaved === true,
    },
  });
  return {};
}

async function tokenDigest(token) {
  const encoded = new TextEncoder().encode(token);
  const hash = await crypto.subtle.digest("SHA-256", encoded);
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function reviewUrl(url) {
  if (!/^https?:\/\//i.test(url ?? "")) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null; // An imported context can hold an address that no open tab could have.
  }
  if (parsed.username || parsed.password) return null;
  parsed.search = "";
  parsed.hash = "";
  return parsed.href;
}

// Firefox titles untitled or loading pages with their URL, so a title can repeat the stripped query or fragment.
function reviewTitle(title, url, link) {
  const parsed = new URL(url);
  const hidden = [parsed.search, parsed.hash]
    .filter(part => part.length > 1)
    .flatMap(part => {
      try {
        return [part, decodeURI(part)];
      } catch {
        return [part];
      }
    });
  if (!hidden.length) return title;
  const text = String(title ?? "");
  const bare = link.replace(/^https?:\/\//i, "");
  const prefix = text.replace(/^https?:\/\//i, "");
  return hidden.some(part => text.includes(part)) || prefix.startsWith(bare + "?") || prefix.startsWith(bare + "#")
    ? link
    : title;
}

function issueTags(note) {
  const matches = note.matchAll(/^\s*work#([1-9]\d{0,8})[ \t]*$/gim);
  return [...new Set([...matches].map(match => Number(match[1])))];
}

async function approvedGrant(token) {
  const {grant} = await reviewAccess();
  invariant(
    grant && typeof token === "string" && REVIEW_DIGEST.test(token) && (await tokenDigest(token)) === grant.digest,
    "reviewNotApproved",
  );
  return grant;
}

// Every context leaves through here, so open and parked ones share the same URL, title, and note rules.
function reviewContext(grant, {id, name}, state, tree) {
  const includeNotes = grant.includeNotes === true;
  const includeTags = grant.includeTags === true;
  const links = new Map(tree.map(tab => [tab.id, reviewUrl(tab.url)]));
  const tabs = pruneTree(tree, tabId => !!links.get(tabId)).map(({id, parentId, title, url, note}) => ({
    id,
    parentId,
    title: reviewTitle(title, url, links.get(id)),
    url: links.get(id),
    ...(includeNotes ? {note} : {}),
    ...(includeTags || includeNotes ? {workIssues: issueTags(note)} : {}),
  }));
  return {id, name, state, tabs};
}

async function reviewTabs(token) {
  const grant = await approvedGrant(token);
  const allowed = new Set(grant.contextIds ?? []);
  const approved = id => grant.allContexts === true || allowed.has(id);
  const items = await contexts();
  const windows = (await openWindows()).filter(window => window.contextId && approved(window.contextId));
  const result = [];
  for (const window of windows) {
    const context = items[window.contextId];
    if (!context) continue;
    let tree;
    try {
      tree = await windowTree(window.id, false, false);
      if ((await browser.sessions.getWindowValue(window.id, WINDOW_KEY)) !== context.id) continue;
    } catch (error) {
      if (!(await browser.windows.get(window.id).catch(() => null))) continue;
      throw error;
    }
    result.push(reviewContext(grant, context, "open", tree));
  }
  if (grant.includeSaved === true) {
    const open = new Set(windows.map(window => window.contextId));
    for (const context of Object.values(items)) {
      if (open.has(context.id) || !approved(context.id)) continue;
      // Imported tabs can lack a note or carry their label separately from the title.
      const tree = context.tabs.map(tab => ({...tab, title: tab.label || tab.title || tab.url, note: tab.note ?? ""}));
      result.push(reviewContext(grant, context, "parked", tree));
    }
  }
  invariant(new TextEncoder().encode(JSON.stringify({ok: true, result})).length <= 900000, "reviewTooLarge");
  return result;
}

// Brings a tab that review.tabs would return to the front. It changes only which tab is active.
async function reviewFocus(token, contextId, tabId) {
  const grant = await approvedGrant(token);
  invariant(typeof contextId === "string" && typeof tabId === "string", "reviewFocusInvalid");
  invariant(grant.allContexts === true || (grant.contextIds ?? []).includes(contextId), "reviewContextNotApproved");
  const window = (await openWindows()).find(item => item.contextId === contextId);
  invariant(window, "reviewContextNotOpen");
  const node = (await windowTree(window.id, false, false)).find(tab => tab.id === tabId);
  invariant(node && reviewUrl(node.url), "reviewTabNotOpen");
  await browser.tabs.update(node.tabId, {active: true});
  await browser.windows.update(window.id, {focused: true});
  return {};
}

function reviewResult(callback) {
  return serialize(async () => {
    try {
      return {ok: true, result: await callback()};
    } catch (error) {
      return errorReply(error);
    }
  });
}

// Socket replies keep the English-only protocol: {ok, result} or {ok, error}.
async function reviewRequest(request) {
  const {code, params, ...reply} = await reviewResult(() => {
    invariant(request?.v === REVIEW_BRIDGE_PROTOCOL, "reviewProtocol");
    if (request.method === "review.pair") return requestReviewPairing(request.digest);
    return withDataConsent(() => {
      if (request.method === "review.tabs") return reviewTabs(request.token);
      if (request.method === "review.focus") return reviewFocus(request.token, request.contextId, request.tabId);
      if (["action.prepare", "action.status", "action.execute"].includes(request.method)) return actionRequest(request);
      throw contextTreeError("socketMethod");
    });
  });
  return reply;
}
