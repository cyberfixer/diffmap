import { posix } from "node:path";
import { ts } from "ts-morph";
import type { Workspace, WorkspacePackage } from "../../../application/projects.js";

/** Folders a build writes to: `dist/esm/utils.js` was built from `src/utils.ts` (or `utils.ts`). */
const BUILD_DIRS = /^((dist|build|lib|out|esm|cjs|es|mjs|types|typings|umd|bundle|commonjs|module)(\/|$))+/;
/** What a target's extension may be, as written (`.d.ts`, `.js`, `.mjs`...). */
const EXTENSION = /(\.d)?\.([cm]?[jt]sx?)$/;

/**
 * Finds the packages of a monorepo in the repo itself, where Node would look in node_modules:
 * `import { x } from "@org/shared"` (a workspace package). Reads `types`, `typings`, `module`, `main`,
 * and when they point at a build that is not in the repo (dist/, build/, lib/...), takes the source
 * it was built from (src/...). Files are mounted at "/" + their path in the repo.
 */
export class WorkspaceResolution {
  private readonly cache = new Map<string, ts.ResolvedModuleFull | undefined>();

  constructor(private readonly workspace: Workspace) {}

  /** Whether there is anything to resolve this way. */
  get any(): boolean {
    return this.workspace.packages.size > 0;
  }

  /** The source file an import of a workspace package points at, if the repo has it. */
  resolve(name: string, fromFile: string, exists: (path: string) => boolean): ts.ResolvedModuleFull | undefined {
    if (name.startsWith(".") || name.startsWith("/")) return undefined;
    return this.cached(name, () => {
      const at = this.packageOf(name);
      return at ? this.first(packageTargets(at.pkg, at.sub).flatMap((t) => candidates(at.pkg.dir, t)), exists) : undefined;
    });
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

/** Where a package's subpath may be written, best first: the classic fields, then the folder itself. */
function packageTargets(pkg: WorkspacePackage, sub: string): string[] {
  const m = pkg.manifest;
  const out: string[] = [];
  if (sub === ".") {
    for (const field of ["source", "types", "typings", "module", "main"]) if (typeof m[field] === "string") out.push(m[field]);
    out.push("./src/index", "./index");
  } else {
    out.push(sub, `./src/${sub.slice(2)}`);
  }
  return out;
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
