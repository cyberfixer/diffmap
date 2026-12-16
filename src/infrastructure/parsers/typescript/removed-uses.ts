import { Node, ts, type Project, type Symbol as TsSymbol } from "ts-morph";
import type { FileChange } from "../../../domain/file-change.js";
import { BaseLines } from "../../../application/base-lines.js";
import { listSymbolNodes } from "./symbols.js";

/** A name at head that points at nothing, inside a symbol that still exists. */
export interface Unresolved {
  /** The symbol it is written in. */
  from: string;
  path: string;
  line: number; // 1-based
  column: number; // 0-based, in characters
  text: string;
}

/**
 * The names at head that may still use code the change removed: they point at nothing
 * now, and are written like a removed symbol (`count`, `User`) or imported from a file
 * of the repo that no longer exports them (`import { count as tally } from "./util"`).
 * Whether one did use removed code is for the code before the change to say
 * (`usedRemovedCode`); most did not (`this.prisma.user.count()`, a package's `count`).
 *
 * `keep` says which lines to look at; `isPackage` which imports come from a package,
 * never repo code.
 */
export function unresolvedNames(
  project: Project,
  words: Set<string>,
  keep: (path: string, line: number) => boolean,
  enclosing: (node: Node) => string | null,
  isPackage: (spec: string, file: string) => boolean,
): Unresolved[] {
  const checker = project.getTypeChecker().compilerObject;
  const found: Unresolved[] = [];
  for (const sf of project.getSourceFiles()) {
    const path = sf.getFilePath().replace(/^\//, "");
    const wanted = new Set(words);
    // Names bound by an import of the repo that leads nowhere now: maybe a removed symbol under another name.
    for (const stmt of sf.compilerNode.statements) {
      if (!ts.isImportDeclaration(stmt) || !stmt.importClause || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
      if (isPackage(stmt.moduleSpecifier.text, sf.getFilePath())) continue;
      const { name, namedBindings } = stmt.importClause;
      for (const id of [name, ...(namedBindings && ts.isNamedImports(namedBindings) ? namedBindings.elements.map((e) => e.name) : [])]) {
        if (!id || wanted.has(id.text)) continue;
        const sym = checker.getSymbolAtLocation(id);
        const target = sym && sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
        if (!target?.declarations?.length) wanted.add(id.text);
      }
    }
    // Found by their text first: walking every node of every file costs more than the few names wanted.
    const pattern = new RegExp(`(?<![\\w$])(?:${[...wanted].map((w) => w.replace(/[$]/g, "\\$&")).join("|")})(?![\\w$])`, "g");
    for (const match of sf.getFullText().matchAll(pattern)) {
      const node = tokenAt(sf.compilerNode, match.index);
      if (!ts.isIdentifier(node) || node.getStart(sf.compilerNode) !== match.index || resolves(checker, node)) continue;
      const at = sf.getLineAndColumnAtPos(match.index);
      const name = keep(path, at.line) ? sf.getDescendantAtPos(match.index) : undefined;
      const from = name ? enclosing(name) : null;
      if (from) found.push({ from, path, line: at.line, column: at.column - 1, text: node.text });
    }
  }
  return found;
}

/**
 * Of the names `unresolvedNames` found at head, those that used a removed symbol before
 * the change, asked of the compiler in `project`, which now holds the repo at the base:
 * `this.counter.count()` with `counter: CountController` used `CountController.count`;
 * `this.prisma.user.count()` used nothing of the repo. Each name is found at the base
 * through the diff (`changes`), on the line it was kept from.
 */
export function usedRemovedCode(
  project: Project,
  changes: FileChange[],
  removed: { id: string }[],
  names: Unresolved[],
): (Unresolved & { to: string })[] {
  const lines = new BaseLines(changes);
  // The removed symbols, in the files that held them.
  const wanted = new Set(removed.map((r) => r.id));
  const homes = new Set(removed.map((r) => r.id.slice(0, r.id.indexOf("#"))));
  const idOf = new Map<Node, string>();
  for (const sf of project.getSourceFiles()) {
    const path = lines.pathOf(sf.getFilePath().replace(/^\//, ""));
    if (!homes.has(path)) continue;
    for (const sn of listSymbolNodes(sf)) {
      const id = `${path}#${sn.info.name}`;
      if (wanted.has(id)) idOf.set(sn.node, id);
    }
  }
  if (idOf.size === 0) return [];

  const used: (Unresolved & { to: string })[] = [];
  for (const name of names) {
    const before = lines.at(name.path, name.line);
    const sf = before ? project.getSourceFile("/" + before.path) : undefined;
    const lineStart = before && sf?.compilerNode.getLineStarts()[before.line - 1];
    if (!sf || lineStart === undefined || lineStart === null) continue;
    const node = sf.getDescendantAtPos(lineStart + name.column);
    if (!node || node.getStart() !== lineStart + name.column || node.getText() !== name.text) continue;
    for (const d of declarationsOf(node)) {
      const to = idOf.get(d);
      if (to) used.push({ ...name, to });
    }
  }
  return used;
}

/** The innermost node at `pos` (comments and spaces belong to the token after them). */
function tokenAt(node: ts.Node, pos: number): ts.Node {
  for (;;) {
    const next = ts.forEachChild(node, (c) => (c.pos <= pos && pos < c.end ? c : undefined));
    if (!next) return node;
    node = next;
  }
}

/** Whether a name points at something (`declarationsOf`, on the compiler's own nodes: most names do, and are not wanted). */
function resolves(checker: ts.TypeChecker, id: ts.Identifier): boolean {
  let sym = ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id);
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
  return (sym?.declarations?.length ?? 0) > 0;
}

/**
 * What a name points to, through imports (`import { count as c }`) and shorthand
 * properties (`{ count }`). Nothing when the compiler cannot tell: code that is gone,
 * or a package that is not loaded.
 */
export function declarationsOf(node: Node): Node[] {
  const parent = node.getParent();
  let sym: TsSymbol | undefined =
    parent && Node.isShorthandPropertyAssignment(parent) && parent.getNameNode() === node ? parent.getValueSymbol() : node.getSymbol();
  if (sym?.isAlias()) sym = sym.getAliasedSymbol() ?? sym;
  return sym?.getDeclarations() ?? [];
}
