"use strict";

// Search matching shared by the command palette, Settings, and the sidebar's search and Move to… dialog.
// Items carry a lowercase `haystack` and a display `label`.
const SearchMatch = (() => {
  const POLISH = {ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z"};
  // One Polish letter, or the two characters that some systems write it with. ł is always one.
  const POLISH_LETTER = /[ąćęłńóśźż]|[ae]\u0328|[cnosz]\u0301|z\u0307/g;
  // What can get shorter or longer when text is lowercased or folded.
  const RESIZED = /İ|[ae]\u0328|[cnosz]\u0301|z\u0307/gi;

  const lower = text => text.toLowerCase();

  // Lowercase text with Polish letters replaced by plain ones. Letters of other languages stay as they are.
  function fold(text) {
    return lower(text).replace(POLISH_LETTER, letter => POLISH[letter] ?? letter[0]);
  }

  function terms(query) {
    return lower(query.trim()).split(/\s+/).filter(Boolean);
  }

  // Matches as typed come first, in the order they would have without folding. With `sortByStart`, a label that is the
  // whole query goes before one that starts with it, and that one before a label that starts with the first word.
  function filter(list, query, sortByStart = false) {
    const words = terms(query);
    if (!words.length) return list;
    const folded = words.map(fold);
    const typed = [];
    const similar = [];
    for (const item of list) {
      if (words.every(word => item.haystack.includes(word))) {
        typed.push(item);
      } else {
        const haystack = fold(item.haystack);
        if (folded.every(word => haystack.includes(word))) similar.push(item);
      }
    }
    if (sortByStart) {
      const byStart = convert => {
        const [whole, first] = [words.join(" "), words[0]].map(convert);
        const rank = ({label}) => {
          const text = convert(label);
          return text === whole ? 3 : text.startsWith(whole) ? 2 : Number(text.startsWith(first));
        };
        return (a, b) => rank(b) - rank(a);
      };
      typed.sort(byStart(lower));
      similar.sort(byStart(fold));
    }
    return [...typed, ...similar];
  }

  // Maps a range of `convert(text)` back to `text`.
  function originalRange(text, convert, start, end) {
    let from = start;
    let to = end;
    let shift = 0;
    for (const {0: piece, index} of text.matchAll(RESIZED)) {
      const at = index - shift;
      if (at >= end) break;
      const size = convert(piece).length;
      shift += piece.length - size;
      if (at + size <= start) from = start + shift;
      else if (at < start) from = index;
      to = Math.max(end + shift, index + piece.length);
    }
    return [from, to];
  }

  // Where a word from `terms` is in the text, as [start, end], or null. Letters as typed go before similar ones.
  function find(text, word) {
    for (const convert of [lower, fold]) {
      const needle = convert(word);
      const start = convert(text).indexOf(needle);
      if (start >= 0) return originalRange(text, convert, start, start + needle.length);
    }
    return null;
  }

  return {terms, fold, filter, find};
})();

if (typeof module === "object" && module.exports) module.exports = SearchMatch;
