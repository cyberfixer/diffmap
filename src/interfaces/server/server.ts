import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { fontFile, fontsCss } from "./fonts.js";
import { describeReport, readReport, reportsText, type LinkReport, type StoredReport } from "../../application/link-report.js";
import {
  HostError,
  formatBytes,
  RepoTooBigError,
  type Label,
  type LinePosition,
  type MergeRequestEdit,
  type MergeRequestOrder,
  type MergeRequestState,
  type Milestone,
  type MergeRequestSummary,
  type Pipeline,
  type ProjectOrder,
  type ProjectSummary,
  type MergeRequestHostPort,
  type ReviewProgressPort,
  type UserRef,
  type MergeRequestFilters,
  type Page,
} from "../../application/ports/merge-request.port.js";
import type { ReviewMergeRequestUseCase } from "../../application/use-cases/review-merge-request.js";
import type { AnalysisResult } from "../../domain/analysis-result.js";
import { folderView } from "../../application/project-tree.js";
import { mapLimit } from "../../application/map-limit.js";
import type { SyntaxHighlighterPort } from "../../application/ports/syntax-highlighter.port.js";
import { pkcePair, type OAuthTokens } from "../../infrastructure/gitlab/gitlab-oauth.js";
import { changesSinceHtml, renderHtml } from "../html/render-html.js";
import { PER_PAGE, hasFilters, readFilters, readPerPage, withMe } from "./mr-filters.js";
import type { ServerConfig } from "./config.js";
import { errorPage, mergeRequestsPage, projectsPage, signInPage } from "./pages.js";
import { newMergeRequestPage, pickProjectPage } from "./new-mr-page.js";
import { dashboardPage, type DashboardData } from "./dashboard-page.js";
import { repoNameOf, type RepoCacheUsage } from "../../infrastructure/git/git-repo-cache.js";
import { SessionStore, type Session } from "./sessions.js";
import type { HostProfile } from "./host-profile.js";
import { redactSecrets, sensitiveValues } from "./safe-log.js";
import { FAVICON_SVG } from "../html/theme.js";

export interface OAuthPort {
  authorizeUrl(state: string, challenge: string): string;
  exchange(code: string, verifier: string): Promise<OAuthTokens>;
  refresh(refreshToken: string): Promise<OAuthTokens>;
}

export interface AppDeps {
  config: ServerConfig;
  /** Sign-in through a GitLab OAuth application; absent in view mode (personal tokens instead). */
  oauth?: OAuthPort;
  /** A GitLab client acting with the given (refreshing) token. */
  hostFor: (token: () => Promise<string>) => MergeRequestHostPort;
  review: ReviewMergeRequestUseCase;
  /** Where each user's "viewed" marks are kept. */
  viewed: ReviewProgressPort;
  highlighters?: SyntaxHighlighterPort[];
  sessions?: SessionStore;
  log?: (msg: string) => void;
  /** For the dashboard: how busy the analysis workers are. */
  workers?: () => { running: number; waiting: number; max: number; memoryMb: number };
  /** For the dashboard: the room the projects' code takes on disk. */
  storage?: () => Promise<RepoCacheUsage>;
  /** For the dashboard: delete one project's code from disk, by its name in `storage`; false when there is none. */
  removeCode?: (name: string) => Promise<boolean>;
  /** How profile pictures are fetched (tests pass a fake). */
  fetchImpl?: typeof fetch;
  /** Where log lines are kept so they outlive a restart (the dashboard shows them). */
  logStore?: { recent(n: number): { at: number; text: string }[]; append(entry: { at: number; text: string }): void };
  /** Reviewers' reports of wrong or missing usages (shapes only, no code); none: reporting is off. */
  reports?: { add(r: LinkReport): StoredReport; list(): StoredReport[]; clear(): void };
  /** diffmap's version, named in the reports' text. */
  version?: string;
}

const COOKIE = "diffmap_session";
const MR_API = /^\/api\/(.+?)\/-\/merge_requests\/(\d+)\/(discussions|approve|unapprove|viewed|since|code|status|labels|members|milestones|details|issues|merge_requests|discussions\/([^/]+)\/notes)$/;
/** What the comment box suggests as you type (GET): issues for #, merge requests for !. */
const LOOKUPS = ["labels", "members", "milestones", "issues", "merge_requests"];
/** Merging, requesting changes, and what the Overview shows about them (the stack, reviewers, conflicts). */
const REVIEW_API = /^\/api\/(.+?)\/-\/merge_requests\/(\d+)\/(merge|cancel_auto_merge|request_changes|review|state|conflicts|blame|subscribe|rereview)$/;
/** The signed-in user's pending comments: GET the list, POST one, PUT (edit) or DELETE one. */
const DRAFT_API = /^\/api\/(.+?)\/-\/merge_requests\/(\d+)\/drafts(?:\/(\d+))?$/;
const VERDICTS = ["comment", "approve", "request_changes"] as const;
/** One comment (PUT: edit, DELETE: delete, POST …/award: react), or one thread (POST …/resolve). */
const NOTE_API = /^\/api\/(.+?)\/-\/merge_requests\/(\d+)\/(?:notes\/(\d+)(\/award)?|discussions\/([^/]+)\/resolve)$/;
/** GitLab's emoji names, e.g. "thumbsup", "+1", "white_check_mark". */
const EMOJI_NAME = /^[a-z0-9_+-]{1,64}$/;
/** Approvals and pipelines of a page of merge requests, asked for by the list after it shows. */
const MR_SUMMARY_API = /^\/api\/(.+?)\/-\/merge_requests\/summary$/;
/** What the list's search bar asks for: counts for the tabs, people and branches to suggest. */
const MR_LIST_API = /^\/api\/(.+?)\/-\/merge_requests\/(counts|users|branches)$/;
/** Open a new merge request (POST). */
const CREATE_API = /^\/api\/(.+?)\/-\/merge_requests$/;
/** A branch name as a form gives it: one line, not too long. */
const branchName = (v: unknown): string | null =>
  typeof v === "string" && v.trim() && v.length <= 255 && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : null;
/** The same for a group's list of merge requests. */
const GROUP_LIST_API = /^\/api\/groups\/(.+?)\/-\/merge_requests\/(counts|users|branches)$/;
const MAX_BODY = 64 * 1024;
/** A file attached to a comment (POST: the file's bytes as the body, its name in X-File-Name). */
const UPLOAD_API = /^\/api\/(.+?)\/-\/merge_requests\/(\d+)\/uploads$/;
/**
 * The biggest file diffmap passes on to GitLab: GitLab's own default limit. A GitLab whose
 * admins raised theirs still gets at most this from diffmap; one with a lower limit says so (413).
 */
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const decodePath = (p: string): string => p.split("/").map(decodeURIComponent).join("/");
const encodePath = (p: string): string => p.split("/").map(encodeURIComponent).join("/");

/** Only same-site paths may be used as a place to return to after sign-in. */
const safeReturn = (p: string | null): string => (p && p.startsWith("/") && !p.startsWith("//") ? p : "/");

/** Find the project and number of a merge request in a pasted link or path (e.g. ".../-/merge_requests/42"). */
export function parseReviewLink(input: string, host: HostProfile): { projectPath: string; number: number } | null {
  let path = input.trim();
  try {
    path = new URL(path).pathname;
  } catch {
    /* not a full URL: treat it as a path */
  }
  return host.parsePath(path.replace(/^\/?/, "/"));
}

/**
 * Find the project in a pasted link to any of its pages on GitLab, e.g.
 * "https://gitlab.company.com/team/api" or ".../team/api/-/tree/main". Only full
 * links count, so plain words stay a search.
 */
export function parseProjectLink(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const path = url.pathname.split("/-/")[0].replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  if (!path.includes("/")) return null; // a project is always group/project
  try {
    return path.split("/").map(decodeURIComponent).join("/");
  } catch {
    return null;
  }
}

/**
 * A pasted link to a group on GitLab, as diffmap's page for it: its merge requests
 * ("…/groups/team/-/merge_requests") or the group ("…/groups/team"). Only full links count.
 */
export function parseGroupLink(input: string, host: HostProfile): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const path = url.pathname.replace(/\/+$/, "");
  const list = host.parseGroupListPath(path);
  if (list) return host.groupListPathFor(list) + url.search;
  const group = host.parseGroupPath(path);
  return group ? host.groupPathFor(group) : null;
}

/** A positive page number from the query (1 when missing or wrong). */
const pageOf = (v: string | null): number => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : 1;
};

/** A full commit id. */
const SHA = /^[0-9a-f]{40,64}$/;

const STATES: MergeRequestState[] = ["opened", "merged", "closed", "all"];

/** The folder pages are built from all of a person's projects, read 100 at a time up to this many pages. */
const MAX_PROJECT_PAGES = 20;
/** That list is used as is for this long... */
const PROJECTS_FRESH_MS = 2 * 60_000;
/** ...and up to this old while a fresh one is read in the background. */
const PROJECTS_STALE_MS = 30 * 60_000;
/** Sizes and labels are kept this long per session. */
const DETAILS_TTL_MS = 10 * 60_000;

/** Profile pictures: how many are kept in memory, for how long, and how big one may be. */
const AVATAR_MAX = 1000;
const AVATAR_TTL_MS = 24 * 3600_000;
const AVATAR_FAIL_TTL_MS = 10 * 60_000;
const AVATAR_MAX_BYTES = 1024 * 1024;
/** Picture types served; SVG is left out, as it can carry script. */
const AVATAR_TYPES = /^image\/(png|jpeg|gif|webp)$/;

/**
 * Where to fetch a profile picture GitLab gave, or null when diffmap won't. Only
 * two kinds: pictures uploaded to GitLab (always fetched from GITLAB_URL, whatever
 * host GitLab wrote, so it also works when GitLab knows itself by another name)
 * and Gravatar's.
 */
