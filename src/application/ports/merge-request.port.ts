import type { FileView } from "../../domain/file-view.js";

/**
 * What diffmap needs from GitLab to review a merge request: the projects and
 * merge requests a person can see, a merge request's details, its comment
 * threads, and approvals. Language-neutral.
 */

export interface Person {
  name: string;
  username: string;
  /** Their profile picture on GitLab (or Gravatar), when they have one. */
  avatarUrl?: string | null;
}

/** A GitLab user who can be picked (assignee, reviewer) or is taking part. */
export interface UserRef extends Person {
  id: number;
  avatarUrl: string | null;
}

/** A label and GitLab's colours for it. "scope::value" labels are scoped labels. */
export interface Label {
  name: string;
  color: string; // background, e.g. "#428BCA"
  textColor: string; // e.g. "#FFFFFF"
  description: string;
}

/** The newest pipeline of a merge request's head commit. */
export interface Pipeline {
  id: number;
  /** success | failed | running | pending | canceled | skipped | manual | created | scheduled | ... */
  status: string;
  webUrl: string;
}

/** Changes to a merge request's sidebar: each field left out stays as it is. */
export interface MergeRequestEdit {
  labels?: string[];
  assigneeIds?: number[];
  reviewerIds?: number[];
  /** null: no milestone. */
  milestoneId?: number | null;
}

/** A project milestone. */
export interface Milestone {
  id: number;
  title: string;
  dueDate: string | null;
  webUrl: string;
}

/** The sidebar of a merge request: who is on it, its labels, its milestone. */
export interface MergeRequestPeople {
  labels: string[];
  assignees: UserRef[];
  reviewers: UserRef[];
  milestone?: Milestone | null;
}

export type ProjectOrder = "activity" | "name";
export type MergeRequestOrder = "updated" | "updated_asc" | "created" | "created_asc" | "title" | "title_desc";

/** "none": nobody / no such thing set. "any": somebody / something set. */
export type AnyOrNone = "none" | "any";

/**
 * Narrows a project's list of merge requests, the way GitLab's list can. Each field
 * left out does not narrow it.
 */
export interface MergeRequestFilters {
  /** Words in the title or description. */
  search?: string;
  /** Where to look for `search` (default both). */
  searchIn?: "title" | "description";
  /** Usernames. */
  author?: string;
  notAuthor?: string;
  assignee?: string | AnyOrNone;
  notAssignee?: string;
  reviewer?: string | AnyOrNone;
  notReviewer?: string;
  /** Approved by this person; or none (no approvals yet) / any (at least one). */
  approvedBy?: string | AnyOrNone;
  /** Not (yet) approved by this person. */
  notApprovedBy?: string;
  /**
   * Whether the signed-in person approved it (yes) or not (no). The list's own buttons;
   * becomes approvedBy / notApprovedBy before GitLab is asked.
   */
  myApproval?: "yes" | "no";
  /**
   * The signed-in person's own open merge requests that wait on them: a reviewer requested
   * changes, or threads are unresolved. The list's own button; GitLab can't filter by
   * these, so diffmap narrows the list itself (see waitingOnMe in the server).
   */
  waitingOnMe?: boolean;
  /** Has all of these labels; or ["none"] / ["any"]. */
  labels?: string[];
  /** Has none of these labels. */
  notLabels?: string[];
  /** A milestone's title, or none / any. */
  milestone?: string;
  notMilestone?: string;
  draft?: "yes" | "no";
  sourceBranch?: string;
  targetBranch?: string;
  /** Days, YYYY-MM-DD; "after" and "before" both include the day. */
  createdAfter?: string;
  createdBefore?: string;
  updatedAfter?: string;
  updatedBefore?: string;
  /** An emoji's name the signed-in user reacted with ("thumbsup"), or none / any. */
  myReaction?: string;
  notMyReaction?: string;
}

/** How many merge requests each state tab holds with the filters; null when GitLab doesn't say. */
export type MergeRequestCounts = Record<MergeRequestState, number | null>;

