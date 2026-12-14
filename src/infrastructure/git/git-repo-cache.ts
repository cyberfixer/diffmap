import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { lstat, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  RepoTooBigError,
  type BlameCommit,
  type ChangesSince,
  type FileBlame,
  type MergeRequestInfo,
  type Progress,
  type RepoCachePort,
  type ViewedAt,
} from "../../application/ports/merge-request.port.js";
import { buildFileView } from "../../application/file-view.js";
import { parseDiffText } from "../parsers/diff/parse-diff.adapter.js";

export interface RepoCacheLimits {
  /** Total size of all project copies; above it the least recently used projects are removed. */
  maxBytes: number;
  /** A project used this recently is never removed, even over the limit (default 1 hour). */
  keepRecentMs?: number;
  /** Merge request refs whose newest commit is older than this are dropped (default 30 days). */
  reviewRefMaxAgeMs?: number;
  /**
   * A download that grows past this is stopped and removed (default: no limit).
   * A safety net for projects whose size GitLab does not report.
   */
  maxRepoBytes?: number;
}

/** The room the code cache takes, for the dashboard. */
export interface RepoCacheUsage {
  /** Biggest first. `name` is the project's path with "/" written as "_". */
  projects: { name: string; bytes: number; lastUsed: number }[];
  totalBytes: number;
  /** The limit (CACHE_MAX_GB), or null for none. */
  maxBytes: number | null;
}

/** The name a project's code has on disk (and on the dashboard): its path with "/" and the like as "_". */
export const repoNameOf = (projectPath: string): string => projectPath.replace(/[^A-Za-z0-9._-]/g, "_");

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** Files diffmap keeps inside each bare repo; their times say when it was last used / tidied. */
const USED_MARK = "diffmap-used";
const TIDIED_MARK = "diffmap-tidied";
/** Measuring the whole cache walks every file, so do it at most this often. */
const TRIM_EVERY_MS = 10 * 60_000;
/** Blames kept in memory: a file's blame at one commit never changes. */
const MAX_BLAMES = 200;
/** A blame that takes longer than this (a huge file with a long history) is given up. */
const BLAME_TIMEOUT_MS = 30_000;

/**
 * One bare git repository per project under `root`. Each review fetches only what
 * it is missing (the target branch and refs/merge-requests/<iid>/head),
 * authenticated with the signed-in user's token, which is never stored on disk.
 *
 * The cache stays under `limits.maxBytes`: after a review, projects that have
 * not been used for the longest time are deleted (they are downloaded again
 * if someone opens them later). Once a day per project, review refs older than
 * `reviewRefMaxAgeMs` are dropped and git compacts what is left.
 */
export class GitRepoCache implements RepoCachePort {
  private locks = new Map<string, Promise<unknown>>();
  private blames = new Map<string, Promise<FileBlame | null>>();
  private trimming: Promise<void> | null = null;
  private lastTrim = 0;
  private readonly keepRecentMs: number;
  private readonly reviewRefMaxAgeMs: number;
  private readonly maxRepoBytes: number;

  constructor(
    private readonly root: string,
    private readonly limits: RepoCacheLimits = { maxBytes: Infinity },
  ) {
    this.keepRecentMs = limits.keepRecentMs ?? HOUR;
    this.reviewRefMaxAgeMs = limits.reviewRefMaxAgeMs ?? 30 * DAY;
    this.maxRepoBytes = limits.maxRepoBytes ?? Infinity;
  }

  private dirOf(mr: MergeRequestInfo): string {
    return join(this.root, repoNameOf(mr.projectPath) + ".git");
  }

