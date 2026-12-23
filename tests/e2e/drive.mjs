#!/usr/bin/env node
import {existsSync, writeFileSync} from "node:fs";
import {join, resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {parseArgs} from "node:util";
import {baseline} from "./baseline.mjs";
import {refuseOnMac} from "./guard.mjs";

const USAGE = `Drives Firefox on this computer, which must be Linux: this is what runs inside the VM and in CI. To run scenarios
yourself, use node tests/e2e/vm.mjs, which takes the same commands and options, apart from --headed.

Usage:
  node tests/e2e/drive.mjs doctor
  node tests/e2e/drive.mjs run <scenario.mjs> [--out DIR] [--headed]
  node tests/e2e/drive.mjs shot <extension-page> [--out DIR] [--width N --height N] [--headed]
  node tests/e2e/drive.mjs baseline [git-ref] --out DIR    # extract <ref>'s extension/ (default origin/main)

Options for run/shot:
  --extension DIR    load another checkout's extension/ folder (or CT_EXTENSION_DIR), e.g. a PR worktree
  --locale CODE      render the extension in another locale, e.g. pl (headless Firefox is en-US only)
  --pref KEY=VALUE   extra Firefox pref, repeatable (or CT_EXTRA_PREFS='{"key": value}')

A scenario is an ES module exporting \`default async function (ctx)\`, where ctx is the session from
firefox.mjs (openExtensionPage, openTab, pageUrl, paletteLoaded, call, shot, text, focused, tab, contextMenu, refocus,
colorScheme, settle, consoleErrors, expectErrors, flushConsoleErrors, inFirefox) plus \`assert\` and
\`log(step, data)\` (written to report.json).
Throwing fails the run, and so does an error in the console that the scenario did not pass to expectErrors. Screenshots and report.json go to --out (default: tests/e2e/artifacts/<name>).`;

const {values, positionals} = parseArgs({
  allowPositionals: true,
  options: {
    out: {type: "string"},
    headed: {type: "boolean", default: false},
    width: {type: "string"},
    height: {type: "string"},
    extension: {type: "string"},
    locale: {type: "string"},
    pref: {type: "string", multiple: true, default: []},
    help: {type: "boolean", short: "h", default: false},
  },
});
const [command, target] = positionals;
if (["doctor", "run", "shot"].includes(command)) {
  try {
    refuseOnMac(["node tests/e2e/vm.mjs", ...process.argv.slice(2)].join(" "));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
// firefox.mjs reads CT_EXTENSION_DIR at import time, so it is imported after parsing --extension.
if (values.extension) process.env.CT_EXTENSION_DIR = resolve(values.extension);
const {EXTENSION_DIR, REPO_ROOT, findFirefox, firefoxVersion, launch} = await import("./firefox.mjs");
const {compareErrors} = await import("./extension-errors.mjs");

function check(name, fn) {
  try {
    console.log(`ok   ${name}: ${fn()}`);
    return true;
  } catch (error) {
    console.log(`FAIL ${name}: ${error.message}`);
    return false;
  }
}

async function doctor() {
  let ok = check("node", () => process.version);
  ok = check("firefox", () => `${findFirefox()} (${firefoxVersion()})`) && ok;
  ok =
    check("extension", () => {
      if (!existsSync(join(EXTENSION_DIR, "manifest.json"))) throw new Error(`no manifest in ${EXTENSION_DIR}`);
      return EXTENSION_DIR;
    }) && ok;
  ok =
    check("puppeteer-core", () => {
      if (!existsSync(join(REPO_ROOT, "tests/e2e/node_modules/puppeteer-core"))) {
        throw new Error("missing; run: npm --prefix tests/e2e ci");
      }
      return "installed";
    }) && ok;
  if (!ok) return 1;
  const session = await launch();
  try {
    const page = await session.openExtensionPage("sidebar.html");
    await page.waitForSelector("#tree", {timeout: 10000});
    console.log(`ok   launch: extension at ${session.base}`);
  } finally {
    await session.close();
  }
  return 0;
}

function parsePrefs(pairs) {
  return Object.fromEntries(
    pairs.map(pair => {
      const index = pair.indexOf("=");
      if (index < 1) throw new Error(`--pref expects KEY=VALUE, got "${pair}"`);
      const raw = pair.slice(index + 1);
      let value = raw;
      try {
        value = JSON.parse(raw);
      } catch {
        // Not JSON: keep it as a string pref.
      }
      return [pair.slice(0, index), value];
    }),
  );
}

async function run(scenarioPath, {name, body}) {
  const outDir = resolve(values.out ?? join(REPO_ROOT, "tests/e2e/artifacts", name));
  const session = await launch({
    headless: !values.headed,
    outDir,
    locale: values.locale,
    prefs: parsePrefs(values.pref),
  });
  const assert = (await import("node:assert/strict")).default;
  const report = {
    scenario: scenarioPath ?? name,
    firefox: firefoxVersion(session.executablePath),
    extension: EXTENSION_DIR,
    locale: values.locale ?? null,
    outDir,
    steps: [],
  };
  const log = (step, data = null) => report.steps.push({step, data});
  let failure = null;
  try {
    await body({...session, assert, log});
    // Here and not only in each scenario, whose own check can run before Firefox has handed over the last errors.
    await session.flushConsoleErrors();
    const {unexpected, missing} = compareErrors(session.consoleErrors, session.expectedErrors);
    if (unexpected.length) throw new Error(`Unexpected errors in the console:\n${unexpected.join("\n")}`);
    if (missing.length) throw new Error(`Expected errors that did not happen:\n${missing.join("\n")}`);
  } catch (error) {
    failure = error;
    await session.flushConsoleErrors().catch(() => {});
  } finally {
    report.consoleErrors = session.consoleErrors;
    report.ok = !failure;
    report.error = failure ? String(failure.stack ?? failure) : null;
    writeFileSync(join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    await session.close();
  }
  for (const line of session.consoleErrors) console.log(`console error ${line}`);
  console.log(failure ? `FAIL ${report.scenario}\n${report.error}` : `ok   ${report.scenario}`);
  console.log(`extension: ${EXTENSION_DIR}\nartifacts: ${outDir}`);
  return failure ? 1 : 0;
}

async function main() {
  if (values.help || !command) {
    console.log(USAGE);
    return command ? 0 : 2;
  }
  if (command === "doctor") return doctor();
  if (command === "baseline") return baseline(REPO_ROOT, target, values.out);
  if (command === "run") {
    if (!target) throw new Error("run needs a scenario path");
    const path = resolve(target);
    const {default: body} = await import(pathToFileURL(path).href);
    const name = path
      .split("/")
      .pop()
      .replace(/\.m?js$/, "");
    return run(target, {name, body});
  }
  if (command === "shot") {
    if (!target) throw new Error("shot needs an extension page, e.g. sidebar.html");
    const width = Number(values.width ?? 400);
    const height = Number(values.height ?? 800);
    return run(null, {
      name: `shot-${target.replace(/\W+/g, "-")}`,
      body: async ctx => {
        const page = await ctx.openExtensionPage(target, {width, height});
        await ctx.settle(800);
        console.log(await ctx.shot(page, target.replace(/\W+/g, "-")));
      },
    });
  }
  console.log(USAGE);
  return 2;
}

process.exitCode = await main().catch(error => {
  console.error(error.message);
  return 1;
});
