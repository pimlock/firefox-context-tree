"use strict";

const openedDate = new Intl.DateTimeFormat(undefined, {dateStyle: "medium", timeStyle: "short"});

function ageLabel(openedAt, now) {
  const minutes = Math.max(0, Math.floor((now - openedAt) / 60000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

function updateAge(badge, now) {
  const openedAt = Number(badge.dataset.openedAt);
  const days = (now - openedAt) / 86400000;
  badge.textContent = ageLabel(openedAt, now);
  badge.dataset.age = days < 1 ? "recent" : days < 7 ? "week" : "older";
}

function hasTabAge(tab) {
  return Number.isFinite(tab.openedAt) && tab.openedAt > 0;
}

function tabAge(tab, now) {
  const badge = document.createElement("time");
  badge.className = "tab-age";
  badge.dateTime = new Date(tab.openedAt).toISOString();
  badge.dataset.openedAt = tab.openedAt;
  badge.title = `Opened ${openedDate.format(tab.openedAt)}`;
  updateAge(badge, now);
  return badge;
}
