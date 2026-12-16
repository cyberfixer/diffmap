import { createHash } from "node:crypto";
import { extname } from "node:path";
import type { SyntaxHighlighterPort, HighlightToken } from "../../application/ports/syntax-highlighter.port.js";
import type { AnalysisResult } from "../../domain/analysis-result.js";
import type { FileView } from "../../domain/file-view.js";
import type { CallSite, GraphNode } from "../../domain/graph.js";
import type { DiffLine } from "../../domain/symbol.js";
import { intralineMarks, type CharRange } from "../../application/intraline.js";
import { STYLE } from "./html-style.js";
import { CLIENT_SCRIPT } from "./html-client.js";
import { FAVICON_INLINE, FAVICON_LINK, STYLE_BUTTON, THEME_BOOT, THEME_BUTTON } from "./theme.js";
import { MR_CLIENT_SCRIPT } from "./html-client-mr.js";
import { TOUR_BUTTON, TOUR_SCRIPT, TOUR_STYLE } from "./html-tour.js";
import { BADGE_SCRIPT, BADGE_STYLE, avatarHtml, labelPill, pipelineBadge } from "./badges.js";
import { EMOJI, markdownHtml, type MarkdownLinks } from "./markdown.js";
import type {
  ActivityEvent,
  Approvals,
  Label,
  MergeRequestInfo,
  Person,
  UserRef,
  ReviewDiscussion,
  StackEntry,
  ViewedMarks,
  DraftNote,
} from "../../application/ports/merge-request.port.js";
import type { PreparingStatus } from "../../application/use-cases/review-merge-request.js";

/** Extra data when the page shows a merge request from the service. */
export interface MrPage {
  hostName?: string; // default "GitLab"
  refPrefix?: string; // default "!"
  /** The project's list of merge requests on diffmap, linked from the header. */
  projectUrl?: string;
  /** View mode: show comments and approvals, but no way to add or change them. */
  readOnly?: boolean;
  mr: MergeRequestInfo;
  discussions: ReviewDiscussion[];
  approvals: Approvals;
  user: Person;
  apiBase: string; // e.g. "/api/team/api/-/merge_requests/42"
  viewed: ViewedMarks; // what this user marked as viewed, and which version of it
  /** Whether CI's exact index was used: found, still building, not set up. */
  indexState?: "found" | "pending" | "none" | "unsupported";
  /** The merge request's labels with their colours (names alone are in `mr.labels`). */
  labels?: Label[];
  /** Everyone taking part: author, commenters, assignees, reviewers. */
  participants?: UserRef[];
  /**
   * The changes aren't analysed yet: the page shows the Overview, the Changes tab shows
   * the progress (polled from `statusUrl`), and the page loads the changes once ready.
   */
  pending?: { statusUrl: string; status: PreparingStatus };
  /** The stack it is part of, bottom first, when known as the page is made (else the page asks for it). */
  stack?: StackEntry[] | null;
  /** The signed-in user's pending comments (their review so far); null when the host can't keep them. */
  drafts?: DraftNote[] | null;
  /** Files can be attached to comments, up to this many bytes; absent: they can't. */
  uploadMax?: number;
  /** What happened besides comments (commits, labels, approvals...), oldest first. */
  activity?: ActivityEvent[];
}

/**
 * A short fingerprint of a file's change: its added and removed lines, in
 * order. A "viewed" mark is saved with it, so the mark stops counting when a
 * later push changes the file again. Unchanged lines and line numbers are left
 * out, so a rebase that doesn't touch the change keeps the mark.
 */
export function changeVersion(view: FileView): string {
  const hash = createHash("sha256").update(view.status);
  for (const l of view.lines) {
    if (l.type === "add" || l.type === "del") hash.update(`\n${l.type === "add" ? "+" : "-"}${l.text}`);
  }
  return hash.digest("hex").slice(0, 16);
}

export interface RenderOptions {
  mr?: MrPage;
  /** Files longer than this start collapsed (default 500). */
  maxLines?: number;
  /** The same for HTML files, which are often long and generated (default 300). */
  maxHtmlLines?: number;
}

const DEFAULT_MAX_LINES = 500;
const DEFAULT_MAX_HTML_LINES = 300;

/** Whether a file starts collapsed because it is long. */
export function isLargeFile(view: FileView, options: RenderOptions = {}): boolean {
  const lines = view.lines.filter((l) => l.type !== "del").length || view.lines.length;
  const html = /\.html?$/i.test(view.path);
  return lines > (html ? options.maxHtmlLines ?? DEFAULT_MAX_HTML_LINES : options.maxLines ?? DEFAULT_MAX_LINES);
}

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const expandTabs = (s: string): string => s.replace(/\t/g, "  ");

/** JSON that is safe to place inside a <script> element. */
const scriptJson = (v: unknown): string =>
  JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/** Unchanged lines within this distance of a change stay visible when a card is folded. */
const NEAR = 3;

const KIND_LABEL: Record<string, string> = {
  function: "function",
  method: "method",
  class: "class",
  arrow: "arrow function",
  interface: "interface",
  type: "type",
  struct: "struct",
  enum: "enum",
  trait: "trait",
  module: "module",
  template: "template",
  "top-level": "top-level code",
};

/** A folder in the sidebar tree: sub-folders and the indexes of its files. */
interface Folder {
  name: string; // "" for the root; "a/b/c" when single-child folders are joined
  folders: Folder[];
  files: number[];
}

/** Files grouped by folder; a folder with only one sub-folder and no files is joined with it (src/main/java). */
export function folderTree(paths: string[]): Folder {
  const root: Folder = { name: "", folders: [], files: [] };
  paths.forEach((path, i) => {
    let at = root;
    const parts = path.split("/");
    for (const part of parts.slice(0, -1)) {
      let next = at.folders.find((f) => f.name === part);
      if (!next) at.folders.push((next = { name: part, folders: [], files: [] }));
      at = next;
    }
    at.files.push(i);
  });
  const join = (f: Folder): Folder => {
    let cur = { ...f, folders: f.folders.map(join) };
    while (cur.name && cur.files.length === 0 && cur.folders.length === 1) {
      const only = cur.folders[0];
      cur = { name: `${cur.name}/${only.name}`, folders: only.folders, files: only.files };
    }
    return cur;
  };
  const out = join(root);
  // The root with a single folder and no files: start the tree at that folder.
  return out.files.length === 0 && out.folders.length === 1 ? { name: "", folders: out.folders, files: [] } : out;
}

/** File indexes in the order the tree shows them. */
function treeOrder(f: Folder): number[] {
  return [...f.folders.flatMap(treeOrder), ...f.files];
}

