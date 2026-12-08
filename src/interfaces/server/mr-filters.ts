import type { MergeRequestFilters } from "../../application/ports/merge-request.port.js";

/**
 * The filters of a project's list of merge requests, as the page's address writes
 * them (`?author=me&label=bug&label=ui&draft=no`), and back. "me" stands for the
 * signed-in person and stays "me" in the address, so a link keeps working for
 * whoever opens it.
 */

/** Text filters: the address's name for each. */
const TEXT: [keyof MergeRequestFilters, string][] = [
  ["search", "q"],
  ["author", "author"],
  ["notAuthor", "not_author"],
  ["assignee", "assignee"],
  ["reviewer", "reviewer"],
  ["milestone", "milestone"],
  ["sourceBranch", "source"],
  ["targetBranch", "target"],
  ["myReaction", "reaction"],
];
const DAYS: [keyof MergeRequestFilters, string][] = [
  ["createdAfter", "created_from"],
  ["createdBefore", "created_to"],
  ["updatedAfter", "updated_from"],
  ["updatedBefore", "updated_to"],
];

export const PER_PAGE = [20, 50, 100] as const;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A username, branch, label, milestone or emoji name: one line, not too long. */
const clean = (v: string | null): string => (v ?? "").replace(/[\r\n\t]/g, " ").trim().slice(0, 255);

/** The filters in a list's address; anything malformed is left out. */
export function readFilters(params: URLSearchParams): MergeRequestFilters {
  const f: MergeRequestFilters = {};
  const set = <K extends keyof MergeRequestFilters>(k: K, v: MergeRequestFilters[K] | undefined) => {
    if (v !== undefined && v !== "" && !(Array.isArray(v) && !v.length)) f[k] = v;
  };
  for (const [k, name] of TEXT) set(k, clean(params.get(name)) as never);
  const within = params.get("in");
  if (f.search && (within === "title" || within === "description")) f.searchIn = within;
  const labels = (name: string) =>
    [...new Set(params.getAll(name).map(clean).filter((l) => l && !l.includes(",")))].slice(0, 20);
  set("labels", labels("label"));
  set("notLabels", labels("not_label").filter((l) => l !== "none" && l !== "any"));
  // "No label" or "any label" only makes sense on its own.
  if (f.labels?.some((l) => l === "none" || l === "any")) f.labels = [f.labels.find((l) => l === "none" || l === "any")!];
  const draft = params.get("draft");
  if (draft === "yes" || draft === "no") f.draft = draft;
  for (const [k, name] of DAYS) {
    const v = params.get(name) ?? "";
    if (DAY.test(v) && !Number.isNaN(Date.parse(v))) set(k, v);
  }
  return f;
}

/** How many to list on a page, from the address (20 when missing or odd). */
export function readPerPage(params: URLSearchParams): number {
  const n = Number(params.get("per_page"));
  return (PER_PAGE as readonly number[]).includes(n) ? n : PER_PAGE[0];
}

/** The filters as the address writes them, in a fixed order. */
export function filterParams(f: MergeRequestFilters): [string, string][] {
  const out: [string, string][] = [];
  for (const [k, name] of TEXT) {
    const v = f[k];
    if (typeof v === "string" && v) out.push([name, v]);
    if (k === "search" && f.search && f.searchIn) out.push(["in", f.searchIn]);
  }
  for (const l of f.labels ?? []) out.push(["label", l]);
  for (const l of f.notLabels ?? []) out.push(["not_label", l]);
  if (f.draft) out.push(["draft", f.draft]);
  for (const [k, name] of DAYS) {
    const v = f[k];
    if (typeof v === "string" && v) out.push([name, v]);
  }
  return out;
}

/** "me" turned into the signed-in person's username, for asking GitLab. */
export function withMe(f: MergeRequestFilters, username: string): MergeRequestFilters {
  const me = (v: string | undefined) => (v === "me" ? username : v);
  const out = { ...f };
  for (const k of ["author", "notAuthor", "assignee", "reviewer"] as const) if (out[k]) out[k] = me(out[k]);
  return out;
}

export const hasFilters = (f: MergeRequestFilters): boolean => Object.keys(f).length > 0;
