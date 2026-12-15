import { posix } from "node:path";
import { Node, SyntaxKind, VariableDeclarationKind } from "ts-morph";
import { unwrap, type TsFiles } from "./ts-files.js";

/**
 * One piece of a string built in code: the texts it can be (one for a literal, several when
 * a constant has a value per environment file), or null when the code does not say.
 */
export type Piece = string[] | null;

const MAX_DEPTH = 6;
const MAX_VALUES = 16;

/**
 * Reads the strings code builds from literals and constants of the repo: `'users'`,
 * `` `${environment.apiUrl}/users/${id}` ``, `BASE + '/count'`, `Events.Created`, `this.url`.
 * A name is followed to where it is given a value: a `const` around it, the class's own
 * property, an import of the repo, and else every top-level `const` or `enum` of that name.
 * What cannot be read for sure stays unknown.
 */
export class StringValues {
  private readonly topLevel = new Map<string, Node[]>();

  constructor(private readonly files: TsFiles) {}

  /** The texts the expression can be, or null when any part of it is unknown. */
  strings(expr: Node): string[] | null {
    let out = [""];
    for (const piece of this.pieces(expr)) {
      if (!piece) return null;
      out = out.flatMap((a) => piece.map((b) => a + b));
      if (out.length > MAX_VALUES) return null;
    }
    return [...new Set(out)];
  }

  /** The expression as the pieces it is joined from, each known or not. */
  pieces(expr: Node, depth = 0): Piece[] {
    const e = unwrap(expr);
    if (Node.isStringLiteral(e) || Node.isNoSubstitutionTemplateLiteral(e)) return [[e.getLiteralText()]];
    if (Node.isNumericLiteral(e)) return [[e.getLiteralText()]];
    if (Node.isTemplateExpression(e)) {
      const out: Piece[] = [[e.getHead().getLiteralText()]];
      for (const span of e.getTemplateSpans()) {
        out.push(...this.pieces(span.getExpression(), depth + 1), [span.getLiteral().getLiteralText()]);
      }
      return out;
    }
    if (Node.isBinaryExpression(e) && e.getOperatorToken().getKind() === SyntaxKind.PlusToken) {
      return [...this.pieces(e.getLeft(), depth + 1), ...this.pieces(e.getRight(), depth + 1)];
    }
    if (depth < MAX_DEPTH && (Node.isIdentifier(e) || Node.isPropertyAccessExpression(e))) {
      const defs = this.definitions(e, depth);
      if (defs.length === 1) return this.pieces(defs[0], depth + 1);
      if (defs.length > 1) {
        // A value per environment file (`environment.ts`, `environment.prod.ts`): every text it can be.
        const all = defs.map((d) => this.joined(this.pieces(d, depth + 1)));
        return all.every((v) => v !== null) ? [[...new Set(all.flat() as string[])]] : [null];
      }
    }
    return [null];
  }

  private joined(pieces: Piece[]): string[] | null {
    let out = [""];
    for (const p of pieces) {
      if (!p) return null;
      out = out.flatMap((a) => p.map((b) => a + b));
      if (out.length > MAX_VALUES) return null;
    }
    return out;
  }

  /** Where a name or `a.b.c` is given its value: the expressions (or the enum member) it stands for. */
  definitions(e: Node, depth = 0): Node[] {
    if (Node.isIdentifier(e)) return this.named(e);
    if (!Node.isPropertyAccessExpression(e)) return [];
    const owner = unwrap(e.getExpression());
    const key = e.getName();
    if (Node.isThisExpression(owner)) {
      // this.url: the property of the class, as it is first set
      const cls = e.getFirstAncestorByKind(SyntaxKind.ClassDeclaration);
      const init = cls?.getProperty(key)?.getInitializer();
      return init ? [init] : [];
    }
    const out: Node[] = [];
    const owners = Node.isIdentifier(owner) || Node.isPropertyAccessExpression(owner) ? this.definitions(owner, depth + 1) : [];
    for (const o of owners.map(unwrap)) {
      if (Node.isEnumDeclaration(o)) {
        const init = o.getMember(key)?.getInitializer();
        if (init) out.push(init);
      } else if (Node.isObjectLiteralExpression(o)) {
        const p = o.getProperty(key);
        if (p && Node.isPropertyAssignment(p)) out.push(p.getInitializerOrThrow());
        else if (p && Node.isShorthandPropertyAssignment(p)) out.push(...this.named(p.getNameNode()));
      }
    }
    return out;
  }

