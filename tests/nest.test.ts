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

// Microservices, in-process events and a web socket gateway, with the names in a shared library.
const CONTRACTS = `export const SUM = { cmd: "sum" } as const;

export enum Events {
  UserCreated = "user.created",
}
`;

const MATH_CONTROLLER = (max = `  @MessagePattern({ cmd: "max" })
  max(data: number[]) {
    return Math.max(...data);
  }
`, body = "return data.reduce((a, b) => a + b, 0);") => `import { Controller } from "@nestjs/common";
import { EventPattern, MessagePattern } from "@nestjs/microservices";
import { SUM } from "@acme/contracts";

@Controller()
export class MathController {
  @MessagePattern(SUM)
  sum(data: number[]) {
    ${body}
  }

${max}
  @EventPattern("user_created")
  onUserCreated(data: unknown) {
    ${body}
  }
}
`;

const MATH_CLIENT = `import { Inject } from "@nestjs/common";
import { ClientProxy } from "@nestjs/microservices";
import { SUM } from "@acme/contracts";

export class MathClient {
  constructor(@Inject("MATH") private readonly client: ClientProxy) {}

  sum(values: number[]) {
    return this.client.send(SUM, values);
  }

  max(values: number[]) {
    return this.client.send({ cmd: "max" }, values);
  }

  created(user: unknown) {
    return this.client.emit("user_created", user);
  }
}
`;

const LISTENER = (body = "return payload;") => `import { OnEvent } from "@nestjs/event-emitter";
import { Events } from "@acme/contracts";

export class OrdersListener {
  @OnEvent(Events.UserCreated)
  welcome(payload: unknown) {
    ${body}
  }

  @OnEvent("order.*")
  anyOrder(payload: unknown) {
    ${body}
  }
}
`;

const EMITTER = `import { EventEmitter2 } from "@nestjs/event-emitter";
import { Events } from "@acme/contracts";

export class UsersEvents {
  constructor(private readonly events: EventEmitter2) {}

  create() {
    this.events.emit(Events.UserCreated, { id: 1 });
  }

  pay() {
    this.events.emit("order.paid", {});
  }

  ship() {
    this.events.emit("order.shipped.late", {});
  }
}
`;

const GATEWAY = (body = "return text;") => `import { SubscribeMessage, WebSocketGateway } from "@nestjs/websockets";
import { Socket } from "socket.io";

@WebSocketGateway()
export class ChatGateway {
  @SubscribeMessage("chat")
  onChat(client: Socket, text: string) {
    ${body}
  }

  echo(client: Socket) {
    client.emit("chat", "hello");
  }
}
`;

const CHAT_SERVICE = `import { io } from "socket.io-client";

export class ChatService {
  private socket = io("/");

  say(text: string) {
    this.socket.emit("chat", text);
  }
}
`;

const USER_CARD = `import { Component, EventEmitter, Output } from "@angular/core";

@Component({ selector: "app-user-card", template: "" })
export class UserCardComponent {
  @Output() picked: EventEmitter<string> = new EventEmitter();

  pick() {
    this.picked.emit("user.created");
  }
}
`;

function micro(r: FixtureRepo) {
  r.write("libs/contracts/src/index.ts", CONTRACTS);
  r.write("apps/math/src/math.controller.ts", MATH_CONTROLLER());
  r.write("apps/gateway/src/math.client.ts", MATH_CLIENT);
  r.write("apps/api/src/orders/orders.listener.ts", LISTENER());
  r.write("apps/api/src/users/users.events.ts", EMITTER);
  r.write("apps/api/src/chat.gateway.ts", GATEWAY());
  r.write("apps/web/src/app/chat.service.ts", CHAT_SERVICE);
  r.write("apps/web/src/app/user-card.component.ts", USER_CARD);
}

