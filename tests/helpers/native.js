"use strict";

// The native host's side of Firefox native messaging, for driving the extension the way the context-tree host
// does: the protocol 3 handshake, then client requests relayed as tickets (api/README.md, "Transport").

const {createHash, randomBytes} = require("node:crypto");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const SchemaCheck = require("../../extension/schema-check.js");
const {FakeEvent, settle} = require("./firefox");

const schema = JSON.parse(readFileSync(join(__dirname, "..", "..", "api", "v3.schema.json"), "utf8"));
const plain = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

function fakePort() {
  const port = {
    error: null,
    sent: [],
    disconnected: false,
    onMessage: new FakeEvent(),
    onDisconnect: new FakeEvent(),
    watchers: new Set(),
    postMessage: message => {
      const frame = plain(message);
      port.sent.push(frame);
      for (const watch of port.watchers) watch(frame);
    },
    disconnect: () => {
      port.disconnected = true;
    },
    // The next frame the extension sends that matches, including one already sent.
    next: (match, from = 0) =>
      new Promise(resolve => {
        const found = port.sent.slice(from).find(match);
        if (found) return resolve(found);
        const watch = frame => {
          if (!match(frame)) return;
          port.watchers.delete(watch);
          resolve(frame);
        };
        port.watchers.add(watch);
      }),
  };
  return port;
}

// A paired client's credentials: the token it keeps, and the digest it sends to pair.
function credentials() {
  const token = randomBytes(32).toString("hex");
  return {token, digest: createHash("sha256").update(token).digest("hex")};
}

const ticketId = () => randomBytes(16).toString("hex");

// Checks a reply against the schema: the envelope, then the method's result definition.
function schemaErrors(method, response) {
  const errors = SchemaCheck.errors(schema, "Response", response);
  if (response.ok === true) {
    const definition = schema.methods[method].result.$ref.replace("#/$defs/", "");
    errors.push(...SchemaCheck.errors(schema, definition, response.result));
  }
  return errors;
}

// Connects the extension (h from loadBackground) to a fake host that completes the protocol 3 handshake.
async function connectHost(firefox, h, {protocols = [3]} = {}) {
  const port = fakePort();
  firefox.browser.runtime.connectNative = () => port;
  const connected = h.call("connectBridge");
  port.onMessage.fire({type: "hello", protocols, hostVersion: "1.0.0"});
  const accept = await port.next(frame => frame.type === "accept");
  port.onMessage.fire({type: "ready", protocol: accept.protocol});
  const reply = plain(await connected);
  let sequence = 0;

  // Sends one client request and resolves with {response, progress}, as the host would relay them.
  async function request(method, params = {}, {auth, ticket = ticketId(), id = `r${++sequence}`} = {}) {
    const from = port.sent.length;
    port.onMessage.fire({
      type: "request",
      ticket,
      request: {v: 3, id, method, ...(auth && {auth}), params},
    });
    const final = await port.next(frame => frame.type === "response" && frame.ticket === ticket, from);
    const progress = port.sent
      .slice(from)
      .filter(frame => frame.type === "progress" && frame.ticket === ticket)
      .map(frame => frame.progress);
    return {response: final.response, progress};
  }

  // Starts a request without waiting for its reply, for requests that wait for approval.
  function start(method, params = {}, options = {}) {
    const ticket = options.ticket ?? ticketId();
    const from = port.sent.length;
    const reply = request(method, params, {...options, ticket});
    return {
      ticket,
      reply,
      progress: () => port.next(frame => frame.type === "progress" && frame.ticket === ticket, from),
      cancel: () => port.onMessage.fire({type: "cancel", ticket}),
    };
  }

  // A client with its own token, as the context-tree CLI or MCP server would be.
  function client(name, {write = false} = {}) {
    const {token, digest} = credentials();
    const call = async (method, params = {}) => {
      const {response, progress} = await request(method, params, {auth: token});
      return {...response, progress};
    };
    return {
      name,
      token,
      digest,
      call,
      start: (method, params = {}) => start(method, params, {auth: token}),
      pair: async () => (await request("client.pair", {name, digest, ...(write && {write: true})})).response,
    };
  }

  await settle();
  return {port, reply, accept, request, start, client};
}

module.exports = {fakePort, credentials, connectHost, schemaErrors, schema, ticketId};