export interface MergeRequestInfo {
  projectPath: string; // e.g. "team/api"
  iid: number; // the number shown as !42
  title: string;
  webUrl: string;
  state: string; // opened | merged | closed | locked
  /** Marked as a draft (GitLab's own field: it follows "Mark as ready" at once). */
  draft?: boolean;
  author: Person;
  sourceBranch: string;
  targetBranch: string;
  diffRefs: { baseSha: string; headSha: string; startSha: string };
  cloneUrl: string; // HTTP(S) git URL of the project
  /** Git ref holding the review's head commit, e.g. refs/merge-requests/42/head. */
  fetchRef: string;
  /** User name git sends with the token (oauth2 on GitLab). */
  gitUser: string;
  /** Size of the project's git repository in bytes, when GitLab tells (null when it doesn't). */
  repositoryBytes?: number | null;
  milestone?: Milestone | null;
  /** Whether the signed-in user gets notifications about it. */
  subscribed?: boolean;
  /** The project's default branch (a stack starts from it). */
  defaultBranch?: string;
  labels?: string[];
  assignees?: UserRef[];
  reviewers?: UserRef[];
  pipeline?: Pipeline | null;
  /** The description, as its author wrote it (Markdown). */
  description?: string;
  /** When it was opened (ISO time). */
  createdAt?: string;
}

/** A project in the list of projects a person can open. */
export interface ProjectSummary {
  path: string; // e.g. "team/api"
  name: string; // e.g. "Team / API"
  description: string;
  webUrl: string;
  lastActivityAt: string;
  /** Size of the git repository in bytes; null when GitLab doesn't say (e.g. for guests). */
  repositoryBytes: number | null;
  /** The branch merge requests target unless another is picked (only when the project was read on its own). */
  defaultBranch?: string;
  /** Whether a new merge request deletes its source branch when merged, unless unticked. */
  removeSourceBranchAfterMerge?: boolean;
  /** GitLab's squash setting: never, always, default_on or default_off. */
  squashOption?: string;
}

/** A commit in the changes a new merge request would bring. */
export interface CommitSummary {
  id: string;
  shortId: string;
  title: string;
  /** The whole message, title included. */
  message: string;
  authorName: string;
  createdAt: string;
}

/** What merging `source` into `target` would bring: the commits, and each file changed. */
export interface BranchComparison {
  commits: CommitSummary[];
  files: { path: string; oldPath: string; status: "added" | "removed" | "renamed" | "modified"; added: number; removed: number }[];
  /** GitLab stopped comparing because the change is too big (the lists are then partial). */
  timedOut?: boolean;
}

/** A merge request to open, as GitLab's "New merge request" form asks. */
export interface NewMergeRequest {
  sourceBranch: string;
  targetBranch: string;
  title: string;
  description?: string;
  draft?: boolean;
  assigneeIds?: number[];
  reviewerIds?: number[];
  labels?: string[];
  milestoneId?: number | null;
  removeSourceBranch?: boolean;
  squash?: boolean;
}

/** A GitLab group, for its list of merge requests. */
export interface GroupSummary {
  path: string; // e.g. "team/backend"
  name: string; // e.g. "Backend"
  fullName: string; // e.g. "Team / Backend"
  description: string;
  webUrl: string;
}

/** A merge request in a project's (or a group's) list. */
export interface MergeRequestSummary {
  /** The project it belongs to, e.g. "team/api"; a group's list holds many projects. */
  projectPath?: string;
  iid: number;
  title: string;
  state: string; // opened | merged | closed | locked
  draft: boolean;
  author: Person;
  sourceBranch: string;
  targetBranch: string;
  updatedAt: string;
  webUrl: string;
  comments: number;
  labels: Label[];
  assignees?: UserRef[];
  reviewers?: UserRef[];
  /** Threads that must be resolved before merging are still open (when GitLab says). */
  unresolved?: boolean;
  /** Reviewers who requested changes (only when diffmap asked: the "waiting on me" list). */
  changesRequestedBy?: string[];
}

/** One page of a longer list. */
export interface Page<T> {
  items: T[];
  page: number;
  hasMore: boolean;
  /** How many pages there are, when GitLab says. */
  totalPages?: number;
}

export type MergeRequestState = "opened" | "merged" | "closed" | "all";

/**
 * Where a comment sits in the diff: on a line (one of the two lines may be null),
 * or on the file as a whole (both lines null).
 */
