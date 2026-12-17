#!/usr/bin/env node
// Runs Chrome scenarios: node tests/chrome/drive.mjs --out DIR scenario.mjs...
// Each scenario gets a fresh profile with the Chrome build of extension/ loaded. Meant to run in tests/chrome/image
// (see tests/chrome/run.sh), which provides Chromium, Xvfb and the context-tree binary.
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename, join, resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {parseArgs} from "node:util";
import {build} from "../../chrome/build.mjs";
import {launch} from "./chrome.mjs";

const {values, positionals} = parseArgs({
  allowPositionals: true,
  options: {out: {type: "string", default: "tests/chrome/artifacts"}},
});
const extensionDir = build(mkdtempSync(join(tmpdir(), "ct-chrome-build-")));
let failures = 0;
for (const file of positionals) {
  const name = basename(file, ".mjs");
  const outDir = resolve(values.out, name);
  rmSync(outDir, {recursive: true, force: true});
  console.log(`▶ ${name}`);
  const {default: scenario, launchOptions = {}} = await import(pathToFileURL(resolve(file)));
  const ctx = await launch({extensionDir, outDir, ...launchOptions});
  const report = {scenario: name, ok: true, error: null, consoleErrors: ctx.consoleErrors, steps: ctx.steps};
  try {
    await scenario(ctx);
    console.log(`✔ ${name}`);
  } catch (error) {
    failures += 1;
    report.ok = false;
    report.error = error.stack ?? String(error);
    console.log(`✘ ${name}\n${report.error}`);
    try {
      ctx.screen("failure");
    } catch {}
  } finally {
    writeFileSync(join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    await ctx.close();
  }
}
process.exit(failures ? 1 : 0);
