"use strict";

const defaultName = document.title;

function showName() {
  let name = "";
  try {
    name = decodeURIComponent(location.hash.slice(1));
  } catch {
    // A manually edited fragment may not contain valid URL encoding.
  }
  document.getElementById("group-name").textContent = document.title = name || defaultName;
}

showName();
// Renaming the group changes the fragment of the open page.
window.addEventListener("hashchange", showName);
