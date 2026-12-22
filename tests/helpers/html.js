"use strict";

// Reads the extension's own HTML into a tree with the few DOM members settings-pages.js uses, with its texts in one
// language. It expects what Biome and Firefox accept in those files: closed tags and quoted attributes.

const {fakeI18n} = require("./i18n");

const VOID = new Set(["meta", "link", "img", "input", "br", "hr"]);

class HtmlElement {
  constructor(tag, attributes, parent) {
    Object.assign(this, {tag, attributes, parent, children: [], value: ""});
    this.dataset = {};
    for (const [name, value] of Object.entries(attributes)) {
      if (name.startsWith("data-"))
        this.dataset[name.slice(5).replace(/-(\w)/g, (_, letter) => letter.toUpperCase())] = value;
    }
  }

  get id() {
    return this.attributes.id ?? "";
  }

  get textContent() {
    return this.children.map(child => (typeof child === "string" ? child : child.textContent)).join("");
  }

  set textContent(text) {
    this.children = [text];
  }

  get hidden() {
    return "hidden" in this.attributes;
  }

  set hidden(hidden) {
    if (hidden) this.attributes.hidden = "";
    else delete this.attributes.hidden;
  }

  get classList() {
    const classes = new Set((this.attributes.class ?? "").split(" "));
    const toggle = (name, on) => {
      if (on) classes.add(name);
      else classes.delete(name);
      this.attributes.class = [...classes].join(" ");
    };
    return {toggle, remove: name => toggle(name, false), contains: name => classes.has(name)};
  }

  #place(parent, index) {
    if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
    this.parent = parent;
    parent.children.splice(index(), 0, this);
  }

  append(element) {
    element.#place(this, () => this.children.length);
  }

  before(element) {
    element.#place(this.parent, () => this.parent.children.indexOf(this));
  }

  after(element) {
    element.#place(this.parent, () => this.parent.children.indexOf(this) + 1);
  }

  replaceChildren(...elements) {
    this.children = [];
    for (const element of elements) this.append(element);
  }

  // Supports lists of `tag`, `.class`, `[attribute]` and combinations such as `button.shortcut-field[hidden]`.
  matches(selector) {
    return selector.split(",").some(part => {
      const [, tag, rest] = /^\s*([\w-]*)(\S*)\s*$/.exec(part);
      const tests = rest.match(/\.[\w-]+|\[[\w-]+\]/g) ?? [];
      if (tests.join("") !== rest) throw new Error(`Unsupported selector: ${part}`);
      const classes = (this.attributes.class ?? "").split(" ");
      return (
        (!tag || tag === this.tag) &&
        tests.every(test => (test[0] === "." ? classes.includes(test.slice(1)) : test.slice(1, -1) in this.attributes))
      );
    });
  }

  closest(selector) {
    if (this.matches(selector)) return this;
    return this.parent?.closest(selector) ?? null;
  }

  contains(element) {
    for (let item = element; item; item = item.parent) if (item === this) return true;
    return false;
  }

  querySelectorAll(selector) {
    return this.children
      .filter(child => typeof child !== "string")
      .flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function readHtml(html, locale) {
  const {getMessage} = fakeI18n(locale);
  const root = new HtmlElement("#document", {});
  let open = root;
  for (const [, closing, tag, list, text] of html
    .replace(/<!doctype[^>]*>|<!--[\s\S]*?-->/gi, "")
    .matchAll(/<(\/?)([\w-]+)([^>]*)>|([^<]+)/g)) {
    if (text) {
      open.children.push(text);
      continue;
    }
    if (closing) {
      if (open.tag !== tag) throw new Error(`</${tag}> closes <${open.tag}>`);
      open = open.parent;
      continue;
    }
    const attributes = Object.fromEntries(
      [...list.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, name, value]) => [name, value ?? ""]),
    );
    const element = new HtmlElement(tag, attributes, open);
    if (element.dataset.i18n) element.children.push(getMessage(element.dataset.i18n));
    if (element.dataset.i18nKeywords) element.dataset.keywords = getMessage(element.dataset.i18nKeywords);
    open.children.push(element);
    if (!VOID.has(tag)) open = element;
  }
  if (open !== root) throw new Error(`<${open.tag}> is not closed`);
  return root;
}

module.exports = {HtmlElement, readHtml};
