"use strict";

const $ = id => document.getElementById(id);
const dayFormat = new Intl.DateTimeFormat(undefined, {month: "short", day: "numeric"});
const numberFormat = new Intl.NumberFormat();
let analyticsRevision = 0;
let midnightRefresh;

function analyticsBar(label, count, max) {
  const row = document.createElement("li");
  const name = document.createElement("span");
  name.textContent = label;
  const track = document.createElement("span");
  track.className = "analytics-track";
  track.setAttribute("aria-hidden", "true");
  const bar = document.createElement("span");
  bar.style.width = `${count / max * 100}%`;
  track.append(bar);
  const value = document.createElement("span");
  value.textContent = numberFormat.format(count);
  value.className = "analytics-value";
  row.append(name, track, value);
  return row;
}

async function refreshAnalytics() {
  const revision = ++analyticsRevision;
  try {
    const counts = await readAnalytics();
    if (revision !== analyticsRevision) return;
    const today = new Date();
    const totals = new Map();
    const daily = analyticsDates(Number($("analytics-range").value), today).map(date => {
      let total = 0;
      for (const [action, count] of Object.entries(counts[analyticsDayKey(date)] ?? {})) {
        if (!ANALYTICS_ACTIONS.has(action) || !Number.isSafeInteger(count) || count <= 0) continue;
        totals.set(action, (totals.get(action) ?? 0) + count);
        total += count;
      }
      return [dayFormat.format(date), total];
    });
    const ranked = Array.from(totals, ([action, count]) => [ANALYTICS_ACTIONS.get(action), count])
      .sort(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b));
    const total = daily.reduce((sum, [, count]) => sum + count, 0);
    const summary = `${numberFormat.format(total)} ${total === 1 ? "action" : "actions"} recorded`;
    if ($("analytics-total").textContent !== summary) $("analytics-total").textContent = summary;
    const busiestDay = Math.max(1, ...daily.map(([, count]) => count));
    $("analytics-daily").replaceChildren(...daily.map(([label, count]) => analyticsBar(label, count, busiestDay)));
    $("analytics-actions").replaceChildren(...ranked.map(([label, count]) => analyticsBar(label, count, ranked[0][1])));
    $("analytics-empty").hidden = ranked.length > 0;
    $("analytics-status").textContent = "";
    $("analytics-results").hidden = false;
    clearTimeout(midnightRefresh);
    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
    midnightRefresh = setTimeout(refreshAnalytics, tomorrow - today);
  } catch {
    if (revision !== analyticsRevision) return;
    $("analytics-total").textContent = "";
    $("analytics-results").hidden = true;
    $("analytics-status").textContent = "Could not load action analytics.";
  }
}

$("analytics-range").addEventListener("change", refreshAnalytics);
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[ANALYTICS_KEY]) refreshAnalytics();
});
refreshAnalytics();
