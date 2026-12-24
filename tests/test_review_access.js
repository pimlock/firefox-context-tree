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
  const firefox = createFirefox({
    clock: createClock(Date.UTC(2026, 4, 1)),
    contexts: {work: {id: "work", name: "Work", tabs: tabs ?? [tab("w", null, {active: true})]}},
    live: ["work"],
    storage: {
      "bridge.v1": {enabled: false},
      ...(grant && {"reviewAccess.v1": {grant: {digest, contextIds: ["work"], ...grant}}}),
    },
  });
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
  assert.match(
    (await h.settings({reviewSettings: "approve", digest, contextIds: ["nope"]})).error,
    /at least one context/,
  );
  assert.match(
    (await h.settings({reviewSettings: "approve", digest, contextIds: ["work"], allContexts: "yes"})).error,
    /Invalid context scope/,
  );
  assert.equal((await h.settings({reviewSettings: "approve", digest, contextIds: ["work", "work"]})).ok, true);
  assert.deepEqual(h.firefox.storage["reviewAccess.v1"], {
    grant: {
      digest,
      contextIds: ["work"],
      allContexts: false,
      includeTags: false,
      includeNotes: false,
      includeSaved: false,
    },
  });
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
  const h = setup({
    grant: {},
    tabs: [
      tab("root", null, {active: true, url: "https://user:pw@example.com/secret"}),
      tab("page", "root", {url: "https://example.com/path?q=private#frag"}),
      tab("ext", "page", {url: "moz-extension://abc/page.html"}),
      tab("leaf", "ext", {url: "http://example.org/leaf"}),
    ],
  });
  const [context] = (await h.socket("review.tabs", {token})).result;
  assert.deepEqual(
    context.tabs.map(t => [t.id, t.parentId, t.url]),
    [
      ["page", null, "https://example.com/path"],
      ["leaf", "page", "http://example.org/leaf"],
    ],
  );
  assert.equal("note" in context.tabs[0], false);
  assert.equal("workIssues" in context.tabs[0], false);
});

test("tag-only grants expose issue numbers parsed from whole note lines, never note text", async () => {
  const note = "work#12\n  WORK#7 \nsee work#99 inline\nwork#0\nwork#12";
  const h = setup({grant: {includeTags: true}, tabs: [tab("w", null, {active: true, note})]});
  const [
    {
      tabs: [item],
    },
  ] = (await h.socket("review.tabs", {token})).result;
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
  const h = setup({
    grant: {},
    tabs: [
      tab("w", null, {active: true}),
      tab("other", null, {url: "https://example.com/other"}),
      tab("ext", null, {url: "moz-extension://abc/page.html"}),
    ],
  });
  const focus = fields => h.socket("review.focus", {token, contextId: "work", ...fields});
  assert.equal((await focus({tabId: "other"})).ok, true);
  const tabs = await h.firefox.browser.tabs.query({active: true});
  assert.equal(tabs[0].url, "https://example.com/other");
  assert.match(
    (await focus({tabId: "ext"})).error,
    /no longer open/,
    "non-web tabs are not visible to read-only clients",
  );
  assert.match((await focus({tabId: "missing"})).error, /no longer open/);
  assert.match((await h.socket("review.focus", {token, contextId: "home", tabId: "w"})).error, /not approved/);
  assert.match(
    (await h.socket("review.focus", {token: "e".repeat(64), contextId: "work", tabId: "w"})).error,
    /not approved/,
  );
});

// "open" has a window; "prs" and "secret" are parked.
function setupSaved(grant, prTabs) {
  const firefox = createFirefox({
    clock: createClock(Date.UTC(2026, 4, 1)),
    contexts: {
      open: {id: "open", name: "Open work", tabs: [tab("o", null, {active: true})]},
      prs: {
        id: "prs",
        name: "PR reviews",
        savedAt: "2026-04-01T00:00:00.000Z",
        tabs: prTabs ?? [
          tab("list", null, {active: true, url: "https://github.example/acme/app/pulls?q=is%3Apr"}),
          tab("pr-1", "list", {url: "https://github.example/acme/app/pull/1#discussion", note: "work#1\nmerged"}),
          tab("pr-2", "pr-1", {url: "https://github.example/acme/app/pull/2"}),
        ],
      },
      secret: {id: "secret", name: "Secret", tabs: [tab("s", null, {url: "https://secret.example/"})]},
    },
    live: ["open"],
    storage: {"bridge.v1": {enabled: false}, "reviewAccess.v1": {grant: {digest, ...grant}}},
  });
  const h = {firefox, ...loadBackground(firefox)};
  h.settings = async message => {
    h.sandbox.message = message;
    return JSON.parse(JSON.stringify(await h.run("reviewResult(() => reviewSettings(message))")));
  };
  h.approve = async id => {
    h.sandbox.message = {actionSettings: "approve", id};
    return JSON.parse(JSON.stringify(await h.run("reviewResult(() => actionSettings(message))")));
  };
  h.review = async () => {
    const reply = await h.socket("review.tabs", {token});
    assert.equal(reply.ok, true, reply.error);
    return reply.result;
  };
  return h;
}