  /**
   * Files that conflict when the MR's head is merged into its target branch as it
   * is now: the branch is fetched again (only its new commits), then git merges
   * the two in memory (`git merge-tree`, git 2.38 and newer). Null when the code
   * isn't here or git can't tell.
   */
  async conflicts(mr: MergeRequestInfo, token: string): Promise<string[] | null> {
    const gitDir = this.dirOf(mr);
    if (!existsSync(join(gitDir, "HEAD")) || !hasCommit(gitDir, mr.diffRefs.headSha)) return null;
    const branch = `refs/heads/${mr.targetBranch}`;
    const auth = ["-c", `http.extraHeader=Authorization: Basic ${Buffer.from(`${mr.gitUser}:${token}`).toString("base64")}`];
    await this.locked(gitDir, () => git([...auth, "fetch", "-q", "--no-tags", mr.cloneUrl, `+${branch}:${branch}`], gitDir)).catch(() => {});
    if (!hasCommit(gitDir, branch)) return null;
    const r = spawnSync("git", ["merge-tree", "--write-tree", "--name-only", "--no-messages", branch, mr.diffRefs.headSha], {
      cwd: gitDir,
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    return parseMergeTree(r.status, r.stdout ?? "");
  }

  /**
   * `git blame` of a file, on the "new" side at the MR's head, or on the "old" side at
   * the merge base the diff starts from. Null when the code isn't here (yet) or the file
   * isn't at that commit. Kept in memory, since a blame at one commit never changes.
   */
  async blame(mr: MergeRequestInfo, side: "old" | "new", path: string): Promise<FileBlame | null> {
    const gitDir = this.dirOf(mr);
    const { baseSha, headSha } = mr.diffRefs;
    if (!existsSync(join(gitDir, "HEAD")) || !hasCommit(gitDir, headSha) || (side === "old" && !hasCommit(gitDir, baseSha))) return null;
    const sha = side === "new" ? headSha : (await gitOut(["merge-base", baseSha, headSha], gitDir).catch(() => baseSha)).trim() || baseSha;
    const key = `${gitDir}\0${sha}\0${path}`;
    let blame = this.blames.get(key);
    if (blame) {
      this.blames.delete(key); // most recently used last
    } else {
      blame = run(["blame", "--porcelain", sha, "--", path], gitDir, undefined, undefined, AbortSignal.timeout(BLAME_TIMEOUT_MS))
        .then(parseBlame, () => null);
      // A failure (file not at that commit, too slow) isn't kept, so it can be tried again.
      void blame.then((b) => { if (!b && this.blames.get(key) === blame) this.blames.delete(key); });
    }
    this.blames.set(key, blame);
    if (this.blames.size > MAX_BLAMES) this.blames.delete(this.blames.keys().next().value!);
    return blame;
  }

  /**
   * One file's changes from the head a reviewer viewed (`since.head`) to the head now.
   * After a rebase, the old head is first replayed onto the new base in memory
   * (`git merge-tree --merge-base`, git 2.40 and newer), so the target branch's own
   * changes are left out; when that conflicts, they are shown too. Commits that are
   * no longer here are asked for by id. Null when they can't be had.
   */
  async changesSince(mr: MergeRequestInfo, token: string, since: ViewedAt, path: string): Promise<ChangesSince | null> {
    const gitDir = this.dirOf(mr);
    const head = mr.diffRefs.headSha;
    if (!existsSync(join(gitDir, "HEAD")) || !hasCommit(gitDir, head)) return null;
    const rebase = since.base && since.base !== mr.diffRefs.baseSha ? since.base : null;
    const want = [since.head, ...(rebase ? [rebase, mr.diffRefs.baseSha] : [])];
    const missing = () => want.filter((s) => !hasCommit(gitDir, s));
    if (missing().length) {
      const auth = ["-c", `http.extraHeader=Authorization: Basic ${Buffer.from(`${mr.gitUser}:${token}`).toString("base64")}`];
      await this.locked(gitDir, () => git([...auth, "fetch", "-q", "--no-tags", mr.cloneUrl, ...missing()], gitDir)).catch(() => {});
    }
    if (!hasCommit(gitDir, since.head)) return null;

    let from = since.head;
    let rebased: boolean | undefined;
    if (rebase) {
      rebased = false;
      if (hasCommit(gitDir, rebase) && hasCommit(gitDir, mr.diffRefs.baseSha)) {
        const r = spawnSync("git", ["merge-tree", "--write-tree", "--no-messages", `--merge-base=${rebase}`, mr.diffRefs.baseSha, since.head], {
          cwd: gitDir,
          encoding: "utf8",
          timeout: 60_000,
          maxBuffer: 16 * 1024 * 1024,
        });
        const tree = (r.stdout ?? "").split("\n")[0].trim();
        if (r.status === 0 && /^[0-9a-f]{40,64}$/.test(tree)) {
          from = tree;
          rebased = true;
        }
      }
    }
    const diff = await gitOut(["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-renames", from, head, "--", path], gitDir);
    const fc = parseDiffText(diff).find((c) => c.path === path);
    const extra = rebased === undefined ? {} : { rebased };
    if (!fc) return { view: null, ...extra };
    if (!fc.lines.length) return { view: null, binary: true, ...extra };
    const show = (rev: string, file: string | null) =>
      file === null ? Promise.resolve(null) : gitOut(["cat-file", "blob", `${rev}:${file}`], gitDir).catch(() => null);
    const [before, after] = await Promise.all([show(from, fc.basePath), show(head, fc.headPath)]);
    return { view: buildFileView(fc, before, after), ...extra };
  }

  async fileAt(mr: MergeRequestInfo, token: string, sha: string, path: string): Promise<string | null> {
    const gitDir = this.dirOf(mr);
    if (!existsSync(join(gitDir, "HEAD"))) return null;
    if (!hasCommit(gitDir, sha)) {
      const auth = ["-c", `http.extraHeader=Authorization: Basic ${Buffer.from(`${mr.gitUser}:${token}`).toString("base64")}`];
      await this.locked(gitDir, () => git([...auth, "fetch", "-q", "--no-tags", mr.cloneUrl, sha], gitDir)).catch(() => {});
      if (!hasCommit(gitDir, sha)) return null;
    }
    return gitOut(["cat-file", "blob", `${sha}:${path}`], gitDir).catch(() => null);
  }

  async prepare(mr: MergeRequestInfo, token: string, onProgress: (p: Progress) => void = () => {}): Promise<string> {
    const gitDir = this.dirOf(mr);
    onProgress({ step: "Waiting for another download of this project", percent: null, detail: "" });
    const fetched = await this.locked(gitDir, async () => {
      const did = await this.fetch(gitDir, mr, token, onProgress);
      writeFileSync(join(gitDir, USED_MARK), "");
      return did;
    });
    // Housekeeping runs after the review has its code, so it never slows it down.
    if (fetched) {
      this.locked(gitDir, () => this.tidy(gitDir, mr.fetchRef)).catch(() => {});
      this.trimSoon();
    }
    return gitDir;
  }

  /** Fetch whatever of the MR's base and head is missing; returns whether anything was fetched. */
  private async fetch(gitDir: string, mr: MergeRequestInfo, token: string, onProgress: (p: Progress) => void): Promise<boolean> {
    const firstTime = !existsSync(join(gitDir, "HEAD"));
    const step = firstTime ? "Downloading the code (first time for this project)" : "Fetching new commits";
    onProgress({ step: "Checking the code", percent: null, detail: "" });
    if (firstTime) {
      mkdirSync(gitDir, { recursive: true });
      await git(["init", "--bare", "-q"], gitDir);
    }
    const shas = [mr.diffRefs.baseSha, mr.diffRefs.headSha];
    const missing = () => shas.filter((s) => !hasCommit(gitDir, s));
    if (missing().length === 0) return false;

    const auth = ["-c", `http.extraHeader=Authorization: Basic ${Buffer.from(`${mr.gitUser}:${token}`).toString("base64")}`];
    onProgress({ step, percent: null, detail: "Connecting to the code host" });
    // Stop a download that grows past the size limit.
    const stop = new AbortController();
    let received = 0;
    const report = (line: string) => {
      const p = parseGitProgress(line);
      if (p) onProgress({ step, ...p });
      received = Math.max(received, receivedBytes(line) ?? 0);
      if (received > this.maxRepoBytes && !stop.signal.aborted) stop.abort();
    };
    try {
      await git(
        [
          ...auth,
          "fetch", "--progress", "--no-tags", mr.cloneUrl,
          `+refs/heads/${mr.targetBranch}:refs/heads/${mr.targetBranch}`,
          `+${mr.fetchRef}:${mr.fetchRef}`,
        ],
        gitDir,
        report,
        undefined,
        stop.signal,
      );
    } catch (err) {
      if (!stop.signal.aborted) throw err;
    }
    // Stopped, or it finished before it could be: either way it is too big.
    if (received > this.maxRepoBytes) {
      // Free the room the download took.
      if (firstTime) await rm(gitDir, { recursive: true, force: true, maxRetries: 3 });
      throw new RepoTooBigError(mr.projectPath, received, this.maxRepoBytes, true);
    }
    // The base may be gone from the branch (force-push); ask for the commits directly.
    if (missing().length) await git([...auth, "fetch", "-q", "--no-tags", mr.cloneUrl, ...missing()], gitDir).catch(() => {});
    if (missing().length) throw new Error(`Could not fetch commits ${missing().join(", ")} for ${mr.projectPath}.`);
    return true;
  }

  /**
   * Once a day per project: drop review refs whose newest commit is older than
   * `reviewRefMaxAgeMs` (closed or stale reviews), then let git compact the repo.
   * `keepRef` (the review just fetched) is always kept.
   */
  async tidy(gitDir: string, keepRef: string, now = Date.now()): Promise<number> {
    const mark = join(gitDir, TIDIED_MARK);
    const last = await stat(mark).then((s) => s.mtimeMs, () => 0);
    if (now - last < DAY) return 0;
    writeFileSync(mark, "");
    const lines = (await gitOut(["for-each-ref", "--format=%(committerdate:unix) %(refname)", "refs/merge-requests"], gitDir))
      .split("\n")
      .filter(Boolean);
    const old = lines
      .map((l) => l.split(" "))
      .filter(([when, ref]) => ref !== keepRef && now - Number(when) * 1000 > this.reviewRefMaxAgeMs)
      .map(([, ref]) => ref);
    if (old.length) await git(["update-ref", "--stdin"], gitDir, undefined, old.map((r) => `delete ${r}\n`).join(""));
    await git(["gc", "-q", "--auto"], gitDir);
    if (old.length) await git(["gc", "-q"], gitDir);
    return old.length;
  }

  private measured: { at: number; usage: Promise<RepoCacheUsage> } | null = null;

  /** How much room each project's code takes. Measuring walks every file, so an answer is kept for a minute. */
  usage(now = Date.now()): Promise<RepoCacheUsage> {
    if (this.measured && now - this.measured.at < 60_000) return this.measured.usage;
    const usage = (async (): Promise<RepoCacheUsage> => {
      const names = (await readdir(this.root).catch(() => [] as string[])).filter((n) => n.endsWith(".git"));
      const projects = await Promise.all(
        names.map(async (name) => {
          const dir = join(this.root, name);
          return { name: name.slice(0, -".git".length), bytes: await sizeOf(dir), lastUsed: await lastUsed(dir) };
        }),
      );
      projects.sort((a, b) => b.bytes - a.bytes);
      return { projects, totalBytes: projects.reduce((sum, p) => sum + p.bytes, 0), maxBytes: Number.isFinite(this.limits.maxBytes) ? this.limits.maxBytes : null };
    })();
    this.measured = { at: now, usage };
    return usage;
  }

  /**
   * Delete one project's code from disk, by its name in `usage()` (asked for from the
   * dashboard). A download or tidy of it under way finishes first. It is downloaded
   * again when someone next needs it. False when there is no such project.
   */
  async remove(name: string): Promise<boolean> {
    if (!/^[A-Za-z0-9._-]+$/.test(name) || /^\.+$/.test(name)) return false;
    const dir = join(this.root, `${name}.git`);
    if (!existsSync(dir)) return false;
    const gone = await this.locked(dir, async () => {
      if (!existsSync(dir)) return false;
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
      return true;
    });
    if (gone) {
      this.measured = null;
      for (const key of [...this.blames.keys()]) if (key.startsWith(`${dir}\0`)) this.blames.delete(key);
    }
    return gone;
  }

  /** Start a trim unless one ran recently or is running. */
  private trimSoon(): void {
    if (this.limits.maxBytes === Infinity || this.trimming || Date.now() - this.lastTrim < TRIM_EVERY_MS) return;
    this.lastTrim = Date.now();
    this.trimming = this.trim()
      .then(() => {}, (err: unknown) => console.error(`diffmap: cleaning the code cache failed: ${err instanceof Error ? err.message : err}`))
      .finally(() => (this.trimming = null));
  }

  /**
   * Delete the least recently used projects until the cache fits `maxBytes`.
   * Projects used within `keepRecentMs` are kept, so a review in progress never
   * loses its code. Returns the names of the removed projects.
   */
  async trim(now = Date.now()): Promise<string[]> {
    const names = (await readdir(this.root).catch(() => [] as string[])).filter((n) => n.endsWith(".git"));
    const repos = await Promise.all(
      names.map(async (name) => {
        const dir = join(this.root, name);
        return { name, dir, bytes: await sizeOf(dir), used: await lastUsed(dir) };
      }),
    );
    let total = repos.reduce((sum, r) => sum + r.bytes, 0);
    const removed: string[] = [];
    for (const r of repos.sort((a, b) => a.used - b.used)) {
      if (total <= this.limits.maxBytes) break;
      if (now - r.used < this.keepRecentMs) continue;
      const gone = await this.locked(r.dir, async () => {
        // Someone may have opened it while we were measuring.
        if (now - (await lastUsed(r.dir)) < this.keepRecentMs) return false;
        await rm(r.dir, { recursive: true, force: true });
        return true;
      });
      if (gone) {
        total -= r.bytes;
        removed.push(r.name);
      }
    }
    if (removed.length) console.log(`diffmap: code cache over its limit; removed ${removed.join(", ")}`);
    return removed;
  }

  /** Run one task per repository at a time. */
  private locked<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    this.locks.set(key, next);
    // Forget the lock once nothing is queued behind it.
    next.catch(() => {}).finally(() => {
      if (this.locks.get(key) === next) this.locks.delete(key);
    });
    return next;
  }
}

/** When a project was last used: our mark, or HEAD for repos from before marks existed. */
async function lastUsed(dir: string): Promise<number> {
  for (const f of [USED_MARK, "HEAD"]) {
    const t = await stat(join(dir, f)).then((s) => s.mtimeMs, () => null);
    if (t !== null) return t;
  }
  return 0;
}

/** Bytes used by everything under `dir`. */
async function sizeOf(dir: string): Promise<number> {
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += await sizeOf(p);
    else total += await lstat(p).then((s) => s.size, () => 0);
  }
  return total;
}

