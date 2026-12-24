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
  if (operation.type === "move") return tp("eventsMove", operation.tabs, [operation.context, operation.destination]);
  if (operation.type === "close") return tp("eventsClose", operation.tabs, operation.context);
  if (operation.type === "note")
    return operation.tabs === 0 ? t("eventsContextNote", operation.context) : t("eventsNote", operation.context);
  if (operation.type === "reparent") return t("eventsReparent", operation.context);
  if (operation.type === "archive") return t("eventsArchive", operation.context);
  return t("eventsUnavailable");
}

function eventDescription(entry) {
  const operations = entry.operations ?? [];
  if (!operations.length) return t("eventsEarlierRequest");
  if (operations.length === 1) return eventOperation(operations[0]);
  if (operations.every(operation => operation.type === "note")) return tp("eventsNoteEdits", operations.length);
  if (operations.every(operation => operation.type === "reparent")) return tp("eventsParentChanges", operations.length);
  return tp("eventsMoreOperations", operations.length - 1, eventOperation(operations[0]));
}

function eventApproval(entry) {
  if (entry.approvalMode === "window")
    return entry.approvalScope === "all-clients" ? t("eventsApprovalWindowAll") : t("eventsApprovalWindowClient");
  if (entry.approvalMode === "unrestricted") return t("eventsApprovalUnrestricted");
  if (entry.approvalMode === "policy") return t("eventsApprovalPolicy");
  return entry.approvedAt ? t("eventsApprovalOnce") : t("eventsApprovalUnknown");
}

// Translates a stored failure when the background recorded its code (see errors.js).
function eventError(entry) {
  if (!entry.errorCode) return entry.error;
  const message = codedMessage(entry.errorCode, entry.errorParams, "");
  if (!message) return entry.error;
  return entry.state === "failed" ? `${message} ${codedMessage("stepMayBePartial")}` : message;
}

async function renderEvents() {
  const revision = ++eventsRevision;
  const reply = await browser.runtime.sendMessage({actionSettings: "history"});
  if (revision !== eventsRevision) return;
  if (!reply.ok) throw new Error(replyError(reply));
  const entries = reply.result;
  clearTimeout(eventsExpiry);
  const expanded = new Map([...document.getElementById("events-list").children].map(row => [row.id, row.open]));
  const labels = {
    approved: t("eventsStateApproved"),
    running: t("eventsStateRunning"),
    succeeded: t("eventsStateSucceeded"),
    failed: t("eventsStateFailed"),
    interrupted: t("eventsStateInterrupted"),
    expired: t("eventsStateExpired"),
    rejected: t("eventsStateRejected"),
  };
  const resultClasses = {
    succeeded: "event-success",
    failed: "event-failure",
    interrupted: "event-failure",
    approved: "event-waiting",
    running: "event-running",
  };
  document.getElementById("events-count").textContent = formatNumber(entries.length);
  document.getElementById("events-list").replaceChildren(
    ...entries.map(entry => {
      const row = document.createElement("details");
      row.className = "event";
      row.id = `event-${entry.id}`;
      row.open = expanded.get(row.id) ?? ["failed", "interrupted"].includes(entry.state);
      const date = entry.approvedAt ?? entry.startedAt;
      const summary = document.createElement("summary");
      const topline = eventText("span", "", "event-topline");
      topline.append(
        eventText("span", labels[entry.state] ?? entry.state, `event-result ${resultClasses[entry.state] ?? ""}`),
      );
      if (date) {
        const time = eventText("time", formatDate(new Date(date)));
        time.title = formatRelativeTime(new Date(date).getTime());
        time.dateTime = date;
        topline.append(time);
      }
      summary.append(
        topline,
        eventText("span", eventDescription(entry), "event-title"),
        eventText("span", tp("eventsProgress", entry.total, formatNumber(entry.completed)), "event-progress"),
      );
      row.append(summary);
      const body = eventText("div", "", "event-body");
      if (entry.error) body.append(eventText("p", eventError(entry), "event-error"));
      if (entry.warning) {
        const warning = entry.state === "running" ? codedMessage("executionStarted", [], entry.warning) : entry.warning;
        body.append(eventText("p", warning, "event-error event-warning"));
      }
      if (entry.lostContainers) {
        body.append(eventText("p", tp("containersLost", entry.lostContainers), "event-error event-warning"));
      }
      if (entry.droppedTabs) {
        body.append(eventText("p", tp("eventsDroppedTabs", entry.droppedTabs), "event-error event-warning"));
      }
      body.append(eventText("h3", t("eventsRequestedChanges")));
      const operations = eventText("ol", "", "event-operations");
      for (const operation of entry.operations ?? []) operations.append(eventText("li", eventOperation(operation)));
      if (operations.children.length) body.append(operations);
      else body.append(eventText("p", t("eventsNoDetails")));
      const metadata = eventText("dl", "", "event-metadata");
      const field = (label, value) => {
        const group = document.createElement("div");
        group.append(eventText("dt", label), eventText("dd", value));
        metadata.append(group);
      };
      const fullDate = value => formatDate(new Date(value), {dateStyle: "medium", timeStyle: "medium"});
      if (entry.client) field(t("eventsClient"), entry.client);
      field(t("eventsApprovalMethod"), eventApproval(entry));
      if (entry.approvedAt) field(t("eventsApproved"), fullDate(entry.approvedAt));
      if (entry.startedAt) field(t("eventsStarted"), fullDate(entry.startedAt));
      if (entry.finishedAt) field(t("eventsFinished"), fullDate(entry.finishedAt));
      body.append(metadata, eventText("p", t("eventsRequestId", entry.id), "event-id"));
      row.append(body);
      return row;
    }),
  );
  document.getElementById("events-status").textContent = entries.length ? "" : t("eventsEmpty");
  const expiries = entries.filter(entry => entry.state === "approved").map(entry => entry.expiresAt);
  if (expiries.length) eventsExpiry = setTimeout(refreshEvents, Math.max(0, Math.min(...expiries) - Date.now()));
}

function refreshEvents() {
  return renderEvents().catch(error => {
    document.getElementById("events-status").textContent = error.message;
  });
}

browser.storage.onChanged.addListener(changes => {
  if (changes["actionAccess.v1"] || changes["actionReceipts.v1"] || changes["apiActions.v1"]) refreshEvents();
});
refreshEvents();

// Following the link would change this tab, and with it the context's action snapshot.
async function reviewPending(event) {
  if (event.button === 2) return;
  event.preventDefault();
  try {
    const reply = await browser.runtime.sendMessage({approvalScreen: "open"});
    if (!reply.ok) throw new Error(replyError(reply));
  } catch (error) {
    document.getElementById("events-status").textContent = error.message;
  }
}
const reviewLink = document.getElementById("events-review");
reviewLink.onclick = reviewPending;
reviewLink.onauxclick = reviewPending;
