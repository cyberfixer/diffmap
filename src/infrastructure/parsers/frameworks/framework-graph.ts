import type { Node } from "ts-morph";
import type { CallGraphInput, CallGraphPort, CallGraphResult } from "../../../application/ports/call-graph.port.js";
import { CallCollector, walkNeighbourhood, type ResolvedCall } from "../../../application/call-graph-walk.js";
import type { EdgeVia, GraphEdge } from "../../../domain/graph.js";
import { TsFiles } from "./ts-files.js";
import { isTsConfig } from "../typescript/tsconfig-resolution.js";
import { StringValues } from "./strings.js";
import { readApps, readRequests, readRoutes, routesFor, type Route } from "./nest-http.js";
import { readModules, readRouterPrefixes, type NestModule } from "./nest-modules.js";
import { Declarations } from "./declarations.js";
import { providerOf, readInjections, readWiring } from "./nest-di.js";
import { angularRoutes } from "./angular-routes.js";
import { HANDLER_FILES, readHandlers, readSent, takes, type Handler } from "./nest-messages.js";

/** One revision as the framework readers see it. */
export interface Revision {
  files: TsFiles;
  strings: StringValues;
}

export const revision = (files: { path: string; source: string }[], configs?: { path: string; source: string }[]): Revision => {
  const ts = new TsFiles(files, configs);
  return { files: ts, strings: new StringValues(ts) };
};

/** How one use written in the code (a request, a message sent...) was linked: to how many targets. */
export interface FoundUse {
  via: EdgeVia;
  file: string;
  line: number;
  text: string;
  targets: string[];
  removed: boolean;
}

/** What the readers of each framework are given. */
export interface Linking {
  input: CallGraphInput;
  head: Revision;
  /** The changed files as at base, the others as at head; read only when asked for. */
  base: () => Revision;
  /** The `@Module` classes at head. */
  modules: () => NestModule[];
  /** What names written in the code stand for, at head. */
  names: Declarations;
  /** Links the symbol around `at` (or `from`) to `to`; nothing at the top level of a file. */
  link: (at: Node, to: string, kind: GraphEdge["kind"], via: EdgeVia, from?: string) => void;
  /** Tells a measuring script what a use was linked to (see scripts/measure-framework-links.ts). */
  found: (at: Node, via: EdgeVia, targets: string[], removed: boolean) => void;
}

/**
 * The links frameworks make without a call the compiler can follow: an Angular service's
 * `this.http.get('/api/users/count')` reaches the Nest method under `@Get('count')` of
 * `@Controller('users')`. Matched by the strings both sides write, and only when they
 * agree; a link that is not sure is left out. Runs next to the TypeScript graph, also when
 * a SCIP index replaces it.
 */
export class FrameworkGraph implements CallGraphPort {
  readonly supportedExtensions = [".ts", ".tsx"] as const;
  /** Runs next to the language graphs, also when a SCIP index is used. */
  readonly alongsideIndex = true;

  /** Matched by strings, not by a compiler; the TypeScript graph answers for the calls of these files. */
  isExact(): boolean {
    return false;
  }

  /** tsconfig.json and its kind: where `import { X } from "@app/x"` points. */
  wantsConfig(path: string): boolean {
    return isTsConfig(path);
  }

  build(input: CallGraphInput): CallGraphResult {
    const { head, calls } = this.links(input);
    // The symbols the walk may show: listed now, the rest of the repo's never are.
    for (const id of near(calls, input.changedIds, input.depth)) head.files.listFor(id);
    return walkNeighbourhood({ meta: head.files.meta, linesOf: head.files.linesOf, calls, changedIds: input.changedIds, depth: input.depth });
  }

  /** Every link of the repo, before the walk keeps those around the change. */
  links(input: CallGraphInput, onFound?: (use: FoundUse) => void): { head: Revision; calls: Map<string, ResolvedCall> } {
    const head = revision(input.files, input.configs);
    const collector = new CallCollector();
    let atBase: Revision | null = null;
    let modules: NestModule[] | null = null;
    const ctx: Linking = {
      input,
      head,
      modules: () => (modules ??= readModules(head.files)),
      names: new Declarations(head.files, input.removed),
      base: () => {
        if (atBase) return atBase;
        const old = input.baseFiles ?? [];
        const changed = new Set(old.map((f) => f.path));
        atBase = revision([...input.files.filter((f) => !changed.has(f.path)), ...old], input.configs);
        return atBase;
      },
      link: (at, to, kind, via, from) => {
        const id = from ?? head.files.enclosing(at);
        if (!id) return;
        const { line, text } = head.files.site(at);
        collector.add(id, to, kind, line, text, via);
      },
      found: (at, via, targets, removed) => {
        if (!onFound) return;
        const { line, text } = head.files.site(at);
        onFound({ via, file: head.files.pathOf(at), line, text, targets, removed });
      },
    };
    http(ctx);
    messages(ctx);
    injection(ctx);
    angularRoutes(ctx);
    return { head, calls: collector.calls };
  }
}