/**
 * Read `git merge-tree --write-tree --name-only --no-messages`: exit 0 is a clean
 * merge; exit 1 has the new tree's id, then one conflicted file per line. Anything
 * else (an old git without --write-tree, unrelated histories) tells nothing.
 */
export function parseMergeTree(status: number | null, stdout: string): string[] | null {
  if (status === 0) return [];
  if (status !== 1) return null;
  const lines = stdout.split("\n").map((l) => l.trim());
  if (!/^[0-9a-f]{40,64}$/.test(lines[0] ?? "")) return null;
  const files: string[] = [];
  for (const l of lines.slice(1)) {
    if (!l) break; // the messages, if any, come after an empty line
    if (!files.includes(l)) files.push(l);
  }
  return files;
}

/**
 * Read `git blame --porcelain`: each line starts with a header "<sha> <old line> <line> [<count>]";
 * the first time a commit appears, lines about it follow (author, author-time, summary...);
 * then the line's text, after a tab.
 */
export function parseBlame(out: string): FileBlame {
  const commits: BlameCommit[] = [];
  const index = new Map<string, number>();
  const lines: number[] = [];
  let cur = -1;
  let line = 0;
  for (const l of out.split("\n")) {
    if (l.startsWith("\t")) {
      if (line > 0 && cur >= 0) lines[line - 1] = cur;
      continue;
    }
    const head = /^([0-9a-f]{40}|[0-9a-f]{64}) \d+ (\d+)(?: \d+)?$/.exec(l);
    if (head) {
      let i = index.get(head[1]);
      if (i === undefined) {
        i = commits.length;
        index.set(head[1], i);
        commits.push({ sha: head[1], author: "", time: 0, summary: "" });
      }
      cur = i;
      line = Number(head[2]);
      continue;
    }
    if (cur < 0) continue;
    const c = commits[cur];
    if (l.startsWith("author ")) c.author = l.slice(7, 207);
    else if (l.startsWith("author-time ")) c.time = Number(l.slice(12)) || 0;
    else if (l.startsWith("summary ")) c.summary = l.slice(8, 308);
  }
  return { commits, lines: Array.from(lines, (i) => i ?? -1) };
}

