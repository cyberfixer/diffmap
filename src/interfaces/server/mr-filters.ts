import type { MergeRequestFilters } from "../../application/ports/merge-request.port.js";

/**
 * The filters of a project's list of merge requests, as the page's address writes
 * them, and back. The names are GitLab's own (`author_username`, `label_name[]`,
 * `not[label_name][]`, `milestone_title`, `assignee_id=None`...), so a filtered
 * list reads the same here and in GitLab. The shorter names diffmap used before
 * (`author`, `label`, `q`...) are still read. "me" stands for the signed-in person.
 */

export const PER_PAGE = [20, 50, 100] as const;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A username, branch, label, milestone or emoji name: one line, not too long. */
const clean = (v: string | null): string => (v ?? "").replace(/[\r\n\t]/g, " ").trim().slice(0, 255);
/** The first of these names the address has a value for. */
const first = (params: URLSearchParams, ...names: string[]): string => {
  for (const n of names) {
    const v = clean(params.get(n));
    if (v) return v;
  }
  return "";
};
/** GitLab writes "None" and "Any"; inside diffmap they are "none" and "any". */
const special = (v: string): string => (/^(none|any)$/i.test(v) ? v.toLowerCase() : v);
const isSpecial = (v: string) => v === "none" || v === "any";

/** The filters in a list's address; anything malformed is left out. */
export function readFilters(params: URLSearchParams): MergeRequestFilters {
  const f: MergeRequestFilters = {};
  const put = <K extends keyof MergeRequestFilters>(k: K, v: MergeRequestFilters[K] | "") => {
    if (v !== "" && v !== undefined && !(Array.isArray(v) && !v.length)) f[k] = v as MergeRequestFilters[K];
  };
  put("search", first(params, "search", "q"));
  const within = (params.get("in") ?? "").toLowerCase();
  if (f.search && (within === "title" || within === "description")) f.searchIn = within;
  put("author", first(params, "author_username", "author"));
  put("notAuthor", first(params, "not[author_username]", "not_author"));
  // A person, or None / Any (GitLab writes those as an id).
  for (const who of ["assignee", "reviewer"] as const) {
    const id = special(first(params, `${who}_id`));
    put(who, isSpecial(id) ? id : special(first(params, `${who}_username`, who)));
    const not = first(params, `not[${who}_username]`);
    if (!isSpecial(special(not))) put(who === "assignee" ? "notAssignee" : "notReviewer", not);
  }
  const mine = (params.get("my_approval") ?? "").toLowerCase();
  if (mine === "yes" || mine === "no") f.myApproval = mine;
  if ((params.get("waiting") ?? "").toLowerCase() === "me") f.waitingOnMe = true;
  const labels = (...names: string[]) =>
    [...new Set(names.flatMap((n) => params.getAll(n)).map(clean).map(special).filter((l) => l && !l.includes(",")))].slice(0, 20);
  put("labels", labels("label_name[]", "label_name", "label"));
  put("notLabels", labels("not[label_name][]", "not_label").filter((l) => !isSpecial(l)));
  // "No label" or "any label" only makes sense on its own.
  if (f.labels?.some(isSpecial)) f.labels = [f.labels.find(isSpecial)!];
  put("milestone", special(first(params, "milestone_title", "milestone")));
  const notMilestone = special(first(params, "not[milestone_title]"));
  if (!isSpecial(notMilestone)) put("notMilestone", notMilestone);
  put("myReaction", special(first(params, "my_reaction_emoji", "reaction")));
  const notReaction = special(first(params, "not[my_reaction_emoji]"));
  if (!isSpecial(notReaction)) put("notMyReaction", notReaction);
  const draft = (params.get("draft") ?? params.get("wip") ?? "").toLowerCase();
  if (draft === "yes" || draft === "no") f.draft = draft;
  put("sourceBranch", first(params, "source_branch", "source"));
  put("targetBranch", first(params, "target_branch", "target"));
  const days: [keyof MergeRequestFilters, string, string][] = [
    ["createdAfter", "created_after", "created_from"],
    ["createdBefore", "created_before", "created_to"],
    ["updatedAfter", "updated_after", "updated_from"],
    ["updatedBefore", "updated_before", "updated_to"],
  ];
  for (const [k, name, old] of days) {
    const v = params.get(name) || params.get(old) || "";
    if (DAY.test(v) && !Number.isNaN(Date.parse(v))) put(k, v);
  }
  return f;
}

