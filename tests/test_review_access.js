"use strict";

// Read-only review access (review-access.js) through the local socket protocol.

const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {test} = require("node:test");
const {createClock, createFirefox, loadBackground, tab} = require("./helpers/firefox");

const token = "c".repeat(64);
const digest = createHash("sha256").update(token).digest("hex");
const otherDigest = "d".repeat(64);

function setup({tabs, grant} = {}) {
  const firefox = createFirefox({clock: createClock(Date.UTC(2026, 4, 1)),
    contexts: {work: {id: "work", name: "Work", tabs: tabs ?? [tab("w", null, {active: true})]}},
    live: ["work"], storage: grant ? {"reviewAccess.v1": {grant: {digest, contextIds: ["work"], ...grant}}} : {}});
  const h = {firefox, ...loadBackground(firefox)};
  h.settings = async message => {
    h.sandbox.message = message;
    return JSON.parse(JSON.stringify(await h.run("reviewResult(() => reviewSettings(message))")));
  };
  return h;
}

test("pairing shows a comparison code, survives retries and expires after ten minutes", async () => {
  const h = setup();
  const code = `${digest.slice(0, 4)}-${digest.slice(4, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}`;
  assert.deepEqual((await h.socket("review.pair", {digest})).result, {code});
  assert.deepEqual((await h.socket("review.pair", {digest})).result, {code}, "the same client can retry");
  assert.match((await h.socket("review.pair", {digest: otherDigest})).error, /already waiting/);
  const status = (await h.settings({reviewSettings: "status"})).result;
  assert.equal(status.pending.code, code);
  assert.deepEqual(status.contexts, [{id: "work", name: "Work"}]);
  h.firefox.clock.advance(10 * 60 * 1000);
  assert.equal((await h.settings({reviewSettings: "status"})).result.pending, null);
  assert.equal((await h.settings({reviewSettings: "approve", digest, contextIds: ["work"]})).ok, false);
  assert.equal((await h.socket("review.pair", {digest: otherDigest})).ok, true, "an expired request can be replaced");
});

test("only the pending digest can be approved and only for saved contexts", async () => {
  const h = setup();
  for (const bad of ["", "C".repeat(64), "c".repeat(63), 42]) {
    assert.equal((await h.socket("review.pair", {digest: bad})).ok, false, String(bad));
  }
  await h.socket("review.pair", {digest});
  assert.equal((await h.settings({reviewSettings: "approve", digest: otherDigest, contextIds: ["work"]})).ok, false);
  assert.match((await h.settings({reviewSettings: "approve", digest, contextIds: ["nope"]})).error, /at least one saved context/);
  assert.match((await h.settings({reviewSettings: "approve", digest, contextIds: ["work"], allContexts: "yes"})).error,
    /Invalid context scope/);
  assert.equal((await h.settings({reviewSettings: "approve", digest, contextIds: ["work", "work"]})).ok, true);
  assert.deepEqual(h.firefox.storage["reviewAccess.v1"], {grant: {digest, contextIds: ["work"], allContexts: false,
    includeTags: false, includeNotes: false}});
  assert.equal((await h.socket("review.tabs", {token})).ok, true);
  assert.equal((await h.socket("review.tabs", {token: "e".repeat(64)})).ok, false);
});

test("cancelling a pairing keeps an existing grant and revoking removes it", async () => {
  const h = setup({grant: {}});
  await h.socket("review.pair", {digest: otherDigest});
  assert.match((await h.settings({reviewSettings: "update", contextIds: ["work"]})).error, /Review access changed/);
  await h.settings({reviewSettings: "cancel"});
  assert.equal(h.firefox.storage["reviewAccess.v1"].pending, undefined);
  assert.equal((await h.socket("review.tabs", {token})).ok, true);
  await h.settings({reviewSettings: "revoke"});
  assert.match((await h.socket("review.tabs", {token})).error, /not approved/);
  assert.match((await h.settings({reviewSettings: "grant-everything"})).error, /Unknown review access action/);
});

test("review output strips credentials, queries and fragments and skips non-web pages", async () => {
  const h = setup({grant: {}, tabs: [
    tab("root", null, {active: true, url: "https://user:pw@example.com/secret"}),
    tab("page", "root", {url: "https://example.com/path?q=private#frag"}),
    tab("ext", "page", {url: "moz-extension://abc/page.html"}),
    tab("leaf", "ext", {url: "http://example.org/leaf"}),
  ]});
  const [context] = (await h.socket("review.tabs", {token})).result;
  assert.deepEqual(context.tabs.map(t => [t.id, t.parentId, t.url]), [
    ["page", null, "https://example.com/path"],
    ["leaf", "page", "http://example.org/leaf"],
  ]);
  assert.equal("note" in context.tabs[0], false);
  assert.equal("workIssues" in context.tabs[0], false);
});

test("tag-only grants expose issue numbers parsed from whole note lines, never note text", async () => {
  const note = "work#12\n  WORK#7 \nsee work#99 inline\nwork#0\nwork#12";
  const h = setup({grant: {includeTags: true}, tabs: [tab("w", null, {active: true, note})]});
  const [{tabs: [item]}] = (await h.socket("review.tabs", {token})).result;
  assert.deepEqual(item.workIssues, [12, 7]);
  assert.equal(item.note, undefined);
});

test("the socket rejects internal API methods and other protocol versions", async () => {
  const h = setup({grant: {}});
  for (const method of ["context.list", "tab.close", "review.approve"]) {
    assert.match((await h.socket(method, {token})).error, /accepts paired read-only requests/);
  }
  const reply = JSON.parse(JSON.stringify(await h.call("reviewRequest", {v: 1, method: "review.tabs", token})));
  assert.match(reply.error, /requires the paired review protocol/);
});

test("review.focus activates an included web tab and nothing outside the grant", async () => {
  const h = setup({grant: {}, tabs: [
    tab("w", null, {active: true}),
    tab("other", null, {url: "https://example.com/other"}),
    tab("ext", null, {url: "moz-extension://abc/page.html"}),
  ]});
  const focus = fields => h.socket("review.focus", {token, contextId: "work", ...fields});
  assert.equal((await focus({tabId: "other"})).ok, true);
  const tabs = await h.firefox.browser.tabs.query({active: true});
  assert.equal(tabs[0].url, "https://example.com/other");
  assert.match((await focus({tabId: "ext"})).error, /no longer open/, "non-web tabs are not visible to read-only clients");
  assert.match((await focus({tabId: "missing"})).error, /no longer open/);
  assert.match((await h.socket("review.focus", {token, contextId: "home", tabId: "w"})).error, /not approved/);
  assert.match((await h.socket("review.focus", {token: "e".repeat(64), contextId: "work", tabId: "w"})).error,
    /not approved/);
});
