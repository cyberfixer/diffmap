/**
 * A reviewer's report that diffmap linked a usage wrongly ("wrong": this is not a call to it)
 * or missed one ("missing": this line calls it but is not listed).
 *
 * A report holds the *shape* of the case and nothing else: languages, what kind of symbol,
 * how many parameters, how the call is written, how the file imports it. No code, no names,
 * no paths. The page works the shape out; `readReport` keeps only the fields and values
 * listed here, so nothing else can be stored, whatever a browser sends. The admins copy the
 * reports from the dashboard to have the cases fixed.
 */

export type ReportKind = "wrong" | "missing";

const KINDS = ["wrong", "missing"] as const;
const CALLS = ["exact", "index", "name", "mixed", "unknown"] as const;
const SYMBOL_KINDS = [
  "function", "method", "constructor", "arrow", "property", "class", "interface", "type", "enum",
  "struct", "protocol", "extension", "module", "variable", "other",
] as const;
const STATUSES = ["added", "modified", "removed"] as const;
const PLACES = ["same-file", "same-folder", "other-folder"] as const;
const FORMS = [
  "bare", "member", "this", "this-field", "super", "optional-chain", "chained", "static", "new",
  "template", "value", "not-on-line", "other",
] as const;
const CALL_SHAPES = ["call", "optional-call", "generic-call", "multi-line", "not-called", "unknown"] as const;
const IMPORTS = [
  "same-file", "named-relative-direct", "named-relative-other", "named-alias", "named-package", "default",
  "namespace", "require", "from-import", "not-imported", "n/a", "unknown",
] as const;

export interface LinkReport {
  kind: ReportKind;
  /** How the page found its calls. */
  calls: (typeof CALLS)[number];
  target: {
    ext: string; // ".ts"
    kind: (typeof SYMBOL_KINDS)[number];
    status: (typeof STATUSES)[number];
    inType: boolean; // a member of a class, struct, object…
    exported: boolean;
    isStatic: boolean;
    isAsync: boolean;
    /** Parameters, when the signature could be read: how many, how many optional or with a default, a rest one. */
    params: { total: number; optional: number; rest: boolean } | null;
    /** How many usages diffmap listed for it. */
    usages: number;
  };
  site: {
    ext: string;
    place: (typeof PLACES)[number];
    /** How the name is written at the call: `save()`, `obj.save()`, `this.repo.save()`, `new Save()`… */
    form: (typeof FORMS)[number];
    shape: (typeof CALL_SHAPES)[number];
    /** Arguments at the call, when they are on that line. */
    args: number | null;
    imported: (typeof IMPORTS)[number];
    /** In a file this merge request changes (else only seen in the usages). */
    inDiff: boolean;
    /** For a wrong usage: how diffmap had tagged it. */
    tag: "call" | "type" | "implements" | "removed" | null;
  };
}

export interface StoredReport extends LinkReport {
  /** Identical reports are kept once, with how many times and when last. */
  count: number;
  first: number;
  last: number;
}

const oneOf = <T extends readonly string[]>(list: T, v: unknown): T[number] | null =>
  typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T[number]) : null;
const bool = (v: unknown): boolean => v === true;
const count = (v: unknown, max: number): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : null;
/** A file's extension, nothing more: ".ts", ".swift", ".html". */
const ext = (v: unknown): string | null => (typeof v === "string" && /^\.[a-z0-9+]{1,8}$/.test(v) ? v : null);

/** The report a browser sent, kept to the listed fields and values; null when it is not one. */
export function readReport(input: unknown): LinkReport | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const t = (o.target ?? {}) as Record<string, unknown>;
  const s = (o.site ?? {}) as Record<string, unknown>;
  const p = t.params && typeof t.params === "object" ? (t.params as Record<string, unknown>) : null;
  const kind = oneOf(KINDS, o.kind);
  const tExt = ext(t.ext);
  const sExt = ext(s.ext);
  const tKind = oneOf(SYMBOL_KINDS, t.kind) ?? "other";
  if (!kind || !tExt || !sExt) return null;
  const total = p ? count(p.total, 64) : null;
  const optional = p ? count(p.optional, 64) : null;
  const tags = ["call", "type", "implements", "removed"] as const;
  return {
    kind,
    calls: oneOf(CALLS, o.calls) ?? "unknown",
    target: {
      ext: tExt,
      kind: tKind,
      status: oneOf(STATUSES, t.status) ?? "modified",
      inType: bool(t.inType),
      exported: bool(t.exported),
      isStatic: bool(t.isStatic),
      isAsync: bool(t.isAsync),
      params: total !== null && optional !== null && optional <= total ? { total, optional, rest: bool(p!.rest) } : null,
      usages: count(t.usages, 100000) ?? 0,
    },
    site: {
      ext: sExt,
      place: oneOf(PLACES, s.place) ?? "other-folder",
      form: oneOf(FORMS, s.form) ?? "other",
      shape: oneOf(CALL_SHAPES, s.shape) ?? "unknown",
      args: count(s.args, 64),
      imported: oneOf(IMPORTS, s.imported) ?? "unknown",
      inDiff: bool(s.inDiff),
      tag: kind === "wrong" ? oneOf(tags, s.tag) ?? "call" : null,
    },
  };
}

