#!/usr/bin/env node
// Release helpers shared by scripts/release.sh and the release workflows.
// The git tag is the only source of the version. extension/manifest.json on main keeps the
// placeholder 0.0.0; the release workflow writes the tag's version into its own checkout before signing.
//   node scripts/release.js next-version [auto|patch|minor|major]
//                                                    # print the next version; auto reads Conventional Commits
//   node scripts/release.js verify-tag vX.Y.Z        # valid, and newer than every other release tag
//   node scripts/release.js tag-version vX.Y.Z       # print X.Y.Z, or fail if the tag is not a release tag
//   node scripts/release.js stamp vX.Y.Z             # write the tag's version into extension/manifest.json
//   node scripts/release.js listed-manifest [vX.Y.Z]  # print the manifest for addons.mozilla.org's own listing
//   TAGS=... RELEASED=... node scripts/release.js unreleased-tags
//                                                    # newline lists in, release tags newer than every
//                                                    # GitHub Release out, oldest first
//   node scripts/release.js add-update FILE X.Y.Z URL SHA256
//                                                    # prepend an entry to a Firefox updates.json
// Releases use plain X.Y.Z. Firefox versions cannot carry pre-release suffixes such as -beta,
// and AMO refuses to sign a version twice, so every release must be strictly newer.
"use strict";

const {execFileSync} = require("node:child_process");
const {readFileSync, writeFileSync} = require("node:fs");
const {join} = require("node:path");

const ROOT = join(__dirname, "..");
const MANIFEST = join(ROOT, "extension", "manifest.json");
const ADDON_ID = "context-tree@pimlock.github.io";
const PLACEHOLDER_VERSION = "0.0.0";
const VERSION_PATTERN = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

function parseVersion(version) {
  const match = VERSION_PATTERN.exec(String(version));
  if (!match) throw new Error(`Invalid release version "${version}". Use X.Y.Z with plain integers, such as 1.2.3.`);
  return match.slice(1).map(Number);
}

function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

function versionFromTag(tag) {
  const match = /^v(.+)$/.exec(String(tag));
  if (!match) throw new Error(`Release tag "${tag}" must look like vX.Y.Z.`);
  parseVersion(match[1]);
  return match[1];
}

// Returns the newest release version among tags, ignoring tags that are not vX.Y.Z.
function latestReleased(tags, {except} = {}) {
  let latest = null;
  for (const tag of tags) {
    if (tag === except) continue;
    let version;
    try {
      version = versionFromTag(tag);
    } catch {
      continue;
    }
    if (latest === null || compareVersions(version, latest) > 0) latest = version;
  }
  return latest;
}

function checkNewer(version, tags, options) {
  const latest = latestReleased(tags, options);
  if (latest !== null && compareVersions(version, latest) <= 0) {
    throw new Error(
      `Version ${version} must be newer than the last release ${latest}. AMO refuses to sign a version twice.`,
    );
  }
}

// Rewrites only the top-level "version" value so the manifest keeps its formatting.
function setManifestVersion(text, version) {
  parseVersion(version);
  const pattern = /^( {2}"version": )"[^"]*"/m;
  if (!pattern.test(text)) throw new Error('manifest.json has no top-level "version" field.');
  const updated = text.replace(pattern, `$1"${version}"`);
  if (JSON.parse(updated).version !== version) throw new Error("Could not update the manifest version.");
  return updated;
}

// The manifest of a build that addons.mozilla.org lists and updates itself. It refuses one with an update_url
// (MANIFEST_UPDATE_URL), and Firefox asks it for updates only when there is none.
function listedManifest(text) {
  const updated = text.replace(/^ {6}"update_url": "[^"]*",\n/m, "");
  const manifest = JSON.parse(text);
  delete manifest.browser_specific_settings.gecko.update_url;
  if (updated === text || JSON.stringify(JSON.parse(updated)) !== JSON.stringify(manifest)) {
    throw new Error("Could not remove update_url from the manifest.");
  }
  return updated;
}

// Release tags newer than the newest published release, oldest first. Older unpublished tags
// (for example a tag whose release failed and was superseded) are left alone.
function unreleasedTags(tags, released) {
  const newest = latestReleased(released);
  const pending = [];
  for (const tag of tags) {
    let version;
    try {
      version = versionFromTag(tag);
    } catch {
      continue;
    }
    if (released.includes(tag) || (newest !== null && compareVersions(version, newest) <= 0)) continue;
    pending.push({tag, version});
  }
  return pending.sort((a, b) => compareVersions(a.version, b.version)).map(entry => entry.tag);
}

