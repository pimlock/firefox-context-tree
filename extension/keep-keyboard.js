"use strict";

// When Firefox shows another tab, it takes the keyboard within this time of the switch. A longer gap means that the user
// went elsewhere.
const KEYBOARD_GAP_MS = 30;
// A switch that comes later after the start of the close can find the user elsewhere already. A page that closes slowly
// needs longer, so the keyboard then goes to the next page.
const KEYBOARD_WAIT_MS = 250;
// Firefox needs longer to take the keyboard for a tab that it reopens, and nothing shows when the user leaves in between.
// So the keyboard comes back within this time of the key press, before the user can have pressed another one, or not at all.
const KEYBOARD_REOPEN_MS = 120;
// An answer that takes longer means that Firefox or this page is too busy to tell when things happened.
const KEYBOARD_BUSY_MS = 100;

// Runs `close`, and keeps the keyboard in this page (the sidebar or the palette) when it closes the current tab. Firefox
// then shows another tab and gives its page the keyboard, also when an extension shows that tab first and closes the
// other one later. It ignores window.focus() from the sidebar and from the popup, unless a window's opener calls it soon
// after a key press or a click. window.open() on this page itself changes nothing but its opener, which is then the page
// itself.
//
// With `reopenedId`, the stable ID of a tab that was current when it closed, `close` reopens that tab instead, and the
// keyboard comes back when Firefox shows it.
//
// The page can't see what the user does elsewhere, only when it loses the keyboard and when another tab shows. When these
// two are apart, or when Firefox or this page is too busy to tell, the keyboard stays where Firefox put it.
async function keepKeyboard(windowId, close, reopenedId) {
  if (!document.hasFocus()) return close();
  const now = () => performance.now();
  let waiting = true;
  let leftAt;
  let switchedAt;
  let shownId;
  const began = now();
  let answeredAt = began;
  let busyAt = -Infinity;

  // Asks Firefox for its window and returns whether it is in front. A late answer means that events can be late too.
  const ask = async () => {
    const asked = now();
    const win = await browser.windows.get(windowId).catch(() => null);
    answeredAt = now();
    if (answeredAt - asked > KEYBOARD_BUSY_MS) busyAt = answeredAt;
    return win?.focused === true;
  };
  const watch = async () => {
    while (waiting) {
      await ask();
      const slept = now();
      await new Promise(resolve => setTimeout(resolve, 20));
      if (now() - slept > KEYBOARD_BUSY_MS) busyAt = now();
    }
  };
  const stop = () => {
    waiting = false;
    window.removeEventListener("blur", onBlur);
    browser.tabs.onActivated.removeListener(onActivated);
  };
  // The user can also have opened or shown another tab.
  const isReopened = () =>
    browser.runtime.sendMessage({stableIdOf: shownId}).then(
      id => id === reopenedId,
      () => false,
    );
  const takeBack = async () => {
    if (leftAt === undefined || switchedAt === undefined) {
      setTimeout(stop, KEYBOARD_GAP_MS);
      return;
    }
    stop();
    const first = Math.min(leftAt, switchedAt);
    const last = Math.max(leftAt, switchedAt);
    if (last - first > KEYBOARD_GAP_MS || switchedAt - began > KEYBOARD_WAIT_MS) return;
    if (first - answeredAt > KEYBOARD_BUSY_MS) return;
    // The user can have gone to another window meanwhile.
    const [inFront, isExpected] = await Promise.all([ask(), reopenedId === undefined || isReopened()]);
    if (reopenedId !== undefined) {
      // The user can have gone to another tab since.
      const [current] = await browser.tabs.query({windowId, active: true}).catch(() => []);
      if (current?.id !== shownId) return;
    }
    if (now() - began > (reopenedId === undefined ? KEYBOARD_WAIT_MS : KEYBOARD_REOPEN_MS)) return;
    if (!inFront || !isExpected || first - busyAt <= KEYBOARD_BUSY_MS || document.hasFocus()) return;
    window.open("", "_self").focus();
  };
  const onBlur = () => {
    leftAt = now();
    void takeBack();
  };
  // Firefox names the previous tab only when it is still open, so this is the switch that a close made. A page that asks
  // before it closes takes the keyboard without a switch, and keeps it. When a tab reopens, the previous one is open.
  const onActivated = info => {
    if (info.windowId !== windowId || (info.previousTabId === undefined) !== (reopenedId === undefined)) return;
    switchedAt = now();
    shownId = info.tabId;
    void takeBack();
  };
  window.addEventListener("blur", onBlur);
  browser.tabs.onActivated.addListener(onActivated);
  void watch();
  setTimeout(stop, KEYBOARD_WAIT_MS + KEYBOARD_GAP_MS);
  return close();
}
