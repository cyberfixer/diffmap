import { describe, it, expect, afterEach } from "vitest";
import { loadLanguageSupport, withIndex } from "../src/infrastructure/language-support.js";
import { AnalyzeRangeUseCase } from "../src/application/use-cases/analyze-range.js";
import { GitDiffReader } from "../src/infrastructure/git/git-diff-reader.js";
import { GitSourceReader } from "../src/infrastructure/git/git-source-reader.js";
import { readUrl } from "../src/infrastructure/parsers/frameworks/nest-http.js";
import { createFixtureRepo, type FixtureRepo } from "./fixtures/repo.js";

let repo: FixtureRepo | null = null;
afterEach(() => {
  repo?.cleanup();
  repo = null;
});

// An Nx monorepo: a Nest API, an Angular app, shared libraries.
const MAIN = `import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app/app.module";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const globalPrefix = "api";
  app.setGlobalPrefix(globalPrefix);
  await app.listen(3000);
}
bootstrap();
`;

const USERS_CONTROLLER = (count = `  @Get("count")
  count() {
    return this.users.count();
  }
`) => `import { Controller, Delete, Get, Param } from "@nestjs/common";
import { UsersService } from "./users.service";

@Controller("users")
export class UsersController {
  constructor(private readonly users: UsersService) {}

${count}
  @Get(":id")
  findOne(@Param("id") id: string) {
    return this.users.findOne(id);
  }

  @Delete(":id")
  remove(@Param("id") id: string) {
    return this.users.remove(id);
  }
}
`;

const USERS_SERVICE = (count = "return this.prisma.user.count();") => `import { Injectable } from "@nestjs/common";

@Injectable()
export class UsersService {
  constructor(private readonly prisma: any) {}

  count() {
    ${count}
  }

  findOne(id: string) {
    return this.prisma.user.findUnique({ where: { id } });
  }

  remove(id: string) {
    return this.prisma.user.delete({ where: { id } });
  }
}
`;

const ORDERS_CONTROLLER = (body = "return 0;") => `import { Controller, Get } from "@nestjs/common";

@Controller({ path: "orders" })
export class OrdersController {
  @Get("count")
  count() {
    ${body}
  }
}
`;

const ENVIRONMENT = (url: string) => `export const environment = {
  production: false,
  apiUrl: "${url}",
};
`;

const USERS_API = `import { Injectable, inject } from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { environment } from "../environments/environment";

@Injectable({ providedIn: "root" })
export class UsersApi {
  private readonly http = inject(HttpClient);
  private readonly base = \`\${environment.apiUrl}/users\`;

  count() {
    return this.http.get<number>(\`\${environment.apiUrl}/users/count\`);
  }

  one(id: string) {
    return this.http.get(\`\${this.base}/\${id}?full=1\`);
  }

  remove(id: string) {
    return this.http.delete(this.base + "/" + id);
  }
}
`;

// A shared library that does not know the base URL: an interceptor or the caller gives it.
const STATS = `export class StatsClient {
  constructor(private readonly baseUrl: string) {}

  userCount() {
    return fetch(\`\${this.baseUrl}/users/count\`);
  }

  orders() {
    return fetch(this.baseUrl + "/orders/count", { method: "POST" });
  }
}
`;

function nx(r: FixtureRepo) {
  r.write("apps/api/src/main.ts", MAIN);
  r.write("apps/api/src/users/users.controller.ts", USERS_CONTROLLER());
  r.write("apps/api/src/users/users.service.ts", USERS_SERVICE());
  r.write("apps/api/src/orders/orders.controller.ts", ORDERS_CONTROLLER());
  r.write("apps/web/src/environments/environment.ts", ENVIRONMENT("http://localhost:3000/api"));
  r.write("apps/web/src/environments/environment.prod.ts", ENVIRONMENT("https://shop.example.com/api"));
  r.write("apps/web/src/app/users.api.ts", USERS_API);
  r.write("libs/stats/src/lib/stats.client.ts", STATS);
}

async function analyse(change: (r: FixtureRepo) => void, setup = nx, index = false) {
  repo = createFixtureRepo();
  setup(repo);
  repo.commit("initial");
  change(repo);
  repo.commit("change");
  let langs = await loadLanguageSupport();
  // A SCIP index that covers the controller replaces the TypeScript graph; the HTTP links stay.
  if (index) langs = withIndex(langs, { documents: [{ path: "apps/api/src/users/users.controller.ts", occurrences: [], symbols: [] }] });
  return new AnalyzeRangeUseCase(new GitDiffReader(repo.dir), new GitSourceReader(repo.dir), langs.parsers, langs.graphs).execute("HEAD~1", "HEAD");
}

