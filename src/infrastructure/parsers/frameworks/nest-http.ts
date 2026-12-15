import { posix } from "node:path";
import { Node, SyntaxKind, type CallExpression, type Decorator, type MethodDeclaration } from "ts-morph";
import type { Piece, StringValues } from "./strings.js";
import { unwrap, type TsFiles } from "./ts-files.js";

/** One segment of a path: its text, or null for any one segment (`:id` on a route, `${id}` in a URL). */
export type Seg = string | null;

/** A controller method and the paths it answers. */
export interface Route {
  id: string;
  method: string; // GET, POST, ..., ALL
  /** With the app's global prefix (`api/users/:id`), one per way it can be served. */
  full: Seg[][];
  /** Without it (`users/:id`, `v1/users/:id`): for a client whose base URL is not in the code. */
  bare: Seg[][];
}

/** A request the code makes: `this.http.get(url)`, `fetch(url)`, `axios.post(url)`. */
export interface Request {
  call: CallExpression;
  method: string | null; // null when the code does not say
  /** The URL starts with a base the code does not give (`${this.base}/users`, or a relative `users`). */
  anyBase: boolean;
  segs: Seg[];
}

const VERBS = ["Get", "Post", "Put", "Patch", "Delete", "All", "Head", "Options"];
const CLIENT_VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);

/** `users/:id/` -> ["users", null]. */
export function segments(path: string): Seg[] {
  return path.split("/").filter(Boolean).map((s) => (s.startsWith(":") || s.includes("*") ? null : s));
}

/** A Nest app: where its code is, and what it puts before every route. */
export interface NestApp {
  root: string; // `apps/api/`
  prefix: Seg[]; // setGlobalPrefix('api')
  /** URI versioning (`enableVersioning({ type: VersioningType.URI })`): the segment's start and the default versions. */
  versions: { prefix: string; default: Version[] } | null;
}

/** A version of a route: "1", or null for none (`VERSION_NEUTRAL`). */
type Version = string | null;

/**
 * The Nest apps of the repo: the folder of each file that starts one (`NestFactory.create`),
 * `apps/api/src/main.ts` -> `apps/api/`, with the prefix it gives every route (`setGlobalPrefix('api')`)
 * and its URI versions (`/api/v1/users`).
 */
export function readApps(files: TsFiles, strings: StringValues): NestApp[] {
  const apps: NestApp[] = [];
  for (const path of files.matching(/NestFactory\s*\.\s*create|setGlobalPrefix\s*\(/)) {
    const sf = files.file(path);
    if (!sf) continue;
    const dir = posix.dirname(path);
    const at = dir.lastIndexOf("/src");
    const root = dir === "src" || dir.startsWith("src/") ? "" : at >= 0 ? dir.slice(0, at + 1) : dir === "." ? "" : dir + "/";
    const app: NestApp = { root, prefix: [], versions: null };
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression();
      const arg = call.getArguments()[0];
      if (!Node.isPropertyAccessExpression(callee) || !arg) continue;
      if (callee.getName() === "setGlobalPrefix") {
        const values = strings.strings(arg);
        if (values?.length === 1) app.prefix = segments(values[0]);
      } else if (callee.getName() === "enableVersioning") {
        app.versions = uriVersioning(unwrap(arg), strings);
      }
    }
    if (!apps.some((a) => a.root === root)) apps.push(app);
  }
  return apps;
}

/** `{ type: VersioningType.URI, defaultVersion: '1', prefix: 'v' }`; null for another kind of versioning. */
function uriVersioning(arg: Node, strings: StringValues): NestApp["versions"] {
  if (!Node.isObjectLiteralExpression(arg)) return null;
  const prop = (key: string) => {
    const p = arg.getProperty(key);
    return p && Node.isPropertyAssignment(p) ? unwrap(p.getInitializerOrThrow()) : undefined;
  };
  if (!/\bURI$/.test(prop("type")?.getText() ?? "")) return null;
  const prefixNode = prop("prefix");
  const prefix = prefixNode === undefined ? "v" : prefixNode.getText() === "false" ? "" : strings.strings(prefixNode)?.[0];
  const defaults = prop("defaultVersion");
  const versions = defaults ? versionsOf(defaults, strings) : [null];
  return prefix === undefined || !versions ? null : { prefix, default: versions };
}

