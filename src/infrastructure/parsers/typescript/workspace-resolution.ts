import { posix } from "node:path";
import { ts } from "ts-morph";
import type { Workspace, WorkspacePackage } from "../../../application/projects.js";

/** Folders a build writes to: `dist/esm/utils.js` was built from `src/utils.ts` (or `utils.ts`). */
const BUILD_DIRS = /^((dist|build|lib|out|esm|cjs|es|mjs|types|typings|umd|bundle|commonjs|module)(\/|$))+/;
/** What a target's extension may be, as written (`.d.ts`, `.js`, `.mjs`...). */
const EXTENSION = /(\.d)?\.([cm]?[jt]sx?)$/;

/**
 * Finds the packages of a monorepo in the repo itself, where Node would look in node_modules:
 * `import { x } from "@org/shared"` (a workspace package) and `import "#utils"` (package.json
 * `imports`). Reads `exports` (conditions and `./*` patterns), `types`, `typings`, `module`, `main`,
 * and when they point at a build that is not in the repo (dist/, build/, lib/...), takes the source
 * it was built from (src/...). Files are mounted at "/" + their path in the repo.
 */
export class WorkspaceResolution {
  private readonly cache = new Map<string, ts.ResolvedModuleFull | undefined>();

  constructor(private readonly workspace: Workspace) {}

  /** Whether there is anything to resolve this way. */
  get any(): boolean {
    return this.workspace.packages.size > 0 || [...this.workspace.manifests.values()].some((m) => m.imports !== undefined);
  }

  /** The source file an import of a workspace package (or a `#` import) points at, if the repo has it. */
  resolve(name: string, fromFile: string, exists: (path: string) => boolean): ts.ResolvedModuleFull | undefined {
    if (name.startsWith("#")) {
      const owner = this.nearestWithImports(fromFile);
      if (!owner) return undefined;
      return this.cached(`${owner.dir}|${name}`, () => {
        // `"#db": "./src/db.ts"`, or a package: `"#db": "@org/db"`.
        const targets = mapTargets(owner.manifest.imports, name);
        const packages = targets.filter((t) => !t.startsWith(".") && !t.startsWith("#"));
        return this.first(targets.flatMap((t) => candidates(owner.dir, t)), exists) ?? this.firstBare(packages, fromFile, exists);
      });
    }
    if (name.startsWith(".") || name.startsWith("/")) return undefined;
    return this.cached(name, () => {
      const at = this.packageOf(name);
      return at ? this.first(packageTargets(at.pkg, at.sub).flatMap((t) => candidates(at.pkg.dir, t)), exists) : undefined;
    });
  }

  /** Whether `name` (a bare import, a `#` import) names one of the repo's own packages, resolved or not. */
  owns(name: string): boolean {
    return name.startsWith("#") || this.packageOf(name) !== undefined;
  }

  /** `@org/shared/utils` -> the package `@org/shared` and the subpath `./utils`. */
  private packageOf(name: string): { pkg: WorkspacePackage; sub: string } | undefined {
    const parts = name.split("/");
    const length = name.startsWith("@") ? 2 : 1;
    const pkg = this.workspace.packages.get(parts.slice(0, length).join("/"));
    if (!pkg) return undefined;
    const rest = parts.slice(length).join("/");
    return { pkg, sub: rest ? `./${rest}` : "." };
  }

