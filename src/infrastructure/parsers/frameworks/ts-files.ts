import { posix } from "node:path";
import { Node, Project, ts, type SourceFile, type VariableDeclaration } from "ts-morph";
import type { GraphNode } from "../../../domain/graph.js";
import { listSymbolNodes } from "../typescript/symbols.js";
import { TsConfigResolution } from "../typescript/tsconfig-resolution.js";

/**
 * The TypeScript files of one revision, parsed only when asked for (no type checker), with
 * their symbols under the same ids the TypeScript graph gives (`file#Class.method`).
 */
export class TsFiles {
  private readonly project = new Project({ useInMemoryFileSystem: true, skipAddingFilesFromTsConfig: true });
  private readonly parsed = new Map<string, SourceFile>();
  readonly sources: Map<string, string>;
  readonly idOf = new Map<Node, string>();
  readonly meta = new Map<string, GraphNode>();
  readonly linesOf = new Map<string, string[]>();
  private readonly resolution: TsConfigResolution;
  private readonly resolved = new Map<string, string | undefined>();

  /** `configs`: the repo's tsconfig files, for the aliases its imports use (`@app/users`). */
  constructor(files: { path: string; source: string }[], configs: { path: string; source: string }[] = []) {
    this.sources = new Map(files.map((f) => [f.path, f.source]));
    this.resolution = new TsConfigResolution(configs);
  }

  /** The paths whose text matches: a cheap look before parsing. */
  matching(re: RegExp): string[] {
    return [...this.sources].filter(([, source]) => re.test(source)).map(([path]) => path);
  }

  /** The file parsed, with its symbols indexed; undefined when it is not in the repo. */
  file(path: string): SourceFile | undefined {
    const known = this.parsed.get(path);
    if (known) return known;
    const source = this.sources.get(path);
    if (source === undefined) return undefined;
    const sf = this.project.createSourceFile("/" + path, source, { overwrite: true });
    this.parsed.set(path, sf);
    this.linesOf.set(path, source.split("\n").map((l) => l.replace(/\r$/, "")));
    for (const sn of listSymbolNodes(sf)) {
      const id = `${path}#${sn.info.name}`;
      this.idOf.set(sn.node, id);
      if (this.meta.has(id)) continue;
      this.meta.set(id, {
        id,
        file: path,
        name: sn.info.name,
        kind: sn.info.kind,
        changed: false,
        line: sn.info.range.start,
        endLine: sn.info.range.end,
        ...(sn.info.range.name ? { nameAt: sn.info.range.name } : {}),
        labels: sn.labels,
      });
    }
    return sf;
  }

  pathOf(node: Node): string {
    return node.getSourceFile().getFilePath().replace(/^\//, "");
  }

  /** The innermost symbol around the node, or null at the top level of a file. */
  enclosing(node: Node): string | null {
    for (let cur: Node | undefined = node; cur; cur = cur.getParent()) {
      const id = this.idOf.get(cur);
      if (id) return id;
    }
    return null;
  }

  /**
   * A top-level constant as a node of the map (`export const routes: Routes = [...]`): no symbol
   * of its own in TypeScript, but what Angular reads its routes from. Shown as a "module".
   */
  constant(decl: VariableDeclaration): string {
    const path = this.pathOf(decl);
    const id = `${path}#${decl.getName()}`;
    if (!this.meta.has(id)) {
      const statement = decl.getVariableStatement() ?? decl;
      this.meta.set(id, {
        id,
        file: path,
        name: decl.getName(),
        kind: "module",
        changed: false,
        line: statement.getStartLineNumber(),
        endLine: statement.getEndLineNumber(),
        labels: [],
      });
    }
    return id;
  }

  /** The line a node starts on, and its text; for a call, the line of its name (`.get(` of `this.http\n.get(...)`). */
  site(node: Node): { line: number; text: string } {
    const callee = Node.isCallExpression(node) ? node.getExpression() : undefined;
    const at = callee && Node.isPropertyAccessExpression(callee) ? callee.getNameNode() : node;
    const line = at.getStartLineNumber();
    return { line, text: this.linesOf.get(this.pathOf(node))?.[line - 1] ?? "" };
  }

  /**
   * `./users.service` from a file: the repo file it names (`.ts`, `.tsx`, `/index.ts`), when the
   * repo has it; `@app/users` through the tsconfig's `paths` and `baseUrl`, as the compiler would.
   */
  resolveImport(from: string, specifier: string): string | undefined {
    if (specifier.startsWith(".")) {
      const base = posix.normalize(posix.join(posix.dirname(from), specifier));
      return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((p) => this.sources.has(p) && /\.tsx?$/.test(p));
    }
    if (!this.resolution.any) return undefined;
    const key = `${posix.dirname(from)}>${specifier}`;
    if (this.resolved.has(key)) return this.resolved.get(key);
    const options = this.resolution.optionsFor(from, { moduleResolution: ts.ModuleResolutionKind.Node10 });
    const host: ts.ModuleResolutionHost = {
      fileExists: (p) => this.sources.has(p.replace(/^\//, "")),
      readFile: (p) => this.sources.get(p.replace(/^\//, "")),
      directoryExists: () => true,
      getCurrentDirectory: () => "/",
    };
    const hit = ts.resolveModuleName(specifier, "/" + from, options, host).resolvedModule?.resolvedFileName.replace(/^\//, "");
    const file = hit && this.sources.has(hit) ? hit : undefined;
    this.resolved.set(key, file);
    return file;
  }
}

/** What an expression is once the brackets and `as const` around it are taken off. */
export function unwrap(node: Node): Node {
  let cur = node;
  while (Node.isParenthesizedExpression(cur) || Node.isAsExpression(cur) || Node.isSatisfiesExpression(cur) || Node.isNonNullExpression(cur)) {
    cur = cur.getExpression();
  }
  return cur;
}
