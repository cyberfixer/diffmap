import { describe, it, expect, afterEach } from "vitest";
import { createFixtureRepo, type FixtureRepo } from "./fixtures/repo.js";
import { AnalyzeRangeUseCase } from "../src/application/use-cases/analyze-range.js";
import { GitDiffReader } from "../src/infrastructure/git/git-diff-reader.js";
import { GitSourceReader } from "../src/infrastructure/git/git-source-reader.js";
import { TsMorphAdapter } from "../src/infrastructure/parsers/typescript/ts-morph.adapter.js";
import { TsMorphCallGraph } from "../src/infrastructure/parsers/typescript/ts-morph-call-graph.js";
import { BaseLines } from "../src/application/base-lines.js";

function makeAnalyzer(cwd: string) {
  return new AnalyzeRangeUseCase(
    new GitDiffReader(cwd),
    new GitSourceReader(cwd),
    [new TsMorphAdapter()],
    [new TsMorphCallGraph()],
  );
}

let repo: FixtureRepo | null = null;
afterEach(() => {
  repo?.cleanup();
  repo = null;
});

const SERVICE_V1 = `export class TasksService {
  findOne(id: number) {
    return { id };
  }
  update(id: number) {
    return this.findOne(id);
  }
}
`;

const SERVICE_V2 = `export class TasksService {
  findOne(id: number) {
    return { id };
  }
  update(id: number) {
    if (id < 0) throw new Error("bad");
    return this.findOne(id);
  }
}
`;

const CONTROLLER = `import { TasksService } from "./tasks.service";

@Controller("tasks")
export class TasksController {
  constructor(private readonly service: TasksService) {}

  @Patch(":id")
  update(id: number) {
    return this.service.update(id);
  }
}
`;

describe("symbol diffs", () => {
  it("attaches the symbol's own add/del/context lines", () => {
    repo = createFixtureRepo();
    repo.write("src/tasks.service.ts", SERVICE_V1);
    repo.commit("initial");
    repo.write("src/tasks.service.ts", SERVICE_V2);
    repo.commit("guard");

    const result = makeAnalyzer(repo.dir).execute("HEAD~1", "HEAD");
    const sym = result.symbols.find((s) => s.name === "TasksService.update")!;

    expect(sym.id).toBe("src/tasks.service.ts#TasksService.update");
    const added = sym.diff.filter((l) => l.type === "add");
    expect(added).toHaveLength(1);
    expect(added[0].text).toContain("throw new Error");
    expect(added[0].oldLine).toBeNull();
    expect(sym.diff.some((l) => l.type === "ctx")).toBe(true);
  });
});