/** `'2'`, `['1', '2']`, `VERSION_NEUTRAL`; null when it cannot be read. */
function versionsOf(node: Node, strings: StringValues): Version[] | null {
  const n = unwrap(node);
  const elements = Node.isArrayLiteralExpression(n) ? n.getElements().map(unwrap) : [n];
  const out: Version[] = [];
  for (const e of elements) {
    if (/VERSION_NEUTRAL$/.test(e.getText())) out.push(null);
    else {
      const v = strings.strings(e);
      if (!v) return null;
      out.push(...v);
    }
  }
  return out;
}

/** The apps a controller in this file is served by: its own, or every app for a shared library. */
function appsOf(path: string, apps: NestApp[]): NestApp[] {
  const own = apps.filter((a) => path.startsWith(a.root)).sort((a, b) => b.root.length - a.root.length)[0];
  if (own) return [own];
  return apps.length ? apps : [{ root: "", prefix: [], versions: null }];
}

/** The paths a decorator's argument gives: none -> "", a string, an array, or `{ path }` for `@Controller`. */
function decoratorPaths(deco: Decorator, strings: StringValues): string[] | null {
  let arg: Node | undefined = deco.getArguments()[0];
  if (!arg) return [""];
  arg = unwrap(arg);
  if (Node.isObjectLiteralExpression(arg)) {
    const p = arg.getProperty("path");
    if (!p) return [""];
    if (!Node.isPropertyAssignment(p)) return null;
    arg = unwrap(p.getInitializerOrThrow());
  }
  if (Node.isArrayLiteralExpression(arg)) {
    const out: string[] = [];
    for (const el of arg.getElements()) {
      const v = strings.strings(el);
      if (!v) return null;
      out.push(...v);
    }
    return out;
  }
  return strings.strings(arg);
}

/** `@Version('2')` on the method, else `@Controller({ version })`; undefined when neither says, null when unreadable. */
function ownVersions(m: MethodDeclaration, ctrl: Decorator, strings: StringValues): Version[] | null | undefined {
  const deco = m.getDecorator("Version");
  if (deco) {
    const arg = deco.getArguments()[0];
    return arg ? versionsOf(arg, strings) : null;
  }
  const opts = ctrl.getArguments()[0] && unwrap(ctrl.getArguments()[0]);
  const p = opts && Node.isObjectLiteralExpression(opts) ? opts.getProperty("version") : undefined;
  if (!p) return undefined;
  return Node.isPropertyAssignment(p) ? versionsOf(p.getInitializerOrThrow(), strings) : null;
}

/**
 * Every controller method of these files with the paths it answers: the app's global prefix,
 * its URI version, a `RouterModule.register` path, the `@Controller` path and the method's
 * (`@Get(':id')`). Only methods in `wanted` when given.
 */
export function readRoutes(
  files: TsFiles,
  strings: StringValues,
  paths: string[],
  apps: NestApp[],
  routerPrefixes: Map<string, Seg[][]>,
  wanted?: Set<string>,
): Route[] {
  const routes: Route[] = [];
  for (const path of paths) {
    const sf = files.file(path);
    if (!sf) continue;
    for (const cls of sf.getDescendantsOfKind(SyntaxKind.ClassDeclaration)) {
      const ctrl = cls.getDecorator("Controller");
      const bases = ctrl && decoratorPaths(ctrl, strings);
      if (!ctrl || !bases) continue;
      const routerBases = routerPrefixes.get(cls.getName() ?? "") ?? [[]];
      for (const m of cls.getMethods()) {
        const id = files.idOf.get(m);
        if (!id || (wanted && !wanted.has(id))) continue;
        const versions = ownVersions(m, ctrl, strings);
        if (versions === null) continue;
        for (const deco of m.getDecorators()) {
          if (!VERBS.includes(deco.getName())) continue;
          const own = decoratorPaths(deco, strings);
          if (!own) continue;
          const rest: Seg[][] = [];
          for (const r of routerBases) for (const b of bases) for (const o of own) rest.push([...r, ...segments(b), ...segments(o)]);
          const full: Seg[][] = [];
          const bare: Seg[][] = [...rest];
          for (const app of appsOf(path, apps)) {
            // The version goes between the global prefix and the rest: /api/v1/users
            const vs = app.versions ? (versions ?? app.versions.default) : [null];
            for (const v of vs) {
              const ver = v === null || !app.versions ? [] : [app.versions.prefix + v];
              for (const r of rest) {
                full.push([...app.prefix, ...ver, ...r]);
                if (ver.length) bare.push([...ver, ...r]);
              }
            }
          }
          routes.push({ id, method: deco.getName().toUpperCase(), full: unique(full), bare: unique(bare) });
        }
      }
    }
  }
  return routes;
}

