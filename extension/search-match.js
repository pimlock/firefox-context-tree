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

  // How well a label matches: it is the whole query, starts with it, starts with its first word, has all of its words, or
  // has not, because the match is only in the rest of the haystack.
  function rank(label, words) {
    const whole = words.join(" ");
    if (label === whole) return 4;
    if (label.startsWith(whole)) return 3;
    if (label.startsWith(words[0])) return 2;
    return Number(words.every(word => label.includes(word)));
  }

  // Whether each word of the query starts a word of the label, as "open" does in "Open files" but not in "Reopen".
  function startsWords(label, words) {
    const parts = label.split(/[^\p{L}\p{N}]+/u);
    return words.every(word => parts.some(part => part.startsWith(word)));
  }

  // Matches as typed come first, in the order they would have without folding. With `sortByStart`, better matches of the
  // label come first. A query in plain letters then ranks labels with and without Polish letters together, and equally
  // good ones have those as typed first, then those where it starts a word. Polish letters in a query are meant, so
  // matches as typed stay first.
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
    if (!sortByStart) return [...typed, ...similar];
    const asTyped = new Set(typed);
    const best = (items, convert) => {
      const wanted = words.map(convert);
      return items
        .map(item => {
          const label = convert(item.label);
          return {item, rank: rank(label, wanted), typed: asTyped.has(item), word: startsWords(label, wanted)};
        })
        .sort((x, y) => y.rank - x.rank || y.typed - x.typed || y.word - x.word)
        .map(({item}) => item);
    };
    const plain = words.every((word, index) => word === folded[index]);
    return plain ? best([...typed, ...similar], fold) : [...best(typed, lower), ...best(similar, fold)];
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