  private nearestWithImports(file: string): { dir: string; manifest: Record<string, unknown> } | undefined {
    let dir = posix.dirname(file.replace(/^\//, ""));
    for (;;) {
      const key = dir === "." ? "" : dir;
      const manifest = this.workspace.manifests.get(key);
      if (manifest) return manifest.imports && typeof manifest.imports === "object" ? { dir: key, manifest } : undefined; // the nearest package.json decides
      if (key === "") return undefined;
      dir = posix.dirname(dir);
    }
  }

  private firstBare(names: string[], fromFile: string, exists: (path: string) => boolean): ts.ResolvedModuleFull | undefined {
    for (const n of names) {
      const r = this.resolve(n, fromFile, exists);
      if (r) return r;
    }
    return undefined;
  }

  private first(paths: string[], exists: (path: string) => boolean): ts.ResolvedModuleFull | undefined {
    const found = paths.find(exists);
    if (!found) return undefined;
    const extension = found.endsWith(".d.ts") ? ts.Extension.Dts : found.endsWith(".tsx") ? ts.Extension.Tsx : ts.Extension.Ts;
    return { resolvedFileName: found, extension, isExternalLibraryImport: false };
  }

  private cached(key: string, work: () => ts.ResolvedModuleFull | undefined): ts.ResolvedModuleFull | undefined {
    if (!this.cache.has(key)) this.cache.set(key, work());
    return this.cache.get(key);
  }
}

/** Where a package's subpath may be written, best first: its `exports`, then the classic fields, then the folder itself. */
function packageTargets(pkg: WorkspacePackage, sub: string): string[] {
  const m = pkg.manifest;
  const out = m.exports !== undefined ? mapTargets(m.exports, sub) : [];
  if (sub === ".") {
    for (const field of ["source", "types", "typings", "module", "main"]) if (typeof m[field] === "string") out.push(m[field]);
    out.push("./src/index", "./index");
  } else {
    out.push(sub, `./src/${sub.slice(2)}`);
  }
  return out;
}

/**
 * The targets an `exports` or `imports` map gives for a subpath (`.`, `./utils`, `#db`): the exact
 * key, else the `*` pattern with the longest prefix. Every condition's target is kept, in the
 * order written (types, import, require, default...): built files of each lead to the same source.
 */
export function mapTargets(map: unknown, sub: string): string[] {
  if (map === null || map === undefined) return [];
  // `"exports": "./index.js"` or `{ "import": ..., "require": ... }`: the package's main entry.
  const isMap = typeof map === "object" && !Array.isArray(map) && Object.keys(map).some((k) => k.startsWith(".") || k.startsWith("#"));
  if (!isMap) return sub === "." ? conditionTargets(map) : [];
  const entries = map as Record<string, unknown>;
  if (sub in entries) return conditionTargets(entries[sub]);
  let best: { prefix: string; value: unknown; star: string } | undefined;
  for (const [key, value] of Object.entries(entries)) {
    const star = key.indexOf("*");
    const prefix = star >= 0 ? key.slice(0, star) : key.endsWith("/") ? key : null;
    if (prefix === null) continue;
    const suffix = star >= 0 ? key.slice(star + 1) : "";
    if (!sub.startsWith(prefix) || !sub.endsWith(suffix) || sub.length < prefix.length + suffix.length) continue;
    if (!best || prefix.length > best.prefix.length) best = { prefix, value, star: sub.slice(prefix.length, sub.length - suffix.length) };
  }
  if (!best) return [];
  const { star, prefix } = best;
  return conditionTargets(best.value).map((t) => (t.includes("*") ? t.split("*").join(star) : prefix.endsWith("/") && t.endsWith("/") ? t + star : t));
}

function conditionTargets(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(conditionTargets);
  if (value && typeof value === "object") return Object.values(value).flatMap(conditionTargets);
  return []; // null: not exported
}

/**
 * The files a target may be in the repo, as "/" paths: the TypeScript file itself
 * (`./dist/index.js` -> `dist/index.ts`), then the source of a build (`src/index.ts`, `index.ts`);
 * declaration files last, since calls are linked to code, not to declarations.
 */
function candidates(dir: string, target: string): string[] {
  if (!target.startsWith(".")) return [];
  const clean = posix.normalize(target).replace(/^\.\//, "");
  if (clean.startsWith("..")) return [];
  const stem = clean.replace(EXTENSION, "") || "index";
  const stems = [stem];
  const rest = stem.replace(BUILD_DIRS, "");
  if (rest !== stem) stems.push(rest ? `src/${rest}` : "src/index", rest || "index");
  const at = (p: string) => "/" + posix.join(dir, p);
  const code = stems.flatMap((s) => [`${s}.ts`, `${s}.tsx`, `${s}/index.ts`, `${s}/index.tsx`]);
  const declarations = stems.flatMap((s) => [`${s}.d.ts`, `${s}/index.d.ts`]);
  const exact = /\.(tsx?)$/.test(clean) && !clean.endsWith(".d.ts") ? [clean] : [];
  return [...new Set([...exact, ...code, ...declarations])].map(at);
}
