/**
 * How the links frameworks make (HTTP requests to Nest routes, messages, events, modules,
 * Angular routes) are found in a repo, without a change: what each use was linked to.
 *
 *   npx vite-node scripts/measure-framework-links.ts <repo folder> [--show <one|several|none> [N]]
 *
 * Counts, per kind of link, the uses written in the code (a request with a URL it can read,
 * a message sent by a name it can read...) linked to one target, to several, or to none.
 * Run before and after a change to the rules in parsers/frameworks/ to see what it did.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { FrameworkGraph, type FoundUse } from "../src/infrastructure/parsers/frameworks/framework-graph.js";

const SKIP = new Set([".git", "node_modules", "build", "dist", "target", ".angular", ".nx"]);

/** The TypeScript files of the repo, and its tsconfig files (for import aliases). */
function listFiles(root: string, graph: FrameworkGraph): { files: { path: string; source: string }[]; configs: { path: string; source: string }[] } {
  const out: { path: string; source: string }[] = [];
  const configs: { path: string; source: string }[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const full = join(dir, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (graph.wantsConfig(relative(root, full))) configs.push({ path: relative(root, full), source: readFileSync(full, "utf8") });
      else if ([".ts", ".tsx"].includes(extname(name)) && !name.endsWith(".d.ts") && st.size < 1_000_000) {
        out.push({ path: relative(root, full), source: readFileSync(full, "utf8") });
      }
    }
  };
  walk(root);
  return { files: out, configs };
}

const args = process.argv.slice(2);
const showAt = args.indexOf("--show");
const show = showAt >= 0 ? args[showAt + 1] : null;
const showCount = showAt >= 0 && /^\d+$/.test(args[showAt + 2] ?? "") ? Number(args[showAt + 2]) : 20;
const root = args[0];
if (!root || root === "--show") {
  console.error("usage: measure-framework-links.ts <repo folder> [--show <one|several|none> [N]]");
  process.exit(1);
}

const graph = new FrameworkGraph();
const { files, configs } = listFiles(root, graph);
const uses: FoundUse[] = [];
const started = performance.now();
const { calls } = graph.links({ files, configs, changedIds: [], removed: [], depth: 1 }, (u) => uses.push(u));
const ms = Math.round(performance.now() - started);

const outcome = (u: FoundUse) => (u.targets.length === 0 ? "none" : u.targets.length === 1 ? "one" : "several");
const kinds = [...new Set(uses.map((u) => u.via))];
console.log(`${files.length} files, ${calls.size} links, ${ms} ms`);
for (const via of kinds) {
  const of = uses.filter((u) => u.via === via);
  const n = (o: string) => of.filter((u) => outcome(u) === o).length.toLocaleString("en");
  console.log(`${via.padEnd(8)} uses ${of.length.toLocaleString("en").padStart(6)}   one target ${n("one").padStart(6)}   several ${n("several").padStart(5)}   none ${n("none").padStart(6)}`);
}
if (show) {
  for (const u of uses.filter((x) => outcome(x) === show).slice(0, showCount)) {
    console.log(`${u.file}:${u.line}  [${u.via}] ${u.text.trim().slice(0, 100)}${u.targets.length ? "  -> " + u.targets.join(", ") : ""}`);
  }
}