/** Every id the walk can reach from the changed symbols in `depth` hops, either way, and the callers of removed code. */
function near(calls: Map<string, ResolvedCall>, changedIds: string[], depth: number): Set<string> {
  const seen = new Set(changedIds);
  let frontier = new Set(changedIds);
  for (let hop = 0; hop < depth && frontier.size; hop++) {
    const next = new Set<string>();
    for (const e of calls.values()) {
      for (const [a, b] of [[e.from, e.to], [e.to, e.from]]) if (frontier.has(a) && !seen.has(b)) next.add(b);
    }
    for (const id of next) seen.add(id);
    frontier = next;
  }
  for (const e of calls.values()) if (e.kind === "calls-removed") seen.add(e.from).add(e.to);
  return seen;
}

/**
 * Requests to controller methods. A request whose route is gone at head but was there at
 * base (the endpoint deleted, or its path changed) is a call into removed code.
 */
function http(ctx: Linking): void {
  const { input, head } = ctx;
  const controllers = head.files.matching(/@Controller\s*\(/);
  const oldControllers = (input.baseFiles ?? []).filter((f) => /@Controller\s*\(/.test(f.source)).map((f) => f.path);
  if (!controllers.length && !oldControllers.length) return;
  const requests = readRequests(head.files, head.strings);
  if (!requests.length) return;
  const apps = readApps(head.files, head.strings);
  const routes = readRoutes(head.files, head.strings, controllers, apps, readRouterPrefixes(head.files, head.strings, ctx.modules()));

  // At base, only the routes of what the change removed or changed.
  let before: Route[] | null = null;
  const routesAtBase = (): Route[] => {
    if (before) return before;
    const base = ctx.base();
    const wanted = new Set([...input.removed.map((r) => r.id), ...input.changedIds]);
    before = readRoutes(base.files, base.strings, oldControllers, apps, readRouterPrefixes(base.files, base.strings, readModules(base.files)), wanted);
    return before;
  };

  for (const req of requests) {
    const now = routesFor(req, routes);
    // Base fits it better: the route it was written for is gone (`users/count` deleted, though `users/:id` still takes it).
    const then = oldControllers.length ? routesFor(req, routesAtBase()) : { routes: [], score: -1 };
    const removed = then.score > now.score;
    const targets = removed ? then.routes : now.routes;
    for (const r of targets) ctx.link(req.call, r.id, removed ? "calls-removed" : "calls", "http");
    ctx.found(req.call, "http", targets.map((r) => r.id), removed);
  }
}

/**
 * Messages and events sent by name to the methods that handle that name. One sent to a name
 * only a removed (or renamed) handler took at base is a call into removed code.
 */
function messages(ctx: Linking): void {
  const { input, head } = ctx;
  const handlerFiles = head.files.matching(HANDLER_FILES);
  const oldHandlerFiles = (input.baseFiles ?? []).filter((f) => HANDLER_FILES.test(f.source)).map((f) => f.path);
  if (!handlerFiles.length && !oldHandlerFiles.length) return;
  const sent = readSent(head.files, head.strings);
  if (!sent.length) return;
  const handlers = readHandlers(head.files, head.strings, handlerFiles);
  let before: Handler[] | null = null;
  const handlersAtBase = (): Handler[] => {
    if (before) return before;
    const base = ctx.base();
    before = readHandlers(base.files, base.strings, oldHandlerFiles, new Set([...input.removed.map((r) => r.id), ...input.changedIds]));
    return before;
  };
  for (const s of sent) {
    let targets = handlers.filter((h) => takes(h, s));
    const removed = !targets.length && oldHandlerFiles.length > 0;
    if (removed) targets = handlersAtBase().filter((h) => takes(h, s));
    const ids = [...new Set(targets.map((h) => h.id))];
    for (const id of ids) ctx.link(s.call, id, removed ? "calls-removed" : "calls", s.channel.via);
    ctx.found(s.call, s.channel.via, ids, removed);
  }
}

/**
 * Nest's dependency injection: a module and the classes its lists name (`providers`,
 * `controllers`, `imports`, `exports`, `{ provide, useClass }`), and `@Inject('TOKEN')` and
 * the class or factory that provides that token. Links of "uses-type": a changed provider
 * shows who wires or injects it, a changed module does not list all it wires.
 */
function injection(ctx: Linking): void {
  const { head, names } = ctx;
  const modules = ctx.modules();
  if (!modules.length) return;
  const { wired, provided } = readWiring(modules, head.strings);
  for (const w of wired) {
    const to = names.resolve(w.at);
    const gone = to ? [] : names.removedFor(w.at);
    if (to) ctx.link(w.at, to, "uses-type", "module");
    for (const r of gone) ctx.link(w.at, r, "calls-removed", "module");
    if (to || gone.length || !w.quiet) ctx.found(w.at, "module", to ? [to] : gone, gone.length > 0);
  }
  const byToken = new Map<string, Set<string>>();
  for (const p of provided) {
    const id = providerOf(p, names, head.files);
    if (id) byToken.set(p.token, (byToken.get(p.token) ?? new Set()).add(id));
  }
  for (const inj of readInjections(head.files, head.strings)) {
    const targets = [...(byToken.get(inj.token) ?? [])];
    for (const id of targets) ctx.link(inj.at, id, "uses-type", "inject");
    ctx.found(inj.at, "inject", targets, false);
  }
}
