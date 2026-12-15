import { posix } from "node:path";

/**
 * The files that say how a JavaScript/TypeScript monorepo is split into projects:
 * every `package.json` and Nx `project.json`, and at the root `pnpm-workspace.yaml` and `nx.json`.
 * Small files; what lives under node_modules is never read.
 */
export const isWorkspaceConfig = (path: string): boolean =>
  !/(^|\/)node_modules\//.test(path) && (/(^|\/)(package|project)\.json$/.test(path) || path === "pnpm-workspace.yaml" || path === "nx.json");

/** A package of the repo: a folder with a package.json that has a name. */
export interface WorkspacePackage {
  name: string;
  /** Its folder in the repo ("" for the root). */
  dir: string;
  /** The parsed package.json: `main`, `types`, `exports`... */
  manifest: Record<string, unknown>;
  /** Listed by the workspaces globs (package.json "workspaces", pnpm-workspace.yaml). */
  member: boolean;
}

/**
 * The monorepo layout at head, read from its config files (see isWorkspaceConfig):
 * which package each name is (so `import "@org/shared"` can be found in the repo without
 * node_modules), and which project each file belongs to (shown on the page).
 *
 * A file's project is its nearest folder that is an Nx project (project.json: its `name`,
 * else its package.json's name) or a workspace package (its name). The repo's root is never
 * a project: a repo with a single project shows none.
 */
export class Workspace {
  /** Packages by name: workspace members first, then the shallowest. */
  readonly packages = new Map<string, WorkspacePackage>();
  /** Every package.json by folder, named or not (for `imports`, which reads the nearest one). */
  readonly manifests = new Map<string, Record<string, unknown>>();
  private readonly projectByDir = new Map<string, string>();

  constructor(configs: { path: string; source: string }[]) {
    const files = new Map(configs.filter((c) => isWorkspaceConfig(c.path)).map((c) => [c.path, c.source]));
    for (const [path, source] of files) {
      if (posix.basename(path) !== "package.json") continue;
      const manifest = parseJson(source);
      if (manifest) this.manifests.set(dirOf(path), manifest);
    }

    const root = this.manifests.get("");
    const globs = [...workspaceGlobs(root?.workspaces), ...pnpmPackages(files.get("pnpm-workspace.yaml") ?? "")];
    const isMember = globMatcher(globs);
    // An Nx workspace without workspaces globs: Nx takes every package.json as a project.
    const nxAll = globs.length === 0 && files.has("nx.json");

    const found: WorkspacePackage[] = [];
    for (const [dir, manifest] of this.manifests) {
      if (typeof manifest.name !== "string" || !manifest.name) continue;
      found.push({ name: manifest.name, dir, manifest, member: dir !== "" && isMember(dir) });
    }
    // Two folders with one name (a copy in an example, a fixture): the member wins, else the shallowest.
    found.sort((a, b) => Number(b.member) - Number(a.member) || depth(a.dir) - depth(b.dir) || a.dir.localeCompare(b.dir));
    for (const p of found) if (!this.packages.has(p.name)) this.packages.set(p.name, p);

    for (const p of found) if (p.dir !== "" && (p.member || nxAll)) this.projectByDir.set(p.dir, p.name);
    for (const [path, source] of files) {
      if (posix.basename(path) !== "project.json") continue;
      const dir = dirOf(path);
      if (dir === "") continue;
      const name = parseJson(source)?.name;
      const pkgName = this.manifests.get(dir)?.name;
      this.projectByDir.set(dir, typeof name === "string" && name ? name : typeof pkgName === "string" && pkgName ? pkgName : posix.basename(dir));
    }
  }

  /** Whether the repo is split into projects at all. */
  get hasProjects(): boolean {
    return this.projectByDir.size > 0;
  }

  /** The project a file of the repo belongs to, if any. */
  projectOf(file: string): string | undefined {
    if (!this.projectByDir.size) return undefined;
    for (let dir = dirOf(file); dir !== ""; dir = dirOf(dir)) {
      const name = this.projectByDir.get(dir);
      if (name !== undefined) return name;
    }
    return undefined;
  }
}

const dirOf = (path: string): string => {
  const dir = posix.dirname(path);
  return dir === "." ? "" : dir;
};
const depth = (dir: string): number => (dir === "" ? 0 : dir.split("/").length);

function parseJson(source: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(source.replace(/^\uFEFF/, ""));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** package.json "workspaces": a list of globs, or `{ "packages": [...] }` (yarn). */
function workspaceGlobs(value: unknown): string[] {
  const list = Array.isArray(value) ? value : value && typeof value === "object" ? (value as { packages?: unknown }).packages : undefined;
  return Array.isArray(list) ? list.filter((g): g is string => typeof g === "string") : [];
}

/** The `packages:` list of a pnpm-workspace.yaml, as a block (`- "apps/*"`) or inline (`["apps/*"]`). */
export function pnpmPackages(yaml: string): string[] {
  const lines = yaml.split(/\r?\n/);
  const at = lines.findIndex((l) => /^packages\s*:/.test(l));
  if (at < 0) return [];
  const unquote = (s: string) => s.replace(/\s+#.*$/, "").trim().replace(/^(['"])(.*)\1$/, "$2");
  const inline = lines[at].replace(/^packages\s*:/, "").trim();
  if (inline.startsWith("[")) {
    return inline.replace(/^\[|\].*$/g, "").split(",").map(unquote).filter(Boolean);
  }
  const out: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (!item) break; // the next key
    const glob = unquote(item[1]);
    if (glob) out.push(glob);
  }
  return out;
}

/** Whether a folder is matched by workspace globs (`packages/*`, `apps/**`, `!**\/test/**`). */
function globMatcher(globs: string[]): (dir: string) => boolean {
  const toRegExp = (glob: string): RegExp => {
    const clean = glob.replace(/^\.\//, "").replace(/\/+$/, "");
    let re = "";
    let braces = 0;
    for (let i = 0; i < clean.length; i++) {
      const c = clean[i];
      if (clean.startsWith("**/", i)) {
        re += "(?:.*/)?";
        i += 2;
      } else if (clean.startsWith("**", i)) {
        re += ".*";
        i += 1;
      } else if (c === "*") re += "[^/]*";
      else if (c === "?") re += "[^/]";
      else if (c === "{") {
        re += "(?:";
        braces++;
      } else if (c === "}" && braces > 0) {
        re += ")";
        braces--;
      } else if (c === "," && braces > 0) re += "|";
      else re += c.replace(/[.+^$()|[\]\\{}]/g, "\\$&");
    }
    return new RegExp(`^${re}$`);
  };
  const yes = globs.filter((g) => !g.startsWith("!")).map(toRegExp);
  const no = globs.filter((g) => g.startsWith("!")).map((g) => toRegExp(g.slice(1)));
  return (dir) => yes.some((r) => r.test(dir)) && !no.some((r) => r.test(dir));
}