/** Reports with the same shape are one case. */
export function reportKey(r: LinkReport): string {
  return JSON.stringify([r.kind, r.calls, r.target, r.site]);
}

const LANGS: Record<string, string> = {
  ".ts": "TypeScript", ".tsx": "TypeScript (TSX)", ".mts": "TypeScript", ".cts": "TypeScript", ".js": "JavaScript",
  ".jsx": "JavaScript (JSX)", ".mjs": "JavaScript", ".cjs": "JavaScript", ".html": "Angular template", ".py": "Python",
  ".java": "Java", ".kt": "Kotlin", ".kts": "Kotlin", ".swift": "Swift", ".m": "Objective-C", ".mm": "Objective-C++",
  ".go": "Go", ".rs": "Rust", ".rb": "Ruby", ".php": "PHP", ".cs": "C#", ".c": "C", ".h": "C/C++ header",
  ".cpp": "C++", ".cc": "C++", ".hpp": "C++ header", ".scala": "Scala", ".vue": "Vue",
};
const lang = (e: string) => `${LANGS[e] ?? e} (${e})`;

const FORM_TEXT: Record<string, string> = {
  bare: "a plain call `name(…)`",
  member: "a call on an object `obj.name(…)`",
  this: "a call on this/self `this.name(…)`",
  "this-field": "a call on a field `this.field.name(…)`",
  super: "a call on super `super.name(…)`",
  "optional-chain": "an optional call `obj?.name(…)`",
  chained: "a call on a call's result `a().name(…)`",
  static: "a call on a type `Type.name(…)`",
  new: "a constructor call `new Name(…)`",
  template: "a call in a template",
  value: "the name passed as a value (not called)",
  "not-on-line": "a line where the name is not written as such",
  other: "an unusual form",
};
const SHAPE_TEXT: Record<string, string> = {
  call: "", "optional-call": ", called as `name?.(…)`", "generic-call": ", with type arguments `name<T>(…)`",
  "multi-line": ", arguments over several lines", "not-called": ", not called", unknown: "",
};
const IMPORT_TEXT: Record<string, string> = {
  "same-file": "defined in the same file",
  "named-relative-direct": "named import from its own file by a relative path",
  "named-relative-other": "named import by a relative path to another module (a barrel/index or re-export?)",
  "named-alias": "named import through a path alias (tsconfig paths, `@app/…`)",
  "named-package": "named import from a package name (monorepo workspace?)",
  default: "default import",
  namespace: "namespace import `import * as x`",
  require: "require()",
  "from-import": "Python `from … import`",
  "not-imported": "no import of the name in that file (DI, global, injected or a member)",
  "n/a": "no import needed (member of this type)",
  unknown: "import unknown (the file is not in the merge request)",
};
const CALLS_TEXT: Record<string, string> = {
  exact: "calls found exactly (TypeScript compiler)", index: "calls found exactly (CI index)",
  name: "calls matched by name", mixed: "some files exact, some by name", unknown: "how calls were found: unknown",
};

/** One report in words, as a numbered case for whoever fixes it. No code. */
export function describeReport(r: StoredReport | LinkReport, n?: number): string {
  const t = r.target;
  const s = r.site;
  const head = r.kind === "wrong" ? "Wrong usage (listed, but not a real use of it)" : "Missing usage (a real use that is not listed)";
  const times = "count" in r && r.count > 1 ? ` ×${r.count}` : "";
  const params = t.params
    ? `${t.params.total} parameter${t.params.total === 1 ? "" : "s"}${t.params.optional ? `, ${t.params.optional} optional or with a default` : ""}${t.params.rest ? ", a rest parameter" : ""}`
    : "parameters not read";
  const traits = [t.inType ? "member of a type" : "top-level", t.exported && "exported", t.isStatic && "static", t.isAsync && "async"]
    .filter(Boolean).join(", ");
  const args = s.args === null ? "arguments not on that line" : `${s.args} argument${s.args === 1 ? "" : "s"}`;
  const place = { "same-file": "in the same file", "same-folder": "in the same folder", "other-folder": "in another folder" }[s.place];
  return [
    `${n !== undefined ? `${n}. ` : ""}${head}${times} — ${CALLS_TEXT[r.calls]}`,
    `   Symbol: ${t.kind} in ${lang(t.ext)}, ${t.status}, ${traits}; ${params}; diffmap listed ${t.usages} usage${t.usages === 1 ? "" : "s"}.`,
    `   Use: ${FORM_TEXT[s.form]}${SHAPE_TEXT[s.shape]} with ${args}, in ${lang(s.ext)}, ${place}${s.inDiff ? "" : " (outside the merge request's files)"}; ${IMPORT_TEXT[s.imported]}.` +
      (r.kind === "wrong" && s.tag && s.tag !== "call" ? ` diffmap tagged it as "${s.tag}".` : ""),
  ].join("\n");
}

/** All reports as one text to paste to whoever fixes diffmap's linking. */
export function reportsText(reports: StoredReport[], version: string): string {
  const total = reports.reduce((a, r) => a + r.count, 0);
  return [
    `diffmap ${version}: ${total} linking report${total === 1 ? "" : "s"} from reviewers, ${reports.length} distinct case${reports.length === 1 ? "" : "s"}.`,
    "No code, names or paths are included: only the shape of each case.",
    "",
    ...reports.map((r, i) => describeReport(r, i + 1)),
  ].join("\n");
}