export interface LinePosition {
  path: string;
  oldLine: number | null; // line in the old file (removed or unchanged lines)
  newLine: number | null; // line in the new file (added or unchanged lines)
  /**
   * The version of the change the line numbers belong to, from the host (left out for a
   * new comment: it is on the version shown). GitLab moves a comment to each new version
   * while its line can be followed; one it can't follow keeps the commits it was written on.
   */
  headSha?: string;
  baseSha?: string;
  /** The file's name in the old version, when it was renamed. */
  oldPath?: string;
}

/** One emoji reaction on a comment, with everyone who gave it. */
export interface Award {
  /** GitLab's emoji name, e.g. "thumbsup". */
  name: string;
  users: Person[];
}

/** A file attached to a comment, as the host keeps it. */
export interface UploadedFile {
  /** The file's name, for an image's alt text. */
  alt: string;
  /** Where it is, relative to the project, e.g. "/uploads/<secret>/shot.png". */
  url: string;
  /** Ready to put in a comment: "![shot](/uploads/...)" for an image, "[notes.pdf](/uploads/...)" otherwise. */
  markdown: string;
}

export interface ReviewNote {
  id: number;
  author: Person;
  body: string;
  createdAt: string;
  /** Reactions, in the order they were first given. */
  awards?: Award[];
}

export interface ReviewDiscussion {
  id: string;
  resolved: boolean;
  /** Whether the thread can be resolved (GitLab's plain one-off comments can't). */
  resolvable?: boolean;
  position: LinePosition | null; // null for general MR comments
  notes: ReviewNote[];
  /**
   * Written on an earlier version of the change, on a line GitLab could not follow to this
   * one: its line numbers are those of that version, not of the code shown now.
   */
  outdated?: boolean;
}

/**
 * Mark the threads written on another version than `headSha` (the merge request's head
 * now) as outdated. A thread whose position doesn't say its version is taken as current.
 */
export function markOutdated(discussions: ReviewDiscussion[], headSha: string): ReviewDiscussion[] {
  for (const d of discussions) {
    const at = d.position?.headSha;
    if (at && headSha && at !== headSha) d.outdated = true;
    else delete d.outdated;
  }
  return discussions;
}

/**
 * What an activity event is about, for its icon: commits pushed, labels, people
 * (assignees), reviews asked for, draft or ready, approvals, the merge request
 * opened, closed or merged, its milestone, its title or description edited, ...
 */
export type ActivityKind =
  | "commit"
  | "label"
  | "milestone"
  | "state"
  | "merge"
  | "approval"
  | "unapproval"
  | "review"
  | "assignee"
  | "draft"
  | "edit"
  | "branch"
  | "mention"
  | "resolve"
  | "other";

/**
 * One thing that happened to a merge request, besides comments: GitLab's system notes
 * ("added 2 commits", "approved this merge request"...) and its label, milestone and
 * state events.
 */
export interface ActivityEvent {
  /** Unique among all of a merge request's events, e.g. "note:12", "label:7". */
  id: string;
  kind: ActivityKind;
  /** Who did it; null when GitLab doesn't say. */
  author: Person | null;
  createdAt: string;
  /** What happened, in GitLab's words (Markdown), e.g. "requested review from @omar". */
  text?: string;
  /** Labels added and removed at once. */
  labels?: { added: Label[]; removed: Label[] };
  /** The milestone set (`removed`: taken off). */
  milestone?: { title: string; webUrl: string; removed: boolean };
  /** The state it was put in: closed, reopened, merged, locked. */
  state?: string;
}

export interface Approvals {
  userHasApproved: boolean;
  userCanApprove: boolean;
  approvedBy: Person[];
  /** Approvals the rules ask for (0 or absent when none are required). */
  required?: number;
  /** Approvals still missing. */
  left?: number;
}

/**
 * Whether a merge request can be merged now, from GitLab. `status` is GitLab's
 * `detailed_merge_status`: "mergeable", "conflict", "need_rebase", "not_approved",
 * "ci_must_pass", "ci_still_running", "discussions_not_resolved", "draft_status",
 * "requested_changes", "checking", "unchecked", "blocked_status", "not_open", ...
 */
