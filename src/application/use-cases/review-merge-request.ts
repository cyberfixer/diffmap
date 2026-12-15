import {
  PositionRejectedError,
  type ChangesSince,
  type ViewedAt,
  RepoTooBigError,
  type Approvals,
  type FileBlame,
  type IndexLookup,
  type LinePosition,
  type MergeRequestHostPort,
  type MergeRequestInfo,
  type RepoCachePort,
  type ReviewDiscussion,
  type ReviewNote,
  type DraftNote,
  type QuickActionsResult,
  QuickActionsOnlyError,
  markOutdated,
} from "../ports/merge-request.port.js";
import { quickActionLines, onlyQuickActions } from "../quick-actions.js";
import type { AnalysisResult } from "../../domain/analysis-result.js";

/**
 * Runs the existing analysis on a local git directory (in a worker thread in
 * production), with exact calls from a SCIP index when CI made one.
 */
export type Analyze = (gitDir: string, base: string, head: string, index?: Uint8Array) => Promise<AnalysisResult> | AnalysisResult;

/** Whether the CI index was used: found, still being built, or not set up. */
export type IndexState = IndexLookup["state"] | "unsupported";

export interface MergeRequestReview {
  ready: true;
  mr: MergeRequestInfo;
  result: AnalysisResult;
  discussions: ReviewDiscussion[];
  approvals: Approvals;
  indexState: IndexState;
}

/** How far along getting an MR ready is, for the progress screen. */
export interface PreparingStatus {
  state: "downloading" | "analysing" | "ready" | "error";
  step: string;
  percent: number | null;
  detail: string;
  error?: string;
  startedAt: number;
}

export interface CommentRequest {
  body: string;
  position?: LinePosition;
  /** The line's code, quoted when the comment has to fall back to a general MR comment. */
  code?: string;
  /** Post as a general comment quoting the line (for files outside the diff). */
  general?: boolean;
}

interface Job {
  mr: MergeRequestInfo;
  status: PreparingStatus;
  promise: Promise<Cached>;
}

/** One analysis that ended, for the dashboard. */
export interface FinishedAnalysis {
  projectPath: string;
  iid: number;
  title: string;
  finishedAt: number;
  /** From the first visit to the map being ready; the parts are getting the code and analysing it. */
  totalMs: number;
  downloadMs: number;
  analysisMs: number;
  ok: boolean;
  error?: string;
  indexState?: IndexState;
  changedFiles?: number;
  symbols?: number;
  /** Files whose calls were resolved exactly (compiler or index), of the files with symbols. */
  exactness?: { exact: number; total: number };
}

/** What the service is doing now and did lately, for the dashboard. */
export interface ReviewActivity {
  running: { projectPath: string; iid: number; title: string; status: PreparingStatus }[];
  /** Newest first. */
  recent: FinishedAnalysis[];
  /** Analyses kept in memory, of at most `maxCached`. */
  cached: number;
  maxCached: number;
  totals: { analysed: number; failed: number; servedFromMemory: number };
}

interface Cached {
  result: AnalysisResult;
  indexState: IndexState;
  checkedAt: number; // when we last looked for a CI index
}

const MAX_CACHED = 20;
const MAX_RECENT = 50;
/** Without an index, look again this often (a CI job may finish after the first visit). */
const RECHECK_MS = 60_000;
const keyOf = (mr: MergeRequestInfo) => `${mr.projectPath}@${mr.diffRefs.baseSha}..${mr.diffRefs.headSha}`;

/**
 * Review a merge request: fetch its code, run the analysis, and read or write
 * comments and approvals. Getting an MR ready runs as a background job whose
 * progress the page can show; results are cached per base..head, because they
 * only change when new commits are pushed.
 */
export class ReviewMergeRequestUseCase {
  private jobs = new Map<string, Job>();
  private recent: FinishedAnalysis[] = [];
  private totals = { analysed: 0, failed: 0, servedFromMemory: 0 };

  private readonly cache = new Map<string, Cached>();
  /** Merge requests asked to be got ready in the background lately (see warm), by project!iid. */
  private readonly warmed = new Map<string, number>();
  private readonly maxRepoBytes: number;