  /** A plain name: a `const` in a scope around it, else what it is imported as, else any top-level one of the repo. */
  private named(id: Node): Node[] {
    const name = id.getText();
    for (let cur: Node | undefined = id.getParent(); cur; cur = cur.getParent()) {
      if (Node.isBlock(cur) || Node.isSourceFile(cur) || Node.isModuleBlock(cur)) {
        const found = declaredIn(cur, name);
        if (found) return [found];
      }
      // A parameter of the function: its value is the caller's
      if (Node.isFunctionLikeDeclaration(cur) && cur.getParameters().some((p) => p.getName() === name)) return [];
    }
    const file = id.getSourceFile();
    const path = this.files.pathOf(id);
    for (const imp of file.getImportDeclarations()) {
      const spec = imp.getNamedImports().find((n) => (n.getAliasNode()?.getText() ?? n.getName()) === name);
      if (!spec) continue;
      const target = this.files.resolveImport(path, imp.getModuleSpecifierValue());
      // An alias of the tsconfig (`@env/environment`) or a package: by name in the whole repo
      if (!target) return this.everywhere(spec.getName());
      return this.exported(target, spec.getName(), 0);
    }
    return [];
  }

  /**
   * A name a file exports, followed through `export ... from`. Angular swaps `environment.ts` for
   * `environment.prod.ts` when it builds: the files beside it with the same start count too.
   */
  private exported(path: string, name: string, hops: number): Node[] {
    const sf = this.files.file(path);
    if (!sf || hops > 3) return [];
    const own = declaredIn(sf, name);
    if (own) {
      const stem = posix.basename(path).replace(/\.tsx?$/, "");
      if (stem !== "environment") return [own];
      const siblings = [...this.files.sources.keys()].filter(
        (p) => p !== path && posix.dirname(p) === posix.dirname(path) && posix.basename(p).startsWith(stem + "."),
      );
      return [own, ...siblings.flatMap((p) => { const s = this.files.file(p); const d = s && declaredIn(s, name); return d ? [d] : []; })];
    }
    for (const ex of sf.getExportDeclarations()) {
      const spec = ex.getModuleSpecifierValue();
      if (!spec) continue;
      const named = ex.getNamedExports();
      const hit = named.find((n) => (n.getAliasNode()?.getText() ?? n.getName()) === name);
      if (named.length && !hit) continue;
      const target = this.files.resolveImport(path, spec);
      if (!target) continue;
      const found = this.exported(target, hit?.getName() ?? name, hops + 1);
      if (found.length) return found;
    }
    return [];
  }

  /** Every top-level `const` or `enum` of that name in the repo. */
  private everywhere(name: string): Node[] {
    const known = this.topLevel.get(name);
    if (known) return known;
    const re = new RegExp(`\\b(?:const|enum)\\s+${name.replace(/\$/g, "\\$")}\\b`);
    const out: Node[] = [];
    for (const path of this.files.matching(re)) {
      const sf = this.files.file(path);
      const d = sf && declaredIn(sf, name);
      if (d) out.push(d);
    }
    this.topLevel.set(name, out);
    return out;
  }
}

/** The value a block gives a name: `const name = ...` (its initializer) or `enum name`. */
function declaredIn(scope: Node, name: string): Node | undefined {
  const statements = Node.isSourceFile(scope) || Node.isBlock(scope) || Node.isModuleBlock(scope) ? scope.getStatements() : [];
  for (const st of statements) {
    if (Node.isVariableStatement(st) && st.getDeclarationKind() === VariableDeclarationKind.Const) {
      const d = st.getDeclarations().find((v) => v.getName() === name);
      const init = d?.getInitializer();
      if (init) return init;
    } else if (Node.isEnumDeclaration(st) && st.getName() === name) {
      return st;
    }
  }
  return undefined;
}
