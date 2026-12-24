"use strict";

// Connecting to the native host: the protocol handshake, the errors and states Settings shows, and reconnecting.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground, loadScript, settle} = require("./helpers/firefox");
const {fakeI18n} = require("./helpers/i18n");
const {fakePort} = require("./helpers/native");

// Nothing connects at the start without an earlier connection, so each test drives its own.
async function setup(connectNative) {
  const firefox = createFirefox();
  const h = loadBackground(firefox);
  await h.idle();
  await settle();
  firefox.browser.runtime.connectNative = connectNative;
  return h;
}

function assertExplainsRegistration(error) {
  assert.match(error, /`brew install pimlock\/tap\/context-tree`, then run `context-tree setup`/);
  assert.match(error, /"context-tree@pimlock\.github\.io" in allowed_extensions/);
  assert.match(error, /`context-tree doctor`/);
}

test("a missing or mismatched host registration explains the fix", async () => {
  const h = await setup(() => {
    throw new Error("No such native application context_tree");
  });
  const result = await h.call("connectBridge");
  assert.equal(result.ok, false);
  assertExplainsRegistration(result.error);
});

test("Firefox's asynchronous lookup failure gets the same explanation", async () => {
  const port = fakePort();
  const h = await setup(() => port);
  const connection = h.call("connectBridge");
  port.error = {message: "No such native application context_tree"};
  port.onDisconnect.fire(port);
  const result = await connection;
  assert.equal(result.ok, false);
  assertExplainsRegistration(result.error);
});

test("an error reported by the host before it is ready is shown as is", async () => {
  const port = fakePort();
  const h = await setup(() => port);
  const connection = h.call("connectBridge");
  const error = "Cannot open /x/api.lock: Permission denied (os error 13)";
  port.onMessage.fire({type: "error", error});
  assert.deepEqual({...(await connection)}, {ok: false, error});
  assert.equal(port.disconnected, true);
});

test("other disconnect errors pass through unchanged", async () => {
  const port = fakePort();
  const h = await setup(() => port);
  const connection = h.call("connectBridge");
  port.error = {message: "An unexpected error occurred"};
  port.onDisconnect.fire(port);
  assert.deepEqual({...(await connection)}, {ok: false, error: "An unexpected error occurred"});
});

// Timers the test runs by hand, so reconnect delays take no time.
function manualTimers() {
  const timers = [];
  return {
    timers,
    globals: {
      setTimeout: (run, ms) => {
        const timer = {run, ms, cleared: false};
        timers.push(timer);
        return timer;
      },
      clearTimeout: timer => {
        if (timer) timer.cleared = true;
      },
    },
    pending: () => timers.filter(timer => !timer.cleared && !timer.fired),
    fire: timer => {
      timer.fired = true;
      timer.run();
    },
  };
}

async function background(globals) {
  const firefox = createFirefox();
  const h = loadBackground(firefox, {globals});
  await h.idle();
  await settle();
  return {firefox, h, status: async () => (await h.message("options.html", {bridge: "status"})).bridge};
}

test("a protocol 3 host is accepted, and a protocol 2 bridge still gets review-ready", async () => {
  const {firefox, h, status} = await background();
  const port = fakePort();
  firefox.browser.runtime.connectNative = () => port;
  const connection = h.message("options.html", {bridge: "connect"});
  await settle();
  assert.deepEqual(await status(), {state: "starting"});
  port.onMessage.fire({type: "hello", protocols: [2, 3], hostVersion: "1.0.0"});
  assert.deepEqual(port.sent, [{type: "accept", protocol: 3, extensionVersion: "0.0.0"}]);
  port.onMessage.fire({type: "ready", protocol: 3});
  assert.deepEqual({...(await connection)}, {ok: true});
  assert.deepEqual(await status(), {state: "connected", protocol: 3});
  assert.deepEqual(firefox.storage["bridge.v1"], {enabled: true});

  const old = await background();
  const legacy = fakePort();
  old.firefox.browser.runtime.connectNative = () => legacy;
  const legacyConnection = old.h.call("connectBridge");
  legacy.onMessage.fire({type: "hello", protocol: 2});
  legacy.onMessage.fire({type: "ready", protocol: 2});
  assert.deepEqual({...(await legacyConnection)}, {ok: true});
  assert.deepEqual(legacy.sent, [{type: "review-ready", protocol: 2}]);
  legacy.onMessage.fire({id: "1", request: {v: 2, method: "review.pair", digest: "a".repeat(64)}});
  await settle();
  await old.h.idle();
  await settle();
  assert.deepEqual(legacy.sent[1], {id: "1", ok: true, result: {code: "aaaa-aaaa-aaaa-aaaa"}});
});

