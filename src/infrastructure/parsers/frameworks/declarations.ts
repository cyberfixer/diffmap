import { posix } from "node:path";
import type { Node } from "ts-morph";
import type { TsFiles } from "./ts-files.js";

/**
 * Which symbol a name written in code stands for (`UsersService` in `providers: [UsersService]`),
 * by the file's own symbols and imports: no type checker. Strict: a name the repo defines more
 * than once, and the file does not import from a path, stands for nothing.
 */
export class Declarations {
  private readonly byName = new Map<string, string[]>();

  constructor(
    private readonly files: TsFiles,
    private readonly removed: { id: string; name: string }[],
  ) {}

  /** The symbol id at head, or null. */
  resolve(name: Node): string | null {
    const text = name.getText();
    const path = this.files.pathOf(name);
    const own = `${path}#${text}`;
    if (this.files.meta.has(own)) return own;
    const imported = this.importOf(name);
    if (imported?.file) {
      this.files.file(imported.file);
      const id = `${imported.file}#${imported.name}`;
      if (this.files.meta.has(id)) return id;
    }
    const all = this.everywhere(imported?.name ?? text);
    return all.length === 1 ? all[0] : null;
  }

  /**
   * The symbols the change removed that the name still points at, when it stands for nothing
   * at head: the same name, from the file it is imported from when that says.
   */
  removedFor(name: Node): string[] {
    if (this.resolve(name)) return [];
    const imported = this.importOf(name);
    const wanted = imported?.name ?? name.getText();
    let found = this.removed.filter((r) => r.name === wanted);
    if (imported?.path) found = found.filter((r) => r.id.startsWith(imported.path + ".") || r.id.startsWith(imported.path + "/index."));
    else if (!imported) found = found.filter((r) => r.id.startsWith(this.files.pathOf(name) + "#"));
    return found.map((r) => r.id);
  }

  /** The name as imported: from which repo file (or path, when the file is gone), under which name. */
  private importOf(name: Node): { name: string; file?: string; path?: string } | null {
    const text = name.getText();
    const from = this.files.pathOf(name);
    for (const imp of name.getSourceFile().getImportDeclarations()) {
      const spec = imp.getNamedImports().find((n) => (n.getAliasNode()?.getText() ?? n.getName()) === text);
      const isDefault = imp.getDefaultImport()?.getText() === text;
      if (!spec && !isDefault) continue;
      const specifier = imp.getModuleSpecifierValue();
      const original = spec ? spec.getName() : text;
      const file = this.files.resolveImport(from, specifier);
      if (!specifier.startsWith(".")) return { name: original, ...(file ? { file, path: file.replace(/(\/index)?\.tsx?$/, "") } : {}) };
      const path = posix.normalize(posix.join(posix.dirname(from), specifier));
      return { name: original, path, file };
    }
    return null;
  }

  /** Every symbol of the repo with this name at the top of a file (class, function, interface...). */
  private everywhere(name: string): string[] {
    const known = this.byName.get(name);
    if (known) return known;
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) return [];
    const re = new RegExp(`\\b(class|function|interface|enum|const|type)\\s+${name.replace(/\$/g, "\\$")}\\b`);
    const out = this.files.matching(re).filter((p) => {
      this.files.file(p);
      return this.files.meta.has(`${p}#${name}`);
    });
    const ids = out.map((p) => `${p}#${name}`);
    this.byName.set(name, ids);
    return ids;
  }
}