const unique = (list: Seg[][]): Seg[][] => [...new Map(list.map((s) => [s.map((x) => x ?? ":").join("/"), s])).values()];

/** The names a file gives an HTTP client: `http: HttpClient`, `inject(HttpClient)`, `axios`, `axios.create()`. */
function clientNames(source: string): Set<string> {
  const names = new Set<string>();
  for (const m of source.matchAll(/(\w+)\s*[?!]?\s*:\s*HttpClient\b/g)) names.add(m[1]);
  for (const m of source.matchAll(/(\w+)\s*=\s*inject\(\s*HttpClient\s*\)/g)) names.add(m[1]);
  if (/from\s+["']axios["']|require\(\s*["']axios["']\s*\)/.test(source)) {
    names.add("axios");
    for (const m of source.matchAll(/(\w+)\s*=\s*axios\s*\.\s*create\s*\(/g)) names.add(m[1]);
  }
  return names;
}

/** Every HTTP request the code makes with a URL it can read. */
export function readRequests(files: TsFiles, strings: StringValues): Request[] {
  const out: Request[] = [];
  for (const path of files.matching(/HttpClient|\bfetch\s*\(|\baxios\b/)) {
    const sf = files.file(path);
    if (!sf) continue;
    const names = clientNames(files.sources.get(path) ?? "");
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const req = request(call, names, strings);
      if (req) out.push(req);
    }
  }
  return out;
}

function request(call: CallExpression, names: Set<string>, strings: StringValues): Request | null {
  const callee = call.getExpression();
  const args = call.getArguments();
  let method: string | null;
  let url: Node | undefined;
  if (Node.isPropertyAccessExpression(callee)) {
    const recv = unwrap(callee.getExpression());
    const recvName = Node.isPropertyAccessExpression(recv) ? recv.getName() : Node.isIdentifier(recv) ? recv.getText() : null;
    const verb = callee.getName();
    if (verb === "fetch" && recvName && /^(window|globalThis|self)$/.test(recvName)) return fetchRequest(call, strings);
    if (!recvName || !names.has(recvName)) return null;
    if (CLIENT_VERBS.has(verb)) {
      method = verb.toUpperCase();
      url = args[0];
    } else if (verb === "request" && args.length >= 2) {
      // HttpClient.request('POST', url)
      const m = strings.strings(args[0]);
      method = m?.length === 1 ? m[0].toUpperCase() : null;
      url = args[1];
    } else return null;
  } else if (Node.isIdentifier(callee) && callee.getText() === "fetch") {
    return fetchRequest(call, strings);
  } else return null;
  return url ? withUrl(call, method, strings.pieces(url)) : null;
}

/** `fetch(url)` is a GET; `fetch(url, { method: 'POST' })` says its method. */
function fetchRequest(call: CallExpression, strings: StringValues): Request | null {
  const [url, init] = call.getArguments();
  if (!url) return null;
  let method: string | null = "GET";
  const options = init && unwrap(init);
  if (options) {
    const p = Node.isObjectLiteralExpression(options) ? options.getProperty("method") : undefined;
    if (p && Node.isPropertyAssignment(p)) {
      const m = strings.strings(p.getInitializerOrThrow());
      method = m?.length === 1 ? m[0].toUpperCase() : null;
    } else if (!Node.isObjectLiteralExpression(options) || p) method = null;
  }
  return withUrl(call, method, strings.pieces(url));
}

function withUrl(call: CallExpression, method: string | null, pieces: Piece[]): Request | null {
  const url = readUrl(pieces);
  return url ? { call, method, ...url } : null;
}

const ORIGIN = /^[a-z][\w+.-]*:\/\/[^/?#]*/i;
const UNKNOWN = "\u0000";

/**
 * A URL's path from the pieces it is built of. What starts it may be unknown (any base URL);
 * an unknown piece inside a segment makes that segment any one segment, except at the very
 * end of one, where it is taken for a query or an ending (`/users${query}`). The query is cut.
 * Null when too little of the path is known to say which route it is.
 */
export function readUrl(pieces: Piece[]): { anyBase: boolean; segs: Seg[] } | null {
  let text = "";
  for (const p of pieces) {
    if (!p) {
      text += UNKNOWN;
      continue;
    }
    // Several values (one per environment file): the same path from every one, or unknown.
    const values = text === "" && p.length > 1 ? p.map((v) => v.replace(ORIGIN, "")) : p;
    const paths = new Set(values.map((v) => segments(v).join("/") + (v.startsWith("/") ? "/" : "")));
    text += paths.size === 1 ? values[0] : UNKNOWN;
  }
  text = text.replace(/[?#].*$/s, "");
  let anyBase = text.startsWith(UNKNOWN);
  text = text.replace(/^\u0000+/, "");
  if (!anyBase) {
    const origin = text.match(ORIGIN);
    if (origin) text = text.slice(origin[0].length) || "/";
    // A relative URL: the app or an interceptor puts a base before it.
    else if (!text.startsWith("/")) anyBase = true;
  }
  const parts = text.split("/").filter(Boolean);
  const segs: Seg[] = parts.map((s, i) => {
    if (!s.includes(UNKNOWN)) return s.startsWith(":") ? null : s;
    if (i === parts.length - 1 && !s.startsWith(UNKNOWN)) return s.slice(0, s.indexOf(UNKNOWN));
    return null;
  });
  const known = segs.filter((s) => s !== null).length;
  if (known === 0 || (anyBase && known < segs.length - known)) return null;
  return { anyBase, segs };
}

/**
 * How well a URL fits a route, or -1 when it does not: a segment both write the same counts
 * most, a value in the URL where the route has a parameter (`${id}` and `:id`) less, a value
 * against a written segment or a parameter against a written value nothing.
 */
function fit(route: Seg[], url: Seg[]): number {
  if (route.length !== url.length) return -1;
  let score = 0;
  for (let i = 0; i < route.length; i++) {
    const r = route[i];
    const u = url[i];
    if (r === null && u === null) score += 1;
    else if (r !== null && u !== null) {
      if (r !== u) return -1;
      score += 2;
    }
  }
  return score;
}

/** Most targets one request may link to: more than that is a URL too generic to say. */
const MAX_TARGETS = 3;

/**
 * The routes a request reaches: the same method (or `@All`) and the same path, with the global
 * prefix; when its base URL is not in the code, also without. Where several fit, the closest
 * wins (`users/count` over `users/:id` for `/users/count`, the other way for `/users/${id}`).
 */
export function routesFor(req: Request, routes: Route[]): { routes: Route[]; score: number } {
  let best = -1;
  let found: Route[] = [];
  for (const r of routes) {
    if (req.method && r.method !== "ALL" && r.method !== req.method) continue;
    const forms = req.anyBase ? [...r.full, ...r.bare] : r.full;
    const score = Math.max(-1, ...forms.map((f) => fit(f, req.segs)));
    if (score < 0 || score < best) continue;
    if (score > best) {
      best = score;
      found = [];
    }
    if (!found.some((f) => f.id === r.id)) found.push(r);
  }
  return found.length <= MAX_TARGETS ? { routes: found, score: best } : { routes: [], score: -1 };
}