type Result = Awaited<ReturnType<typeof analyse>>;
const links = (r: Result, via?: string) =>
  r.edges
    .filter((e) => (via ? e.via === via : e.via))
    .map((e) => `${e.from.split("#")[1]} -${e.kind === "calls-removed" ? "removed" : e.kind}-> ${e.to.split("#")[1]} @${e.sites?.map((s) => s.line).join(",")}`)
    .sort();

describe("HTTP routes: Nest controllers and the clients that call them", () => {
  it("shows the Angular service and the shared client that call a changed endpoint", async () => {
    const r = await analyse((repo) => repo.write("apps/api/src/users/users.controller.ts", USERS_CONTROLLER(`  @Get("count")
  count() {
    return this.users.count() + 0;
  }
`)));
    expect(links(r, "http")).toEqual([
      "StatsClient.userCount -calls-> UsersController.count @5",
      "UsersApi.count -calls-> UsersController.count @11",
    ]);
    const caller = r.nodes.find((n) => n.id === "apps/web/src/app/users.api.ts#UsersApi.count")!;
    expect(caller.code?.join("\n")).toContain("/users/count");
    // The TypeScript files are still exact: the links by URL do not change that.
    expect(r.exactness).toEqual({ exact: 1, total: 1 });
  });

  it("shows the callers of a deleted endpoint as using removed code, though `users/:id` would now take the request", async () => {
    const r = await analyse((repo) => repo.write("apps/api/src/users/users.controller.ts", USERS_CONTROLLER("")));
    expect(r.symbols.find((s) => s.name === "UsersController.count")?.status).toBe("removed");
    expect(links(r, "http")).toEqual([
      "StatsClient.userCount -removed-> UsersController.count @5",
      "UsersApi.count -removed-> UsersController.count @11",
    ]);
  });

  it("treats an endpoint whose path changed as removed for the callers of the old path", async () => {
    const r = await analyse((repo) => repo.write("apps/api/src/users/users.controller.ts", USERS_CONTROLLER(`  @Get("total")
  count() {
    return this.users.count();
  }
`)));
    expect(links(r, "http")).toContain("UsersApi.count -removed-> UsersController.count @11");
  });

  it("does not link a method of the same name on another controller", async () => {
    const r = await analyse((repo) => repo.write("apps/api/src/orders/orders.controller.ts", ORDERS_CONTROLLER("return 1;")));
    // Only the POST to orders/count, which is not this GET.
    expect(links(r, "http")).toEqual([]);
    expect(r.edges.some((e) => e.from.includes("UsersApi"))).toBe(false);
  });

  it("matches route parameters with any segment, and keeps to the request's method", async () => {
    const r = await analyse((repo) =>
      repo.write("apps/api/src/users/users.controller.ts", USERS_CONTROLLER().replace("return this.users.findOne(id);", "return this.users.findOne(id.trim());")),
    );
    // GET `${base}/${id}?full=1` -> @Get(":id"); the DELETE of the same path is not it.
    expect(links(r, "http")).toEqual(["UsersApi.one -calls-> UsersController.findOne @15"]);
  });

  it("links a DELETE built by concatenation", async () => {
    const r = await analyse((repo) =>
      repo.write("apps/api/src/users/users.controller.ts", USERS_CONTROLLER().replace("return this.users.remove(id);", "return this.users.remove(id.trim());")),
    );
    expect(links(r, "http")).toEqual(["UsersApi.remove -calls-> UsersController.remove @19"]);
  });

  it("keeps the links when a SCIP index replaces the TypeScript graph", async () => {
    const r = await analyse(
      (repo) => repo.write("apps/api/src/users/users.controller.ts", USERS_CONTROLLER("")),
      nx,
      true,
    );
    expect(links(r, "http")).toContain("UsersApi.count -removed-> UsersController.count @11");
  });

  it("puts the URI version after the global prefix: the app's default, or the method's own", async () => {
    const controller = (body: string) => `import { Controller, Get, Version } from "@nestjs/common";

@Controller("portfolio")
export class PortfolioController {
  @Get("performance")
  performance() {
    ${body}
  }

  @Get("performance")
  @Version("2")
  performanceV2() {
    ${body}
  }
}
`;
    const setup = (r: FixtureRepo) => {
      r.write(
        "apps/api/src/main.ts",
        `import { NestFactory } from "@nestjs/core";
import { VersioningType } from "@nestjs/common";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableVersioning({ defaultVersion: "1", type: VersioningType.URI });
  app.setGlobalPrefix("api");
}
`,
      );
      r.write("apps/api/src/portfolio.controller.ts", controller("return 1;"));
      r.write(
        "libs/ui/src/data.service.ts",
        `import { HttpClient } from "@angular/common/http";

export class DataService {
  constructor(private readonly http: HttpClient) {}

  performance() {
    return this.http.get("/api/v1/portfolio/performance");
  }

  performanceV2() {
    return this.http.get("/api/v2/portfolio/performance");
  }

  unversioned() {
    return this.http.get("/api/portfolio/performance");
  }
}
`,
      );
    };
    const r = await analyse((repo) => repo.write("apps/api/src/portfolio.controller.ts", controller("return 2;")), setup);
    expect(links(r, "http")).toEqual([
      "DataService.performance -calls-> PortfolioController.performance @7",
      "DataService.performanceV2 -calls-> PortfolioController.performanceV2 @11",
    ]);
  });

  it("reads RouterModule paths and controller path arrays", async () => {
    const setup = (r: FixtureRepo) => {
      r.write("apps/admin/src/main.ts", `import { NestFactory } from "@nestjs/core";\nNestFactory.create(AdminModule);\n`);
      r.write(
        "apps/admin/src/app.module.ts",
        `import { Module } from "@nestjs/common";
import { RouterModule } from "@nestjs/core";

@Module({ controllers: [ReportsController] })
export class ReportsModule {}

@Module({ imports: [ReportsModule, RouterModule.register([{ path: "admin", children: [{ path: "stats", module: ReportsModule }] }])] })
export class AdminModule {}
`,
      );
      r.write(
        "apps/admin/src/reports.controller.ts",
        `import { Controller, Get } from "@nestjs/common";

@Controller(["reports", "r"])
export class ReportsController {
  @Get()
  list() {
    return [];
  }
}
`,
      );
      r.write(
        "apps/web/src/app/reports.ts",
        `import { HttpClient } from "@angular/common/http";

export class Reports {
  constructor(private http: HttpClient) {}

  load() {
    return this.http.get("/admin/stats/r");
  }

  other() {
    return this.http.get("/reports");
  }
}
`,
      );
    };
    const r = await analyse(
      (repo) => repo.write("apps/admin/src/reports.controller.ts", repo.git("show", "HEAD:apps/admin/src/reports.controller.ts").replace("return [];", "return [1];") + "\n"),
      setup,
    );
    expect(links(r, "http")).toEqual(["Reports.load -calls-> ReportsController.list @7"]);
  });
});

