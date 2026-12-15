import { posix } from "node:path";
import { Node, SyntaxKind, VariableDeclarationKind, type ObjectLiteralExpression } from "ts-morph";
import type { Linking } from "./framework-graph.js";
import { unwrap } from "./ts-files.js";

/** What a lazy route loads: `import('./admin/admin.routes').then((m) => m.ADMIN_ROUTES)`. */
interface Lazy {
  /** The repo file, when it is there. */
  file?: string;
  /** Where the import points, without extension: to find what the change removed from there. */
  path: string;
  /** The export it takes; null for the default export. */
  name: string | null;
}

/**
 * Angular routes: `{ path, component: X }`, `loadComponent: () => import('./x').then(m => m.X)` and
 * `loadChildren` link the routes (the constant or class that holds them) to the component or
 * the routes they open. Links of "uses-type", like a module listing a class: a changed component
 * shows the routes to it. Only in files that import `@angular/router`.
 */
export function angularRoutes(ctx: Linking): void {
  const { head, names } = ctx;
  for (const path of head.files.matching(/@angular\/router/)) {
    if (!/\b(component|loadComponent|loadChildren)\s*:/.test(head.files.sources.get(path) ?? "")) continue;
    for (const route of head.files.file(path)?.getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression) ?? []) {
      if (!route.getProperty("path") && !route.getProperty("matcher")) continue;
      const from = ownerOf(ctx, route);
      if (!from) continue;
      for (const key of ["component", "loadComponent", "loadChildren"]) {
        const p = route.getProperty(key);
        if (!p || !Node.isPropertyAssignment(p)) continue;
        const value = unwrap(p.getInitializerOrThrow());
        if (Node.isIdentifier(value)) {
          const to = names.resolve(value);
          const gone = to ? [] : names.removedFor(value);
          if (to) ctx.link(value, to, "uses-type", "route", from);
          for (const r of gone) ctx.link(value, r, "calls-removed", "route", from);
          ctx.found(value, "route", to ? [to] : gone, gone.length > 0);
          continue;
        }
        const lazy = lazyTarget(ctx, path, value);
        if (!lazy) continue;
        const to = lazyId(ctx, lazy);
        const gone = to ? [] : removedAt(ctx, lazy);
        if (to) ctx.link(value, to, "uses-type", "route", from);
        for (const r of gone) ctx.link(value, r, "calls-removed", "route", from);
        ctx.found(value, "route", to ? [to] : gone, gone.length > 0);
      }
    }
  }
}

/** Who holds a route: the symbol around it, else the top-level constant it is written in. */
function ownerOf(ctx: Linking, route: ObjectLiteralExpression): string | null {
  const symbol = ctx.head.files.enclosing(route);
  if (symbol) return symbol;
  const decl = route.getAncestors().filter(Node.isVariableDeclaration).pop();
  const statement = decl?.getVariableStatement();
  if (!decl || !statement || !Node.isSourceFile(statement.getParent()) || statement.getDeclarationKind() !== VariableDeclarationKind.Const) return null;
  return ctx.head.files.constant(decl);
}

/** `() => import('./x').then((m) => m.X)`, `() => import('./x')` (its default export), or the old `'./x#X'`. */
function lazyTarget(ctx: Linking, from: string, value: Node): Lazy | null {
  const at = (specifier: string, name: string | null): Lazy | null => {
    const file = ctx.head.files.resolveImport(from, specifier);
    if (!file && !specifier.startsWith(".")) return null;
    const path = file ? file.replace(/(\/index)?\.tsx?$/, "") : posix.normalize(posix.join(posix.dirname(from), specifier));
    return { ...(file ? { file } : {}), path, name };
  };
  if (Node.isStringLiteral(value) && value.getLiteralText().includes("#")) {
    const [specifier, name] = value.getLiteralText().split("#");
    return at(specifier, name);
  }
  const load = [value, ...value.getDescendantsOfKind(SyntaxKind.CallExpression)].find(
    (c) => Node.isCallExpression(c) && c.getExpression().getKind() === SyntaxKind.ImportKeyword,
  );
  if (!load || !Node.isCallExpression(load)) return null;
  const spec = load.getArguments()[0];
  if (!spec || !Node.isStringLiteral(spec)) return null;
  // import('./x').then((m) => m.X)
  const then = load.getParentIfKind(SyntaxKind.PropertyAccessExpression);
  const call = then?.getName() === "then" ? then.getParentIfKind(SyntaxKind.CallExpression) : undefined;
  if (!call) return at(spec.getLiteralText(), null);
  const fn = call.getArguments()[0];
  const body = fn && (Node.isArrowFunction(fn) || Node.isFunctionExpression(fn)) ? fn.getBody() : undefined;
  const picked = body && Node.isBlock(body) ? body.getFirstDescendantByKind(SyntaxKind.ReturnStatement)?.getExpression() : body;
  const taken = picked && unwrap(picked);
  if (!taken || !Node.isPropertyAccessExpression(taken)) return null;
  return at(spec.getLiteralText(), taken.getName());
}

/** The symbol a lazy route opens: a class or function, or a constant of routes (the default export when unnamed). */
function lazyId(ctx: Linking, lazy: Lazy): string | null {
  const sf = lazy.file ? ctx.head.files.file(lazy.file) : undefined;
  if (!sf || !lazy.file) return null;
  if (lazy.name) {
    const id = `${lazy.file}#${lazy.name}`;
    if (ctx.head.files.meta.has(id)) return id;
    const decl = sf.getVariableDeclaration(lazy.name);
    return decl && Node.isSourceFile(decl.getVariableStatement()?.getParent()) ? ctx.head.files.constant(decl) : null;
  }
  const cls = sf.getClasses().find((c) => c.isDefaultExport());
  return cls ? (ctx.head.files.idOf.get(cls) ?? null) : null;
}

/** A lazy route whose file or export the change removed: the removed symbol it still loads. */
function removedAt(ctx: Linking, lazy: Lazy): string[] {
  const inFile = ctx.input.removed.filter((r) => r.id.startsWith(lazy.path + ".") || r.id.startsWith(lazy.path + "/index."));
  if (lazy.name) return inFile.filter((r) => r.name === lazy.name).map((r) => r.id);
  const top = inFile.filter((r) => !r.name.includes("."));
  return top.length === 1 ? [top[0].id] : [];
}
