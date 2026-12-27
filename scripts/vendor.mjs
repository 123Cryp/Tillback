// Proves that the third-party sources are unmodified. Offline it compares each file with the git object id recorded
// in vendor/MANIFEST.json. With --upstream it also asks the original repositories for those object ids.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ROOT, vendoredSources } from "./compile.mjs";

const VENDOR = path.join(ROOT, "vendor");

export function checkVendor({ upstream = false } = {}) {
  const { files } = JSON.parse(fs.readFileSync(path.join(VENDOR, "MANIFEST.json"), "utf8"));
  const problems = [];
  for (const [file, entry] of Object.entries(files)) {
    const body = fs.readFileSync(path.join(VENDOR, file));
    const blob = createHash("sha1").update(`blob ${body.length}\0`).update(body).digest("hex");
    if (blob !== entry.blob) problems.push(`${file} differs from ${entry.repo}@${entry.commit}`);
  }
  for (const used of vendoredSources()) if (!files[used.slice(7)]) problems.push(`${used} is compiled but not in the manifest`);
  if (upstream) {
    const repos = new Map(Object.values(files).map((f) => [`${f.repo}@${f.commit}`, f]));
    for (const [name, { repo, commit }] of repos) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-"));
      const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      git("init", "-q");
      git("fetch", "-q", "--depth", "1", "--filter=blob:none", `https://github.com/${repo}`, commit);
      const tree = new Map(git("ls-tree", "-r", commit).trim().split("\n").map((l) => { const [meta, p] = l.split("\t"); return [p, meta.split(" ")[2]]; }));
      const mine = Object.values(files).filter((f) => f.repo === repo && f.commit === commit);
      for (const f of mine) if (tree.get(f.path) !== f.blob) problems.push(`${f.path} is not that file in ${name}`);
      console.log(`${name}: ${mine.length} files compared with the original commit`);
    }
  }
  return { count: Object.keys(files).length, problems };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { count, problems } = checkVendor({ upstream: process.argv.includes("--upstream") });
  problems.forEach((p) => console.log("FAIL", p));
  console.log(problems.length ? "vendor check failed" : `${count} third-party files are unmodified`);
  process.exit(problems.length ? 1 : 0);
}