describe("call graph", () => {
  it("links a changed method to its caller in another file", () => {
    repo = createFixtureRepo();
    repo.write("src/tasks.service.ts", SERVICE_V1);
    repo.write("src/tasks.controller.ts", CONTROLLER);
    repo.commit("initial");
    repo.write("src/tasks.service.ts", SERVICE_V2);
    repo.commit("guard");

    const result = makeAnalyzer(repo.dir).execute("HEAD~1", "HEAD");
    const byId = new Map(result.nodes.map((n) => [n.id, n]));

    const changed = byId.get("src/tasks.service.ts#TasksService.update")!;
    const caller = byId.get("src/tasks.controller.ts#TasksController.update")!;
    const callee = byId.get("src/tasks.service.ts#TasksService.findOne")!;

    expect(changed.changed).toBe(true);
    expect(changed.status).toBe("modified");
    expect(caller.changed).toBe(false);
    expect(caller.labels).toEqual(['@Patch(":id")']);
    expect(callee.changed).toBe(false);

    expect(result.edges).toContainEqual(expect.objectContaining({
      from: caller.id,
      to: changed.id,
      kind: "calls",
    }));
    expect(result.edges).toContainEqual(expect.objectContaining({
      from: changed.id,
      to: callee.id,
      kind: "calls",
    }));
  });

  it("links calls that leave out optional arguments, constructors, overloads and other names", () => {
    const LIB = (v: number) => `export function pick(a: string): string;
export function pick(a: string, b: number): string;
export function pick(a: string, b?: number): string {
  return a + (b ?? ${v});
}
export class Store {
  constructor(private name?: string) { this.name = name ?? "n${v}"; }
  load(id: number, opts?: { fresh: boolean }): string { return id + "${v}"; }
}
`;
    repo = createFixtureRepo();
    repo.write("src/lib.ts", LIB(0));
    repo.write("src/use.ts", `import { pick, Store } from "./lib";
export function noArg() { return pick("a"); }
export function bothArgs() { return pick("a", 2); }
export function alias() { const f = pick; return f("z"); }
export function make() { return new Store(); }
export function makeNamed() { return new Store("x").load(1); }
export function chained(s?: Store) { return s?.load(3); }
`);
    repo.commit("initial");
    repo.write("src/lib.ts", LIB(1));
    repo.commit("change");

    const edges = makeAnalyzer(repo.dir).execute("HEAD~1", "HEAD").edges
      .filter((e) => e.kind === "calls")
      .map((e) => `${e.from.split("#")[1]} -> ${e.to.split("#")[1]}`);
    expect(edges).toEqual(expect.arrayContaining([
      "noArg -> pick",              // optional argument left out
      "bothArgs -> pick",           // the second overload
      "alias -> pick",              // through another name
      "make -> Store.constructor",  // new, no arguments
      "makeNamed -> Store.constructor",
      "makeNamed -> Store.load",
      "chained -> Store.load",      // s?.load()
    ]));
  });

  it("records where each call is written and the caller's whole source", () => {
    repo = createFixtureRepo();
    repo.write("src/tasks.service.ts", SERVICE_V1);
    repo.write("src/tasks.controller.ts", CONTROLLER);
    repo.commit("initial");
    repo.write("src/tasks.service.ts", SERVICE_V2);
    repo.commit("guard");

    const result = makeAnalyzer(repo.dir).execute("HEAD~1", "HEAD");
    const edge = result.edges.find(
      (e) => e.from === "src/tasks.controller.ts#TasksController.update" && e.to === "src/tasks.service.ts#TasksService.update"
    )!;
    expect(edge.sites).toEqual([{ line: 9, text: "    return this.service.update(id);" }]);

    const caller = result.nodes.find((n) => n.id === edge.from)!;
    expect(caller.line).toBe(7); // starts at its decorator
    expect(caller.endLine).toBe(10);
    expect(caller.code).toEqual([
      '  @Patch(":id")',
      "  update(id: number) {",
      "    return this.service.update(id);",
      "  }",
    ]);

    // Changed symbols are shown from the file view, so they carry no copy of their code.
    expect(result.nodes.find((n) => n.id === edge.to)!.code).toBeUndefined();
  });

  it("describes the range with branch names and commit count", () => {
    repo = createFixtureRepo();
    repo.write("src/tasks.service.ts", SERVICE_V1);
    repo.commit("initial");
    repo.git("checkout", "-b", "feature/guard");
    repo.write("src/tasks.service.ts", SERVICE_V2);
    repo.commit("Guard negative ids");

    const result = makeAnalyzer(repo.dir).execute("main", "HEAD");
    expect(result.range).toEqual({
      baseName: "main",
      headName: "feature/guard",
      commits: 1,
      title: "Guard negative ids",
    });
  });

  it("ignores calls into external packages", () => {
    repo = createFixtureRepo();
    repo.write(
      "src/a.ts",
      `import { pick } from "lodash";\nexport function a(o: object) {\n  return pick(o, "x");\n}\n`
    );
    repo.commit("initial");
    repo.write(
      "src/a.ts",
      `import { pick } from "lodash";\nexport function a(o: object) {\n  return pick(o, "y");\n}\n`
    );
    repo.commit("change");

    const result = makeAnalyzer(repo.dir).execute("HEAD~1", "HEAD");
    expect(result.nodes.map((n) => n.name)).toEqual(["a"]);
    expect(result.edges).toHaveLength(0);
  });

  it("flags callers that still call a removed symbol", () => {
    repo = createFixtureRepo();
    repo.write(
      "src/svc.ts",
      `export class Svc {\n  count() {\n    return 1;\n  }\n  other() {\n    return 2;\n  }\n}\n`
    );
    repo.write(
      "src/use.ts",
      `import { Svc } from "./svc";\nexport function use(s: Svc) {\n  return s.count();\n}\n`
    );
    repo.commit("initial");

    repo.write(
      "src/svc.ts",
      `export class Svc {\n  other() {\n    return 2;\n  }\n}\n`
    );
    repo.commit("drop count");

    const result = makeAnalyzer(repo.dir).execute("HEAD~1", "HEAD");
    const removed = result.nodes.find((n) => n.name === "Svc.count")!;

    expect(removed.status).toBe("removed");
    expect(result.edges).toContainEqual(expect.objectContaining({
      from: "src/use.ts#use",
      to: "src/svc.ts#Svc.count",
      kind: "calls-removed",
    }));
  });

  it("links a call to a removed method only through a receiver of its class, not a library's same-named method", () => {
    // NestJS + Prisma: the Prisma client is generated into node_modules, so `this.prisma.user.count()` can't be resolved.
    repo = createFixtureRepo();
    repo.write("src/prisma.service.ts", `import { PrismaClient } from "@prisma/client";\nexport class PrismaService extends PrismaClient {}\n`);
    const svc = (count: string) =>
      `import { PrismaService } from "../prisma.service";\nexport class UsersService {\n  constructor(private readonly prisma: PrismaService) {}\n${count}  findAll() {\n    return this.prisma.user.findMany();\n  }\n}\n`;
    const ctl = (count: string) =>
      `import { UsersService } from "./users.service";\nexport class UsersController {\n  constructor(private readonly users: UsersService) {}\n${count}  other() {\n    return this.users.count();\n  }\n}\n`;
    repo.write("src/users/users.service.ts", svc(`  count() {\n    return this.prisma.user.count();\n  }\n`));
    repo.write("src/users/users.controller.ts", ctl(`  count() {\n    return this.users.count();\n  }\n`));
    repo.write(
      "src/stats.service.ts",
      `import { PrismaService } from "./prisma.service";\nexport class StatsService {\n  constructor(private prisma: PrismaService) {}\n  total() {\n    return this.prisma.user.count();\n  }\n}\n`
    );
    repo.commit("initial");
    repo.write("src/users/users.service.ts", svc(""));
    repo.write("src/users/users.controller.ts", ctl(""));
    repo.commit("drop count");

    const result = makeAnalyzer(repo.dir).execute("HEAD~1", "HEAD");
    const removed = result.edges.filter((e) => e.kind === "calls-removed").map((e) => `${e.from.split("#")[1]} -> ${e.to.split("#")[1]}`);
    expect(removed).toEqual(["UsersController.other -> UsersService.count"]);
  });
});

