"use strict";

// browser.storage.session on top of `values`, which outlive the page. Copies, as from another process.
function sessionStorage(values = {}) {
  return {
    get: async () => structuredClone(values),
    set: async update => {
      Object.assign(values, structuredClone(update));
    },
    remove: async key => {
      delete values[key];
    },
  };
}

module.exports = {sessionStorage};