function hasCommit(gitDir: string, sha: string): boolean {
  return spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd: gitDir }).status === 0;
}

/**
 * Turn one git progress line into something to show, e.g.
 * "Receiving objects:  45% (450/1000), 12.30 MiB | 3.10 MiB/s" ->
 * { percent: 45, detail: "Receiving objects 45% · 12.30 MiB" }.
 */
export function parseGitProgress(line: string): { percent: number; detail: string } | null {
  const m = line.match(/(Counting|Compressing|Receiving|Resolving|Enumerating) (objects|deltas):\s+(\d+)%(?:[^,]*,\s*([\d.]+ [KMG]iB))?/);
  if (!m) return null;
  const percent = Number(m[3]);
  // Receiving is the long part; the other phases count towards the bar less.
  const weight: Record<string, [number, number]> = {
    Enumerating: [0, 2], Counting: [2, 5], Compressing: [5, 10], Receiving: [10, 90], Resolving: [90, 100],
  };
  const [from, to] = weight[m[1]];
  return {
    percent: Math.round(from + ((to - from) * percent) / 100),
    detail: `${m[1]} ${m[2]} ${percent}%${m[4] ? ` · ${m[4]}` : ""}`,
  };
}

/** Bytes received so far, from a line like "Receiving objects:  45% (450/1000), 12.30 MiB | 3.10 MiB/s". */
export function receivedBytes(line: string): number | null {
  const m = line.match(/Receiving objects:\s+\d+%[^,]*,\s*([\d.]+) (bytes|[KMG]iB)/);
  if (!m) return null;
  const unit = { bytes: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3 }[m[2]] ?? 1;
  return Math.round(Number(m[1]) * unit);
}

