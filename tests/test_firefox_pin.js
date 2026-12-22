"use strict";

const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");
const {createHash} = require("node:crypto");
const {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} = require("node:fs");
const {tmpdir} = require("node:os");
const {join} = require("node:path");
const {test} = require("node:test");

const ROOT = join(__dirname, "..");
const IMAGE_DIR = join(ROOT, "tests/desktop/image");
const SUMS = join(IMAGE_DIR, "firefox.sha256");
const INSTALL = join(IMAGE_DIR, "install_firefox.sh");
const read = path => readFileSync(join(ROOT, path), "utf8");

function pinned() {
  return readFileSync(SUMS, "utf8")
    .trimEnd()
    .split("\n")
    .map(line => {
      const match = /^([0-9a-f]{64}) {2}linux-([a-z0-9_]+)\/en-US\/firefox-([0-9a-z.]+)\.tar\.xz$/.exec(line);
      assert.ok(match, `not "<sha256>  linux-<arch>/en-US/firefox-<version>.tar.xz": ${line}`);
      return {sha256: match[1], arch: match[2], version: match[3]};
    });
}

test("one Firefox version is pinned, with a SHA-256 for each Linux architecture", () => {
  const entries = pinned();
  assert.deepEqual(entries.map(entry => entry.arch).sort(), ["aarch64", "x86_64"]);
  assert.equal(new Set(entries.map(entry => entry.version)).size, 1, "both architectures pin the same version");
});

test("the perf workflow and both images install Firefox from the pinned SHA-256 only", () => {
  const dockerfile = read("tests/desktop/image/Dockerfile");
  const harness = read("tests/e2e/image/Dockerfile");
  const workflow = read(".github/workflows/perf.yml");
  assert.match(dockerfile, /COPY install_firefox\.sh firefox\.sha256 /);
  assert.match(dockerfile, /install_firefox\.sh \/opt/);
  assert.match(harness, /COPY desktop\/image\/install_firefox\.sh desktop\/image\/firefox\.sha256 /);
  assert.match(harness, /install_firefox\.sh \/opt/);
  assert.match(workflow, /bash tests\/desktop\/image\/install_firefox\.sh "\$RUNNER_TEMP"/);
  const [{version}] = pinned();
  for (const [name, text] of [
    ["the desktop's Dockerfile", dockerfile],
    ["the harness's Dockerfile", harness],
    ["perf.yml", workflow],
  ]) {
    assert.doesNotMatch(text, /SHA256SUMS/, `${name} trusts a checksum file from the download server`);
    assert.doesNotMatch(text, /FIREFOX_VERSION/, `${name} pins the version apart from firefox.sha256`);
    assert.ok(!text.includes(version), `${name} repeats the version pinned in firefox.sha256`);
  }
});

function fakeMirror(tarballSha256) {
  const dir = mkdtempSync(join(tmpdir(), "ct-firefox-pin-"));
  const version = "1.0b1";
  const file = `linux-x86_64/en-US/firefox-${version}.tar.xz`;
  mkdirSync(join(dir, "build/firefox"), {recursive: true});
  writeFileSync(join(dir, "build/firefox/firefox"), "#!/bin/sh\n");
  mkdirSync(join(dir, "mirror", version, "linux-x86_64/en-US"), {recursive: true});
  const tar = spawnSync("tar", ["-cJf", join(dir, "mirror", version, file), "-C", join(dir, "build"), "firefox"]);
  assert.equal(tar.status, 0, String(tar.stderr));
  const actual = createHash("sha256")
    .update(readFileSync(join(dir, "mirror", version, file)))
    .digest("hex");
  mkdirSync(join(dir, "image"));
  copyFileSync(INSTALL, join(dir, "image/install_firefox.sh"));
  writeFileSync(join(dir, "image/firefox.sha256"), `${tarballSha256 ?? actual}  ${file}\n`);
  const install = () =>
    spawnSync("bash", [join(dir, "image/install_firefox.sh"), join(dir, "dest")], {
      encoding: "utf8",
      env: {...process.env, FIREFOX_MIRROR: `file://${join(dir, "mirror")}`, FIREFOX_ARCH: "x86_64"},
    });
  return {dir, install};
}

test("the install script unpacks a tarball that matches the pinned SHA-256", t => {
  const {dir, install} = fakeMirror();
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const run = install();
  assert.equal(run.status, 0, run.stderr);
  assert.ok(existsSync(join(dir, "dest/firefox/firefox")));
});

test("the install script refuses a tarball whose SHA-256 differs from the pinned one", t => {
  const {dir, install} = fakeMirror("0".repeat(64));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const run = install();
  assert.notEqual(run.status, 0);
  assert.match(run.stderr + run.stdout, /FAILED/);
  assert.ok(!existsSync(join(dir, "dest/firefox")), "nothing is unpacked from an unverified tarball");
});

test("the install script refuses an architecture with no pinned SHA-256", t => {
  const {dir} = fakeMirror();
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const run = spawnSync("bash", [join(dir, "image/install_firefox.sh"), join(dir, "dest")], {
    encoding: "utf8",
    env: {...process.env, FIREFOX_MIRROR: `file://${join(dir, "mirror")}`, FIREFOX_ARCH: "aarch64"},
  });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /No pinned Firefox for linux-aarch64/);
});
