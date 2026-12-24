"use strict";

// The web addresses in the text of a note, shared by the sidebar and the command palette.

const CLOSING_BRACKETS = {")": "(", "]": "["};

// Leaves out the punctuation of the sentence around an address, and a bracket that was opened before it.
function trimAddress(address) {
  for (;;) {
    const last = address.at(-1);
    const opening = CLOSING_BRACKETS[last];
    const unmatched = opening && address.split(last).length > address.split(opening).length;
    if (!unmatched && !/[.,;:!?'*_”’»…]/.test(last)) return address;
    address = address.slice(0, -1);
  }
}

// The note as parts in order: {text}, or {text, url} for an address.
function noteParts(note) {
  const parts = [];
  let end = 0;
  for (const {0: match, index} of note.matchAll(/\bhttps?:\/\/[^\s<>"“„«]+/gi)) {
    const text = trimAddress(match);
    if (!URL.canParse(text)) continue;
    if (index > end) parts.push({text: note.slice(end, index)});
    parts.push({text, url: new URL(text).href});
    end = index + text.length;
  }
  if (end < note.length) parts.push({text: note.slice(end)});
  return parts;
}

function noteUrls(note) {
  return [...new Set(noteParts(note ?? "").flatMap(({url}) => url ?? []))];
}

// Links in the tree are not Tab stops: its rows are, and their menu opens the links from the keyboard.
function noteText(note, tabStops) {
  const text = document.createElement("span");
  text.className = "note-text";
  for (const part of noteParts(note)) {
    if (!part.url) {
      text.append(document.createTextNode(part.text));
      continue;
    }
    const link = document.createElement("a");
    link.className = "note-link";
    link.setAttribute("href", part.url);
    link.textContent = part.text;
    link.draggable = false;
    if (!tabStops) link.tabIndex = -1;
    text.append(link);
  }
  return text;
}
