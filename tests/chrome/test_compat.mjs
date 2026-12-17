import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import vm from "node:vm";

const COMPAT = readFileSync(join(import.meta.dirname, "..", "..", "chrome", "compat.js"), "utf8");

const event = () => ({addListener() {}, removeListener() {}, hasListener: () => false});

function loadCompat(chrome) {
  const context = vm.createContext({chrome});
  vm.runInContext(COMPAT, context);
  return vm.runInContext("browser", context);
}

function fakeChrome(overrides = {}) {
  return {
    runtime: {onMessage: event(), getManifest: () => ({action: {default_popup: "contexts.html"}})},
    windows: {getCurrent: async () => ({id: 1}), onRemoved: event()},
    tabs: {onUpdated: event(), onRemoved: event()},
    storage: {onChanged: event(), session: {}},
    sessions: {},
    commands: {getAll: async () => []},
    ...overrides,
  };
}

test("recently closed tabs and windows report when they closed in milliseconds, as Firefox does", async () => {
  const closedAt = 1_765_000_000;
  const browser = loadCompat(
    fakeChrome({
      sessions: {
        getRecentlyClosed: async () => [
          {lastModified: closedAt, tab: {sessionId: "t1", title: "Tab"}},
          {lastModified: closedAt - 5, window: {sessionId: "w1", tabs: []}},
        ],
      },
    }),
  );
  const closed = await browser.sessions.getRecentlyClosed();
  assert.deepEqual(
    closed.map(entry => entry.lastModified),
    [closedAt * 1000, (closedAt - 5) * 1000],
  );
  assert.equal(closed[0].tab.sessionId, "t1");
  assert.equal(closed[1].window.sessionId, "w1");
});

test("recently closed asks Chrome for at most its own limit of entries", async () => {
  const asked = [];
  const browser = loadCompat(
    fakeChrome({
      sessions: {
        getRecentlyClosed: async filter => {
          asked.push(filter.maxResults);
          return [];
        },
      },
    }),
  );
  await browser.sessions.getRecentlyClosed({maxResults: 100});
  await browser.sessions.getRecentlyClosed();
  assert.deepEqual(asked, [25, 25]);
});

test("commands keep the Firefox names the pages look up", async () => {
  const browser = loadCompat(
    fakeChrome({
      commands: {
        getAll: async () => [
          {name: "_execute_action", shortcut: "Ctrl+Shift+."},
          {name: "toggle-sidebar", shortcut: "Ctrl+Shift+S"},
          {name: "open-command-palette", shortcut: "Ctrl+Shift+,"},
        ],
      },
    }),
  );
  const names = (await browser.commands.getAll()).map(command => command.name);
  assert.deepEqual(names, ["_execute_browser_action", "_execute_sidebar_action", "open-command-palette"]);
});
