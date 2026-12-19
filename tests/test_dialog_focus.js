"use strict";

// Modal dialogs (palette delete/close confirmation, sidebar note, rename, and park dialogs) keep
// Tab and Shift+Tab inside the dialog instead of letting focus escape to the browser UI.
const assert = require("node:assert/strict");
const {readFileSync, readdirSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const DialogFocus = require("../extension/dialog-focus.js");

function fakeDocument() {
  const listeners = [];
  const document = {
    activeElement: null,
    addEventListener: (type, listener) => listeners.push({type, listener}),
    querySelector: selector => {
      if (selector === "dialog:modal") return document.dialog?.modal ? document.dialog : null;
      return selector === "dialog[open]" ? (document.dialog ?? null) : null;
    },
  };
  document.body = {tagName: "BODY"};
  document.activeElement = document.body;
  const control = (name, extra = {}) => ({
    name,
    tabIndex: 0,
    disabled: false,
    checkVisibility: () => true,
    focus() {
      document.activeElement = this;
    },
    ...extra,
  });
  const press = (key, extra = {}) => {
    let prevented = false;
    const event = {
      key,
      target: document.activeElement,
      preventDefault: () => {
        prevented = true;
      },
      ...extra,
    };
    for (const {type, listener} of listeners) if (type === "keydown") listener(event);
    return prevented;
  };
  const openDialog = (controls, {modal = true} = {}) => {
    document.dialog = {
      open: true,
      modal,
      contains: node => controls.includes(node),
      querySelectorAll: () => controls,
    };
  };
  return {document, control, press, openDialog, focused: () => document.activeElement.name};
}

function installed() {
  const page = fakeDocument();
  DialogFocus.install(page.document);
  return page;
}

test("Tab and Shift+Tab cycle through a modal dialog's controls and never leave it", () => {
  const page = installed();
  const cancel = page.control("cancel");
  const confirm = page.control("confirm");
  page.openDialog([cancel, confirm]);
  cancel.focus();

  assert.equal(page.press("Tab"), true);
  assert.equal(page.focused(), "confirm");
  page.press("Tab");
  assert.equal(page.focused(), "cancel");
  page.press("Tab", {shiftKey: true});
  assert.equal(page.focused(), "confirm");
  page.press("Tab", {shiftKey: true});
  assert.equal(page.focused(), "cancel");
});

test("Tab skips disabled, hidden, and untabbable controls", () => {
  const page = installed();
  const field = page.control("field");
  const disabled = page.control("disabled", {disabled: true});
  const hidden = page.control("hidden", {checkVisibility: () => false});
  const untabbable = page.control("untabbable", {tabIndex: -1});
  const save = page.control("save");
  page.openDialog([field, disabled, hidden, untabbable, save]);
  field.focus();

  page.press("Tab");
  assert.equal(page.focused(), "save");
  page.press("Tab");
  assert.equal(page.focused(), "field");
});

test("Tab brings focus that ended up outside back into the open dialog", () => {
  const page = installed();
  const cancel = page.control("cancel");
  const confirm = page.control("confirm");
  page.openDialog([cancel, confirm]);

  page.press("Tab");
  assert.equal(page.focused(), "cancel");
  page.document.activeElement = page.document.body;
  page.press("Tab", {shiftKey: true});
  assert.equal(page.focused(), "confirm");
});

test("without an open dialog, or with modifiers, Tab keeps its default behavior", () => {
  const page = installed();
  assert.equal(page.press("Tab"), false);

  const cancel = page.control("cancel");
  page.openDialog([cancel, page.control("confirm")]);
  cancel.focus();
  assert.equal(page.press("Tab", {ctrlKey: true}), false);
  assert.equal(page.press("Tab", {altKey: true}), false);
  assert.equal(page.press("Tab", {metaKey: true}), false);
  assert.equal(page.press("Enter"), false);
  assert.equal(page.press("Tab", {defaultPrevented: true}), false);
  assert.equal(page.focused(), "cancel");
});

test("a non-modal open dialog does not trap Tab", () => {
  const page = installed();
  const cancel = page.control("cancel");
  page.openDialog([cancel, page.control("confirm")], {modal: false});
  cancel.focus();

  assert.equal(page.press("Tab"), false);
  assert.equal(page.focused(), "cancel");
});

test("every page with a modal dialog loads the focus trap", () => {
  const extension = join(__dirname, "../extension");
  const pages = readdirSync(extension)
    .filter(file => file.endsWith(".html"))
    .filter(file => readFileSync(join(extension, file), "utf8").includes("<dialog"));
  assert.ok(pages.includes("contexts.html") && pages.includes("sidebar.html"));
  for (const page of pages) {
    assert.match(readFileSync(join(extension, page), "utf8"), /<script src="dialog-focus\.js" defer><\/script>/, page);
  }
});