test("a host with no protocol in common is told which ones this extension speaks, and Settings says what to update", async () => {
  for (const [protocols, state, error] of [
    [[2], "hostOutdated", /brew upgrade context-tree/],
    [[4], "extensionOutdated", /Update the extension/],
  ]) {
    const timers = manualTimers();
    const {firefox, h, status} = await background(timers.globals);
    firefox.storage["bridge.v1"] = {enabled: true};
    const port = fakePort();
    firefox.browser.runtime.connectNative = () => port;
    const connection = h.call("connectBridge");
    port.onMessage.fire({type: "hello", protocols, hostVersion: "9.0.0"});
    const result = await connection;
    assert.match(result.error, error);
    assert.deepEqual(port.sent, [{type: "incompatible", protocols: [2, 3]}]);
    assert.equal(port.disconnected, true);
    await settle();
    assert.equal((await status()).state, state);
    assert.equal((await status()).retryAt, undefined, "updating is the only fix, so it does not retry");
    assert.deepEqual(
      timers.pending().filter(timer => timer.ms !== 6000),
      [],
    );
  }
});

// What a host's error becomes: the state, and the text the background, an English page and a Polish page have for it.
async function hostError(frame, hello = {}) {
  const {firefox, h, status} = await background({navigator: {platform: "MacIntel"}});
  const port = fakePort();
  firefox.browser.runtime.connectNative = () => port;
  const connection = h.call("connectBridge");
  port.onMessage.fire({type: "hello", protocols: [3], ...hello});
  port.onMessage.fire({type: "error", ...frame});
  const reply = structuredClone(await connection);
  assert.equal(reply.ok, false);
  assert.equal(port.disconnected, true);
  await settle();
  const {state, ...shown} = structuredClone(await status());
  assert.deepEqual([shown.error, shown.code, shown.params], [reply.error, reply.code, reply.params]);
  const texts = ["en", "pl"].map(locale => {
    const page = loadScript([], {browser: {i18n: fakeI18n(locale)}});
    page.sandbox.reply = reply;
    return page.run("replyError(reply)");
  });
  assert.equal(texts[0], reply.error);
  return {state, en: texts[0], pl: texts[1]};
}

const ANOTHER_HOST = (process, doctor) => ({
  state: "anotherHost",
  en: `Another Context Tree host is running${process}, probably for another browser or profile. Close that browser or profile, or stop the process, then try again. \`${doctor}\` shows details.`,
  pl: `Działa już inny host Context Tree${process}, prawdopodobnie dla innej przeglądarki lub innego profilu. Zamknij tę przeglądarkę lub ten profil albo zatrzymaj proces, a następnie spróbuj ponownie. Szczegóły pokaże \`${doctor}\`.`,
});

test("another running host is reported in the page's language, with its PID and the doctor command, by every host", async () => {
  const running = "Another Context Tree host is already running (PID 42), probably for another";
  const sentence = `${running} browser or profile. Close that browser or profile, or stop the process, then reconnect. \`~/tools/context-tree doctor\` shows details.`;
  const program = "~/tools/context-tree";
  assert.deepEqual(
    await hostError({error: sentence, code: "alreadyRunning", details: {pid: 42}}, {program}),
    ANOTHER_HOST(" (PID 42)", "~/tools/context-tree doctor"),
  );
  assert.deepEqual(
    await hostError({error: sentence, code: "alreadyRunning", details: {pid: null}}, {program}),
    ANOTHER_HOST("", "~/tools/context-tree doctor"),
  );
  // Host 0.24.0 sends only a sentence, blames a Firefox profile and gives the short name.
  const oldest = `${running} Firefox profile. Close that Firefox window or stop the process, then reconnect. \`context-tree doctor\` shows details.`;
  assert.deepEqual(await hostError({error: oldest}), ANOTHER_HOST(" (PID 42)", "context-tree doctor"));
  assert.deepEqual(
    await hostError({error: "Another Context Tree host is already running."}),
    ANOTHER_HOST("", "context-tree doctor"),
  );
});