export interface MergeState {
  /** opened, merged, closed, locked. */
  state: string;
  status: string;
  hasConflicts: boolean;
  /** Whether the signed-in user may merge into the target branch. */
  canMerge: boolean;
  draft: boolean;
  /** Defaults for the merge box, from the MR and the project's settings. */
  squash: boolean;
  removeSourceBranch: boolean;
  /** Merged already, or set to merge when its pipeline succeeds. */
  mergedBy?: Person | null;
  mergedAt?: string | null;
  /** Set to merge by itself once the pipeline succeeds and every check passes. */
  autoMerge?: boolean;
  /** Who set it to auto-merge. */
  autoMergeBy?: Person | null;
  /** The status of the head commit's pipeline (running, pending, success, failed...), or null when there is none. */
  pipeline?: string | null;
  headSha: string;
  targetBranch: string;
}

export interface MergeOptions {
  /** The head commit the reviewer saw; GitLab refuses if newer commits arrived. */
  sha: string;
  squash: boolean;
  removeSourceBranch: boolean;
  /** Auto-merge: merge once the pipeline succeeds and every check passes, rather than now. */
  whenPipelineSucceeds: boolean;
}

/** One reviewer and where their review stands. */
export interface ReviewerState {
  user: UserRef;
  /** GitLab's: unreviewed, review_started, reviewed, requested_changes, approved, unapproved. */
  state: string;
}

/** One merge request of a stack (merge requests that target each other's branches). */
export interface StackEntry {
  iid: number;
  title: string;
  state: string;
  draft: boolean;
  sourceBranch: string;
  targetBranch: string;
  webUrl: string;
}

/**
 * A pending comment of the signed-in user's review: only they see it until the review is
 * submitted, when all of them are posted at once (GitLab's draft notes).
 */
export interface DraftNote {
  id: number;
  body: string;
  /** Where it goes: a line or a file (like a thread's position), or null for the whole merge request. */
  position: LinePosition | null;
  /** The thread it answers, for a pending reply. */
  discussionId: string | null;
  /** A reply that resolves its thread when the review is submitted. */
  resolve: boolean;
}

/** A pending comment to add to the review. */
export interface NewDraft {
  body: string;
  position?: LinePosition;
  /** Answer this thread. */
  discussionId?: string;
  /** Resolve that thread when the review is submitted. */
  resolve?: boolean;
}

/** How a review ends: comments only, an approval, or a request for changes. */
export type ReviewVerdict = "comment" | "approve" | "request_changes";

export interface NewComment {
  body: string;
  position?: LinePosition; // omit for a general MR comment
}

/** Raised when the host refuses a line or file comment (e.g. the line is not part of the diff). */
export class PositionRejectedError extends Error {}

/** What GitLab did with a comment's quick actions (/label, /approve...). */
export interface QuickActionsResult {
  /** GitLab's own words, e.g. ["Added ~bug label."]; empty when it didn't say. */
  summary: string[];
  /** What changed, in GitLab's names (e.g. { add_label_ids: [1] }); empty when it didn't say. */
  changes: Record<string, unknown>;
}

/** Raised for a comment that held only quick actions: the host ran them and kept no comment. */
export class QuickActionsOnlyError extends Error {
  constructor(readonly result: QuickActionsResult) {
    super("The comment held only quick actions, which were applied.");
  }
}

/** An issue of a project, to refer to as #12. */
export interface IssueRef {
  iid: number;
  title: string;
  state: string; // opened | closed
  webUrl: string;
}

/** Raised for a failed call to the host; `status` is the HTTP status. */
export class HostError extends Error {
  /** `userMessage`, when set, is safe and useful to show to the person as is. */
  constructor(message: string, readonly status: number, readonly userMessage?: string) {
    super(message);
  }
}

/** Raised for a project whose code is bigger than diffmap downloads. */
export class RepoTooBigError extends Error {
  /** `stopped`: found while downloading (the download was stopped), not from GitLab's numbers. */
  constructor(readonly projectPath: string, readonly bytes: number, readonly maxBytes: number, stopped = false) {
    super(
      `${projectPath} is too big for diffmap: ${stopped ? "its download passed" : "its code is"} ${formatBytes(bytes)}, ` +
        `and diffmap opens projects up to ${formatBytes(maxBytes)}.`,
    );
  }
}