test("a client finds closed PRs in a parked context and closes only those, leaving it parked", async () => {
  const h = setupSaved({contextIds: ["prs"], includeSaved: true});
  const windowsBefore = [...h.firefox.windows.keys()];
  const storedBefore = structuredClone(h.firefox.storage);
  const [context, ...others] = await h.review();
  assert.deepEqual(others, []);
  assert.deepEqual(context, {
    id: "prs",
    name: "PR reviews",
    state: "parked",
    tabs: [
      {id: "list", parentId: null, title: "list", url: "https://github.example/acme/app/pulls"},
      {id: "pr-1", parentId: "list", title: "pr-1", url: "https://github.example/acme/app/pull/1"},
      {id: "pr-2", parentId: "pr-1", title: "pr-2", url: "https://github.example/acme/app/pull/2"},
    ],
  });
  assert.deepEqual(structuredClone(h.firefox.storage), storedBefore, "reading changes nothing");

  const closed = context.tabs.filter(item => item.url.endsWith("/pull/1")).map(item => item.id);
  const operations = [{type: "close", context: context.id, tabIds: closed}];
  const proposal = (await h.socket("action.prepare", {digest, operations})).result;
  assert.equal(proposal.state, "pending");
  assert.match((await h.socket("action.execute", {id: proposal.id, token})).error, /approve/i);
  assert.equal((await h.approve(proposal.id)).ok, true);
  const receipt = (await h.socket("action.execute", {id: proposal.id, token})).result;
  assert.equal(receipt.state, "succeeded", receipt.error);

  const [after] = await h.review();
  assert.equal(after.state, "parked");
  assert.deepEqual(
    after.tabs.map(item => [item.id, item.parentId]),
    [
      ["list", null],
      ["pr-2", "list"],
    ],
  );
  assert.deepEqual([...h.firefox.windows.keys()], windowsBefore, "no window was opened or closed");
});

test("a batch against a parked context is refused once its saved tabs change", async () => {
  const h = setupSaved({contextIds: ["prs"], includeSaved: true});
  const operations = [{type: "close", context: "prs", tabIds: ["pr-1"]}];
  const {id} = (await h.socket("action.prepare", {digest, operations})).result;
  assert.equal((await h.approve(id)).ok, true);
  h.firefox.storage["contexts.v1"].prs.tabs[2].url = "https://github.example/acme/app/pull/3";
  assert.match((await h.socket("action.execute", {id, token})).error, /changed/);
  assert.equal(h.firefox.storage["contexts.v1"].prs.tabs.length, 3);
});

test("grants without the saved-context opt-in never expose parked contexts", async () => {
  const grants = {
    "stored before the option existed": {
      contextIds: ["open", "prs"],
      allContexts: true,
      includeTags: true,
      includeNotes: true,
    },
    "opted out": {contextIds: ["open", "prs"], allContexts: true, includeNotes: true, includeSaved: false},
    "selected contexts only": {contextIds: ["open", "prs"]},
    "not a boolean": {contextIds: ["open", "prs"], allContexts: true, includeSaved: "true"},
  };
  for (const [name, grant] of Object.entries(grants)) {
    const h = setupSaved(grant);
    const result = await h.review();
    assert.deepEqual(
      result.map(({id, state}) => [id, state]),
      [["open", "open"]],
      name,
    );
    assert.doesNotMatch(JSON.stringify(result), /PR reviews|github\.example|secret/i, name);
  }
  const h = setupSaved({contextIds: ["open", "prs"], allContexts: true});
  await h.socket("review.tabs", {token, includeSaved: true});
  assert.deepEqual(
    (await h.review()).map(({id}) => id),
    ["open"],
    "a request cannot widen the grant",
  );
  assert.equal((await h.settings({reviewSettings: "status"})).result.grant.includeSaved, false);
});