  constructor(
    private readonly repos: RepoCachePort,
    private readonly analyze: Analyze,
    /** `maxRepoBytes`: projects whose code GitLab says is bigger are refused (default: no limit). */
    options: { maxRepoBytes?: number } = {},
  ) {
    this.maxRepoBytes = options.maxRepoBytes ?? Infinity;
  }

  /** Refuse a project that is too big to download, before any of it is downloaded. */
  checkSize(projectPath: string, bytes: number | null | undefined): void {
    if (typeof bytes === "number" && bytes > this.maxRepoBytes) throw new RepoTooBigError(projectPath, bytes, this.maxRepoBytes);
  }

  /** Whether a project of this size can be opened. */
  fits(bytes: number | null | undefined): boolean {
    return !(typeof bytes === "number" && bytes > this.maxRepoBytes);
  }

  /** The size limit, or null for none. */
  get sizeLimit(): number | null {
    return Number.isFinite(this.maxRepoBytes) ? this.maxRepoBytes : null;
  }

  /**
   * Open an MR. If its analysis is not ready yet, start it and return its
   * progress (or wait for it, with `wait`).
   */
  async open(
    host: MergeRequestHostPort,
    token: string,
    projectPath: string,
    iid: number,
    opts: { wait?: boolean } = {},
  ): Promise<MergeRequestReview | { ready: false; mr: MergeRequestInfo; status: PreparingStatus }> {
    // Read the MR first: this also checks the user may see the project.
    const mr = await host.getMergeRequest(projectPath, iid);
    const key = keyOf(mr);
    let cached = this.cache.get(key);
    if (cached) {
      // Most recently opened last: when full, the one unopened longest goes.
      this.cache.delete(key);
      this.cache.set(key, cached);
    }
    // Analysed without an index? See whether CI has made one since.
    if (cached && cached.indexState !== "found" && cached.indexState !== "unsupported" && Date.now() - cached.checkedAt > RECHECK_MS) {
      cached.checkedAt = Date.now();
      const look = await host.findIndex!(mr).catch((): IndexLookup => ({ state: "none" }));
      cached.indexState = look.state;
      if (look.state === "found") {
        const job = this.start(mr, token, host, look);
        if (!opts.wait) return { ready: false, mr, status: job.status };
        cached = await this.settle(key, job);
      }
    }
    if (!cached) {
      const job = this.start(mr, token, host);
      if (!opts.wait) return { ready: false, mr, status: job.status };
      cached = await this.settle(key, job);
    } else this.totals.servedFromMemory++;
    const [discussions, approvals] = await Promise.all([
      this.discussions(host, mr),
      host.getApprovals(mr.projectPath, iid),
    ]);
    return { ready: true, mr, result: cached.result, discussions, approvals, indexState: cached.indexState };
  }

  /**
   * Start getting merge requests ready that the reviewer is likely to open next (the
   * others of a stack), so moving to one shows its changes at once. Nothing is waited
   * for; one that can't be got ready is left for its own visit to report. Each is only
   * started when it isn't kept or being got ready already.
   */
  warm(host: MergeRequestHostPort, token: string, projectPath: string, iids: number[]): void {
    const now = Date.now();
    for (const [k, at] of this.warmed) if (now - at > RECHECK_MS) this.warmed.delete(k);
    const todo = iids.filter((iid) => !this.warmed.has(`${projectPath}!${iid}`));
    for (const iid of todo) this.warmed.set(`${projectPath}!${iid}`, now);
    void (async () => {
      for (const iid of todo) {
        try {
          const mr = await host.getMergeRequest(projectPath, iid);
          const key = keyOf(mr);
          if (this.cache.has(key) || this.jobs.has(key) || !this.fits(mr.repositoryBytes)) continue;
          const job = this.start(mr, token, host);
          // One at a time: the reviewer's own analyses are not kept waiting behind several of these.
          await job.promise.catch(() => {
            if (this.jobs.get(key) === job) this.jobs.delete(key);
          });
        } catch {
          /* not readable now: its own visit will say why */
        }
      }
    })();
  }