/** "12.3 GB", "850 MB": sizes for people. */
export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i === 0 ? n : n >= 100 ? Math.round(n) : Number(n.toFixed(1))} ${units[i]}`;
}

/** Result of looking for an exact index (SCIP) made by CI for the MR's head commit. */
export type IndexLookup =
  | { state: "found"; data: Uint8Array }
  | { state: "pending" } // the CI job exists but has not finished
  | { state: "none" }; // no such job for this commit

export interface MergeRequestHostPort {
  /** Optional: the scopes of the token in use, when the host can tell (personal access tokens). */
  tokenScopes?(): Promise<string[] | null>;
  /** Optional: find the CI-built index for the MR's head commit. */
  findIndex?(mr: MergeRequestInfo): Promise<IndexLookup>;
  currentUser(): Promise<Person>;
  /**
   * Projects the user is a member of; `search` narrows them by name or path.
   * `withSize: false` leaves sizes out (null), which GitLab answers much faster.
   * `order: "id"` is the cheapest order for GitLab, for reading every page.
   */
  listProjects(opts: {
    search?: string;
    page?: number;
    perPage?: number;
    order?: ProjectOrder | "id";
    withSize?: boolean;
  }): Promise<Page<ProjectSummary>>;
  getProject(projectPath: string): Promise<ProjectSummary>;
  /** A project's merge requests, with their labels' colours. */
  listMergeRequests(
    projectPath: string,
    opts: { state?: MergeRequestState; search?: string; page?: number; perPage?: number; order?: MergeRequestOrder; filters?: MergeRequestFilters },
  ): Promise<Page<MergeRequestSummary>>;
  /** How many merge requests each state has, with these filters. */
  countMergeRequests?(projectPath: string, filters: MergeRequestFilters): Promise<MergeRequestCounts>;
  /** A group, by its full path. */
  getGroup?(groupPath: string): Promise<GroupSummary>;
  /** The merge requests of every project in a group and its subgroups, like GitLab's group list. */
  listGroupMergeRequests?(
    groupPath: string,
    opts: { state?: MergeRequestState; page?: number; perPage?: number; order?: MergeRequestOrder; filters?: MergeRequestFilters },
  ): Promise<Page<MergeRequestSummary>>;
  /** How many merge requests each state has in a group, with these filters. */
  countGroupMergeRequests?(groupPath: string, filters: MergeRequestFilters): Promise<MergeRequestCounts>;
  /** Labels of a group (its own, its parents' and its subgroups'). */
  listGroupLabels?(groupPath: string): Promise<Label[]>;
  /** Active milestones of a group (and its parents'). */
  listGroupMilestones?(groupPath: string): Promise<Milestone[]>;
  /** Members of a group (direct and inherited), matching `query`. */
  searchGroupMembers?(groupPath: string, query: string): Promise<UserRef[]>;
  /** Branch names of the project matching `query`. */
  searchBranches?(projectPath: string, query: string): Promise<string[]>;
  /** Whether the project has a branch of exactly this name. */
  branchExists?(projectPath: string, branch: string): Promise<boolean>;
  /** What merging `source` into `target` would bring (from where they part). */
  compareBranches?(projectPath: string, source: string, target: string): Promise<BranchComparison>;
  /** Open a merge request; answers its number. */
  createMergeRequest?(projectPath: string, mr: NewMergeRequest): Promise<{ iid: number; webUrl: string }>;
  /** The pipeline of a merge request's head commit, or null when there is none. */
  getPipeline?(projectPath: string, iid: number): Promise<Pipeline | null>;
  /** Labels a project's merge requests can have (its own and its groups'). */
  listLabels?(projectPath: string): Promise<Label[]>;
  /** People who can be assignees or reviewers, matching `query`. */
  searchMembers?(projectPath: string, query: string): Promise<UserRef[]>;
  /** Everyone taking part in a merge request (author, commenters, assignees, reviewers...). */
  listParticipants?(projectPath: string, iid: number): Promise<UserRef[]>;
  /** The signed-in user, with their id (to assign themselves). */
  currentUserRef?(): Promise<UserRef>;
  /** Milestones a merge request of the project can have (its own and its groups'). */
  listMilestones?(projectPath: string): Promise<Milestone[]>;
  /** Turn notifications about the merge request on or off for the signed-in user; answers the new setting. */
  setSubscribed?(projectPath: string, iid: number, on: boolean): Promise<boolean>;
  /** Ask a reviewer to review again (after new changes). */
  rereview?(projectPath: string, iid: number, userId: number): Promise<void>;
  /** Set labels, assignees, reviewers or the milestone. */
  updateMergeRequest?(mr: MergeRequestInfo, edit: MergeRequestEdit): Promise<MergeRequestPeople>;
  getMergeRequest(projectPath: string, iid: number): Promise<MergeRequestInfo>;
  listDiscussions(projectPath: string, iid: number): Promise<ReviewDiscussion[]>;
  /**
   * Everything that happened to the merge request besides comments (commits added, labels,
   * reviewers, approvals, closed, merged...), oldest first.
   */
  listActivity?(projectPath: string, iid: number): Promise<ActivityEvent[]>;
  /** Start a thread. A comment of quick actions only raises QuickActionsOnlyError (they were run). */
  createDiscussion(mr: MergeRequestInfo, comment: NewComment): Promise<ReviewDiscussion>;
  /** Answer a thread. A comment of quick actions only raises QuickActionsOnlyError (they were run). */
  reply(projectPath: string, iid: number, discussionId: string, body: string): Promise<ReviewNote>;
  /**
   * Post a comment on the whole merge request where the host runs its quick actions and
   * says what they did. `noteId` is the comment kept, null when it held only quick actions.
   */
  postNote?(projectPath: string, iid: number, body: string): Promise<{ noteId: number | null; actions: QuickActionsResult | null }>;
  /** Issues of the project matching `query` (by words in the title; a number finds that issue too). */
  searchIssues?(projectPath: string, query: string): Promise<IssueRef[]>;
  /** Change the text of a comment (only its author may). */
  editNote?(projectPath: string, iid: number, noteId: number, body: string): Promise<ReviewNote>;
  /** Upload a file to attach to a comment; answers how to link to it. */
  uploadFile?(projectPath: string, name: string, type: string, bytes: Uint8Array): Promise<UploadedFile>;
  /** Delete a comment (its author, or a maintainer). */
  deleteNote?(projectPath: string, iid: number, noteId: number): Promise<void>;
  /** Give (`on`) or take back the signed-in user's reaction; answers the comment's reactions after. */
  setAward?(projectPath: string, iid: number, noteId: number, name: string, on: boolean): Promise<Award[]>;
  /** Resolve or reopen a thread. */
  resolveDiscussion?(projectPath: string, iid: number, discussionId: string, resolved: boolean): Promise<ReviewDiscussion>;
  /** Whether the merge request can be merged now. */
  getMergeState?(projectPath: string, iid: number): Promise<MergeState>;
  /** Merge (or set to merge when the pipeline succeeds). */
  merge?(projectPath: string, iid: number, opts: MergeOptions): Promise<MergeState>;
  /** Stop an auto-merge that was set. */
  cancelAutoMerge?(projectPath: string, iid: number): Promise<MergeState>;
  /** The reviewers and where each one's review stands. */
  reviewerStates?(projectPath: string, iid: number): Promise<ReviewerState[]>;
  /**
   * Post `body` as a review that requests changes. `applied`: whether GitLab now
   * shows the user as requesting changes (older GitLab only posts the comment).
   */
  requestChanges?(mr: MergeRequestInfo, body: string): Promise<{ applied: boolean }>;
  /**
   * The open merge requests stacked with this one, bottom (next to the default
   * branch) first, this one included. Just this one when it isn't stacked.
   */
  listStack?(mr: MergeRequestInfo): Promise<StackEntry[]>;
  /** The signed-in user's pending comments (their review so far). */
  listDrafts?(projectPath: string, iid: number): Promise<DraftNote[]>;
  /** Add a pending comment; a line the host can't attach one to raises PositionRejectedError. */
  createDraft?(mr: MergeRequestInfo, draft: NewDraft): Promise<DraftNote>;
  editDraft?(projectPath: string, iid: number, id: number, body: string): Promise<DraftNote>;
  deleteDraft?(projectPath: string, iid: number, id: number): Promise<void>;
  /**
   * Post every pending comment at once, with `body` (when given) as a summary, and end the
   * review: "comment" marks the user as having reviewed, "approve" approves too, and
   * "request_changes" blocks merging. `applied`: whether the host took the verdict (older
   * GitLab only posts the comments).
   */
  submitReview?(mr: MergeRequestInfo, review: { body?: string; verdict: ReviewVerdict }): Promise<{ applied: boolean }>;
  getApprovals(projectPath: string, iid: number): Promise<Approvals>;
  approve(mr: MergeRequestInfo): Promise<Approvals>;
  unapprove(mr: MergeRequestInfo): Promise<Approvals>;
}

/** Progress of a long step, for showing to the user. */
export interface Progress {
  step: string; // e.g. "Downloading code (first time for this project)"
  percent: number | null; // 0-100 when known
  detail: string; // e.g. "Receiving objects 45% · 12.3 MiB"
}

/** Keeps a local git copy of a project so the existing git-based analysis can run on it. */
export interface RepoCachePort {
  /** Make sure the MR's base and head commits are available; returns the git directory. */
  prepare(mr: MergeRequestInfo, token: string, onProgress?: (p: Progress) => void): Promise<string>;
  /**
   * Files that conflict when the MR's head is merged into its target branch as it
   * is now; null when that can't be worked out (code not downloaded, old git).
   */
  conflicts?(mr: MergeRequestInfo, token: string): Promise<string[] | null>;
  /**
   * Who last changed each line of a file (`git blame`): on the "new" side at the MR's
   * head, on the "old" side where the change starts from (the merge base). Null when
   * the code isn't downloaded yet.
   */
  blame?(mr: MergeRequestInfo, side: "old" | "new", path: string): Promise<FileBlame | null>;
  /**
   * How one file changed since a reviewer last viewed it: from the head commit they
   * viewed (`since.head`) to the merge request's head now. Null when that commit
   * can't be had any more.
   */
  changesSince?(mr: MergeRequestInfo, token: string, since: ViewedAt, path: string): Promise<ChangesSince | null>;
  /**
   * The text of a file at a commit of the project (asked for by id when it isn't here);
   * null when the code isn't downloaded, or the commit or the file can't be had.
   */
  fileAt?(mr: MergeRequestInfo, token: string, sha: string, path: string): Promise<string | null>;
}

/** The commits a review was at when a file was marked as viewed. */
export interface ViewedAt {
  head: string;
  /** The base then; when it differs from now (a rebase), the target branch's own changes are left out. */
  base?: string;
}

/** A file's changes since it was viewed. */
export interface ChangesSince {
  /** The whole file now, with what changed since then marked; null when the file is the same as then. */
  view: FileView | null;
  /** Changed, but not as text (an image, say), so there are no lines to show. */
  binary?: boolean;
  /**
   * When the branch was rebased since: true when the target branch's changes could be
   * left out, false when they couldn't (they are shown too). Absent when there was no rebase.
   */
  rebased?: boolean;
}

/** The commit that last changed some lines of a file. */
export interface BlameCommit {
  sha: string;
  author: string;
  /** When it was written (the author's time), in seconds since 1970. */
  time: number;
  /** The first line of its message. */
  summary: string;
}

/** `git blame` of one file at one commit. */
export interface FileBlame {
  /** Each commit once. */
  commits: BlameCommit[];
  /** For each line of the file (line 1 first), its commit's index in `commits`; -1 when git said nothing. */
  lines: number[];
}

/**
 * What a user marked as viewed: id (e.g. "file:src/a.ts") -> the version of its
 * change they saw. A mark only counts while the change still has that version,
 * so a later push that changes the file again clears it. Marks saved with the
 * commits the review was at read "version@head@base", so the page can show what
 * changed since.
 */
export type ViewedMarks = Record<string, string>;

/** Remembers what each user marked as viewed in a merge request. */
export interface ReviewProgressPort {
  getViewed(user: string, projectPath: string, iid: number): Promise<ViewedMarks>;
  /** `version` is the version being marked as viewed, or null to remove the mark. */
  setViewed(user: string, projectPath: string, iid: number, id: string, version: string | null): Promise<ViewedMarks>;
}
