"use strict";

// Writes extension/api-schema.js from api/v3.schema.json. Extension scripts cannot import JSON,
// so the schema ships as a script that defines API_SCHEMA. Run after editing the schema:
//   node scripts/api-schema.js

const {readFileSync, writeFileSync} = require("node:fs");
const {join} = require("node:path");

const root = join(__dirname, "..");
const source = join(root, "api/v3.schema.json");
const target = join(root, "extension/api-schema.js");

function render(text) {
  const json = JSON.stringify(JSON.parse(text), null, 2);
  if (json.includes("`") || json.includes("${")) throw new Error("The schema cannot contain ` or ${");
  return `"use strict";

// Generated from api/v3.schema.json by scripts/api-schema.js. Do not edit.
const API_SCHEMA = JSON.parse(String.raw\`${json}\`);
`;
}

if (require.main === module) writeFileSync(target, render(readFileSync(source, "utf8")));

module.exports = {render};