function git(args: string[], cwd: string, onLine?: (line: string) => void, input?: string, signal?: AbortSignal): Promise<void> {
  return run(args, cwd, onLine, input, signal).then(() => {});
}

function gitOut(args: string[], cwd: string): Promise<string> {
  return run(args, cwd);
}

function run(args: string[], cwd: string, onLine?: (line: string) => void, input?: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    // Only open stdin when there is something to send.
    const p = spawn("git", args, {
      cwd,
      signal,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    // A line can arrive in two pieces; keep the unfinished end until the rest comes.
    let partial = "";
    p.stdout!.on("data", (d) => (out += String(d)));
    p.stderr!.on("data", (d) => {
      const text = String(d);
      err = (err + text).slice(-4000);
      if (!onLine) return;
      const lines = (partial + text).split(/[\r\n]+/);
      partial = lines.pop() ?? "";
      for (const line of lines) if (line) onLine(line);
    });
    // When stopped, wait for git to exit (and clean up after itself) before answering.
    p.on("error", (e) => {
      if (!signal?.aborted) reject(e);
    });
    p.on("close", (code) => {
      if (onLine && partial) onLine(partial);
      if (code === 0) return resolve(out);
      // Never echo the auth header back.
      reject(new Error(`git ${args.find((a) => !a.startsWith("http.extraHeader") && a !== "-c")} failed: ${err.trim().slice(0, 300)}`));
    });
    if (p.stdin) {
      // If git exits before reading its input, the write fails with EPIPE. Without
      // this handler that error takes down the whole server; the exit code already
      // tells us whether git succeeded.
      p.stdin.on("error", () => {});
      p.stdin.end(input);
    }
  });
}
