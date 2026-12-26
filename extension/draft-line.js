"use strict";

// The line below a field that says that its text is not saved, or offers a draft. The palette and the sidebar share it.

// Shows the text of `draft` in `input`, and what is typed there becomes the draft. An Enter that comes too early does
// nothing. `changed` runs after a button of the
// line changed the text.
function editDraft(input, line, draft, changed = () => {}) {
  const show = () => showDraftLine(line, draft, refill);
  const refill = () => {
    input.value = draft.text;
    show();
    changed();
    input.focus();
  };
  input.value = draft.text;
  input.onkeydown = event => {
    if (event.key !== "Enter" || event.isComposing || !draft.isTooEarly(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  input.onpointerdown = () => draft.seen();
  show();
  return () => {
    draft.typed(input.value);
    show();
  };
}

// Says in `line` that the text in the field is not saved, or offers the draft that is not in it. `changed` runs after a
// button changed the field's text.
function showDraftLine(line, draft, changed) {
  const button = (label, run) => {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    element.onclick = () => {
      run();
      changed();
    };
    return element;
  };
  line.hidden = !draft.isUnsaved && draft.offered === null;
  line.replaceChildren();
  if (line.hidden) return;
  const text = document.createElement("span");
  text.textContent = text.title = draftText(draft);
  line.append(text);
  if (draft.offered !== null) line.append(button(t("draftUse"), () => draft.use()));
  line.append(button(t("draftDiscard"), () => draft.discard()));
}

function draftText({isUnsaved, offered}) {
  if (offered !== null) return t("draftOffered", offered.replace(/\s+/g, " ").trim().slice(0, 200));
  return isUnsaved ? t("draftRestored") : "";
}
