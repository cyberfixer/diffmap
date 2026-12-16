import { posix } from "node:path";

/**
 * What a Gradle build lets a file reach (Java, Kotlin, Scala): the code of its own module and of
 * the modules its build file depends on, and test code only from test code.
 *
 * - A module is a folder with a `build.gradle.kts` among the files; a file belongs to the
 *   nearest one above it. Its dependencies are the `project(":core:util")` its build file names,
 *   relative to the folder of the `settings.gradle.kts` above it (or the repo's root). Through a
 *   dependency, the modules that one names with `api(...)` are reached too.
 * - A source set is the folder after `src/` (`src/main/java/...`, `src/test/java/...`). One whose
 *   name says test (`test`, `androidTest`, `testFixtures`, `testShared`) is test code: only test
 *   code reaches it, and in another module only its `testFixtures`. Dependencies a build file
 *   lists for tests only (`testImplementation(...)`) count for test code only.
 * - Gradle's own scripts (`*.gradle.kts`) are a world of their own: they reach no app code, and
 *   no app code reaches them.
 *
 * A file in no module, or a repo without build files (or with Groovy ones, not read here),
 * reaches everything, as before.
 */
export class BuildUnits {
  /** Module folder -> what its build file depends on: [module folder, for tests only, through `api`]. */
  private readonly deps = new Map<string, { module: string; testOnly: boolean; api: boolean }[]>();
  private readonly modules: string[];
  private readonly unitCache = new Map<string, Unit>();
  private readonly reachCache = new Map<string, boolean>();
  private readonly closureCache = new Map<string, Set<string>>();

  constructor(files: { path: string; source: string }[]) {
    const settings = files.filter((f) => posix.basename(f.path) === "settings.gradle.kts").map((f) => dirOf(f.path));
    const builds = files.filter((f) => posix.basename(f.path) === "build.gradle.kts");
    for (const b of builds) {
      const module = dirOf(b.path);
      // The settings file above the module says where `:a:b` starts.
      const root = settings.filter((s) => s === "" || module === s || module.startsWith(s + "/")).sort((a, b) => b.length - a.length)[0] ?? "";
      const list: { module: string; testOnly: boolean; api: boolean }[] = [];
      for (const m of b.source.matchAll(/\b(\w+)\s*\(\s*(?:testFixtures\s*\(\s*)?project\s*\(\s*(?:path\s*=\s*)?"(:[\w:.-]*)"/g)) {
        const [, config, path] = m;
        const dir = path.split(":").filter(Boolean).join("/");
        list.push({ module: root && dir ? `${root}/${dir}` : root || dir, testOnly: /^(test|androidTest)/.test(config), api: /^api$|Api$/.test(config) });
      }
      this.deps.set(module, list);
    }
    // Deepest first, so a file finds its nearest module.
    this.modules = [...this.deps.keys()].sort((a, b) => b.length - a.length);
  }

  /** Whether code in `from` can use code in `to`. */
  canReach(from: string, to: string): boolean {
    if (from === to || this.deps.size === 0) return true;
    const a = this.unitOf(from);
    const b = this.unitOf(to);
    if (a.script || b.script) return a.script && b.script;
    const key = `${a.key}>${b.key}`;
    let known = this.reachCache.get(key);
    if (known === undefined) this.reachCache.set(key, (known = this.reaches(a, b)));
    return known;
  }

  private reaches(a: Unit, b: Unit): boolean {
    if (b.test && !a.test) return false;
    if (a.module === null || b.module === null) return true;
    if (a.module === b.module) return true;
    if (b.test && b.set !== "testFixtures") return false;
    return this.closure(a.module, a.test).has(b.module);
  }

  /** The modules a module's code (or its test code) compiles against. */
  private closure(module: string, test: boolean): Set<string> {
    const key = `${module}\n${test}`;
    const known = this.closureCache.get(key);
    if (known) return known;
    const out = new Set<string>();
    const direct = (this.deps.get(module) ?? []).filter((d) => test || !d.testOnly);
    const todo = direct.map((d) => d.module);
    while (todo.length) {
      const m = todo.pop()!;
      if (out.has(m)) continue;
      out.add(m);
      // What a dependency exposes with `api(...)` comes with it.
      for (const d of this.deps.get(m) ?? []) if (d.api && !d.testOnly) todo.push(d.module);
    }
    this.closureCache.set(key, out);
    return out;
  }

  private unitOf(path: string): Unit {
    const known = this.unitCache.get(path);
    if (known) return known;
    const script = /\.gradle\.kts$/.test(path);
    const module = this.modules.find((m) => m === "" || path.startsWith(m + "/")) ?? null;
    const rest = module === null || module === "" ? path : path.slice(module.length + 1);
    const set = /^src\/([^/]+)\//.exec(rest)?.[1] ?? "";
    const test = /test/i.test(set);
    const unit: Unit = { key: `${module ?? "?"}|${set}|${script}`, module, set, test, script };
    this.unitCache.set(path, unit);
    return unit;
  }
}

interface Unit {
  key: string;
  module: string | null;
  set: string;
  test: boolean;
  script: boolean;
}

const dirOf = (path: string): string => {
  const d = posix.dirname(path);
  return d === "." ? "" : d;
};
