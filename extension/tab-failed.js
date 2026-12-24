"use strict";

// Needs i18n.js. The mark of a tab whose page failed to load, shared by the sidebar, the palette and Your tabs. The tab shows the
// page's earlier title, so only the mark tells of the failure. It is drawn in tab-failed.css.
function failedMark(tab) {
  if (!tab.failed) return null;
  const mark = document.createElement("span");
  mark.className = "failed-mark";
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-label", t("tabFailed"));
  mark.title = t("tabFailedTitle");
  return mark;
}

function withFailure(tab, name) {
  return tab.failed ? t("tabFailedName", name) : name;
}
