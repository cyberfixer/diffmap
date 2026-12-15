import { mapLimit } from "../../application/map-limit.js";
import {
  HostError,
  type ActivityEvent,
  type ActivityKind,
  type Award,
  PositionRejectedError,
  type Approvals,
  type IndexLookup,
  type GroupSummary,
  type BranchComparison,
  type NewMergeRequest,
  type Label,
  type MergeRequestEdit,
  type MergeRequestHostPort,
  type MergeRequestInfo,
  type MergeRequestCounts,
  type MergeRequestFilters,
  type MergeRequestOrder,
  type MergeRequestPeople,
  type MergeRequestState,
  type Pipeline,
  type ProjectOrder,
  type UserRef,
  type MergeRequestSummary,
  type NewComment,
  type Page,
  type Person,
  type ProjectSummary,
  type ReviewDiscussion,
  type ReviewNote,
  type MergeOptions,
  type Milestone,
  type MergeState,
  type ReviewerState,
  type StackEntry,
  type DraftNote,
  type LinePosition,
  type NewDraft,
  type ReviewVerdict,
  type UploadedFile,
  type IssueRef,
  QuickActionsOnlyError,
  type QuickActionsResult,
} from "../../application/ports/merge-request.port.js";
import { quickActionLines } from "../../application/quick-actions.js";

type Fetch = typeof fetch;

// The parts of GitLab's REST API responses that diffmap reads.
interface GlUser { name: string; username: string; id?: number; avatar_url?: string | null; state?: string }
interface GlLabel { name: string; color: string; text_color?: string; description?: string | null }
interface GlPipeline { id: number; status: string; web_url: string }
interface GlNote {
  id: number;
  body: string;
  author: GlUser;
  created_at: string;
  system: boolean;
  resolved?: boolean;
  resolvable?: boolean;
  position?: {
    new_path?: string;
    old_path?: string;
    new_line?: number | null;
    old_line?: number | null;
    head_sha?: string | null;
    base_sha?: string | null;
  } | null;
}
interface GlDiscussion { id: string; notes: GlNote[] }
/** GitLab's resource events: labels, milestone and state changes (no system notes are written for those). */
interface GlLabelEvent { id: number; user: GlUser | null; created_at: string; label: GlLabel | null; action: string }
interface GlMilestoneEvent { id: number; user: GlUser | null; created_at: string; milestone: GlMilestone | null; action: string }
interface GlStateEvent { id: number; user: GlUser | null; created_at: string; state: string }
/** A pending comment (GitLab's draft note); `position` has every field null when it's on the whole merge request. */
interface GlDraft {
  id: number;
  note: string;
  discussion_id?: string | null;
  resolve_discussion?: boolean;
  position?: (NonNullable<GlNote["position"]> & { position_type?: string | null }) | null;
}
interface GlAward { id: number; name: string; user: GlUser }
/** A page of a merge request's comments with their reactions, from GitLab's GraphQL API. */
interface GqlNotes {
  project: {
    mergeRequest: {
      notes: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: { id: string; awardEmoji?: { nodes: { name: string; user: { name: string; username: string; avatarUrl?: string | null } | null }[] } | null }[];
      };
    } | null;
  } | null;
}

const NOTES_AWARDS_QUERY = `query($path: ID!, $iid: String!, $after: String) {
  project(fullPath: $path) { mergeRequest(iid: $iid) { notes(first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { id awardEmoji { nodes { name user { name username avatarUrl } } } }
  } } }
}`;
interface GlProject {
  path_with_namespace: string;
  name_with_namespace: string;
  description: string | null;
  web_url: string;
  last_activity_at: string;
  statistics?: { repository_size?: number };
  default_branch?: string | null;
  remove_source_branch_after_merge?: boolean | null;
  squash_option?: string | null;
}
interface GlCommit { id: string; short_id: string; title: string; message: string; author_name: string; created_at: string }
interface GlDiff { old_path: string; new_path: string; new_file: boolean; deleted_file: boolean; renamed_file: boolean; diff?: string }
interface GlMergeRequest {
  iid: number;
  title: string;
  state: string;
  draft?: boolean;
  work_in_progress?: boolean; // GitLab before 14
  author: GlUser;
  source_branch: string;
  target_branch: string;
  updated_at: string;
  web_url: string;
  user_notes_count?: number;
  /** With `with_labels_details=true`: objects; otherwise names. */
  labels?: (GlLabel | string)[];
  assignees?: GlUser[];
  reviewers?: GlUser[];
  source_project_id?: number;
  target_project_id?: number;
  /** "team/api!42" in `full`. */
  references?: { full?: string };
  /** False while threads that block merging are unresolved. */
  blocking_discussions_resolved?: boolean;
}
interface GlGroup {
  full_path: string;
  name: string;
  full_name: string;
  description: string | null;
  web_url: string;
}
interface GlMergeRequestFull {
  iid: number;
  title: string;
  web_url: string;
  state: string;
  author: GlUser;
  source_branch: string;
  target_branch: string;
  project_id: number;
  description?: string | null;
  created_at?: string;
  diff_refs: { base_sha: string; head_sha: string; start_sha: string } | null;
  labels?: string[];
  assignees?: GlUser[];
  reviewers?: GlUser[];
  head_pipeline?: GlPipeline | null;
  milestone?: GlMilestone | null;
  subscribed?: boolean;
  // Whether it can be merged, and how.
  sha?: string;
  draft?: boolean;
  work_in_progress?: boolean;
  detailed_merge_status?: string;
  merge_status?: string; // before GitLab 15.6: can_be_merged, cannot_be_merged, checking, unchecked
  has_conflicts?: boolean;
  squash?: boolean;
  squash_on_merge?: boolean;
  force_remove_source_branch?: boolean | null;
  merge_when_pipeline_succeeds?: boolean;
  merged_by?: GlUser | null;
  merge_user?: GlUser | null;
  merged_at?: string | null;
  user?: { can_merge?: boolean };
}
interface GlReviewer { user: GlUser; state?: string }
interface GlMilestone { id: number; title: string; due_date?: string | null; web_url?: string }

const person = (u: GlUser): Person => ({ name: u.name, username: u.username, ...(u.avatar_url ? { avatarUrl: u.avatar_url } : {}) });
const userRef = (u: GlUser): UserRef => ({ id: u.id ?? 0, name: u.name, username: u.username, avatarUrl: u.avatar_url ?? null });

/** GitLab's colours, with black or white text when GitLab doesn't say which reads best. */
export function toLabel(l: GlLabel | string): Label {
  if (typeof l === "string") return { name: l, color: "#6699cc", textColor: "#FFFFFF", description: "" };
  return { name: l.name, color: l.color, textColor: l.text_color ?? readableText(l.color), description: l.description ?? "" };
}

function readableText(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "#FFFFFF";
  const n = parseInt(m[1], 16);
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.5 ? "#333238" : "#FFFFFF";
}

const toMilestone = (m: GlMilestone | null | undefined): Milestone | null =>
  m ? { id: m.id, title: m.title, dueDate: m.due_date ?? null, webUrl: m.web_url ?? "" } : null;

const toPipeline = (p: GlPipeline | null | undefined): Pipeline | null =>
  p ? { id: p.id, status: p.status, webUrl: p.web_url } : null;

const PROJECT_ORDER: Record<ProjectOrder | "id", [string, string]> = { activity: ["last_activity_at", "desc"], name: ["name", "asc"], id: ["id", "asc"] };
const MR_ORDER: Record<MergeRequestOrder, [string, string]> = {
  updated: ["updated_at", "desc"],
  updated_asc: ["updated_at", "asc"],
  created: ["created_at", "desc"],
  created_asc: ["created_at", "asc"],
  title: ["title", "asc"],
  title_desc: ["title", "desc"],
};

/** The most merge requests looked through for one page of a list GitLab can't filter itself ("not approved by"). */
const MAX_SCAN = 1000;

/** GitLab's spelling of "none" and "any" in filters. */
const anyOrNone = (v: string): string | null => (v === "none" ? "None" : v === "any" ? "Any" : null);

