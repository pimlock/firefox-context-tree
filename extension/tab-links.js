"use strict";

function markdownLink(tab) {
  const text = tab.title.replace(/\s+/g, " ").replace(/[\\[\]`*_~<>]/g, match => "\\" + match);
  const escapes = {" ": "%20", "<": "%3C", ">": "%3E", "\\": "%5C"};
  const url = tab.url.replace(/[ <>\\]/g, char => escapes[char]).replace(/[\r\n\t]/g, "");
  return `[${text}](<${url}>)`;
}

async function writeTabLinks(tabs, markdown) {
  const links = tabs.filter(tab => tab.url);
  await navigator.clipboard.writeText(links.map(tab => (markdown ? markdownLink(tab) : tab.url)).join("\n"));
  return links.length;
}
