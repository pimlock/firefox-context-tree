"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");

test("the signing script runs an exact web-ext release and lints without AMO secrets", () => {
  const script = readFileSync(join(__dirname, "..", "scripts", "sign.sh"), "utf8");
  assert.match(script, /^WEB_EXT_VERSION=\d+\.\d+\.\d+$/m);
  const runs = script.split("\n").filter(line => !line.startsWith("#") && /\bnpx\b/.test(line));
  assert.equal(runs.length, 2);
  for (const line of runs) assert.match(line, /"web-ext@\$WEB_EXT_VERSION"/);
  assert.match(
    runs.find(line => / lint\b/.test(line)),
    /^env -u WEB_EXT_API_KEY -u WEB_EXT_API_SECRET npx /,
  );
  assert.doesNotMatch(script, /set -x|echo .*WEB_EXT_API_SECRET/);
});
