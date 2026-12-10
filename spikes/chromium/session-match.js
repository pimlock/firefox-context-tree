"use strict";

// SPIKE for issue #5 (Chrome/Chromium port). Not loaded by the Firefox extension and not
// listed in extension/manifest.json. See docs/adr/0008-chromium-port-feasibility.md.
//
// Chromium has no sessions.getTabValue/setTabValue/getWindowValue/setWindowValue, so tab and
// window metadata cannot travel with the tab across a browser restart. The candidate design is
// a snapshot in storage.local that the background rewrites (debounced) whenever tab order,
// URLs or Tab node metadata change, and that it matches against the restored windows on start.
//
// matchRestoredSession is the pure matching step. It never touches browser APIs, so it can be
// tested alone and later moved into extension/ as a classic script (ADR 0003).
//
// Snapshot (what the Chromium background would persist):
//   {windows: [{key, contextId, tabs: [{url, pinned, node: {id, parentId, folded, label, note, ...}}]}]}
// Live (what tabs.query returns after restart, grouped by window, in index order):
//   [{windowId, tabs: [{tabId, url, pinned}]}]
//
// Rules:
// 1. Windows are paired one to one by how many tabs they share. A pair needs a score of at
//    least WINDOW_MATCH_THRESHOLD and at least one shared tab that is not a blank or new tab.
//    A tie that involves a still-free window on either side leaves both windows unmatched:
//    a missing context binding is recoverable, a wrong one is not.
// 2. Inside a paired window, tabs are paired in three passes, each over what is left:
//    a. longest common subsequence of exact URLs (keeps order, so duplicate URLs pair in order),
//    b. exact URLs regardless of order (tabs that were reordered after the last snapshot),
//    c. URLs without their #fragment, in order (in-page navigation the snapshot missed).
// 3. A paired tab gets its stored node. Its parent is the nearest ancestor that was also
//    paired, or null, so a lost tab never leaves a dangling parent.
// Unpaired live tabs get no node; the caller treats them like new tabs.

const WINDOW_MATCH_THRESHOLD = 0.5;
const WEAK_URLS = new Set(["", "about:blank", "about:newtab", "chrome://newtab/", "edge://newtab/"]);

function restoreUrl(tab) {
  // Chromium may report a lazily restored tab with an empty url and the target in pendingUrl.
  return typeof tab.url === "string" && tab.url ? tab.url : typeof tab.pendingUrl === "string" ? tab.pendingUrl : "";
}

function withoutFragment(url) {
  const hash = url.indexOf("#");
  return hash === -1 ? url : url.slice(0, hash);
}