describe("calls into removed code, by name when the code before the change is not given", () => {
  /** The calls-removed edges a head-only build finds, as "caller -> removed". */
  const removedLinks = (files: Record<string, string>, removed: { id: string; name: string }[]): string[] =>
    new TsMorphCallGraph()
      .build({ files: Object.entries(files).map(([path, source]) => ({ path, source })), changedIds: [], removed, depth: 1 })
      .edges.filter((e) => e.kind === "calls-removed")
      .map((e) => `${e.from} -> ${e.to}`);
  const COUNT = [{ id: "src/count.controller.ts#CountController.count", name: "CountController.count" }];
  const USER = [{ id: "src/user.dto.ts#User", name: "User" }];

  it("does not take a bare call for a removed method of the same name", () => {
    const files = {
      "src/count.controller.ts": "export class CountController {\n  other() {\n    return 1;\n  }\n}\n",
      "src/stats.ts": "export function stats(xs: number[]) {\n  return count(xs);\n}\n",
    };
    expect(removedLinks(files, COUNT)).toEqual([]);
  });

  it("does not link a TypeScript call to removed code of another language", () => {
    const files = { "src/stats.ts": "export function stats() {\n  return count();\n}\n" };
    expect(removedLinks(files, [{ id: "app/stats.py#count", name: "count" }])).toEqual([]);
    expect(removedLinks(files, [{ id: "src/count.ts#count", name: "count" }])).toEqual(["src/stats.ts#stats -> src/count.ts#count"]);
  });

  it("still takes this.count() in the class that lost count for a call to it", () => {
    const files = { "src/count.controller.ts": "export class CountController {\n  other() {\n    return this.count();\n  }\n}\n" };
    expect(removedLinks(files, COUNT)).toEqual(["src/count.controller.ts#CountController.other -> src/count.controller.ts#CountController.count"]);
  });

  it("does not link a name imported from a package, called or written as a type", () => {
    const files = {
      "src/user.dto.ts": "export class Other {}\n",
      "src/count.ts": "export function other() {\n  return 1;\n}\n",
      "src/stats.ts":
        'import { count } from "rxjs";\nimport { User, Prisma } from "@prisma/client";\n' +
        "export function stats(u: User, where: Prisma.UserWhereInput) {\n  return count();\n}\n",
    };
    expect(removedLinks(files, [...USER, { id: "src/count.ts#count", name: "count" }])).toEqual([]);
  });

  it("still links a removed function or type imported from a file of the repo, by path or by tsconfig alias", () => {
    const files = {
      "tsconfig.json": '{ "compilerOptions": { "paths": { "@app/*": ["src/*"] } } }',
      "src/user.dto.ts": "export class Other {}\n",
      "src/count.ts": "export function other() {\n  return 1;\n}\n",
      "src/stats.ts": 'import { count } from "./count";\nexport function stats() {\n  return count();\n}\n',
      "src/show.ts": 'import { User } from "./user.dto";\nexport function show(u: User) {\n  return u;\n}\n',
      "src/gone.ts": 'import { User } from "@app/gone";\nexport function gone(u: User) {\n  return u;\n}\n',
    };
    const graph = new TsMorphCallGraph().build({
      files: Object.entries(files).filter(([p]) => p.endsWith(".ts")).map(([path, source]) => ({ path, source })),
      configs: [{ path: "tsconfig.json", source: files["tsconfig.json"] }],
      changedIds: [],
      removed: [...USER, { id: "src/count.ts#count", name: "count" }],
      depth: 1,
    });
    expect(graph.edges.filter((e) => e.kind === "calls-removed").map((e) => `${e.from} -> ${e.to}`).sort()).toEqual([
      "src/gone.ts#gone -> src/user.dto.ts#User",
      "src/show.ts#show -> src/user.dto.ts#User",
      "src/stats.ts#stats -> src/count.ts#count",
    ]);
  });

  it("still links a removed function imported from a package of the repo's own workspace", () => {
    // The whole file went with the change, so `@org/shared/count` no longer resolves; it is still repo code.
    const configs = [
      { path: "package.json", source: '{ "name": "root", "workspaces": ["packages/*"] }' },
      { path: "packages/shared/package.json", source: '{ "name": "@org/shared", "main": "dist/index.js" }' },
    ];
    const graph = new TsMorphCallGraph().build({
      files: [
        { path: "packages/shared/src/index.ts", source: "export const x = 1;\n" },
        { path: "apps/api/src/stats.ts", source: 'import { count } from "@org/shared/count";\nexport function stats() {\n  return count();\n}\n' },
        { path: "apps/api/src/other.ts", source: 'import { count } from "rxjs";\nexport function other() {\n  return count();\n}\n' },
      ],
      configs,
      changedIds: [],
      removed: [{ id: "packages/shared/src/count.ts#count", name: "count" }],
      depth: 1,
    });
    expect(graph.edges.filter((e) => e.kind === "calls-removed").map((e) => `${e.from} -> ${e.to}`)).toEqual([
      "apps/api/src/stats.ts#stats -> packages/shared/src/count.ts#count",
    ]);
  });
});