/** How many to list on a page, from the address (20 when missing or odd). */
export function readPerPage(params: URLSearchParams): number {
  const n = Number(params.get("per_page"));
  return (PER_PAGE as readonly number[]).includes(n) ? n : PER_PAGE[0];
}

const gl = (v: string) => (v === "none" ? "None" : v === "any" ? "Any" : v);

/** The filters as the address writes them (GitLab's names), in a fixed order. */
export function filterParams(f: MergeRequestFilters): [string, string][] {
  const out: [string, string][] = [];
  const add = (k: string, v: string | undefined) => {
    if (v) out.push([k, v]);
  };
  add("search", f.search);
  if (f.search) add("in", f.searchIn);
  add("author_username", f.author);
  add("not[author_username]", f.notAuthor);
  for (const who of ["assignee", "reviewer"] as const) {
    const v = f[who];
    if (v) out.push(isSpecial(v) ? [`${who}_id`, gl(v)] : [`${who}_username`, v]);
    add(`not[${who}_username]`, who === "assignee" ? f.notAssignee : f.notReviewer);
  }
  // Only in the link to GitLab: there "my approval" is one of these (see withMe).
  add("approved_by_usernames[]", f.approvedBy);
  add("not[approved_by_usernames][]", f.notApprovedBy);
  for (const l of f.labels ?? []) out.push(["label_name[]", gl(l)]);
  for (const l of f.notLabels ?? []) out.push(["not[label_name][]", l]);
  if (f.milestone) add("milestone_title", gl(f.milestone));
  add("not[milestone_title]", f.notMilestone);
  if (f.myReaction) add("my_reaction_emoji", gl(f.myReaction));
  add("not[my_reaction_emoji]", f.notMyReaction);
  add("draft", f.draft);
  add("source_branch", f.sourceBranch);
  add("target_branch", f.targetBranch);
  add("created_after", f.createdAfter);
  add("created_before", f.createdBefore);
  add("updated_after", f.updatedAfter);
  add("updated_before", f.updatedBefore);
  add("my_approval", f.myApproval);
  if (f.waitingOnMe) add("waiting", "me");
  return out;
}

/** One filter of the search bar: what it filters by, is (=) or is not (!=), and the value. */
export interface FilterToken {
  type: string;
  op: "=" | "!=";
  value: string;
}

/** The filters as the search bar's tokens, in GitLab's order of the bar. */
export function filterTokens(f: MergeRequestFilters): FilterToken[] {
  const t: FilterToken[] = [];
  const add = (type: string, op: "=" | "!=", value: string | undefined) => {
    if (value) t.push({ type, op, value });
  };
  add("author", "=", f.author);
  add("author", "!=", f.notAuthor);
  add("assignee", "=", f.assignee);
  add("assignee", "!=", f.notAssignee);
  add("reviewer", "=", f.reviewer);
  add("reviewer", "!=", f.notReviewer);
  for (const l of f.labels ?? []) add("label", "=", l);
  for (const l of f.notLabels ?? []) add("label", "!=", l);
  add("milestone", "=", f.milestone);
  add("milestone", "!=", f.notMilestone);
  add("my_reaction", "=", f.myReaction);
  add("my_reaction", "!=", f.notMyReaction);
  add("draft", "=", f.draft);
  add("source_branch", "=", f.sourceBranch);
  add("target_branch", "=", f.targetBranch);
  add("created_after", "=", f.createdAfter);
  add("created_before", "=", f.createdBefore);
  add("updated_after", "=", f.updatedAfter);
  add("updated_before", "=", f.updatedBefore);
  if (f.search) add("search_within", "=", f.searchIn);
  return t;
}

/**
 * "me" turned into the signed-in person's username, for asking GitLab; and "my
 * approval" into approved, or not approved, by them.
 */
export function withMe(f: MergeRequestFilters, username: string): MergeRequestFilters {
  const me = (v: string | undefined) => (v === "me" ? username : v);
  const { myApproval, waitingOnMe, ...out } = f;
  for (const k of ["author", "notAuthor", "assignee", "notAssignee", "reviewer", "notReviewer"] as const) if (out[k]) out[k] = me(out[k]);
  if (myApproval === "yes") out.approvedBy = username;
  if (myApproval === "no") out.notApprovedBy = username;
  // GitLab is asked for the person's own; what waits on them is picked out afterwards.
  if (waitingOnMe) out.author = username;
  return out;
}

export const hasFilters = (f: MergeRequestFilters): boolean => Object.keys(f).length > 0;