function renderTree(f: Folder, fileRow: (i: number) => string): string {
  const kids = f.folders.map((d) => renderTree(d, fileRow)).join("") + f.files.map(fileRow).join("");
  if (!f.name) return kids;
  return `<div class="tf"><button class="tf-dir mono" type="button" aria-expanded="true" title="${esc(f.name)}"><span class="chev" aria-hidden="true"></span><span class="dn">${esc(f.name)}/</span></button><div class="tf-kids">${kids}</div></div>`;
}

function splitPath(file: string): { dir: string; base: string } {
  const slash = file.lastIndexOf("/");
  return { dir: slash >= 0 ? file.slice(0, slash + 1) : "", base: file.slice(slash + 1) };
}

const COPY_ICON = `<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M0 6.75C0 5.78.78 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .14.11.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25Zm5-5C5 .78 5.78 0 6.75 0h7.5C15.22 0 16 .78 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .14.11.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"/></svg>`;

const copyButton = (file: string): string =>
  `<button class="cbtn copy" type="button" data-path="${esc(file)}" title="Copy path" aria-label="Copy path ${esc(file)}">${COPY_ICON}<span class="copy-label">Copy</span></button>`;

// ── right-to-left text (Arabic, Hebrew, …) ──
const RTL_CHAR = "\\u0590-\\u08FF\\uFB1D-\\uFDFF\\uFE70-\\uFEFC";
const HAS_RTL = new RegExp(`[${RTL_CHAR}]`);
/** A run of right-to-left words: letters, with only spaces and digits between them. */
const RTL_RUN = new RegExp(`[${RTL_CHAR}](?:[\\s\\d]*[${RTL_CHAR}])*`, "g");
/** The first letter that has a direction; right-to-left when it is Arabic or Hebrew. */
const FIRST_STRONG = new RegExp(`[A-Za-z\\u00C0-\\u024F\\u0370-\\u03FF\\u0400-\\u04FF${RTL_CHAR}]`);

/**
 * Escaped text for a line that reads left to right, like code. Each right-to-left
 * run is isolated (<bdi>), so it reads correctly and the browser does not move the
 * quotes, numbers and operators around it to the other side.
 */
const bidiHtml = (text: string): string => {
  const html = esc(text);
  return HAS_RTL.test(text) ? html.replace(RTL_RUN, "<bdi>$&</bdi>") : html;
};

/** Whether a line of plain text (not code) should be laid out right to left: its first letter is. */
export const startsRtl = (text: string): boolean => {
  if (!HAS_RTL.test(text)) return false;
  const first = text.match(FIRST_STRONG);
  return !!first && HAS_RTL.test(first[0]);
};

