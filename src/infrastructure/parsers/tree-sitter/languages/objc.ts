/** Objective-C. Rules for this language only: changing them changes no other language. */
import type { Node } from "../node.js";
import type { CallRule, CallShape, HeaderFacts, LanguageSpec, Param } from "./spec.js";
import { PREPOSITIONS, blank, field, typeIdentifier } from "./shared.js";
import { declaratorName } from "./c.js";

/**
 * Methods are named the way Swift sees them, so that the two languages meet on one name:
 * `- saveItem:(Item *)item completion:(Block)done` is `saveItem(_:completion:)`,
 * `- initWithName:(NSString *)name` is `init(name:)`, `- flush` is `flush`.
 * Swift's further renaming (`saveItem:` imported as `save(_:)`, NS_SWIFT_NAME) is added as other
 * names (see swiftImportedName, objcHeader).
 */
function swiftStyle(pieces: string[], takesArguments: boolean): { name: string; labels: string[] } {
  const first = pieces[0] ?? "";
  if (!takesArguments) return { name: first, labels: [] };
  const init = /^init(?:With([A-Z]\w*))?$/.exec(first);
  const base = init ? "init" : first;
  const firstLabel = init?.[1] ? init[1][0].toLowerCase() + init[1].slice(1) : "_";
  return { name: base, labels: [firstLabel, ...pieces.slice(1)] };
}

const labelled = (name: string, labels: string[]): string => (labels.length ? `${name}(${labels.map((l) => `${l}:`).join("")})` : name);

/**
 * A selector written out (`presentThread:`, `initWithName:`, `sharedStore`) as the name an
 * Objective-C call of it is read under: `presentThread(_:)`, `init(name:)`, `sharedStore`.
 * Swift names what Objective-C sees of its own code this way (see swift.ts, `objcNames`).
 */
export function selectorName(selector: string): string {
  const pieces = selector.split(":");
  const takesArguments = pieces.length > 1;
  const { name, labels } = swiftStyle(takesArguments ? pieces.slice(0, -1) : pieces, takesArguments);
  return labelled(name, labels);
}

/** The parts of a method's selector, in order: `saveItem`, `completion`. */
const selectorPieces = (method: Node): string[] => method.namedChildren.filter((c) => c.type === "identifier").map((c) => c.text);
const methodParameters = (method: Node): Node[] => method.namedChildren.filter((c) => c.type === "method_parameter");

function methodName(method: Node): string | null {
  const pieces = selectorPieces(method);
  if (!pieces.length) return null;
  const { name, labels } = swiftStyle(pieces, methodParameters(method).length > 0);
  return labelled(name, labels);
}

function methodSignature(method: Node): Param[] {
  const parameters = methodParameters(method);
  const { labels } = swiftStyle(selectorPieces(method), parameters.length > 0);
  // A block parameter (`void (^)(BOOL)`) can be filled by a Swift trailing closure.
  return labels.map((label, i) => ({ label, optional: false, variadic: false, closure: (parameters[i]?.text ?? "").includes("^") }));
}

/** The words of a camel-case name: `anyDidInsertWithTransaction` -> any, Did, Insert, With, Transaction; `loadURL` -> load, URL. */
const camelWords = (s: string): string[] => s.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z0-9]+|_+/g) ?? [s];

/** The type an argument takes, by name: `(nullable DBWriteTransaction *)` -> "DBWriteTransaction"; null for `id`, `int`, a block. */
function parameterType(parameter: Node | undefined): string | null {
  const type = parameter?.namedChildren.find((c) => c.type === "method_type");
  if (!type || type.text.includes("^")) return null;
  return type.descendantsOfType("type_identifier")[0]?.text ?? null;
}

