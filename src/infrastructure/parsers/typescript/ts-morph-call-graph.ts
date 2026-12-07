import { Node, Project, SyntaxKind, ts } from "ts-morph";
import type {
  CallGraphInput,
  CallGraphPort,
  CallGraphResult,
} from "../../../application/ports/call-graph.port.js";
import type { GraphEdge, GraphNode } from "../../../domain/graph.js";
import { CallCollector, walkNeighbourhood } from "../../../application/call-graph-walk.js";
import { listSymbolNodes } from "./symbols.js";
import { TsConfigResolution, isTsConfig } from "./tsconfig-resolution.js";

export class TsMorphCallGraph implements CallGraphPort {
  readonly supportedExtensions = [".ts", ".tsx"] as const;

  isExact(): boolean {
    return true; // the TypeScript type checker resolves every call
  }

  /** tsconfig.json and its kind: `baseUrl` and `paths` decide where `import "@app/x"` points. */
  wantsConfig(path: string): boolean {
    return isTsConfig(path);
  }

  build(input: CallGraphInput): CallGraphResult {
    // Load the whole repo at head into memory so the type checker can resolve
    // calls across files (this.service.update() -> Service.update).
    // The repo's own tsconfig files, for `import "src/x"` (baseUrl) and `import "@app/x"` (paths).
    const resolution = new TsConfigResolution(input.configs ?? []);
    const project = new Project({
      useInMemoryFileSystem: true,
      skipAddingFilesFromTsConfig: true,
      ...(resolution.any ? { resolutionHost: resolution.host() } : {}),
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        moduleResolution: ts.ModuleResolutionKind.Node10,
        experimentalDecorators: true,
        jsx: ts.JsxEmit.Preserve,
      },
    });
    for (const f of input.files) {
      project.createSourceFile("/" + f.path, f.source, { overwrite: true });
    }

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

    const removedByName = new Map<string, string[]>();
    for (const r of input.removed) {
      const simple = r.name.split(".").pop()!;
      removedByName.set(simple, [...(removedByName.get(simple) ?? []), r.id]);
    }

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
          const name = Node.isPropertyAccessExpression(target)
            ? target.getName()
            : Node.isIdentifier(target)
              ? target.getText()
              : undefined;
          for (const removedId of (name && removedByName.get(name)) || []) {
            addEdge(from, removedId, "calls-removed", call);
          }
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
        } else if (unresolved && !Node.isPropertyAccessExpression(name.getParent() ?? name)) {
          // A type this diff removed, still written somewhere.
          for (const removedId of removedByName.get(last.getText()) ?? []) addEdge(from, removedId, "calls-removed", name);
        }
      }
    }

    return walkNeighbourhood({ meta, linesOf, calls: collector.calls, changedIds: input.changedIds, depth: input.depth });
  }
}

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