test("an older host's sentence tells where it is, and only a path that is one shell word is used", async () => {
  // As hosts 0.25.0 to 0.28.0 write it.
  const sentence = command =>
    `Another Context Tree host is already running (PID 42), probably for another browser or profile. Close that browser or profile, or stop the process, then reconnect. \`${command}\` shows details.`;
  const linux = {navigator: {platform: "Linux x86_64"}};
  const defaultProgram = "~/.local/bin/context-tree";
  const shown = async (error, hello = {}) => {
    const {firefox, h, status} = await background({...manualTimers().globals, ...linux});
    const port = fakePort();
    firefox.browser.runtime.connectNative = () => port;
    const connection = h.call("connectBridge");
    port.onMessage.fire({type: "hello", protocols: [3], hostVersion: "0.28.0", ...hello});
    port.onMessage.fire({type: "error", error});
    const reply = await connection;
    await settle();
    // Settings' own doctor command uses the program in the state.
    return [reply.error, (await status()).program];
  };
  for (const program of ["~/tools/context-tree", "~/'my tools/context-tree'", "'/it'\\''s `here`/context-tree'"]) {
    for (const option of ["", " --browser chromium"]) {
      const expected = [ANOTHER_HOST(" (PID 42)", `${program} doctor`).en, program];
      assert.deepEqual(await shown(sentence(`${program} doctor${option}`)), expected);
    }
  }
  const usual = [ANOTHER_HOST(" (PID 42)", `${defaultProgram} doctor`).en, undefined];
  for (const command of [
    "context-tree doctor",
    "~/x;reboot;/context-tree doctor",
    "/x/$(reboot) doctor",
    "/x` `reboot doctor",
    "'/x\n/context-tree' doctor",
    "'/x\u202e/context-tree' doctor",
    `/${"x".repeat(1024)} doctor`,
    `/${"x".repeat(5000)} doctor`,
    "/x/context-tree doctor; reboot",
  ]) {
    assert.deepEqual(await shown(sentence(command)), usual, JSON.stringify(command).slice(0, 60));
  }
  const reported = await shown(sentence("/old/context-tree doctor"), {program: "/new/context-tree"});
  assert.equal(reported[1], "/new/context-tree", "what the host reports itself comes first");
});

test("the host's other errors are translated from their code and details", async () => {
  const error = "The host's own sentence.";
  const path = "/home/me/.context-tree";
  for (const [code, details, en, pl] of [
    ["folderNotPrivate", {path}, `The local host needs ${path} to be a folder`, `Lokalny host wymaga, aby ${path} był`],
    ["notASocket", {path}, `${path} is in the way of the local host.`, `${path} przeszkadza lokalnemu hostowi.`],
    ["fileError", {path, errno: 13}, `has no permission to use ${path}.`, `nie ma uprawnień, aby użyć ${path}.`],
    ["fileError", {path, errno: 28}, `cannot use ${path} (system error 28).`, `użyć ${path} (błąd systemu 28).`],
  ]) {
    const shown = await hostError({error, code, details});
    assert.equal(shown.state, "failed");
    assert.ok(shown.en.includes(en), shown.en);
    assert.ok(shown.pl.includes(pl), shown.pl);
  }
});

test("an older host's sentence is still shown, as are a newer host's code and details that are not known here", async () => {
  const error = "Cannot listen on /x/api.sock: No space left on device (os error 28)";
  const long = `/${"x".repeat(1024)}`;
  for (const frame of [
    {error},
    {error, code: "fromTheFuture", details: {}},
    {error, code: "constructor"},
    {error, code: ["fileError"], details: {path: "/x", errno: 28}},
    {error, code: "fileError"},
    {error, code: "fileError", details: null},
    {error, code: "fileError", details: {path: "relative", errno: 28}},
    {error, code: "fileError", details: {path: "/x\u202egnp", errno: 28}},
    {error, code: "fileError", details: {path: "/x", errno: "28"}},
    {error, code: "notASocket", details: {path: long}},
    {error, code: "notASocket", details: {path: {toString: "x"}}},
  ]) {
    assert.deepEqual(
      await hostError(frame),
      {state: "failed", en: error, pl: error},
      JSON.stringify(frame).slice(0, 90),
    );
  }
});