/** `words` without the words its end shares with the end of `type`'s name, keeping at least `keep`. */
function pruned(words: string[], type: string | null, keep: number): string[] {
  if (!type) return words;
  const out = [...words];
  const typeWords = camelWords(type);
  while (out.length > keep && typeWords.length && out[out.length - 1].toLowerCase() === typeWords[typeWords.length - 1].toLowerCase()) {
    out.pop();
    typeWords.pop();
  }
  // Only whole words of the type's name go, and a lone preposition stays (`anyDidInsert(with:)`).
  return out;
}

/**
 * The name Swift gives an Objective-C method when it imports it, where it is not the one diffmap reads
 * it under (see swiftStyle), following the importer's rules (omitNeedlessWords in lib/Basic/StringExtras.cpp
 * of the Swift compiler) for the common cases:
 * - the first piece is split at its last preposition, which starts the first label:
 *   `markAsViewedAtTimestamp:thread:` -> `markAsViewed(atTimestamp:thread:)`;
 * - words that repeat the end of the first argument's type are left out, of the label so made, else
 *   of the name: `anyDidInsertWithTransaction:(DBWriteTransaction *)` -> `anyDidInsert(with:)`,
 *   `saveItem:(Item *)` -> `save(_:)`.
 * `init...` (see swiftStyle) and methods without arguments keep their name. `NS_SWIFT_NAME` in a header
 * says the name outright (see objcHeader).
 */
export function swiftImportedName(pieces: string[], types: (string | null)[]): string | null {
  const first = pieces[0];
  if (!first || !types.length || /^init([A-Z]|$)/.test(first)) return null;
  const words = camelWords(first);
  let base = words;
  let label: string[] | null = null;
  for (let i = words.length - 2; i >= 1; i--) {
    if (PREPOSITIONS.has(words[i].toLowerCase()) && /^[A-Z]/.test(words[i])) {
      base = words.slice(0, i);
      label = words.slice(i);
      break;
    }
  }
  if (label) label = pruned(label, types[0], 1);
  else base = pruned(base, types[0], 1);
  const lowerFirst = (w: string[]) => (w.length ? w[0].toLowerCase() + w.slice(1).join("") : "_");
  const name = base.join("");
  const labels = [label ? lowerFirst(label) : "_", ...pieces.slice(1)];
  return labelled(name, labels);
}

/** The Swift name of a method as written (see swiftImportedName), when it is not the one diffmap reads it under. */
function methodSwiftNames(method: Node): string[] {
  const parameters = methodParameters(method);
  const imported = swiftImportedName(selectorPieces(method), parameters.map(parameterType));
  return imported && imported !== methodName(method) ? [imported] : [];
}

/** `@interface Store : NSObject <StoreDelegate>` -> NSObject, StoreDelegate. A category (`Store (Extras)`) has none. */
function parentsOf(n: Node): string[] {
  const head = n.text.slice(0, 400).split("\n")[0];
  const superclass = /^@interface\s+\w+\s*:\s*(\w+)/.exec(head)?.[1];
  const protocols = /<([^>]*)>/.exec(head)?.[1].split(",").map((p) => p.trim()).filter(Boolean) ?? [];
  return [...(superclass ? [superclass] : []), ...protocols];
}

/**
 * `[cache storeItem:item forKey:key]` is `storeItem(_:forKey:)` called on `cache`;
 * `[[Cache alloc] initWithSize:10]` and `[Cache new]` are `init` called on the type Cache.
 */
const message: CallRule = (n): CallShape | null => {
  const methods = n.childrenForFieldName("method");
  const receiver = n.childForFieldName("receiver");
  if (!methods.length || !receiver) return null;
  const takesArguments = n.children.some((c) => c.type === ":");
  let { name, labels } = swiftStyle(methods.map((m) => m.text), takesArguments);
  let on = receiver.text;
  if (receiver.type === "message_expression") {
    // [[Cache alloc] init...]: what is made is a Cache.
    const made = receiver.childForFieldName("receiver");
    const how = receiver.childrenForFieldName("method")[0]?.text;
    if (made && /^[A-Z]\w*$/.test(made.text) && how === "alloc") on = made.text;
  } else if (name === "new" && !takesArguments && /^[A-Z]\w*$/.test(on)) {
    name = "init";
    labels = [];
  }
  return { name, receiver: on, labels, at: methods[0] };
};

