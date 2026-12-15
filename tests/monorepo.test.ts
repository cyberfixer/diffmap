import { describe, it, expect, afterEach } from "vitest";
import { createFixtureRepo, type FixtureRepo } from "./fixtures/repo.js";
import { AnalyzeRangeUseCase } from "../src/application/use-cases/analyze-range.js";
import { GitDiffReader } from "../src/infrastructure/git/git-diff-reader.js";
import { GitSourceReader } from "../src/infrastructure/git/git-source-reader.js";
import { TsMorphAdapter } from "../src/infrastructure/parsers/typescript/ts-morph.adapter.js";
import { TsMorphCallGraph } from "../src/infrastructure/parsers/typescript/ts-morph-call-graph.js";
import { isWorkspaceConfig, pnpmPackages } from "../src/application/projects.js";
import type { AnalysisResult } from "../src/domain/analysis-result.js";

let repo: FixtureRepo | null = null;
afterEach(() => {
  repo?.cleanup();
  repo = null;
});

const SHARED = (body: string) => `export function formatPrice(cents: number): string {\n  return ${body};\n}\n`;
const CALLER = (from: string) => `import { formatPrice } from "${from}";\nexport function showTotal(cents: number) {\n  return formatPrice(cents);\n}\n`;
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

/** Write the files, change `formatPrice` in `changed`, and analyse the change. */
function analyse(files: Record<string, string>, changed: string): AnalysisResult {
  repo = createFixtureRepo();
  for (const [path, source] of Object.entries(files)) repo.write(path, source);
  repo.write(changed, SHARED("`$${cents / 100}`"));
  repo.commit("initial");
  repo.write(changed, SHARED("`$${(cents / 100).toFixed(2)}`"));
  repo.commit("change");
  return new AnalyzeRangeUseCase(new GitDiffReader(repo.dir), new GitSourceReader(repo.dir), [new TsMorphAdapter()], [new TsMorphCallGraph()]).execute("HEAD~1", "HEAD");
}

const callersOf = (result: AnalysisResult, target: string): string[] =>
  result.edges.filter((e) => e.to === target && e.kind === "calls").map((e) => e.from).sort();

/** npm workspaces: packages/shared builds to dist/, which is not in the repo. */
const NPM = {
  "package.json": json({ name: "acme", private: true, workspaces: ["packages/*", "apps/*"] }),
  "packages/shared/package.json": json({ name: "@org/shared", main: "dist/index.js", types: "dist/index.d.ts" }),
  "packages/shared/src/index.ts": 'export * from "./price";\n',
  "apps/api/package.json": json({ name: "@org/api", dependencies: { "@org/shared": "*" } }),
  "apps/api/src/orders.ts": CALLER("@org/shared"),
};

describe("a call into another package of the monorepo", () => {
  it("npm workspaces: main and types point at dist/, the source in src/ is linked", () => {
    const result = analyse(NPM, "packages/shared/src/price.ts");
    expect(callersOf(result, "packages/shared/src/price.ts#formatPrice")).toEqual(["apps/api/src/orders.ts#showTotal"]);
  });

  it("pnpm-workspace.yaml, with no workspaces in package.json", () => {
    const files = {
      ...NPM,
      "package.json": json({ name: "acme", private: true }),
      "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n  - \"apps/*\" # the apps\n",
    };
    const result = analyse(files, "packages/shared/src/price.ts");
    expect(callersOf(result, "packages/shared/src/price.ts#formatPrice")).toEqual(["apps/api/src/orders.ts#showTotal"]);
  });

  it("a package that is not in the workspaces globs is still found by its name", () => {
    const files = { ...NPM, "package.json": json({ name: "acme", private: true }) };
    const result = analyse(files, "packages/shared/src/price.ts");
    expect(callersOf(result, "packages/shared/src/price.ts#formatPrice")).toEqual(["apps/api/src/orders.ts#showTotal"]);
  });

  it("a subpath with no exports map: @org/shared/price is the package's src/price.ts", () => {
    const files = { ...NPM, "apps/api/src/orders.ts": CALLER("@org/shared/price") };
    const result = analyse(files, "packages/shared/src/price.ts");
    expect(callersOf(result, "packages/shared/src/price.ts#formatPrice")).toEqual(["apps/api/src/orders.ts#showTotal"]);
  });

  it("tsconfig paths win over the package when both could resolve the name", () => {
    const files = {
      ...NPM,
      "tsconfig.json": json({ compilerOptions: { baseUrl: ".", paths: { "@org/shared": ["libs/shared-copy/index.ts"] } } }),
      "libs/shared-copy/index.ts": 'export * from "./price";\n',
      "libs/shared-copy/price.ts": SHARED("String(cents)"),
    };
    const result = analyse(files, "packages/shared/src/price.ts");
    expect(callersOf(result, "packages/shared/src/price.ts#formatPrice")).toEqual([]);
    expect(result.nodes.find((n) => n.id === "apps/api/src/orders.ts#showTotal")).toBeUndefined();
  });

  it("an external package (not in the repo) stays unresolved", () => {
    const files = {
      ...NPM,
      "apps/api/src/orders.ts": 'import { formatPrice } from "currency-formatter";\nexport function showTotal(cents: number) {\n  return formatPrice(cents);\n}\n',
    };
    const result = analyse(files, "packages/shared/src/price.ts");
    expect(callersOf(result, "packages/shared/src/price.ts#formatPrice")).toEqual([]);
  });
});

describe("the monorepo's layout", () => {
  it("knows the files that describe it", () => {
    expect(["package.json", "packages/a/package.json", "apps/web/project.json", "pnpm-workspace.yaml", "nx.json"].every(isWorkspaceConfig)).toBe(true);
    expect(["node_modules/x/package.json", "apps/nx.json", "src/package.ts", "tsconfig.json"].some(isWorkspaceConfig)).toBe(false);
  });

  it("reads pnpm-workspace.yaml as a block or inline", () => {
    expect(pnpmPackages("packages:\n  - 'packages/*'\n  - apps/** # all\n\ncatalog:\n  - x\n")).toEqual(["packages/*", "apps/**"]);
    expect(pnpmPackages('packages: ["libs/*", \'tools\']\n')).toEqual(["libs/*", "tools"]);
    expect(pnpmPackages("onlyBuiltDependencies:\n  - esbuild\n")).toEqual([]);
  });
});
