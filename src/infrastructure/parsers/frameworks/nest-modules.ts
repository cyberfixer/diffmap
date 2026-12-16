import { Node, SyntaxKind, type ClassDeclaration } from "ts-morph";
import { segments, type Seg } from "./nest-http.js";
import type { StringValues } from "./strings.js";
import { unwrap, type TsFiles } from "./ts-files.js";

/** A `@Module({ ... })` class and what each of its lists names. */
export interface NestModule {
  cls: ClassDeclaration;
  name: string;
  /** Every entry of `providers`, `controllers`, `imports` and `exports`, as written. */
  entries: { list: string; node: Node }[];
}

const LISTS = ["providers", "controllers", "imports", "exports"];

export function readModules(files: TsFiles): NestModule[] {
  const out: NestModule[] = [];
  for (const path of files.matching(/@Module\s*\(/)) {
    for (const cls of files.file(path)?.getDescendantsOfKind(SyntaxKind.ClassDeclaration) ?? []) {
      const arg = cls.getDecorator("Module")?.getArguments()[0];
      const obj = arg && unwrap(arg);
      const name = cls.getName();
      if (!name || !obj || !Node.isObjectLiteralExpression(obj)) continue;
      const entries: NestModule["entries"] = [];
      for (const list of LISTS) {
        const p = obj.getProperty(list);
        const init = p && Node.isPropertyAssignment(p) ? unwrap(p.getInitializerOrThrow()) : undefined;
        if (!init || !Node.isArrayLiteralExpression(init)) continue;
        for (const el of init.getElements()) entries.push({ list, node: unwrap(el) });
      }
      out.push({ cls, name, entries });
    }
  }
  return out;
}

/**
 * `RouterModule.register([{ path: 'admin', module: AdminModule, children: [...] }])`: the path
 * each controller of those modules is served under, by controller class name.
 */
export function readRouterPrefixes(files: TsFiles, strings: StringValues, modules: NestModule[]): Map<string, Seg[][]> {
  const byModule = new Map<string, Seg[][]>();
  const visit = (list: Node, parent: Seg[]): void => {
    if (!Node.isArrayLiteralExpression(list)) return;
    for (const el of list.getElements().map(unwrap)) {
      if (Node.isIdentifier(el)) {
        byModule.set(el.getText(), [...(byModule.get(el.getText()) ?? []), parent]);
        continue;
      }
      if (!Node.isObjectLiteralExpression(el)) continue;
      const prop = (key: string) => {
        const p = el.getProperty(key);
        return p && Node.isPropertyAssignment(p) ? unwrap(p.getInitializerOrThrow()) : undefined;
      };
      const pathNode = prop("path");
      const values = pathNode ? strings.strings(pathNode) : [""];
      if (values?.length !== 1) continue;
      const here = [...parent, ...segments(values[0])];
      const mod = prop("module");
      if (mod && Node.isIdentifier(mod)) byModule.set(mod.getText(), [...(byModule.get(mod.getText()) ?? []), here]);
      const children = prop("children");
      if (children) visit(children, here);
    }
  };
  for (const path of files.matching(/RouterModule\s*\.\s*register\s*\(/)) {
    for (const call of files.file(path)?.getDescendantsOfKind(SyntaxKind.CallExpression) ?? []) {
      const callee = call.getExpression();
      if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== "register" || callee.getExpression().getText() !== "RouterModule") continue;
      const arg = call.getArguments()[0];
      if (arg) visit(unwrap(arg), []);
    }
  }
  const byController = new Map<string, Seg[][]>();
  if (byModule.size === 0) return byController;
  for (const m of modules) {
    const prefixes = byModule.get(m.name);
    if (!prefixes) continue;
    for (const e of m.entries) {
      if (e.list === "controllers" && Node.isIdentifier(e.node)) {
        byController.set(e.node.getText(), [...(byController.get(e.node.getText()) ?? []), ...prefixes]);
      }
    }
  }
  return byController;
}