/** `@selector(didTap:)` names a method without calling it; its pieces are its labels, like a message's. */
const selector: CallRule = (n): CallShape | null => {
  const written = /\(\s*([A-Za-z_][\w:\s]*?)\s*\)/.exec(n.text)?.[1].replace(/\s+/g, "");
  if (!written) return null;
  const pieces = written.split(":");
  const takesArguments = pieces.length > 1;
  const { name, labels } = swiftStyle(takesArguments ? pieces.slice(0, -1) : pieces, takesArguments);
  return { name, receiver: "", labels, use: "ref" };
};

/** The text with every bracketed part blanked: `- (void)save:(Item *)item` -> `- save: item`. Nested brackets too. */
function withoutBrackets(text: string): string {
  let out = "";
  let depth = 0;
  for (const ch of text) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (!depth) out += ch;
  }
  return out;
}

/**
 * What an Objective-C header says: each class's or protocol's parents, and the Swift names its methods
 * are given (`NS_SWIFT_NAME(previewText(transaction:))`). Read from the text: the C grammar headers
 * are parsed with cannot read `@interface`. Comments are left out first.
 */
export function objcHeader(source: string): HeaderFacts | null {
  if (!/@(interface|protocol)\b/.test(source)) return null;
  const text = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (c) => c.replace(/[^\n]/g, " "));
  const facts: HeaderFacts = { parents: [], swiftNames: [] };
  const block = /^[ \t]*@(interface|protocol)[ \t]+(\w+)([^\n;]*)\n([\s\S]*?)^[ \t]*@end\b/gm;
  for (const m of text.matchAll(block)) {
    const [, kind, type, head, body] = m;
    const superclass = kind === "interface" ? /^\s*:\s*(\w+)/.exec(head)?.[1] : undefined;
    const protocols = /<([^>]*)>/.exec(head)?.[1].split(",").map((p) => p.trim()).filter((p) => /^\w+$/.test(p)) ?? [];
    const parents = [...(superclass ? [superclass] : []), ...protocols].filter((p) => p !== type);
    if (parents.length) facts.parents.push({ type, parents });
    for (const d of body.matchAll(/^[ \t]*[-+][ \t]*\([^;]*?;/gm)) {
      const swiftName = /\bNS_SWIFT_NAME\s*\(\s*([\w.]+\s*\([\w:\s]*\)|[\w.]+)\s*\)/.exec(d[0])?.[1].replace(/\s+/g, "");
      if (!swiftName) continue;
      const plain = withoutBrackets(d[0].replace(/\b(NS_\w+|API_\w+|__attribute__)\b/g, ""));
      const pieces = [...plain.matchAll(/(\w+)\s*:/g)].map((p) => p[1]);
      const selector = pieces.length ? pieces.map((p) => `${p}:`).join("") : /[-+]\s*(\w+)/.exec(plain)?.[1];
      if (selector) facts.swiftNames.push({ type, name: selectorName(selector), swiftName: swiftName.split(".").pop()! });
    }
  }
  return facts.parents.length || facts.swiftNames.length ? facts : null;
}

/**
 * Apple's macros, which the grammar reads as names: `NS_ASSUME_NONNULL_BEGIN` (no `;`) is glued to
 * the declaration after it, and that declaration (often the class extension, or the first function)
 * is lost. `NS_DESIGNATED_INITIALIZER`, `NS_SWIFT_NAME(x)`, `API_AVAILABLE(ios(13))` after a method
 * do the same to it, and so does `@weakify(self)`. Blanked for the parser; the ones that make a type
 * (`NS_ENUM`, `NS_OPTIONS`) stay.
 */
