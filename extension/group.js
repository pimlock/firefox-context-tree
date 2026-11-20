"use strict";

try {
  const name = decodeURIComponent(location.hash.slice(1));
  if (name) document.getElementById("group-name").textContent = document.title = name;
} catch {
  // A manually edited fragment may not contain valid URL encoding.
}