export function avatarFetchUrl(src: string, gitlabUrl: string): string | null {
  let u: URL;
  try {
    u = new URL(src, gitlabUrl);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (/^(www\.|secure\.)?gravatar\.com$/i.test(u.hostname) && u.pathname.startsWith("/avatar/")) {
    return `https://secure.gravatar.com${u.pathname}${u.search}`;
  }
  if (!u.pathname.startsWith("/uploads/") || u.pathname.includes("..")) return null;
  return `${gitlabUrl.replace(/\/$/, "")}${u.pathname}${u.search}`;
}

const PROJECT_ORDERS: ProjectOrder[] = ["name", "activity"];
const MR_ORDERS: MergeRequestOrder[] = ["updated", "updated_asc", "created", "created_asc", "title", "title_desc"];
const SORT_COOKIES = { projects: "diffmap_sort_projects", mrs: "diffmap_sort_mrs" } as const;

/** A list of ids from a JSON body, or undefined when the field is left out. */
function readIds(v: unknown, name: string): number[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 100 || !v.every((x) => Number.isInteger(x) && x > 0)) throw new HttpError(400, `${name} must be a list of user ids.`);
  return v as number[];
}

/**
 * The project's merge requests for `!` in a comment: matching words of the title, and the
 * one of that number when `q` is one (first). Most recently updated first, any state.
 */
async function findMergeRequests(
  client: MergeRequestHostPort,
  projectPath: string,
  q: string,
): Promise<{ iid: number; title: string; state: string; draft: boolean }[]> {
  const n = /^\d+$/.test(q) ? Number(q) : 0;
  const [exact, page] = await Promise.all([
    n ? client.getMergeRequest(projectPath, n).catch(() => null) : null,
    client.listMergeRequests(projectPath, { state: "all", perPage: 10, ...(q ? { search: q } : {}) }),
  ]);
  const all = [...(exact ? [exact] : []), ...page.items.filter((m) => m.iid !== exact?.iid)];
  return all.slice(0, 10).map((m) => ({ iid: m.iid, title: m.title, state: m.state, draft: !!m.draft }));
}

function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** A small HTML form body (application/x-www-form-urlencoded). */
async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/x-www-form-urlencoded")) {
    throw new HttpError(415, "Expected a form.");
  }
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 8 * 1024) throw new HttpError(413, "Too long.");
    chunks.push(c as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

/** Scopes a personal access token needs in view mode (either the read pair, or the broad api scope). */
function missingScopes(scopes: string[]): string[] {
  if (scopes.includes("api")) return [];
  return ["read_api", "read_repository"].filter((s) => !scopes.includes(s));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) {
    throw new HttpError(415, "Expected a JSON body.");
  }
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "Comment is too long.");
    chunks.push(c as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Body is not valid JSON.");
  }
}

/**
 * A file name from the browser, made safe to pass on: what follows the last folder
 * separator, without control characters, at most 200 characters (its extension kept).
 * Null when nothing usable is left.
 */
export function uploadName(raw: string): string | null {
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return null;
  }
  name = name.split(/[/\\]/).pop()!.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!name || name === "." || name === "..") return null;
  if (name.length > 200) {
    const ext = /\.[\w-]{1,16}$/.exec(name)?.[0] ?? "";
    name = name.slice(0, 200 - ext.length) + ext;
  }
  return name;
}

/** A media type like "image/png" (parameters dropped), or a generic one when it isn't one. */
const mediaType = (v: string | undefined): string => {
  const t = (v ?? "").split(";")[0].trim().toLowerCase();
  return /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/.test(t) ? t : "application/octet-stream";
};

const tooBig = () => new HttpError(413, `The file is too big: diffmap attaches files up to ${formatBytes(UPLOAD_MAX_BYTES)}.`);

/**
 * The raw body of an upload, refused (413) as soon as it passes `max` bytes. The stream is
 * left open when it is refused, so the answer still reaches the browser.
 */