test("a host's sentence is bounded plain text, and an error without one still says something", async () => {
  const {en} = await hostError({error: `<b>one</b>\n\u202etwo\u0007 ${"x".repeat(5000)}`});
  assert.match(en, /^<b>one<\/b> {2}two {2}x+$/);
  assert.equal(en.length, 1024);
  for (const error of [undefined, "", 7, {}]) {
    assert.equal((await hostError({error})).pl, "Lokalny host się rozłączył.");
  }
});

test("Settings gets the command of the host that said hello, only if it is one word for a shell", async () => {
  const {firefox, h, status} = await background(manualTimers().globals);
  let port;
  firefox.browser.runtime.connectNative = () => {
    port = fakePort();
    return port;
  };
  const connect = async hello => {
    await h.message("options.html", {bridge: "disconnect"});
    const connection = h.call("connectBridge");
    port.onMessage.fire({type: "hello", protocols: [3], ...hello});
    port.onMessage.fire({type: "ready", protocol: 3});
    await connection;
    await settle();
    return (await status()).program;
  };
  for (const program of [
    "context-tree",
    "~/tools/context-tree",
    "~/'my dir/context-tree'",
    "'/it'\\''s/$HOME/`x`;/context-tree'",
    "/home/józef/bin/context-tree",
  ]) {
    assert.equal(await connect({program}), program);
  }
  for (const program of [
    undefined,
    null,
    7,
    ["context-tree"],
    "",
    "rm",
    "~/",
    "bin/context-tree",
    "/x/context-tree --help",
    "/x/context-tree;reboot",
    "/x/$(reboot)",
    "/x/`reboot`",
    "'/x/context-tree",
    "'/x/context\ntree'",
    "'/x/\u202eeert'",
    `/${"x".repeat(1024)}`,
  ]) {
    await connect({program: "/known/context-tree"});
    assert.equal(await connect({program}), undefined, JSON.stringify(program));
  }

  await connect({program: "~/tools/context-tree"});
  port.onDisconnect.fire(port);
  await settle();
  assert.equal((await status()).program, "~/tools/context-tree", "it is still the installed one");
  firefox.browser.runtime.connectNative = () => {
    throw new Error("No such native application context_tree");
  };
  await h.call("connectBridge");
  await settle();
  assert.equal((await status()).program, undefined, "a new install goes to the default folder");
});

test("a host that starts without a word is checked with the command of the last one that said hello", async () => {
  const timers = manualTimers();
  const {firefox, h} = await background({...timers.globals, navigator: {platform: "MacIntel"}});
  for (const [hello, doctor] of [
    [{program: "/opt/my/context-tree"}, "/opt/my/context-tree doctor"],
    [{}, "context-tree doctor"],
  ]) {
    const port = fakePort();
    firefox.browser.runtime.connectNative = () => port;
    const connection = h.call("connectBridge");
    port.onMessage.fire({type: "hello", protocols: [3], ...hello});
    timers.fire(timers.pending().find(timer => timer.ms === 6000));
    assert.match((await connection).error, new RegExp(`Run \`${doctor}\``));
  }
});

test("after the host goes away it reconnects with growing delays, until the user disconnects", async () => {
  const timers = manualTimers();
  const {firefox, h, status} = await background(timers.globals);
  const ports = [];
  firefox.browser.runtime.connectNative = () => {
    const port = fakePort();
    ports.push(port);
    return port;
  };
  const connected = h.message("options.html", {bridge: "connect"});
  await settle();
  ports[0].onMessage.fire({type: "hello", protocols: [3]});
  ports[0].onMessage.fire({type: "ready", protocol: 3});
  assert.equal((await connected).ok, true);
  ports[0].onDisconnect.fire(ports[0]);
  await settle();
  const delays = [];
  for (let attempt = 1; attempt <= 6; attempt++) {
    const [retry] = timers.pending().filter(timer => timer.ms !== 6000);
    delays.push(retry.ms);
    assert.equal(typeof (await status()).retryAt, "number");
    timers.fire(retry);
    await settle();
    assert.equal(ports.length, attempt + 1);
    const port = ports.at(-1);
    port.error = {message: "No such native application context_tree"};
    port.onDisconnect.fire(port);
    await settle();
    assert.equal((await status()).state, "notInstalled");
  }
  assert.deepEqual(delays, [1000, 2000, 5000, 10000, 30000, 30000]);
  assert.equal((await h.message("options.html", {bridge: "disconnect"})).ok, true);
  assert.deepEqual(
    timers.pending().filter(timer => timer.ms !== 6000),
    [],
  );
  assert.deepEqual(await status(), {state: "off"});
  assert.deepEqual(firefox.storage["bridge.v1"], {enabled: false});

  const restarted = loadBackground(firefox, {globals: timers.globals});
  await restarted.idle();
  await settle();
  assert.equal(ports.length, 7, "a disconnected bridge stays off after a restart");
});

