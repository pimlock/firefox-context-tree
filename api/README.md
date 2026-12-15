# Local API schema

`v3.schema.json` defines protocol 3 of the local socket API: the request and reply envelope, each method's params and result, and the error codes. It is the single source for the extension's validation, the MCP tool schemas and the API docs. The design is in `contribute/architecture/native-bridge.html` ("Modelling the API").

## Files

- `v3.schema.json`: JSON Schema 2020-12, limited to the keywords `extension/schema-check.js` supports (the test fails on any other). `methods` maps each method to its params, result and possible error codes.
- `examples/v3/<Definition>.json`: `valid` values, and `invalid` values with the reason and the exact `{path, keyword}` failures expected. Once protocol 3 ships, only add examples: a released example is a promise to clients, and the future breaking-change check relies on it.
- `extension/api-schema.js`: generated from the schema, because extension scripts cannot import JSON.

## After editing the schema

```bash
node scripts/api-schema.js
```

```bash
scripts/test.sh js python
```

`tests/test_api_schema.js` runs the examples through the extension's validator and checks that the generated file is current. `tests/test_api_schema.py` runs them through the `jsonschema` package as an independent reference.