async function readUpload(req: IncomingMessage, max: number): Promise<Buffer> {
  if (Number(req.headers["content-length"]) > max) throw tooBig();
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req.iterator({ destroyOnReturn: false })) {
    size += (c as Buffer).length;
    if (size > max) throw tooBig();
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

function readPosition(v: unknown): LinePosition | undefined {
  if (v === undefined || v === null) return undefined;
  const p = v as Record<string, unknown>;
  const line = (x: unknown) => (x === null || x === undefined ? null : Number.isInteger(x) && (x as number) > 0 ? (x as number) : NaN);
  const oldLine = line(p.oldLine);
  const newLine = line(p.newLine);
  // Both lines null is a comment on the file as a whole.
  if (typeof p.path !== "string" || !p.path || Number.isNaN(oldLine) || Number.isNaN(newLine)) {
    throw new HttpError(400, "Invalid line position.");
  }
  return { path: p.path, oldLine, newLine };
}

/**
 * Of a person's own open merge requests, the ones that wait on them: a reviewer requested
 * changes, or threads that block merging are unresolved. GitLab's list can't be filtered by
 * either, so each one's reviewers are asked for (a few at a time); the order is kept.
 */
async function narrowToWaiting(
  client: MergeRequestHostPort,
  list: Page<MergeRequestSummary>,
  projectPath?: string,
): Promise<Page<MergeRequestSummary> & { partial?: boolean }> {
  const keep = new Set<MergeRequestSummary>();
  await mapLimit(list.items, 6, async (m) => {
    if (m.state !== "opened") return;
    const states = client.reviewerStates ? await client.reviewerStates(m.projectPath ?? projectPath ?? "", m.iid).catch(() => []) : [];
    const by = states.filter((r) => r.state === "requested_changes").map((r) => r.user.name);
    m.changesRequestedBy = by;
    if (by.length || m.unresolved) keep.add(m);
  });
  return { items: list.items.filter((m) => keep.has(m)), page: 1, hasMore: false, ...(list.hasMore ? { partial: true } : {}) };
}

/** What a list asks GitLab for: "waiting on me" looks through one page of the person's open ones. */
const waitingAsk = <T extends { state: MergeRequestState; page: number; perPage?: number }>(ask: T, f: MergeRequestFilters): T =>
  f.waitingOnMe ? { ...ask, state: "opened", page: 1, perPage: 100 } : ask;

/** The diffmap web service: sign-in with the code host, review maps, comments and approvals. */
export function createApp(deps: AppDeps): Server {
  const { config } = deps;
  const host = config.host;
  const sessions = deps.sessions ?? new SessionStore();
  // Every log line goes through redactSecrets: no query string or sign-in code is ever written.
  const write = deps.log ?? ((m: string) => console.log(m));
  // The newest lines are also kept for the dashboard (already without secrets).
  // Lines from before a restart come back from the log file.
  const recentLog: { at: number; text: string }[] = deps.logStore?.recent(200) ?? [];
  const log = (m: string, values: string[] = []) => {
    const text = redactSecrets(m, values);
    const entry = { at: Date.now(), text };
    recentLog.push(entry);
    if (recentLog.length > 200) recentLog.splice(0, recentLog.length - 200);
    deps.logStore?.append(entry);
    write(text);
  };
  // Marks where one run of the service ends and the next begins.
  if (deps.logStore) log(`diffmap started: ${host.name} ${config.hostUrl}, ${config.mode === "view" || !deps.oauth ? "view-only" : "full"} mode`);
  const startedAt = Date.now();
  const secure = config.publicUrl.startsWith("https://");
  const counters = { mapsOpened: 0, signIns: 0 };
  /** The dashboard names projects and review titles, so it is for the people in ADMIN_USERS only. */
  const isAdmin = (s: Session) => config.adminUsers.includes(s.user.username.toLowerCase());
  const reportsData = () => {
    const cases = deps.reports!.list();
    return { cases: cases.map((c) => ({ ...c, summary: describeReport(c) })), text: reportsText(cases, deps.version ?? "") };
  };
  const dashboardData = async (): Promise<DashboardData> => {
    const memory = process.memoryUsage();
    return {
      now: Date.now(),
      startedAt,
      hostName: host.name,
      hostUrl: config.hostUrl,
      mode: config.mode === "view" || !deps.oauth ? "view" : "full",
      node: process.version,
      memory: { rssBytes: memory.rss, heapBytes: memory.heapUsed },
      signedIn: sessions.size,
      workers: deps.workers?.() ?? null,
      review: deps.review.activity(),
      storage: (await deps.storage?.().catch(() => null)) ?? null,
      counters: { ...counters },
      canDeleteCode: Boolean(deps.removeCode),
      log: recentLog.slice(-100),
      ...(deps.reports ? { reports: reportsData() } : {}),
    };
  };
  /**
   * All projects the session's user is a member of, without sizes (much quicker
   * for GitLab). Pages after the first are read side by side. A list up to
   * PROJECTS_STALE_MS old is shown at once while a fresh one is read behind it.
   */
  const projectLists = new WeakMap<Session, { at: number; list: Promise<{ items: ProjectSummary[]; truncated: boolean }> }>();
  const readAllProjects = async (s: Session) => {
    const client = deps.hostFor(tokenFor(s));
    // By id: the cheapest order for GitLab, and pages read side by side don't shift
    // while someone works (the pages show the list sorted here, by name or activity).
    const first = await client.listProjects({ page: 1, perPage: 100, withSize: false, order: "id" });
    const items = [...first.items];
    if (!first.hasMore) return { items, truncated: false };
    if (first.totalPages) {
      const last = Math.min(first.totalPages, MAX_PROJECT_PAGES);
      const pages = Array.from({ length: last - 1 }, (_, i) => i + 2);
      for (const p of await mapLimit(pages, 4, (page) => client.listProjects({ page, perPage: 100, withSize: false, order: "id" }))) items.push(...p.items);
      return { items, truncated: first.totalPages > MAX_PROJECT_PAGES };
    }
    // GitLab leaves the total out for very long lists: read on until the end.
    for (let page = 2; page <= MAX_PROJECT_PAGES; page++) {
      const p = await client.listProjects({ page, perPage: 100, withSize: false, order: "id" });
      items.push(...p.items);
      if (!p.hasMore) return { items, truncated: false };
    }
    return { items, truncated: true };
  };
  const allProjects = (s: Session) => {
    const kept = projectLists.get(s);
    const age = kept ? Date.now() - kept.at : Infinity;
    if (kept && age < PROJECTS_FRESH_MS) return kept.list;
    const list = readAllProjects(s);
    if (kept && age < PROJECTS_STALE_MS) {
      // Answer with the older list now; use the new one once it has arrived.
      list.then(() => projectLists.set(s, { at: Date.now(), list }), () => {});
      kept.at = Date.now() - PROJECTS_FRESH_MS + 30_000; // don't start another read for 30 s
      return kept.list;
    }
    projectLists.set(s, { at: Date.now(), list });
    list.catch(() => projectLists.delete(s));
    return list;
  };

  /** Project sizes for the folder pages, asked for after the page shows. */
  const sizesBySession = new WeakMap<Session, Map<string, { at: number; bytes: number | null }>>();
  const projectSizes = async (s: Session, paths: string[]): Promise<Record<string, number | null>> => {
    let kept = sizesBySession.get(s);
    if (!kept) sizesBySession.set(s, (kept = new Map()));
    const client = deps.hostFor(tokenFor(s));
    const out: Record<string, number | null> = {};
    await mapLimit(paths, 8, async (path) => {
      const k = kept!.get(path);
      if (k && Date.now() - k.at < DETAILS_TTL_MS) return void (out[path] = k.bytes);
      const bytes = await client.getProject(path).then((p) => p.repositoryBytes, () => null);
      kept!.set(path, { at: Date.now(), bytes });
      out[path] = bytes;
    });
    return out;
  };

  /** A project's labels with their colours, kept for a while per session. */
  const labelsBySession = new WeakMap<Session, Map<string, { at: number; labels: Promise<Label[]> }>>();
  const projectLabels = (s: Session, projectPath: string, fresh = false): Promise<Label[]> => {
    let kept = labelsBySession.get(s);
    if (!kept) labelsBySession.set(s, (kept = new Map()));
    const k = kept.get(projectPath);
    if (k && !fresh && Date.now() - k.at < DETAILS_TTL_MS) return k.labels;
    const client = deps.hostFor(tokenFor(s));
    const labels = client.listLabels ? client.listLabels(projectPath).catch((): Label[] => []) : Promise.resolve([]);
    kept.set(projectPath, { at: Date.now(), labels });
    return labels;
  };
  /** Label names with their colours; a name the project doesn't list gets a plain grey. */
  const withColors = async (s: Session, projectPath: string, names: string[]): Promise<Label[]> => {
    let known = await projectLabels(s, projectPath);
    if (names.some((n) => !known.some((l) => l.name === n))) known = await projectLabels(s, projectPath, true);
    return names.map((n) => known.find((l) => l.name === n) ?? { name: n, color: "#737278", textColor: "#FFFFFF", description: "" });
  };

  /** Profile pictures fetched for the pages, kept for a day (failures for a few minutes). */
  const avatars = new Map<string, { at: number; ok: boolean; type?: string; body?: Buffer; pending?: Promise<void> }>();
  const fetchAvatar = (target: string) => {
    const a = avatars.get(target);
    const ttl = a?.ok ? AVATAR_TTL_MS : AVATAR_FAIL_TTL_MS;
    if (a && (a.pending || Date.now() - a.at < ttl)) return a;
    const entry: { at: number; ok: boolean; type?: string; body?: Buffer; pending?: Promise<void> } = { at: Date.now(), ok: false };
    entry.pending = (async () => {
      try {
        const res = await (deps.fetchImpl ?? fetch)(target, { redirect: "follow", signal: AbortSignal.timeout(5000) });
        const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
        if (!res.ok || !AVATAR_TYPES.test(type)) return;
        const body = Buffer.from(await res.arrayBuffer());
        if (body.length > AVATAR_MAX_BYTES) return;
        Object.assign(entry, { ok: true, type, body });
      } catch {
        /* unreachable or too slow: the page shows initials */
      } finally {
        entry.at = Date.now();
        entry.pending = undefined;
      }
    })();
    avatars.delete(target);
    avatars.set(target, entry);
    if (avatars.size > AVATAR_MAX) avatars.delete(avatars.keys().next().value!);
    return entry;
  };

  /** The order a list is sorted in: from the link, else the last one picked (kept in a cookie). */
  const sortOf = <T extends string>(req: IncomingMessage, url: URL, kind: keyof typeof SORT_COOKIES, allowed: T[]): { order: T; cookie?: string } => {
    const asked = url.searchParams.get("sort");
    const picked = allowed.find((o) => o === asked);
    if (picked) {
      return { order: picked, cookie: `${SORT_COOKIES[kind]}=${picked}; Path=/; SameSite=Lax; Max-Age=${365 * 24 * 3600}${secure ? "; Secure" : ""}` };
    }
    return { order: allowed.find((o) => o === cookies(req)[SORT_COOKIES[kind]]) ?? allowed[0] };
  };

  const refreshing = new WeakMap<Session, Promise<void>>();

  /** The session's access token, refreshed shortly before it expires. */
  const tokenFor = (s: Session) => async (): Promise<string> => {
    if (deps.oauth && s.tokens.refreshToken && s.tokens.expiresAt - Date.now() < 60_000) {
      let p = refreshing.get(s);
      if (!p) {
        p = deps.oauth.refresh(s.tokens.refreshToken).then((t) => {
          s.tokens = t;
        });
        refreshing.set(s, p);
        p.finally(() => refreshing.delete(s)).catch(() => {});
      }
      await p;
    }
    return s.tokens.accessToken;
  };

  const send = (res: ServerResponse, status: number, body: string, type = "text/html; charset=utf-8", extra: Record<string, string | string[]> = {}) => {
    const headers: Record<string, string | string[]> = {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
        "font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
      ...extra,
    };
    sendBody(res, status, Buffer.from(body), headers);
  };
  /**
   * Compressed when the browser takes it and it is worth it: a review page of a big merge request
   * is megabytes of HTML, a tenth of that compressed. Brotli at a fast level, else gzip.
   */
  const sendBody = (res: ServerResponse, status: number, body: Buffer, headers: Record<string, string | string[]>) => {
    const accept = String(res.req?.headers["accept-encoding"] ?? "");
    const enc = body.length < 1024 ? null : /\bbr\b/.test(accept) ? "br" : /\bgzip\b/.test(accept) ? "gzip" : null;
    if (!enc) {
      res.writeHead(status, headers);
      return void res.end(body);
    }
    const done = (err: Error | null, out: Buffer) => {
      if (res.writableEnded) return;
      if (err) {
        res.writeHead(status, headers);
        return void res.end(body);
      }
      res.writeHead(status, { ...headers, "Content-Encoding": enc, Vary: "Accept-Encoding", "Content-Length": String(out.length) });
      res.end(out);
    };
    if (enc === "br") brotliCompress(body, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: body.length } }, done);
    else gzip(body, { level: 6 }, done);
  };
  const json = (res: ServerResponse, status: number, data: unknown) => send(res, status, JSON.stringify(data), "application/json");
  const redirect = (res: ServerResponse, to: string, extra: Record<string, string | string[]> = {}) => {
    res.writeHead(302, { Location: to, "Cache-Control": "no-store", ...extra });
    res.end();
  };
  const cookie = (value: string, maxAge: number) =>
    `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", config.publicUrl);
    const path = url.pathname;
    const method = req.method ?? "GET";
    const session = sessions.get(cookies(req)[COOKIE]);
    const loginUrl = (returnTo: string) => `/auth/login?returnTo=${encodeURIComponent(returnTo)}`;

    if (method === "GET" && path === "/healthz") return send(res, 200, "ok", "text/plain");
    // The tab icon (also at /favicon.ico, which browsers and bookmarks ask for by themselves).
    if (method === "GET" && (path === "/favicon.svg" || path === "/favicon.ico")) {
      return sendBody(res, 200, Buffer.from(FAVICON_SVG), {
        "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      });
    }
    // The page fonts, from diffmap itself (no wait on Google): the stylesheet for a day, the files for a year.
    if (method === "GET" && path === "/fonts/fonts.css") {
      return sendBody(res, 200, Buffer.from(fontsCss()), {
        "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff",
      });
    }
    if (method === "GET" && path.startsWith("/fonts/")) {
      const file = fontFile(path.slice("/fonts/".length));
      if (!file) return send(res, 404, "", "text/plain");
      res.writeHead(200, {
        "Content-Type": "font/woff2", "Content-Length": String(file.length),
        "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff",
      });
      return void res.end(file);
    }

    const viewOnly = config.mode === "view" || !deps.oauth;

    // ── view mode: sign in with your own personal access token ──
    if (viewOnly && method === "GET" && (path === "/auth/login" || path === "/auth/callback")) {
      return send(res, 200, signInPage(host, safeReturn(url.searchParams.get("returnTo")), "view"));
    }
    if (viewOnly && method === "POST" && path === "/auth/token") {
      const origin = req.headers.origin;
      if (origin && origin !== new URL(config.publicUrl).origin) throw new HttpError(403, "Request from another site refused.");
      const form = await readForm(req);
      const returnTo = safeReturn(form.get("returnTo"));
      const token = (form.get("token") ?? "").trim();
      const retry = (msg: string) => send(res, 400, signInPage(host, returnTo, "view", msg));
      if (!/^[\w.-]{10,200}$/.test(token)) return retry(`That doesn't look like a ${host.name} access token.`);
      const client = deps.hostFor(async () => token);
      let user;
      try {
        user = await client.currentUser();
      } catch (err) {
        if (err instanceof HostError && (err.status === 401 || err.status === 403)) {
          return retry(`${host.name} did not accept this token. Check that it is not expired or revoked.`);
        }
        throw err;
      }
      const scopes = await client.tokenScopes?.();
      const missing = scopes ? missingScopes(scopes) : [];
      if (missing.length) return retry(`This token is missing the scope${missing.length > 1 ? "s" : ""} ${missing.join(" and ")}.`);
      // Kept in memory only, like OAuth tokens; never refreshed (it is the user's own token).
      const s = sessions.create(user, { accessToken: token, refreshToken: null, expiresAt: Number.MAX_SAFE_INTEGER });
      counters.signIns++;
      log(`sign-in (view mode): @${user.username}`);
      return redirect(res, returnTo, { "Set-Cookie": cookie(s.id, 7 * 24 * 3600) });
    }

    // ── sign-in through the host's OAuth application ──
    if (method === "GET" && path === "/auth/login" && deps.oauth) {
      const { verifier, challenge } = pkcePair();
      const state = sessions.startLogin(verifier, safeReturn(url.searchParams.get("returnTo")));
      return redirect(res, deps.oauth.authorizeUrl(state, challenge));
    }
    if (method === "GET" && path === "/auth/callback" && deps.oauth) {
      if (url.searchParams.get("error")) {
        return send(res, 403, errorPage("Sign-in cancelled", url.searchParams.get("error_description") ?? `${host.name} did not sign you in.`));
      }
      const pending = sessions.finishLogin(url.searchParams.get("state") ?? "");
      const code = url.searchParams.get("code");
      if (!pending || !code) return send(res, 400, errorPage("Sign-in expired", "Please try signing in again."));
      const tokens = await deps.oauth.exchange(code, pending.verifier);
      const user = await deps.hostFor(async () => tokens.accessToken).currentUser();
      const s = sessions.create(user, tokens);
      counters.signIns++;
      log(`sign-in: @${user.username}`);
      return redirect(res, pending.returnTo, { "Set-Cookie": cookie(s.id, 7 * 24 * 3600) });
    }
    if (method === "POST" && path === "/auth/logout") {
      sessions.delete(session?.id);
      return redirect(res, "/", { "Set-Cookie": cookie("", 0) });
    }

    // ── pages ──
    if (method === "GET" && path === "/") {
      if (!session) return send(res, 200, signInPage(host, "/", viewOnly ? "view" : "full"));
      const q = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
      // One box for both: a pasted link opens it, anything else searches the projects.
      const link = q ? parseReviewLink(q, host) : null;
      if (link) return redirect(res, host.pathFor(link.projectPath, link.number));
      const groupLink = q ? parseGroupLink(q, host) : null;
      if (groupLink) return redirect(res, groupLink);
      const project = q ? parseProjectLink(q) : null;
      if (project) return redirect(res, host.projectPathFor(project));
      const { order, cookie: sortCookie } = sortOf(req, url, "projects", PROJECT_ORDERS);
      const extra: Record<string, string> = sortCookie ? { "Set-Cookie": sortCookie } : {};
      const common = { user: session.user, host, search: q, order, maxRepoBytes: deps.review.sizeLimit, admin: isAdmin(session) };
      if (q) {
        const results = await deps.hostFor(tokenFor(session)).listProjects({ search: q, page: pageOf(url.searchParams.get("page")), order });
        return send(res, 200, projectsPage({ ...common, results }), undefined, extra);
      }
      const { items, truncated } = await allProjects(session);
      const folder = folderView(items, "", order)!;
      return send(res, 200, projectsPage({ ...common, folder, folderPage: pageOf(url.searchParams.get("page")), truncated }), undefined, extra);
    }
    if (method === "GET" && path === "/avatar") {
      if (!session) return send(res, 401, "", "text/plain");
      const target = avatarFetchUrl(url.searchParams.get("src") ?? "", config.hostUrl);
      if (!target) return send(res, 400, "", "text/plain");
      const a = fetchAvatar(target);
      if (a.pending) await a.pending;
      if (!a.ok || !a.body) return send(res, 404, "", "text/plain");
      res.writeHead(200, {
        "Content-Type": a.type!,
        "Content-Length": String(a.body.length),
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      });
      return void res.end(a.body);
    }
    if (method === "GET" && path === "/api/projects/sizes") {
      if (!session) return json(res, 401, { error: "Not signed in." });
      const paths = [...new Set(url.searchParams.getAll("p").filter(Boolean))].slice(0, 60);
      return json(res, 200, { sizes: await projectSizes(session, paths) });
    }
    // A group's "New merge request": pick one of its projects first.
    const groupNew = method === "GET" ? host.parseGroupNewPath(path) : null;
    if (groupNew !== null) {
      if (!session) return redirect(res, loginUrl(path));
      if (viewOnly) throw new HttpError(403, `This diffmap is view-only: open new ${host.reviewName}s in ${host.name}.`);
      const client = deps.hostFor(tokenFor(session));
      const [g, { items }] = await Promise.all([
        client.getGroup
          ? client.getGroup(groupNew).catch((err: unknown) => {
              if (err instanceof HostError && err.status === 404) throw new HttpError(404, `There is no group ${groupNew} that you can see.`);
              throw err;
            })
          : { path: groupNew, name: groupNew.split("/").pop()!, fullName: groupNew.split("/").join(" / ") },
        allProjects(session),
      ]);
      if (g.path !== groupNew) return redirect(res, `${host.groupListPathFor(g.path)}/new`);
      const projects = items
        .filter((p) => p.path.startsWith(`${g.path}/`))
        .sort((a, b) => a.path.localeCompare(b.path, undefined, { sensitivity: "base" }));
      return send(res, 200, pickProjectPage({ user: session.user, host, group: g, projects, admin: isAdmin(session) }));
    }
    const groupList = method === "GET" ? host.parseGroupListPath(path) : null;
    if (groupList !== null) {
      if (!session) return redirect(res, loginUrl(path + url.search));
      const client = deps.hostFor(tokenFor(session));
      if (!client.getGroup || !client.listGroupMergeRequests) throw new HttpError(501, `Lists of a group's ${host.reviewName}s are not available.`);
      const state = STATES.find((s) => s === url.searchParams.get("state")) ?? "opened";
      const { order, cookie: sortCookie } = sortOf(req, url, "mrs", MR_ORDERS);
      const filters = readFilters(url.searchParams);
      const perPage = readPerPage(url.searchParams);
      const ask = waitingAsk({
        state,
        order,
        page: pageOf(url.searchParams.get("page")),
        ...(perPage !== PER_PAGE[0] ? { perPage } : {}),
        ...(hasFilters(filters) ? { filters: withMe(filters, session.user.username) } : {}),
      }, filters);
      const [g, listed, labels, milestones, members] = await Promise.all([
        client.getGroup(groupList).catch((err: unknown) => {
          if (err instanceof HostError && err.status === 404) throw new HttpError(404, `There is no group ${groupList} that you can see.`);
          throw err;
        }),
        client.listGroupMergeRequests(groupList, ask).catch((err: unknown) => {
          if (hasFilters(filters) && err instanceof HostError && err.status === 400) return { items: [], page: 1, hasMore: false, refused: true };
          throw err;
        }),
        client.listGroupLabels ? client.listGroupLabels(groupList).catch((): Label[] => []) : [],
        client.listGroupMilestones ? client.listGroupMilestones(groupList).catch((): Milestone[] => []) : [],
        client.searchGroupMembers ? client.searchGroupMembers(groupList, "").catch((): UserRef[] => []) : [],
      ]);
      // GitLab also finds a group by other letter case; show the real one.
      if (g.path !== groupList) return redirect(res, host.groupListPathFor(g.path) + url.search);
      const mergeRequests = filters.waitingOnMe && !("refused" in listed) ? await narrowToWaiting(client, listed) : listed;
      return send(
        res,
        200,
        mergeRequestsPage({
          user: session.user, host, group: g, state: ask.state, order, mergeRequests, maxRepoBytes: deps.review.sizeLimit, admin: isAdmin(session),
          filters, perPage, choices: { labels, milestones, members }, canCreate: !viewOnly,
          ...("refused" in mergeRequests ? { refused: true } : {}),
          ...("partial" in mergeRequests && mergeRequests.partial ? { partial: true } : {}),
        }),
        undefined,
        sortCookie ? { "Set-Cookie": sortCookie } : {},
      );
    }
    const group = method === "GET" ? host.parseGroupPath(path) : null;
    if (group !== null) {
      if (!session) return redirect(res, loginUrl(path));
      const { order, cookie: sortCookie } = sortOf(req, url, "projects", PROJECT_ORDERS);
      const { items, truncated } = await allProjects(session);
      const folder = folderView(items, group, order);
      if (!folder) {
        // GitLab paths ignore letter case; go to the real spelling.
        const lower = group.toLowerCase() + "/";
        const match = items.find((p) => p.path.toLowerCase().startsWith(lower));
        if (match) return redirect(res, host.groupPathFor(match.path.slice(0, group.length)));
        throw new HttpError(404, `There is no group ${group} with a project of yours in it.`);
      }
      return send(
        res,
        200,
        projectsPage({
          user: session.user, host, search: "", order, folder, folderPage: pageOf(url.searchParams.get("page")), truncated,
          maxRepoBytes: deps.review.sizeLimit, admin: isAdmin(session),
        }),
        undefined,
        sortCookie ? { "Set-Cookie": sortCookie } : {},
      );
    }
    if (method === "GET" && (path === "/dashboard" || path === "/api/dashboard")) {
      const isApi = path === "/api/dashboard";
      if (!session) return isApi ? json(res, 401, { error: "Not signed in." }) : redirect(res, loginUrl(path));
      if (!isAdmin(session)) {
        const why = `The dashboard is for the people who run this diffmap. To open it, @${session.user.username} must be listed in ADMIN_USERS.`;
        return isApi ? json(res, 403, { error: why }) : send(res, 403, errorPage("Not for this account", why));
      }
      const data = await dashboardData();
      return isApi ? json(res, 200, data) : send(res, 200, dashboardPage(data, host.refPrefix));
    }
    // A reviewer's report of a wrong or missing usage: only its shape is kept (see link-report).
    if (method === "POST" && path === "/api/reports") {
      if (!session) return json(res, 401, { error: "Not signed in." });
      if (!deps.reports) return json(res, 501, { error: "Reporting is not available on this diffmap." });
      const report = readReport(await readJson(req));
      if (!report) throw new HttpError(400, "Not a report.");
      const stored = deps.reports.add(report);
      log(`report: ${report.kind} usage, ${report.target.ext}${stored.count > 1 ? ` (×${stored.count})` : ""}`);
      return json(res, 200, { ok: true, count: stored.count });
    }
    // Delete one project's code from disk; it is downloaded again when someone next opens it.
    if (method === "POST" && path === "/api/dashboard/code/delete") {
      if (!session) return json(res, 401, { error: "Not signed in." });
      if (!isAdmin(session)) return json(res, 403, { error: "Only the people in ADMIN_USERS can delete code from disk." });
      if (!deps.removeCode) return json(res, 501, { error: "This service can't delete code from disk." });
      const body = await readJson(req); // JSON only, so another site can't send it from a form
      const name = typeof body.name === "string" ? body.name : "";
      if (!name || name.length > 300) throw new HttpError(400, "Expected { name }.");
      const ofIt = (projectPath: string) => repoNameOf(projectPath) === name;
      if (deps.review.busy(ofIt)) {
        return json(res, 409, { error: `${name} is being downloaded or analysed right now. Try again when it has finished.` });
      }
      if (!(await deps.removeCode(name))) return json(res, 404, { error: `There is no code of ${name} on disk (any more).` });
      const forgotten = deps.review.forget(ofIt);
      log(`code deleted from disk: ${name} by @${session.user.username}${forgotten ? ` (${forgotten} analysis${forgotten === 1 ? "" : "es"} forgotten)` : ""}`);
      return json(res, 200, { ok: true, dashboard: await dashboardData() });
    }
    if (method === "POST" && path === "/api/reports/clear") {
      if (!session) return json(res, 401, { error: "Not signed in." });
      if (!isAdmin(session)) return json(res, 403, { error: "Only the people in ADMIN_USERS can clear the reports." });
      await readJson(req);
      deps.reports?.clear();
      log(`reports cleared by @${session.user.username}`);
      return json(res, 200, { ok: true });
    }
    if (method === "GET" && path === "/go") {
      // Older links to the start page's form: the start page now takes links and searches alike.
      const q = url.searchParams.get("url") ?? "";
      return redirect(res, q ? `/?${new URLSearchParams({ q })}` : "/");
    }

    const groupApi = method === "GET" ? path.match(GROUP_LIST_API) : null;
    if (groupApi) {
      if (!session) return json(res, 401, { error: "Not signed in." });
      const groupPath = decodePath(groupApi[1]);
      const client = deps.hostFor(tokenFor(session));
      const q = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
      if (groupApi[2] === "counts") {
        // "Waiting on me" is narrowed by diffmap after GitLab answers: GitLab can't count it.
        if (!client.countGroupMergeRequests || readFilters(url.searchParams).waitingOnMe) return json(res, 200, { counts: null });
        const counts = await client.countGroupMergeRequests(groupPath, withMe(readFilters(url.searchParams), session.user.username)).catch(() => null);
        return json(res, 200, { counts });
      }
      if (groupApi[2] === "users") {
        if (!client.searchGroupMembers) return json(res, 200, { users: [] });
        return json(res, 200, { users: await client.searchGroupMembers(groupPath, q).catch((): UserRef[] => []) });
      }
      // A group has no branches of its own: a branch is typed in full.
      return json(res, 200, { branches: [] });
    }
    const listApi = method === "GET" ? path.match(MR_LIST_API) : null;
    if (listApi) {
      if (!session) return json(res, 401, { error: "Not signed in." });
      const projectPath = decodePath(listApi[1]);
      const client = deps.hostFor(tokenFor(session));
      const q = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
      if (listApi[2] === "counts") {
        if (!client.countMergeRequests || readFilters(url.searchParams).waitingOnMe) return json(res, 200, { counts: null });
        const counts = await client.countMergeRequests(projectPath, withMe(readFilters(url.searchParams), session.user.username)).catch(() => null);
        return json(res, 200, { counts });
      }
      if (listApi[2] === "users") {
        if (!client.searchMembers) return json(res, 200, { users: [] });
        return json(res, 200, { users: await client.searchMembers(projectPath, q) });
      }
      if (!client.searchBranches) return json(res, 200, { branches: [] });
      return json(res, 200, { branches: await client.searchBranches(projectPath, q).catch((): string[] => []) });
    }

    const summary = method === "GET" ? path.match(MR_SUMMARY_API) : null;
    if (summary) {
      if (!session) return json(res, 401, { error: "Not signed in." });
      const projectPath = decodePath(summary[1]);
      const iids = [...new Set((url.searchParams.get("iids") ?? "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 50);
      const client = deps.hostFor(tokenFor(session));
      // ?ask=: the open ones, whose reviewers' requests for changes are shown too.
      const ask = new Set((url.searchParams.get("ask") ?? "").split(",").map(Number));
      const items: Record<number, {
        approvals: { count: number; required: number; left: number } | null;
        pipeline: Pipeline | null;
        changesRequestedBy?: string[];
      }> = {};
      await mapLimit(iids, 6, async (iid) => {
        const [a, pipeline, reviewers] = await Promise.all([
          client.getApprovals(projectPath, iid).catch(() => null),
          client.getPipeline ? client.getPipeline(projectPath, iid).catch(() => null) : null,
          ask.has(iid) && client.reviewerStates ? client.reviewerStates(projectPath, iid).catch(() => null) : null,
        ]);
        const asking = reviewers?.filter((r) => r.state === "requested_changes").map((r) => r.user.name);
        items[iid] = {
          approvals: a ? { count: a.approvedBy.length, required: a.required ?? 0, left: a.left ?? 0 } : null,
          pipeline,
          ...(asking?.length ? { changesRequestedBy: asking } : {}),
        };
      });
      return json(res, 200, { items });
    }

    const api = path.match(MR_API);
    if (api && method === "GET" && LOOKUPS.includes(api[3])) {
      if (!session) return json(res, 401, { error: "Not signed in." });
      const projectPath = decodePath(api[1]);
      const client = deps.hostFor(tokenFor(session));
      if (api[3] === "labels") return json(res, 200, { labels: await projectLabels(session, projectPath) });
      if (api[3] === "milestones") {
        if (!client.listMilestones) throw new HttpError(501, "Not available.");
        return json(res, 200, { milestones: await client.listMilestones(projectPath) });
      }
      const q = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
      if (api[3] === "issues") {
        if (!client.searchIssues) throw new HttpError(501, "Not available.");
        return json(res, 200, { issues: await client.searchIssues(projectPath, q) });
      }
      if (api[3] === "merge_requests") return json(res, 200, { mergeRequests: await findMergeRequests(client, projectPath, q) });
      if (!client.searchMembers) throw new HttpError(501, "Not available.");
      return json(res, 200, { users: await client.searchMembers(projectPath, q) });
    }
    if (api && method === "GET" && api[3] === "details") {
      // What quick actions may have changed: the page shows it again after a comment that held some.
      if (!session) return json(res, 401, { error: "Not signed in." });
      const client = deps.hostFor(tokenFor(session));
      const mr = await client.getMergeRequest(decodePath(api[1]), Number(api[2]));
      const [labels, approvals] = await Promise.all([
        withColors(session, mr.projectPath, mr.labels ?? []),
        client.getApprovals(mr.projectPath, mr.iid).catch(() => null),
      ]);
      return json(res, 200, {
        title: mr.title, draft: !!mr.draft, state: mr.state, targetBranch: mr.targetBranch,
        labels, assignees: mr.assignees ?? [], reviewers: mr.reviewers ?? [], milestone: mr.milestone ?? null, approvals,
      });
    }
    if (api && method === "GET" && api[3] === "since") {
      if (!session) return json(res, 401, { error: "Not signed in." });
      const file = url.searchParams.get("path") ?? "";
      const head = url.searchParams.get("head") ?? "";
      const base = url.searchParams.get("base") ?? "";
      if (!file || file.length > 4096 || !SHA.test(head) || (base && !SHA.test(base))) throw new HttpError(400, "Expected path, head and maybe base.");
      const token = tokenFor(session);
      const since = await deps.review.changesSince(deps.hostFor(token), await token(), decodePath(api[1]), Number(api[2]), { head, ...(base ? { base } : {}) }, file);
      if (!since) return json(res, 200, { unavailable: true });
      const lines = since.view?.lines ?? [];
      return json(res, 200, {
        html: since.view ? changesSinceHtml(since.view, deps.highlighters ?? []) : "",
        add: lines.filter((l) => l.type === "add").length,
        del: lines.filter((l) => l.type === "del").length,
        ...(since.binary ? { binary: true } : {}),
        ...(since.rebased !== undefined ? { rebased: since.rebased } : {}),
      });
    }
    if (api && method === "GET" && api[3] === "discussions") {
      // What an open page polls for: the threads and the activity now, and the head, so it can say a push came.
      if (!session) return json(res, 401, { error: "Not signed in." });
      const client = deps.hostFor(tokenFor(session));
      const mr = await client.getMergeRequest(decodePath(api[1]), Number(api[2]));
      const [discussions, activity] = await Promise.all([
        deps.review.discussions(client, mr),
        // null: not known (the page keeps what it has).
        client.listActivity ? client.listActivity(mr.projectPath, mr.iid).catch(() => null) : null,
      ]);
      return json(res, 200, { headSha: mr.diffRefs.headSha, discussions, activity });
    }
    if (api && method === "GET" && api[3] === "code") {
      // The code an outdated comment was written on: a few lines of a file at an earlier version.
      if (!session) return json(res, 401, { error: "Not signed in." });
      const sha = url.searchParams.get("sha") ?? "";
      const file = url.searchParams.get("path") ?? "";
      const line = Number(url.searchParams.get("line"));
      if (!SHA.test(sha) || !file || file.length > 4096 || file.includes("\0") || !Number.isInteger(line) || line < 1) {
        throw new HttpError(400, "Expected sha, path and line.");
      }
      const token = tokenFor(session);
      const code = await deps.review.codeAt(deps.hostFor(token), await token(), decodePath(api[1]), Number(api[2]), { sha, path: file, line, above: 3 });
      return json(res, 200, code ?? { unavailable: true });
    }
    if (api && method === "GET" && api[3] === "status") {
      if (!session) return json(res, 401, { error: "Not signed in." });
      const token = tokenFor(session);
      return json(res, 200, await deps.review.progress(deps.hostFor(token), await token(), decodePath(api[1]), Number(api[2])));
    }
    if (api && method === "POST" && api[3] !== "status") {
      if (!session) return json(res, 401, { error: "Not signed in." });
      const projectPath = decodePath(api[1]);
      const iid = Number(api[2]);
      const host = deps.hostFor(tokenFor(session));
      const body = await readJson(req);
      if (api[3] === "viewed") {
        const { id, rev, viewed: on, head, base } = body;
        // A mark needs the version of the change that was viewed; removing one does not.
        if (typeof id !== "string" || !id || typeof on !== "boolean" || (on && (typeof rev !== "string" || !rev || rev.includes("@")))) {
          throw new HttpError(400, "Expected { id, rev, viewed }.");
        }
        // The commits the page showed, so it can later show what changed since.
        const at = typeof head === "string" && SHA.test(head) ? `@${head}${typeof base === "string" && SHA.test(base) ? `@${base}` : ""}` : "";
        const mr = await host.getMergeRequest(projectPath, iid); // checks access, gives the canonical path
        const viewed = await deps.viewed.setViewed(session.user.username, mr.projectPath, iid, id, on ? `${rev}${at}` : null);
        return json(res, 200, { viewed });
      }
      if (viewOnly) throw new HttpError(403, "View-only mode: comments and approvals are turned off.");
      if (api[3] === "details") {
        if (!host.updateMergeRequest) throw new HttpError(501, "Not available.");
        const edit: MergeRequestEdit = {};
        if (body.labels !== undefined) {
          if (!Array.isArray(body.labels) || body.labels.length > 100 || !body.labels.every((l) => typeof l === "string" && l && !l.includes(","))) {
            throw new HttpError(400, "labels must be a list of label names.");
          }
          edit.labels = body.labels as string[];
        }
        edit.assigneeIds = readIds(body.assigneeIds, "assigneeIds");
        edit.reviewerIds = readIds(body.reviewerIds, "reviewerIds");
        if (body.milestoneId !== undefined) {
          if (body.milestoneId !== null && !(Number.isInteger(body.milestoneId) && (body.milestoneId as number) > 0)) {
            throw new HttpError(400, "milestoneId must be a milestone id, or null for none.");
          }
          edit.milestoneId = body.milestoneId as number | null;
        }
        const mr = await host.getMergeRequest(projectPath, iid);
        // "Assign yourself": add the signed-in user to the assignees or reviewers there are now.
        if (body.assignSelf === "assignees" || body.assignSelf === "reviewers") {
          if (!host.currentUserRef) throw new HttpError(501, "Not available.");
          const me = await host.currentUserRef();
          const now = (body.assignSelf === "assignees" ? mr.assignees : mr.reviewers) ?? [];
          const ids = [...new Set([...now.map((u) => u.id), me.id])];
          if (body.assignSelf === "assignees") edit.assigneeIds = ids;
          else edit.reviewerIds = ids;
        }
        const people = await host.updateMergeRequest(mr, edit);
        log(`details: ${mr.projectPath}!${iid} by @${session.user.username}`);
        return json(res, 200, { ...people, labels: await withColors(session, mr.projectPath, people.labels) });
      }
      if ([...LOOKUPS, "status", "since", "code"].includes(api[3])) throw new HttpError(405, "Use GET.");
      if (api[3] === "approve" || api[3] === "unapprove") {
        return json(res, 200, await deps.review.setApproval(host, projectPath, iid, api[3] === "approve"));
      }
      const text = typeof body.body === "string" ? body.body.trim() : "";
      if (!text) throw new HttpError(400, "The comment is empty.");
      if (api[4]) {
        // The reply; with quick actions, what they did too (no reply is kept for quick actions only).
        const r = await deps.review.reply(host, projectPath, iid, decodeURIComponent(api[4]), text);
        if (!r.note) return json(res, 200, { actions: r.actions });
        return json(res, 201, r.actions ? { ...r.note, actions: r.actions } : r.note);
      }
      const position = readPosition(body.position);
      const code = typeof body.code === "string" ? body.code.slice(0, 2000) : undefined;
      // Lines from files outside the diff can never carry a diff comment on the host.
      const general = body.outside === true;
      return json(res, 201, await deps.review.comment(host, projectPath, iid, { body: text, position, code, general }));
    }

    const reviewApi = path.match(REVIEW_API);
    if (reviewApi) {
      if (!session) return json(res, 401, { error: "Not signed in." });
      const projectPath = decodePath(reviewApi[1]);
      const iid = Number(reviewApi[2]);
      const token = tokenFor(session);
      const client = deps.hostFor(token);
      const what = reviewApi[3];
      if (what === "blame") {
        if (method !== "GET") throw new HttpError(405, "Use GET.");
        const file = url.searchParams.get("path") ?? "";
        const side = url.searchParams.get("side") === "old" ? "old" : "new";
        if (!file || file.length > 4096 || file.includes("\0")) throw new HttpError(400, "Expected ?path=<file>&side=old|new.");
        const blame = await deps.review.blame(client, projectPath, iid, file, side);
        if (!blame) throw new HttpError(409, "No blame for this file yet: its code may still be downloading.");
        return json(res, 200, blame);
      }
      if (what === "state" || what === "conflicts") {
        if (method !== "GET") throw new HttpError(405, "Use GET.");
        if (what === "conflicts") {
          return json(res, 200, { files: await deps.review.conflicts(client, await token(), projectPath, iid).catch(() => null) });
        }
        // Each part on its own: one GitLab can't answer must not hide the others.
        // The page already has the stack when it came with it (?stack=0).
        const withStack = url.searchParams.get("stack") !== "0";
        const mr = withStack ? await client.getMergeRequest(projectPath, iid) : null;
        const [merge, reviewers, stack] = await Promise.all([
          client.getMergeState ? client.getMergeState(mr?.projectPath ?? projectPath, iid).catch(() => null) : null,
          client.reviewerStates ? client.reviewerStates(mr?.projectPath ?? projectPath, iid).catch(() => null) : null,
          mr && client.listStack ? client.listStack(mr).catch(() => null) : null,
        ]);
        return json(res, 200, { merge, reviewers, ...(withStack ? { stack } : {}) });
      }
      if (method !== "POST") throw new HttpError(405, "Use POST.");
      if (viewOnly) throw new HttpError(403, "View-only mode: comments and approvals are turned off.");
      const body = await readJson(req);
      const mr = await client.getMergeRequest(projectPath, iid);
      const who = `${mr.projectPath}!${iid} by @${session.user.username}`;
      if (what === "subscribe") {
        if (!client.setSubscribed) throw new HttpError(501, "Not available.");
        if (typeof body.on !== "boolean") throw new HttpError(400, "Expected { on }.");
        return json(res, 200, { subscribed: await client.setSubscribed(mr.projectPath, iid, body.on) });
      }
      if (what === "rereview") {
        if (!client.rereview) throw new HttpError(501, "Not available.");
        if (!(Number.isInteger(body.userId) && (body.userId as number) > 0)) throw new HttpError(400, "Expected { userId }.");
        await client.rereview(mr.projectPath, iid, body.userId as number);
        log(`re-request review: ${who}`);
        const reviewers = client.reviewerStates ? await client.reviewerStates(mr.projectPath, iid).catch(() => null) : null;
        return json(res, 200, { reviewers });
      }
      if (what === "merge") {
        if (!client.merge) throw new HttpError(501, "Not available.");
        if (typeof body.sha !== "string" || !/^[0-9a-f]{7,64}$/.test(body.sha)) throw new HttpError(400, "Expected the head commit (sha).");
        const flag = (k: string) => body[k] === true;
        const merge = await client.merge(mr.projectPath, iid, {
          sha: body.sha,
          squash: flag("squash"),
          removeSourceBranch: flag("removeSourceBranch"),
          whenPipelineSucceeds: flag("whenPipelineSucceeds"),
        });
        log(`${flag("whenPipelineSucceeds") ? "auto-merge" : "merge"}: ${who}`);
        return json(res, 200, { merge });
      }
      if (what === "cancel_auto_merge") {
        if (!client.cancelAutoMerge) throw new HttpError(501, "Not available.");
        const merge = await client.cancelAutoMerge(mr.projectPath, iid);
        log(`cancel auto-merge: ${who}`);
        return json(res, 200, { merge });
      }
      if (what === "review") {
        // Submit the review: every pending comment at once, with a summary and a verdict.
        if (!client.submitReview) throw new HttpError(501, "Not available.");
        const verdict = VERDICTS.find((v) => v === body.verdict);
        if (!verdict) throw new HttpError(400, "Expected { verdict: comment | approve | request_changes }.");
        if (body.body !== undefined && typeof body.body !== "string") throw new HttpError(400, "body must be text.");
        const text = typeof body.body === "string" ? body.body.trim() : "";
        const pending = client.listDrafts ? await client.listDrafts(mr.projectPath, iid) : [];
        if (!pending.length && !text && verdict !== "approve") throw new HttpError(400, "There is nothing to submit: add a comment or a summary.");
        const { applied } = await client.submitReview(mr, { ...(text ? { body: text } : {}), verdict });
        log(`review (${verdict}, ${pending.length} pending): ${who}${applied ? "" : " (comments only)"}`);
        const [discussions, approvals, reviewers] = await Promise.all([
          deps.review.discussions(client, mr),
          client.getApprovals(mr.projectPath, iid),
          client.reviewerStates ? client.reviewerStates(mr.projectPath, iid).catch(() => null) : null,
        ]);
        return json(res, 200, { applied, discussions, approvals, reviewers });
      }
      // request_changes
      if (!client.requestChanges) throw new HttpError(501, "Not available.");
      const text = typeof body.body === "string" ? body.body.trim() : "";
      if (!text) throw new HttpError(400, "Say what needs to change.");
      const { applied } = await client.requestChanges(mr, text);
      log(`request changes: ${who}${applied ? "" : " (comment only)"}`);
      const [discussions, approvals, reviewers] = await Promise.all([
        deps.review.discussions(client, mr),
        client.getApprovals(mr.projectPath, iid),
        client.reviewerStates ? client.reviewerStates(mr.projectPath, iid).catch(() => null) : null,
      ]);
      // The new comment: the latest of this user's with this text.
      const discussion = [...discussions].reverse().find((d) => d.notes.some((n) => n.author.username === session.user.username && n.body.trim() === text)) ?? null;
      return json(res, 200, { applied, discussion, approvals, reviewers });
    }

    const draftApi = path.match(DRAFT_API);
    if (draftApi) {
      if (!session) return json(res, 401, { error: "Not signed in." });
      if (viewOnly) throw new HttpError(403, "View-only mode: comments and approvals are turned off.");
      const projectPath = decodePath(draftApi[1]);
      const iid = Number(draftApi[2]);
      const client = deps.hostFor(tokenFor(session));
      if (!client.listDrafts || !client.createDraft || !client.editDraft || !client.deleteDraft) throw new HttpError(501, "Not available.");
      const id = draftApi[3] ? Number(draftApi[3]) : null;
      if (id === null && method === "GET") return json(res, 200, { drafts: await client.listDrafts(projectPath, iid) });
      const body = await readJson(req); // JSON only, so other sites can't send these from a form
      const text = typeof body.body === "string" ? body.body.trim() : "";
      if (id === null) {
        if (method !== "POST") throw new HttpError(405, "Use GET or POST.");
        if (!text) throw new HttpError(400, "The comment is empty.");
        if (body.discussionId !== undefined && (typeof body.discussionId !== "string" || !/^[0-9a-f]{1,64}$/i.test(body.discussionId))) {
          throw new HttpError(400, "discussionId must be a thread's id.");
        }
        const made = await deps.review.draft(client, projectPath, iid, {
          body: text,
          position: readPosition(body.position),
          ...(typeof body.code === "string" ? { code: body.code.slice(0, 2000) } : {}),
          general: body.outside === true,
          ...(body.discussionId ? { discussionId: body.discussionId as string } : {}),
          resolve: body.resolve === true,
        });
        return json(res, 201, made);
      }
      if (method === "PUT") {
        if (!text) throw new HttpError(400, "The comment is empty.");
        return json(res, 200, await client.editDraft(projectPath, iid, id, text));
      }
      if (method === "DELETE") {
        await client.deleteDraft(projectPath, iid, id);
        return json(res, 200, { deleted: true });
      }
      throw new HttpError(405, "Use PUT or DELETE.");
    }

    // ── a file attached to a comment, passed on to GitLab ──
    const upload = path.match(UPLOAD_API);
    if (upload) {
      if (!session) return json(res, 401, { error: "Not signed in." });
      if (method !== "POST") throw new HttpError(405, "Use POST.");
      if (viewOnly) throw new HttpError(403, "View-only mode: comments and approvals are turned off.");
      // The body is the file itself, so the JSON check that keeps other sites out of the other
      // routes doesn't apply. This custom header does it instead: a form on another site can't
      // set one, and a script there can't either without a CORS preflight, which diffmap never allows.
      const rawName = req.headers["x-file-name"];
      if (typeof rawName !== "string") throw new HttpError(400, "Expected the file's name in X-File-Name.");
      const name = uploadName(rawName);
      if (!name) throw new HttpError(400, "That file name can't be used.");
      if (Number(req.headers["content-length"]) > UPLOAD_MAX_BYTES) throw tooBig(); // before asking GitLab anything
      const client = deps.hostFor(tokenFor(session));
      if (!client.uploadFile) throw new HttpError(501, "Not available.");
      const mr = await client.getMergeRequest(decodePath(upload[1]), Number(upload[2])); // checks access, gives the canonical path
      const bytes = await readUpload(req, UPLOAD_MAX_BYTES);
      if (!bytes.length) throw new HttpError(400, "The file is empty.");
      const file = await client.uploadFile(mr.projectPath, name, mediaType(req.headers["content-type"]), bytes);
      log(`upload: ${mr.projectPath}!${mr.iid} by @${session.user.username} (${formatBytes(bytes.length)})`);
      return json(res, 201, { alt: file.alt, url: file.url, markdown: file.markdown });
    }

    const noteApi = path.match(NOTE_API);
    if (noteApi) {
      if (!session) return json(res, 401, { error: "Not signed in." });
      if (viewOnly) throw new HttpError(403, "View-only mode: comments and approvals are turned off.");
      const projectPath = decodePath(noteApi[1]);
      const iid = Number(noteApi[2]);
      const client = deps.hostFor(tokenFor(session));
      /** GitLab refusing (someone else's comment, a locked thread) says so, not "no such project". */
      const refused = (what: string) => (err: unknown): never => {
        if (err instanceof HostError && (err.status === 403 || err.status === 404)) {
          throw new HttpError(403, `${host.name} didn't let you ${what}. It may have been deleted, or your account isn't allowed to.`);
        }
        throw err;
      };
      const body = await readJson(req); // JSON only, so other sites can't send these from a form
      const who = `${projectPath}!${iid} by @${session.user.username}`;
      if (noteApi[5]) {
        if (method !== "POST") throw new HttpError(405, "Use POST.");
        if (typeof body.resolved !== "boolean") throw new HttpError(400, "Expected { resolved }.");
        if (!client.resolveDiscussion) throw new HttpError(501, "Not available.");
        const d = await client.resolveDiscussion(projectPath, iid, decodeURIComponent(noteApi[5]), body.resolved).catch(refused("change this thread"));
        log(`${body.resolved ? "resolve" : "reopen"}: ${who}`);
        return json(res, 200, { resolved: d.resolved });
      }
      const noteId = Number(noteApi[3]);
      if (noteApi[4]) {
        if (method !== "POST") throw new HttpError(405, "Use POST.");
        if (typeof body.name !== "string" || !EMOJI_NAME.test(body.name) || typeof body.on !== "boolean") {
          throw new HttpError(400, "Expected { name, on }.");
        }
        if (!client.setAward) throw new HttpError(501, "Not available.");
        return json(res, 200, { awards: await client.setAward(projectPath, iid, noteId, body.name, body.on).catch(refused("react to this comment")) });
      }
      if (method === "PUT") {
        const text = typeof body.body === "string" ? body.body.trim() : "";
        if (!text) throw new HttpError(400, "The comment is empty.");
        if (!client.editNote) throw new HttpError(501, "Not available.");
        const note = await client.editNote(projectPath, iid, noteId, text).catch(refused("edit this comment"));
        log(`edit comment: ${who}`);
        return json(res, 200, note);
      }
      if (method === "DELETE") {
        if (!client.deleteNote) throw new HttpError(501, "Not available.");
        await client.deleteNote(projectPath, iid, noteId).catch(refused("delete this comment"));
        log(`delete comment: ${who}`);
        return json(res, 200, { deleted: true });
      }
      throw new HttpError(405, "Use PUT or DELETE.");
    }

    // "New merge request": pick the branches, then fill in the form, as in GitLab.
    const newOf = method === "GET" && !path.startsWith("/api/") ? host.parseNewPath(path) : null;
    if (newOf) {
      if (!session) return redirect(res, loginUrl(path + url.search));
      if (viewOnly) throw new HttpError(403, `This diffmap is view-only: open new ${host.reviewName}s in ${host.name}.`);
      const client = deps.hostFor(tokenFor(session));
      if (!client.createMergeRequest || !client.compareBranches) throw new HttpError(501, `Opening ${host.reviewName}s is not available.`);
      const project = await client.getProject(newOf);
      if (project.path !== newOf) return redirect(res, host.newPathFor(project.path) + url.search.replace(/^\?$/, ""));
      const p = url.searchParams;
      const source = branchName(p.get("merge_request[source_branch]") ?? p.get("source_branch")) ?? "";
      const target = branchName(p.get("merge_request[target_branch]") ?? p.get("target_branch")) ?? project.defaultBranch ?? "";
      const common = { user: session.user, host, project, admin: isAdmin(session), source, target };
      if (!source || !target || p.has("change")) return send(res, 200, newMergeRequestPage(common));
      if (source === target) return send(res, 200, newMergeRequestPage({ ...common, error: "Pick two different branches: the source is merged into the target." }));
      const [hasSource, hasTarget] = await Promise.all(
        [source, target].map((b) => (client.branchExists ? client.branchExists(project.path, b) : Promise.resolve(true))),
      );
      const missing = [!hasSource ? source : "", !hasTarget ? target : ""].filter(Boolean);
      if (missing.length) {
        const error = missing.length === 2
          ? `There are no branches ${missing[0]} and ${missing[1]} in ${project.path}.`
          : `There is no branch ${missing[0]} in ${project.path}.`;
        return send(res, 200, newMergeRequestPage({ ...common, error }));
      }
      const [compare, open, labels, milestones, members, me] = await Promise.all([
        client.compareBranches(project.path, source, target),
        client
          .listMergeRequests(project.path, { state: "opened", perPage: 20, filters: { sourceBranch: source, targetBranch: target } })
          .catch(() => ({ items: [] as MergeRequestSummary[], page: 1, hasMore: false })),
        projectLabels(session, project.path),
        client.listMilestones ? client.listMilestones(project.path).catch((): Milestone[] => []) : [],
        client.searchMembers ? client.searchMembers(project.path, "").catch((): UserRef[] => []) : [],
        client.currentUserRef ? client.currentUserRef().catch(() => null) : null,
      ]);
      const existing = open.items.find((m) => m.sourceBranch === source && m.targetBranch === target);
      return send(res, 200, newMergeRequestPage({ ...common, compare, ...(existing ? { existing } : {}), choices: { labels, milestones, members }, me }));
    }
    const create = method === "POST" ? path.match(CREATE_API) : null;
    if (create) {
      if (!session) return json(res, 401, { error: "Not signed in." });
      if (viewOnly) throw new HttpError(403, `View-only mode: open new ${host.reviewName}s in ${host.name}.`);
      const client = deps.hostFor(tokenFor(session));
      if (!client.createMergeRequest) throw new HttpError(501, "Not available.");
      const projectPath = decodePath(create[1]);
      const body = await readJson(req);
      const sourceBranch = branchName(body.sourceBranch);
      const targetBranch = branchName(body.targetBranch);
      const title = typeof body.title === "string" ? body.title.replace(/[\r\n]+/g, " ").trim() : "";
      if (!sourceBranch || !targetBranch) throw new HttpError(400, "Expected sourceBranch and targetBranch.");
      if (sourceBranch === targetBranch) throw new HttpError(400, "Pick two different branches.");
      if (!title || title.length > 255) throw new HttpError(400, "Give it a title (up to 255 characters).");
      if (body.description !== undefined && typeof body.description !== "string") throw new HttpError(400, "description must be text.");
      if (body.labels !== undefined && (!Array.isArray(body.labels) || body.labels.length > 100 || !body.labels.every((l) => typeof l === "string" && l && !l.includes(",")))) {
        throw new HttpError(400, "labels must be a list of label names.");
      }
      if (body.milestoneId !== undefined && body.milestoneId !== null && !(Number.isInteger(body.milestoneId) && (body.milestoneId as number) > 0)) {
        throw new HttpError(400, "milestoneId must be a milestone id, or null for none.");
      }
      for (const k of ["draft", "removeSourceBranch", "squash"] as const) {
        if (body[k] !== undefined && typeof body[k] !== "boolean") throw new HttpError(400, `${k} must be true or false.`);
      }
      try {
        const made = await client.createMergeRequest(projectPath, {
          sourceBranch, targetBranch, title,
          ...(body.description ? { description: body.description as string } : {}),
          ...(body.draft ? { draft: true } : {}),
          ...(readIds(body.assigneeIds, "assigneeIds") ? { assigneeIds: readIds(body.assigneeIds, "assigneeIds") } : {}),
          ...(readIds(body.reviewerIds, "reviewerIds") ? { reviewerIds: readIds(body.reviewerIds, "reviewerIds") } : {}),
          ...(body.labels ? { labels: body.labels as string[] } : {}),
          ...(body.milestoneId ? { milestoneId: body.milestoneId as number } : {}),
          ...(typeof body.removeSourceBranch === "boolean" ? { removeSourceBranch: body.removeSourceBranch } : {}),
          ...(typeof body.squash === "boolean" ? { squash: body.squash } : {}),
        });
        log(`new merge request: ${projectPath}!${made.iid} by @${session.user.username}`);
        return json(res, 200, { iid: made.iid, path: host.pathFor(projectPath, made.iid) });
      } catch (err) {
        if (!(err instanceof HostError)) throw err;
        // GitLab: "Another open merge request already exists for this source branch: !42".
        if (err.status === 409) {
          const n = err.message.match(/!(\d+)/);
          return json(res, 409, {
            error: `There is already an open ${host.reviewName} for ${sourceBranch}${n ? ` (${host.refPrefix}${n[1]})` : ""}.`,
            ...(n ? { existing: host.pathFor(projectPath, Number(n[1])) } : {}),
          });
        }
        if (err.status === 403 || err.status === 401) return json(res, 403, { error: `${host.name} doesn't let you open ${host.reviewName}s in ${projectPath}.` });
        if (err.status === 404) return json(res, 404, { error: `${host.name} can't find ${projectPath} or one of the branches.` });
        if (err.status === 400 || err.status === 422) {
          const said = err.message.match(/"message":\s*(\[[^\]]*\]|"[^"]*"|\{[^}]*\})/)?.[1] ?? "";
          const text = said.replace(/[[\]{}"]/g, "").replace(/\s+/g, " ").trim().slice(0, 300);
          return json(res, 422, { error: `${host.name} refused it${text ? `: ${text}` : "."}` });
        }
        throw err;
      }
    }

    const listOf = method === "GET" && !path.startsWith("/api/") ? host.parseProjectPath(path) : null;
    if (listOf) {
      if (!session) return redirect(res, loginUrl(path + url.search));
      const state = STATES.find((s) => s === url.searchParams.get("state")) ?? "opened";
      const { order, cookie: sortCookie } = sortOf(req, url, "mrs", MR_ORDERS);
      const client = deps.hostFor(tokenFor(session));
      const filters = readFilters(url.searchParams);
      const perPage = readPerPage(url.searchParams);
      const ask = waitingAsk({
        state,
        order,
        page: pageOf(url.searchParams.get("page")),
        ...(perPage !== PER_PAGE[0] ? { perPage } : {}),
        ...(hasFilters(filters) ? { filters: withMe(filters, session.user.username) } : {}),
      }, filters);
      // What the filters offer to pick from; a list that fails just offers less.
      const [project, listed, labels, milestones, members] = await Promise.all([
        client.getProject(listOf),
        client.listMergeRequests(listOf, ask).catch((err: unknown) => {
          // A filter GitLab refuses (an old GitLab, say) shouldn't lose the page.
          if (hasFilters(filters) && err instanceof HostError && err.status === 400) return { items: [], page: 1, hasMore: false, refused: true };
          throw err;
        }),
        projectLabels(session, listOf),
        client.listMilestones ? client.listMilestones(listOf).catch((): Milestone[] => []) : [],
        client.searchMembers ? client.searchMembers(listOf, "").catch((): UserRef[] => []) : [],
      ]);
      // GitLab also finds a project by an old path or other letter case; show the real one.
      if (project.path !== listOf) return redirect(res, host.projectPathFor(project.path) + url.search);
      const mergeRequests = filters.waitingOnMe && !("refused" in listed) ? await narrowToWaiting(client, listed, project.path) : listed;
      return send(
        res,
        200,
        mergeRequestsPage({
          user: session.user, host, project, state: ask.state, order, mergeRequests, maxRepoBytes: deps.review.sizeLimit, admin: isAdmin(session),
          filters, perPage, choices: { labels, milestones, members }, canCreate: !viewOnly,
          ...("refused" in mergeRequests ? { refused: true } : {}),
          ...("partial" in mergeRequests && mergeRequests.partial ? { partial: true } : {}),
        }),
        undefined,
        sortCookie ? { "Set-Cookie": sortCookie } : {},
      );
    }

    const page = method === "GET" && !path.startsWith("/api/") ? host.parsePath(path) : null;
    if (page) {
      if (!session) return redirect(res, loginUrl(path));
      const projectPath = page.projectPath;
      const iid = page.number;
      const token = tokenFor(session);
      const review = await deps.review.open(deps.hostFor(token), await token(), projectPath, iid);
      const apiBase = `/api/${encodePath(review.mr.projectPath)}/-/merge_requests/${iid}`;
      const client = deps.hostFor(token);
      // Whatever the analysis is doing, the Overview shows at once: comments, approvals,
      // merging. While the code is fetched and analysed, the Changes tab shows how far it
      // is, and the page loads the changes in the background once they are ready.
      // The stack comes with the page (one request to GitLab), so it shows with everything else.
      const [discussions, approvals, viewed, participants, labels, stack, drafts, activity] = await Promise.all([
        review.ready ? review.discussions : deps.review.discussions(client, review.mr),
        review.ready ? review.approvals : client.getApprovals(review.mr.projectPath, iid),
        deps.viewed.getViewed(session.user.username, review.mr.projectPath, iid),
        client.listParticipants ? client.listParticipants(review.mr.projectPath, iid).catch(() => []) : [],
        withColors(session, review.mr.projectPath, review.mr.labels ?? []),
        client.listStack ? client.listStack(review.mr).catch(() => null) : null,
        // The signed-in user's review so far: pending comments are kept by GitLab until submitted.
        client.listDrafts && !viewOnly ? client.listDrafts(review.mr.projectPath, iid).catch(() => null) : null,
        // Commits pushed, labels, reviewers, approvals, merged...: the Overview's activity with the comments.
        client.listActivity ? client.listActivity(review.mr.projectPath, iid).catch(() => []) : [],
      ]);
      // The others of the stack, nearest first, are got ready in the background: moving to one
      // of them (‹ ›, or the Stack card) then opens its changes at once.
      if (stack && stack.length > 1) {
        const at = stack.findIndex((s) => s.iid === iid);
        const near = stack
          .map((s, i) => ({ iid: s.iid, d: Math.abs(i - at) }))
          .filter((s) => s.iid !== iid && s.d <= 2)
          .sort((a, b) => a.d - b.d)
          .map((s) => s.iid);
        deps.review.warm(client, await token(), review.mr.projectPath, near);
      }
      if (review.ready) {
        counters.mapsOpened++;
        log(`map: ${review.mr.projectPath}!${iid} for @${session.user.username}`);
      }
      const result: AnalysisResult = review.ready
        ? review.result
        : { base: review.mr.diffRefs.baseSha, head: review.mr.diffRefs.headSha, symbols: [], nodes: [], edges: [], files: [] };
      const html = renderHtml(result, review.ready ? deps.highlighters ?? [] : [], {
        mr: {
          readOnly: viewOnly,
          hostName: host.name,
          refPrefix: host.refPrefix,
          projectUrl: host.projectPathFor(review.mr.projectPath),
          mr: review.mr,
          discussions,
          approvals,
          user: session.user,
          apiBase,
          indexState: review.ready ? review.indexState : undefined,
          viewed,
          labels,
          participants,
          stack,
          drafts,
          ...(!viewOnly && client.uploadFile ? { uploadMax: UPLOAD_MAX_BYTES } : {}),
          activity,
          ...(review.ready ? {} : { pending: { statusUrl: `${apiBase}/status`, status: review.status } }),
        },
      });
      return send(res, 200, html);
    }

    return send(res, 404, errorPage("Page not found", "Open a merge request link, or go to the start page."));
  }

  return createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      const isApi = (req.url ?? "").startsWith("/api/");
      let status = 500;
      let message = "Something went wrong. Check the service logs.";
      let title = "Could not open the map";
      if (err instanceof RepoTooBigError) {
        status = 413;
        message = err.message;
        title = "Project too big";
      } else if (err instanceof HttpError) {
        status = err.status;
        message = err.message;
      } else if (err instanceof HostError && err.userMessage) {
        status = err.status;
        message = err.userMessage;
      } else if (err instanceof HostError) {
        status = err.status === 401 ? 401 : err.status === 403 || err.status === 404 ? 404 : 502;
        message =
          status === 401
            ? `Your ${host.name} sign-in is no longer valid.`
            : status === 404
              ? `That project or ${host.reviewName} doesn't exist, or your ${host.name} account can't see it.`
              : `${host.name} returned an error.`;
      }
      if (status >= 500) {
        const path = (req.url ?? "/").split("?")[0];
        log(`error: ${req.method} ${path}: ${err instanceof Error ? err.stack ?? err.message : String(err)}`, sensitiveValues(req.url));
      }
      if (res.headersSent) return res.end();
      if (isApi) return json(res, status, { error: message });
      if (status === 401) return redirect(res, `/auth/login?returnTo=${encodeURIComponent(safeReturn(req.url ?? "/"))}`);
      send(res, status, errorPage(status === 404 ? "Not found" : title, message));
    });
  });
}
