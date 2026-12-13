"use strict";

// Needs i18n.js. A speaker for a tab that plays sound or is muted, shared by sidebar rows and palette results.
// The icon is drawn in tab-audio.css from data-muted.
function audioState(tab) {
  return tab.muted ? "true" : tab.audible ? "false" : null;
}

function audioIcon(tab, cached) {
  const muted = audioState(tab);
  if (muted === null) return null;
  const icon = cached ?? document.createElement("span");
  icon.className = "audio-icon";
  icon.setAttribute("aria-hidden", "true");
  if (icon.dataset.muted !== muted) icon.dataset.muted = muted;
  return icon;
}

function audioDescription(tab) {
  return tab.muted ? t("sidebarMutedAudio") : tab.audible ? t("sidebarPlayingAudio") : null;
}