describe("messages and events by name", () => {
  it("links a microservice message (an object pattern from a shared constant) and an event to their handlers", async () => {
    const r = await analyse((repo) => repo.write("apps/math/src/math.controller.ts", MATH_CONTROLLER(undefined, "return 0;")), micro);
    expect(links(r)).toEqual([
      "MathClient.created -calls-> MathController.onUserCreated @17",
      "MathClient.sum -calls-> MathController.sum @9",
    ]);
  });

  it("shows a message sent to a removed handler as a call into removed code", async () => {
    const r = await analyse((repo) => repo.write("apps/math/src/math.controller.ts", MATH_CONTROLLER("")), micro);
    expect(links(r, "message")).toEqual(["MathClient.max -removed-> MathController.max @13"]);
  });

  it("links @OnEvent to EventEmitter2.emit, with wildcards, and not to an Angular @Output of the same name", async () => {
    const r = await analyse((repo) => repo.write("apps/api/src/orders/orders.listener.ts", LISTENER("return 1;")), micro);
    expect(links(r, "event")).toEqual([
      "UsersEvents.create -calls-> OrdersListener.welcome @8",
      "UsersEvents.pay -calls-> OrdersListener.anyOrder @12",
    ]);
  });

  it("links a socket client's emit to the gateway's @SubscribeMessage, not the gateway's own emit to the browser", async () => {
    const r = await analyse((repo) => repo.write("apps/api/src/chat.gateway.ts", GATEWAY("return text.trim();")), micro);
    expect(links(r, "message")).toEqual(["ChatService.say -calls-> ChatGateway.onChat @7"]);
  });
});

// Nest modules and injection tokens; an Angular service of the same name in the web app.
const USERS_MODULE = `import { Module } from "@nestjs/common";
import { UsersService } from "./users.service";
import { PrismaUsersRepository } from "./prisma-users.repository";
import { USERS_REPOSITORY } from "./tokens";

@Module({
  providers: [
    UsersService,
    { provide: USERS_REPOSITORY, useClass: PrismaUsersRepository },
    { provide: "CLOCK", useValue: Date },
  ],
  exports: [UsersService],
})
export class UsersModule {}
`;

const DI_SERVICE = (body = "return this.repo;") => `import { Inject, Injectable } from "@nestjs/common";
import { USERS_REPOSITORY } from "./tokens";

@Injectable()
export class UsersService {
  constructor(
    @Inject(USERS_REPOSITORY) private readonly repo: unknown,
    @Inject("CLOCK") private readonly clock: unknown,
    @Inject("MAILER") private readonly mailer: unknown,
  ) {}

  find() {
    ${body}
  }
}
`;

const REPOSITORY = (body = "return [];") => `export class PrismaUsersRepository {
  findAll() {
    ${body}
  }
}
`;

const MAILER_MODULE = `import { Module } from "@nestjs/common";

@Module({ providers: [{ provide: "MAILER", useFactory: () => ({}) }] })
export class MailerModule {}
`;

function di(r: FixtureRepo) {
  r.write("apps/api/src/users/users.module.ts", USERS_MODULE);
  r.write("apps/api/src/users/users.service.ts", DI_SERVICE());
  r.write("apps/api/src/users/prisma-users.repository.ts", REPOSITORY());
  r.write("apps/api/src/users/tokens.ts", `export const USERS_REPOSITORY = "USERS_REPOSITORY";\n`);
  r.write("apps/api/src/mailer.module.ts", MAILER_MODULE);
  r.write("apps/web/src/app/users.service.ts", `export class UsersService {\n  load() {\n    return 1;\n  }\n}\n`);
}