// Pairs of [aIndex, bIndex] forming a longest common subsequence of a and b, ascending.
function commonSubsequence(a, b) {
  const columns = b.length + 1;
  const lengths = new Uint32Array((a.length + 1) * columns);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i * columns + j] = a[i] === b[j]
        ? lengths[(i + 1) * columns + j + 1] + 1
        : Math.max(lengths[(i + 1) * columns + j], lengths[i * columns + j + 1]);
    }
  }
  const pairs = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (lengths[(i + 1) * columns + j] >= lengths[i * columns + j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

// Pairs the tabs of one stored window with one live window. Returns [{stored, live, match}],
// where stored and live are indexes and match is "exact", "reordered" or "fragment".
function matchWindowTabs(storedTabs, liveTabs) {
  const storedUrls = storedTabs.map(tab => tab.url ?? "");
  const liveUrls = liveTabs.map(restoreUrl);
  const storedFree = storedUrls.map(() => true);
  const liveFree = liveUrls.map(() => true);
  const pairs = [];
  const take = (stored, live, match) => {
    storedFree[stored] = liveFree[live] = false;
    pairs.push({stored, live, match});
  };
  const free = (urls, open, key) => urls.flatMap((url, index) => open[index] ? [{index, key: key(url)}] : []);

  for (const [stored, live] of commonSubsequence(storedUrls, liveUrls)) take(stored, live, "exact");

  const waiting = new Map();
  for (const {index, key} of free(storedUrls, storedFree, url => url)) {
    if (!waiting.has(key)) waiting.set(key, []);
    waiting.get(key).push(index);
  }
  for (const {index, key} of free(liveUrls, liveFree, url => url)) {
    const stored = waiting.get(key)?.shift();
    if (stored !== undefined) take(stored, index, "reordered");
  }

  const storedRest = free(storedUrls, storedFree, withoutFragment);
  const liveRest = free(liveUrls, liveFree, withoutFragment);
  for (const [s, l] of commonSubsequence(storedRest.map(item => item.key), liveRest.map(item => item.key))) {
    if (!WEAK_URLS.has(storedRest[s].key)) take(storedRest[s].index, liveRest[l].index, "fragment");
  }
  return pairs.sort((a, b) => a.live - b.live);
}

function windowScore(storedTabs, liveTabs, pairs) {
  const evidence = pairs.filter(pair => pair.match !== "fragment" && !WEAK_URLS.has(storedTabs[pair.stored].url ?? ""));
  const exact = pairs.filter(pair => pair.match !== "fragment").length;
  return {evidence: evidence.length, score: exact / Math.max(storedTabs.length, liveTabs.length, 1)};
}

// The node to restore for a paired tab: its stored node with parentId moved to the nearest
// stored ancestor that was also paired.
function restoredNode(storedTabs, pairedIds, node) {
  const parents = new Map(storedTabs.map(tab => [tab.node?.id, tab.node?.parentId ?? null]));
  const seen = new Set([node.id]);
  let parentId = node.parentId ?? null;
  while (parentId && !pairedIds.has(parentId) && !seen.has(parentId)) {
    seen.add(parentId);
    parentId = parents.get(parentId) ?? null;
  }
  return {...node, parentId: parentId && pairedIds.has(parentId) && !seen.has(parentId) ? parentId : null};
}

// Upper bound of the score of a window pair: the size of the multiset intersection of exact URLs,
// counting only URLs that are not blank or new tab pages as evidence. Cheap, so pairs that
// cannot reach the threshold skip the quadratic tab matching.
function windowBound(storedTabs, liveTabs) {
  const counts = new Map();
  for (const tab of storedTabs) counts.set(tab.url ?? "", (counts.get(tab.url ?? "") ?? 0) + 1);
  let shared = 0;
  let evidence = 0;
  for (const tab of liveTabs) {
    const key = restoreUrl(tab);
    const left = counts.get(key);
    if (!left) continue;
    counts.set(key, left - 1);
    shared++;
    if (!WEAK_URLS.has(key)) evidence++;
  }
  return {evidence, score: shared / Math.max(storedTabs.length, liveTabs.length, 1)};
}

// Matches a stored session snapshot against the live windows after a browser restart.
// Returns {windows: [{windowId, key, contextId, score}], tabs: [{tabId, windowId, node, match}],
//          unmatchedSnapshots: [key], ambiguous: [{windowId, keys}]}.
function matchRestoredSession(snapshot, liveWindows) {
  const storedWindows = snapshot?.windows ?? [];
  const candidates = [];
  for (const stored of storedWindows) {
    for (const live of liveWindows) {
      const bound = windowBound(stored.tabs, live.tabs);
      if (!bound.evidence || bound.score < WINDOW_MATCH_THRESHOLD) continue;
      const pairs = matchWindowTabs(stored.tabs, live.tabs);
      const {evidence, score} = windowScore(stored.tabs, live.tabs, pairs);
      if (evidence > 0 && score >= WINDOW_MATCH_THRESHOLD) candidates.push({stored, live, pairs, score, evidence});
    }
  }
  candidates.sort((a, b) => b.score - a.score || b.evidence - a.evidence);

  const usedStored = new Set();
  const usedLive = new Set();
  const blocked = new Set();
  const ambiguous = [];
  const result = {windows: [], tabs: [], unmatchedSnapshots: [], ambiguous};
  for (const candidate of candidates) {
    const {stored, live} = candidate;
    if (usedStored.has(stored) || usedLive.has(live) || blocked.has(stored) || blocked.has(live)) continue;
    const rivals = candidates.filter(other => other !== candidate &&
      other.score === candidate.score && other.evidence === candidate.evidence &&
      (other.stored === stored || other.live === live) &&
      !usedStored.has(other.stored) && !usedLive.has(other.live));
    if (rivals.length) {
      for (const item of [candidate, ...rivals]) {
        blocked.add(item.stored);
        blocked.add(item.live);
      }
      ambiguous.push({windowIds: [...new Set([candidate, ...rivals].map(item => item.live.windowId))],
        keys: [...new Set([candidate, ...rivals].map(item => item.stored.key))]});
      continue;
    }
    usedStored.add(stored);
    usedLive.add(live);
    result.windows.push({windowId: live.windowId, key: stored.key, contextId: stored.contextId ?? null, score: candidate.score});
    const pairedIds = new Set(candidate.pairs.map(pair => stored.tabs[pair.stored].node?.id).filter(Boolean));
    for (const pair of candidate.pairs) {
      const node = stored.tabs[pair.stored].node;
      if (!node?.id) continue;
      result.tabs.push({
        tabId: live.tabs[pair.live].tabId, windowId: live.windowId,
        node: restoredNode(stored.tabs, pairedIds, node), match: pair.match,
      });
    }
  }
  result.unmatchedSnapshots = storedWindows.filter(stored => !usedStored.has(stored)).map(stored => stored.key);
  return result;
}
