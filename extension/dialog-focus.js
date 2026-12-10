"use strict";

// Keeps Tab and Shift+Tab inside an open modal <dialog>. Firefox otherwise moves focus past the
// last control to <body>, after which the page stops responding to the keyboard.
const DialogFocus = (() => {
  const CONTROLS = "button, input, select, textarea, a[href], [tabindex]";

  function controls(dialog) {
    return [...dialog.querySelectorAll(CONTROLS)].filter(
      node => !node.disabled && node.tabIndex >= 0 && node.checkVisibility?.() !== false,
    );
  }

  function onKeydown(event, document) {
    if (event.key !== "Tab" || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
    const dialog = document.querySelector("dialog:modal");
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
