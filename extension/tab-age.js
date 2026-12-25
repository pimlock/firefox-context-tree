"use strict";

// Needs i18n.js.
const openedDate = new Intl.DateTimeFormat(uiLanguage, {dateStyle: "medium", timeStyle: "short"});
const ageUnits = Object.fromEntries(
  ["minute", "hour", "day"].map(unit => [
    unit,
    new Intl.NumberFormat(uiLanguage, {style: "unit", unit, unitDisplay: "narrow"}),
  ]),
);

// A compact age such as "5m", "3h" or "2d" in the UI language.
function ageLabel(openedAt, now) {
  const minutes = Math.max(0, Math.floor((now - openedAt) / 60000));
  if (minutes < 1) return t("ageNow");
  if (minutes < 60) return ageUnits.minute.format(minutes);
  if (minutes < 1440) return ageUnits.hour.format(Math.floor(minutes / 60));
  return ageUnits.day.format(Math.floor(minutes / 1440));
}

// The badges of a tab opened 5 minutes and 2 days ago, for describing the format with what the badges show.
function ageExamples(now = Date.now()) {
  return [ageLabel(now - 5 * 60000, now), ageLabel(now - 2 * 86400000, now)];
}

function updateAge(badge, now) {
  const openedAt = Number(badge.dataset.openedAt);
  const days = (now - openedAt) / 86400000;
  badge.textContent = ageLabel(openedAt, now);
  badge.dataset.age = days < 1 ? "recent" : days < 7 ? "week" : "older";
  badge.title = t("tabOpenedAtAgo", [openedDate.format(openedAt), formatRelativeTime(openedAt, now)]);
}

function hasTabAge(tab) {
  return Number.isFinite(tab.openedAt) && tab.openedAt > 0;
}

// "Opened Jan 1, 2026, 9:30 AM"
function openedLabel(openedAt) {
  return t("tabOpenedAt", openedDate.format(openedAt));
}

// Whether a time is in the future: the computer's clock was ahead then, or is behind now. Nobody can tell which, so what
// is stored stays, and is right again with the clock. A few seconds are no reason to doubt it.
function isAhead(time, now = Date.now()) {
  return time > now + 60000;
}

// "Last viewed Jan 1, 2026, 9:30 AM", or null for the tab being viewed now and for a time in the future.
function lastViewedLabel(tab) {
  return !tab.active && tab.lastUsedAt > 0 && !isAhead(tab.lastUsedAt)
    ? t("tabLastViewedAt", openedDate.format(tab.lastUsedAt))
    : null;
}

function tabAge(tab, now) {
  const badge = document.createElement("time");
  badge.className = "tab-age";
  badge.dateTime = new Date(tab.openedAt).toISOString();
  badge.dataset.openedAt = tab.openedAt;
  updateAge(badge, now);
  return badge;
}

const TabAgePreference = {
  key: "sidebarShowTabAge.v1",
  async load() {
    return (await browser.storage.local.get(this.key))[this.key] !== false;
  },
  async set(shown) {
    await browser.storage.local.set({[this.key]: shown});
    return shown;
  },
};
