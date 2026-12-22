import {execFileSync} from "node:child_process";
import {mkdirSync} from "node:fs";
import {join, resolve} from "node:path";

/** Extracts `ref`'s extension/ into `out`, for a before/after run. Starts no Firefox. */
export function baseline(repoRoot, ref = "origin/main", out) {
  if (!out) throw new Error("baseline needs --out DIR");
  const dir = resolve(out);
  mkdirSync(dir, {recursive: true});
  const archive = execFileSync("git", ["archive", ref, "extension"], {cwd: repoRoot, maxBuffer: 256 * 1024 * 1024});
  execFileSync("tar", ["-x", "-C", dir], {input: archive});
  console.log(`${ref} extension extracted; use --extension ${join(dir, "extension")}`);
  return 0;
}
