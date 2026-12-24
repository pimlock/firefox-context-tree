"use strict";

// How long after a close Firefox can still take the keyboard, for example while the next tab's page loads.
const KEYBOARD_WAIT_MS = 1000;

// Runs `close`, and keeps the keyboard in this page (the sidebar or the palette) when it closes the current tab. Firefox
// then shows another tab and gives its page the keyboard, also when an extension shows that tab first and closes the
// other one later. It ignores window.focus() from the sidebar and from the popup, unless a window's opener calls it soon
// after a key press or a click. window.open() on this page itself changes nothing but its opener, which is then the page
// itself.
async function keepKeyboard(windowId, close) {
  if (!document.hasFocus()) return close();
  let left = false;
  let switched = false;
  const takeBack = async () => {
    if (!left || !switched) return;
    stop();
    const win = await browser.windows.get(windowId).catch(() => null);
    // The user can have gone to another window meanwhile.
    if (win?.focused && !document.hasFocus()) window.open("", "_self").focus();
  };
  const onBlur = () => {
    left = true;
    void takeBack();
  };
  // Firefox names the previous tab only when it is still open, so this is the switch that a close made. A page that asks
  // before it closes takes the keyboard without a switch, and keeps it.
  const onActivated = info => {
    if (info.windowId !== windowId || info.previousTabId !== undefined) return;
    switched = true;
    void takeBack();
  };
  const stop = () => {
    window.removeEventListener("blur", onBlur);
    browser.tabs.onActivated.removeListener(onActivated);
  };
  window.addEventListener("blur", onBlur);
  browser.tabs.onActivated.addListener(onActivated);
  try {
    return await close();
  } finally {
    setTimeout(stop, KEYBOARD_WAIT_MS);
  }
}
