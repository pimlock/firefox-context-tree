"use strict";

let eventsExpiry;
let eventsRevision = 0;

function eventText(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function eventOperation(operation) {
  const tabs = `${operation.tabs} ${operation.tabs === 1 ? "tab" : "tabs"}`;
  if (operation.type === "move") return `Move ${tabs} from "${operation.context}" to "${operation.destination}"`;
  if (operation.type === "close") return `Close ${tabs} in "${operation.context}"`;
  if (operation.type === "note") return `Edit a tab note in "${operation.context}"`;
  if (operation.type === "reparent") return `Change a tab's parent in "${operation.context}"`;
  return "Action details unavailable";
}

function eventDescription(entry) {
  const operations = entry.operations ?? [];
  if (!operations.length) return "Earlier action request";
  if (operations.length === 1) return eventOperation(operations[0]);
  if (operations.every(operation => operation.type === "note")) return `${operations.length} tab note edits`;
  if (operations.every(operation => operation.type === "reparent")) return `${operations.length} tab parent changes`;
  return `${eventOperation(operations[0])} + ${operations.length - 1} more ${operations.length === 2 ? "operation" : "operations"}`;
}

function eventApproval(entry) {
  if (entry.approvalMode === "window") return entry.approvalScope === "all-clients"
    ? "Five-minute automatic approval for all local clients"
    : "Five-minute automatic approval for an authorized client";
  if (entry.approvalMode === "unrestricted") return "Automatic approval, prompts disabled";
  return entry.approvedAt ? "Approved once in Firefox" : "Approval method unavailable for this older request";
}

async function renderEvents() {
  const revision = ++eventsRevision;
  const reply = await browser.runtime.sendMessage({actionSettings: "history"});
  if (revision !== eventsRevision) return;
  if (!reply.ok) throw new Error(reply.error);
  const entries = reply.result;
  clearTimeout(eventsExpiry);
  const expanded = new Map([...document.getElementById("events-list").children].map(row => [row.id, row.open]));
  const labels = {
    approved: "Approved, awaiting execution", running: "Executing", succeeded: "Succeeded",
    failed: "Failed", interrupted: "Interrupted", expired: "Approval expired", rejected: "Approval revoked",
  };
  const resultClasses = {succeeded: "event-success", failed: "event-failure", interrupted: "event-failure",
    approved: "event-waiting", running: "event-running"};
  document.getElementById("events-count").textContent = String(entries.length);
  document.getElementById("events-list").replaceChildren(...entries.map(entry => {
    const row = document.createElement("details");
    row.className = "event";
    row.id = `event-${entry.id}`;
    row.open = expanded.get(row.id) ?? ["failed", "interrupted"].includes(entry.state);
    const date = entry.approvedAt ?? entry.startedAt;
    const summary = document.createElement("summary");
    const topline = eventText("span", "", "event-topline");
    topline.append(eventText("span", labels[entry.state] ?? entry.state, `event-result ${resultClasses[entry.state] ?? ""}`));
    if (date) {
      const time = eventText("time", new Date(date).toLocaleString([], {dateStyle: "medium", timeStyle: "short"}));
      time.dateTime = date;
      topline.append(time);
    }
    summary.append(topline, eventText("span", eventDescription(entry), "event-title"),
      eventText("span", `${entry.completed} of ${entry.total} ${entry.total === 1 ? "step" : "steps"} verified complete.`, "event-progress"));
    row.append(summary);
    const body = eventText("div", "", "event-body");
    if (entry.error) body.append(eventText("p", entry.error, "event-error"));
    if (entry.warning) body.append(eventText("p", entry.warning, "event-error event-warning"));
    body.append(eventText("h3", "Requested changes"));
    const operations = eventText("ol", "", "event-operations");
    for (const operation of entry.operations ?? []) operations.append(eventText("li", eventOperation(operation)));
    if (operations.children.length) body.append(operations);
    else body.append(eventText("p", "Operation details were not retained for this older request."));
    const metadata = eventText("dl", "", "event-metadata");
    const field = (label, value) => {
      const group = document.createElement("div");
      group.append(eventText("dt", label), eventText("dd", value));
      metadata.append(group);
    };
    field("Approval method", eventApproval(entry));
    if (entry.approvedAt) field("Approved", new Date(entry.approvedAt).toLocaleString());
    if (entry.startedAt) field("Execution started", new Date(entry.startedAt).toLocaleString());
    if (entry.finishedAt) field("Execution finished", new Date(entry.finishedAt).toLocaleString());
    body.append(metadata, eventText("p", `Request: ${entry.id}`, "event-id"));
    row.append(body);
    return row;
  }));
  document.getElementById("events-status").textContent = entries.length ? "" : "No approved actions recorded.";
  const expiries = entries.filter(entry => entry.state === "approved").map(entry => entry.expiresAt);
  if (expiries.length) eventsExpiry = setTimeout(refreshEvents, Math.max(0, Math.min(...expiries) - Date.now()));
}

function refreshEvents() {
  return renderEvents().catch(error => { document.getElementById("events-status").textContent = error.message; });
}

browser.storage.onChanged.addListener(changes => {
  if (changes["actionAccess.v1"] || changes["actionReceipts.v1"]) refreshEvents();
});
refreshEvents();
