# 0005. Rejected: a shared messaging client module for extension pages

## Status

Proposed – awaiting user review

## Context

`sidebar.js` and `contexts.js` each define a short `call(method, params)` that sends `{v: 1, method, params: {windowId, ...params}}` to the background and turns `{ok: false}` into a thrown error. The settings and event-log pages send their own message shapes.

## Decision

Keep the per-page `call` functions.

## Alternatives considered

- **A shared `api-client.js` loaded by every page.** Rejected. Each function is four lines, and the deletion test shows that removing a shared module would only duplicate those lines. The pages differ in what they send: the sidebar binds the window ID, the palette sometimes overrides it, and the settings pages use `actionSettings` and `reviewSettings` messages that do not go through `dispatch`. A shared module would need options for each of these differences. It would also add a script tag and a load-order dependency to every page.

## Consequences

The messaging interface is the `{v, method, params}` protocol handled by `dispatch`, not a client module. Changes to the protocol are made in `background.js`.