test("without a host, the connection is off until someone asks to connect", async () => {
  const firefox = createFirefox();
  firefox.browser.runtime.connectNative = () => {
    throw new Error("No such native application context_tree");
  };
  const h = loadBackground(firefox, {globals: manualTimers().globals});
  await h.idle();
  await settle();
  const status = async () => (await h.message("options.html", {bridge: "status"})).bridge;
  assert.deepEqual({...(await status())}, {state: "off"}, "nothing connects for someone who never wanted tools");
  await h.message("options.html", {bridge: "connect"});
  await settle();
  assert.equal((await status()).state, "notInstalled");
});

// A connection whose storage waits when the test says so, to stop the background between reading and acting (#378).
async function racing() {
  const timers = manualTimers();
  const {firefox, h, status} = await background(timers.globals);
  const {local} = firefox.browser.storage;
  const ports = [];
  let connect = () => fakePort();
  firefox.browser.runtime.connectNative = () => {
    const port = connect();
    ports.push(port);
    return port;
  };
  // Holds back every answer about the connection's key from `method` until the returned function is called.
  const hold = method => {
    const original = local[method];
    let release;
    const released = new Promise(resolve => {
      release = resolve;
    });
    local[method] = async (...args) => {
      const bridge = method === "get" ? args[0] === "bridge.v1" : Object.hasOwn(args[0], "bridge.v1");
      const answer = structuredClone(await original.apply(local, args));
      if (bridge) await released;
      return answer;
    };
    return async () => {
      local[method] = original;
      release();
      await settle();
    };
  };
  const send = bridge => h.message("options.html", {bridge});
  const start = async () => {
    const reply = send("connect");
    await settle();
    return reply;
  };
  const ready = async port => {
    port.onMessage.fire({type: "hello", protocols: [3]});
    port.onMessage.fire({type: "ready", protocol: 3});
    await settle();
  };
  const stopped = async () => {
    await settle();
    assert.equal((await status()).state, "off");
    assert.deepEqual(firefox.storage["bridge.v1"], {enabled: false});
    assert.deepEqual(timers.pending(), [], "nothing is tried again");
    assert.ok(ports.every(port => port.disconnected || port.gone));
  };
  // The user turns it on again right after, and it connects and stays on.
  const onAgain = async () => {
    connect = () => fakePort();
    const reply = start();
    await settle();
    assert.equal((await status()).state, "starting");
    await ready(ports.at(-1));
    assert.equal((await reply).ok, true);
    assert.equal((await status()).state, "connected");
    assert.deepEqual(firefox.storage["bridge.v1"], {enabled: true});
  };
  const lose = port => {
    port.gone = true;
    port.onDisconnect.fire(port);
  };
  const fails = () => {
    connect = () => {
      throw new Error("No such native application context_tree");
    };
  };
  return {firefox, h, status, timers, ports, hold, send, start, ready, stopped, onAgain, lose, fails};
}

test("turning the connection off while a failed attempt ends keeps it off", async () => {
  for (const how of ["the host goes away", "the host is not found", "the host reports an error"]) {
    const r = await racing();
    if (how === "the host is not found") r.fails();
    // Nothing but a failure reads whether the connection is on.
    const read = r.hold("get");
    const reply = r.start();
    await settle();
    if (how === "the host goes away") r.lose(r.ports[0]);
    if (how === "the host reports an error") r.ports[0].onMessage.fire({type: "error", error: "No."});
    await settle();
    assert.equal((await r.send("disconnect")).ok, true);
    await read();
    await reply;
    await r.stopped();
    await r.onAgain();
  }
});

