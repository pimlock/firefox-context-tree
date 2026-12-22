"use strict";

const assert = require("node:assert/strict");
const {test} = require("node:test");

test("a browser scenario accounts for each console error by its exact page and message", async () => {
  const {compareErrors} = await import("./e2e/extension-errors.mjs");
  const recorded = [
    "[options.html] uncaught: Error: broken (options.js:12)",
    "[options.html] uncaught: Error: broken (options.js:12)",
    "[tabs.html] no place",
  ];
  assert.deepEqual(compareErrors(recorded, []), {unexpected: recorded, missing: []});
  assert.deepEqual(compareErrors(recorded, ["[options.html] uncaught: Error: broken", "[tabs.html] no place"]), {
    unexpected: [recorded[1]],
    missing: [],
  });
  assert.deepEqual(compareErrors(recorded.slice(2), ["[tabs.html] no", "[tabs.html] no place (tabs.js:1)"]), {
    unexpected: [recorded[2]],
    missing: ["[tabs.html] no", "[tabs.html] no place (tabs.js:1)"],
  });
});