  /** Wait for a job; if it failed, forget it so the next visit tries again. */
  private async settle(key: string, job: Job): Promise<Cached> {
    try {
      return await job.promise;
    } catch (err) {
      if (this.jobs.get(key) === job) this.jobs.delete(key);
      throw err;
    }
  }

  /** Progress of getting an MR ready; starts (or retries) the work if needed. */
  async progress(host: MergeRequestHostPort, token: string, projectPath: string, iid: number): Promise<PreparingStatus> {
    const mr = await host.getMergeRequest(projectPath, iid);
    const key = keyOf(mr);
    if (this.cache.has(key) && !this.jobs.has(key)) return { state: "ready", step: "Ready", percent: 100, detail: "", startedAt: Date.now() };
    const job = this.start(mr, token, host);
    // Report a failure once, then forget it so the next visit tries again.
    if (job.status.state === "error") this.jobs.delete(keyOf(mr));
    return { ...job.status };
  }

  private start(mr: MergeRequestInfo, token: string, host: MergeRequestHostPort, known?: IndexLookup): Job {
    const key = keyOf(mr);
    const existing = this.jobs.get(key);
    if (existing) return existing;
    this.checkSize(mr.projectPath, mr.repositoryBytes);

    const status: PreparingStatus = { state: "downloading", step: "Getting the code", percent: null, detail: "", startedAt: Date.now() };
    let codeReadyAt = 0;
    const finished = (rest: Pick<FinishedAnalysis, "ok"> & Partial<FinishedAnalysis>): void => {
      const now = Date.now();
      this.recent.unshift({
        projectPath: mr.projectPath,
        iid: mr.iid,
        title: mr.title,
        finishedAt: now,
        totalMs: now - status.startedAt,
        downloadMs: (codeReadyAt || now) - status.startedAt,
        analysisMs: codeReadyAt ? now - codeReadyAt : 0,
        ...rest,
      });
      this.recent.length = Math.min(this.recent.length, MAX_RECENT);
      if (rest.ok) this.totals.analysed++;
      else this.totals.failed++;
    };
    const promise = (async (): Promise<Cached> => {
      let look: IndexLookup | null = known ?? null;
      if (!look && host.findIndex) {
        Object.assign(status, { step: "Looking for an exact index from CI", detail: "CI job diffmap-index" });
        look = await host.findIndex(mr).catch((): IndexLookup => ({ state: "none" }));
      }
      const gitDir = await this.repos.prepare(mr, token, (p) => {
        status.step = p.step;
        status.percent = p.percent;
        status.detail = p.detail;
      });
      codeReadyAt = Date.now();
      Object.assign(status, {
        state: "analysing",
        step: "Analysing the changes",
        percent: null,
        detail: "Finding changed functions and who calls them",
      });
      if (look?.state === "found") status.detail = "Using the exact index from CI";
      const index = look?.state === "found" ? look.data : undefined;
      const result = await this.analyze(gitDir, mr.diffRefs.baseSha, mr.diffRefs.headSha, index);
      const cached: Cached = { result, indexState: look ? look.state : "unsupported", checkedAt: Date.now() };
      this.cache.set(key, cached);
      if (this.cache.size > MAX_CACHED) this.cache.delete(this.cache.keys().next().value!);
      Object.assign(status, { state: "ready", step: "Ready", percent: 100, detail: "" });
      this.jobs.delete(key);
      finished({
        ok: true, indexState: cached.indexState, changedFiles: result.files.length, symbols: result.symbols.length,
        ...(result.exactness ? { exactness: result.exactness } : {}),
      });
      return cached;
    })();
    promise.catch((err: unknown) => {
      status.state = "error";
      status.error = err instanceof Error ? err.message : String(err);
      finished({ ok: false, error: status.error });
    });
    const job = { mr, status, promise };
    this.jobs.set(key, job);
    return job;
  }

  /**
   * Forget the analyses of the projects `which` picks (their code was deleted from disk),
   * so the next visit downloads the code again instead of showing a map whose blame and
   * conflicts can't be worked out. Returns how many were forgotten.
   */
  forget(which: (projectPath: string) => boolean): number {
    let n = 0;
    for (const key of [...this.cache.keys()]) {
      if (which(key.slice(0, key.lastIndexOf("@")))) {
        this.cache.delete(key);
        n++;
      }
    }
    for (const k of [...this.warmed.keys()]) if (which(k.slice(0, k.lastIndexOf("!")))) this.warmed.delete(k);
    return n;
  }