/** The query parameters GitLab's list of merge requests takes for these filters. */
export function mergeRequestFilterQuery(f: MergeRequestFilters): [string, string][] {
  const q: [string, string][] = [];
  if (f.search) {
    q.push(["search", f.search]);
    if (f.searchIn) q.push(["in", f.searchIn]);
  }
  if (f.author) q.push(["author_username", f.author]);
  if (f.notAuthor) q.push(["not[author_username]", f.notAuthor]);
  if (f.notAssignee) q.push(["not[assignee_username]", f.notAssignee]);
  if (f.notReviewer) q.push(["not[reviewer_username]", f.notReviewer]);
  // "None" and "Any" go by id; GitLab takes a username only for a real person.
  if (f.assignee) q.push(anyOrNone(f.assignee) ? ["assignee_id", anyOrNone(f.assignee)!] : ["assignee_username", f.assignee]);
  if (f.reviewer) q.push(anyOrNone(f.reviewer) ? ["reviewer_id", anyOrNone(f.reviewer)!] : ["reviewer_username", f.reviewer]);
  if (f.approvedBy) q.push(anyOrNone(f.approvedBy) ? ["approved_by_ids", anyOrNone(f.approvedBy)!] : ["approved_by_usernames[]", f.approvedBy]);
  // notApprovedBy is not here: GitLab's REST API has no such filter, so the client applies it itself.
  if (f.labels?.length) {
    const special = f.labels.length === 1 ? anyOrNone(f.labels[0]) : null;
    q.push(["labels", special ?? f.labels.join(",")]);
  }
  if (f.notLabels?.length) q.push(["not[labels]", f.notLabels.join(",")]);
  if (f.milestone) q.push(["milestone", anyOrNone(f.milestone) ?? f.milestone]);
  if (f.notMilestone) q.push(["not[milestone]", f.notMilestone]);
  if (f.draft) q.push(["wip", f.draft]);
  if (f.sourceBranch) q.push(["source_branch", f.sourceBranch]);
  if (f.targetBranch) q.push(["target_branch", f.targetBranch]);
  // Days are whole days, in UTC.
  if (f.createdAfter) q.push(["created_after", `${f.createdAfter}T00:00:00Z`]);
  if (f.createdBefore) q.push(["created_before", `${f.createdBefore}T23:59:59Z`]);
  if (f.updatedAfter) q.push(["updated_after", `${f.updatedAfter}T00:00:00Z`]);
  if (f.updatedBefore) q.push(["updated_before", `${f.updatedBefore}T23:59:59Z`]);
  if (f.myReaction) q.push(["my_reaction_emoji", anyOrNone(f.myReaction) ?? f.myReaction]);
  if (f.notMyReaction) q.push(["not[my_reaction_emoji]", f.notMyReaction]);
  return q;
}


const repositoryBytes = (p: GlProject): number | null =>
  typeof p.statistics?.repository_size === "number" ? p.statistics.repository_size : null;

const toProject = (p: GlProject): ProjectSummary => ({
  path: p.path_with_namespace,
  name: p.name_with_namespace,
  description: p.description ?? "",
  webUrl: p.web_url,
  lastActivityAt: p.last_activity_at,
  repositoryBytes: repositoryBytes(p),
  ...(p.default_branch ? { defaultBranch: p.default_branch } : {}),
  ...(typeof p.remove_source_branch_after_merge === "boolean" ? { removeSourceBranchAfterMerge: p.remove_source_branch_after_merge } : {}),
  ...(p.squash_option ? { squashOption: p.squash_option } : {}),
});

/** Lines added and removed in one file's diff text. */
function countLines(diff: string | undefined): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of (diff ?? "").split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