describe("calls into removed code, found in the code before the change", () => {
  const PRISMA = `import { PrismaClient } from "@prisma/client";\nexport class PrismaService extends PrismaClient {}\n`;
  const controller = (count: string) =>
    `import { PrismaService } from "./prisma.service";\nexport class CountController {\n  constructor(private readonly prismaService: PrismaService) {}\n${count}  other() {\n    return this.count();\n  }\n}\n`;
  const COUNT = `  count() {\n    return this.prismaService.user.count();\n  }\n`;
  const USERS =
    `import { count } from "rxjs";\nimport { User } from "@prisma/client";\nimport { PrismaService } from "./prisma.service";\n` +
    `export class UsersService {\n  constructor(private prismaService: PrismaService) {}\n  total(u: User) {\n    return this.prismaService.user.count({ where: { id: u.id } });\n  }\n  live() {\n    return count();\n  }\n}\n`;
  const report = (above: string, call: string) =>
    `${above}import { CountController } from "./count.controller";\nexport class ReportService {\n  constructor(private counter: CountController) {}\n  run() {\n    return ${call};\n  }\n}\n`;

  /** The calls-removed edges of the last commit, as "caller -> removed @ lines". */
  const removedLinks = (dir: string): string[] =>
    makeAnalyzer(dir)
      .execute("HEAD~1", "HEAD")
      .edges.filter((e) => e.kind === "calls-removed")
      .map((e) => `${e.from.split("#")[1]} -> ${e.to.split("#")[1]} @${e.sites!.map((s) => s.line).join(",")}`)
      .sort();

  it("links only the real callers of a removed controller method, not Prisma's or rxjs's count", () => {
    repo = createFixtureRepo();
    repo.write("src/prisma.service.ts", PRISMA);
    repo.write("src/count.controller.ts", controller(COUNT));
    repo.write("src/users.service.ts", USERS);
    repo.write("src/report.service.ts", report("", "this.counter.count()"));
    repo.commit("initial");
    repo.write("src/count.controller.ts", controller(""));
    // The caller's file changed too, above the call: the call moves down two lines.
    repo.write("src/report.service.ts", report(`// Reports.\nimport { PrismaService } from "./prisma.service";\n`, "this.counter.count()"));
    repo.commit("drop count");

    expect(removedLinks(repo.dir)).toEqual(["CountController.other -> CountController.count @5", "ReportService.run -> CountController.count @7"]);
  });

  it("matches a call on a line the change wrote by its receiver's class, as there is no before for it", () => {
    repo = createFixtureRepo();
    repo.write("src/prisma.service.ts", PRISMA);
    repo.write("src/count.controller.ts", controller(COUNT));
    repo.write("src/users.service.ts", USERS);
    repo.write("src/report.service.ts", report("", "this.counter.count()"));
    repo.commit("initial");
    repo.write("src/count.controller.ts", controller(""));
    repo.write("src/report.service.ts", report("", "this.counter.count() + 1"));
    repo.write("src/users.service.ts", USERS.replace("return count();", "return count() + 1;"));
    repo.commit("drop count");

    expect(removedLinks(repo.dir)).toEqual(["CountController.other -> CountController.count @5", "ReportService.run -> CountController.count @5"]);
  });

  it("does not link a use that now reaches other code, nor one on a line the change removed", () => {
    repo = createFixtureRepo();
    repo.write("src/util.ts", "export function count() {\n  return 1;\n}\n");
    repo.write("src/a.ts", 'import { count } from "./util";\nexport function a() {\n  return count();\n}\n');
    repo.write("src/b.ts", 'import { count } from "./util";\nexport function b() {\n  const n = count();\n  return 2;\n}\n');
    repo.write("src/c.ts", 'import { count } from "./util";\nexport function c() {\n  return count();\n}\n');
    repo.commit("initial");
    repo.write("src/util.ts", "export function total() {\n  return 1;\n}\n");
    repo.write("src/moved.ts", "export function count() {\n  return 1;\n}\n");
    repo.write("src/a.ts", 'import { count } from "./moved";\nexport function a() {\n  return count();\n}\n'); // reaches moved.ts now
    repo.write("src/b.ts", 'import { count } from "./util";\nexport function b() {\n  return 2;\n}\n'); // the call is gone
    repo.commit("move count");

    expect(removedLinks(repo.dir)).toEqual(["c -> count @3"]);
  });

  it("finds a use the name alone would miss: a renamed import, and a class passed as a value", () => {
    repo = createFixtureRepo();
    repo.write("src/user.dto.ts", "export class User {}\nexport class Other {}\n");
    repo.write("src/util.ts", "export function count() {\n  return 1;\n}\nexport function other() {\n  return 2;\n}\n");
    repo.write(
      "src/use.ts",
      'import { count as tally } from "./util";\nimport { User } from "./user.dto";\nexport function use() {\n  return tally();\n}\nexport function kind() {\n  return [User];\n}\n'
    );
    repo.commit("initial");
    repo.write("src/user.dto.ts", "export class Other {}\n");
    repo.write("src/util.ts", "export function other() {\n  return 2;\n}\n");
    repo.commit("drop count and User");

    expect(removedLinks(repo.dir)).toEqual(["kind -> User @7", "use -> count @4"]);
  });
});