const OBJC_MACRO =
  /\b(?:NS_(?:ASSUME_NONNULL_(?:BEGIN|END)|HEADER_AUDIT_(?:BEGIN|END)|DESIGNATED_INITIALIZER|UNAVAILABLE|REQUIRES_SUPER|REQUIRES_NIL_TERMINATION|REFINED_FOR_SWIFT|NOESCAPE|RETURNS_(?:NOT_)?RETAINED|SWIFT_\w+|FORMAT_FUNCTION|EXTENSION_UNAVAILABLE\w*|AVAILABLE\w*|DEPRECATED\w*|TYPED_\w*ENUM)|API_(?:AVAILABLE|UNAVAILABLE|DEPRECATED\w*)|UI_APPEARANCE_SELECTOR|CF_RETURNS_(?:NOT_)?RETAINED|__attribute__)\b(?:[ \t]*\((?:[^()\n]|\((?:[^()\n]|\([^()\n]*\))*\))*\))?|@(?:weakify|strongify)\([^()\n]*\);?/g;

/** `typedef NS_ENUM(NSInteger, Mode) {`, which the grammar cannot read: read as `enum Mode {`. */
const OBJC_ENUM = /\btypedef[ \t]+NS_(?:ENUM|OPTIONS|CLOSED_ENUM|ERROR_ENUM)[ \t]*\([^,()\n]+,[ \t]*(\w+)[ \t]*\)/g;

const objcPrepare = (source: string): string =>
  source.replace(OBJC_MACRO, blank).replace(OBJC_ENUM, (m, name: string) => `enum ${name}`.padEnd(m.length));

export const objc: LanguageSpec = {
  id: "objc",
  extensions: [".m", ".mm"],
  // Objective-C and Swift call each other (bridging headers, @objc).
  family: "apple",
  variableTypes: ["typeFirst", "objcParameter", "constructed"],
  // Like Swift, the files of one target see each other without naming each other.
  moduleScope: true,
  // Swift code that Objective-C sees under another name (`@objc(presentThread:)`) is called by that name.
  callsByObjcName: true,
  header: objcHeader,
  prepare: objcPrepare,
  defs: {
    // A category (`@implementation UIButton (Extras)`) adds to a class, often UIKit's, like a Swift
    // extension: it names what is in it (`UIButton.ows_inset`) and is no class of its own.
    class_implementation: { kind: "class", containerOnly: (n) => !!n.childForFieldName("category") },
    // In a .m file: the class extension `@interface Store () <StoreDelegate>`. It names what is in it.
    class_interface: { kind: "class", containerOnly: true, supers: parentsOf },
    protocol_declaration: { kind: "interface" },
    method_definition: { kind: "method", name: methodName, signature: methodSignature, isStatic: (n) => n.text.startsWith("+"), swiftNames: methodSwiftNames },
    // A protocol's requirement, so that implementations link to it.
    method_declaration: { kind: "method", name: methodName, signature: methodSignature, when: (n) => n.parent?.type === "protocol_declaration", swiftNames: methodSwiftNames },
    function_definition: { kind: "function", name: declaratorName },
  },
  typeName: typeIdentifier,
  calls: { message_expression: message, selector_expression: selector, call_expression: field("function") },
  // The grammar reads these as names or types: `self`, `YES`, `instancetype`, `@end`, `void`.
  keywords: new Set([
    "self", "super", "nil", "Nil", "NULL", "YES", "NO", "id", "instancetype",
    "void", "char", "short", "int", "long", "float", "double", "signed", "unsigned", "bool",
    "@implementation", "@interface", "@protocol", "@end", "@property", "@synthesize", "@dynamic", "@class",
    "@selector", "@encode", "@optional", "@required", "@public", "@private", "@protected", "@package",
    "@try", "@catch", "@finally", "@throw", "@synchronized", "@autoreleasepool",
  ]),
};
