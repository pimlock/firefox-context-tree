#!/usr/bin/env node
// Takes every picture of the product again: the ones of the docs, and the five for the store listing. The scenario
// tests/e2e/scenarios/pictures.mjs takes them in the Linux VM, so no Firefox starts on this computer.
//
//   npm --prefix docs ci                       # once, for the program that makes the files small
//   node scripts/docs-screenshots.mjs          # take them all
//   node scripts/docs-screenshots.mjs --from DIR   # use what an earlier `vm.mjs run pictures --out DIR` took
//
// The docs' pictures replace docs/src/assets/screenshots/. The store's stay out of git and of the docs, in
// tests/e2e/artifacts/pictures/store/, as 1280×800 PNGs.
import {execFileSync} from "node:child_process";
import {existsSync, mkdirSync, readdirSync, rmSync} from "node:fs";
import {createRequire} from "node:module";
import {basename, dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {parseArgs} from "node:util";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PICTURES = join(ROOT, "tests/e2e/artifacts/pictures");
const DOCS = join(ROOT, "docs/src/assets/screenshots");

const {values} = parseArgs({options: {from: {type: "string"}}});

function loadSharp() {
  try {
    return createRequire(join(ROOT, "docs/package.json"))("sharp");
  } catch {
    throw new Error("Missing sharp. Run `npm --prefix docs ci` first.");
  }
}

const sharp = loadSharp();
const source = values.from ? resolve(values.from) : PICTURES;
if (!values.from) {
  rmSync(PICTURES, {recursive: true, force: true});
  const vm = join(ROOT, "tests/e2e/vm.mjs");
  execFileSync(process.execPath, [vm, "run", "pictures", "--out", PICTURES], {cwd: ROOT, stdio: "inherit"});
}
const pngs = folder => {
  const files = existsSync(join(source, folder)) ? readdirSync(join(source, folder)) : [];
  if (!files.length) throw new Error(`No pictures in ${join(source, folder)}`);
  return files.filter(file => file.endsWith(".png")).map(file => join(source, folder, file));
};
const taken = {docs: pngs("docs"), store: pngs("store")};

rmSync(DOCS, {recursive: true, force: true});
for (const folder of [DOCS, join(PICTURES, "store")]) mkdirSync(folder, {recursive: true});
for (const file of taken.docs) {
  const target = join(DOCS, `${basename(file, ".png")}.webp`);
  const {width, height, size} = await sharp(file).webp({quality: 92, effort: 6, smartSubsample: true}).toFile(target);
  console.log(`${target}  ${width}×${height}, ${Math.round(size / 1000)} kB`);
}
for (const file of taken.store) {
  // Without transparency, which addons.mozilla.org's previews don't need.
  const image = await sharp(file).removeAlpha().png({compressionLevel: 9}).toBuffer();
  const target = join(PICTURES, "store", basename(file));
  const {width, height, size} = await sharp(image).toFile(target);
  console.log(`${target}  ${width}×${height}, ${Math.round(size / 1000)} kB`);
}
console.log("Look at every picture before you commit them.");
