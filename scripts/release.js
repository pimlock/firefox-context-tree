#!/usr/bin/env node
// Release helpers shared by scripts/release.sh and .github/workflows/release.yml.
//   node scripts/release.js bump X.Y.Z               # write the version into extension/manifest.json
//   node scripts/release.js next-version [auto|patch|minor|major]
//                                                    # print the next version; auto reads Conventional Commits
//   node scripts/release.js verify-tag vX.Y.Z        # tag matches the manifest and is newer than every other tag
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
    throw new Error(`Version ${version} must be newer than the last release ${latest}. AMO refuses to sign a version twice.`);
  }
}

// Rewrites only the top-level "version" value so the manifest keeps its formatting.
function setManifestVersion(text, version) {
  parseVersion(version);
  const pattern = /^( {2}"version": )"[^"]*"/m;
  if (!pattern.test(text)) throw new Error("manifest.json has no top-level \"version\" field.");
  const updated = text.replace(pattern, `$1"${version}"`);
  if (JSON.parse(updated).version !== version) throw new Error("Could not update the manifest version.");
  return updated;
}

function addUpdate(text, {version, link, sha256, addonId = ADDON_ID}) {
  parseVersion(version);
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("SHA-256 must be 64 lowercase hex characters.");
  if (!/^https:\/\//.test(link)) throw new Error("update_link must be an https URL.");
  const data = text.trim() ? JSON.parse(text) : {};
  data.addons ??= {};
  data.addons[addonId] ??= {};
  const updates = (data.addons[addonId].updates ??= []);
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
  return log.split("\0").map(message => message.trim()).filter(Boolean);
}

function resolveNext(bump) {
  if (bump !== "auto" && !BUMPS.includes(bump)) throw new Error(`Unknown bump "${bump}". Use auto, ${BUMPS.join(", ")}.`);
  const manifestVersion = JSON.parse(readFileSync(MANIFEST, "utf8")).version;
  const latest = latestReleased(gitTags());
  const current = latest !== null && compareVersions(latest, manifestVersion) > 0 ? latest : manifestVersion;
  const commits = commitsSince(latest === null ? null : `v${latest}`);
  if (latest !== null && commits.length === 0) throw new Error(`No commits since v${latest}.`);
  return nextVersion(current, bump === "auto" ? bumpFromCommits(commits, current) : bump);
}

function main([command, ...args]) {
  switch (command) {
    case "bump": {
      const [version] = args;
      checkNewer(version, gitTags());
      const current = JSON.parse(readFileSync(MANIFEST, "utf8")).version;
      if (compareVersions(version, current) <= 0) {
        throw new Error(`Version ${version} must be newer than the manifest version ${current}.`);
      }
      writeFileSync(MANIFEST, setManifestVersion(readFileSync(MANIFEST, "utf8"), version));
      console.log(version);
      return;
    }
    case "verify-tag": {
      const [tag] = args;
      const version = versionFromTag(tag);
      const manifestVersion = JSON.parse(readFileSync(MANIFEST, "utf8")).version;
      if (manifestVersion !== version) {
        throw new Error(`Tag ${tag} does not match extension/manifest.json version ${manifestVersion}.`);
      }
      checkNewer(version, gitTags(), {except: tag});
      console.log(version);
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
    case "next-version": {
      console.log(resolveNext(args[0] ?? "auto"));
      return;
    }
    default:
      throw new Error(
        "Usage: release.js bump X.Y.Z | next-version [auto|patch|minor|major] | verify-tag vX.Y.Z | add-update FILE X.Y.Z URL SHA256",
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
  addUpdate,
  bumpFromCommits,
  checkNewer,
  compareVersions,
  latestReleased,
  nextVersion,
  parseVersion,
  setManifestVersion,
  versionFromTag,
};