describe("reading a URL", () => {
  it("knows the path after a known host, and leaves an unknown base open", () => {
    expect(readUrl([["http://localhost:3000/api/users/"], ["count"]])).toEqual({ anyBase: false, segs: ["api", "users", "count"] });
    expect(readUrl([null, ["/users/"], null, ["/posts?x=1"]])).toEqual({ anyBase: true, segs: ["users", null, "posts"] });
    // A host and port from the code: the path is still known.
    expect(readUrl([["http://"], null, [":"], null, ["/api/ping"]])).toEqual({ anyBase: false, segs: ["api", "ping"] });
    // A relative URL: an interceptor may put a base before it.
    expect(readUrl([["users/count"]])).toEqual({ anyBase: true, segs: ["users", "count"] });
  });

  it("gives up when too little of the path is known", () => {
    expect(readUrl([null])).toBeNull();
    expect(readUrl([null, ["/"], null])).toBeNull();
    expect(readUrl([null, ["/a/"], null, ["/"], null])).toBeNull();
  });

  it("takes several values of one constant only when they give the same path", () => {
    expect(readUrl([["http://a/api", "https://b.example/api"], ["/x"]])).toEqual({ anyBase: false, segs: ["api", "x"] });
    expect(readUrl([["http://a/api", "https://b.example/v2"], ["/x"]])).toEqual({ anyBase: true, segs: ["x"] });
  });
});

