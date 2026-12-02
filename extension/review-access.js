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
  invariant(typeof digest === "string" && REVIEW_DIGEST.test(digest), "Invalid pairing request.");
  const access = await reviewAccess();
  const pending = activePairing(access);
  invariant(!pending || pending.digest === digest,
    "A pairing request is already waiting. Cancel it in Firefox settings before starting again.");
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
      grant: access.grant && {contextIds: access.grant.contextIds, allContexts: access.grant.allContexts === true,
        includeTags: access.grant.includeTags === true, includeNotes: access.grant.includeNotes === true},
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
  invariant(approve || message.reviewSettings === "update", "Unknown review access action.");
  invariant(approve ? pending && pending.digest === message.digest : access.grant && !pending,
    "Review access changed. Refresh the settings and try again.");
  const items = await contexts();
  const contextIds = message.contextIds ?? [];
  invariant(message.allContexts === undefined || typeof message.allContexts === "boolean", "Invalid context scope.");
  invariant(message.includeNotes === undefined || typeof message.includeNotes === "boolean", "Invalid note permission.");
  invariant(Array.isArray(contextIds) && (message.allContexts === true || contextIds.length) &&
    contextIds.every(id => typeof id === "string" && Object.hasOwn(items, id)),
  "Choose at least one saved context.");
  await setReviewAccess({
    grant: {
      digest: approve ? pending.digest : access.grant.digest,
      contextIds: [...new Set(contextIds)],
      allContexts: message.allContexts === true,
      includeTags: message.includeTags === true,
      includeNotes: message.includeNotes === true,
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
  const parsed = new URL(url);
  if (parsed.username || parsed.password) return null;
  parsed.search = "";
  parsed.hash = "";
  return parsed.href;
}

// Firefox titles untitled or loading pages with their URL, so a title can repeat the stripped query or fragment.
function reviewTitle(title, url, link) {
  const parsed = new URL(url);
  const hidden = [parsed.search, parsed.hash].filter(part => part.length > 1).flatMap(part => {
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
    ? link : title;
}

function issueTags(note) {
  const matches = note.matchAll(/^\s*work#([1-9]\d{0,8})[ \t]*$/gim);
  return [...new Set([...matches].map(match => Number(match[1])))];
}

async function approvedGrant(token) {
  const {grant} = await reviewAccess();
  invariant(grant && typeof token === "string" && REVIEW_DIGEST.test(token) &&
    await tokenDigest(token) === grant.digest,
  "Read-only access is not approved. Pair and approve a client in Firefox settings.");
  return grant;
}

async function reviewTabs(token) {
  const grant = await approvedGrant(token);
  const allowed = new Set(grant.contextIds ?? []);
  const includeNotes = grant.includeNotes === true;
  const includeTags = grant.includeTags === true;
  const items = await contexts();
  const windows = (await openWindows()).filter(window => window.contextId &&
    (grant.allContexts === true || allowed.has(window.contextId)));
  const result = [];
  for (const window of windows) {
    const context = items[window.contextId];
    if (!context) continue;
    let tree;
    try {
      tree = await windowTree(window.id, false, false);
      if (await browser.sessions.getWindowValue(window.id, WINDOW_KEY) !== context.id) continue;
    } catch (error) {
      if (!(await browser.windows.get(window.id).catch(() => null))) continue;
      throw error;
    }
    const links = new Map(tree.map(tab => [tab.id, reviewUrl(tab.url)]));
    const tabs = pruneTree(tree, id => !!links.get(id)).map(({id, parentId, title, url, note}) => ({
      id, parentId, title: reviewTitle(title, url, links.get(id)), url: links.get(id), ...(includeNotes ? {note} : {}),
      ...(includeTags || includeNotes ? {workIssues: issueTags(note)} : {}),
    }));
    result.push({id: context.id, name: context.name, tabs});
  }
  invariant(new TextEncoder().encode(JSON.stringify({ok: true, result})).length <= 900000,
    "The read-only result is too large. Select fewer contexts or turn off note access.");
  return result;
}

// Brings a tab that review.tabs would return to the front. It changes only which tab is active.
async function reviewFocus(token, contextId, tabId) {
  const grant = await approvedGrant(token);
  invariant(typeof contextId === "string" && typeof tabId === "string", "Invalid focus request.");
  invariant(grant.allContexts === true || (grant.contextIds ?? []).includes(contextId),
    "This context is not approved for read-only access.");
  const window = (await openWindows()).find(item => item.contextId === contextId);
  invariant(window, "This context is not open.");
  const node = (await windowTree(window.id, false, false)).find(tab => tab.id === tabId);
  invariant(node && reviewUrl(node.url), "This tab is no longer open.");
  await browser.tabs.update(node.tabId, {active: true});
  await browser.windows.update(window.id, {focused: true});
  return {};
}

function reviewResult(callback) {
  return serialize(async () => {
    try {
      return {ok: true, result: await callback()};
    } catch (error) {
      return {ok: false, error: error.message};
    }
  });
}

function reviewRequest(request) {
  return reviewResult(() => {
    invariant(request?.v === REVIEW_BRIDGE_PROTOCOL, "This socket requires the paired review protocol.");
    if (request.method === "review.pair") return requestReviewPairing(request.digest);
    if (request.method === "review.tabs") return reviewTabs(request.token);
    if (request.method === "review.focus") return reviewFocus(request.token, request.contextId, request.tabId);
    if (["action.prepare", "action.status", "action.execute"].includes(request.method)) return actionRequest(request);
    throw new Error("This socket accepts paired read-only requests and supported action requests only.");
  });
}