  /** Whether a project's code is being downloaded or analysed now. */
  busy(which: (projectPath: string) => boolean): boolean {
    return [...this.jobs.values()].some((j) => (j.status.state === "downloading" || j.status.state === "analysing") && which(j.mr.projectPath));
  }

  /** What is being got ready now, what was lately, and how much is kept in memory. */
  activity(): ReviewActivity {
    return {
      running: [...this.jobs.values()]
        .filter((j) => j.status.state === "downloading" || j.status.state === "analysing")
        .map((j) => ({ projectPath: j.mr.projectPath, iid: j.mr.iid, title: j.mr.title, status: { ...j.status } })),
      recent: [...this.recent],
      cached: this.cache.size,
      maxCached: MAX_CACHED,
      totals: { ...this.totals },
    };
  }

  /**
   * Post a comment. A line the host cannot attach a diff comment to (for example a
   * caller in a file outside the diff) becomes a general comment that quotes it;
   * the same for a comment on a whole file where the host has no such thing.
   *
   * Quick actions (/label, /approve...) are run by the host. A general comment that holds
   * some goes through its notes API, which says what they did; `actions` is set for a
   * comment that held any, and `discussion` is null when it held nothing else (no comment kept).
   */
  async comment(
    host: MergeRequestHostPort,
    projectPath: string,
    iid: number,
    req: CommentRequest,
  ): Promise<{ discussion: ReviewDiscussion | null; fallback: boolean; actions?: QuickActionsResult }> {
    const mr = await host.getMergeRequest(projectPath, iid);
    const commands = quickActionLines(req.body).length > 0;
    if (commands && host.postNote && (!req.position || (req.general && onlyQuickActions(req.body)))) {
      const r = await host.postNote(mr.projectPath, iid, req.body);
      const actions = r.actions ?? { summary: [], changes: {} };
      if (r.noteId === null) return { discussion: null, fallback: false, actions };
      const discussion = (await this.discussions(host, mr)).find((d) => d.notes.some((n) => n.id === r.noteId)) ?? null;
      return { discussion, fallback: false, actions };
    }
    const noted = <T extends object>(r: T) => (commands ? { ...r, actions: { summary: [], changes: {} } } : r);
    try {
      if (req.position && !req.general) {
        try {
          return noted({ discussion: await host.createDiscussion(mr, { body: req.body, position: req.position }), fallback: false });
        } catch (err) {
          if (!(err instanceof PositionRejectedError)) throw err;
        }
      }
      // Quick actions alone say nothing about the line: no need to quote it.
      const body = req.position && !onlyQuickActions(req.body) ? quoteLine(req.position, req.code ?? "", req.body) : req.body;
      return noted({ discussion: await host.createDiscussion(mr, { body }), fallback: Boolean(req.position) });
    } catch (err) {
      if (err instanceof QuickActionsOnlyError) return { discussion: null, fallback: false, actions: err.result };
      throw err;
    }
  }

  /** Answer a thread; `actions` as for comment(). */
  async reply(
    host: MergeRequestHostPort,
    projectPath: string,
    iid: number,
    discussionId: string,
    body: string,
  ): Promise<{ note: ReviewNote | null; actions?: QuickActionsResult }> {
    try {
      const note = await host.reply(projectPath, iid, discussionId, body);
      return quickActionLines(body).length ? { note, actions: { summary: [], changes: {} } } : { note };
    } catch (err) {
      if (err instanceof QuickActionsOnlyError) return { note: null, actions: err.result };
      throw err;
    }
  }

