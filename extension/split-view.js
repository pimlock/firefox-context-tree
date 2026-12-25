"use strict";

// Needs i18n.js. The mark of a tab in one of Firefox's split views, shared by the sidebar and the palette: two panes, with
// the tab's own one filled. It is drawn in split-view.css.
function splitPartnerIn(tabs, tab) {
  if (!tab.splitId) return null;
  const pair = tabs.filter(other => other.splitId === tab.splitId);
  const index = pair.findIndex(other => other.tabId === tab.tabId);
  return pair.length === 2 ? {title: pair[1 - index].title, side: index ? "end" : "start"} : null;
}

function splitDescription(partner) {
  return partner ? t("splitViewWith", partner.title) : null;
}

function splitMark(partner) {
  if (!partner) return null;
  const mark = document.createElement("span");
  mark.className = "split-mark";
  mark.dataset.side = partner.side;
  mark.title = splitDescription(partner);
  mark.setAttribute("aria-hidden", "true");
  return mark;
}
