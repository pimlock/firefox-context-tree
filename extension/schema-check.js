"use strict";

// Checks a value against one definition of a JSON Schema (2020-12), limited to the keywords in KEYWORDS.
// It walks the schema instead of compiling it, because extension pages cannot use eval.
// Each failure is {path, keyword}: a JSON Pointer into the value and the keyword it broke.
const SchemaCheck = (() => {
  const KEYWORDS = new Set([
    "$ref",
    "$comment",
    "description",
    "type",
    "const",
    "enum",
    "properties",
    "required",
    "additionalProperties",
    "minLength",
    "maxLength",
    "pattern",
    "minimum",
    "maximum",
    "items",
    "minItems",
    "maxItems",
    "uniqueItems",
    "oneOf",
  ]);

  const canonical = value =>
    value && typeof value === "object" && !Array.isArray(value)
      ? `{${Object.keys(value)
          .sort()
          .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`)
          .join(",")}}`
      : Array.isArray(value)
        ? `[${value.map(canonical).join(",")}]`
        : JSON.stringify(value);

  const equal = (left, right) => canonical(left) === canonical(right);
  const pointer = (path, key) => `${path}/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`;

  function typeOf(value) {
    if (value === null) return "null";
    if (Array.isArray(value)) return "array";
    if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
    return typeof value;
  }

  const hasType = (value, type) => typeOf(value) === type || (type === "number" && typeOf(value) === "integer");

  function errors(schema, name, value) {
    const definition = (ref, path) => {
      const found = Object.hasOwn(schema.$defs ?? {}, ref) && schema.$defs[ref];
      if (!found) throw new Error(`Unknown schema definition: ${ref} (at ${path || "/"})`);
      return found;
    };

    function check(node, value, path) {
      const found = [];
      const fail = (keyword, at = path) => found.push({path: at, keyword});
      for (const key of Object.keys(node))
        if (!KEYWORDS.has(key)) throw new Error(`Unsupported schema keyword: ${key}`);
      if (node.$ref) found.push(...check(definition(node.$ref.replace(/^#\/\$defs\//, ""), path), value, path));
      if (node.type && ![node.type].flat().some(type => hasType(value, type))) {
        fail("type");
        return found;
      }
      if (Object.hasOwn(node, "const") && !equal(value, node.const)) fail("const");
      if (node.enum && !node.enum.some(option => equal(value, option))) fail("enum");
      if (typeof value === "string") {
        const length = [...value].length;
        if (node.minLength !== undefined && length < node.minLength) fail("minLength");
        if (node.maxLength !== undefined && length > node.maxLength) fail("maxLength");
        if (node.pattern !== undefined && !new RegExp(node.pattern, "u").test(value)) fail("pattern");
      }
      if (typeof value === "number") {
        if (node.minimum !== undefined && value < node.minimum) fail("minimum");
        if (node.maximum !== undefined && value > node.maximum) fail("maximum");
      }
      if (Array.isArray(value)) {
        if (node.minItems !== undefined && value.length < node.minItems) fail("minItems");
        if (node.maxItems !== undefined && value.length > node.maxItems) fail("maxItems");
        if (node.uniqueItems && new Set(value.map(canonical)).size !== value.length) fail("uniqueItems");
        if (node.items)
          for (const [index, item] of value.entries()) found.push(...check(node.items, item, pointer(path, index)));
      }
      if (typeOf(value) === "object") {
        for (const key of node.required ?? []) if (!Object.hasOwn(value, key)) fail("required", pointer(path, key));
        for (const [key, item] of Object.entries(value)) {
          if (node.properties && Object.hasOwn(node.properties, key))
            found.push(...check(node.properties[key], item, pointer(path, key)));
          else if (node.additionalProperties === false) fail("additionalProperties", pointer(path, key));
        }
      }
      if (node.oneOf) found.push(...oneOf(node.oneOf, value, path));
      return found;
    }

    // When no branch matches, report the one branch the value was evidently meant for: a branch is
    // ruled out when a property it requires breaks a const or enum (a discriminator such as "type").
    // If that leaves no single branch, take the branch with the fewest failures, or report oneOf itself.
    function oneOf(branches, value, path) {
      const results = branches.map(branch => check(branch, value, path));
      const matches = results.filter(result => !result.length).length;
      if (matches === 1) return [];
      if (matches > 1) return [{path, keyword: "oneOf"}];
      const required = branches.map(branch =>
        (branch.$ref ? definition(branch.$ref.replace(/^#\/\$defs\//, ""), path) : branch).required?.map(key =>
          pointer(path, key),
        ),
      );
      const candidates = results.filter(
        (result, index) =>
          !result.some(({path: at, keyword}) => ["const", "enum"].includes(keyword) && required[index]?.includes(at)),
      );
      if (candidates.length === 1) return candidates[0];
      if (!candidates.length) return [{path, keyword: "oneOf"}];
      const fewest = Math.min(...candidates.map(result => result.length));
      const best = candidates.filter(result => result.length === fewest);
      return best.length === 1 ? best[0] : [{path, keyword: "oneOf"}];
    }

    return check(definition(name, ""), value, "");
  }

  return {KEYWORDS, errors};
})();

if (typeof module === "object" && module.exports) module.exports = SchemaCheck;
