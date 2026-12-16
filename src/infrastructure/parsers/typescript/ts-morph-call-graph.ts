import { Node, SyntaxKind, type Project, type Type } from "ts-morph";
import type {
  CallGraphInput,
  CallGraphPort,
  CallGraphResult,
} from "../../../application/ports/call-graph.port.js";
import type { GraphEdge, GraphNode } from "../../../domain/graph.js";
import { CallCollector, walkNeighbourhood } from "../../../application/call-graph-walk.js";
import { listSymbolNodes } from "./symbols.js";
import { type TsConfigResolution, isResolutionConfig } from "./tsconfig-resolution.js";
import { repoProject } from "./ts-project.js";
import { unresolvedNames, usedRemovedCode } from "./removed-uses.js";
export { BASE_RESOLUTION } from "./ts-project.js";

export class TsMorphCallGraph implements CallGraphPort {
  readonly supportedExtensions = [".ts", ".tsx"] as const;
  /** Callers of removed code are found in the repo before the change (see removed-uses.ts). */
  readonly readsBase = true;

  isExact(): boolean {
    return true; // the TypeScript type checker resolves every call
  }

  /**
   * tsconfig.json and its kind: `baseUrl` and `paths` decide where `import "@app/x"` points.
   * package.json, pnpm-workspace.yaml...: where a monorepo's `import "@org/shared"` points.
   */
  wantsConfig(path: string): boolean {
    return isResolutionConfig(path);
  }

