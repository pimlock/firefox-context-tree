"use strict";

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {loadScript} = require("./helpers/firefox");

const {sandbox} = loadScript("note-links.js", {URL});
const urls = note => structuredClone(sandbox.noteUrls(note));

test("only http and https addresses in a note are links", () => {
  assert.deepEqual(urls("http://a.test/ and HTTPS://b.test/x?y=1#z"), ["http://a.test/", "https://b.test/x?y=1#z"]);
  assert.deepEqual(urls("javascript:alert(1) file:///etc about:config www.a.test a.test https://"), []);
  assert.deepEqual(urls(undefined), []);
  assert.deepEqual(urls("https://a.test/ https://a.test/"), ["https://a.test/"], "each address once");
});

test("the punctuation around an address is not part of it", () => {
  assert.deepEqual(urls("See https://a.test/x."), ["https://a.test/x"]);
  assert.deepEqual(urls("(https://a.test/x), [https://b.test/y]!"), ["https://a.test/x", "https://b.test/y"]);
  assert.deepEqual(urls("https://a.test/Tree_(graph)"), ["https://a.test/Tree_(graph)"]);
  assert.deepEqual(urls("<https://a.test/x> „https://b.test/y”"), ["https://a.test/x", "https://b.test/y"]);
});

test("the parts of a note put together are the note", () => {
  for (const note of ["", "plain", "a https://a.test/x.\n(https://b.test) z", "https://a.test"]) {
    assert.equal(
      sandbox
        .noteParts(note)
        .map(part => part.text)
        .join(""),
      note,
    );
  }
});
