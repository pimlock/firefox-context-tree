"use strict";

// The v3 API schema (api/v3.schema.json), the extension's validator for it, and the shared example corpus.

const assert = require("node:assert/strict");
const {readFileSync, readdirSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const SchemaCheck = require("../extension/schema-check.js");
const {render} = require("../scripts/api-schema.js");

const root = join(__dirname, "..");
const schema = JSON.parse(readFileSync(join(root, "api/v3.schema.json"), "utf8"));
const examplesDir = join(root, "api/examples/v3");
const examples = Object.fromEntries(
  readdirSync(examplesDir)
    .filter(file => file.endsWith(".json"))
    .map(file => [file.slice(0, -".json".length), JSON.parse(readFileSync(join(examplesDir, file), "utf8"))]),
);

for (const [name, {valid, invalid}] of Object.entries(examples)) {
  test(`${name}: every valid example passes`, () => {
    for (const value of valid) assert.deepEqual(SchemaCheck.errors(schema, name, value), [], JSON.stringify(value));
  });

  test(`${name}: every invalid example fails where and why the corpus says`, () => {
    for (const {why, value, errors} of invalid) assert.deepEqual(SchemaCheck.errors(schema, name, value), errors, why);
  });
}

test("every method's params and result, and the envelope, have examples of both kinds", () => {
  const named = [
    "Request",
    "Response",
    ...Object.values(schema.methods).flatMap(({params, result}) => [params.$ref, result.$ref]),
  ].map(ref => ref.replace("#/$defs/", ""));
  for (const name of new Set(named)) {
    assert.ok(examples[name], `api/examples/v3/${name}.json is missing`);
    assert.ok(examples[name].valid.length && examples[name].invalid.length, name);
  }
  for (const name of Object.keys(examples)) assert.ok(schema.$defs[name], `${name}.json names no schema definition`);
});

test("the request envelope lists exactly the methods the schema defines", () => {
  assert.deepEqual(schema.$defs.Request.properties.method.enum, Object.keys(schema.methods));
});

test("the schema uses only keywords the validator understands, and every $ref resolves", () => {
  const visit = (node, path) => {
    for (const [key, value] of Object.entries(node)) {
      assert.ok(SchemaCheck.KEYWORDS.has(key), `${path}: unsupported keyword ${key}`);
      if (key === "$ref") {
        assert.match(value, /^#\/\$defs\/\w+$/, path);
        assert.ok(schema.$defs[value.slice("#/$defs/".length)], `${path}: ${value} does not resolve`);
      }
      if (key === "properties") for (const [name, child] of Object.entries(value)) visit(child, `${path}/${name}`);
      if (key === "items") visit(value, `${path}/items`);
      if (key === "oneOf") for (const [index, child] of value.entries()) visit(child, `${path}/oneOf/${index}`);
    }
  };
  for (const [name, definition] of Object.entries(schema.$defs)) visit(definition, name);
  assert.deepEqual(Object.keys(schema).sort(), ["$defs", "$id", "$schema", "description", "methods", "title"]);
  for (const [method, entry] of Object.entries(schema.methods)) {
    assert.deepEqual(Object.keys(entry).sort(), ["description", "errors", "params", "result"], method);
    for (const code of entry.errors) assert.ok(schema.$defs.ErrorCode.enum.includes(code), `${method}: ${code}`);
  }
});

test("an unknown definition or an unsupported keyword is a programming error, not a validation failure", () => {
  assert.throws(() => SchemaCheck.errors(schema, "Nope", {}), /Unknown schema definition: Nope/);
  const odd = {$defs: {X: {type: "string", format: "uri"}}};
  assert.throws(() => SchemaCheck.errors(odd, "X", "a"), /Unsupported schema keyword: format/);
});

test("lengths count characters, not UTF-16 code units, as JSON Schema requires", () => {
  const short = {$defs: {X: {type: "string", maxLength: 2}}};
  assert.deepEqual(SchemaCheck.errors(short, "X", "😀😀"), []);
  assert.deepEqual(SchemaCheck.errors(short, "X", "😀😀😀"), [{path: "", keyword: "maxLength"}]);
});

test("extension/api-schema.js is generated from the current schema", () => {
  const generated = readFileSync(join(root, "extension/api-schema.js"), "utf8");
  assert.equal(
    generated,
    render(readFileSync(join(root, "api/v3.schema.json"), "utf8")),
    "run: node scripts/api-schema.js",
  );
  const sandbox = vm.createContext({});
  vm.runInContext(`${generated}\nthis.loaded = API_SCHEMA;`, sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.loaded)), schema);
});