function addUpdate(text, {version, link, sha256, addonId = ADDON_ID}) {
  parseVersion(version);
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("SHA-256 must be 64 lowercase hex characters.");
  if (!/^https:\/\//.test(link)) throw new Error("update_link must be an https URL.");
  const data = text.trim() ? JSON.parse(text) : {};
  data.addons ??= {};
  data.addons[addonId] ??= {};
  data.addons[addonId].updates ??= [];
  const updates = data.addons[addonId].updates;
  const existing = updates.find(entry => entry.version === version);
  if (existing) {
    // A re-run of the same release is a no-op; a different file under the same version is an error.
    if (existing.update_link === link && existing.update_hash === `sha256:${sha256}`) return text;
    throw new Error(`updates.json already lists version ${version} with a different package.`);
  }
  updates.unshift({version, update_link: link, update_hash: `sha256:${sha256}`});
  return `${JSON.stringify(data, null, 2)}\n`;
}

function gitTags() {
  return execFileSync("git", ["tag", "--list", "v*"], {cwd: ROOT, encoding: "utf8"}).split("\n").filter(Boolean);
}

const BUMPS = ["patch", "minor", "major"];

// Picks the bump from Conventional Commit messages: a breaking change is major, feat is minor,
// anything else is patch. Before 1.0.0 a breaking change bumps the minor version instead.
function bumpFromCommits(commits, current) {
  let bump = "patch";
  for (const message of commits) {
    const subject = message.split("\n")[0];
    if (/^\w+(\([^)]*\))?!:/.test(subject) || /^BREAKING[ -]CHANGE:/m.test(message)) {
      return parseVersion(current)[0] === 0 ? "minor" : "major";
    }
    if (/^feat(\([^)]*\))?:/.test(subject)) bump = "minor";
  }
  return bump;
}

function nextVersion(current, bump) {
  const [major, minor, patch] = parseVersion(current);
  switch (bump) {
    case "major":
      return `${major + 1}.0.0`;
    case "minor":
      return `${major}.${minor + 1}.0`;
    case "patch":
      return `${major}.${minor}.${patch + 1}`;
    default:
      throw new Error(`Unknown bump "${bump}". Use auto, ${BUMPS.join(", ")}.`);
  }
}

// Commit messages since the given tag, or the whole history when there is no tag.
function commitsSince(tag) {
  const range = tag ? [`${tag}..HEAD`] : ["HEAD"];
  const log = execFileSync("git", ["log", "--format=%B%x00", ...range], {cwd: ROOT, encoding: "utf8"});
  return log
    .split("\0")
    .map(message => message.trim())
    .filter(Boolean);
}

function resolveNext(bump) {
  if (bump !== "auto" && !BUMPS.includes(bump))
    throw new Error(`Unknown bump "${bump}". Use auto, ${BUMPS.join(", ")}.`);
  const latest = latestReleased(gitTags());
  const commits = commitsSince(latest === null ? null : `v${latest}`);
  if (latest !== null && commits.length === 0) throw new Error(`No commits since v${latest}.`);
  const current = latest ?? PLACEHOLDER_VERSION;
  return nextVersion(current, bump === "auto" ? bumpFromCommits(commits, current) : bump);
}

function main([command, ...args]) {
  switch (command) {
    case "verify-tag": {
      const [tag] = args;
      const version = versionFromTag(tag);
      checkNewer(version, gitTags(), {except: tag});
      console.log(version);
      return;
    }
    case "tag-version": {
      console.log(versionFromTag(args[0]));
      return;
    }
    case "stamp": {
      const [tag] = args;
      const version = versionFromTag(tag);
      writeFileSync(MANIFEST, setManifestVersion(readFileSync(MANIFEST, "utf8"), version));
      console.log(version);
      return;
    }
    case "listed-manifest": {
      const [tag] = args;
      const text = listedManifest(readFileSync(MANIFEST, "utf8"));
      process.stdout.write(tag === undefined ? text : setManifestVersion(text, versionFromTag(tag)));
      return;
    }
    case "add-update": {
      const [file, version, link, sha256] = args;
      let text = "";
      try {
        text = readFileSync(file, "utf8");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      writeFileSync(file, addUpdate(text, {version, link, sha256}));
      return;
    }
    case "unreleased-tags": {
      const lines = value =>
        (value ?? "")
          .split("\n")
          .map(line => line.trim())
          .filter(Boolean);
      for (const tag of unreleasedTags(lines(process.env.TAGS), lines(process.env.RELEASED))) console.log(tag);
      return;
    }
    case "next-version": {
      console.log(resolveNext(args[0] ?? "auto"));
      return;
    }
    default:
      throw new Error(
        "Usage: release.js next-version [auto|patch|minor|major] | verify-tag vX.Y.Z | tag-version vX.Y.Z | stamp vX.Y.Z | listed-manifest [vX.Y.Z] | unreleased-tags | add-update FILE X.Y.Z URL SHA256",
      );
  }
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`release: ${error.message}`);
    process.exit(1);
  }
}

module.exports = {
  PLACEHOLDER_VERSION,
  addUpdate,
  bumpFromCommits,
  checkNewer,
  compareVersions,
  latestReleased,
  listedManifest,
  nextVersion,
  parseVersion,
  setManifestVersion,
  unreleasedTags,
  versionFromTag,
};