const pathHtml = (file: string): string => {
  const { dir, base } = splitPath(file);
  // Right-to-left folder names keep their order: a left-to-right mark after each slash.
  const dirHtml = HAS_RTL.test(dir) ? esc(dir).replace(/\//g, "/&lrm;") : esc(dir);
  return `<span class="fpath" title="${esc(file)}"><span class="fdir">${dirHtml}</span><span class="fname">${bidiHtml(base)}</span></span>`;
};

/** The project of a monorepo a file belongs to, as a small label (nothing when the repo has no projects). */
const projectHtml = (project: string | undefined): string =>
  project ? `<span class="proj" title="In ${esc(project)}, a project of this monorepo">${esc(project)}</span>` : "";

/**
 * A stretch of a line's text as HTML. `marks` are the characters (counted from the
 * start of the line; this stretch starts at `at`) that an edit changed: they get
 * a stronger shade of the line's green or red.
 */
const piecesHtml = (text: string, at: number, marks: CharRange[] | undefined, html: (s: string) => string): string => {
  if (!marks?.length) return html(expandTabs(text));
  let out = "";
  let pos = 0;
  for (const [from, to] of marks) {
    const a = Math.max(from - at, pos);
    const b = Math.min(to - at, text.length);
    if (a >= b) continue;
    out += `${html(expandTabs(text.slice(pos, a)))}<span class="chg">${html(expandTabs(text.slice(a, b)))}</span>`;
    pos = b;
  }
  return out + html(expandTabs(text.slice(pos)));
};

/** Whether a word is a name the repo defines (see AnalysisResult.names). */
type Own = (word: string) => boolean;
const NOTHING_OWN: Own = () => false;

/** Inside comments and strings: web addresses, and in documentation the keywords of its markup (`- Parameter`, `@param`). */
const WEB_ADDRESS = /\bhttps?:\/\/[^\s"'<>()]+[^\s"'<>().,;:!?]/g;
const DOC_KEYWORD = /(?<=^\s*(?:\/\/\/|\/?\*+)?\s*)(?:- (?:Parameters?|Returns|Throws|Note|Warning|Important|Precondition|Postcondition|Complexity|SeeAlso|Since|Author|Version)\b|@(?:param|return|returns|throws|see|note|warning)\b)/g;

/** A token's text, with the addresses and documentation keywords in it marked (`at`: where it starts in the line). */
const insideHtml = (t: HighlightToken, at: number, marks: CharRange[] | undefined): string => {
  const parts: { from: number; to: number; cls: string }[] = [];
  if (t.kind === "comment" || t.kind === "string") for (const m of t.text.matchAll(WEB_ADDRESS)) parts.push({ from: m.index, to: m.index + m[0].length, cls: "tk-url" });
  if (t.detail === "doc") for (const m of t.text.matchAll(DOC_KEYWORD)) parts.push({ from: m.index, to: m.index + m[0].length, cls: "tk-doc-keyword" });
  if (!parts.length) return piecesHtml(t.text, at, marks, bidiHtml);
  parts.sort((a, b) => a.from - b.from);
  let out = "";
  let pos = 0;
  for (const part of parts) {
    if (part.from < pos) continue;
    out += piecesHtml(t.text.slice(pos, part.from), at + pos, marks, bidiHtml);
    out += `<span class="${part.cls}">${piecesHtml(t.text.slice(part.from, part.to), at + part.from, marks, bidiHtml)}</span>`;
    pos = part.to;
  }
  return out + piecesHtml(t.text.slice(pos), at + pos, marks, bidiHtml);
};

/**
 * The classes of a token: its kind (`tk-function`) for every colour scheme, its detail
 * (`tk-definition`) and "own" for a name the repo defines, which only the Xcode colours use.
 */
const tokenClass = (t: HighlightToken, own: Own): string => {
  const cls = [t.kind === "plain" ? "" : `tk-${t.kind}`, t.detail ? `tk-${t.detail}` : ""];
  if ((t.kind === "type" || t.kind === "function") && t.detail !== "definition" && t.detail !== "type-definition" && own(t.text)) cls.push("own");
  return cls.filter(Boolean).join(" ");
};

const tokensHtml = (text: string, tokens?: HighlightToken[], marks?: CharRange[], own: Own = NOTHING_OWN): string => {
  // Marks count characters of the line; they only fit the tokens when those spell the same line.
  if (!tokens || (marks?.length && tokens.reduce((n, t) => n + t.text.length, 0) !== text.length)) {
    return piecesHtml(text, 0, marks, bidiHtml);
  }
  let at = 0;
  return tokens
    .map((t) => {
      const html = insideHtml(t, at, marks);
      at += t.text.length;
      const cls = tokenClass(t, own);
      return cls ? `<span class="${cls}">${html}</span>` : html;
    })
    .join("");
};

/**
 * The text cell of a code row. In a file that is plain text (no highlighter: Markdown,
 * translations, …) a line that starts with Arabic or Hebrew is laid out right to left
 * as a whole. Code always stays left to right, with its right-to-left runs isolated.
 */
const textCell = (text: string, tokens?: HighlightToken[], prose = false, marks?: CharRange[], own?: Own): string =>
  prose && startsRtl(text)
    ? `<span class="tx" dir="rtl">${piecesHtml(text, 0, marks, esc)}</span>`
    : `<span class="tx">${tokensHtml(text, tokens, marks, own)}</span>`;

/**
 * Colour a file view. Added lines come from the new file and removed lines from
 * the old one, so each version is tokenized as its own whole document (this keeps
 * multi-line comments and template strings right); unchanged lines are in both.
 */
function highlightView(view: FileView, hl: SyntaxHighlighterPort): HighlightToken[][] | null {
  const headAt: number[] = [];
  const baseAt: number[] = [];
  view.lines.forEach((l, i) => {
    if (l.type !== "del") headAt.push(i);
    if (l.type !== "add") baseAt.push(i);
  });
  const head = hl.highlight(view.path, headAt.map((i) => view.lines[i].text));
  const base = hl.highlight(view.path, baseAt.map((i) => view.lines[i].text));
  if (!head || !base) return null;

  const out: HighlightToken[][] = new Array(view.lines.length);
  headAt.forEach((i, k) => (out[i] = head[k]));
  baseAt.forEach((i, k) => {
    if (view.lines[i].type === "del") out[i] = base[k];
  });
  return out;
}

/** A symbol's name as its code writes it: no owner, no Swift argument labels. `Svc.load(_:cache:)` -> `load`. */
const writtenName = (name: string): string => (name.split(".").pop() ?? name).replace(/\((?:[^\s():]+:)+\)$/, "");

/** A row's line number on the side a symbol is on: the old file for a removed symbol, else the new one. */
const sideLine = (l: DiffLine, n: GraphNode): number | null =>
  n.status === "removed" ? (l.type === "del" ? l.oldLine : null) : l.type !== "del" ? l.newLine : null;

/**
 * The row of a file view where a symbol is defined (a removed symbol, on a removed line):
 * the line that writes its name, not the first line of the definition, which may be an
 * attribute or annotation on a line of its own (`@objc`, `@Override`, a decorator).
 * The parser says where the name is (`nameAt`); without it, the name is looked for in the text.
 */
function rowFor(lines: DiffLine[], n: GraphNode): number {
  const lineOf = (l: DiffLine) => sideLine(l, n);
  if (n.nameAt) {
    const at = lines.findIndex((l) => lineOf(l) === n.nameAt!.line);
    if (at >= 0) return at;
  }
  const start = lines.findIndex((l) => lineOf(l) === n.line);
  if (start < 0) return 0;
  const name = writtenName(n.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!name) return start;
  const last = Math.min(n.endLine ?? n.line, n.line + 12);
  // As a whole word first; then as the start of one (Objective-C's `initWithName:` is `init`).
  for (const pattern of [new RegExp(`(^|[^\\w$])${name}($|[^\\w$])`), new RegExp(`(^|[^\\w$])${name}`)]) {
    for (let i = start; i < lines.length; i++) {
      const line = lineOf(lines[i]);
      if (line === null) continue;
      if (line > last) break;
      if (pattern.test(lines[i].text)) return i;
    }
  }
  return start;
}

/** One place a changed symbol is used, as the browser needs it. */
interface Ref {
  file: string;
  line: number;
  text: string;
  el: string; // id of the code row in the map
  out: boolean; // the caller's file is outside the diff
  bad: boolean; // a call to code this diff removed
  impl: boolean; // the caller implements this symbol (interface method -> class method)
  type?: boolean; // the caller writes this type (it does not call it)
  via?: string; // how a framework links them, not a call: "http", "message", "module"... (GraphEdge.via)
  project?: string; // the monorepo project of the caller's file
}

interface SymInfo {
  id: string;
  name: string;
  kind: string;
  status: string;
  file: string;
  /** The monorepo project of its file, when the repo has projects. */
  project?: string;
  line: number;
  /** Where its name starts on the definition's row, in the text as shown (tabs as two spaces), when the parser said. */
  col?: number;
  /** Other words a usage may write for it: Objective-C's names for Swift code (`presentThread`). */
  written?: string[];
  end: number; // last line of the definition (in the old file for a removed symbol)
  before: string[];
  after: string[];
  refs: Ref[];
}

/** Render an AnalysisResult as one self-contained, interactive review page, laid out like a code editor. */
export function renderHtml(
  result: AnalysisResult,
  highlighters: SyntaxHighlighterPort[] = [],
  options: RenderOptions = {}
): string {
  const mrPage = options.mr;
  const hlFor = (file: string) => highlighters.find((h) => h.supportedExtensions.includes(extname(file)));
  // Same order as the sidebar tree: folders first, then files, at every level.
  const sorted = [...(result.files ?? [])].sort((a, b) => a.path.localeCompare(b.path));
  const views = treeOrder(folderTree(sorted.map((v) => v.path))).map((i) => sorted[i]);
  const viewIdx = new Map(views.map((v, i) => [v.path, i]));
  const nodeById = new Map(result.nodes.map((n) => [n.id, n]));
  // Names the repo defines, which the Xcode colours tell from a library's.
  const ownNames = new Set(result.names ?? []);
  const own: Own = (word) => ownNames.has(word);

  // Changed symbols, in file then line order. Their index (k) is used everywhere.
  const changed = result.nodes
    .filter((n) => n.changed)
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.name.localeCompare(b.name));
  const kOf = new Map(changed.map((n, k) => [n.id, k]));
  const diffOf = new Map(result.symbols.map((s) => [s.id, s.diff]));
  const endOf = new Map(result.symbols.map((s) => [s.id, (s.status === "removed" ? s.baseRange : s.headRange)?.end]));

  // Callers outside the diff: unchanged symbols in files that have no file view.
  const outCallers: GraphNode[] = [];
  const ciOf = new Map<string, number>();

  // The row a symbol is shown at: where its name is written (see rowFor).
  const defRowOf = (n: GraphNode): DiffLine | undefined => {
    const view = views[viewIdx.get(n.file) ?? -1];
    return view ? view.lines[rowFor(view.lines, n)] : undefined;
  };
  const shownLine = (n: GraphNode): number => {
    const line = n.status === "removed" ? defRowOf(n)?.oldLine : defRowOf(n)?.newLine;
    // Not in the view (or not found): the line the symbol starts on.
    return line !== null && line !== undefined && line >= n.line ? line : n.line;
  };
  // Where on that row the name starts, so that the page underlines it there and not, say, in `@objc(save:)` before it.
  const nameColumn = (n: GraphNode): number | undefined => {
    const row = defRowOf(n);
    if (!n.nameAt || !row || sideLine(row, n) !== n.nameAt.line) return undefined;
    return expandTabs(row.text.slice(0, n.nameAt.column)).length;
  };

  const syms: SymInfo[] = changed.map((n) => {
    const diff = diffOf.get(n.id) ?? [];
    return {
      id: n.id,
      name: n.name,
      kind: KIND_LABEL[n.kind] ?? n.kind,
      status: n.status ?? "modified",
      file: n.file,
      ...(n.project ? { project: n.project } : {}),
      line: shownLine(n),
      ...(nameColumn(n) !== undefined ? { col: nameColumn(n) } : {}),
      ...(n.objcNames?.length ? { written: n.objcNames } : {}),
      end: Math.max(n.line, endOf.get(n.id) ?? n.endLine ?? n.line),
      before: diff.filter((l) => l.type === "del").map((l) => l.text),
      after: diff.filter((l) => l.type === "add").map((l) => l.text),
      refs: [],
    };
  });

  // Lines in changed files that must stay visible when folded (call sites, comments).
  const keepLines = new Map<string, Set<number>>();
  const keepOld = new Map<string, Set<number>>();
  for (const d of [...(mrPage?.discussions ?? []), ...(mrPage?.drafts ?? [])]) {
    const p = d.position;
    if (!p || ("outdated" in d && d.outdated)) continue; // an outdated comment's numbers are another version's lines
    if (p.newLine !== null) (keepLines.get(p.path) ?? keepLines.set(p.path, new Set()).get(p.path)!).add(p.newLine);
    else if (p.oldLine !== null) (keepOld.get(p.path) ?? keepOld.set(p.path, new Set()).get(p.path)!).add(p.oldLine);
  }

  for (const e of result.edges) {
    const k = kOf.get(e.to);
    const caller = nodeById.get(e.from);
    if (k === undefined || !caller) continue;
    // Without sites: the caller's line with its name.
    const named = caller.nameAt?.line ?? caller.line;
    const sites: CallSite[] = e.sites?.length
      ? e.sites
      : [{ line: named, text: caller.code?.[named - caller.line] ?? caller.code?.[0] ?? "" }];
    const inDiff = viewIdx.has(caller.file);
    if (!inDiff) {
      if (!ciOf.has(caller.id)) {
        ciOf.set(caller.id, outCallers.length);
        outCallers.push(caller);
      }
    }
    for (const s of sites) {
      if (inDiff) {
        (keepLines.get(caller.file) ?? keepLines.set(caller.file, new Set()).get(caller.file)!).add(s.line);
      }
      syms[k].refs.push({
        file: caller.file,
        line: s.line,
        text: s.text,
        el: inDiff ? `L${viewIdx.get(caller.file)}-${s.line}` : `U${ciOf.get(caller.id)}-${s.line}`,
        out: !inDiff,
        bad: e.kind === "calls-removed",
        impl: e.kind === "implements",
        ...(e.kind === "uses-type" ? { type: true } : {}),
        ...(e.via ? { via: e.via } : {}),
        ...(caller.project ? { project: caller.project } : {}),
      });
    }
  }
  for (const s of syms) s.refs.sort((a, b) => Number(a.out) - Number(b.out) || a.file.localeCompare(b.file) || a.line - b.line);

  // ── the editor: every changed file, one under the other ──
  let addedLines = 0;
  let removedLines = 0;
  const symsByFile = new Map<string, number[]>();
  changed.forEach((n, k) => symsByFile.set(n.file, [...(symsByFile.get(n.file) ?? []), k]));

  const fileStats = views.map((v) => ({
    add: v.lines.filter((l) => l.type === "add").length,
    del: v.lines.filter((l) => l.type === "del").length,
  }));

  const fileSections = views
    .map((view, fi) => {
      const hl = hlFor(view.path);
      const tokens = hl ? highlightView(view, hl) : null;
      // On an edited line, the letters that changed.
      const marks = intralineMarks(view.lines);
      const defsAt = new Map<number, number[]>();
      for (const k of symsByFile.get(view.path) ?? []) {
        const r = rowFor(view.lines, changed[k]);
        defsAt.set(r, [...(defsAt.get(r) ?? []), k]);
      }
      const keep = keepLines.get(view.path) ?? new Set<number>();
      const keepO = keepOld.get(view.path) ?? new Set<number>();

      const near = new Array<boolean>(view.lines.length).fill(false);
      view.lines.forEach((l, i) => {
        if (l.type === "ctx" && !keep.has(l.newLine ?? -1) && !keepO.has(l.oldLine ?? -1)) return;
        for (let j = Math.max(0, i - NEAR); j <= Math.min(view.lines.length - 1, i + NEAR); j++) near[j] = true;
      });

      const { add, del } = fileStats[fi];
      addedLines += add;
      removedLines += del;

      const rows: string[] = [];
      let folded = false;
      view.lines.forEach((l, i) => {
        if (!near[i] && (i === 0 || near[i - 1])) {
          let j = i;
          while (j < view.lines.length && !near[j]) j++;
          rows.push(`<div class="gap">⋯ ${j - i} unchanged line${j - i === 1 ? "" : "s"}</div>`);
          folded = true;
        }
        const defs = defsAt.get(i) ?? [];
        const cls = ["dl", l.type, near[i] ? "" : "far", defs.length ? "def" : ""].filter(Boolean).join(" ");
        const id = l.type !== "del" ? ` id="L${fi}-${l.newLine}"` : "";
        const def = defs.length
          ? ` data-sel="${defs[0]}" data-defs="${defs.join(" ")}" title="Select ${esc(defs.map((k) => changed[k].name).join(", "))}"`
          : "";
        const sign = l.type === "add" ? "+" : l.type === "del" ? "−" : "";
        rows.push(
          `<div class="${cls}"${id}${def}><span class="lo">${l.oldLine ?? ""}</span><span class="ln">${l.newLine ?? ""}</span><span class="sg">${sign}</span>${textCell(l.text, tokens?.[i], !hl, marks.get(i), own)}</div>`
        );
      });

      const expand = folded
        ? `<button class="cbtn expand" type="button" aria-pressed="false" title="Show the whole file">Whole file</button>`
        : "";
      // On the service: a comment on the file as a whole, next to its name.
      const fileComment = mrPage && !mrPage.readOnly
        ? `<button class="cbtn fcomment" type="button" title="Comment on this file as a whole">Comment</button>`
        : "";
      const large = isLargeFile(view, options);
      const total = view.lines.filter((l) => l.type !== "del").length || view.lines.length;
      const bigBar = large
        ? `<button class="bigbar" type="button">${total.toLocaleString("en-US")} lines · hidden because the file is large · <b>Show</b></button>`
        : "";
      return `<section class="fsec${large ? " big" : ""}" id="c${fi}" data-path="${esc(view.path)}"${view.oldPath ? ` data-old-path="${esc(view.oldPath)}"` : ""} data-rev="${changeVersion(view)}">
  <header class="fh"><button class="fold" type="button" aria-expanded="true" title="Collapse or open this file" aria-label="Collapse or open ${esc(view.path)}"><span class="chev" aria-hidden="true"></span></button>${pathHtml(view.path)}${projectHtml(view.project)}${copyButton(view.path)}${fileComment}${expand}<span class="cmeta"><span class="add">+${add}</span><span class="del">−${del}</span></span><label class="vf" title="Mark this file as viewed and collapse it"><input type="checkbox" class="fv"> Viewed</label></header>
  ${bigBar}<div class="code">${rows.join("")}</div>
  <footer class="fend"><span class="fend-line" aria-hidden="true"></span><span>End of ${esc(view.path.split("/").pop() ?? view.path)}</span><span class="fend-line" aria-hidden="true"></span></footer>
</section>`;
    })
    .join("\n");

  // ── callers outside the diff: each one's whole code, shown in the usages panel when picked ──
  const outFiles = new Set(outCallers.map((c) => c.file));
  const outBlocks = outCallers
    .map((c, ci) => {
      const hl = hlFor(c.file);
      const code = c.code ?? [];
      const tokens = hl && code.length ? hl.highlight(c.file, code) : null;
      const rows = code
        .map((text, i) => {
          const n = c.line + i;
          return `<div class="dl ctx" id="U${ci}-${n}"><span class="lo">${n}</span><span class="ln">${n}</span><span class="sg"></span>${textCell(text, tokens?.[i], !hl, undefined, own)}</div>`;
        })
        .join("");
      return `<div class="caller code" data-path="${esc(c.file)}"${c.project ? ` data-project="${esc(c.project)}"` : ""}>${rows || `<div class="deco" id="U${ci}-${c.line}">${esc(c.name)}</div>`}</div>`;
    })
    .join("\n");

  // ── sidebar: a folder tree, like an editor's file explorer ──
  const usesText = (n: number) => (n === 0 ? "no usages" : n === 1 ? "1 usage" : `${n} usages`);
  const fileRow = (fi: number): string => {
    const v = views[fi];
    const { base } = splitPath(v.path);
    const items = (symsByFile.get(v.path) ?? [])
      .map((k) => {
        const s = syms[k];
        return `<button class="sf-sym mono" type="button" data-sel="${k}" title="${esc(s.name)} · ${esc(s.kind)} · ${usesText(s.refs.length)}"><span class="glyph st-${s.status}" aria-hidden="true">${esc(s.kind.charAt(0))}</span><span class="nm st-${s.status}">${esc(s.name)}</span><span class="ct">${s.refs.length}</span></button>`;
      })
      .join("");
    const status = v.status === "added" ? "added" : v.status === "deleted" ? "deleted" : "modified";
    return `<div class="sf"><button class="sf-file mono fs-${status}" type="button" data-card="c${fi}" title="${esc(v.path)} · ${status}"><span class="p">${esc(base)}</span><span class="n"><span class="add">+${fileStats[fi].add}</span> <span class="del">−${fileStats[fi].del}</span></span><span class="vw" aria-hidden="true"></span></button>${items}</div>`;
  };
  const sidebar = renderTree(folderTree(views.map((v) => v.path)), fileRow);

  // ── header ──
  const short = (sha: string) => sha.slice(0, 7);
  const range = result.range;
  const commits = range ? ` · ${range.commits} commit${range.commits === 1 ? "" : "s"}` : "";
  const title = mrPage
    ? `${mrPage.refPrefix ?? "!"}${mrPage.mr.iid} · ${mrPage.mr.title}`
    : range?.title ?? (range ? `${range.headName} → ${range.baseName}` : "Code changes");
  const sub = mrPage
    ? `${mrPage.mr.author.name} · ${mrPage.mr.sourceBranch} → ${mrPage.mr.targetBranch}${commits}`
    : range
      ? `${range.headName} → ${range.baseName}${commits} · ${short(result.base)}..${short(result.head)}`
      : `${short(result.base)}..${short(result.head)}`;
  // Every line that still calls code this change removes; the pill opens the list of them.
  const broken = syms.reduce((a, s) => a + s.refs.filter((r) => r.bad).length, 0);
  const warnPill = broken
    ? `<button class="pill warn" id="brokenpill" type="button" title="List these calls">${broken === 1 ? "1 call still points" : `${broken} calls still point`} at removed code</button>`
    : "";

  const outUses = syms.reduce((a, s) => a + s.refs.filter((r) => r.out).length, 0);
  const outSummary = outFiles.size
    ? `<span>${outUses} usage${outUses === 1 ? "" : "s"} in ${outFiles.size} file${outFiles.size === 1 ? "" : "s"} outside the diff</span>`
    : "";

  const data = {
    key: `diffmap:viewed:${result.base}..${result.head}`,
    syms,
    // Reviewers can report wrong or missing usages (service only: it keeps them).
    report: !!mrPage,
    mr: mrPage
      ? {
          apiBase: mrPage.apiBase,
          webUrl: mrPage.mr.webUrl,
          iid: mrPage.mr.iid,
          projectPath: mrPage.mr.projectPath,
          headSha: mrPage.mr.diffRefs.headSha,
          baseSha: mrPage.mr.diffRefs.baseSha,
          targetBranch: mrPage.mr.targetBranch,
          sourceBranch: mrPage.mr.sourceBranch,
          milestone: mrPage.mr.milestone ?? null,
          subscribed: mrPage.mr.subscribed ?? false,
          refPrefix: mrPage.refPrefix ?? "!",
          user: mrPage.user,
          approvals: mrPage.approvals,
          discussions: mrPage.discussions,
          activity: mrPage.activity ?? [],
          viewed: mrPage.viewed,
          readOnly: !!mrPage.readOnly,
          indexState: mrPage.indexState ?? "none",
          hostName: mrPage.hostName ?? "GitLab",
          labels: mrPage.labels ?? [],
          assignees: mrPage.mr.assignees ?? [],
          reviewers: mrPage.mr.reviewers ?? [],
          participants: mrPage.participants ?? [],
          pipeline: mrPage.mr.pipeline ?? null,
          author: mrPage.mr.author,
          md: markdownLinks(mrPage),
          ...(mrPage.stack ? { stack: mrPage.stack } : {}),
          drafts: mrPage.readOnly ? null : mrPage.drafts ?? null,
          ...(mrPage.uploadMax && !mrPage.readOnly ? { uploadMax: mrPage.uploadMax } : {}),
          ...(mrPage.pending ? { pending: mrPage.pending } : {}),
        }
      : null,
  };

  const empty = views.length === 0;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>diffmap · ${esc(title)}</title>
${mrPage ? FAVICON_LINK : FAVICON_INLINE}
<script>${THEME_BOOT}</script>
${mrPage
    ? `<link rel="stylesheet" href="/fonts/fonts.css">`
    : `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&amp;family=JetBrains+Mono:ital,wght@0,400;0,500;0,600;1,400&amp;display=swap" media="print" onload="this.media='all'">`}
<style>${STYLE}${TOUR_STYLE}${mrPage ? BADGE_STYLE : ""}</style>
</head>
<body class="${mrPage ? "mr tab-ov" : ""}${mrPage && !mrPage.readOnly ? " mr-write" : ""}${mrPage?.pending ? " pending" : ""}">
${mrPage ? `<script>if (location.hash) document.body.classList.remove("tab-ov");</script>` : ""}
<header class="top">
  <div class="bar1">
  ${mrPage?.projectUrl ? `<a class="hbtn back" href="${esc(mrPage.projectUrl)}" title="Back to the merge requests of ${esc(mrPage.mr.projectPath)}"><svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"></path></svg>Merge requests</a>` : ""}
  <${mrPage?.projectUrl ? 'a href="/" title="All projects"' : "div"} class="brand"><svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="6" r="2.5"></circle><circle cx="19" cy="6" r="2.5"></circle><circle cx="12" cy="18" r="2.5"></circle><path d="M7.5 6h9M6.5 8.2l4.2 7.6M17.5 8.2l-4.2 7.6"></path></svg><span>diffmap</span></${mrPage?.projectUrl ? "a" : "div"}>
  <span class="sp"></span>
  ${empty ? "" : TOUR_BUTTON}
  ${STYLE_BUTTON}
  ${THEME_BUTTON}
  ${mrPage ? mrWho(mrPage) : ""}
  </div>
  <div class="bar2">
  <div class="title"><div class="t">${mrPage ? `<a id="mrtitle" href="${esc(mrPath(mrPage))}" title="${esc(`Overview · ${sub}`)}">${esc(`${mrPage.refPrefix ?? "!"}${mrPage.mr.iid}`)} · <bdi>${esc(mrPage.mr.title)}</bdi></a>` : `<bdi>${esc(title)}</bdi>`}</div><div class="s mono">${mrPage?.projectUrl ? `<a href="${esc(mrPage.projectUrl)}" title="All merge requests of ${esc(mrPage.mr.projectPath)}">${esc(mrPage.mr.projectPath)}</a> · ` : ""}${esc(sub)}</div>${mrPage ? mrMeta(mrPage) : ""}</div>
  <div class="acts">
    ${warnPill}
    ${mrPage ? mrActions(mrPage) : ""}
  </div>
  </div>
  ${mrPage ? `<nav class="mrtabs" role="tablist" aria-label="Merge request"><button class="mtab" id="tabov" type="button" role="tab" aria-selected="true" aria-controls="ov">Overview</button><button class="mtab" id="tabch" type="button" role="tab" aria-selected="false" aria-controls="work">Changes${mrPage.pending ? `<em class="wait" id="tabchn" title="Getting the changes ready"><span class="spin" aria-label="Getting the changes ready"></span></em>` : `<em>${views.length}</em>`}</button></nav>` : ""}
</header>
<div class="panes">
${mrPage ? overviewHtml(mrPage, { files: views.length, add: addedLines, del: removedLines, symbols: changed.length }) : ""}
${mrPage?.pending ? prepHtml(mrPage.pending.status) : ""}
<div class="work" id="work">
  <aside class="side">
    <div class="rz l" id="rzl" title="Drag to resize · double-click to reset" aria-hidden="true"></div>
    <div class="side-head"><span class="cap">Changes · ${views.length} file${views.length === 1 ? "" : "s"}</span><input id="filter" type="search" placeholder="Filter files and symbols" aria-label="Filter files and symbols"></div>
    <nav class="side-list mono" aria-label="Changed files">${sidebar}</nav>
  </aside>
  <main class="main" id="main">
    <div class="dbar">
      <span>${views.length} changed file${views.length === 1 ? "" : "s"} with</span>
      <span class="mono"><span class="add">+${addedLines}</span> <span class="del">−${removedLines}</span></span>
      <span>· ${changed.length} symbol${changed.length === 1 ? "" : "s"}</span>
      ${outSummary}
      ${exactNote(result, mrPage?.indexState)}
      ${mrPage && !empty ? `<button class="cbtn blbtn" id="blame" type="button" aria-pressed="false" title="Show who last changed each line, and in which commit (B)">Blame</button>` : ""}
      <span class="vprog"><span><b id="vcount">0</b> of ${views.length} file${views.length === 1 ? "" : "s"} viewed</span><span class="bar"><span id="vbar"></span></span></span>
    </div>
    <div class="ed" id="ed">
      ${empty ? `<p class="empty">No changed files in this range.</p>` : ""}
      ${fileSections}
    </div>
    <section class="dock" id="dock" aria-label="Usages">
      <div class="rz b" id="rzb" title="Drag to resize · double-click to reset" aria-hidden="true"></div>
      <div class="dtabs">
        <button class="dtab" id="tabu" type="button" aria-selected="true">Usages<em id="ucount">0</em></button>
        ${mrPage ? `<button class="dtab" id="tabc" type="button" aria-selected="false">Comments<em id="ccount">${mrPage.discussions.length}</em></button>` : ""}
        <button class="dtab" id="tabs" type="button" aria-selected="false" title="Search the text of the files in this diff (/)">Search</button>
        ${broken ? `<button class="dtab warn" id="tabb" type="button" aria-selected="false" title="Calls that still point at code this change removes">Removed code<em>${broken}</em></button>` : ""}
        <div class="what" id="what"></div>
        <button class="mini" id="back" type="button" disabled title="Back to where you were (←)">← Back</button>
        <button class="mini" id="fwd" type="button" disabled title="Forward again (→)">Forward →</button>
        <button class="mini" id="prevu" type="button" hidden title="Previous usage (↑ or Shift+F4)" aria-label="Previous usage">↑</button>
        <button class="mini" id="nextu" type="button" hidden title="Next usage (↓ or F4)" aria-label="Next usage">↓</button>
        <button class="mini" id="closed" type="button" hidden title="Close (Esc)" aria-label="Close panel">✕</button>
      </div>
      <div class="dpane" id="upane"><div class="ulist" id="ulist"></div><div class="prev" id="prev"></div></div>
      <div class="spane" id="spane" hidden>
        <div class="sbar"><input id="q" type="search" placeholder="Search in the changed files" aria-label="Search in the changed files" autocomplete="off" spellcheck="false"><span id="qn" aria-live="polite"></span></div>
        <div class="slist" id="slist"></div>
      </div>
      ${broken ? `<div class="spane" id="bpane" hidden><div class="slist" id="blist"></div></div>` : ""}
      ${mrPage ? `<div class="cpane" id="cpane" hidden></div>` : ""}
    </section>
  <footer class="status">
    ${mrPage && !mrPage.readOnly ? `<span class="chint"><span class="plus" aria-hidden="true">+</span>Click a line number to comment on that line</span>` : ""}
    ${mrPage ? `<button class="mini unres" id="unres" type="button" hidden title="Go to the next unresolved thread (U)"></button>` : ""}
    <span class="keys" title="Keyboard shortcuts. The up and down arrows move through usages while a symbol is selected; otherwise they scroll."><span><kbd>←</kbd><kbd>→</kbd> back / forward</span><span><kbd>↑</kbd><kbd>↓</kbd> usages</span><span><kbd>N</kbd><kbd>P</kbd> next / previous file</span><span><kbd>/</kbd> search</span><span><kbd>V</kbd> viewed</span><span><kbd>C</kbd> collapse</span>${mrPage ? `<span><kbd>B</kbd> blame</span><span><kbd>U</kbd> unresolved</span>` : ""}<span><kbd>Esc</kbd> close</span></span>
  </footer>
  </main>
</div>
</div>

<div id="outsrc" hidden>
${outBlocks}
</div>
<script>var DIFFMAP = ${scriptJson(data)};</script>
<script>${CLIENT_SCRIPT}</script>${mrPage ? `\n<script>${BADGE_SCRIPT}</script>\n<script>${MR_CLIENT_SCRIPT}</script>` : ""}${empty ? "" : `\n<script>${TOUR_SCRIPT}</script>`}
</body>
</html>
`;
}

/** Approve button, link back to the host and the signed-in user (service mode). */
/** How many have approved, against how many the rules ask for. */
export function approvalsText(a: Approvals): string {
  const n = a.approvedBy.length;
  if (a.required) return `${n} of ${a.required} approval${a.required === 1 ? "" : "s"}`;
  return n ? `Approved by ${n}` : "";
}

/** diffmap's own page of the merge request (its Overview), not the host's. */
function mrPath(p: MrPage): string {
  return p.projectUrl ? `${p.projectUrl.replace(/\/+$/, "")}/${p.mr.iid}` : p.mr.webUrl;
}

/**
 * Where links in a description or comment go: merge requests of this GitLab open in diffmap,
 * `!12` too; `#12` and attachments on GitLab.
 */
function markdownLinks(p: MrPage): MarkdownLinks {
  const project = p.mr.webUrl.replace(/\/-\/merge_requests\/\d+\/?$/, "");
  const at = project.toLowerCase().lastIndexOf(`/${p.mr.projectPath.toLowerCase()}`);
  return {
    ...(project !== p.mr.webUrl ? { project } : {}),
    ...(at > 0 ? { origin: project.slice(0, at) } : {}),
    ...(p.projectUrl ? { mergeRequests: p.projectUrl } : {}),
    emoji: EMOJI,
  };
}

/** The pipeline and the labels, under the title. */
function mrMeta(p: MrPage): string {
  const labels = p.labels ?? [];
  return `<div class="m" id="mrmeta">${p.mr.pipeline ? pipelineBadge(p.mr.pipeline) : ""}${labels.length ? `<span class="labels">${labels.map(labelPill).join("")}</span>` : ""}</div>`;
}

function mrActions(p: MrPage): string {
  const a = p.approvals;
  const text = approvalsText(a);
  const done = a.required ? a.left === 0 : a.approvedBy.length > 0;
  const approvedNote = `<span class="pill appr${done ? " ok" : ""}" id="approvedby" title="${esc(a.approvedBy.map((u) => u.name).join(", "))}"${text ? "" : " hidden"}>${esc(text)}</span>`;
  const label = a.userHasApproved ? "Revoke approval" : "Approve";
  const disabled = !a.userHasApproved && !a.userCanApprove ? " disabled title=\"You can't approve this merge request\"" : "";
  return `${approvedNote}
    <a class="hbtn" href="${esc(p.mr.webUrl)}">Open in ${esc(p.hostName ?? "GitLab")}</a>
    ${p.readOnly ? `<span class="pill" title="This diffmap is view-only: comment and approve in ${esc(p.hostName ?? "GitLab")}">View only</span>` : `<button class="hbtn" id="review" type="button" title="Post your pending comments together, as one review" hidden>Submit review</button><button class="hbtn" id="reqchg" type="button" title="Post a comment that says what must change, and block merging until it does">Request changes</button><button class="hbtn ${a.userHasApproved ? "" : "primary"}" id="approve" type="button" aria-pressed="${a.userHasApproved}"${disabled}>${label}</button>`}`;
}

/**
 * The Overview tab of a merge request: its description and activity, a summary of the
 * changes, and the details (pipeline, approvals, people, labels), which the page fills in.
 */
function overviewHtml(p: MrPage, n: { files: number; add: number; del: number; symbols: number }): string {
  const files = `${n.files} file${n.files === 1 ? "" : "s"}`;
  const desc = (p.mr.description ?? "").trim();
  return `<section class="ov" id="ov" role="tabpanel" aria-labelledby="tabov">
  <div class="ovin">
    <div class="ovmain">
      <section class="ovcard" aria-label="Description">
        <div class="ovch">${avatarHtml(p.mr.author)}<span><b>${esc(p.mr.author.name)}</b> opened this merge request${p.mr.createdAt ? ` <time datetime="${esc(p.mr.createdAt)}"></time>` : ""}</span></div>
        ${desc ? `<div class="ovdesc md" dir="auto">${markdownHtml(desc, markdownLinks(p))}</div>` : `<div class="ovdesc nil">No description.</div>`}
      </section>
      <section class="ovcard mwidget" aria-label="Pipeline, approvals and merge">
        <div class="msec" id="ovpipe"></div>
        <div class="msec" id="ovappr"></div>
        <div class="msec mbox" id="ovmerge" aria-live="polite"><div class="mrow"><span class="mic wait" aria-hidden="true"></span><div class="mtx"><b>Checking whether it can be merged…</b></div></div></div>
      </section>
      <div class="ovah">
        <h2 class="ovh">Activity</h2>
        <select class="ovfilter" id="ovfilter" aria-label="Activity to show">
          <option value="all">Show all activity</option>
          <option value="comments">Show comments only</option>
          <option value="history">Show history only</option>
        </select>
      </div>
      <ol class="ovact" id="ovact"></ol>
      <div id="ovnew"></div>
    </div>
    <div class="ovside">
      <section class="ovcard ovstack" id="ovstack" aria-label="Stack" hidden></section>
      ${p.pending
        ? `<section class="ovcard ovsum" aria-label="Changes">
        <h3>Changes</h3>
        <div class="ovprep" aria-live="polite"><span class="spin" aria-hidden="true"></span><span id="ovstep">${esc(p.pending.status.step)}</span></div>
        <div class="track"><div class="fill unknown" id="ovfill"></div></div>
        <button class="hbtn primary" id="ovgo" type="button">Review changes</button>
      </section>`
        : `<section class="ovcard ovsum" aria-label="Changes">
        <h3>Changes</h3>
        <div>${files} · <span class="add">+${n.add}</span> <span class="del">−${n.del}</span> · ${n.symbols} symbol${n.symbols === 1 ? "" : "s"}</div>
        <div class="ovv"><span><b id="ovcount">0</b> of ${files} viewed</span><span class="bar"><span id="ovbar"></span></span></div>
        <button class="hbtn primary" id="ovgo" type="button">Review changes</button>
      </section>`}
      <aside class="mrside" id="mrside" aria-label="Merge request details"></aside>
    </div>
  </div>
</section>`;
}

/**
 * The Changes tab while the code is fetched and analysed: the steps, a bar, and what git
 * is doing. The page fills it from the status it polls, then loads the changes.
 */
function prepHtml(status: PreparingStatus): string {
  return `<section class="prep" id="prep" aria-label="Getting the changes ready">
  <div class="prepin">
    <h2>Getting the changes ready</h2>
    <p>The Overview works already: read and write comments, approve, merge. The changes open here as soon as they are analysed. Big projects take longer the first time; after that only new commits are fetched.</p>
    <ol class="steps">
      <li id="prs1">Download the code</li>
      <li id="prs2">Analyse the changes</li>
      <li id="prs3">Open the changes</li>
    </ol>
    <div class="track" role="progressbar" aria-label="Progress" id="prbar"><div class="fill unknown" id="prfill"></div></div>
    <div class="detail"><span id="prstep" aria-live="polite">${esc(status.step)}</span><span id="prtime"></span></div>
    <div class="detail"><span id="prmore">${esc(status.detail)}</span></div>
    <div id="prerr" hidden><p class="err" id="prerrmsg"></p><button class="hbtn" id="prretry" type="button">Try again</button></div>
  </div>
</section>`;
}

/** The signed-in user and Sign out, at the right of the top bar (service mode). */
function mrWho(p: MrPage): string {
  return `<form method="post" action="/auth/logout" class="who">${avatarHtml(p.user)}<span title="Signed in as @${esc(p.user.username)}">${esc(p.user.name)}</span><button type="submit" class="link">Sign out</button></form>`;
}

/** Whether usages come from a compiler (exact) or from matching names. */
function exactNote(result: AnalysisResult, indexState?: string): string {
  const x = result.exactness;
  if (!x || x.total === 0) return "";
  if (indexState === "pending" && x.exact < x.total) {
    return `<span class="calls" title="The CI job diffmap-index is still running for this commit. Reload in a minute for exact calls.">Calls: by name · exact index still building</span>`;
  }
  if (x.exact === x.total) {
    return `<span class="calls ok" title="Calls are resolved by a compiler (TypeScript, or an index from CI)">Calls: exact</span>`;
  }
  const title = "Calls in some languages are matched by name, so two functions with the same name can both be linked. Add a diffmap-index CI job for exact results (see README).";
  return x.exact === 0
    ? `<span class="calls" title="${title}">Calls: matched by name</span>`
    : `<span class="calls" title="${title}">Calls: exact in ${x.exact} of ${x.total} files</span>`;
}

/**
 * The rows of a file's changes since a reviewer viewed it: the changed lines and
 * NEAR unchanged lines around them, with a bar where unchanged lines are left out.
 * Coloured like the cards of the page; the page puts them in the file's card.
 */
export function changesSinceHtml(view: FileView, highlighters: SyntaxHighlighterPort[] = []): string {
  const hl = highlighters.find((h) => h.supportedExtensions.includes(extname(view.path)));
  const tokens = hl ? highlightView(view, hl) : null;
  const marks = intralineMarks(view.lines);
  const near = new Array<boolean>(view.lines.length).fill(false);
  view.lines.forEach((l, i) => {
    if (l.type === "ctx") return;
    for (let j = Math.max(0, i - NEAR); j <= Math.min(view.lines.length - 1, i + NEAR); j++) near[j] = true;
  });
  const rows: string[] = [];
  const gap = (n: number) => `<div class="sgap">⋯ ${n} unchanged line${n === 1 ? "" : "s"}</div>`;
  let hidden = 0;
  view.lines.forEach((l, i) => {
    if (!near[i]) {
      hidden++;
      return;
    }
    if (hidden) rows.push(gap(hidden));
    hidden = 0;
    const sign = l.type === "add" ? "+" : l.type === "del" ? "−" : "";
    rows.push(
      `<div class="dl ${l.type}"><span class="lo">${l.oldLine ?? ""}</span><span class="ln">${l.newLine ?? ""}</span><span class="sg">${sign}</span>${textCell(l.text, tokens?.[i], !hl, marks.get(i))}</div>`,
    );
  });
  if (hidden) rows.push(gap(hidden));
  return rows.join("");
}