describe("Nest modules and injection", () => {
  // A change to the class itself (here its decorator), not only inside one of its methods.
  it("shows the modules that list a changed provider, and not for a class of the same name elsewhere", async () => {
    const r = await analyse((repo) => {
      repo.write("apps/api/src/users/users.service.ts", DI_SERVICE().replace("@Injectable()", "@Injectable({ scope: Scope.REQUEST })"));
      repo.write("apps/web/src/app/users.service.ts", `export class UsersService {\n  cache = 1;\n  load() {\n    return 1;\n  }\n}\n`);
    }, di);
    expect(links(r, "module")).toEqual(["UsersModule -uses-type-> UsersService @8,12"]);
  });

  it("links a token's class to the module that provides it and to who injects it, by the token", async () => {
    const r = await analyse(
      (repo) => repo.write("apps/api/src/users/prisma-users.repository.ts", REPOSITORY().replace("{\n  findAll", "{\n  readonly table = 'users';\n\n  findAll")),
      di,
    );
    expect(links(r)).toEqual([
      "UsersModule -uses-type-> PrismaUsersRepository @9",
      "UsersService.constructor -uses-type-> PrismaUsersRepository @7",
    ]);
  });

  it("links a token whose value the module writes to that module, and nothing for another token", async () => {
    const r = await analyse((repo) => repo.write("apps/api/src/mailer.module.ts", MAILER_MODULE.replace("({})", "({ ok: true })")), di);
    expect(links(r, "inject")).toEqual(["UsersService.constructor -uses-type-> MailerModule @9"]);
  });

  it("shows a module that still lists a removed provider", async () => {
    const r = await analyse((repo) => repo.git("rm", "-q", "apps/api/src/users/prisma-users.repository.ts"), di);
    expect(links(r, "module")).toEqual(["UsersModule -removed-> PrismaUsersRepository @9"]);
  });
});

// Angular routes: eager, lazy components, lazy children.
const COMPONENT = (name: string, field = "") => `import { Component } from "@angular/core";

@Component({ selector: "app-${name.toLowerCase()}", template: "" })
export class ${name}Component {${field}
  show() {
    return "${name}";
  }
}
`;

const APP_ROUTES = `import { Routes } from "@angular/router";
import { HomeComponent } from "./home/home.component";

export const appRoutes: Routes = [
  { path: "", component: HomeComponent },
  {
    path: "users",
    loadComponent: () => import("./users/users.component").then((m) => m.UsersComponent),
  },
  { path: "admin", loadChildren: () => import("./admin/admin.routes").then((m) => m.ADMIN_ROUTES) },
];
`;

const ADMIN_ROUTES = `import { Routes } from "@angular/router";
import { AdminComponent } from "./admin.component";

export const ADMIN_ROUTES: Routes = [{ path: "", component: AdminComponent }];
`;

// The same shape outside the router: a menu, not a route.
const MENU = `import { HomeComponent } from "./home/home.component";

export const MENU = [{ path: "/", component: HomeComponent, label: "Home" }];
`;

function routed(r: FixtureRepo) {
  r.write("apps/web/src/app/app.routes.ts", APP_ROUTES);
  r.write("apps/web/src/app/menu.ts", MENU);
  r.write("apps/web/src/app/home/home.component.ts", COMPONENT("Home"));
  r.write("apps/web/src/app/users/users.component.ts", COMPONENT("Users"));
  r.write("apps/web/src/app/admin/admin.routes.ts", ADMIN_ROUTES);
  r.write("apps/web/src/app/admin/admin.component.ts", COMPONENT("Admin"));
}

describe("Angular routes", () => {
  it("link the routes to a changed component, eager or lazy, and not a menu of the same shape", async () => {
    const r = await analyse((repo) => {
      repo.write("apps/web/src/app/home/home.component.ts", COMPONENT("Home", "\n  title = 'home';"));
      repo.write("apps/web/src/app/users/users.component.ts", COMPONENT("Users", "\n  title = 'users';"));
    }, routed);
    expect(links(r, "route")).toEqual([
      "appRoutes -uses-type-> HomeComponent @5",
      "appRoutes -uses-type-> UsersComponent @8",
    ]);
    const routes = r.nodes.find((n) => n.id === "apps/web/src/app/app.routes.ts#appRoutes")!;
    expect(routes.kind).toBe("module");
    expect(routes.code?.join("\n")).toContain('path: "users"');
  });

  it("link lazy children: the feature's routes to its component", async () => {
    const r = await analyse((repo) => repo.write("apps/web/src/app/admin/admin.component.ts", COMPONENT("Admin", "\n  title = 'admin';")), routed);
    expect(links(r, "route")).toEqual(["ADMIN_ROUTES -uses-type-> AdminComponent @4"]);
  });

  it("show a route to a removed component as using removed code", async () => {
    const r = await analyse((repo) => repo.git("rm", "-q", "apps/web/src/app/users/users.component.ts"), routed);
    expect(links(r, "route")).toEqual(["appRoutes -removed-> UsersComponent @8"]);
  });
});