test("turning the connection off during a start, or between a hello and ready, keeps it off", async () => {
  for (const said of [[], [{type: "hello", protocols: [3], program: "~/late/context-tree"}]]) {
    const r = await racing();
    const reply = r.start();
    await settle();
    const [port] = r.ports;
    for (const message of said) port.onMessage.fire(message);
    const saved = r.hold("set");
    const off = r.send("disconnect");
    // The host's next words arrive while "off" is being saved.
    await r.ready(port);
    await saved();
    assert.equal((await off).ok, true);
    assert.equal((await reply).ok, true, "a start that the user stopped is no error");
    await r.ready(port);
    r.lose(port);
    await r.stopped();
    await r.onAgain();
  }
});

test("turning the connection off as the host gets ready, or before it was even asked to start, keeps it off", async () => {
  const r = await racing();
  const reply = r.start();
  await settle();
  const read = r.hold("get");
  await r.ready(r.ports[0]);
  assert.equal((await r.send("disconnect")).ok, true);
  await read();
  assert.equal((await reply).ok, true);
  await r.stopped();
  await r.onAgain();

  const early = await racing();
  const saved = early.hold("set");
  const on = early.start();
  await settle();
  const off = early.send("disconnect");
  await saved();
  assert.equal((await on).ok, true);
  assert.equal((await off).ok, true);
  assert.equal(early.ports.length, 0, "the host never starts");
  await early.stopped();
  await early.onAgain();
});

test("turning the connection off before a retry keeps it off, and an old failure does not replace a new start", async () => {
  const r = await racing();
  void r.start();
  await settle();
  r.lose(r.ports[0]);
  await settle();
  const [retry] = r.timers.pending();
  assert.equal(retry.ms, 1000);
  assert.equal((await r.send("disconnect")).ok, true);
  await r.stopped();
  await r.onAgain();

  const again = await racing();
  void again.start();
  await settle();
  const read = again.hold("get");
  again.lose(again.ports[0]);
  await settle();
  void again.send("connect");
  await settle();
  assert.equal(again.ports.length, 2);
  await read();
  assert.equal((await again.status()).state, "starting", "not failed, as the attempt before it");
  await again.ready(again.ports[1]);
  assert.equal((await again.status()).state, "connected");
  assert.deepEqual(again.timers.pending(), []);
});

test("turning the connection off while the extension starts keeps it off", async () => {
  for (const [stored, paired] of [
    [{enabled: true}, false],
    [undefined, true],
  ]) {
    const client = {id: "a".repeat(32), name: "Agent", digest: "b".repeat(64), state: "paired", createdAt: 1};
    const firefox = createFirefox({
      storage: {
        ...(stored && {"bridge.v1": stored}),
        ...(paired && {"apiClients.v1": {[client.id]: client}}),
      },
    });
    const {local} = firefox.browser.storage;
    const {get} = local;
    let release;
    const released = new Promise(resolve => {
      release = resolve;
    });
    local.get = async (...args) => {
      const answer = structuredClone(await get.apply(local, args));
      // The second one is asked only when the first has no answer.
      if (args[0] === "bridge.v1" ? stored : Array.isArray(args[0]) && args[0].includes("dataConsent.v1"))
        await released;
      return answer;
    };
    let started = 0;
    firefox.browser.runtime.connectNative = () => {
      started++;
      return fakePort();
    };
    const h = loadBackground(firefox, {globals: manualTimers().globals});
    await settle();
    await settle();
    assert.equal((await h.message("options.html", {bridge: "disconnect"})).ok, true);
    release();
    await h.idle();
    await settle();
    assert.equal(started, 0);
    assert.deepEqual(firefox.storage["bridge.v1"], {enabled: false});
  }
});

test("two failed attempts that end together leave one retry, which turning the connection off stops", async () => {
  const r = await racing();
  r.fails();
  const read = r.hold("get");
  const replies = [r.send("connect"), r.send("connect")];
  await settle();
  await read();
  await Promise.all(replies);
  assert.equal(r.timers.pending().length, 1);
  assert.equal((await r.send("disconnect")).ok, true);
  await r.stopped();
  await r.onAgain();
});