  build(input: CallGraphInput): CallGraphResult {
    // Load the whole repo at head into memory so the type checker can resolve
    // calls across files (this.service.update() -> Service.update), with the repo's own
    // tsconfig files for `import "src/x"` (baseUrl) and `import "@app/x"` (paths).
    const { project, resolution } = repoProject(input.configs ?? []);
    loadFiles(project, input.files);

    // Index every symbol by its AST node.
    const idOf = new Map<Node, string>();
    const meta = new Map<string, GraphNode>();
    const linesOf = new Map<string, string[]>();
    for (const sf of project.getSourceFiles()) {
      const file = sf.getFilePath().replace(/^\//, "");
      linesOf.set(file, sf.getFullText().split("\n").map((l) => l.replace(/\r$/, "")));
      for (const sn of listSymbolNodes(sf)) {
        const id = `${file}#${sn.info.name}`;
        if (meta.has(id)) {
          idOf.set(sn.node, id); // overloads: one symbol, reached from each of its signatures
          continue;
        }
        idOf.set(sn.node, id);
        meta.set(id, {
          id,
          file,
          name: sn.info.name,
          kind: sn.info.kind,
          changed: false,
          line: sn.info.range.start,
          endLine: sn.info.range.end,
          ...(sn.info.range.name ? { nameAt: sn.info.range.name } : {}),
          labels: sn.labels,
        });
      }
    }

    // Removed TypeScript code only: a call written in TypeScript never reaches another language's.
    const isMine = (path: string) => this.supportedExtensions.some((ext) => path.toLowerCase().endsWith(ext));
    const removed = input.removed.filter((r) => isMine(r.id.slice(0, r.id.indexOf("#"))));
    // Who used removed code is asked of the repo before the change, when it is given
    // (see the end). A line this change wrote has no "before": a name there, and every
    // name when there is no base, is matched by name.
    const base = input.base && removed.length ? input.base : undefined;
    const addedLines = new Map((base?.changes ?? []).flatMap((fc) => (fc.headPath ? [[fc.headPath, fc.addedLines] as const] : [])));
    const wrote = (path: string, line: number): boolean => addedLines.get(path)?.has(line) === true;
    const byName = (ids: string[], name: Node): string[] => (base && !wrote(pathOf(name), name.getStartLineNumber()) ? [] : ids);

    const removedByName = new Map<string, string[]>();
    const ownerOf = new Map<string, string>();
    for (const r of removed) {
      const parts = r.name.split(".");
      const simple = parts.pop()!;
      removedByName.set(simple, [...(removedByName.get(simple) ?? []), r.id]);
      if (parts.length) ownerOf.set(r.id, parts[parts.length - 1]);
    }
    const { isPackage, external } = packageImports(resolution, input.files);
    /**
     * The removed symbols an unresolved call may still point at. `fn()`: only a removed
     * function of that name, never a method (a method is always called on something).
     * `x.fn()` or `this.fn()`: only a removed method of x's class (or a class it extends),
     * or a removed function when x is a module. When x's type is unknown, x comes from a
     * library that is not in the repo (`this.prisma.user.count()`, with Prisma's generated
     * client in node_modules): not code this change removed. Neither is a name imported
     * from a package (`import { count } from "rxjs"`).
     */
    const removedCalled = (target: Node): string[] => {
      const name = Node.isPropertyAccessExpression(target) ? target.getName() : Node.isIdentifier(target) ? target.getText() : undefined;
      const ids = byName((name && removedByName.get(name)) || [], nameOf(target));
      if (!ids.length || external(target)) return [];
      if (!Node.isPropertyAccessExpression(target)) return ids.filter((id) => !ownerOf.has(id));
      let type: Type;
      try {
        type = target.getExpression().getType();
      } catch {
        return [];
      }
      if (type.isAny() || type.isUnknown()) return [];
      const owners = new Set<string>();
      let isModule = false;
      const seen = new Set<Type>();
      const visit = (t: Type): void => {
        if (seen.has(t) || seen.size > 50) return;
        seen.add(t);
        if (t.isUnion()) return t.getUnionTypes().forEach(visit);
        if (t.isIntersection()) return t.getIntersectionTypes().forEach(visit);
        const s = t.getSymbol() ?? t.getAliasSymbol();
        if (s) {
          owners.add(s.getName());
          if (s.getDeclarations().some((d: Node) => Node.isSourceFile(d) || Node.isModuleDeclaration(d))) isModule = true;
        }
        for (const b of t.getBaseTypes()) visit(b);
      };
      visit(type);
      return ids.filter((id) => {
        const owner = ownerOf.get(id);
        return owner ? owners.has(owner) : isModule;
      });
    };

    // Resolve every call / new expression to the symbol it targets.
    const collector = new CallCollector();
    const checker = project.getTypeChecker();
    /**
     * The declaration the compiler picks for this call: the constructor for `new Store()`, the
     * function behind another name (`const f = pick; f()`). Asked only when the name alone does
     * not lead to a symbol of the map, since it costs a full check of the call.
     */
    const signatureTarget = (call: Node): string | undefined => {
      try {
        const decl = checker.getResolvedSignature(call as never)?.getDeclaration();
        return decl ? idOf.get(decl) : undefined;
      } catch {
        return undefined; // a call the checker cannot resolve: matched by name below, as before
      }
    };
    const addEdge = (from: string, to: string, kind: GraphEdge["kind"], call: Node): void => {
      const line = call.getStartLineNumber();
      const file = call.getSourceFile().getFilePath().replace(/^\//, "");
      collector.add(from, to, kind, line, linesOf.get(file)?.[line - 1] ?? "");
    };

    for (const sf of project.getSourceFiles()) {
      const exprs = [
        ...sf.getDescendantsOfKind(SyntaxKind.CallExpression),
        ...sf.getDescendantsOfKind(SyntaxKind.NewExpression),
      ];
      for (const call of exprs) {
        const from = enclosingSymbol(call, idOf);
        if (!from) continue;

        const target = call.getExpression();
        let sym = target.getSymbol();
        if (sym?.isAlias()) sym = sym.getAliasedSymbol() ?? sym;
        const decls = sym?.getDeclarations() ?? [];

        const to = decls.map((d) => idOf.get(d)).find((id) => id !== undefined);
        // `new Store()` uses the class and runs its constructor: a usage of both, with or without arguments.
        const ctor = Node.isNewExpression(call) ? signatureTarget(call) : undefined;
        if (ctor && ctor !== to) addEdge(from, ctor, "calls", call);
        const viaSignature = !to && decls.length > 0 && !ctor ? signatureTarget(call) : undefined;
        if (to) {
          addEdge(from, to, "calls", call);
        } else if (viaSignature) {
          addEdge(from, viaSignature, "calls", call);
        } else if (ctor) {
          // already linked to the constructor above
        } else if (decls.length === 0) {
          // Unresolved: if the name matches a removed symbol, it is probably
          // a call to code this diff deleted.
          for (const removedId of removedCalled(target)) addEdge(from, removedId, "calls-removed", call);
        }
      }
    }

    // Where a type is written: `order: Order`, `Promise<Order>`, `implements Repo`, `extends Base`,
    // and an enum's members (`Kind.Online`). A use of the type, not a call.
    const typeOf = (name: Node): { to?: string; unresolved: boolean } => {
      let sym = name.getSymbol();
      if (sym?.isAlias()) sym = sym.getAliasedSymbol() ?? sym;
      const decls = sym?.getDeclarations() ?? [];
      return { to: decls.map((d) => idOf.get(d)).find((id) => id !== undefined), unresolved: decls.length === 0 };
    };
    const TYPE_KINDS = new Set(["class", "interface", "type", "enum"]);
    for (const sf of project.getSourceFiles()) {
      const written: Node[] = [
        ...sf.getDescendantsOfKind(SyntaxKind.TypeReference).map((r) => r.getTypeName()),
        // class A extends Base implements Repo / interface B extends A
        ...sf.getDescendantsOfKind(SyntaxKind.ExpressionWithTypeArguments).map((e) => e.getExpression()),
        // Kind.Online: the enum, through one of its members
        ...sf
          .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
          .filter((p) => !Node.isCallExpression(p.getParent()) && Node.isIdentifier(p.getExpression()))
          .map((p) => p.getExpression()),
      ];
      for (const name of written) {
        const from = enclosingSymbol(name, idOf);
        if (!from) continue;
        const last = Node.isQualifiedName(name) ? name.getRight() : Node.isPropertyAccessExpression(name) ? name.getNameNode() : name;
        const { to, unresolved } = typeOf(last);
        if (to) {
          if (TYPE_KINDS.has(meta.get(to)?.kind ?? "")) addEdge(from, to, "uses-type", name);
        } else if (unresolved && !Node.isPropertyAccessExpression(name.getParent() ?? name) && !external(name)) {
          // A type this diff removed, still written somewhere.
          for (const removedId of byName(removedByName.get(last.getText()) ?? [], last)) addEdge(from, removedId, "calls-removed", name);
        }
      }
    }

    // Calls into removed code, from the repo before the change: every name at head that
    // points at nothing and could have used it, asked of the base where it was written.
    // Last, since it turns the project into the base.
    if (base) {
      const words = new Set(removed.map((r) => r.name.split(".").pop()!));
      const names = unresolvedNames(project, words, (path, line) => !wrote(path, line), (n) => enclosingSymbol(n, idOf), isPackage);
      for (const use of usedRemovedCode(this.atBase(project, input, isMine), base.changes, removed, names)) {
        collector.add(use.from, use.to, "calls-removed", use.line, linesOf.get(use.path)?.[use.line - 1] ?? "");
      }
    }

    return walkNeighbourhood({ meta, linesOf, calls: collector.calls, changedIds: input.changedIds, depth: input.depth });
  }

  /**
   * The repo before the change. The head's project becomes it, so that only the changed
   * files are read again; with other tsconfig files at the base, imports resolve
   * differently, so it gets a project of its own.
   */
  private atBase(project: Project, input: CallGraphInput, isMine: (path: string) => boolean): Project {
    const base = input.base!;
    const sameConfigs = JSON.stringify(base.configs ?? []) === JSON.stringify(input.configs ?? []);
    const at = sameConfigs ? project : repoProject(base.configs ?? []).project;
    loadFiles(at, base.files.filter((f) => isMine(f.path)));
    return at;
  }
}

/**
 * Makes the project hold exactly these files. Files already there with the same text
 * are kept as they are, so their syntax trees are not built again.
 */
function loadFiles(project: Project, files: { path: string; source: string }[]): void {
  const wanted = new Map(files.map((f) => ["/" + f.path, f.source]));
  for (const sf of project.getSourceFiles()) if (!wanted.has(sf.getFilePath())) project.removeSourceFile(sf);
  for (const [path, source] of wanted) {
    if (project.getSourceFile(path)?.getFullText() !== source) project.createSourceFile(path, source, { overwrite: true });
  }
}

/**
 * Imports of packages outside the repo: a module that resolves to no file of the repo and
 * that no tsconfig alias or baseUrl could send into it (`@prisma/client`, `rxjs`). A name
 * whose first part (`Prisma` in `Prisma.UserWhereInput`, `count` in `count()`) comes from
 * one is `external`: never code this change removed, even when a removed symbol has the
 * same name. The packages themselves are not loaded, so the compiler cannot tell what it is.
 */
function packageImports(
  resolution: TsConfigResolution,
  files: { path: string }[],
): { isPackage: (spec: string, file: string) => boolean; external: (name: Node) => boolean } {
  // Every file and folder of the repo, mounted at "/", and every file without its extension.
  const inRepo = new Set<string>();
  for (const f of files) {
    const abs = "/" + f.path;
    inRepo.add(abs.replace(/\.[^./]+$/, ""));
    for (let i = abs.lastIndexOf("/"); i > 0; i = abs.lastIndexOf("/", i - 1)) inRepo.add(abs.slice(0, i));
  }
  const isPackage = (spec: string, file: string): boolean =>
    !spec.startsWith(".") && !spec.startsWith("/") && !resolution.mayPointIntoRepo(spec, file, (p) => inRepo.has(p));
  const external = (name: Node): boolean => {
    let first = name;
    for (;;) {
      if (Node.isPropertyAccessExpression(first)) first = first.getExpression();
      else if (Node.isQualifiedName(first)) first = first.getLeft();
      else break;
    }
    if (!Node.isIdentifier(first)) return false;
    const sym = first.getSymbol();
    if (!sym?.isAlias()) return false;
    return sym.getDeclarations().some((d) => {
      const imp = d.getFirstAncestorByKind(SyntaxKind.ImportDeclaration);
      return imp !== undefined && !imp.getModuleSpecifierSourceFile() && isPackage(imp.getModuleSpecifierValue(), d.getSourceFile().getFilePath());
    });
  };
  return { isPackage, external };
}

const pathOf = (node: Node): string => node.getSourceFile().getFilePath().replace(/^\//, "");

/** Where a call's name is written: `count` in `this.counter\n  .count()`. */
const nameOf = (target: Node): Node => (Node.isPropertyAccessExpression(target) ? target.getNameNode() : target);

/** Innermost symbol that contains the node, or null at module top level. */
function enclosingSymbol(node: Node, idOf: Map<Node, string>): string | null {
  let cur: Node | undefined = node;
  while (cur) {
    const id = idOf.get(cur);
    if (id) return id;
    cur = cur.getParent();
  }
  return null;
}
