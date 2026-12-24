"use strict";

// How long after a close Firefox can still take the keyboard, for example while the next tab's page loads.
const KEYBOARD_WAIT_MS = 1000;
// When Firefox shows another tab, it takes the keyboard within this time of the switch. A longer gap means that the user
// went elsewhere.
const KEYBOARD_GAP_MS = 100;

// Runs `close`, and keeps the keyboard in this page (the sidebar or the palette) when it closes the current tab. Firefox
// then shows another tab and gives its page the keyboard, also when an extension shows that tab first and closes the
// other one later. It ignores window.focus() from the sidebar and from the popup, unless a window's opener calls it soon
// after a key press or a click. window.open() on this page itself changes nothing but its opener, which is then the page
// itself.
//
// The page can't see what the user does elsewhere, only when it loses the keyboard and when another tab shows. When these
// two are apart, or when Firefox or this page is too busy to tell, the keyboard stays where Firefox put it.
async function keepKeyboard(windowId, close) {
  if (!document.hasFocus()) return close();
  const now = () => performance.now();
  let waiting = true;
  let leftAt;
  let switchedAt;
  let answeredAt = now();
  let busyAt = -Infinity;

  // Asks Firefox for its window and returns whether it is in front. A late answer means that events can be late too.
  const ask = async () => {
    const asked = now();
    const win = await browser.windows.get(windowId).catch(() => null);
    answeredAt = now();
    if (answeredAt - asked > KEYBOARD_GAP_MS) busyAt = answeredAt;
    return win?.focused === true;
  };
  const watch = async () => {
    while (waiting) {
      await ask();
      const slept = now();
      await new Promise(resolve => setTimeout(resolve, 20));
      if (now() - slept > KEYBOARD_GAP_MS) busyAt = now();
    }
  };
  const stop = () => {
    waiting = false;
    window.removeEventListener("blur", onBlur);
    browser.tabs.onActivated.removeListener(onActivated);
  };
  const takeBack = async () => {
    if (leftAt === undefined || switchedAt === undefined) {
      setTimeout(stop, KEYBOARD_GAP_MS);
      return;
    }
    stop();
    const first = Math.min(leftAt, switchedAt);
    const last = Math.max(leftAt, switchedAt);
    if (last - first > KEYBOARD_GAP_MS || first - answeredAt > KEYBOARD_GAP_MS) return;
    // The user can have gone to another window meanwhile.
    const inFront = await ask();
    if (!inFront || first - busyAt <= KEYBOARD_GAP_MS || document.hasFocus()) return;
    window.open("", "_self").focus();
  };
  const onBlur = () => {
    leftAt = now();
    void takeBack();
  };
  // Firefox names the previous tab only when it is still open, so this is the switch that a close made. A page that asks
  // before it closes takes the keyboard without a switch, and keeps it.
  const onActivated = info => {
    if (info.windowId !== windowId || info.previousTabId !== undefined) return;
    switchedAt = now();
    void takeBack();
  };
  window.addEventListener("blur", onBlur);
  browser.tabs.onActivated.addListener(onActivated);
  void watch();
  try {
    return await close();
  } finally {
    setTimeout(stop, KEYBOARD_WAIT_MS);
  }
}