  /**
   * Add a pending comment to the user's review: on a line, a file, the whole merge request,
   * or as a reply. Like a comment, a line the host can't attach it to becomes a pending
   * general comment that quotes the line.
   */
  async draft(
    host: MergeRequestHostPort,
    projectPath: string,
    iid: number,
    req: CommentRequest & { discussionId?: string; resolve?: boolean },
  ): Promise<{ draft: DraftNote; fallback: boolean }> {
    if (!host.createDraft) throw new Error("Pending comments are not available.");
    const mr = await host.getMergeRequest(projectPath, iid);
    if (req.discussionId) {
      return { draft: await host.createDraft(mr, { body: req.body, discussionId: req.discussionId, resolve: !!req.resolve }), fallback: false };
    }
    if (req.position && !req.general) {
      try {
        return { draft: await host.createDraft(mr, { body: req.body, position: req.position }), fallback: false };
      } catch (err) {
        if (!(err instanceof PositionRejectedError)) throw err;
      }
    }
    const body = req.position ? quoteLine(req.position, req.code ?? "", req.body) : req.body;
    return { draft: await host.createDraft(mr, { body }), fallback: Boolean(req.position) };
  }

  /** A merge request's comment threads, those written on an earlier version marked outdated. */
  async discussions(host: MergeRequestHostPort, mr: MergeRequestInfo): Promise<ReviewDiscussion[]> {
    return markOutdated(await host.listDiscussions(mr.projectPath, mr.iid), mr.diffRefs.headSha);
  }

  /**
   * The lines of a file at an earlier version, up to `line`: the code an outdated comment
   * was written on. Null when that version can't be had (the code isn't kept here).
   */
  async codeAt(
    host: MergeRequestHostPort,
    token: string,
    projectPath: string,
    iid: number,
    at: { sha: string; path: string; line: number; above: number },
  ): Promise<{ start: number; lines: string[] } | null> {
    if (!this.repos.fileAt) return null;
    const mr = await host.getMergeRequest(projectPath, iid); // also checks the user may see it
    const text = await this.repos.fileAt(mr, token, at.sha, at.path);
    if (text === null) return null;
    const all = text.split("\n");
    if (all.at(-1) === "") all.pop();
    if (at.line < 1 || at.line > all.length) return null;
    const start = Math.max(1, at.line - at.above);
    return { start, lines: all.slice(start - 1, at.line) };
  }

  async setApproval(host: MergeRequestHostPort, projectPath: string, iid: number, approve: boolean): Promise<Approvals> {
    const mr = await host.getMergeRequest(projectPath, iid);
    return approve ? host.approve(mr) : host.unapprove(mr);
  }

  /**
   * Who last changed each line of a file in the MR: "new" at its head, "old" where the
   * change starts from. Null when the code isn't downloaded yet (or can't be blamed).
   */
  async blame(host: MergeRequestHostPort, projectPath: string, iid: number, path: string, side: "old" | "new"): Promise<FileBlame | null> {
    if (!this.repos.blame) return null;
    const mr = await host.getMergeRequest(projectPath, iid); // also checks the user may see it
    return this.repos.blame(mr, side, path);
  }

  /**
   * How a file changed since a reviewer viewed it at `since`; null when that
   * can't be worked out (the code isn't kept here, or the old commit is gone).
   */
  async changesSince(
    host: MergeRequestHostPort,
    token: string,
    projectPath: string,
    iid: number,
    since: ViewedAt,
    path: string,
  ): Promise<ChangesSince | null> {
    if (!this.repos.changesSince) return null;
    const mr = await host.getMergeRequest(projectPath, iid);
    if (since.head === mr.diffRefs.headSha) return { view: null };
    return this.repos.changesSince(mr, token, since, path);
  }

  /**
   * The files that conflict with the target branch, worked out from diffmap's own
   * copy of the code; null when that can't be done. Only for code already downloaded.
   */
  async conflicts(host: MergeRequestHostPort, token: string, projectPath: string, iid: number): Promise<string[] | null> {
    if (!this.repos.conflicts) return null;
    const mr = await host.getMergeRequest(projectPath, iid);
    return this.repos.conflicts(mr, token);
  }
}

/** A general comment that points at a file and line (or just the file, for a comment on the whole file). */
export function quoteLine(p: LinePosition, code: string, body: string): string {
  const line = p.newLine ?? p.oldLine;
  if (line === null) return `**\`${p.path}\`**\n\n${body}`;
  const fence = code.includes("```") ? "~~~" : "```";
  return `**\`${p.path}:${line}\`**\n${fence}\n${code}\n${fence}\n\n${body}`;
}
