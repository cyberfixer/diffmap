/**
 * How many calls the TypeScript graph links to the repo's own code, as the analysis loads
 * it: the files git tracks at HEAD, no node_modules, the repo's tsconfig and workspace files.
 *
 *   npx vite-node scripts/measure-ts-links.ts <repo folder> [--tsconfig-only] [--resolution node10|bundler] [--show unresolved|bare|relative [N]]
 *
 * --tsconfig-only reads only tsconfig files (as before workspace packages were found);
 * --resolution sets the base moduleResolution (default: what the call graph uses).
 * Counts every call and `new`: linked to a symbol in the repo, to a library (lib.d.ts),
 * or unresolved (its target's type is unknown, usually an import that led nowhere).
 * Also counts bare imports (`@org/shared`, `react`) that were found in the repo.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { Project, SyntaxKind, ts, type Node } from "ts-morph";
import { TsConfigResolution, isResolutionConfig, isTsConfig } from "../src/infrastructure/parsers/typescript/tsconfig-resolution.js";
import { BASE_RESOLUTION } from "../src/infrastructure/parsers/typescript/ts-morph-call-graph.js";

const args = process.argv.slice(2);
const flag = (name: string) => args.indexOf(name);
const root = args.find((a, i) => !a.startsWith("--") && (i === 0 || !args[i - 1].startsWith("--")));
if (!root) {
  console.error("usage: measure-ts-links.ts <repo folder> [--tsconfig-only] [--resolution node10|bundler] [--show unresolved|bare|relative [N]]");
  process.exit(1);
}
const tsconfigOnly = flag("--tsconfig-only") >= 0;
const resolutionArg = flag("--resolution") >= 0 ? args[flag("--resolution") + 1] : undefined;
const show = flag("--show") >= 0 ? args[flag("--show") + 1] : undefined;
const showCount = show && /^\d+$/.test(args[flag("--show") + 2] ?? "") ? Number(args[flag("--show") + 2]) : 20;

const tracked = spawnSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 1 << 28 }).stdout.split("\0").filter(Boolean);
const read = (path: string) => {
  const full = join(root, path);
  return statSync(full, { throwIfNoEntry: false })?.isFile() ? readFileSync(full, "utf8") : null;
};
const files = tracked.filter((p) => [".ts", ".tsx"].includes(extname(p).toLowerCase())).flatMap((path) => {
  const source = read(path);
  return source === null ? [] : [{ path, source }];
});
const configs = tracked.filter(tsconfigOnly ? isTsConfig : isResolutionConfig).flatMap((path) => {
  const source = read(path);
  return source === null ? [] : [{ path, source }];
});

const moduleResolution =
  resolutionArg === "bundler" ? ts.ModuleResolutionKind.Bundler : resolutionArg === "node10" ? ts.ModuleResolutionKind.Node10 : BASE_RESOLUTION;
const started = Date.now();
const resolution = new TsConfigResolution(configs);
const project = new Project({
  useInMemoryFileSystem: true,
  skipAddingFilesFromTsConfig: true,
  ...(resolution.any ? { resolutionHost: resolution.host() } : {}),
  compilerOptions: { target: ts.ScriptTarget.ES2022, moduleResolution, experimentalDecorators: true, jsx: ts.JsxEmit.Preserve },
});
for (const f of files) project.createSourceFile("/" + f.path, f.source, { overwrite: true });
const inRepo = new Set(files.map((f) => "/" + f.path));

const count = { calls: 0, repo: 0, library: 0, unresolved: 0, bare: 0, bareInRepo: 0, relative: 0, relativeFound: 0 };
const examples: string[] = [];
const note = (node: Node, what: string) => {
  if (examples.length < 100_000) examples.push(`${node.getSourceFile().getFilePath().slice(1)}:${node.getStartLineNumber()}  ${what}`);
};
for (const sf of project.getSourceFiles()) {
  if (!inRepo.has(sf.getFilePath())) continue;
  for (const decl of [...sf.getImportDeclarations(), ...sf.getExportDeclarations()]) {
    const spec = decl.getModuleSpecifierValue();
    if (!spec) continue;
    if (spec.startsWith(".") || spec.startsWith("/")) {
      count.relative++;
      if (decl.getModuleSpecifierSourceFile()) count.relativeFound++;
      else if (show === "relative") note(decl, spec);
      continue;
    }
    count.bare++;
    const target = decl.getModuleSpecifierSourceFile();
    if (target && inRepo.has(target.getFilePath())) count.bareInRepo++;
    else if (show === "bare") note(decl, spec);
  }
  for (const call of [...sf.getDescendantsOfKind(SyntaxKind.CallExpression), ...sf.getDescendantsOfKind(SyntaxKind.NewExpression)]) {
    count.calls++;
    let sym = call.getExpression().getSymbol();
    if (sym?.isAlias()) sym = sym.getAliasedSymbol() ?? sym;
    const decls = sym?.getDeclarations() ?? [];
    if (decls.some((d) => inRepo.has(d.getSourceFile().getFilePath()))) count.repo++;
    else if (decls.length) count.library++;
    else {
      count.unresolved++;
      if (show === "unresolved") note(call, call.getExpression().getText().slice(0, 80));
    }
  }
}

const pct = (n: number, of: number) => (of ? ((100 * n) / of).toFixed(1) + "%" : "-");
console.log(`${files.length} files, ${configs.length} config files, ${((Date.now() - started) / 1000).toFixed(1)} s`);
console.log(`bare imports found in the repo  ${String(count.bareInRepo).padStart(7)} of ${count.bare}  ${pct(count.bareInRepo, count.bare)}`);
console.log(`relative imports found           ${String(count.relativeFound).padStart(7)} of ${count.relative}  ${pct(count.relativeFound, count.relative)}`);
console.log(`calls and new                   ${String(count.calls).padStart(7)}`);
console.log(`  to repo code                  ${String(count.repo).padStart(7)}  ${pct(count.repo, count.calls)}`);
console.log(`  to a library (lib.d.ts)       ${String(count.library).padStart(7)}  ${pct(count.library, count.calls)}`);
console.log(`  unresolved                    ${String(count.unresolved).padStart(7)}  ${pct(count.unresolved, count.calls)}`);
if (show) {
  const step = Math.max(1, Math.floor(examples.length / showCount));
  console.log(`\n${examples.length} "${show}", every ${step}th:`);
  for (let i = 0; i < examples.length && i / step < showCount; i += step) console.log("  " + examples[i]);
}
