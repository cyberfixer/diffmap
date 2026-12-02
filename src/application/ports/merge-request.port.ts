/**
 * What diffmap needs from GitLab to review a merge request: the projects and
 * merge requests a person can see, a merge request's details, its comment
 * threads, and approvals. Language-neutral.
 */

export interface Person {
  name: string;
  username: string;
}

export interface MergeRequestInfo {
  projectPath: string; // e.g. "team/api"
  iid: number; // the number shown as !42
  title: string;
  webUrl: string;
  state: string; // opened | merged | closed | locked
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
}

/** A merge request in a project's list. */
export interface MergeRequestSummary {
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
}

/** One page of a longer list. */
export interface Page<T> {
  items: T[];
  page: number;
  hasMore: boolean;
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
}

export interface ReviewNote {
  id: number;
  author: Person;
  body: string;
  createdAt: string;
}

export interface ReviewDiscussion {
  id: string;
  resolved: boolean;
  position: LinePosition | null; // null for general MR comments
  notes: ReviewNote[];
}

export interface Approvals {
  userHasApproved: boolean;
  userCanApprove: boolean;
  approvedBy: Person[];
}

export interface NewComment {
  body: string;
  position?: LinePosition; // omit for a general MR comment
}

/** Raised when the host refuses a line or file comment (e.g. the line is not part of the diff). */
export class PositionRejectedError extends Error {}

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
  /** Projects the user is a member of, most recently active first; `search` narrows them by name or path. */
  listProjects(opts: { search?: string; page?: number; perPage?: number }): Promise<Page<ProjectSummary>>;
  getProject(projectPath: string): Promise<ProjectSummary>;
  /** A project's merge requests, most recently updated first. */
  listMergeRequests(
    projectPath: string,
    opts: { state?: MergeRequestState; search?: string; page?: number; perPage?: number },
  ): Promise<Page<MergeRequestSummary>>;
  getMergeRequest(projectPath: string, iid: number): Promise<MergeRequestInfo>;
  listDiscussions(projectPath: string, iid: number): Promise<ReviewDiscussion[]>;
  createDiscussion(mr: MergeRequestInfo, comment: NewComment): Promise<ReviewDiscussion>;
  reply(projectPath: string, iid: number, discussionId: string, body: string): Promise<ReviewNote>;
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
}

/**
 * What a user marked as viewed: id (e.g. "file:src/a.ts") -> the version of its
 * change they saw. A mark only counts while the change still has that version,
 * so a later push that changes the file again clears it.
 */
export type ViewedMarks = Record<string, string>;

/** Remembers what each user marked as viewed in a merge request. */
export interface ReviewProgressPort {
  getViewed(user: string, projectPath: string, iid: number): Promise<ViewedMarks>;
  /** `version` is the version being marked as viewed, or null to remove the mark. */
  setViewed(user: string, projectPath: string, iid: number, id: string, version: string | null): Promise<ViewedMarks>;
}