test("the opt-in follows context selection, and saving without it withdraws it", async () => {
  const h = setupSaved({contextIds: ["prs"]});
  assert.deepEqual(await h.review(), []);
  const update = fields => h.settings({reviewSettings: "update", contextIds: ["prs"], ...fields});
  assert.match((await update({includeSaved: "yes"})).error, /Invalid saved context permission/);
  assert.deepEqual(await h.review(), [], "a rejected update leaves the grant as it was");

  assert.equal((await update({includeSaved: true})).ok, true);
  assert.equal((await h.settings({reviewSettings: "status"})).result.grant.includeSaved, true);
  assert.deepEqual(
    (await h.review()).map(({id}) => id),
    ["prs"],
    "unselected parked contexts stay hidden",
  );
  await update({includeSaved: true, allContexts: true});
  assert.deepEqual(
    (await h.review()).map(({id, state}) => [id, state]),
    [
      ["open", "open"],
      ["prs", "parked"],
      ["secret", "parked"],
    ],
    "an open context is listed once, from its window",
  );
  await update({allContexts: true});
  assert.deepEqual(
    (await h.review()).map(({id}) => id),
    ["open"],
  );

  await h.settings({reviewSettings: "revoke"});
  assert.match((await h.socket("review.tabs", {token})).error, /not approved/);
});

test("parked tabs follow the note and work-tag permissions", async () => {
  const read = async grant =>
    (await setupSaved({contextIds: ["prs"], includeSaved: true, ...grant}).review())[0].tabs[1];
  const plain = await read({});
  assert.equal("note" in plain || "workIssues" in plain, false);
  const tagged = await read({includeTags: true});
  assert.deepEqual(tagged.workIssues, [1]);
  assert.equal("note" in tagged, false);
  const full = await read({includeNotes: true});
  assert.equal(full.note, "work#1\nmerged");
  assert.deepEqual(full.workIssues, [1]);
});

test("parked tabs get the same URL, title, and web-only rules as open tabs", async () => {
  const tabs = [
    tab("creds", null, {active: true, url: "https://user:pw@example.com/secret"}),
    tab("page", "creds", {url: "https://example.com/path?q=private#frag", title: "example.com/path?q=private#frag"}),
    tab("local", "page", {url: "file:///home/me/private.txt"}),
    tab("about", "page", {url: "about:preferences"}),
    tab("leaf", "local", {url: "http://example.org/leaf"}),
  ];
  const [parked] = await setupSaved({contextIds: ["prs"], includeSaved: true}, tabs).review();
  const [open] = (await setup({grant: {}, tabs}).socket("review.tabs", {token})).result;
  assert.deepEqual(parked.tabs, open.tabs);
  assert.deepEqual(
    parked.tabs.map(({id, parentId, title, url}) => [id, parentId, title, url]),
    [
      ["page", null, "https://example.com/path", "https://example.com/path"],
      ["leaf", "page", "leaf", "http://example.org/leaf"],
    ],
  );
});

test("imported tabs without notes or with unusable addresses do not break the review", async () => {
  const h = setupSaved({contextIds: ["prs"], includeSaved: true, includeNotes: true});
  const row = (id, fields) => ({
    id,
    parentId: null,
    title: "",
    url: "https://example.com/",
    active: false,
    pinned: false,
    folded: false,
    containerId: null,
    ...fields,
  });
  const imported = await h.request("context.import", {
    name: "Imported",
    tabs: [
      row("untitled", {active: true, url: "https://example.com/doc?token=hidden"}),
      row("labelled", {title: "Page title", label: "My label"}),
      row("broken", {url: "https://"}),
    ],
  });
  await h.settings({
    reviewSettings: "update",
    contextIds: [imported.result.id],
    includeSaved: true,
    includeNotes: true,
  });
  const [context] = await h.review();
  assert.deepEqual(
    context.tabs.map(({title, url, note, workIssues}) => [title, url, note, workIssues]),
    [
      ["https://example.com/doc", "https://example.com/doc", "", []],
      ["My label", "https://example.com/", "", []],
    ],
  );
});

test("review.focus does not open a parked context", async () => {
  const h = setupSaved({contextIds: ["prs"], includeSaved: true});
  const windows = h.firefox.windows.size;
  assert.match((await h.socket("review.focus", {token, contextId: "prs", tabId: "pr-1"})).error, /not open/);
  assert.equal(h.firefox.windows.size, windows);
});
