"use strict";

// Search matching shared by the command palette and the sidebar's Move to… dialog.
// Items carry a lowercase `haystack` and a display `label`.
const SearchMatch = (() => {
  function terms(query) {
    return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  }

  function filter(list, query, sortByStart = false) {
    const words = terms(query);
    if (!words.length) return list;
    const hits = list.filter(item => words.every(word => item.haystack.includes(word)));
    if (!sortByStart) return hits;
    const starts = item => Number(item.label.toLowerCase().startsWith(words[0]));
    return hits.sort((a, b) => starts(b) - starts(a));
  }

  return {terms, filter};
})();

if (typeof module === "object" && module.exports) module.exports = SearchMatch;