/** The project a merge request belongs to: from its full reference ("team/api!42"), else its web address. */
export function mergeRequestProject(m: Pick<GlMergeRequest, "references" | "web_url">): string | undefined {
  const full = m.references?.full?.match(/^(.+)!\d+$/);
  if (full) return full[1];
  try {
    const at = new URL(m.web_url).pathname.match(/^\/(.+?)\/-\/merge_requests\//);
    return at ? at[1].split("/").map(decodeURIComponent).join("/") : undefined;
  } catch {
    return undefined;
  }
}

const toMergeRequestSummary = (m: GlMergeRequest): MergeRequestSummary => ({
  ...(mergeRequestProject(m) ? { projectPath: mergeRequestProject(m) } : {}),
  iid: m.iid,
  title: m.title,
  state: m.state,
  draft: Boolean(m.draft ?? m.work_in_progress),
  author: person(m.author),
  sourceBranch: m.source_branch,
  targetBranch: m.target_branch,
  updatedAt: m.updated_at,
  webUrl: m.web_url,
  comments: m.user_notes_count ?? 0,
  labels: (m.labels ?? []).map(toLabel),
  assignees: (m.assignees ?? []).map(userRef),
  reviewers: (m.reviewers ?? []).map(userRef),
  ...(m.state === "opened" && m.blocking_discussions_resolved === false ? { unresolved: true } : {}),
});

function toDiscussion(d: GlDiscussion): ReviewDiscussion | null {
  const notes = d.notes.filter((n) => !n.system);
  if (notes.length === 0) return null; // "added 2 commits" and similar
  const p = notes[0].position;
  return {
    id: d.id,
    resolved: notes.some((n) => n.resolvable) && notes.filter((n) => n.resolvable).every((n) => n.resolved),
    resolvable: notes.some((n) => n.resolvable),
    position: p
      ? {
          path: p.new_path ?? p.old_path ?? "",
          oldLine: p.old_line ?? null,
          newLine: p.new_line ?? null,
          ...(p.head_sha ? { headSha: p.head_sha } : {}),
          ...(p.base_sha ? { baseSha: p.base_sha } : {}),
          ...(p.old_path && p.old_path !== p.new_path ? { oldPath: p.old_path } : {}),
        }
      : null,
    notes: notes.map(toNote),
  };
}

function toDraft(d: GlDraft): DraftNote {
  const p = d.position;
  const path = p?.new_path ?? p?.old_path ?? null;
  return {
    id: d.id,
    body: d.note,
    position: p && path
      ? {
          path,
          oldLine: p.old_line ?? null,
          newLine: p.new_line ?? null,
          ...(p.head_sha ? { headSha: p.head_sha } : {}),
          ...(p.base_sha ? { baseSha: p.base_sha } : {}),
          ...(p.old_path && p.old_path !== p.new_path ? { oldPath: p.old_path } : {}),
        }
      : null,
    discussionId: d.discussion_id || null,
    resolve: !!d.resolve_discussion,
  };
}

/** What each of GitLab's system notes is about, by its first words (GitLab's wording since 9.x). */
const SYSTEM_KINDS: [RegExp, ActivityKind][] = [
  [/^added \d+ (new )?commits?\b/, "commit"],
  [/^approved this merge request/, "approval"],
  [/^(unapproved this merge request|revoked approval)/, "unapproval"],
  [/^(requested review|removed review request|requested re-?review|requested changes|reset approvals)/, "review"],
  [/^(assigned to|unassigned|reassigned)/, "assignee"],
  [/^(marked (this merge request )?as (\*\*)?(draft|ready)|(un)?marked as a \*\*work in progress)/i, "draft"],
  [/^(changed (the )?description|changed title|changed (the )?target branch)/, "edit"],
  [/^(enabled an automatic merge|aborted the automatic merge|canceled the automatic merge|cancelled the automatic merge|set this merge request to auto-merge)/, "merge"],
  [/^(merged|closed|reopened|locked|unlocked)\b/, "state"],
  [/^(added|removed) (~|.*\blabels?\b)/, "label"],
  [/^(changed|removed) milestone/, "milestone"],
  [/^mentioned in /, "mention"],
  [/^resolved all (threads|discussions)/, "resolve"],
  [/^(created|deleted|restored) (the )?(source )?branch/, "branch"],
];

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', "#39": "'", "#x27": "'", amp: "&" };

/**
 * A system note's text as Markdown. GitLab writes the commits of "added 2 commits" as an
 * HTML list (escaped), and a title change with its inline-diff marks ({-old-} {+new+}).
 * The link to compare with the previous version goes: it is one of GitLab's own pages.
 */
export function systemNoteText(body: string): string {
  return body
    .replace(/<\/?ul>/g, "\n")
    .replace(/<li>([\s\S]*?)<\/li>/g, (_m, item: string) => `\n- ${item.trim()}`)
    .replace(/^- ([0-9a-f]{7,40}(?:\.\.\.[0-9a-f]{7,40})?) - /gm, "- `$1` - ")
    .replace(/\s*\[Compare with previous version\]\([^)]*\)\s*$/, "")
    // Struck out what the title lost; the spaces stay outside, for Markdown to see the marks.
    .replace(/\{-(\s*)([\s\S]*?)(\s*)-\}/g, (_m, a: string, t: string, b: string) => (t ? `${a}~~${t}~~${b}` : a + b))
    .replace(/\{\+([\s\S]*?)\+\}/g, "$1")
    .replace(/&(lt|gt|quot|#39|#x27|amp);/g, (_m, e: string) => ENTITIES[e])
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function systemNoteEvent(n: GlNote): ActivityEvent {
  const text = systemNoteText(n.body);
  return {
    id: `note:${n.id}`,
    kind: SYSTEM_KINDS.find(([re]) => re.test(text))?.[1] ?? "other",
    author: person(n.author),
    createdAt: n.created_at,
    text,
  };
}

/** Labels added and removed by one person at one moment: one event, as GitLab shows them. */
function labelEvents(list: GlLabelEvent[]): ActivityEvent[] {
  const out = new Map<string, ActivityEvent & { labels: { added: Label[]; removed: Label[] } }>();
  for (const e of list) {
    if (!e.label) continue; // a label deleted since
    const key = `${e.user?.username ?? ""} ${e.created_at}`;
    let ev = out.get(key);
    if (!ev) {
      ev = { id: `label:${e.id}`, kind: "label", author: e.user ? person(e.user) : null, createdAt: e.created_at, labels: { added: [], removed: [] } };
      out.set(key, ev);
    }
    (e.action === "remove" ? ev.labels.removed : ev.labels.added).push(toLabel(e.label));
  }
  return [...out.values()];
}

const milestoneEvent = (e: GlMilestoneEvent): ActivityEvent | null =>
  e.milestone
    ? {
        id: `milestone:${e.id}`,
        kind: "milestone",
        author: e.user ? person(e.user) : null,
        createdAt: e.created_at,
        milestone: { title: e.milestone.title, webUrl: e.milestone.web_url ?? "", removed: e.action === "remove" },
      }
    : null;

const stateEvent = (e: GlStateEvent): ActivityEvent => ({
  id: `state:${e.id}`,
  kind: "state",
  author: e.user ? person(e.user) : null,
  createdAt: e.created_at,
  state: e.state,
});

const timeOf = (iso: string): number => Date.parse(iso) || 0;

/**
 * One list, oldest first. Older GitLab wrote "merged" or "closed" as a system note as well
 * as a state event: the state event saying the same, by the same person then, goes.
 */
export function activityTimeline(notes: ActivityEvent[], others: ActivityEvent[]): ActivityEvent[] {
  const said = notes.filter((n) => n.kind === "state");
  const same = (e: ActivityEvent): boolean =>
    e.kind === "state" &&
    said.some((n) =>
      (n.text ?? "").split(/\s/)[0] === e.state &&
      n.author?.username === e.author?.username &&
      Math.abs(timeOf(n.createdAt) - timeOf(e.createdAt)) < 60_000);
  return [...notes, ...others.filter((e) => !same(e))]
    .map((e, i) => ({ e, i }))
    .sort((a, b) => timeOf(a.e.createdAt) - timeOf(b.e.createdAt) || a.i - b.i)
    .map((x) => x.e);
}

/** Where a new comment goes in GitLab's terms: a line, or (both lines null) a file as a whole. */
function diffPosition(mr: MergeRequestInfo, p: LinePosition): Record<string, unknown> {
  return {
    // Both lines null: a comment on the file as a whole (GitLab 16.4 and newer; older ones answer 400).
    position_type: p.oldLine === null && p.newLine === null ? "file" : "text",
    base_sha: mr.diffRefs.baseSha,
    start_sha: mr.diffRefs.startSha,
    head_sha: mr.diffRefs.headSha,
    old_path: p.path,
    new_path: p.path,
    ...(p.oldLine !== null ? { old_line: p.oldLine } : {}),
    ...(p.newLine !== null ? { new_line: p.newLine } : {}),
  };
}

const toNote = (n: GlNote): ReviewNote => ({
  id: n.id,
  author: person(n.author),
  body: n.body,
  createdAt: n.created_at,
});

/** GitLab's detailed merge status, worked out from the older fields on GitLab before 15.6. */
function mergeStatusOf(m: GlMergeRequestFull): string {
  const draft = Boolean(m.draft ?? m.work_in_progress);
  if (m.detailed_merge_status) {
    // GitLab works the detailed status out in the background, after a change: just marked
    // ready, it can still say draft_status for a while (and the other way round). The draft
    // flag itself changes at once, so until the two agree it is still being checked.
    if (m.state === "opened" && (m.detailed_merge_status === "draft_status") !== draft) {
      return draft ? "draft_status" : "checking";
    }
    return m.detailed_merge_status;
  }
  if (m.state !== "opened") return "not_open";
  if (m.has_conflicts) return "conflict";
  if (draft) return "draft_status";
  if (m.merge_status === "can_be_merged") return "mergeable";
  if (m.merge_status === "cannot_be_merged") return "conflict";
  return m.merge_status ?? "unchecked";
}

export function toMergeState(m: GlMergeRequestFull): MergeState {
  const merger = m.merged_by ?? (m.state === "merged" ? m.merge_user : null);
  return {
    state: m.state,
    status: mergeStatusOf(m),
    hasConflicts: Boolean(m.has_conflicts),
    canMerge: Boolean(m.user?.can_merge),
    draft: Boolean(m.draft ?? m.work_in_progress),
    squash: Boolean(m.squash_on_merge ?? m.squash),
    removeSourceBranch: m.force_remove_source_branch ?? true,
    mergedBy: merger ? person(merger) : null,
    mergedAt: m.merged_at ?? null,
    autoMerge: Boolean(m.merge_when_pipeline_succeeds),
    // While it waits to merge, merge_user is whoever set auto-merge.
    autoMergeBy: m.merge_when_pipeline_succeeds && m.state === "opened" && m.merge_user ? person(m.merge_user) : null,
    pipeline: m.head_pipeline?.status ?? null,
    headSha: m.sha ?? m.diff_refs?.head_sha ?? "",
    targetBranch: m.target_branch,
  };
}

const toStackEntry = (m: GlMergeRequest): StackEntry => ({
  iid: m.iid,
  title: m.title,
  state: m.state,
  draft: Boolean(m.draft ?? m.work_in_progress),
  sourceBranch: m.source_branch,
  targetBranch: m.target_branch,
  webUrl: m.web_url,
});

/** GitLab's answer to a note with quick actions; the notes API answers 202 and no `id` when it kept no note. */
interface GlNoteCommands { id?: number; commands_changes?: Record<string, unknown> | null; summary?: string[] | string | null }
interface GlIssue { iid: number; title: string; state: string; web_url: string }

const toIssue = (i: GlIssue): IssueRef => ({ iid: i.iid, title: i.title, state: i.state, webUrl: i.web_url });

/** What GitLab said its quick actions did, when its answer says (null when it says nothing of them). */
function commandsOf(n: GlNoteCommands | null | undefined): QuickActionsResult | null {
  if (!n || (n.commands_changes === undefined && n.summary === undefined)) return null;
  const summary = Array.isArray(n.summary) ? n.summary.map(String) : typeof n.summary === "string" && n.summary ? [n.summary] : [];
  return { summary, changes: n.commands_changes ?? {} };
}

/** GitLab's own words in a failed call: its "message" (as GitLab wrote it, before JSON). */
function hostText(err: HostError): string {
  const raw = err.message.replace(/^[\s\S]*?failed \(\d+\): /, "");
  try {
    const m = (JSON.parse(raw) as { message?: unknown }).message;
    if (typeof m === "string") return m;
    if (m !== undefined) return JSON.stringify(m);
  } catch {
    /* not JSON, or cut short: undo its escapes roughly */
  }
  return raw.replace(/\\(["\\])/g, "$1");
}

/** The texts in a list of GitLab's error hash, e.g. commands_only in `Note {:commands_only=>["Added ~bug label."]}`. */
function errorList(text: string, key: string): string[] | null {
  const m = new RegExp(`\\b${key}"?\\s*(?:=>|:)\\s*\\[((?:"(?:[^"\\\\]|\\\\.)*"|[^\\]"])*)\\]`).exec(text);
  return m ? [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1].replace(/\\(.)/g, "$1")) : null;
}

/**
 * The quick actions GitLab ran for a comment that held nothing else, read from the 400 it
 * answers: it runs them, keeps no comment, and the discussions API then refuses the empty
 * comment, saying "Note {:commands_only=>[...]}" (what they did), or "Note {:note=>["can't
 * be blank"]}" where it checks the note again. Null for any other error.
 */
export function quickActionsRefusal(err: unknown, body: string): QuickActionsResult | null {
  if (!(err instanceof HostError) || err.status !== 400 || !quickActionLines(body).length) return null;
  const text = hostText(err);
  if (errorList(text, "commands") || /Failed to apply commands/i.test(text)) return null;
  const only = errorList(text, "commands_only");
  if (only) return { summary: only, changes: {} };
  if (errorList(text, "note")?.some((t) => /can.t be blank/.test(t))) return { summary: [], changes: {} };
  return null;
}

/** Why a quick action failed, in GitLab's words (e.g. "Could not apply approve command."). */
function quickActionsFailure(err: HostError): string {
  const text = hostText(err);
  const said = [...(errorList(text, "commands_only") ?? []), ...(errorList(text, "commands") ?? [])];
  return (said.length ? said.join(" ") : text.replace(/^\d{3} [A-Za-z ]+ - /, "")).slice(0, 300);
}

/** Why GitLab refused a merge, said for people. */
const MERGE_REFUSED: Record<number, string> = {
  401: "You aren't allowed to merge into this branch.",
  405: "GitLab can't merge this yet: look at what the merge box says still blocks it.",
  406: "The branch can't be merged: it has conflicts with the target branch.",
  409: "New commits were pushed since you opened this page. Reload it, look at the new changes, then merge.",
  422: "GitLab couldn't merge it. Try again, or merge in GitLab to see why.",
};

/** What to tell the person when GitLab refuses an upload, with GitLab's own reason when it gave one. */
const UPLOAD_REFUSED: Record<number, (reason: string) => string> = {
  400: (r) => `GitLab refused the file${r ? `: ${r}` : "."}`,
  403: () => "GitLab didn't let you upload files to this project.",
  413: () => "The file is bigger than this GitLab takes.",
  422: (r) => `GitLab refused the file${r ? `: ${r}` : "."}`,
};

/** The reason in a GitLab error body ({"message": ...} or {"error": ...}), short; "" when there is none. */
export function glMessage(text: string): string {
  try {
    const j = JSON.parse(text) as { message?: unknown; error?: unknown };
    const m = j.message ?? j.error;
    const s = typeof m === "string" ? m : m ? JSON.stringify(m) : "";
    // "400 Bad request - file is missing": the status is said elsewhere.
    return s.replace(/^\d{3}\s+[\w ]+?(\s+-\s+|$)/, "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 200);
  } catch {
    return "";
  }
}

/** Reactions grouped by emoji, in the order each emoji was first given. */
export function groupAwards(list: { name: string; user: GlUser | null }[]): Award[] {
  const by = new Map<string, Award>();
  for (const a of list) {
    let g = by.get(a.name);
    if (!g) by.set(a.name, (g = { name: a.name, users: [] }));
    if (a.user) g.users.push(person(a.user));
  }
  return [...by.values()];
}

/** GitLab REST v4 client acting as the signed-in user. */
export class GitLabClient implements MergeRequestHostPort {
  constructor(
    private readonly baseUrl: string,
    private readonly token: () => Promise<string>,
    private readonly fetchImpl: Fetch = fetch,
    /** CI job that builds the index, and the artifact file it saves. */
    private readonly indexJob = { name: "diffmap-index", artifact: "index.scip" },
  ) {}

  /** Per project or group list: whether GitLab filters by approver there (see filtersByApprover). */
  private readonly approverFilter = new Map<string, boolean>();

  private mrPath(projectPath: string, iid: number): string {
    return `/projects/${encodeURIComponent(projectPath)}/merge_requests/${iid}`;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    return (await this.request<T>(method, path, body)).data;
  }

  /** One page of a list; GitLab says in a header whether there is another. */
  private async page<T, U>(path: string, page: number, map: (item: T) => U): Promise<Page<U>> {
    const { data, headers } = await this.request<T[]>("GET", `${path}${path.includes("?") ? "&" : "?"}page=${page}`);
    const total = Number(headers.get("x-total-pages"));
    return {
      items: data.map(map),
      page,
      hasMore: Boolean(headers.get("x-next-page")),
      ...(total > 0 ? { totalPages: total } : {}),
    };
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<{ data: T; headers: Headers }> {
    const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/api/v4${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${await this.token()}`,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new HostError(`GitLab ${method} ${path} failed (${res.status}): ${text.slice(0, 300)}`, res.status);
    }
    const text = res.status === 204 ? "" : await res.text();
    return { data: (text ? JSON.parse(text) : undefined) as T, headers: res.headers };
  }

  /** A query to GitLab's GraphQL API; fails when GitLab reports any error. */
  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/api/graphql`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await this.token()}`, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    const j = (await res.json().catch(() => null)) as { data?: T; errors?: { message: string }[] } | null;
    if (!res.ok || !j?.data || j.errors?.length) {
      throw new HostError(`GitLab GraphQL failed (${res.status}): ${j?.errors?.[0]?.message ?? ""}`.slice(0, 300), res.status);
    }
    return j.data;
  }

  private me?: Promise<GlUser>;
  /** The signed-in user, asked for once. */
  private self(): Promise<GlUser> {
    if (!this.me) this.me = this.call<GlUser>("GET", "/user").catch((e) => ((this.me = undefined), Promise.reject(e)));
    return this.me;
  }

  /**
   * The index from the newest successful `diffmap-index` job of a pipeline for
   * exactly the MR's head commit (an index of other code would point at wrong lines).
   */
  async findIndex(mr: MergeRequestInfo): Promise<IndexLookup> {
    const project = `/projects/${encodeURIComponent(mr.projectPath)}`;
    const pipelines = await this.call<{ id: number }[]>(
      "GET",
      `${project}/pipelines?sha=${mr.diffRefs.headSha}&order_by=id&sort=desc&per_page=10`,
    );
    let pending = false;
    for (const p of pipelines) {
      const jobs = await this.call<{ id: number; name: string; status: string }[]>(
        "GET",
        `${project}/pipelines/${p.id}/jobs?per_page=100`,
      );
      for (const j of jobs.filter((j) => j.name === this.indexJob.name)) {
        if (j.status === "success") {
          const res = await this.fetchImpl(
            `${this.baseUrl.replace(/\/$/, "")}/api/v4${project}/jobs/${j.id}/artifacts/${this.indexJob.artifact}`,
            { headers: { Authorization: `Bearer ${await this.token()}` } },
          );
          if (res.ok) return { state: "found", data: new Uint8Array(await res.arrayBuffer()) };
        } else if (/^(created|pending|running|waiting_for_resource|preparing|scheduled)$/.test(j.status)) {
          pending = true;
        }
      }
    }
    return { state: pending ? "pending" : "none" };
  }

  /** Scopes of a personal access token (null for other kinds of tokens, e.g. OAuth). */
  async tokenScopes(): Promise<string[] | null> {
    try {
      return (await this.call<{ scopes: string[] }>("GET", "/personal_access_tokens/self")).scopes;
    } catch {
      return null;
    }
  }

  async currentUser(): Promise<Person> {
    return person(await this.self());
  }

  async listProjects(
    opts: { search?: string; page?: number; perPage?: number; order?: ProjectOrder | "id"; withSize?: boolean } = {},
  ): Promise<Page<ProjectSummary>> {
    try {
      return await this.listProjectsOnce(opts);
    } catch (err) {
      // Some GitLab servers fail (500) sorting a person's projects by activity or name:
      // the query times out on many projects. Sorting by id is GitLab's cheapest order.
      if (err instanceof HostError && err.status >= 500 && (opts.order ?? "activity") !== "id") {
        return this.listProjectsOnce({ ...opts, order: "id" });
      }
      throw err;
    }
  }

  private listProjectsOnce(
    opts: { search?: string; page?: number; perPage?: number; order?: ProjectOrder | "id"; withSize?: boolean },
  ): Promise<Page<ProjectSummary>> {
    const [orderBy, sort] = PROJECT_ORDER[opts.order ?? "activity"];
    const q = new URLSearchParams({
      membership: "true",
      archived: "false",
      // Sizes make GitLab work harder; "simple" answers are much quicker to make.
      ...(opts.withSize === false ? { simple: "true" } : { statistics: "true" }),
      order_by: orderBy,
      sort,
      per_page: String(opts.perPage ?? 20),
    });
    if (opts.search) {
      q.set("search", opts.search);
      q.set("search_namespaces", "true"); // so "team/api" finds team's api
    }
    return this.page<GlProject, ProjectSummary>(`/projects?${q}`, opts.page ?? 1, toProject);
  }

  async getProject(projectPath: string): Promise<ProjectSummary> {
    return toProject(await this.call<GlProject>("GET", `/projects/${encodeURIComponent(projectPath)}?statistics=true`));
  }

  async listMergeRequests(
    projectPath: string,
    opts: { state?: MergeRequestState; search?: string; page?: number; perPage?: number; order?: MergeRequestOrder; filters?: MergeRequestFilters } = {},
  ): Promise<Page<MergeRequestSummary>> {
    return this.mergeRequestsAt(`/projects/${encodeURIComponent(projectPath)}`, opts);
  }

  async countMergeRequests(projectPath: string, filters: MergeRequestFilters): Promise<MergeRequestCounts> {
    return this.countAt(`/projects/${encodeURIComponent(projectPath)}`, filters);
  }

  async getGroup(groupPath: string): Promise<GroupSummary> {
    const g = await this.call<GlGroup>("GET", `/groups/${encodeURIComponent(groupPath)}?with_projects=false`);
    return { path: g.full_path, name: g.name, fullName: g.full_name, description: g.description ?? "", webUrl: g.web_url };
  }

  async listGroupMergeRequests(
    groupPath: string,
    opts: { state?: MergeRequestState; page?: number; perPage?: number; order?: MergeRequestOrder; filters?: MergeRequestFilters } = {},
  ): Promise<Page<MergeRequestSummary>> {
    // A group's list holds its subgroups' projects too, as GitLab's does.
    return this.mergeRequestsAt(`/groups/${encodeURIComponent(groupPath)}`, opts);
  }

  async countGroupMergeRequests(groupPath: string, filters: MergeRequestFilters): Promise<MergeRequestCounts> {
    return this.countAt(`/groups/${encodeURIComponent(groupPath)}`, filters);
  }

  async listGroupLabels(groupPath: string): Promise<Label[]> {
    const out: Label[] = [];
    const seen = new Set<string>();
    for (let page = 1; page <= 10; page++) {
      const p = await this.page<GlLabel, Label>(
        `/groups/${encodeURIComponent(groupPath)}/labels?include_ancestor_groups=true&include_descendant_groups=true&per_page=100`,
        page,
        toLabel,
      );
      // Subgroups may each have a label of the same name.
      for (const l of p.items) if (!seen.has(l.name) && seen.add(l.name)) out.push(l);
      if (!p.hasMore) break;
    }
    return out;
  }

  async listGroupMilestones(groupPath: string): Promise<Milestone[]> {
    const q = "state=active&per_page=100&include_ancestors=true&include_parent_milestones=true&include_descendants=true";
    return (await this.call<GlMilestone[]>("GET", `/groups/${encodeURIComponent(groupPath)}/milestones?${q}`)).map((m) => toMilestone(m)!);
  }

  async searchGroupMembers(groupPath: string, query: string): Promise<UserRef[]> {
    const q = new URLSearchParams({ per_page: "20", ...(query ? { query } : {}) });
    const users = await this.call<GlUser[]>("GET", `/groups/${encodeURIComponent(groupPath)}/members/all?${q}`);
    const seen = new Set<number>();
    return users.filter((u) => (u.state ?? "active") === "active" && !seen.has(u.id!) && seen.add(u.id!)).map(userRef);
  }

  /** The merge requests under `/projects/<id>` or `/groups/<id>`. */
  private mergeRequestsAt(
    at: string,
    opts: { state?: MergeRequestState; search?: string; page?: number; perPage?: number; order?: MergeRequestOrder; filters?: MergeRequestFilters },
  ): Promise<Page<MergeRequestSummary>> {
    if (opts.filters?.notApprovedBy) return this.notApprovedAt(at, opts, opts.filters.notApprovedBy);
    const [orderBy, sort] = MR_ORDER[opts.order ?? "updated"];
    const q = new URLSearchParams({
      state: opts.state ?? "opened",
      order_by: orderBy,
      sort,
      per_page: String(opts.perPage ?? 20),
      with_labels_details: "true",
    });
    if (opts.search) q.set("search", opts.search);
    for (const [k, v] of mergeRequestFilterQuery(opts.filters ?? {})) q.set(k, v);
    return this.page<GlMergeRequest, MergeRequestSummary>(`${at}/merge_requests?${q}`, opts.page ?? 1, toMergeRequestSummary);
  }

  /**
   * The merge requests that `username` has not approved, a page of them. GitLab's
   * REST API filters by who approved but not by who didn't, so: ask for the ones
   * they approved (same filters), and leave those out of the list as it walks.
   * A GitLab that can't filter by approver at all (GitLab FOSS ignores the filter)
   * gets each merge request's approvals asked for instead.
   */
  private async notApprovedAt(
    at: string,
    opts: { state?: MergeRequestState; search?: string; page?: number; perPage?: number; order?: MergeRequestOrder; filters?: MergeRequestFilters },
    username: string,
  ): Promise<Page<MergeRequestSummary>> {
    const { notApprovedBy: _, ...rest } = opts.filters ?? {};
    const page = opts.page ?? 1;
    const perPage = opts.perPage ?? 20;
    const key = (m: MergeRequestSummary) => `${m.projectPath}!${m.iid}`;
    const byGitLab = await this.filtersByApprover(at, username);
    let approved: Set<string> | null = null;
    if (byGitLab) {
      approved = new Set();
      for (let p = 1; p <= MAX_SCAN / 100; p++) {
        const got = await this.mergeRequestsAt(at, { ...opts, filters: { ...rest, approvedBy: username }, page: p, perPage: 100 });
        for (const m of got.items) approved.add(key(m));
        if (!got.hasMore) break;
      }
    }
    // Walk the list in big pages until this page, and one more, are known.
    const step = byGitLab ? 100 : Math.max(perPage, 20);
    const want = page * perPage + 1;
    const kept: MergeRequestSummary[] = [];
    let more = true;
    for (let p = 1; more && kept.length < want && (p - 1) * step < MAX_SCAN; p++) {
      const got = await this.mergeRequestsAt(at, { ...opts, filters: rest, page: p, perPage: step });
      more = got.hasMore;
      if (approved) kept.push(...got.items.filter((m) => !approved.has(key(m))));
      else kept.push(...(await this.notApprovedOf(got.items, username)));
    }
    return { items: kept.slice((page - 1) * perPage, page * perPage), page, hasMore: kept.length > page * perPage };
  }

  /** Of these merge requests, the ones `username` has not approved, asked of each (a few at a time). */
  private async notApprovedOf(items: MergeRequestSummary[], username: string): Promise<MergeRequestSummary[]> {
    const who = username.toLowerCase();
    const out: MergeRequestSummary[] = [];
    for (let i = 0; i < items.length; i += 10) {
      const batch = items.slice(i, i + 10);
      const done = await Promise.all(
        batch.map((m) =>
          m.projectPath
            ? this.getApprovals(m.projectPath, m.iid).then((a) => a.approvedBy.some((u) => u.username.toLowerCase() === who)).catch(() => false)
            : Promise.resolve(false),
        ),
      );
      out.push(...batch.filter((_, j) => !done[j]));
    }
    return out;
  }

  /**
   * Whether this GitLab filters merge requests by who approved them: true when the
   * first one it gives for `username` was approved by them (or it gives none). GitLab
   * FOSS doesn't know the filter and gives every merge request instead.
   */
  private async filtersByApprover(at: string, username: string): Promise<boolean> {
    const known = this.approverFilter.get(at);
    if (known !== undefined) return known;
    const q = new URLSearchParams({ state: "all", per_page: "1", "approved_by_usernames[]": username });
    const [first] = (await this.call<GlMergeRequest[]>("GET", `${at}/merge_requests?${q}`)).map(toMergeRequestSummary);
    const works =
      !first?.projectPath ||
      (await this.getApprovals(first.projectPath, first.iid)
        .then((a) => a.approvedBy.some((u) => u.username.toLowerCase() === username.toLowerCase()))
        .catch(() => true));
    this.approverFilter.set(at, works);
    return works;
  }

  /** How many merge requests each state holds under `/projects/<id>` or `/groups/<id>`. */
  private async countAt(at: string, filters: MergeRequestFilters): Promise<MergeRequestCounts> {
    if (filters.notApprovedBy) {
      // All of them, less the ones they approved; unknown where GitLab can't tell who approved.
      const { notApprovedBy: who, ...rest } = filters;
      const unknown = { opened: null, merged: null, closed: null, all: null };
      if (!(await this.filtersByApprover(at, who))) return unknown;
      const [all, approved] = await Promise.all([this.countAt(at, rest), this.countAt(at, { ...rest, approvedBy: who })]);
      return Object.fromEntries(
        (Object.keys(all) as MergeRequestState[]).map((s) => [s, all[s] === null || approved[s] === null ? null : Math.max(0, all[s]! - approved[s]!)]),
      ) as MergeRequestCounts;
    }
    const states: MergeRequestState[] = ["opened", "merged", "closed", "all"];
    const counts = await Promise.all(
      states.map(async (state) => {
        const q = new URLSearchParams({ state, per_page: "1" });
        for (const [k, v] of mergeRequestFilterQuery(filters)) q.set(k, v);
        const { headers } = await this.request<unknown[]>("GET", `${at}/merge_requests?${q}`);
        // GitLab leaves the total out when counting would be slow (over 10,000).
        const total = headers.get("x-total");
        return total === null || total === "" || Number.isNaN(Number(total)) ? null : Number(total);
      }),
    );
    return Object.fromEntries(states.map((s, i) => [s, counts[i]])) as MergeRequestCounts;
  }

  async branchExists(projectPath: string, branch: string): Promise<boolean> {
    try {
      await this.call("GET", `/projects/${encodeURIComponent(projectPath)}/repository/branches/${encodeURIComponent(branch)}`);
      return true;
    } catch (err) {
      if (err instanceof HostError && err.status === 404) return false;
      throw err;
    }
  }

  async compareBranches(projectPath: string, source: string, target: string): Promise<BranchComparison> {
    // from the target to the source, from where they part: what the merge request would show.
    const q = new URLSearchParams({ from: target, to: source, straight: "false" });
    const c = await this.call<{ commits?: GlCommit[]; diffs?: GlDiff[]; compare_timeout?: boolean }>(
      "GET",
      `/projects/${encodeURIComponent(projectPath)}/repository/compare?${q}`,
    );
    return {
      // GitLab lists the oldest first; GitLab's page shows the newest first.
      commits: (c.commits ?? []).map((x) => ({
        id: x.id, shortId: x.short_id, title: x.title, message: x.message, authorName: x.author_name, createdAt: x.created_at,
      })).reverse(),
      files: (c.diffs ?? []).map((d) => ({
        path: d.new_path,
        oldPath: d.old_path,
        status: d.new_file ? "added" : d.deleted_file ? "removed" : d.renamed_file ? "renamed" : "modified",
        ...countLines(d.diff),
      })),
      ...(c.compare_timeout ? { timedOut: true } : {}),
    };
  }

  async createMergeRequest(projectPath: string, mr: NewMergeRequest): Promise<{ iid: number; webUrl: string }> {
    const draft = mr.draft && !/^\s*(\[draft\]|\(draft\)|draft:)/i.test(mr.title);
    const body: Record<string, unknown> = {
      source_branch: mr.sourceBranch,
      target_branch: mr.targetBranch,
      title: draft ? `Draft: ${mr.title}` : mr.title,
    };
    if (mr.description) body.description = mr.description;
    if (mr.assigneeIds?.length) body.assignee_ids = mr.assigneeIds;
    if (mr.reviewerIds?.length) body.reviewer_ids = mr.reviewerIds;
    if (mr.labels?.length) body.labels = mr.labels.join(",");
    if (mr.milestoneId) body.milestone_id = mr.milestoneId;
    if (mr.removeSourceBranch !== undefined) body.remove_source_branch = mr.removeSourceBranch;
    if (mr.squash !== undefined) body.squash = mr.squash;
    const m = await this.call<{ iid: number; web_url: string }>("POST", `/projects/${encodeURIComponent(projectPath)}/merge_requests`, body);
    return { iid: m.iid, webUrl: m.web_url };
  }

  async searchBranches(projectPath: string, query: string): Promise<string[]> {
    const q = new URLSearchParams({ per_page: "20", ...(query ? { search: query } : {}) });
    const list = await this.call<{ name: string }[]>("GET", `/projects/${encodeURIComponent(projectPath)}/repository/branches?${q}`);
    return list.map((b) => b.name);
  }

  async getPipeline(projectPath: string, iid: number): Promise<Pipeline | null> {
    return toPipeline((await this.call<GlMergeRequestFull>("GET", this.mrPath(projectPath, iid))).head_pipeline);
  }

  async listLabels(projectPath: string): Promise<Label[]> {
    const out: Label[] = [];
    for (let page = 1; page <= 10; page++) {
      const p = await this.page<GlLabel, Label>(
        `/projects/${encodeURIComponent(projectPath)}/labels?include_ancestor_groups=true&per_page=100`,
        page,
        toLabel,
      );
      out.push(...p.items);
      if (!p.hasMore) break;
    }
    return out;
  }

  async searchMembers(projectPath: string, query: string): Promise<UserRef[]> {
    const q = new URLSearchParams({ per_page: "20", ...(query ? { query } : {}) });
    const users = await this.call<GlUser[]>("GET", `/projects/${encodeURIComponent(projectPath)}/members/all?${q}`);
    // The same person can be a member through several groups.
    const seen = new Set<number>();
    return users.filter((u) => (u.state ?? "active") === "active" && !seen.has(u.id!) && seen.add(u.id!)).map(userRef);
  }

  async listParticipants(projectPath: string, iid: number): Promise<UserRef[]> {
    return (await this.call<GlUser[]>("GET", `${this.mrPath(projectPath, iid)}/participants?per_page=100`)).map(userRef);
  }

  async updateMergeRequest(mr: MergeRequestInfo, edit: MergeRequestEdit): Promise<MergeRequestPeople> {
    const body: Record<string, unknown> = {};
    if (edit.labels) body.labels = edit.labels.join(",");
    if (edit.assigneeIds) body.assignee_ids = edit.assigneeIds;
    if (edit.reviewerIds) body.reviewer_ids = edit.reviewerIds;
    if (edit.milestoneId !== undefined) body.milestone_id = edit.milestoneId ?? 0; // 0 takes it off
    const m = await this.call<GlMergeRequestFull>("PUT", this.mrPath(mr.projectPath, mr.iid), body);
    return {
      labels: m.labels ?? [],
      assignees: (m.assignees ?? []).map(userRef),
      reviewers: (m.reviewers ?? []).map(userRef),
      milestone: toMilestone(m.milestone),
    };
  }

  async currentUserRef(): Promise<UserRef> {
    return userRef(await this.self());
  }

  async listMilestones(projectPath: string): Promise<Milestone[]> {
    // include_ancestors is GitLab 16.7's name for include_parent_milestones; each ignores the other.
    const q = "state=active&per_page=100&include_ancestors=true&include_parent_milestones=true";
    return (await this.call<GlMilestone[]>("GET", `/projects/${encodeURIComponent(projectPath)}/milestones?${q}`)).map((m) => toMilestone(m)!);
  }

  async setSubscribed(projectPath: string, iid: number, on: boolean): Promise<boolean> {
    try {
      const m = await this.call<GlMergeRequestFull>("POST", `${this.mrPath(projectPath, iid)}/${on ? "subscribe" : "unsubscribe"}`);
      return m.subscribed ?? on;
    } catch (err) {
      if (err instanceof HostError && err.status === 304) return on; // already so
      throw err;
    }
  }

  async rereview(projectPath: string, iid: number, userId: number): Promise<void> {
    const r = await this.graphql<{ mergeRequestReviewerRereview: { errors: string[] } | null }>(
      `mutation($projectPath: ID!, $iid: String!, $userId: UserID!) {
        mergeRequestReviewerRereview(input: { projectPath: $projectPath, iid: $iid, userId: $userId }) { errors }
      }`,
      { projectPath, iid: String(iid), userId: `gid://gitlab/User/${userId}` },
    ).catch((err: unknown) => {
      throw new HostError(String(err instanceof Error ? err.message : err), 502, "GitLab couldn't ask for a new review. Try it in GitLab.");
    });
    const errors = r.mergeRequestReviewerRereview?.errors ?? [];
    if (errors.length) throw new HostError(`GitLab refused the re-request: ${errors.join("; ")}`, 422, errors.join("; "));
  }

  async getMergeRequest(projectPath: string, iid: number): Promise<MergeRequestInfo> {
    const mr = await this.call<GlMergeRequestFull>("GET", this.mrPath(projectPath, iid));
    if (!mr.diff_refs) throw new HostError("This merge request has no diff yet.", 409);
    const project = await this.call<GlProject>("GET", `/projects/${mr.project_id}?statistics=true`);
    return {
      projectPath: project.path_with_namespace,
      iid: mr.iid,
      title: mr.title,
      webUrl: mr.web_url,
      state: mr.state,
      draft: Boolean(mr.draft ?? mr.work_in_progress),
      author: person(mr.author),
      sourceBranch: mr.source_branch,
      targetBranch: mr.target_branch,
      diffRefs: { baseSha: mr.diff_refs.base_sha, headSha: mr.diff_refs.head_sha, startSha: mr.diff_refs.start_sha },
      // Built from the configured GitLab address (not GitLab's own idea of its URL),
      // so it works when this service reaches GitLab by an internal name.
      cloneUrl: `${this.baseUrl.replace(/\/$/, "")}/${project.path_with_namespace}.git`,
      fetchRef: `refs/merge-requests/${mr.iid}/head`,
      gitUser: "oauth2",
      repositoryBytes: repositoryBytes(project),
      ...(project.default_branch ? { defaultBranch: project.default_branch } : {}),
      labels: mr.labels ?? [],
      assignees: (mr.assignees ?? []).map(userRef),
      reviewers: (mr.reviewers ?? []).map(userRef),
      pipeline: toPipeline(mr.head_pipeline),
      milestone: toMilestone(mr.milestone),
      subscribed: Boolean(mr.subscribed),
      description: mr.description ?? "",
      ...(mr.created_at ? { createdAt: mr.created_at } : {}),
    };
  }

  async listDiscussions(projectPath: string, iid: number): Promise<ReviewDiscussion[]> {
    const out: ReviewDiscussion[] = [];
    for (let page = 1; page <= 50; page++) {
      const batch = await this.call<GlDiscussion[]>(
        "GET",
        `${this.mrPath(projectPath, iid)}/discussions?per_page=100&page=${page}`,
      );
      for (const d of batch) {
        const v = toDiscussion(d);
        if (v) out.push(v);
      }
      if (batch.length < 100) break;
    }
    const awards = await this.listAwards(projectPath, iid, out.flatMap((d) => d.notes.map((n) => n.id)));
    for (const d of out) for (const n of d.notes) n.awards = awards.get(n.id) ?? [];
    return out;
  }

  /**
   * Everything that happened besides comments: system notes, and the label, milestone and
   * state events (newer GitLab writes no notes for those). A source GitLab can't answer
   * (an older version: 404) is left out; only when none answers does this fail.
   */
  async listActivity(projectPath: string, iid: number): Promise<ActivityEvent[]> {
    const at = this.mrPath(projectPath, iid);
    const results = await Promise.allSettled([
      this.everyPage<GlNote>(`${at}/notes?sort=asc&order_by=created_at`).then((l) => l.filter((n) => n.system).map(systemNoteEvent)),
      this.everyPage<GlLabelEvent>(`${at}/resource_label_events`).then(labelEvents),
      this.everyPage<GlMilestoneEvent>(`${at}/resource_milestone_events`).then((l) => l.flatMap((e) => milestoneEvent(e) ?? [])),
      this.everyPage<GlStateEvent>(`${at}/resource_state_events`).then((l) => l.map(stateEvent)),
    ]);
    if (results.every((r) => r.status === "rejected")) throw (results[0] as PromiseRejectedResult).reason;
    const [notes, ...others] = results.map((r) => (r.status === "fulfilled" ? r.value : []));
    return activityTimeline(notes, others.flat());
  }

  /** Every item of a list, 100 a page (at most 50 pages). */
  private async everyPage<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= 50; page++) {
      const batch = await this.call<T[]>("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      out.push(...batch);
      if (batch.length < 100) break;
    }
    return out;
  }

  /**
   * Reactions on a merge request's comments: all at once from GraphQL, or, where
   * GitLab can't answer that (older versions), one comment at a time. Reactions
   * that can't be read are left out rather than failing the page.
   */
  private async listAwards(projectPath: string, iid: number, noteIds: number[]): Promise<Map<number, Award[]>> {
    const out = new Map<number, Award[]>();
    if (noteIds.length === 0) return out;
    try {
      let after: string | null = null;
      for (let page = 0; page < 50; page++) {
        const d: GqlNotes = await this.graphql<GqlNotes>(NOTES_AWARDS_QUERY, { path: projectPath, iid: String(iid), after });
        const notes = d.project?.mergeRequest?.notes;
        if (!notes) throw new HostError("No such merge request in GraphQL.", 404);
        for (const n of notes.nodes) {
          if (!n.awardEmoji) throw new HostError("GitLab has no reactions on comments in GraphQL.", 400);
          const id = Number(/(\d+)$/.exec(n.id)?.[1]);
          const users = n.awardEmoji.nodes.map((a) => ({
            name: a.name,
            user: a.user && { name: a.user.name, username: a.user.username, avatar_url: a.user.avatarUrl ?? null },
          }));
          if (id) out.set(id, groupAwards(users));
        }
        if (!notes.pageInfo.hasNextPage) return out;
        after = notes.pageInfo.endCursor;
      }
      return out;
    } catch {
      out.clear();
      await mapLimit(noteIds.slice(0, 300), 6, async (id) => {
        const list = await this.noteAwards(projectPath, iid, id).catch(() => null);
        if (list) out.set(id, groupAwards(list));
      });
      return out;
    }
  }

  private noteAwards(projectPath: string, iid: number, noteId: number): Promise<GlAward[]> {
    return this.call<GlAward[]>("GET", `${this.mrPath(projectPath, iid)}/notes/${noteId}/award_emoji?per_page=100`);
  }

  async setAward(projectPath: string, iid: number, noteId: number, name: string, on: boolean): Promise<Award[]> {
    const [me, list] = await Promise.all([this.self(), this.noteAwards(projectPath, iid, noteId)]);
    const mine = list.filter((a) => a.name === name && a.user.username === me.username);
    let after = list;
    if (on && mine.length === 0) {
      const a = await this.call<GlAward>("POST", `${this.mrPath(projectPath, iid)}/notes/${noteId}/award_emoji`, { name });
      after = [...list, a];
    } else if (!on && mine.length > 0) {
      for (const a of mine) await this.call("DELETE", `${this.mrPath(projectPath, iid)}/notes/${noteId}/award_emoji/${a.id}`);
      after = list.filter((a) => !mine.includes(a));
    }
    return groupAwards(after);
  }

  async editNote(projectPath: string, iid: number, noteId: number, body: string): Promise<ReviewNote> {
    return toNote(await this.call<GlNote>("PUT", `${this.mrPath(projectPath, iid)}/notes/${noteId}`, { body }));
  }

  async deleteNote(projectPath: string, iid: number, noteId: number): Promise<void> {
    await this.call("DELETE", `${this.mrPath(projectPath, iid)}/notes/${noteId}`);
  }

  /**
   * A file for a comment, uploaded to the project (POST /projects/:id/uploads, the form
   * field "file"). GitLab answers the Markdown that links to it, ready to insert.
   */
  async uploadFile(projectPath: string, name: string, type: string, bytes: Uint8Array): Promise<UploadedFile> {
    const path = `/projects/${encodeURIComponent(projectPath)}/uploads`;
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)], { type }), name);
    // Not through request(): that one sends JSON. fetch sets the multipart Content-Type itself.
    const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/api/v4${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await this.token()}`, Accept: "application/json" },
      body: form,
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      const why = `GitLab POST ${path} failed (${res.status}): ${text.slice(0, 300)}`;
      throw new HostError(why, res.status, UPLOAD_REFUSED[res.status]?.(glMessage(text)));
    }
    const j = JSON.parse(text) as { alt?: string; url?: string; markdown?: string };
    if (!j.url) throw new HostError(`GitLab POST ${path} answered no url`, 502, "GitLab didn't say where it put the file.");
    const alt = j.alt ?? name;
    return { alt, url: j.url, markdown: j.markdown || `${/^image\//.test(type) ? "!" : ""}[${alt}](${j.url})` };
  }

  async resolveDiscussion(projectPath: string, iid: number, discussionId: string, resolved: boolean): Promise<ReviewDiscussion> {
    const d = await this.call<GlDiscussion>(
      "PUT",
      `${this.mrPath(projectPath, iid)}/discussions/${encodeURIComponent(discussionId)}?resolved=${resolved}`,
    );
    return toDiscussion(d)!;
  }

  async createDiscussion(mr: MergeRequestInfo, comment: NewComment): Promise<ReviewDiscussion> {
    const p = comment.position;
    const body: Record<string, unknown> = { body: comment.body };
    if (p) body.position = diffPosition(mr, p);
    let d: GlDiscussion & GlNoteCommands;
    try {
      d = await this.call<GlDiscussion & GlNoteCommands>("POST", `${this.mrPath(mr.projectPath, mr.iid)}/discussions`, body);
    } catch (err) {
      // Only quick actions: GitLab ran them and refuses the empty comment that is left.
      const done = quickActionsRefusal(err, comment.body);
      if (done) throw new QuickActionsOnlyError(done);
      // GitLab answers 400 when the line (or, on old versions, a file) cannot carry a diff comment.
      if (p && err instanceof HostError && err.status === 400) throw new PositionRejectedError(err.message);
      throw err;
    }
    if (!Array.isArray(d?.notes)) throw new QuickActionsOnlyError(commandsOf(d) ?? { summary: [], changes: {} });
    return toDiscussion(d)!;
  }

  async reply(projectPath: string, iid: number, discussionId: string, body: string): Promise<ReviewNote> {
    let n: GlNote & GlNoteCommands;
    try {
      n = await this.call<GlNote & GlNoteCommands>(
        "POST",
        `${this.mrPath(projectPath, iid)}/discussions/${encodeURIComponent(discussionId)}/notes`,
        { body },
      );
    } catch (err) {
      const done = quickActionsRefusal(err, body);
      if (done) throw new QuickActionsOnlyError(done);
      throw err;
    }
    if (typeof n?.id !== "number") throw new QuickActionsOnlyError(commandsOf(n) ?? { summary: [], changes: {} });
    return toNote(n);
  }

  /**
   * A comment on the whole merge request through the notes API, which runs its quick actions:
   * for a comment of only those GitLab keeps no note and answers 202 with what they did.
   */
  async postNote(projectPath: string, iid: number, body: string): Promise<{ noteId: number | null; actions: QuickActionsResult | null }> {
    let n: GlNoteCommands;
    try {
      n = await this.call<GlNoteCommands>("POST", `${this.mrPath(projectPath, iid)}/notes`, { body });
    } catch (err) {
      const done = quickActionsRefusal(err, body);
      if (done) return { noteId: null, actions: done };
      // A quick action GitLab couldn't apply (no right to approve, an unknown label...): say its words.
      if (err instanceof HostError && err.status === 400 && quickActionLines(body).length) {
        throw new HostError(err.message, 400, `GitLab didn't apply the quick actions: ${quickActionsFailure(err)}`);
      }
      throw err;
    }
    return { noteId: typeof n?.id === "number" ? n.id : null, actions: commandsOf(n) };
  }

  async searchIssues(projectPath: string, query: string): Promise<IssueRef[]> {
    const project = `/projects/${encodeURIComponent(projectPath)}`;
    const q = new URLSearchParams({ per_page: "10", order_by: "updated_at", ...(query ? { search: query } : {}) });
    // A project with issues turned off, or hidden from the user, has none to offer.
    const none = <T>(fallback: T) => (err: unknown): T => {
      if (err instanceof HostError && (err.status === 403 || err.status === 404)) return fallback;
      throw err;
    };
    const [exact, found] = await Promise.all([
      /^\d+$/.test(query) ? this.call<GlIssue>("GET", `${project}/issues/${Number(query)}`).catch(none(null)) : null,
      this.call<GlIssue[]>("GET", `${project}/issues?${q}`).catch(none([] as GlIssue[])),
    ]);
    const list = [...(exact ? [exact] : []), ...found.filter((i) => i.iid !== exact?.iid)];
    return list.slice(0, 10).map(toIssue);
  }

  async getMergeState(projectPath: string, iid: number): Promise<MergeState> {
    // Ask GitLab to work the status out again: it can lag behind a change (a draft marked ready).
    return toMergeState(await this.call<GlMergeRequestFull>("GET", `${this.mrPath(projectPath, iid)}?with_merge_status_recheck=true`));
  }

  async merge(projectPath: string, iid: number, o: MergeOptions): Promise<MergeState> {
    const body: Record<string, unknown> = { sha: o.sha, squash: o.squash, should_remove_source_branch: o.removeSourceBranch };
    // GitLab 17.11 renamed merge_when_pipeline_succeeds to auto_merge; each version ignores the other.
    if (o.whenPipelineSucceeds) Object.assign(body, { merge_when_pipeline_succeeds: true, auto_merge: true });
    try {
      return toMergeState(await this.call<GlMergeRequestFull>("PUT", `${this.mrPath(projectPath, iid)}/merge`, body));
    } catch (err) {
      if (err instanceof HostError && MERGE_REFUSED[err.status]) throw new HostError(err.message, 409, MERGE_REFUSED[err.status]);
      throw err;
    }
  }

  async cancelAutoMerge(projectPath: string, iid: number): Promise<MergeState> {
    try {
      // The same endpoint on every GitLab version, before and after auto-merge got its name.
      return toMergeState(await this.call<GlMergeRequestFull>("POST", `${this.mrPath(projectPath, iid)}/cancel_merge_when_pipeline_succeeds`));
    } catch (err) {
      if (err instanceof HostError && err.status === 406) return this.getMergeState(projectPath, iid); // it wasn't set (any more)
      if (err instanceof HostError && err.status === 401) throw new HostError(err.message, 403, "You aren't allowed to cancel this auto-merge.");
      throw err;
    }
  }

  async reviewerStates(projectPath: string, iid: number): Promise<ReviewerState[]> {
    const list = await this.call<GlReviewer[]>("GET", `${this.mrPath(projectPath, iid)}/reviewers`);
    return list.map((r) => ({ user: userRef(r.user), state: r.state ?? "unreviewed" }));
  }

  /**
   * A review that requests changes: the comment goes in as a draft, then GitLab
   * publishes it with the reviewer state "requested_changes" (Draft Notes API).
   * GitLab keeps that state only for reviewers, so the user becomes one first.
   */
  async requestChanges(mr: MergeRequestInfo, body: string): Promise<{ applied: boolean }> {
    const path = this.mrPath(mr.projectPath, mr.iid);
    const me = await this.self();
    const current = await this.call<GlMergeRequestFull>("GET", path);
    const reviewers = current.reviewers ?? [];
    if (me.id && !reviewers.some((r) => r.username === me.username)) {
      await this.call("PUT", path, { reviewer_ids: [...reviewers.map((r) => r.id), me.id] });
    }
    let draft: { id: number } | null = null;
    if (body) {
      try {
        draft = await this.call<{ id: number }>("POST", `${path}/draft_notes`, { note: body });
      } catch (err) {
        // A GitLab without draft notes: the comment still goes in, as a plain one.
        if (!(err instanceof HostError && err.status === 404)) throw err;
        await this.createDiscussion(mr, { body });
        return { applied: false };
      }
    }
    try {
      // Publishes the rest of the user's pending comments with it: they are this review's.
      await this.call("POST", `${path}/draft_notes/bulk_publish`, { reviewer_state: "requested_changes" });
    } catch (err) {
      if (draft) await this.call("DELETE", `${path}/draft_notes/${draft.id}`).catch(() => {});
      throw err;
    }
    const states = await this.reviewerStates(mr.projectPath, mr.iid).catch((): ReviewerState[] => []);
    return { applied: states.some((s) => s.user.username === me.username && s.state === "requested_changes") };
  }

  /**
   * A stack: merge requests that each target the branch of the one below. Walks
   * down to the one that targets the default branch, and up through the open
   * merge requests that target this one's branch (the oldest, when there are several).
   * The project's open merge requests are read at once (one request) when there are
   * up to 100 of them; with more, branch by branch.
   */
  async listStack(mr: MergeRequestInfo): Promise<StackEntry[]> {
    const base = `/projects/${encodeURIComponent(mr.projectPath)}/merge_requests?state=opened`;
    // Only merge requests within the project: a fork's branch of the same name is another branch.
    const own = (list: GlMergeRequest[]) =>
      list.filter((m) => m.source_project_id === undefined || m.source_project_id === m.target_project_id).sort((a, b) => a.iid - b.iid);
    const all = await this.request<GlMergeRequest[]>("GET", `${base}&per_page=100`).catch(() => null);
    const open = all && !all.headers.get("x-next-page") ? own(all.data) : null;
    const find = async (by: "source_branch" | "target_branch", branch: string): Promise<GlMergeRequest[]> =>
      open
        ? open.filter((m) => m[by] === branch)
        : own(await this.call<GlMergeRequest[]>("GET", `${base}&per_page=20&${by}=${encodeURIComponent(branch)}`));
    const seen = new Set([mr.iid]);
    const self: StackEntry = {
      iid: mr.iid, title: mr.title, state: mr.state, draft: mr.draft ?? /^\s*(\[?draft\]?:?|wip:?)\s/i.test(mr.title),
      sourceBranch: mr.sourceBranch, targetBranch: mr.targetBranch, webUrl: mr.webUrl,
    };
    const below: StackEntry[] = [];
    for (let branch = mr.targetBranch; below.length < 10 && branch !== mr.defaultBranch; ) {
      const m = (await find("source_branch", branch)).find((x) => !seen.has(x.iid));
      if (!m) break;
      seen.add(m.iid);
      below.unshift(toStackEntry(m));
      branch = m.target_branch;
    }
    const above: StackEntry[] = [];
    for (let branch = mr.sourceBranch; above.length < 10; ) {
      const m = (await find("target_branch", branch)).find((x) => !seen.has(x.iid));
      if (!m) break;
      seen.add(m.iid);
      above.push(toStackEntry(m));
      branch = m.source_branch;
    }
    return [...below, self, ...above];
  }

  async getApprovals(projectPath: string, iid: number): Promise<Approvals> {
    const a = await this.call<{
      user_has_approved: boolean;
      user_can_approve: boolean;
      approved_by: { user: GlUser }[];
      approvals_required?: number;
      approvals_left?: number;
    }>("GET", `${this.mrPath(projectPath, iid)}/approvals`);
    return {
      userHasApproved: a.user_has_approved,
      userCanApprove: a.user_can_approve,
      approvedBy: (a.approved_by ?? []).map((x) => person(x.user)),
      required: a.approvals_required ?? 0,
      left: a.approvals_left ?? 0,
    };
  }

  async listDrafts(projectPath: string, iid: number): Promise<DraftNote[]> {
    const list = await this.call<GlDraft[]>("GET", `${this.mrPath(projectPath, iid)}/draft_notes?per_page=100`);
    return list.map(toDraft);
  }

  async createDraft(mr: MergeRequestInfo, d: NewDraft): Promise<DraftNote> {
    const body: Record<string, unknown> = { note: d.body };
    if (d.position) body.position = diffPosition(mr, d.position);
    if (d.discussionId) body.in_reply_to_discussion_id = d.discussionId;
    if (d.resolve) body.resolve_discussion = true;
    try {
      return toDraft(await this.call<GlDraft>("POST", `${this.mrPath(mr.projectPath, mr.iid)}/draft_notes`, body));
    } catch (err) {
      if (d.position && err instanceof HostError && err.status === 400) throw new PositionRejectedError(err.message);
      throw err;
    }
  }

  async editDraft(projectPath: string, iid: number, id: number, body: string): Promise<DraftNote> {
    return toDraft(await this.call<GlDraft>("PUT", `${this.mrPath(projectPath, iid)}/draft_notes/${id}`, { note: body }));
  }

  async deleteDraft(projectPath: string, iid: number, id: number): Promise<void> {
    await this.call("DELETE", `${this.mrPath(projectPath, iid)}/draft_notes/${id}`);
  }

  /**
   * Submit the review: the summary goes in as one more pending comment, then GitLab posts
   * them all. "comment" asks GitLab to show the user as having reviewed (only reviewers
   * have that state; a GitLab without it just posts); "approve" approves after.
   */
  async submitReview(mr: MergeRequestInfo, review: { body?: string; verdict: ReviewVerdict }): Promise<{ applied: boolean }> {
    if (review.verdict === "request_changes") return this.requestChanges(mr, review.body ?? "");
    const path = this.mrPath(mr.projectPath, mr.iid);
    const summary = review.body ? await this.call<{ id: number }>("POST", `${path}/draft_notes`, { note: review.body }) : null;
    let applied = true;
    try {
      if (review.verdict === "comment") {
        await this.call("POST", `${path}/draft_notes/bulk_publish`, { reviewer_state: "reviewed" }).catch(async (err: unknown) => {
          // Not a reviewer, or a GitLab that doesn't know the state: post them all the same.
          if (!(err instanceof HostError && (err.status === 400 || err.status === 422))) throw err;
          applied = false;
          await this.call("POST", `${path}/draft_notes/bulk_publish`, {});
        });
      } else {
        await this.call("POST", `${path}/draft_notes/bulk_publish`, {});
      }
    } catch (err) {
      if (summary) await this.call("DELETE", `${path}/draft_notes/${summary.id}`).catch(() => {});
      throw err;
    }
    if (review.verdict === "approve") await this.approve(mr);
    return { applied };
  }

  async approve(mr: MergeRequestInfo): Promise<Approvals> {
    // Passing the head SHA makes GitLab refuse if new commits arrived since the page loaded.
    await this.call("POST", `${this.mrPath(mr.projectPath, mr.iid)}/approve`, { sha: mr.diffRefs.headSha });
    return this.getApprovals(mr.projectPath, mr.iid);
  }

  async unapprove(mr: MergeRequestInfo): Promise<Approvals> {
    await this.call("POST", `${this.mrPath(mr.projectPath, mr.iid)}/unapprove`, {});
    return this.getApprovals(mr.projectPath, mr.iid);
  }
}
