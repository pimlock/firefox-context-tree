"use strict";

// Keeps Tab and Shift+Tab inside an open modal <dialog>. Firefox otherwise lets focus leave the
// last control for the browser UI, and with macOS's default keyboard settings Tab skips buttons,
// so a confirmation's buttons could not be reached from the keyboard.
const DialogFocus = (() => {
  const CONTROLS = "button, input, select, textarea, a[href], [tabindex]";

  function controls(dialog) {
    return [...dialog.querySelectorAll(CONTROLS)].filter(node =>
      !node.disabled && node.tabIndex >= 0 && node.checkVisibility?.() !== false);
  }

  function onKeydown(event, document) {
    if (event.key !== "Tab" || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
    const dialog = document.querySelector("dialog[open]");
    if (!dialog) return;
    const items = controls(dialog);
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement);
    const step = event.shiftKey ? -1 : 1;
    const next = index < 0 ? (event.shiftKey ? items.length - 1 : 0) : (index + step + items.length) % items.length;
    items[next].focus();
  }

  function install(document) {
    document.addEventListener("keydown", event => onKeydown(event, document));
  }

  return {install};
})();

if (typeof module === "object" && module.exports) module.exports = DialogFocus;
else DialogFocus.install(document);