describe("calls into removed code, found in the code before the change (more)", () => {
  it("follows a default import under any name and a shorthand property, but not a comment or a string", () => {
    repo = createFixtureRepo();
    repo.write("src/count.ts", "export default function count() {\n  return 1;\n}\n");
    repo.write("src/keep.ts", "export function keep() {\n  return 1;\n}\n");
    repo.write(
      "src/use.ts",
      'import tally from "./count";\nexport function use() {\n  // count() was here\n  return tally() + "count".length;\n}\nexport function pack() {\n  return { tally };\n}\n'
    );
    repo.commit("initial");
    repo.write("src/count.ts", "export const other = 1;\n");
    repo.commit("drop count");

    const removed = makeAnalyzer(repo.dir)
      .execute("HEAD~1", "HEAD")
      .edges.filter((e) => e.kind === "calls-removed")
      .map((e) => `${e.from.split("#")[1]} -> ${e.to.split("#")[1]} @${e.sites!.map((x) => x.line).join(",")}`)
      .sort();
    expect(removed).toEqual(["pack -> count @7", "use -> count @4"]);
  });
});

describe("BaseLines", () => {
  const change = (lines: [type: "add" | "del" | "ctx", oldLine: number | null, newLine: number | null][]) => ({
    path: "a.ts",
    basePath: "a.ts",
    headPath: "a.ts",
    removedLines: new Set(lines.filter((l) => l[0] === "del").map((l) => l[1]!)),
    addedLines: new Set(lines.filter((l) => l[0] === "add").map((l) => l[2]!)),
    lines: lines.map(([type, oldLine, newLine]) => ({ type, oldLine, newLine, text: "" })),
  });

  it("finds a kept head line in the base, past the lines added and removed above it", () => {
    // base 1..10: 2 lines added after line 1, line 4 removed, one line added after line 8
    const lines = new BaseLines([
      change([["ctx", 1, 1], ["add", null, 2], ["add", null, 3], ["ctx", 2, 4], ["ctx", 3, 5], ["del", 4, null], ["ctx", 5, 6], ["ctx", 8, 9], ["add", null, 10], ["ctx", 9, 11]]),
    ]);
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((l) => lines.at("a.ts", l)?.line ?? null)).toEqual([1, null, null, 2, 3, 5, 6, 7, 8, null, 9, 10]);
    expect(lines.at("b.ts", 7)).toEqual({ path: "b.ts", line: 7 });
  });

  it("follows a renamed file; a new file has no base; a deleted one keeps its path for ids", () => {
    const lines = new BaseLines([
      { ...change([["add", null, 1]]), path: "new.ts", basePath: "old.ts", headPath: "new.ts" },
      { ...change([["add", null, 1]]), path: "added.ts", basePath: null, headPath: "added.ts" },
      { ...change([["del", 1, null]]), path: "gone.ts", basePath: "gone.ts", headPath: null },
    ]);
    expect(lines.at("new.ts", 4)).toEqual({ path: "old.ts", line: 3 });
    expect(lines.pathOf("old.ts")).toBe("new.ts");
    expect(lines.at("added.ts", 2)).toBeNull();
    expect(lines.pathOf("gone.ts")).toBe("gone.ts");
  });
});

