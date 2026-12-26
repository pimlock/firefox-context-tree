"use strict";

// Says in a question which saved tabs go when a window is parked that is older than its context.

const PARK_LOSS_TITLES = 5;

// `tabs` ({title}) fill the box, which stays away without any. A dialog reads it aloud with aria-describedby, also while it
// is hidden, so it is emptied then. `open` runs when the user would rather have the tabs back. `isOlder`: the window is
// surely older than what is saved, so the pages in its other tabs are too.
function showParkLoss(box, tabs, isOlder, open) {
  box.hidden = !tabs.length;
  box.replaceChildren();
  if (!tabs.length) return;
  const make = (name, text) => Object.assign(document.createElement(name), {textContent: text});
  const list = document.createElement("ul");
  for (const {title} of tabs.slice(0, PARK_LOSS_TITLES)) {
    const item = make("li", plainText(title));
    item.dir = "auto";
    list.append(item);
  }
  const rest = tabs.length - PARK_LOSS_TITLES;
  if (rest > 0) list.append(make("li", tp("paletteMore", rest)));
  const button = make("button", tp("openMissingTabs", tabs.length));
  button.type = "button";
  button.onclick = open;
  const text = tp("parkDropsTabs", tabs.length);
  box.append(make("p", isOlder ? `${text} ${t("parkReplacesPages")}` : text), list, button);
}

// What archiving an open context does. `windows`: how many it has.
function archiveHint(windows = 1) {
  if (windows < 2) return t("archiveHintOpen");
  return windows === 2 ? t("archiveHintBoth") : tp("archiveHintWindows", windows);
}

// The answer for the background: the tabs that the user saw and agreed to lose.
const parkLossParams = tabs => (tabs.length ? {drops: tabs.map(tab => tab.id)} : {});
