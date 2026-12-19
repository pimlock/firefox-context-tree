"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");

const read = file => readFileSync(join(__dirname, "..", file), "utf8");

const lightDark = (css, name) => {
  const match = css.match(new RegExp(`--${name}:\\s*light-dark\\((#[0-9a-f]{6}),\\s*(#[0-9a-f]{6})\\)`, "i"));
  assert.ok(match, `--${name} is not a light-dark() pair of hex colours`);
  return {light: match[1], dark: match[2]};
};

const luminance = hex => {
  const [r, g, b] = [1, 3, 5]
    .map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

for (const [file, token] of [
  ["extension/sidebar.css", "warning-line"],
  ["extension/contexts.css", "saved"],
]) {
  test(`${file} --${token} reads at 4.5:1 on the page and surface in both themes`, () => {
    const css = read(file);
    const mark = lightDark(css, token);
    for (const ground of ["bg", "surface"]) {
      const colours = lightDark(css, ground);
      for (const theme of ["light", "dark"]) {
        const ratio = contrast(mark[theme], colours[theme]);
        assert.ok(ratio >= 4.5, `${theme} --${token} on --${ground} is ${ratio.toFixed(2)}:1`);
      }
    }
  });
}

test("the docs demo uses the extension's saved colour", () => {
  const {light, dark} = lightDark(read("extension/contexts.css"), "saved");
  const demo = read("docs/src/components/HeroDemo.astro");
  assert.match(demo, new RegExp(`--hd-saved: ${dark};`));
  assert.match(demo, new RegExp(`\\[data-theme='light'\\] \\.hd \\{[^}]*--hd-saved: ${light};`));
  assert.match(read("docs/src/components/landing/Descent.astro"), new RegExp(`--hd-saved: ${light};`));
});

test("sidebar #tab-menu caps min-width for narrow sidebars and keeps foreground contrast on hovered Close items", () => {
  const css = read("extension/sidebar.css");
  const menuBlock = css.match(/#tab-menu\s*\{([^}]*)\}/);
  assert.ok(menuBlock, "#tab-menu rule not found");
  assert.match(menuBlock[1], /min-width:\s*min\([^,]+,\s*calc\(100vw - 6px\)\)/);
  const dangerHover = css.match(
    /#tab-menu button\[data-danger="true"\]:focus-visible,\s*#tab-menu button\[data-danger="true"\]:hover:enabled\s*\{([^}]*)\}/,
  );
  assert.ok(dangerHover, "#tab-menu danger hover rule not found");
  assert.doesNotMatch(dangerHover[1], /\bcolor:/);
});
