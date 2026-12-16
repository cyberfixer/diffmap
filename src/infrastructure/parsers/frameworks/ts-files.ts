import { posix } from "node:path";
import { Node, Project, ts, type SourceFile, type VariableDeclaration } from "ts-morph";
import type { GraphNode } from "../../../domain/graph.js";
import { listSymbolNodes } from "../typescript/symbols.js";
import { TsConfigResolution } from "../typescript/tsconfig-resolution.js";

/**
 * The TypeScript files of one revision, parsed only when asked for (no type checker), with
 * their symbols under the same ids the TypeScript graph gives (`file#Class.method`). A file's
 * symbols are listed only when one of them is asked for: most files are read for a name or a
 * string, and listing symbols costs more than parsing.
 */
export class TsFiles {
  private readonly project = new Project({ useInMemoryFileSystem: true, skipAddingFilesFromTsConfig: true });
  private readonly parsed = new Map<string, SourceFile>();
  private readonly listed = new Set<string>();
  private readonly idOf = new Map<Node, string>();
  readonly sources: Map<string, string>;
  /** The symbols of the files listed so far, by id: what the walk shows of them. */
  readonly meta = new Map<string, GraphNode>();
  readonly linesOf = new Map<string, string[]>();
  private readonly resolution: TsConfigResolution;
  private readonly resolved = new Map<string, string | undefined>();
  private declared: Map<string, string[]> | null = null;

  /** `configs`: the repo's tsconfig files, for the aliases its imports use (`@app/users`). */
  constructor(files: { path: string; source: string }[], configs: { path: string; source: string }[] = []) {
    this.sources = new Map(files.map((f) => [f.path, f.source]));
    this.resolution = new TsConfigResolution(configs);
  }

  /** The files that declare this name (`class X`, `const X`, `enum X`...), read once for all names. */
  declaring(name: string): string[] {
    if (!this.declared) {
      this.declared = new Map();
      for (const [path, source] of this.sources) {
        for (const m of source.matchAll(/\b(?:class|function|interface|enum|const|type)\s+([A-Za-z_$][\w$]*)/g)) {
          const list = this.declared.get(m[1]) ?? this.declared.set(m[1], []).get(m[1])!;
          if (list[list.length - 1] !== path) list.push(path);
        }
      }
    }
    return this.declared.get(name) ?? [];
  }

  /** The paths whose text matches: a cheap look before parsing. */
  matching(re: RegExp): string[] {
    return [...this.sources].filter(([, source]) => re.test(source)).map(([path]) => path);
  }

  /** The file parsed; undefined when it is not in the repo. */
  file(path: string): SourceFile | undefined {
    const known = this.parsed.get(path);
    if (known) return known;
    const source = this.sources.get(path);
    if (source === undefined) return undefined;
    const sf = this.project.createSourceFile("/" + path, source, { overwrite: true });
    this.parsed.set(path, sf);
    return sf;
  }

  /** Lists the symbols of a file once, as the TypeScript parser names them. */
  private list(path: string): void {
    if (this.listed.has(path)) return;
    this.listed.add(path);
    const sf = this.file(path);
    if (!sf) return;
    this.linesOf.set(path, (this.sources.get(path) ?? "").split("\n").map((l) => l.replace(/\r$/, "")));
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
  }

  /**
   * Whether the repo has a symbol of this id (`file#Name`). A name at the top of a file is
   * looked for among its statements, without listing all its symbols.
   */
  has(id: string): boolean {
    const path = id.slice(0, id.indexOf("#"));
    const name = id.slice(path.length + 1);
    if (this.listed.has(path) || name.includes(".")) {
      this.list(path);
      return this.meta.has(id);
    }
    return this.topLevel(path).has(name);
  }

  /** Lists the symbols of the file this id is in, so the walk can show it. */
  listFor(id: string): void {
    this.list(id.slice(0, id.indexOf("#")));
  }

  private readonly tops = new Map<string, Set<string>>();

  /** The names of a file's top-level symbols, as listSymbolNodes names them: classes, functions, arrow constants... */
  private topLevel(path: string): Set<string> {
    const known = this.tops.get(path);
    if (known) return known;
    const names = new Set<string>();
    for (const st of this.file(path)?.compilerNode.statements ?? []) {
      if ((ts.isClassDeclaration(st) || ts.isFunctionDeclaration(st)) && st.name) names.add(st.name.text);
      else if (ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isEnumDeclaration(st)) names.add(st.name.text);
      else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.initializer && ts.isArrowFunction(d.initializer)) names.add(d.name.text);
        }
      }
    }
    this.tops.set(path, names);
    return names;
  }

  /** The id of the symbol a declaration is (a class, a method), if it is one. */
  idFor(node: Node): string | undefined {
    this.list(this.pathOf(node));
    return this.idOf.get(node);
  }

  pathOf(node: Node): string {
    return node.getSourceFile().getFilePath().replace(/^\//, "");
  }

  /** The innermost symbol around the node, or null at the top level of a file. */
  enclosing(node: Node): string | null {
    this.list(this.pathOf(node));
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
    this.list(path);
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
    this.list(this.pathOf(node));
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