test("on and off before the extension reads what is stored keeps the connection off", async () => {
  const firefox = createFirefox();
  const {local} = firefox.browser.storage;
  const {set} = local;
  let release;
  const released = new Promise(resolve => {
    release = resolve;
  });
  local.set = async values => {
    if (values["bridge.v1"]?.enabled === false) await released;
    return set.call(local, values);
  };
  let started = 0;
  firefox.browser.runtime.connectNative = () => {
    started++;
    return fakePort();
  };
  const h = loadBackground(firefox, {globals: manualTimers().globals});
  const presses = [h.message("options.html", {bridge: "connect"}), h.message("options.html", {bridge: "disconnect"})];
  await settle();
  await settle();
  assert.deepEqual(firefox.storage["bridge.v1"], {enabled: true}, "off still waits to be saved");
  release();
  await Promise.all(presses);
  await h.idle();
  await settle();
  assert.equal(started, 0);
  assert.deepEqual(firefox.storage["bridge.v1"], {enabled: false});
});

// The same numbers for the same seed, between 0 and 1 (mulberry32).
function seeded(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

// Presses, storage, timers and the host in a random order, from the extension's start on. Whatever came before, the last
// press decides.
async function randomOrder(seed) {
  const random = seeded(seed);
  const pick = list => list[Math.floor(random() * list.length)];
  const timers = manualTimers();
  const firefox = createFirefox({storage: pick([{}, {"bridge.v1": {enabled: true}}, {"bridge.v1": {enabled: false}}])});
  const {local} = firefox.browser.storage;
  // Requests to storage about the connection that have no answer yet.
  const waiting = [];
  let direct = false;
  for (const method of ["get", "set"]) {
    const original = local[method];
    local[method] = async (...args) => {
      const keys = JSON.stringify(method === "get" ? args[0] : Object.keys(args[0]));
      if (!direct && keys.includes("bridge.v1")) await new Promise(resolve => waiting.push(resolve));
      return original.apply(local, args);
    };
  }
  const ports = [];
  const open = () => ports.filter(port => !port.disconnected && !port.gone);
  firefox.browser.runtime.connectNative = () => {
    if (random() < 0.4) throw new Error("No such native application context_tree");
    const port = fakePort();
    ports.push(port);
    return port;
  };
  const h = loadBackground(firefox, {globals: timers.globals});
  let last = firefox.storage["bridge.v1"]?.enabled ? "connect" : "disconnect";
  const press = message => {
    last = message;
    void h.message("options.html", {bridge: message});
  };
  const answer = () => waiting.splice(Math.floor(random() * waiting.length), 1)[0]?.();
  const fire = () => {
    const timer = pick(timers.pending());
    if (timer) timers.fire(timer);
  };
  const speak = () => {
    const port = pick(ports);
    if (!port) return;
    const how = random();
    if (how < 0.6) {
      port.onMessage.fire(port.greeted ? {type: "ready", protocol: 3} : {type: "hello", protocols: [3]});
      port.greeted = true;
    } else if (how < 0.8) port.onMessage.fire({type: "error", error: "No."});
    else {
      port.gone = true;
      port.onDisconnect.fire(port);
    }
  };
  const steps = [() => press("connect"), () => press("disconnect"), answer, answer, answer, fire, speak, speak];
  // Some users are faster than the extension's start.
  if (random() < 0.3) {
    press("connect");
    press("disconnect");
  }
  const count = random() * 40;
  for (let step = 0; step < count; step++) {
    pick(steps)();
    if (random() < 0.7) await new Promise(setImmediate);
  }
  const finish = async () => {
    for (let quiet = 0; quiet < 3; quiet++) {
      while (waiting.length) {
        answer();
        await new Promise(setImmediate);
        quiet = 0;
      }
      await new Promise(setImmediate);
    }
  };
  await finish();
  direct = true;
  const {state} = (await h.message("options.html", {bridge: "status"})).bridge;
  const stored = firefox.storage["bridge.v1"]?.enabled === true;
  if (last === "disconnect") {
    return state === "off" && !stored && !open().length && !timers.pending().length;
  }
  // Connected, trying, or about to try again.
  return state !== "off" && stored && (open().length === 1 || timers.pending().length === 1);
}

test("in any order of presses, storage, timers and the host, the last press decides", async () => {
  const failed = [];
  for (let seed = 1; seed <= 400; seed++) if (!(await randomOrder(seed))) failed.push(seed);
  assert.deepEqual(failed, [], "seeds");
});
