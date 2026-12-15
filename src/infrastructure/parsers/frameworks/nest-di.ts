import { Node, SyntaxKind } from "ts-morph";
import type { Declarations } from "./declarations.js";
import type { NestModule } from "./nest-modules.js";
import type { StringValues } from "./strings.js";
import { unwrap, type TsFiles } from "./ts-files.js";

/** A class or function a module wires, written at `at` inside the module's decorator. */
export interface Wired {
  module: NestModule;
  at: Node; // the name as written
  /** A token that may be a constant (`provide: USERS`): linked when it is a class, not counted when not. */
  quiet?: boolean;
}

/** What `{ provide: TOKEN, ... }` gives for a token: where the value comes from. */
export interface Provided {
  token: string;
  module: NestModule;
  /** The `useClass` / `useExisting` / `useFactory` name, or null when the value is written in the module. */
  by: Node | null;
}

/** The name a provider entry stands for: `X`, `forwardRef(() => X)`. */
function nameIn(node: Node): Node | null {
  const e = unwrap(node);
  if (Node.isIdentifier(e)) return e;
  if (Node.isCallExpression(e) && e.getExpression().getText() === "forwardRef") {
    const fn = e.getArguments()[0];
    if (fn && Node.isArrowFunction(fn)) {
      const body = unwrap(fn.getBody());
      if (Node.isIdentifier(body)) return body;
    }
  }
  return null;
}

/**
 * How a token is written, the same on both sides: a string (`'CONFIG'`, also from a constant),
 * else the name of the constant or class (`CONFIG = Symbol()`, `abstract class Repo`).
 */
export function tokenKey(node: Node, strings: StringValues): string | null {
  const e = unwrap(node);
  const text = strings.strings(e);
  if (text?.length === 1) return JSON.stringify(text[0]);
  if (Node.isIdentifier(e) || Node.isPropertyAccessExpression(e)) return "#" + e.getText();
  return null;
}

/** Everything modules name in their lists, and the tokens they provide. */
export function readWiring(modules: NestModule[], strings: StringValues): { wired: Wired[]; provided: Provided[] } {
  const wired: Wired[] = [];
  const provided: Provided[] = [];
  for (const module of modules) {
    for (const { node: entry } of module.entries) {
      const name = nameIn(entry);
      // A provider kept in a constant: `providers: [usersProvider]`, `usersProvider = { provide, useFactory }`
      const defs = name && Node.isIdentifier(name) ? strings.definitions(name).map(unwrap) : [];
      const node = defs.length === 1 && Node.isObjectLiteralExpression(defs[0]) ? defs[0] : entry;
      if (name && node === entry) {
        wired.push({ module, at: name });
        continue;
      }
      if (!Node.isObjectLiteralExpression(node)) continue;
      // { provide: TOKEN, useClass: X } / useExisting / useFactory / useValue
      const prop = (key: string) => {
        const p = node.getProperty(key);
        return p && Node.isPropertyAssignment(p) ? unwrap(p.getInitializerOrThrow()) : undefined;
      };
      const token = prop("provide");
      const key = token && tokenKey(token, strings);
      if (!token || !key) continue;
      // A class as its own token (`provide: UsersRepo, useClass: PrismaUsersRepo`); a constant token is no symbol.
      if (Node.isIdentifier(token) && key === "#" + token.getText()) wired.push({ module, at: token, quiet: true });
      const by = ["useClass", "useExisting", "useFactory"].map(prop).map((v) => (v ? nameIn(v) : null)).find((v) => v) ?? null;
      if (by) wired.push({ module, at: by });
      provided.push({ token: key, module, by });
    }
  }
  return { wired, provided };
}

/** `@Inject('TOKEN')` on a constructor parameter or a property: where it is written, and the token. */
export function readInjections(files: TsFiles, strings: StringValues): { at: Node; token: string }[] {
  const out: { at: Node; token: string }[] = [];
  for (const path of files.matching(/@Inject\s*\(/)) {
    for (const deco of files.file(path)?.getDescendantsOfKind(SyntaxKind.Decorator) ?? []) {
      const arg = deco.getArguments()[0];
      if (deco.getName() !== "Inject" || !arg) continue;
      const token = tokenKey(arg, strings);
      if (token) out.push({ at: deco, token });
    }
  }
  return out;
}

/** Where a provided token's value is defined: its class or factory, else the module that writes it. */
export function providerOf(p: Provided, names: Declarations, files: TsFiles): string | null {
  if (p.by) return names.resolve(p.by);
  return files.idOf.get(p.module.cls) ?? null;
}
