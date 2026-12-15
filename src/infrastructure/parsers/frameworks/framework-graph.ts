import type { Node } from "ts-morph";
import type { CallGraphInput, CallGraphPort, CallGraphResult } from "../../../application/ports/call-graph.port.js";
import { CallCollector, walkNeighbourhood } from "../../../application/call-graph-walk.js";
import type { EdgeVia, GraphEdge } from "../../../domain/graph.js";
import { TsFiles } from "./ts-files.js";
import { StringValues } from "./strings.js";
import { readApps, readRequests, readRoutes, routesFor } from "./nest-http.js";
import { readModules, readRouterPrefixes } from "./nest-modules.js";

/** One revision as the framework readers see it. */
interface Revision {
  files: TsFiles;
  strings: StringValues;
}

const revision = (files: { path: string; source: string }[]): Revision => {
  const ts = new TsFiles(files);
  return { files: ts, strings: new StringValues(ts) };
};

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

  build(input: CallGraphInput): CallGraphResult {
    const head = revision(input.files);
    const collector = new CallCollector();
    const link = (from: Node, to: string, kind: GraphEdge["kind"], via: EdgeVia): void => {
      const id = head.files.enclosing(from);
      if (!id) return;
      const { line, text } = head.files.site(from);
      collector.add(id, to, kind, line, text, via);
    };

    this.http(input, head, link);

    return walkNeighbourhood({
      meta: head.files.meta,
      linesOf: head.files.linesOf,
      calls: collector.calls,
      changedIds: input.changedIds,
      depth: input.depth,
    });
  }

  /**
   * Requests to controller methods. A request whose route is gone at head but was there at
   * base (the endpoint deleted, or its path changed) is a call into removed code.
   */
  private http(input: CallGraphInput, head: Revision, link: (from: Node, to: string, kind: GraphEdge["kind"], via: EdgeVia) => void): void {
    const controllers = head.files.matching(/@Controller\s*\(/);
    const requests = controllers.length || input.baseFiles?.length ? readRequests(head.files, head.strings) : [];
    if (!requests.length) return;
    const apps = readApps(head.files, head.strings);
    const routes = readRoutes(head.files, head.strings, controllers, apps, readRouterPrefixes(head.files, head.strings, readModules(head.files)));

    // What base had: the changed files as they were, the rest as at head.
    const lazyBase = (() => {
      let routesAtBase: ReturnType<typeof readRoutes> | null = null;
      return () => {
        if (routesAtBase) return routesAtBase;
        const old = input.baseFiles ?? [];
        const changed = new Set(old.map((f) => f.path));
        const base = revision([...input.files.filter((f) => !changed.has(f.path)), ...old]);
        const wanted = new Set([...input.removed.map((r) => r.id), ...input.changedIds]);
        const paths = old.filter((f) => /@Controller\s*\(/.test(f.source)).map((f) => f.path);
        const prefixes = readRouterPrefixes(base.files, base.strings, readModules(base.files));
        routesAtBase = paths.length ? readRoutes(base.files, base.strings, paths, apps, prefixes, wanted) : [];
        return routesAtBase;
      };
    })();

    for (const req of requests) {
      const now = routesFor(req, routes);
      // Base fits it better: the route it was written for is gone (`users/count` deleted, though `users/:id` still takes it).
      const before = input.baseFiles?.length ? routesFor(req, lazyBase()) : { routes: [], score: -1 };
      if (before.score > now.score) {
        for (const r of before.routes) link(req.call, r.id, "calls-removed", "http");
      } else {
        for (const r of now.routes) link(req.call, r.id, "calls", "http");
      }
    }
  }
}
