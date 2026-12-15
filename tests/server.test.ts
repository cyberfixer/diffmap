import { get as httpGet, request as httpRequest } from "node:http";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { avatarFetchUrl, createApp, parseProjectLink, parseReviewLink, uploadName, UPLOAD_MAX_BYTES } from "../src/interfaces/server/server.js";
import { configFromEnv } from "../src/interfaces/server/config.js";
import { gitlabProfile } from "../src/interfaces/server/host-profile.js";
import { ReviewMergeRequestUseCase } from "../src/application/use-cases/review-merge-request.js";
import { AnalyzeRangeUseCase } from "../src/application/use-cases/analyze-range.js";
import { GitDiffReader } from "../src/infrastructure/git/git-diff-reader.js";
import { GitSourceReader } from "../src/infrastructure/git/git-source-reader.js";
import { TsMorphAdapter } from "../src/infrastructure/parsers/typescript/ts-morph.adapter.js";
import { TsMorphCallGraph } from "../src/infrastructure/parsers/typescript/ts-morph-call-graph.js";
import {
  HostError,
  PositionRejectedError,
  type MergeRequestHostPort,
  type MergeRequestInfo,
  type NewComment,
  type DraftNote,
  type ActivityEvent,
} from "../src/application/ports/merge-request.port.js";
import { createFixtureRepo, type FixtureRepo } from "./fixtures/repo.js";
import { inlineScripts, runPage, scriptSyntaxErrors } from "./fixtures/browser.js";
import { parseBlame } from "../src/infrastructure/git/git-repo-cache.js";
import { FileViewedStore } from "../src/infrastructure/storage/file-viewed-store.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = mkdtempSync(join(tmpdir(), "diffmap-data-"));

let repo: FixtureRepo;
let server: Server;
let base = "";
let mr: MergeRequestInfo;
const posted: NewComment[] = [];
/** The signed-in user's pending comments on !42, as the fake GitLab keeps them. */
let drafts: DraftNote[] = [];
const reviews: unknown[] = [];
let approved = false;
const logs: string[] = [];
const avatarFetches: string[] = [];
/** Files the fake GitLab was given to attach to comments. */
const uploads: { projectPath: string; name: string; type: string; text: string }[] = [];
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const asked: { projects: unknown[]; mergeRequests: unknown[]; groupMergeRequests: unknown[]; updates: unknown[]; notes: unknown[]; created: unknown[] } = { projects: [], mergeRequests: [], groupMergeRequests: [], updates: [], notes: [], created: [] };
const LABELS = [
  { name: "bug", color: "#d9534f", textColor: "#FFFFFF", description: "Something is broken" },
  { name: "priority::high", color: "#dc143c", textColor: "#FFFFFF", description: "" },
];
/** What happened to !42 besides comments, as the fake GitLab tells it (its threads are on Nov 1 and 2). */
const ACTIVITY: ActivityEvent[] = [
  { id: "note:500", kind: "commit", author: { name: "Sara K", username: "sara" }, createdAt: "2026-10-31T09:00:00Z", text: "added 1 commit\n\n- `abc12345` - Trim the <img src=x onerror=alert(1)> email" },
  { id: "label:7", kind: "label", author: { name: "Sara K", username: "sara" }, createdAt: "2026-11-01T12:00:00Z", labels: { added: [LABELS[0]], removed: [] } },
  { id: "note:501", kind: "approval", author: { name: "Ali R", username: "ali" }, createdAt: "2026-11-03T09:00:00Z", text: "approved this merge request" },
];
const GB = 1024 ** 3;
const project = (path: string, bytes: number | null) => ({
  path, name: path.split("/").map((w) => w[0].toUpperCase() + w.slice(1)).join(" / "), description: `About ${path}`, webUrl: `https://gitlab.test/${path}`,
  lastActivityAt: new Date(Date.now() - 3 * 86400_000).toISOString(), repositoryBytes: bytes,
});

beforeAll(async () => {
  repo = createFixtureRepo();
  repo.write("src/auth.ts", "export function login(email: string) {\n  return email;\n}\n");
  repo.write("src/checkout.ts", 'import { login } from "./auth";\nexport function pay() {\n  return login("a");\n}\n');
  repo.commit("initial");
  const baseSha = repo.git("rev-parse", "HEAD");
  repo.git("checkout", "-q", "-b", "feature/creds");
  repo.write("src/auth.ts", "export function login(email: string) {\n  return email.trim();\n}\n");
  repo.commit("Trim the email");
  const headSha = repo.git("rev-parse", "HEAD");

  mr = {
    projectPath: "team/api", iid: 42, title: "Trim emails on login", webUrl: "https://gitlab.test/team/api/-/merge_requests/42",
    state: "opened", author: { name: "Sara K", username: "sara" }, sourceBranch: "feature/creds", targetBranch: "main",
    diffRefs: { baseSha, headSha, startSha: baseSha }, cloneUrl: "", fetchRef: "refs/merge-requests/42/head", gitUser: "oauth2",
    labels: ["bug", "gone"], assignees: [{ id: 5, name: "Sara K", username: "sara", avatarUrl: null }], reviewers: [],
    pipeline: { id: 900, status: "failed", webUrl: "https://gitlab.test/team/api/-/pipelines/900" },
    description: "Logins **failed** with spaces, see !43 and https://gitlab.test/team/api/-/merge_requests/41.\n\n<img src=x onerror=alert(1)>",
  };

  const host: MergeRequestHostPort = {
    listLabels: async () => LABELS,
    searchMembers: async (_p, q) => [{ id: 7, name: "Omar H", username: "omar", avatarUrl: null }].filter((u) => u.username.includes(q)),
    listParticipants: async () => [{ id: 1, name: "Ali R", username: "ali", avatarUrl: null }, { id: 5, name: "Sara K", username: "sara", avatarUrl: null }],
    getPipeline: async (_p, iid) => (iid === 42 ? { id: 900, status: "success", webUrl: "https://gitlab.test/p/900" } : null),
    updateMergeRequest: async (_mr, edit) => {
      asked.updates.push(edit);
      return { labels: edit.labels ?? ["bug"], assignees: [], reviewers: (edit.reviewerIds ?? []).map((id) => ({ id, name: "Omar H", username: "omar", avatarUrl: null })) };
    },
    currentUser: async () => ({ name: "Ali R", username: "ali", avatarUrl: "https://gitlab.example.com/uploads/-/system/user/avatar/1/avatar.png" }),
    getMergeRequest: async (path) => {
      if (path === "team/huge") return { ...mr, projectPath: "team/huge", repositoryBytes: 12 * GB };
      if (path !== "team/api") throw new HostError("nope", 404);
      return mr;
    },
    listProjects: async (opts) => {
      asked.projects.push(opts);
      if (opts.search) return { items: [project("team/api", 2 * 1024 ** 2)], page: opts.page ?? 1, hasMore: true };
      // Everything, 100 at a time, without sizes: three pages.
      if (opts.page === 1) return { items: [project("team/api", null), project("team/huge", null), project("team/guest", null)], page: 1, hasMore: true, totalPages: 3 };
      return opts.page === 2
        ? { items: [project("team/backend/auth", null)], page: 2, hasMore: true }
        : { items: [project("sara/notes", null)], page: 3, hasMore: false };
    },
    getProject: async (path) => {
      if (path === "Team/API") return project("team/api", 1);
      if (path === "team/guest") return project(path, null); // a guest isn't told the size
      if (path !== "team/api" && path !== "team/huge") throw new HostError("nope", 404);
      return { ...project(path, path === "team/huge" ? 12 * GB : 2 * 1024 ** 2), defaultBranch: "main" };
    },
    listMergeRequests: async (path, opts) => {
      asked.mergeRequests.push(opts);
      return {
        items: [{
          iid: 42, title: "Trim emails on login", state: "opened", draft: true, author: { name: "Sara K", username: "sara" },
          sourceBranch: "feature/creds", targetBranch: "main", updatedAt: new Date().toISOString(),
          webUrl: `https://gitlab.test/${path}/-/merge_requests/42`, comments: 2, labels: [LABELS[1]],
          assignees: [{ id: 5, name: "Sara K", username: "sara", avatarUrl: null }],
          reviewers: [{ id: 7, name: "Omar H", username: "omar", avatarUrl: "https://secure.gravatar.com/avatar/abc?s=80&d=identicon" }],
        }, {
          // Stacked on !42: it targets !42's branch.
          iid: 43, title: "Rate-limit logins", state: "opened", draft: false, author: { name: "Sara K", username: "sara" },
          sourceBranch: "feature/rate-limit", targetBranch: "feature/creds", updatedAt: new Date().toISOString(),
          webUrl: `https://gitlab.test/${path}/-/merge_requests/43`, comments: 0, labels: [],
        }],
        page: 1,
        hasMore: false,
      };
    },
    getGroup: async (path) => {
      const real = ["team", "team/backend"].find((g) => g === path.toLowerCase());
      if (!real) throw new HostError("404 Group Not Found", 404);
      return real === "team"
        ? { path: "team", name: "Team", fullName: "Team", description: "", webUrl: "https://gitlab.test/groups/team" }
        : { path: "team/backend", name: "Backend", fullName: "Team / Backend", description: "", webUrl: "https://gitlab.test/groups/team/backend" };
    },
    listGroupMergeRequests: async (_path, opts) => {
      asked.groupMergeRequests.push(opts);
      const at = (projectPath: string, iid: number, source: string, target: string) => ({
        projectPath, iid, title: `Change ${iid} in ${projectPath}`, state: "opened", draft: false, author: { name: "Sara K", username: "sara" },
        sourceBranch: source, targetBranch: target, updatedAt: new Date().toISOString(),
        webUrl: `https://gitlab.test/${projectPath}/-/merge_requests/${iid}`, comments: 0, labels: [],
      });
      // The same number in two projects; !8 in team/api is stacked on !7, but not on team/backend/auth's !7.
      return { items: [at("team/api", 7, "a", "main"), at("team/backend/auth", 7, "b", "main"), at("team/api", 8, "c", "a")], page: 1, hasMore: false };
    },
    countGroupMergeRequests: async () => ({ opened: 3, merged: 10, closed: 1, all: 14 }),
    listGroupLabels: async () => LABELS,
    searchGroupMembers: async (_p, q) => [{ id: 9, name: "Lina M", username: "lina", avatarUrl: null }].filter((u) => u.username.includes(q)),
    listDiscussions: async () => [
      {
        id: "d1", resolved: false, resolvable: true, position: { path: "src/auth.ts", oldLine: null, newLine: 2 },
        notes: [{
          id: 1, author: { name: "Sara K", username: "sara" }, body: "Why trim here?", createdAt: "2026-11-01T10:00:00Z",
          awards: [{ name: "thumbsup", users: [{ name: "Ali R", username: "ali" }] }],
        }],
      },
      {
        // Written on the first version: GitLab couldn't follow its line, so it keeps that version's commits.
        id: "d2", resolved: false, resolvable: true,
        position: { path: "src/auth.ts", oldLine: null, newLine: 2, headSha: mr.diffRefs.baseSha, baseSha: mr.diffRefs.baseSha },
        notes: [{ id: 2, author: { name: "Sara K", username: "sara" }, body: "Return it as it is", createdAt: "2026-11-02T10:00:00Z" }],
      },
    ],
    listActivity: async () => ACTIVITY,
    createDiscussion: async (_mr, c) => {
      if (c.position?.path === "src/checkout.ts") throw new PositionRejectedError("not in diff");
      posted.push(c);
      return { id: "d" + posted.length, resolved: false, position: c.position ?? null, notes: [{ id: 9, author: { name: "Ali R", username: "ali" }, body: c.body, createdAt: "t" }] };
    },
    reply: async (_p, _i, _d, body) => ({ id: 10, author: { name: "Ali R", username: "ali" }, body, createdAt: "t" }),
    // GitLab's notes API: quick actions only keep no comment, and GitLab says what they did.
    postNote: async (_p, _i, body) => {
      asked.notes.push({ postNote: body });
      if (body === "/label ~bug") return { noteId: null, actions: { summary: ["Added ~bug label."], changes: { add_label_ids: [1] } } };
      return { noteId: 2, actions: null }; // kept: the comment of thread d2
    },
    searchIssues: async (_p, q) =>
      [{ iid: 12, title: "Login fails with spaces", state: "opened", webUrl: "https://gitlab.test/team/api/-/issues/12" }]
        .filter((i) => !q || String(i.iid) === q || i.title.toLowerCase().includes(q.toLowerCase())),
    listDrafts: async () => drafts,
    createDraft: async (_mr, d) => {
      if (d.position?.path === "src/checkout.ts") throw new PositionRejectedError("not in diff");
      const made = { id: 100 + drafts.length, body: d.body, position: d.position ?? null, discussionId: d.discussionId ?? null, resolve: !!d.resolve };
      drafts.push(made);
      return made;
    },
    editDraft: async (_p, _i, id, body) => Object.assign(drafts.find((d) => d.id === id)!, { body }),
    deleteDraft: async (_p, _i, id) => void (drafts = drafts.filter((d) => d.id !== id)),
    submitReview: async (_mr, r) => {
      reviews.push({ ...r, drafts: drafts.map((d) => d.body) });
      drafts = [];
      return { applied: true };
    },
    editNote: async (_p, _i, id, body) => {
      if (id === 1) throw new HostError("403 Forbidden", 403); // someone else's comment
      asked.notes.push({ edit: id, body });
      return { id, author: { name: "Ali R", username: "ali" }, body, createdAt: "t" };
    },
    deleteNote: async (_p, _i, id) => void asked.notes.push({ delete: id }),
    uploadFile: async (projectPath, name, type, bytes) => {
      if (name === "huge.bin") throw new HostError("GitLab POST /projects/team%2Fapi/uploads failed (413)", 413, "The file is bigger than this GitLab takes.");
      uploads.push({ projectPath, name, type, text: Buffer.from(bytes).toString() });
      const url = `/uploads/0123456789abcdef/${name}`;
      return { alt: name, url, markdown: `${type.startsWith("image/") ? "!" : ""}[${name}](${url})` };
    },
    setAward: async (_p, _i, id, name, on) => {
      asked.notes.push({ award: id, name, on });
      return on ? [{ name, users: [{ name: "Ali R", username: "ali" }] }] : [];
    },
    getMergeState: async () => ({
      state: "opened", status: "conflict", hasConflicts: true, canMerge: true, draft: false, squash: false,
      removeSourceBranch: true, headSha: mr.diffRefs.headSha, targetBranch: "main",
    }),
    countMergeRequests: async (_p, filters) => {
      asked.notes.push({ counts: filters });
      return { opened: 3, merged: 1, closed: 0, all: 4 };
    },
    searchBranches: async (_p, q) => ["main", "feature/creds"].filter((b) => b.includes(q)),
    cancelAutoMerge: async (_p, iid) => {
      asked.notes.push({ cancelAutoMerge: iid });
      return { state: "opened", status: "ci_still_running", hasConflicts: false, canMerge: true, draft: false, squash: false, removeSourceBranch: true, headSha: "a".repeat(40), targetBranch: "main", autoMerge: false };
    },
    merge: async (_p, _i, o) => {
      asked.notes.push({ merge: o });
      return { state: "merged", status: "not_open", hasConflicts: false, canMerge: true, draft: false, squash: o.squash, removeSourceBranch: o.removeSourceBranch, headSha: o.sha, targetBranch: "main", mergedBy: { name: "Ali R", username: "ali" } };
    },
    reviewerStates: async (_p, iid) => (iid === 43 ? [] : [{ user: { id: 7, name: "Omar H", username: "omar", avatarUrl: null }, state: "requested_changes" }]),
    listStack: async (m) => [
      { iid: m.iid, title: m.title, state: "opened", draft: false, sourceBranch: m.sourceBranch, targetBranch: m.targetBranch, webUrl: m.webUrl },
      { iid: 43, title: "Rate-limit logins", state: "opened", draft: false, sourceBranch: "feature/rate-limit", targetBranch: m.sourceBranch, webUrl: "w" },
    ],
    requestChanges: async (_m, body) => {
      asked.notes.push({ requestChanges: body });
      return { applied: true };
    },
    currentUserRef: async () => ({ id: 1, name: "Ali R", username: "ali", avatarUrl: null }),
    branchExists: async (_p, b) => ["main", "feature/creds", "feature/rate-limit", "feature/new", "empty"].includes(b),
    compareBranches: async (_p, source) =>
      source === "empty"
        ? { commits: [], files: [] }
        : {
            commits: [{ id: "c".repeat(40), shortId: "ccccccc", title: "Add a <b>new</b> thing", message: "Add a <b>new</b> thing\n\nWhy: because.", authorName: "Sara K", createdAt: new Date().toISOString() }],
            files: [{ path: "src/new.ts", oldPath: "src/new.ts", status: "added", added: 12, removed: 0 }],
          },
    createMergeRequest: async (path, m) => {
      asked.created.push({ path, ...m });
      if (m.sourceBranch === "feature/rate-limit") throw new HostError('GitLab POST failed (409): {"message":["Another open merge request already exists for this source branch: !43"]}', 409);
      if (m.title === "bad") throw new HostError('GitLab POST failed (422): {"message":["Validation failed: Target branch is invalid"]}', 422);
      return { iid: 77, webUrl: `https://gitlab.test/${path}/-/merge_requests/77` };
    },
    listMilestones: async () => [{ id: 3, title: "v2.0", dueDate: "2027-01-31", webUrl: "https://gitlab.test/team/api/-/milestones/3" }],
    setSubscribed: async (_p, _i, on) => (asked.notes.push({ subscribe: on }), on),
    rereview: async (_p, _i, userId) => {
      if (userId === 99) throw new HostError("not a reviewer", 422, "Not a reviewer");
      asked.notes.push({ rereview: userId });
    },
    resolveDiscussion: async (_p, _i, id, resolved) => {
      asked.notes.push({ resolve: id, resolved });
      return { id, resolved, resolvable: true, position: null, notes: [] };
    },
    getApprovals: async () => ({
      userHasApproved: approved, userCanApprove: true, approvedBy: approved ? [{ name: "Ali R", username: "ali" }] : [], required: 2, left: approved ? 1 : 2,
    }),
    approve: async () => ((approved = true), host.getApprovals("", 0)),
    unapprove: async () => ((approved = false), host.getApprovals("", 0)),
  };

  server = createApp({
    config: configFromEnv({ GITLAB_URL: "https://gitlab.test", GITLAB_CLIENT_ID: "c", GITLAB_CLIENT_SECRET: "s", PUBLIC_URL: "http://map.test" }),
    oauth: {
      authorizeUrl: (state) => `https://gitlab.test/oauth/authorize?state=${state}`,
      exchange: async (code) => {
        // Like a careless upstream error that repeats the code it got.
        if (code !== "good") throw new Error(`invalid_grant for code ${code} (sent code=${code})`);
        return { accessToken: "A", refreshToken: "R", expiresAt: Date.now() + 3600_000 };
      },
      refresh: async () => ({ accessToken: "A2", refreshToken: "R2", expiresAt: Date.now() + 3600_000 }),
    },
    hostFor: () => host,
    viewed: new FileViewedStore(join(dataDir, "viewed.json")),
    review: new ReviewMergeRequestUseCase(
      {
        prepare: async () => repo.dir,
        fileAt: async (_mr, _token, sha, path) => {
          try {
            return repo.git("show", `${sha}:${path}`);
          } catch {
            return null;
          }
        },
        blame: async (mr, side, path) => {
          const sha = side === "new" ? mr.diffRefs.headSha : mr.diffRefs.baseSha;
          try {
            return parseBlame(repo.git("blame", "--porcelain", sha, "--", path));
          } catch {
            return null; // not a file at that commit
          }
        },
      },
      (dir, b, h) =>
        new AnalyzeRangeUseCase(new GitDiffReader(dir), new GitSourceReader(dir), [new TsMorphAdapter()], [new TsMorphCallGraph()]).execute(b, h),
      { maxRepoBytes: 10 * GB },
    ),
    log: (m) => void logs.push(m),
    fetchImpl: (async (input: string | URL) => {
      const u = String(input);
      avatarFetches.push(u);
      if (u.includes("/avatar/1/")) return new Response(PNG, { headers: { "Content-Type": "image/png" } });
      if (u.includes("/evil/")) return new Response("<svg onload=alert(1)>", { headers: { "Content-Type": "image/svg+xml" } });
      return new Response("nope", { status: 404 });
    }) as typeof fetch,
  });
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server?.close();
  repo?.cleanup();
  rmSync(dataDir, { recursive: true, force: true });
});

const get = (path: string, cookie = "") => fetch(base + path, { redirect: "manual", headers: cookie ? { cookie } : {} });
const postJson = (path: string, cookie: string, body: unknown) =>
  fetch(base + path, { method: "POST", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Open the MR page, waiting through the progress screen like the browser does. */
async function openMap(cookie: string): Promise<{ status: number; html: string; headers: Headers }> {
  for (let i = 0; i < 100; i++) {
    const r = await get("/team/api/-/merge_requests/42", cookie);
    const html = await r.text();
    if (!html.includes('id="prep"')) return { status: r.status, html, headers: r.headers };
    const s = await (await get("/api/team/api/-/merge_requests/42/status", cookie)).json();
    if (s.state === "error") throw new Error(s.error);
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error("map never became ready");
}

/** Go through the GitLab sign-in and return the session cookie. */
async function signIn(returnTo = "/"): Promise<string> {
  const login = await get(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
  const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
  const cb = await get(`/auth/callback?code=good&state=${state}`);
  expect(cb.status).toBe(302);
  expect(cb.headers.get("location")).toBe(returnTo);
  return cb.headers.get("set-cookie")!.split(";")[0];
}

describe("diffmap service", () => {
  it("sends you to GitLab to sign in when you open an MR, then back to it", async () => {
    const r = await get("/team/api/-/merge_requests/42");
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/auth/login?returnTo=%2Fteam%2Fapi%2F-%2Fmerge_requests%2F42");

    const cookie = await signIn("/team/api/-/merge_requests/42");
    expect(cookie).toMatch(/^diffmap_session=/);
  });

  it("never writes the sign-in code or state to the logs, even when sign-in fails", async () => {
    const login = await get("/auth/login?returnTo=%2F");
    const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
    const secretCode = "SECRETCODE-9f8e7d6c";
    const r = await get(`/auth/callback?code=${secretCode}&state=${state}`);
    expect(r.status).toBe(500);

    const all = logs.join("\n");
    expect(all).toContain("error: GET /auth/callback");
    expect(all).not.toContain(secretCode);
    expect(all).not.toContain(state);
    expect(all).not.toMatch(/\?code=/);
  });

  it("refuses a callback with an unknown state", async () => {
    expect((await get("/auth/callback?code=good&state=forged")).status).toBe(400);
  });

  it("shows the Overview at once, with the changes' progress, then the map", async () => {
    const cookie = await signIn();
    const first = await get("/team/api/-/merge_requests/42", cookie);
    const page = await first.text();
    // The Overview works while the code is fetched: comments, approve, the merge box.
    expect(page).toContain('<body class="mr tab-ov mr-write pending">');
    expect(page).toContain('id="ovact"');
    expect(page).toContain('id="approve"');
    expect(page).toContain("Why trim here?");
    expect(page).toContain('id="tabchn"');
    expect(page).not.toContain('class="fsec"');
    // The Changes tab shows how far the code is.
    expect(page).toContain("Download the code");
    expect(page).toContain('"statusUrl":"/api/team/api/-/merge_requests/42/status"');
    const { html } = await openMap(cookie);
    expect(html).toContain('class="fsec"');
    expect(html).not.toContain('id="prep"');
    expect(html).toContain('id="blame"');
  });

  it("gives the blame of a file in the merge request", async () => {
    const cookie = await signIn();
    await openMap(cookie);
    const r = await get("/api/team/api/-/merge_requests/42/blame?side=new&path=src%2Fauth.ts", cookie);
    expect(r.status).toBe(200);
    const b = await r.json();
    expect(b.lines).toHaveLength(3);
    expect(b.commits[b.lines[1]].summary).toBe("Trim the email");
    expect(b.commits[b.lines[0]].summary).toBe("initial");
    const old = await (await get("/api/team/api/-/merge_requests/42/blame?side=old&path=src%2Fauth.ts", cookie)).json();
    expect(old.commits.map((c: { summary: string }) => c.summary)).toEqual(["initial"]);
    expect((await get("/api/team/api/-/merge_requests/42/blame?side=new", cookie)).status).toBe(400);
    expect((await get("/api/team/api/-/merge_requests/42/blame?side=new&path=nope.ts", cookie)).status).toBe(409);
    expect((await get("/api/team/api/-/merge_requests/42/blame?path=src%2Fauth.ts")).status).toBe(401);
  });

  it("gives every page diffmap's tab icon", async () => {
    const icon = await get("/favicon.svg");
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/svg+xml");
    expect(await icon.text()).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect((await get("/favicon.ico")).headers.get("content-type")).toBe("image/svg+xml");
    const link = '<link rel="icon" type="image/svg+xml" href="/favicon.svg">';
    expect(await (await get("/")).text()).toContain(link); // the sign-in page
    const cookie = await signIn();
    expect(await (await get("/team/api/-/merge_requests", cookie)).text()).toContain(link);
    expect((await openMap(cookie)).html).toContain(link);
  });

  it("opens the MR as a map with its title, approve button and comments", async () => {
    const cookie = await signIn();
    const r = await openMap(cookie);
    const html = r.html;

    expect(r.status).toBe(200);
    expect(r.headers.get("content-encoding")).toMatch(/^(br|gzip)$/); // the map goes compressed
    expect(html).toContain("!42 · Trim emails on login");
    expect(html).toContain("Sara K · feature/creds → main · 1 commit");
    // The title is the merge request's page in diffmap (its Overview), not GitLab's.
    expect(html).toContain('<a id="mrtitle" href="/team/api/-/merge_requests/42"');
    // The description as Markdown; its merge requests open in diffmap, and no HTML of its own gets through.
    expect(html).toContain("Logins <strong>failed</strong> with spaces, see <a href=\"/team/api/-/merge_requests/43\" class=\"mdref\">!43</a>");
    expect(html).toContain('<a href="/team/api/-/merge_requests/41">https://gitlab.test/team/api/-/merge_requests/41</a>');
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    // The stack comes with the page.
    expect(html).toContain('"stack":[{"iid":42,');
    // The project's name leads back to its list of merge requests.
    expect(html).toContain('<a href="/team/api/-/merge_requests" title="All merge requests of team/api">team/api</a>');
    // A back button to the project's merge requests, and the logo to all projects.
    expect(html).toContain('<a class="hbtn back" href="/team/api/-/merge_requests" title="Back to the merge requests of team/api">');
    expect(html).toContain('<a href="/" title="All projects" class="brand">');
    expect(html).toContain('<button class="cbtn fcomment" type="button" title="Comment on this file as a whole">Comment</button>');
    expect(html).toContain('id="approve"');
    expect(html).toContain("Click a line number to comment on that line");
    expect(html).toContain(">Approve</button>");
    expect(html).toContain("Why trim here?");
    expect(html).toContain("/api/team/api/-/merge_requests/42");
    expect(html).toContain('class="fsec"');
    // The light / dark button and the one for Xcode's colours, as in a report file.
    expect(html).toContain('id="theme"');
    expect(html).toContain('id="codestyle"');
    expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it("compresses pages for browsers that take it, and serves its own fonts for a long time", async () => {
    const plain = await fetch(base + "/healthz", { headers: { "accept-encoding": "br, gzip" } });
    // Bodies under 1 KB go as they are; a page goes compressed.
    expect(plain.headers.get("content-encoding")).toBeNull();
    const big = await get("/fonts/fonts.css");
    expect(big.headers.get("content-encoding")).toMatch(/^(br|gzip)$/);
    const css = await big.text();
    expect(css).toContain("font-family: 'Inter'");
    expect(css).toContain("src: url(/fonts/inter-latin-400-normal.woff2) format('woff2')");
    expect(css).not.toContain("fonts.googleapis.com");
    expect(big.headers.get("cache-control")).toBe("public, max-age=86400");
    // Brotli when the browser takes it, gzip otherwise.
    const br = await new Promise<string | undefined>((ok, fail) => {
      httpGet(base + "/fonts/fonts.css", { headers: { "accept-encoding": "gzip, br" } }, (res) => { res.resume(); ok(res.headers["content-encoding"]); }).on("error", fail);
    });
    expect(br).toBe("br");
    const font = await get("/fonts/inter-latin-400-normal.woff2");
    expect(font.status).toBe(200);
    expect(font.headers.get("content-type")).toBe("font/woff2");
    expect(font.headers.get("cache-control")).toContain("immutable");
    // Only the files the stylesheet names.
    expect((await get("/fonts/../package.json")).status).toBe(404);
    expect((await get("/fonts/other.woff2")).status).toBe(404);
  });

  it("shows a friendly page for an MR you can't see", async () => {
    const cookie = await signIn();
    const r = await get("/other/proj/-/merge_requests/1", cookie);
    expect(r.status).toBe(404);
    expect(await r.text()).toContain("can't see it");
  });

  it("posts line comments, quotes lines GitLab refuses, and replies", async () => {
    const cookie = await signIn();
    const api = "/api/team/api/-/merge_requests/42";

    const a = await postJson(`${api}/discussions`, cookie, { body: "Nice", position: { path: "src/auth.ts", oldLine: null, newLine: 2 } });
    expect(a.status).toBe(201);
    expect((await a.json()).fallback).toBe(false);

    const b = await postJson(`${api}/discussions`, cookie, {
      body: "Callers need updating", code: '  return login("a");', outside: true,
      position: { path: "src/checkout.ts", oldLine: 3, newLine: 3 },
    });
    expect((await b.json()).fallback).toBe(true);
    expect(posted.at(-1)!.body).toContain("`src/checkout.ts:3`");
    expect(posted.at(-1)!.position).toBeUndefined();

    // A comment on a file as a whole: a position with no line.
    const f = await postJson(`${api}/discussions`, cookie, { body: "Split this file", position: { path: "src/auth.ts", oldLine: null, newLine: null } });
    expect(f.status).toBe(201);
    expect(posted.at(-1)!.position).toEqual({ path: "src/auth.ts", oldLine: null, newLine: null });
    expect((await postJson(`${api}/discussions`, cookie, { body: "x", position: { path: "src/auth.ts", oldLine: 0, newLine: null } })).status).toBe(400);

    const c = await postJson(`${api}/discussions/d1/notes`, cookie, { body: "Because of pasted emails" });
    expect((await c.json()).body).toBe("Because of pasted emails");
  });

  it("edits, deletes and reacts to comments, and resolves threads", async () => {
    const cookie = await signIn();
    const api = "/api/team/api/-/merge_requests/42";
    const call = (method: string, path: string, body: unknown) =>
      fetch(base + api + path, { method, headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    asked.notes.length = 0;

    const e = await call("PUT", "/notes/9", { body: "  Fixed typo  " });
    expect(e.status).toBe(200);
    expect((await e.json()).body).toBe("Fixed typo");
    expect((await call("PUT", "/notes/9", { body: " " })).status).toBe(400);
    // GitLab refusing says so, rather than "no such merge request".
    const refused = await call("PUT", "/notes/1", { body: "mine now" });
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toContain("didn't let you edit this comment");

    expect((await call("DELETE", "/notes/9", {})).status).toBe(200);

    const a = await call("POST", "/notes/1/award", { name: "tada", on: true });
    expect((await a.json()).awards).toEqual([{ name: "tada", users: [{ name: "Ali R", username: "ali" }] }]);
    expect((await call("POST", "/notes/1/award", { name: "<script>", on: true })).status).toBe(400);
    expect((await call("POST", "/notes/1/award", { name: "tada" })).status).toBe(400);
    expect((await call("PUT", "/notes/1/award", { name: "tada", on: true })).status).toBe(405);

    const r = await call("POST", "/discussions/d1/resolve", { resolved: true });
    expect(await r.json()).toEqual({ resolved: true });

    expect(asked.notes).toEqual([
      { edit: 9, body: "Fixed typo" },
      { delete: 9 },
      { award: 1, name: "tada", on: true },
      { resolve: "d1", resolved: true },
    ]);
    // Only with a session, and only JSON (so another site can't send them from a form).
    expect((await fetch(base + api + "/notes/9", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(401);
    expect((await fetch(base + api + "/notes/9", { method: "DELETE", headers: { cookie } })).status).toBe(415);
  });

  it("tells the Overview about the stack, reviewers and merging, and merges", async () => {
    const cookie = await signIn();
    const api = "/api/team/api/-/merge_requests/42";
    const st = await (await get(`${api}/state`, cookie)).json();
    expect(st.merge).toMatchObject({ status: "conflict", hasConflicts: true, canMerge: true });
    expect(st.stack.map((s: { iid: number }) => s.iid)).toEqual([42, 43]);
    expect(st.reviewers[0].state).toBe("requested_changes");
    // A page that came with its stack doesn't ask for it again.
    const again = await (await get(`${api}/state?stack=0`, cookie)).json();
    expect(again).not.toHaveProperty("stack");
    expect(again.merge).toMatchObject({ status: "conflict" });
    // diffmap's copy of the code can't tell here (this fake has none): no file list, no error.
    expect(await (await get(`${api}/conflicts`, cookie)).json()).toEqual({ files: null });

    asked.notes.length = 0;
    const m = await postJson(`${api}/merge`, cookie, { sha: "a".repeat(40), squash: true, removeSourceBranch: false, whenPipelineSucceeds: "yes" });
    expect((await m.json()).merge.state).toBe("merged");
    expect(asked.notes).toEqual([{ merge: { sha: "a".repeat(40), squash: true, removeSourceBranch: false, whenPipelineSucceeds: false } }]);
    expect((await postJson(`${api}/merge`, cookie, { sha: "not a sha" })).status).toBe(400);
    // An auto-merge can be cancelled from here too.
    asked.notes.length = 0;
    const c = await postJson(`${api}/cancel_auto_merge`, cookie, {});
    expect((await c.json()).merge).toMatchObject({ autoMerge: false });
    expect(asked.notes).toEqual([{ cancelAutoMerge: 42 }]);
    expect((await get(`${api}/merge`, cookie)).status).toBe(405);
    expect((await get(`${api}/state`)).status).toBe(401);
  });

  it("requests changes with a comment, and shows the button", async () => {
    const cookie = await signIn();
    const api = "/api/team/api/-/merge_requests/42";
    asked.notes.length = 0;
    expect((await postJson(`${api}/request_changes`, cookie, { body: "  " })).status).toBe(400);
    const r = await (await postJson(`${api}/request_changes`, cookie, { body: " Add a test " })).json();
    expect(r.applied).toBe(true);
    expect(r.approvals).toBeDefined();
    expect(r.reviewers[0].state).toBe("requested_changes");
    expect(asked.notes).toEqual([{ requestChanges: "Add a test" }]);
    const { html } = await openMap(cookie);
    expect(html).toContain('id="reqchg"');
    expect(html).toContain('id="ovmerge"');
    expect(html).toContain('id="ovstack"');
  });

  it("marks a merge request stacked on another in the list", async () => {
    const cookie = await signIn();
    const list = await (await get("/team/api/-/merge_requests", cookie)).text();
    expect(list).toContain(`title="Stacked: this one targets !42's branch, feature/creds"`);
    expect(list.match(/class="pill stk"/g)).toHaveLength(1); // !42 itself is on main
  });

  it("puts reactions and the signed-in user on the page, for the comment actions", async () => {
    const cookie = await signIn();
    const { html } = await openMap(cookie);
    expect(html).toContain('"awards":[{"name":"thumbsup","users":[{"name":"Ali R","username":"ali"}]}]');
    expect(html).toContain('"resolvable":true');
    expect(html).toContain('"webUrl":"https://gitlab.test/team/api/-/merge_requests/42"');
  });

  it("shows the pipeline, labels and approvals on the map, and who takes part", async () => {
    const cookie = await signIn();
    const { html } = await openMap(cookie);
    expect(html).toContain('<a class="pipe t-bad" href="https://gitlab.test/team/api/-/pipelines/900" title="Pipeline #900: Failed"');
    expect(html).toContain('<span class="gl-label" style="background:#d9534f;color:#FFFFFF" title="Something is broken">bug</span>');
    // A label the project doesn't list anymore is plain grey.
    expect(html).toContain('<span class="gl-label" style="background:#737278;color:#FFFFFF">gone</span>');
    expect(html).toContain('id="approvedby" title="">0 of 2 approvals</span>');
    // The details live in the Overview tab, which opens first; no Details button.
    expect(html).not.toContain('id="detailsbtn"');
    expect(html).toContain('<aside class="mrside" id="mrside" aria-label="Merge request details"></aside>');
    expect(html).toContain('<button class="mtab" id="tabov" type="button" role="tab" aria-selected="true" aria-controls="ov">Overview</button>');
    expect(html).toContain('<section class="ov" id="ov" role="tabpanel" aria-labelledby="tabov">');
    expect(html).toContain('"participants":[{"id":1,"name":"Ali R","username":"ali","avatarUrl":null},{"id":5,"name":"Sara K","username":"sara","avatarUrl":null}]');
    expect(html).toContain('"assignees":[{"id":5,"name":"Sara K","username":"sara","avatarUrl":null}],"reviewers":[]');
  });

  it("picks labels, assignees and reviewers", async () => {
    const cookie = await signIn();
    const api = "/api/team/api/-/merge_requests/42";
    expect(await (await get(`${api}/labels`, cookie)).json()).toEqual({ labels: LABELS });
    expect(await (await get(`${api}/members?q=om`, cookie)).json()).toEqual({ users: [{ id: 7, name: "Omar H", username: "omar", avatarUrl: null }] });

    const r = await postJson(`${api}/details`, cookie, { labels: ["bug", "priority::high"], reviewerIds: [7] });
    expect(r.status).toBe(200);
    expect(asked.updates.at(-1)).toEqual({ labels: ["bug", "priority::high"], reviewerIds: [7] });
    // Labels come back with their colours.
    expect(await r.json()).toEqual({ labels: LABELS, assignees: [], reviewers: [{ id: 7, name: "Omar H", username: "omar", avatarUrl: null }] });
    await postJson(`${api}/details`, cookie, { assigneeIds: [] });
    expect(asked.updates.at(-1)).toEqual({ assigneeIds: [] });

    expect((await postJson(`${api}/details`, cookie, { labels: ["a,b"] })).status).toBe(400);
    expect((await postJson(`${api}/details`, cookie, { assigneeIds: ["5"] })).status).toBe(400);
    expect((await get(`${api}/labels`)).status).toBe(401);
  });

  it("sets the milestone, assigns me, and turns notifications on", async () => {
    const cookie = await signIn();
    const api = "/api/team/api/-/merge_requests/42";
    expect((await (await get(`${api}/milestones`, cookie)).json()).milestones[0].title).toBe("v2.0");
    await postJson(`${api}/details`, cookie, { milestoneId: 3 });
    expect(asked.updates.at(-1)).toEqual({ milestoneId: 3 });
    await postJson(`${api}/details`, cookie, { milestoneId: null });
    expect(asked.updates.at(-1)).toEqual({ milestoneId: null });
    expect((await postJson(`${api}/details`, cookie, { milestoneId: "3" })).status).toBe(400);
    // "Assign yourself" keeps the people already there.
    await postJson(`${api}/details`, cookie, { assignSelf: "assignees" });
    expect(asked.updates.at(-1)).toEqual({ assigneeIds: [5, 1] });
    await postJson(`${api}/details`, cookie, { assignSelf: "reviewers" });
    expect(asked.updates.at(-1)).toEqual({ reviewerIds: [1] });

    asked.notes.length = 0;
    expect(await (await postJson(`${api}/subscribe`, cookie, { on: true })).json()).toEqual({ subscribed: true });
    expect((await postJson(`${api}/subscribe`, cookie, { on: "yes" })).status).toBe(400);
    expect(asked.notes).toEqual([{ subscribe: true }]);
  });

  it("asks a reviewer to review again", async () => {
    const cookie = await signIn();
    const api = "/api/team/api/-/merge_requests/42";
    asked.notes.length = 0;
    const r = await (await postJson(`${api}/rereview`, cookie, { userId: 7 })).json();
    expect(r.reviewers[0].user.username).toBe("omar");
    expect(asked.notes).toEqual([{ rereview: 7 }]);
    expect((await postJson(`${api}/rereview`, cookie, { userId: "7" })).status).toBe(400);
    const no = await postJson(`${api}/rereview`, cookie, { userId: 99 });
    expect(no.status).toBe(422);
    expect((await get(`${api}/rereview`, cookie)).status).toBe(405);
  });

  it("shows profile pictures through diffmap, and only from GitLab or Gravatar", async () => {
    const cookie = await signIn();
    // The signed-in person, on the list pages and the map.
    const home = await (await get("/", cookie)).text();
    const src = "/avatar?src=" + encodeURIComponent("https://gitlab.example.com/uploads/-/system/user/avatar/1/avatar.png");
    expect(home).toContain(`<span class="av" title="Ali R (@ali)" aria-hidden="true" data-t="4">A<img src="${src.replace(/&/g, "&amp;")}" alt="" loading="lazy" onerror="this.remove()"></span>`);
    expect((await openMap(cookie)).html).toContain(`<img src="${src}"`);
    // Merge request rows: the author, and assignees and reviewers stacked.
    const list = await (await get("/team/api/-/merge_requests", cookie)).text();
    expect(list).toContain('<span class="av sm" title="Sara K (@sara)" aria-hidden="true" data-t="3">S</span> by Sara K');
    expect(list).toContain('<span class="avstack" title="Assignees: Sara K"');
    expect(list).toContain('<span class="avstack" title="Reviewers: Omar H"');
    expect(list).toContain(encodeURIComponent("https://secure.gravatar.com/avatar/abc?s=80&d=identicon"));

    // GitLab's picture is fetched from GITLAB_URL, whatever host GitLab wrote, and kept.
    const r = await get(src, cookie);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(r.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(PNG);
    const before = avatarFetches.length;
    await get(src, cookie);
    expect(avatarFetches.length).toBe(before);
    expect(avatarFetches).toContain("https://gitlab.test/uploads/-/system/user/avatar/1/avatar.png");

    // Not signed in, anything else, or not a plain picture: no.
    expect((await get(src)).status).toBe(401);
    expect((await get("/avatar?src=" + encodeURIComponent("https://intranet.example/secret"), cookie)).status).toBe(400);
    expect((await get("/avatar?src=" + encodeURIComponent("https://gitlab.test/uploads/evil/x.svg"), cookie)).status).toBe(404);
    expect((await get("/avatar?src=" + encodeURIComponent("https://gitlab.test/uploads/missing.png"), cookie)).status).toBe(404);
  });

  it("knows where a profile picture may come from", () => {
    expect(avatarFetchUrl("https://gitlab.company.com/uploads/-/system/user/avatar/3/a.png?width=48", "http://gitlab.internal")).toBe(
      "http://gitlab.internal/uploads/-/system/user/avatar/3/a.png?width=48",
    );
    expect(avatarFetchUrl("/uploads/-/system/user/avatar/3/a.png", "https://gitlab.test")).toBe("https://gitlab.test/uploads/-/system/user/avatar/3/a.png");
    expect(avatarFetchUrl("https://www.gravatar.com/avatar/abc?s=80", "https://gitlab.test")).toBe("https://secure.gravatar.com/avatar/abc?s=80");
    expect(avatarFetchUrl("https://evil.example/uploads/x.png", "https://gitlab.test")).toBe("https://gitlab.test/uploads/x.png");
    expect(avatarFetchUrl("https://gravatar.com/other", "https://gitlab.test")).toBeNull();
    expect(avatarFetchUrl("https://gitlab.test/api/v4/user", "https://gitlab.test")).toBeNull();
    expect(avatarFetchUrl("javascript:alert(1)", "https://gitlab.test")).toBeNull();
  });

  it("approves and revokes", async () => {
    const cookie = await signIn();
    const api = "/api/team/api/-/merge_requests/42";
    expect((await (await postJson(`${api}/approve`, cookie, {})).json()).userHasApproved).toBe(true);
    expect((await (await postJson(`${api}/unapprove`, cookie, {})).json()).userHasApproved).toBe(false);
  });

  it("runs quick actions: a general comment through GitLab's notes API, then what they changed", async () => {
    const cookie = await signIn();
    const api = "/api/team/api/-/merge_requests/42";
    const only = await postJson(`${api}/discussions`, cookie, { body: "/label ~bug" });
    expect(only.status).toBe(201);
    expect(await only.json()).toEqual({ discussion: null, fallback: false, actions: { summary: ["Added ~bug label."], changes: { add_label_ids: [1] } } });
    // With text, the comment is kept: its thread comes back, found by the comment's id.
    const kept = await (await postJson(`${api}/discussions`, cookie, { body: "Ready now\n/ready" })).json();
    expect(kept).toMatchObject({ discussion: { id: "d2" }, actions: { summary: [] } });
    expect(asked.notes).toEqual(expect.arrayContaining([{ postNote: "/label ~bug" }, { postNote: "Ready now\n/ready" }]));
    // A reply with quick actions: the reply, and that it held some.
    expect(await (await postJson(`${api}/discussions/d1/notes`, cookie, { body: "Done\n/approve" })).json()).toMatchObject({ id: 10, actions: { summary: [] } });
    expect(await (await postJson(`${api}/discussions/d1/notes`, cookie, { body: "Done" })).json()).not.toHaveProperty("actions");

    // What the comment box suggests: merge requests (the one of that number first) and issues.
    expect(await (await get(`${api}/merge_requests?q=42`, cookie)).json()).toEqual({ mergeRequests: [
      { iid: 42, title: "Trim emails on login", state: "opened", draft: false },
      { iid: 43, title: "Rate-limit logins", state: "opened", draft: false },
    ] });
    expect(asked.mergeRequests.at(-1)).toEqual({ state: "all", perPage: 10, search: "42" });
    expect((await (await get(`${api}/issues?q=login`, cookie)).json()).issues.map((i: { iid: number }) => i.iid)).toEqual([12]);
    expect((await postJson(`${api}/issues`, cookie, {})).status).toBe(405);
    expect((await get(`${api}/issues?q=x`)).status).toBe(401);
    // What quick actions may have changed, for the page to show again.
    const d = await (await get(`${api}/details`, cookie)).json();
    expect(d).toMatchObject({ title: "Trim emails on login", draft: false, state: "opened", targetBranch: "main", milestone: null });
    expect(d.labels.map((l: { name: string; color: string }) => [l.name, l.color])).toEqual([["bug", "#d9534f"], ["gone", "#737278"]]);
    expect(d.assignees.map((u: { username: string }) => u.username)).toEqual(["sara"]);
    expect(d.approvals).toMatchObject({ required: 2 });
  });

  it("rejects API calls without a session or without JSON", async () => {
    const api = "/api/team/api/-/merge_requests/42/discussions";
    expect((await postJson(api, "", { body: "x" })).status).toBe(401);
    const cookie = await signIn();
    const r = await fetch(base + api, { method: "POST", headers: { cookie, "Content-Type": "text/plain" }, body: "x" });
    expect(r.status).toBe(415);
  });

  it("turns a pasted GitLab link into the map URL", async () => {
    const cookie = await signIn();
    const r = await get("/?q=" + encodeURIComponent("https://gitlab.test/team/api/-/merge_requests/42/diffs#abc"), cookie);
    expect(r.headers.get("location")).toBe("/team/api/-/merge_requests/42");
    // A link to any other page of a project opens its list of merge requests.
    const p = await get("/?q=" + encodeURIComponent("https://gitlab.test/team/api/-/tree/main"), cookie);
    expect(p.headers.get("location")).toBe("/team/api/-/merge_requests");
    // The old form address still works.
    expect((await get("/go?url=abc", cookie)).headers.get("location")).toBe("/?q=abc");
    const gl = gitlabProfile("https://gitlab.test");
    expect(parseReviewLink("group/sub/proj/-/merge_requests/7", gl)).toEqual({ projectPath: "group/sub/proj", number: 7 });
    expect(parseReviewLink("https://gitlab.test/team/api", gl)).toBeNull();
    expect(parseProjectLink("https://gitlab.test/group/sub/proj.git")).toBe("group/sub/proj");
    expect(parseProjectLink("https://gitlab.test/group")).toBeNull();
    expect(parseProjectLink("team/api")).toBeNull(); // plain words are a search
    expect(gl.parseProjectPath("/group/sub/proj/-/merge_requests")).toBe("group/sub/proj");
    expect(gl.parseProjectPath("/group/sub/proj/-/merge_requests/7")).toBeNull();
  });

  it("starts on your groups as folders; a group shows its subgroups, then its projects", async () => {
    const cookie = await signIn();
    const r = await get("/", cookie);
    const html = await r.text();
    expect(r.status).toBe(200);
    expect(html).toContain("<h1>Projects</h1>");
    // Every page of projects is read, 100 at a time and without sizes (quicker); after the first, side by side.
    expect(asked.projects.slice(-3)).toEqual([1, 2, 3].map((page) => ({ page, perPage: 100, withSize: false, order: "id" })));
    // The top holds only folders: a group and a personal namespace, by name.
    expect(html).toContain("Groups · 2");
    expect(html).toMatch(/href="\/groups\/sara"[\s\S]*href="\/groups\/team"/);
    expect(html).toContain("1 subgroup · 4 projects");
    expect(html).not.toContain('href="/team/api/-/merge_requests"');
    // Moving around again within a minute doesn't ask GitLab again.
    const before = asked.projects.length;

    const team = await get("/groups/team", cookie);
    const t = await team.text();
    expect(team.status).toBe(200);
    expect(asked.projects.length).toBe(before);
    expect(t).toContain('<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Projects</a> / <span><bdi>Team</bdi></span></nav>');
    expect(t).toContain('href="https://gitlab.test/team">Open in GitLab');
    expect(t).toContain('<a class="back" href="/" title="Back to Projects">');
    expect(t).toContain("Subgroups · 1");
    expect(t).toContain('href="/groups/team/backend"');
    expect(t).toContain("Projects · 3");
    expect(t).toContain('href="/team/api/-/merge_requests"');
    expect(t).toContain("3 days ago");
    // Sizes are asked for after the page shows; the page then marks what is too big.
    expect(t).toContain('<span class="size" data-size="team/huge"></span>');
    expect(t).toContain("fetch('/api/projects/sizes?'");
    const sizes = await (await get("/api/projects/sizes?p=team/api&p=team/huge&p=team/guest&p=team/nope", cookie)).json();
    expect(sizes).toEqual({ sizes: { "team/api": 2 * 1024 ** 2, "team/huge": 12 * GB, "team/guest": null, "team/nope": null } });
    expect((await get("/api/projects/sizes?p=team/api")).status).toBe(401);

    const sub = await (await get("/groups/team/backend", cookie)).text();
    expect(sub).toContain('<a href="/">Projects</a> / <a href="/groups/team"><bdi>Team</bdi></a> / <span><bdi>Backend</bdi></span>');
    expect(sub).toContain('href="/team/backend/auth/-/merge_requests"');
    expect(sub).toContain('<a class="back" href="/groups/team" title="Back to Team">');

    // Other spellings go to the real one; a group with none of your projects is not found.
    expect((await get("/groups/TEAM/Backend", cookie)).headers.get("location")).toBe("/groups/team/backend");
    expect((await get("/groups/nope", cookie)).status).toBe(404);
    expect((await get("/groups/team")).status).toBe(302); // signed out
  });

  it("lists the merge requests of a whole group, like GitLab's group list", async () => {
    const cookie = await signIn();
    // The group page links to it from its left sidebar, like GitLab's.
    const page = await (await get("/groups/team/backend", cookie)).text();
    expect(page).toContain('<aside class="sidenav" aria-label="Group">');
    expect(page).toContain('<li><a href="/groups/team/backend/-/merge_requests">');
    expect(page).toContain('<li><a href="/groups/team/backend" aria-current="page">');

    const r = await get("/groups/team/-/merge_requests?state=all&author_username=me", cookie);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(asked.groupMergeRequests.at(-1)).toEqual({ state: "all", order: "updated", page: 1, filters: { author: "ali" } });
    expect(html).toContain('<a href="/">Projects</a> / <a href="/groups/team"><bdi>Team</bdi></a> / <span><bdi>Merge requests</bdi></span>');
    expect(html).toContain('<a class="back" href="/groups/team" title="Back to Team">');
    expect(html).toContain("In every project of <bdi>Team</bdi> and its subgroups.");
    expect(html).toContain('<li><a href="/groups/team/-/merge_requests" aria-current="page">');
    expect(html).toContain('href="https://gitlab.test/groups/team/-/merge_requests?state=all&amp;author_username=ali"');
    // Each one opens as a map in its own project, and says which project it is in.
    expect(html).toContain('href="/team/api/-/merge_requests/7"');
    expect(html).toContain('href="/team/backend/auth/-/merge_requests/7"');
    expect(html).toContain('<span class="ref" title="team/backend/auth">backend/auth!7</span>');
    expect(html).toContain('<span class="status" data-iid="7" data-project="team/backend/auth" data-ask></span>');
    // A stack stays within a project.
    expect(html.match(/class="sgrp"/g)).toHaveLength(1);
    expect(html).toContain("On !7");
    // The search bar asks the group's API.
    expect(html).toContain('"api":"/api/groups/team/-/merge_requests"');
    expect(await (await get("/api/groups/team/-/merge_requests/counts?state=all", cookie)).json()).toEqual({ counts: { opened: 3, merged: 10, closed: 1, all: 14 } });
    expect(await (await get("/api/groups/team/-/merge_requests/users?q=li", cookie)).json()).toEqual({ users: [{ id: 9, name: "Lina M", username: "lina", avatarUrl: null }] });
    expect(await (await get("/api/groups/team/-/merge_requests/branches?q=x", cookie)).json()).toEqual({ branches: [] });
    expect((await get("/api/groups/team/-/merge_requests/counts")).status).toBe(401);

    const sub = await (await get("/groups/team/backend/-/merge_requests", cookie)).text();
    expect(sub).toContain('<a href="/groups/team"><bdi>Team</bdi></a> / <a href="/groups/team/backend"><bdi>Backend</bdi></a> / <span><bdi>Merge requests</bdi></span>');
    expect(sub).toContain('<span class="ref" title="team/api">team/api!7</span>');

    // Other spellings go to the real one; an unknown group is not found; signed out goes to sign in.
    expect((await get("/groups/TEAM/-/merge_requests?state=merged", cookie)).headers.get("location")).toBe("/groups/team/-/merge_requests?state=merged");
    expect((await get("/groups/nope/-/merge_requests", cookie)).status).toBe(404);
    expect((await get("/groups/team/-/merge_requests")).status).toBe(302);
    // A pasted link to a group's list opens it here.
    expect((await get(`/?q=${encodeURIComponent("https://gitlab.test/groups/team/-/merge_requests?state=merged")}`, cookie)).headers.get("location")).toBe("/groups/team/-/merge_requests?state=merged");
    expect((await get(`/?q=${encodeURIComponent("https://gitlab.test/groups/team/backend")}`, cookie)).headers.get("location")).toBe("/groups/team/backend");
  });

  it("opens a new merge request: pick the branches, then fill in the form, as in GitLab", async () => {
    const cookie = await signIn();
    // The lists offer it.
    expect(await (await get("/team/api/-/merge_requests", cookie)).text()).toContain('<a class="btn new" href="/team/api/-/merge_requests/new">New merge request</a>');
    expect(await (await get("/groups/team/-/merge_requests", cookie)).text()).toContain('<a class="btn new" href="/groups/team/-/merge_requests/new">New merge request</a>');

    // Step 1: the branches, the target the project's default.
    const step1 = await (await get("/team/api/-/merge_requests/new", cookie)).text();
    expect(step1).toContain("Compare branches and continue");
    expect(step1).toContain('name="merge_request[source_branch]" value=""');
    expect(step1).toContain('name="merge_request[target_branch]" value="main"');
    expect(step1).toContain('<a href="/team/api/-/merge_requests"><bdi>Api</bdi></a> / <span><bdi>New merge request</bdi></span>');
    expect(step1).toContain('<a class="back" href="/team/api/-/merge_requests" title="Back to Api">');
    const q = (source: string, target = "main") => `/team/api/-/merge_requests/new?${new URLSearchParams({ "merge_request[source_branch]": source, "merge_request[target_branch]": target })}`;
    expect(await (await get(q("nope"), cookie)).text()).toContain("There is no branch nope in team/api.");
    expect(await (await get(q("main"), cookie)).text()).toContain("Pick two different branches");
    expect(await (await get(q("empty"), cookie)).text()).toContain("There isn't anything to merge");

    // Step 2: the form, filled in from the one commit, and what merging brings.
    const step2 = await (await get(q("feature/new"), cookie)).text();
    expect(step2).toContain('From <code>feature/new</code> into <code>main</code>');
    expect(step2).toContain('id="title" name="title" value="Add a &lt;b&gt;new&lt;/b&gt; thing"');
    expect(step2).toContain(">Why: because.</textarea>");
    expect(step2).toContain('<option value="3">v2.0</option>');
    expect(step2).toContain("Assign to me");
    expect(step2).toContain("Commits · 1");
    expect(step2).toContain("Changes · 1 file");
    expect(step2).toContain('<span class="add">+12</span>');
    expect(step2).not.toContain("<b>new</b>");
    // "Change branches" goes back to step 1 with them.
    expect(await (await get(`${q("feature/new")}&change=1`, cookie)).text()).toContain('name="merge_request[source_branch]" value="feature/new"');
    // An open one for the same branches already: say so instead of the form.
    const again = await (await get(q("feature/creds"), cookie)).text();
    expect(again).toContain('There is already an open merge request for these branches: <a href="/team/api/-/merge_requests/42">');
    expect(again).not.toContain('id="nmr"');

    // Creating it opens its map.
    const made = await postJson("/api/team/api/-/merge_requests", cookie, {
      sourceBranch: "feature/new", targetBranch: "main", title: "Add a new thing", description: "Why", draft: true,
      assigneeIds: [1], reviewerIds: [7], labels: ["bug"], milestoneId: 3, removeSourceBranch: true, squash: false,
    });
    expect(made.status).toBe(200);
    expect(await made.json()).toEqual({ iid: 77, path: "/team/api/-/merge_requests/77" });
    expect(asked.created.at(-1)).toEqual({
      path: "team/api", sourceBranch: "feature/new", targetBranch: "main", title: "Add a new thing", description: "Why", draft: true,
      assigneeIds: [1], reviewerIds: [7], labels: ["bug"], milestoneId: 3, removeSourceBranch: true, squash: false,
    });
    const dup = await postJson("/api/team/api/-/merge_requests", cookie, { sourceBranch: "feature/rate-limit", targetBranch: "main", title: "x" });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ error: "There is already an open merge request for feature/rate-limit (!43).", existing: "/team/api/-/merge_requests/43" });
    const bad = await postJson("/api/team/api/-/merge_requests", cookie, { sourceBranch: "feature/new", targetBranch: "main", title: "bad" });
    expect(await bad.json()).toEqual({ error: "GitLab refused it: Validation failed: Target branch is invalid" });
    expect((await postJson("/api/team/api/-/merge_requests", cookie, { sourceBranch: "a", targetBranch: "a", title: "x" })).status).toBe(400);
    expect((await postJson("/api/team/api/-/merge_requests", cookie, { sourceBranch: "a", targetBranch: "b", title: " " })).status).toBe(400);
    expect((await postJson("/api/team/api/-/merge_requests", "", { sourceBranch: "a", targetBranch: "b", title: "x" })).status).toBe(401);

    // From a group: pick the project first.
    const pick = await (await get("/groups/team/-/merge_requests/new", cookie)).text();
    expect(pick).toContain('href="/team/api/-/merge_requests/new"');
    expect(pick).toContain('href="/team/backend/auth/-/merge_requests/new"');
    expect(pick).not.toContain("sara/notes");
    expect((await get("/team/api/-/merge_requests/new")).status).toBe(302); // signed out
  });

  it("searches all projects, with pages", async () => {
    const cookie = await signIn();
    const s = await (await get("/?q=api&page=2", cookie)).text();
    expect(asked.projects.at(-1)).toEqual({ search: "api", page: 2, order: "name" });
    expect(s).toContain("Projects matching “api”");
    expect(s).toContain('<a class="back" href="/" title="Back to Projects">');
    expect(s).toContain('value="api"');
    expect(s).toContain('href="/team/api/-/merge_requests"');
    expect(s).toContain('href="/?q=api&amp;sort=name&amp;page=1" rel="prev"');
    expect(s).toContain('href="/?q=api&amp;sort=name&amp;page=3" rel="next"');
    // Search results show the size GitLab sends with them, and mark what is too big.
    expect(s).toContain("2 MB");
  });

  it("sorts the lists the way you pick, and remembers it", async () => {
    const cookie = await signIn();
    const r = await get("/?sort=activity", cookie);
    expect(r.headers.get("set-cookie")).toMatch(/^diffmap_sort_projects=activity; Path=\/; SameSite=Lax; Max-Age=\d+$/);
    const picked = "diffmap_sort_projects=activity";
    // Without ?sort, the last pick is used, on every folder and in search.
    const team = await (await get("/groups/team", `${cookie}; ${picked}`)).text();
    expect(team).toContain('<option value="activity" selected>Last activity</option>');
    await get("/?q=api", `${cookie}; ${picked}`);
    expect(asked.projects.at(-1)).toMatchObject({ search: "api", order: "activity" });
    // Nonsense is ignored.
    const odd = await get("/?sort=nope", `${cookie}; diffmap_sort_projects=nope`);
    expect(odd.headers.get("set-cookie")).toBeNull();
    expect(await odd.text()).toContain('<option value="name" selected>Name</option>');

    // Merge requests have their own order.
    const mrs = await get("/team/api/-/merge_requests?sort=created", cookie);
    expect(mrs.headers.get("set-cookie")).toContain("diffmap_sort_mrs=created");
    expect(asked.mergeRequests.at(-1)).toEqual({ state: "opened", order: "created", page: 1 });
    expect(await mrs.text()).toContain('<option value="created" selected>Created date</option>');
    await get("/team/api/-/merge_requests", `${cookie}; diffmap_sort_mrs=title`);
    expect(asked.mergeRequests.at(-1)).toEqual({ state: "opened", order: "title", page: 1 });
  });

  it("lists a project's merge requests, by state", async () => {
    const cookie = await signIn();
    const r = await get("/team/api/-/merge_requests", cookie);
    const html = await r.text();
    expect(r.status).toBe(200);
    expect(html).toContain('<a href="/">Projects</a> / <a href="/groups/team"><bdi>Team</bdi></a> / <span><bdi>Api</bdi></span>');
    // Back goes to the project's group.
    expect(html).toContain('<a class="back" href="/groups/team" title="Back to Team">');
    expect(html).toContain('href="/team/api/-/merge_requests/42"');
    expect(html).toContain("Trim emails on login");
    expect(html).toContain('<span class="pill">Draft</span>');
    expect(html).toContain('<span class="mono">feature/creds</span> → <span class="mono">main</span>');
    expect(html).toContain("2 comments");
    expect(html).toContain('<a href="/team/api/-/merge_requests?sort=updated" aria-current="page">Open<span class="cnt" data-count="opened"></span></a>');
    expect(asked.mergeRequests.at(-1)).toEqual({ state: "opened", order: "updated", page: 1 });
    // Labels in their colours, a scoped one split in two.
    expect(html).toContain('<span class="gl-label scoped" style="--lb:#dc143c"><span class="k" style="background:#dc143c;color:#FFFFFF">priority</span><span class="v">high</span></span>');
    // Approvals and the pipeline are asked for after the page shows.
    // data-ask: open, so whether a reviewer requested changes is asked for too.
    expect(html).toContain('<span class="status" data-iid="42" data-project="team/api" data-ask></span>');
    const sum = await (await get("/api/team/api/-/merge_requests/summary?iids=42,7,x", cookie)).json();
    expect(sum).toEqual({
      items: {
        42: { approvals: { count: 0, required: 2, left: 2 }, pipeline: { id: 900, status: "success", webUrl: "https://gitlab.test/p/900" } },
        7: { approvals: { count: 0, required: 2, left: 2 }, pipeline: null },
      },
    });
    expect((await get("/api/team/api/-/merge_requests/summary?iids=42")).status).toBe(401);

    const merged = await (await get("/team/api/-/merge_requests?state=merged&page=3", cookie)).text();
    expect(asked.mergeRequests.at(-1)).toEqual({ state: "merged", order: "updated", page: 3 });
    expect(merged).toContain('aria-current="page">Merged<span class="cnt" data-count="merged"></span></a>');
    // Unknown states fall back to open ones; other spellings of the path go to the real one.
    await get("/team/api/-/merge_requests?state=nope", cookie);
    expect(asked.mergeRequests.at(-1)).toEqual({ state: "opened", order: "updated", page: 1 });
    expect((await get("/Team/API/-/merge_requests?state=merged", cookie)).headers.get("location")).toBe("/team/api/-/merge_requests?state=merged");
    expect((await get("/team/nope/-/merge_requests", cookie)).status).toBe(404);
  });

  it("filters a project's merge requests with GitLab's search bar and GitLab's own address", async () => {
    const cookie = await signIn();
    const q = "state=all&sort=created_asc&search=login&in=title&author_username=me&reviewer_id=None&not[assignee_username]=bot" +
      "&label_name[]=priority::high&label_name[]=bad,name&not[label_name][]=wip&milestone_title=v2.0&not[my_reaction_emoji]=eyes&draft=no" +
      "&source_branch=feature/a&target_branch=main&created_after=2026-11-01&created_before=nope&my_reaction_emoji=thumbsup&per_page=50&page=2";
    const r = await get(`/team/api/-/merge_requests?${q}`, cookie);
    const html = await r.text();
    expect(r.status).toBe(200);
    // "me" is the signed-in person; anything malformed is left out.
    expect(asked.mergeRequests.at(-1)).toEqual({
      state: "all", order: "created_asc", page: 2, perPage: 50,
      filters: {
        search: "login", searchIn: "title", author: "ali", reviewer: "none", notAssignee: "bot", labels: ["priority::high"], notLabels: ["wip"],
        milestone: "v2.0", myReaction: "thumbsup", notMyReaction: "eyes", draft: "no", sourceBranch: "feature/a", targetBranch: "main", createdAfter: "2026-11-01",
      },
    });
    // Each filter is a token: name, operator, value, and × to take it away.
    expect(html).toContain('<span class="tk-t">Author</span><span class="tk-o" title="is">=</span><span class="tk-v">');
    expect(html).toContain('<span class="tk-t">Assignee</span><span class="tk-o" title="is not">!=</span><span class="tk-v"><span>@bot</span>');
    expect(html).toContain('<span class="tk-t">Reviewer</span><span class="tk-o" title="is">=</span><span class="tk-v">None');
    expect(html).toContain('<span class="tk-v"><span>%v2.0</span>');
    expect(html).toContain('<input class="fsb-in" id="fsb-in" name="search" value="login"');
    // Tabs and the sort keep the filters, and the direction button turns the order round.
    expect(html).toMatch(/href="[^"]*search=login[^"]*author_username=me[^"]*per_page=50" aria-current="page">All</);
    expect(html).toContain('<option value="created_asc" selected>Created date</option>');
    expect(html).toMatch(/<a class="sdir" href="\/team\/api\/-\/merge_requests\?state=all&amp;sort=created&amp;search=login/);
    // The same list in GitLab, with the same filters.
    expect(html).toContain('href="https://gitlab.test/team/api/-/merge_requests?state=all&amp;search=login&amp;in=title&amp;author_username=ali&amp;not%5Bassignee_username%5D=bot&amp;reviewer_id=None');

    // The names diffmap used before still work.
    await get("/team/api/-/merge_requests?q=x&author=sara&label=ui&reaction=none", cookie);
    expect((asked.mergeRequests.at(-1) as { filters: unknown }).filters).toEqual({ search: "x", author: "sara", labels: ["ui"], myReaction: "none" });

    // What the bar asks for: counts for the tabs, people and branches to suggest.
    const api = "/api/team/api/-/merge_requests";
    expect(await (await get(`${api}/counts?author_username=me`, cookie)).json()).toEqual({ counts: { opened: 3, merged: 1, closed: 0, all: 4 } });
    expect(asked.notes.at(-1)).toEqual({ counts: { author: "ali" } });
    expect((await (await get(`${api}/users?q=om`, cookie)).json()).users.length).toBeGreaterThan(0);
    expect(await (await get(`${api}/branches?q=fea`, cookie)).json()).toEqual({ branches: ["feature/creds"] });
    expect((await get(`${api}/counts`)).status).toBe(401);
  });

  it("filters by whether I approved, with two buttons", async () => {
    const cookie = await signIn();
    const list = "/team/api/-/merge_requests";
    const all = await (await get(`${list}?author_username=sara`, cookie)).text();
    expect(all).toContain(`<a href="${list}?sort=updated&amp;author_username=sara&amp;my_approval=yes" role="button" aria-pressed="false"`);
    expect(all).toContain(`<a href="${list}?sort=updated&amp;author_username=sara&amp;my_approval=no" role="button" aria-pressed="false"`);

    // Not approved by me.
    const no = await (await get(`${list}?author_username=sara&my_approval=no`, cookie)).text();
    expect((asked.mergeRequests.at(-1) as { filters: unknown }).filters).toEqual({ author: "sara", notApprovedBy: "ali" });
    // Pressed; a second click shows all again, and the other button swaps.
    expect(no).toContain(`<a href="${list}?sort=updated&amp;author_username=sara" role="button" aria-pressed="true"`);
    expect(no).toContain(`<a href="${list}?sort=updated&amp;author_username=sara&amp;my_approval=yes" role="button" aria-pressed="false"`);
    // The search bar keeps it as it searches; in GitLab it is GitLab's own filter.
    expect(no).toContain('<input type="hidden" name="my_approval" value="no">');
    expect(no).toContain("not%5Bapproved_by_usernames%5D%5B%5D=ali");

    // Approved by me.
    const yes = await (await get(`${list}?my_approval=yes`, cookie)).text();
    expect((asked.mergeRequests.at(-1) as { filters: unknown }).filters).toEqual({ approvedBy: "ali" });
    expect(yes).toContain("approved_by_usernames%5B%5D=ali");

    // The tabs' counts ask the same.
    await get("/api/team/api/-/merge_requests/counts?my_approval=no", cookie);
    expect(asked.notes.at(-1)).toEqual({ counts: { notApprovedBy: "ali" } });
  });

  it("lists what waits on me as an author: changes requested, or threads unresolved", async () => {
    const cookie = await signIn();
    const list = "/team/api/-/merge_requests";
    const all = await (await get(list, cookie)).text();
    expect(all).toContain(`<a href="${list}?sort=updated&amp;waiting=me" role="button" aria-pressed="false"`);

    const mine = await (await get(`${list}?state=merged&waiting=me`, cookie)).text();
    // GitLab is asked for the person's own open ones, a page of 100; diffmap picks out the rest.
    expect(asked.mergeRequests.at(-1)).toMatchObject({ state: "opened", page: 1, perPage: 100, filters: { author: "ali" } });
    expect(mine).toContain(`<a href="${list}?sort=updated" role="button" aria-pressed="true"`);
    expect(mine).toContain('aria-current="page">Open<'); // on the Open tab, whatever was asked
    // !42: Omar requested changes. !43: nobody did, and no threads are open, so it isn't listed.
    expect(mine).toContain('<span class="pill chg" title="Changes requested by Omar H">Changes requested</span>');
    expect(mine).toContain(">Trim emails on login<");
    expect(mine).not.toContain(">Rate-limit logins<");
    expect(mine).toContain('<input type="hidden" name="waiting" value="me">');
    // GitLab can't count these, so the tabs say no numbers; in GitLab the link is the author filter.
    expect(await (await get("/api/team/api/-/merge_requests/counts?waiting=me", cookie)).json()).toEqual({ counts: null });
    expect(mine).toContain("author_username=ali");

    // Any list: a reviewer's request for changes is asked for with the approvals and pipeline.
    const summary = await (await get("/api/team/api/-/merge_requests/summary?iids=42,43&ask=42,43", cookie)).json();
    expect(summary.items[42].changesRequestedBy).toEqual(["Omar H"]);
    expect(summary.items[43].changesRequestedBy).toBeUndefined();
    const { errors, window } = await runPage(all, {
      url: `http://map.test${list}`,
      fetchJson: (u) => (u.includes("/summary?") ? summary : undefined),
    });
    expect(errors).toEqual([]);
    const pills = [...window.document.querySelectorAll(".row .name .pill.chg")].map((p) => p.getAttribute("title"));
    expect(pills).toEqual(["Changes requested by Omar H"]);
    window.close();
  });

  it("refuses projects bigger than 10 GB", async () => {
    const cookie = await signIn();
    // Their list says so, and sends the merge requests to GitLab instead.
    const list = await (await get("/team/huge/-/merge_requests", cookie)).text();
    expect(list).toContain("This project's code is 12 GB, and diffmap opens projects up to 10 GB");
    expect(list).toContain('href="https://gitlab.test/team/huge/-/merge_requests/42"');
    expect(list).not.toContain('href="/team/huge/-/merge_requests/42"');
    // Opening one anyway is refused before anything is downloaded.
    const r = await get("/team/huge/-/merge_requests/42", cookie);
    expect(r.status).toBe(413);
    const html = await r.text();
    expect(html).toContain("Project too big");
    expect(html).toContain("team/huge is too big for diffmap: its code is 12 GB, and diffmap opens projects up to 10 GB.");
    const api = await get("/api/team/huge/-/merge_requests/42/status", cookie);
    expect(api.status).toBe(413);
  });

  it("remembers what each user marked as viewed", async () => {
    const cookie = await signIn();
    const api = "/api/team/api/-/merge_requests/42/viewed";
    const r = await postJson(api, cookie, { id: "file:src/auth.ts", rev: "abc", viewed: true });
    expect(await r.json()).toEqual({ viewed: { "file:src/auth.ts": "abc" } });

    // A new sign-in (another browser) sees the same marks.
    const { html } = await openMap(await signIn());
    expect(html).toContain('"viewed":{"file:src/auth.ts":"abc"}');
    expect((await postJson(api, cookie, { id: 5 })).status).toBe(400);
    // A mark needs the version that was viewed; removing one does not.
    expect((await postJson(api, cookie, { id: "file:src/auth.ts", viewed: true })).status).toBe(400);
    const off = await postJson(api, cookie, { id: "file:src/auth.ts", viewed: false });
    expect(await off.json()).toEqual({ viewed: {} });
  });

  it("keeps the commits a file was viewed at, to show what changed since", async () => {
    const cookie = await signIn();
    const api = "/api/team/api/-/merge_requests/42/viewed";
    const head = "a".repeat(40), base = "b".repeat(40);
    const r = await postJson(api, cookie, { id: "file:src/auth.ts", rev: "abc", head, base, viewed: true });
    expect(await r.json()).toEqual({ viewed: { "file:src/auth.ts": `abc@${head}@${base}` } });
    // Anything that isn't a commit id is left out.
    const odd = await postJson(api, cookie, { id: "file:src/auth.ts", rev: "abc", head: "../x", viewed: true });
    expect(await odd.json()).toEqual({ viewed: { "file:src/auth.ts": "abc" } });
    expect((await postJson(api, cookie, { id: "file:src/auth.ts", rev: "a@b", viewed: true })).status).toBe(400);

    const since = "/api/team/api/-/merge_requests/42/since";
    expect((await get(`${since}?path=src/auth.ts&head=nope`, cookie)).status).toBe(400);
    // This code cache can't tell, so the page shows the whole change.
    expect(await (await get(`${since}?path=src/auth.ts&head=${head}&base=${base}`, cookie)).json()).toEqual({ unavailable: true });
    expect((await get(`${since}?path=src/auth.ts&head=${head}`)).status).toBe(401);
  });

  it("sends pages whose scripts parse, and run without errors", async () => {
    const pages = [
      "/team/api/-/merge_requests/42", // the Overview, while the code is fetched (pending)
      "/",
      "/?q=api",
      "/groups/team",
      "/groups/team/-/merge_requests",
      "/groups/team/-/merge_requests/new",
      "/team/api/-/merge_requests",
      "/team/api/-/merge_requests?state=merged&label_name[]=bug",
      "/team/api/-/merge_requests/new",
      "/team/api/-/merge_requests/new?merge_request%5Bsource_branch%5D=feature%2Fnew&merge_request%5Btarget_branch%5D=main",
    ];
    const signIn200 = await get("/"); // signed out: the sign-in page
    expect(signIn200.status).toBe(200);
    expect(scriptSyntaxErrors(await signIn200.text())).toEqual([]);

    const cookie = await signIn();
    const sent: { path: string; html: string }[] = [];
    for (const path of pages) {
      const r = await get(path, cookie);
      expect(r.status, path).toBe(200);
      sent.push({ path, html: await r.text() });
    }
    sent.push({ path: "map", html: (await openMap(cookie)).html });

    for (const { path, html } of sent) {
      expect(inlineScripts(html).length, path).toBeGreaterThan(0);
      expect(scriptSyntaxErrors(html), path).toEqual([]);
    }
    for (const { path, html } of sent) {
      const { errors, window } = await runPage(html, { url: `http://map.test${path === "map" ? pages[0] : path}` });
      expect(errors, path).toEqual([]);
      window.close();
    }
  });

  it("shows each comment on code in the Overview with its lines, and goes back from Changes to the Overview", async () => {
    const { html } = await openMap(await signIn());
    const url = "http://map.test/team/api/-/merge_requests/42";
    const { errors, window } = await runPage(html, { url, referrer: "http://map.test/groups/team/-/merge_requests?label_name[]=bug" });
    expect(errors).toEqual([]);
    const doc = window.document;
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 50 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    };

    // The comment on src/auth.ts line 2: a small window on the file, with its line and the ones above it.
    const win = doc.querySelector("#ovact .ocode")!;
    expect(win.querySelector(".och")!.textContent).toBe("src/auth.ts" + "line 2");
    const rows = [...win.querySelectorAll(".ocb .dl")];
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.at(-1)!.classList.contains("here")).toBe(true);
    expect(rows.at(-1)!.querySelector(".ln")!.textContent).toBe("2");
    expect(win.querySelector("[id], .sym, .bl")).toBeNull(); // copies: no ids twice on the page, nothing to select

    // On the Overview the way back goes to the list the reader came from.
    const back = doc.querySelector<HTMLAnchorElement>(".hbtn.back")!;
    expect(back.textContent).toBe("Merge requests");
    expect(back.getAttribute("href")).toBe("/groups/team/-/merge_requests?label_name[]=bug");
    // The code's keys do nothing while the code is hidden.
    doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "v", bubbles: true }));
    expect(doc.querySelector<HTMLInputElement>(".fv")!.checked).toBe(false);

    // Clicking the window opens Changes, as a step the browser's Back returns from.
    (win.querySelector(".ocb .dl.here .tx") as HTMLElement).click();
    expect(doc.body.classList.contains("tab-ov")).toBe(false);
    expect(window.location.hash).toBe("#changes");
    expect(back.textContent).toBe("Overview");
    expect(back.getAttribute("href")).toBe("/team/api/-/merge_requests/42");
    window.history.back();
    await until(() => doc.body.classList.contains("tab-ov"));
    expect(doc.body.classList.contains("tab-ov")).toBe(true);
    expect(back.textContent).toBe("Merge requests");

    // In Changes, the button at the top left goes back to the Overview, not to the list.
    doc.getElementById("tabch")!.click();
    expect(doc.body.classList.contains("tab-ov")).toBe(false);
    back.click();
    await until(() => doc.body.classList.contains("tab-ov"));
    expect(doc.body.classList.contains("tab-ov")).toBe(true);
    expect(window.location.hash).toBe("");
    // Forward is Changes again.
    window.history.forward();
    await until(() => !doc.body.classList.contains("tab-ov"));
    expect(doc.body.classList.contains("tab-ov")).toBe(false);
    window.close();
  });

  it("shows a thread written on an earlier version under its file, with the code it was about then", async () => {
    const cookie = await signIn();
    const { html } = await openMap(cookie);
    const api = "/api/team/api/-/merge_requests/42";
    // The code at that version, up to the line.
    const code = await (await get(`${api}/code?sha=${mr.diffRefs.baseSha}&path=src/auth.ts&line=2`, cookie)).json();
    expect(code).toEqual({ start: 1, lines: ["export function login(email: string) {", "  return email;"] });
    expect((await get(`${api}/code?sha=nope&path=src/auth.ts&line=2`, cookie)).status).toBe(400);
    expect((await postJson(`${api}/code`, cookie, {})).status).toBe(405);

    const { errors, window } = await runPage(html, {
      url: "http://map.test/team/api/-/merge_requests/42",
      fetchJson: (u) => (u.includes("/code?") ? code : undefined),
    });
    expect(errors).toEqual([]);
    const doc = window.document;
    const card = doc.querySelector('.fsec[data-path="src/auth.ts"]')!;
    // Not on today's line 2 (that is d1's), but under the file's name, marked outdated.
    const old = card.querySelector('.fcs .thread[data-id="d2"]')!;
    expect(old.classList.contains("outdated")).toBe(true);
    expect(old.querySelector(".tout .toh")!.textContent).toContain("On line 2 of an earlier version");
    expect([...old.querySelectorAll(".tout .tol")].map((r) => r.textContent)).toEqual(["1export function login(email: string) {", "2  return email;"]);
    expect(old.querySelector(".tout .tol.here .ton")!.textContent).toBe("2");
    const onLine = [...card.querySelectorAll(".dl.has-c + .thread")].map((t) => (t as HTMLElement).dataset.id);
    expect(onLine).toEqual(["d1"]);
    // In the Overview it names the file, not a line of today's code.
    const ov = [...doc.querySelectorAll("#ovact .thread")].find((t) => (t as HTMLElement).dataset.id === "d2")!;
    expect(ov.closest("li")!.querySelector(".ocl")).toBeNull();
    expect(ov.querySelector(".ocb")).toBeNull();
    // The Comments tab says so.
    expect([...doc.querySelectorAll("#cpane .ref .rn")].map((r) => r.textContent)).toContain("src/auth.ts · outdated");
    window.close();
  });

  it("keeps comments pending in a review, then submits them together", async () => {
    const cookie = await signIn();
    const api = "/api/team/api/-/merge_requests/42";
    drafts = [];
    // Pending comments: on a line, as a reply, and on a line GitLab refuses (it quotes the line instead).
    const a = await postJson(`${api}/drafts`, cookie, { body: "Trim both ends?", position: { path: "src/auth.ts", oldLine: null, newLine: 2 } });
    expect(a.status).toBe(201);
    expect((await a.json()).fallback).toBe(false);
    expect((await postJson(`${api}/drafts`, cookie, { body: "Agreed", discussionId: "d1", resolve: true })).status).toBe(201);
    const c = await (await postJson(`${api}/drafts`, cookie, {
      body: "Also here", code: "  return login(\"a\");", position: { path: "src/checkout.ts", oldLine: null, newLine: 3 }, outside: true,
    })).json();
    expect(c.fallback).toBe(true);
    expect(c.draft.body).toContain("src/checkout.ts:3");
    expect(c.draft.position).toBeNull();
    expect((await postJson(`${api}/drafts`, cookie, { body: " " })).status).toBe(400);
    expect((await postJson(`${api}/drafts`, cookie, { body: "x", discussionId: "../d1" })).status).toBe(400);
    const list = await (await get(`${api}/drafts`, cookie)).json();
    expect(list.drafts.map((d: DraftNote) => d.body)).toEqual(["Trim both ends?", "Agreed", c.draft.body]);
    expect((await fetch(base + `${api}/drafts/102`, { method: "DELETE", headers: { cookie, "Content-Type": "application/json" }, body: "{}" })).status).toBe(200);
    expect(drafts.length).toBe(2);

    // The page shows them where they go, and a Submit review button with their count.
    const { html } = await openMap(cookie);
    const { errors, window } = await runPage(html, {
      url: "http://map.test/team/api/-/merge_requests/42",
      fetchJson: (u, init) => {
        if (u.endsWith("/drafts") && init?.method === "POST") {
          return { draft: { id: 200, body: JSON.parse(String(init.body)).body, position: { path: "src/auth.ts", oldLine: null, newLine: 1 }, discussionId: null, resolve: false }, fallback: false };
        }
        if (u.endsWith("/review")) {
          return {
            applied: true, reviewers: [],
            approvals: { userHasApproved: false, userCanApprove: true, approvedBy: [] },
            discussions: [
              { id: "d1", resolved: true, resolvable: true, position: { path: "src/auth.ts", oldLine: null, newLine: 2 }, notes: [
                { id: 1, author: { name: "Sara K", username: "sara" }, body: "Why trim here?", createdAt: "t" },
                { id: 31, author: { name: "Ali R", username: "ali" }, body: "Agreed", createdAt: "t" },
              ] },
              { id: "d9", resolved: false, resolvable: true, position: { path: "src/auth.ts", oldLine: null, newLine: 2 }, notes: [
                { id: 32, author: { name: "Ali R", username: "ali" }, body: "Trim both ends?", createdAt: "t" },
              ] },
            ],
          };
        }
        return undefined;
      },
    });
    expect(errors).toEqual([]);
    const doc = window.document;
    const btn = doc.getElementById("review")!;
    expect(btn.hidden).toBe(false);
    expect(btn.querySelector(".rvn")!.textContent).toBe("2");
    const card = doc.querySelector('.fsec[data-path="src/auth.ts"]')!;
    expect(card.querySelector(".thread.pending .nb")!.textContent).toBe("Trim both ends?");
    const reply = card.querySelector('.thread[data-id="d1"] .note.pending')!;
    expect(reply.textContent).toContain("Agreed");
    expect(reply.textContent).toContain("Resolves the thread");

    // A new comment on a line: with a review under way, "Add to review" is the main button.
    const row = [...card.querySelectorAll(".code > .dl")].find((r) => r.querySelector(".ln")!.textContent === "1")!;
    (row.querySelector(".ln") as HTMLElement).click();
    const box = card.querySelector(".composer.new")!;
    const add = box.querySelector<HTMLButtonElement>(".draftbtn")!;
    expect(add.textContent).toBe("Add to review");
    expect(add.classList.contains("primary")).toBe(true);
    expect([...box.querySelectorAll(".hbtn")].map((b) => b.textContent)).toEqual(["Cancel", "Add to review", "Comment now"]);
    box.querySelector("textarea")!.value = "And here";
    add.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(card.querySelector(".composer.new")).toBeNull();
    expect(btn.querySelector(".rvn")!.textContent).toBe("3");
    expect([...card.querySelectorAll(".thread.pending .nb")].map((n) => n.textContent)).toContain("And here");

    // Submit: the pending comments become comments, the thread they resolve is resolved.
    btn.click();
    const dlg = doc.querySelector(".rvdlg")!;
    expect(dlg.querySelector("p")!.textContent).toContain("Your 3 pending comments are posted together");
    expect([...dlg.querySelectorAll(".rvopt b")].map((b) => b.textContent)).toEqual(["Comment", "Approve", "Request changes"]);
    (dlg.querySelector('input[value="approve"]') as HTMLInputElement).click();
    dlg.querySelector("textarea")!.value = "Nearly there";
    [...dlg.querySelectorAll<HTMLButtonElement>(".row button")].find((b) => b.textContent === "Submit review")!.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(btn.hidden).toBe(true);
    expect(doc.querySelectorAll(".note.pending").length).toBe(0);
    expect(card.querySelector('.thread[data-id="d1"]')!.classList.contains("resolved")).toBe(true);
    expect(card.querySelector('.thread[data-id="d1"]')!.textContent).toContain("Agreed");
    expect(card.querySelector('.thread[data-id="d9"]')!.textContent).toContain("Trim both ends?");
    window.close();

    // And on the server: the verdict, the summary and the pending comments, all at once.
    const r = await postJson(`${api}/review`, cookie, { verdict: "approve", body: "Nearly there" });
    expect(r.status).toBe(200);
    expect(reviews.at(-1)).toEqual({ verdict: "approve", body: "Nearly there", drafts: ["Trim both ends?", "Agreed"] });
    expect((await r.json()).discussions.length).toBeGreaterThan(0);
    expect((await postJson(`${api}/review`, cookie, { verdict: "comment" })).status).toBe(400); // nothing pending, no summary
    expect((await postJson(`${api}/review`, cookie, { verdict: "lgtm" })).status).toBe(400);
  });

  it("counts the unresolved threads, goes through them, hides resolved ones, and resolves with a reply", async () => {
    drafts = [];
    const { html } = await openMap(await signIn());
    const sent: { url: string; body: unknown }[] = [];
    const { errors, window } = await runPage(html, {
      url: "http://map.test/team/api/-/merge_requests/42#changes",
      fetchJson: (u, init) => {
        if (init?.method === "POST") sent.push({ url: u.replace(/^.*merge_requests\/42/, ""), body: JSON.parse(String(init.body)) });
        if (u.endsWith("/d1/notes")) return { id: 77, author: { name: "Ali R", username: "ali" }, body: "Done in the next push", createdAt: "t" };
        if (u.endsWith("/d1/resolve")) return { resolved: true };
        return undefined;
      },
    });
    expect(errors).toEqual([]);
    const doc = window.document;
    const unres = doc.getElementById("unres")!;
    expect(unres.hidden).toBe(false);
    expect(unres.textContent).toBe("2 unresolved threads ↓");
    expect(doc.querySelector("#cpane .cbar .cbn")!.textContent).toBe("2 of 2 threads unresolved");

    // U goes to the first, then the next, then round again.
    const press = () => doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "u", bubbles: true }));
    const flashed = () => [...doc.querySelectorAll(".thread.flash")].map((t) => (t as HTMLElement).dataset.id);
    press();
    expect(flashed()).toEqual(["d2"]); // under the file's name, above its code
    press();
    expect(flashed().sort()).toEqual(["d1", "d2"]); // then the one on line 2
    doc.querySelectorAll(".thread.flash").forEach((x) => x.classList.remove("flash"));
    press();
    expect(flashed()).toEqual(["d2"]); // and round again

    // Reply and resolve in one step.
    const t = doc.querySelector('#ed .thread[data-id="d1"]')!;
    (t.querySelector(".tfoot .link") as HTMLElement).click();
    const box = t.querySelector(".composer")!;
    box.querySelector("textarea")!.value = "Done in the next push";
    (box.querySelector(".crsv input") as HTMLInputElement).click();
    [...box.querySelectorAll<HTMLButtonElement>(".hbtn")].find((b) => b.textContent === "Reply")!.click();
    await new Promise((r) => setTimeout(r, 30));
    expect(sent.map((x) => x.url)).toEqual(["/discussions/d1/notes", "/discussions/d1/resolve"]);
    expect(sent[1].body).toEqual({ resolved: true });
    expect(t.classList.contains("resolved")).toBe(true);
    expect(t.textContent).toContain("Done in the next push");
    expect(unres.textContent).toBe("1 unresolved thread ↓");
    expect(doc.querySelector("#cpane .cbar .cbn")!.textContent).toBe("1 of 2 threads unresolved");

    // Hide resolved: the resolved thread goes out of the way, and that is remembered.
    const hide = doc.querySelector<HTMLInputElement>("#cpane .cbar input[type=checkbox]")!;
    hide.click();
    expect(doc.body.classList.contains("hide-res")).toBe(true);
    expect(window.localStorage.getItem("diffmap:hideResolved")).toBe("1");
    hide.click();
    expect(doc.body.classList.contains("hide-res")).toBe(false);
    window.close();
  });

  it("shows what others write, and says when new commits come, while the page is open", async () => {
    drafts = [];
    const cookie = await signIn();
    // What the page polls: the threads now (outdated marked), and the head.
    const polled = await (await get("/api/team/api/-/merge_requests/42/discussions", cookie)).json();
    expect(polled.headSha).toBe(mr.diffRefs.headSha);
    expect(polled.discussions.map((d: { id: string; outdated?: boolean }) => [d.id, !!d.outdated])).toEqual([["d1", false], ["d2", true]]);

    const { html } = await openMap(cookie);
    const omar = { name: "Omar H", username: "omar" };
    const now = {
      headSha: "f".repeat(40),
      discussions: [
        { ...polled.discussions[0], resolved: true, notes: [...polled.discussions[0].notes, { id: 61, author: omar, body: "Fixed now", createdAt: "t" }] },
        polled.discussions[1],
        // Written on the new head: its line 1 is not this page's line 1.
        { id: "d5", resolved: false, resolvable: true, position: { path: "src/auth.ts", oldLine: null, newLine: 1, headSha: "f".repeat(40) },
          notes: [{ id: 62, author: omar, body: "One more thing", createdAt: "t" }] },
      ],
    };
    const { errors, window } = await runPage(html, {
      url: "http://map.test/team/api/-/merge_requests/42#changes",
      fetchJson: (u, init) => (u.endsWith("/merge_requests/42/discussions") && !init?.method ? now : undefined),
    });
    expect(errors).toEqual([]);
    const doc = window.document;
    // Coming back into view asks at once (otherwise every 30 seconds).
    doc.dispatchEvent(new window.Event("visibilitychange"));
    await new Promise((r) => setTimeout(r, 30));
    const card = doc.querySelector('.fsec[data-path="src/auth.ts"]')!;
    const d1 = card.querySelector('.thread[data-id="d1"]')!;
    expect(d1.textContent).toContain("Fixed now");
    expect(d1.classList.contains("resolved")).toBe(true);
    const d5 = card.querySelector('.fcs .thread[data-id="d5"]')!; // under the file's name, not on this page's line 1
    expect(d5.querySelector(".tout .toh")!.textContent).toContain("newer version");
    expect(doc.querySelector("#ovact")!.textContent).toContain("One more thing");
    expect([...doc.querySelectorAll(".toast")].map((t) => t.textContent)).toContain("2 new comments came in.");
    expect(doc.querySelector(".pushbar")!.textContent).toContain("New commits were pushed since this page loaded.");
    expect(doc.getElementById("ccount")!.textContent).toBe("3");
    // Asked again: nothing new, nothing said twice.
    doc.dispatchEvent(new window.Event("visibilitychange"));
    await new Promise((r) => setTimeout(r, 30));
    expect(doc.querySelectorAll(".pushbar").length).toBe(1);
    expect(card.querySelectorAll('.thread[data-id="d5"]').length).toBe(1);
    expect(d1.querySelectorAll(".note").length).toBe(2);
    window.close();
  });

  it("shows the merge request's history among the comments by time, filters it, and adds what happens while open", async () => {
    const cookie = await signIn();
    // The page polls the activity with the threads.
    const polled = await (await get("/api/team/api/-/merge_requests/42/discussions", cookie)).json();
    expect(polled.activity.map((e: ActivityEvent) => e.id)).toEqual(["note:500", "label:7", "note:501"]);

    const { html } = await openMap(cookie);
    const omar = { name: "Omar H", username: "omar" };
    const later: ActivityEvent = { id: "note:502", kind: "review", author: omar, createdAt: "2026-11-02T11:00:00Z", text: "requested review from @ali" };
    const { errors, window } = await runPage(html, {
      url: "http://map.test/team/api/-/merge_requests/42",
      fetchJson: (u, init) =>
        u.endsWith("/merge_requests/42/discussions") && !init?.method
          ? { headSha: mr.diffRefs.headSha, discussions: polled.discussions, activity: [...polled.activity, later] }
          : undefined,
    });
    expect(errors).toEqual([]);
    const doc = window.document;
    const act = doc.getElementById("ovact")!;
    const order = () =>
      [...act.children].map((li) => (li as HTMLElement).dataset.id ?? (li.querySelector(".thread") as HTMLElement | null)?.dataset.id ?? li.className);
    // One timeline, oldest first: the commit, the first thread, the label, the second thread, the approval.
    expect(order()).toEqual(["note:500", "d1", "label:7", "d2", "note:501"]);
    const [commit, , label, , approval] = [...act.children] as HTMLElement[];
    expect(commit.querySelector(".evh")!.textContent).toMatch(/^S?Sara K added 1 commit · \S/);
    expect(commit.querySelector(".evmore li")!.textContent).toBe("abc12345 - Trim the <img src=x onerror=alert(1)> email");
    expect(commit.querySelector(".evmore code")!.textContent).toBe("abc12345");
    expect(act.querySelector("img:not(.av img)")).toBeNull(); // GitLab's text is text
    expect(label.querySelector(".evx")!.textContent).toBe("added bug label");
    expect((label.querySelector(".gl-label") as HTMLElement).style.background).toBeTruthy(); // in its colour
    expect(approval.dataset.kind).toBe("approval");
    expect(approval.querySelector("time")!.getAttribute("datetime")).toBe("2026-11-03T09:00:00Z");
    expect(act.querySelector("li.ev.appr")).toBeNull(); // the approval is said once, with its time

    // GitLab's filter: comments only, history only, all; remembered.
    const filter = doc.getElementById("ovfilter") as HTMLSelectElement;
    const shown = () => [...act.children].filter((li) => window.getComputedStyle(li).display !== "none").length;
    expect(shown()).toBe(5);
    filter.value = "comments";
    filter.dispatchEvent(new window.Event("change"));
    expect(act.dataset.show).toBe("comments");
    expect(shown()).toBe(2);
    expect(window.localStorage.getItem("diffmap:activity")).toBe("comments");
    filter.value = "history";
    filter.dispatchEvent(new window.Event("change"));
    expect(shown()).toBe(3);
    filter.value = "all";
    filter.dispatchEvent(new window.Event("change"));
    expect(shown()).toBe(5);

    // While open: a new event goes where its time says, once.
    doc.dispatchEvent(new window.Event("visibilitychange"));
    await new Promise((r) => setTimeout(r, 30));
    expect(order()).toEqual(["note:500", "d1", "label:7", "d2", "note:502", "note:501"]);
    expect(act.querySelector('[data-id="note:502"] .evx')!.textContent).toBe("requested review from @ali");
    doc.dispatchEvent(new window.Event("visibilitychange"));
    await new Promise((r) => setTimeout(r, 30));
    expect(act.querySelectorAll('[data-id="note:502"]').length).toBe(1);
    window.close();
  });

  it("inserts a suggested change with the line's code, where GitLab can apply one", async () => {
    drafts = [];
    const { html } = await openMap(await signIn());
    const { errors, window } = await runPage(html, { url: "http://map.test/team/api/-/merge_requests/42#changes" });
    expect(errors).toEqual([]);
    const doc = window.document;
    const card = doc.querySelector('.fsec[data-path="src/auth.ts"]')!;
    const rowOf = (cls: string) => [...card.querySelectorAll(`.code > .dl.${cls}`)][0] as HTMLElement;
    const F = "`".repeat(3);

    // A new line: the button puts its code in a suggestion block, the cursor after the code.
    (rowOf("add").querySelector(".ln") as HTMLElement).click();
    let box = card.querySelector(".composer.new")!;
    const ta = box.querySelector("textarea")!;
    ta.value = "Lowercase it too.";
    ta.setSelectionRange(ta.value.length, ta.value.length);
    (box.querySelector(".tool-suggest") as HTMLElement).click();
    expect(ta.value).toBe(`Lowercase it too.\n${F}suggestion:-0+0\n  return email.trim();\n${F}`);
    expect(ta.selectionStart).toBe(ta.value.indexOf("trim();") + "trim();".length);

    // A removed line: GitLab can't apply a suggestion there, so there is no button.
    (rowOf("del").querySelector(".lo") as HTMLElement).click();
    box = card.querySelector(".composer.new")!;
    expect(box.querySelector(".tool-suggest")).toBeNull();

    // A reply on a thread on a new line has it; one on the outdated thread doesn't.
    (card.querySelector('.thread[data-id="d1"] .tfoot .link') as HTMLElement).click();
    expect(card.querySelector('.thread[data-id="d1"] .composer .tool-suggest')).not.toBeNull();
    (card.querySelector('.thread[data-id="d2"] .tfoot .link') as HTMLElement).click();
    expect(card.querySelector('.thread[data-id="d2"] .composer')).not.toBeNull();
    expect(card.querySelector('.thread[data-id="d2"] .composer .tool-suggest')).toBeNull();
    window.close();
  });

  it("writes comments like GitLab: toolbar, shortcuts, lists that carry on, preview, and suggestions as you type", async () => {
    drafts = [];
    const { html } = await openMap(await signIn());
    const { errors, window } = await runPage(html, {
      url: "http://map.test/team/api/-/merge_requests/42#changes",
      fetchJson: (u) => (u.includes("/members?q=") ? { users: [{ id: 8, name: "Sami T", username: "sami", avatarUrl: null }] } : undefined),
    });
    expect(errors).toEqual([]);
    const doc = window.document;
    const card = doc.querySelector('.fsec[data-path="src/auth.ts"]')!;
    (card.querySelector(".code > .dl.add .ln") as HTMLElement).click();
    const box = card.querySelector(".composer.new")!;
    const ta = box.querySelector("textarea")!;
    expect([...box.querySelectorAll(".mdtab")].map((t) => t.textContent)).toEqual(["Write", "Preview"]);
    expect([...box.querySelectorAll(".mdtool")].map((b) => b.getAttribute("aria-label"))).toEqual([
      "Insert suggestion", "Bold", "Italic", "Strikethrough", "Insert a quote", "Insert code", "Add a link",
      "Add a bullet list", "Add a numbered list", "Add a checklist", "Add a collapsible section", "Add a table", "Attach a file or image",
    ]);
    const tool = (k: string) => (box.querySelector(`.tool-${k}`) as HTMLElement).click();
    const set = (v: string, a = v.length, b = a) => { ta.value = v; ta.setSelectionRange(a, b); };
    const key = (k: string, o: KeyboardEventInit = {}) => ta.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o }));
    const type = (v: string) => { set(v); ta.dispatchEvent(new window.Event("input", { bubbles: true })); };
    const selected = () => ta.value.slice(ta.selectionStart, ta.selectionEnd);

    // Marks round the selection, and off again; with nothing selected, a word to type over.
    set("fix this", 4, 8);
    tool("bold");
    expect(ta.value).toBe("fix **this**");
    expect(selected()).toBe("this");
    tool("bold");
    expect(ta.value).toBe("fix this");
    key("i", { ctrlKey: true });
    expect(ta.value).toBe("fix _this_");
    set("see ");
    key("k", { ctrlKey: true });
    expect(ta.value).toBe("see [](url)");
    expect(selected()).toBe("url");
    set("a\nb", 0, 3);
    tool("quote");
    expect(ta.value).toBe("> a\n> b");

    // Lists: the toolbar starts one, Enter carries it on, Enter on an empty item ends it.
    set("");
    tool("ol");
    expect(ta.value).toBe("1. ");
    set("1. first");
    key("Enter");
    expect(ta.value).toBe("1. first\n2. ");
    key("Enter");
    expect(ta.value).toBe("1. first\n");
    set("- [x] done");
    key("Enter");
    expect(ta.value).toBe("- [x] done\n- [ ] ");
    set("plain");
    key("Enter"); // not a list: left to the browser
    expect(ta.value).toBe("plain");

    // A table on lines of its own, its first header selected.
    set("Compare:");
    tool("table");
    expect(ta.value).toBe("Compare:\n\n| header | header |\n| ------ | ------ |\n| cell | cell |\n| cell | cell |");
    expect(selected()).toBe("header");

    // Preview: the comment as it will show.
    set("**Hi** @sara\n\n- [ ] check");
    (box.querySelectorAll(".mdtab")[1] as HTMLElement).click();
    const pv = box.querySelector(".mdprev")!;
    expect(ta.hidden).toBe(true);
    expect(pv.innerHTML).toContain("<strong>Hi</strong>");
    expect(pv.querySelector(".mdmention")!.textContent).toBe("@sara");
    expect(pv.querySelector('li.task input[type="checkbox"]')).not.toBeNull();
    (box.querySelectorAll(".mdtab")[0] as HTMLElement).click();
    expect(ta.hidden).toBe(false);

    // @: the people taking part first (not you), then GitLab's members.
    const menu = box.querySelector(".acmenu") as HTMLElement;
    type("thanks @sa");
    expect(menu.hidden).toBe(false);
    expect([...menu.querySelectorAll(".acitem b")].map((b) => b.textContent)).toEqual(["Sara K"]);
    await new Promise((r) => setTimeout(r, 20));
    expect([...menu.querySelectorAll(".acitem .acsub")].map((b) => b.textContent)).toEqual(["@sara", "@sami"]);
    key("ArrowDown");
    key("Enter");
    expect(ta.value).toBe("thanks @sami ");
    expect(menu.hidden).toBe(true);
    // : emoji, after two letters.
    type("nice :t");
    expect(menu.hidden).toBe(true);
    type("nice :thu");
    expect(menu.querySelector(".acitem b")!.textContent).toBe(":thumbsup:");
    key("Tab");
    expect(ta.value).toBe("nice :thumbsup: ");
    // Esc closes the list, not the comment box.
    type("@s");
    key("Escape");
    expect(menu.hidden).toBe(true);
    expect(card.querySelector(".composer.new")).not.toBeNull();
    window.close();
  });

  it("attaches files to comments through GitLab: checks, a size limit, and GitLab's refusals passed on", async () => {
    const cookie = await signIn();
    const api = "/api/team/api/-/merge_requests/42/uploads";
    const up = (headers: Record<string, string>, body: string | Uint8Array<ArrayBuffer> = "png bytes", path = api) =>
      fetch(base + path, { method: "POST", headers: { cookie, ...headers }, body });
    uploads.length = 0;

    const r = await up({ "Content-Type": "image/png", "X-File-Name": encodeURIComponent("screen shot.png") });
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({
      alt: "screen shot.png", url: "/uploads/0123456789abcdef/screen shot.png", markdown: "![screen shot.png](/uploads/0123456789abcdef/screen shot.png)",
    });
    expect(uploads).toEqual([{ projectPath: "team/api", name: "screen shot.png", type: "image/png", text: "png bytes" }]);
    expect(logs.at(-1)).toBe("upload: team/api!42 by @ali (9 B)"); // the size, not the name

    // A name with folders keeps its last part; an odd type becomes a generic one.
    expect((await up({ "Content-Type": "text/x<y", "X-File-Name": "..%2F..%2Fnotes.txt" })).status).toBe(201);
    expect(uploads[1]).toMatchObject({ name: "notes.txt", type: "application/octet-stream" });

    // Without X-File-Name (what a form on another site sends), or signed out: refused, nothing sent on.
    const form = await up({ "Content-Type": "multipart/form-data; boundary=x" });
    expect(form.status).toBe(400);
    expect((await fetch(base + api, { method: "POST", headers: { "X-File-Name": "a.png" }, body: "x" })).status).toBe(401);
    expect((await up({ "X-File-Name": "%2F" })).status).toBe(400);
    expect((await up({ "X-File-Name": "empty.txt" }, "")).status).toBe(400);
    expect((await fetch(base + api, { headers: { cookie } })).status).toBe(405);
    // A project you can't see.
    expect((await up({ "X-File-Name": "a.png" }, "x", "/api/team/secret/-/merge_requests/1/uploads")).status).toBe(404);
    expect(uploads).toHaveLength(2);

    // Too big for diffmap: refused before it reaches GitLab, with a clear message.
    const big = await up({ "X-File-Name": "big.zip", "Content-Type": "application/zip" }, new Uint8Array(UPLOAD_MAX_BYTES + 1));
    expect(big.status).toBe(413);
    expect((await big.json()).error).toBe("The file is too big: diffmap attaches files up to 10 MB.");
    // GitLab's own refusal, passed on.
    const refused = await up({ "X-File-Name": "huge.bin" });
    expect(refused.status).toBe(413);
    expect((await refused.json()).error).toBe("The file is bigger than this GitLab takes.");
    expect(uploads).toHaveLength(2);
  });

  it("refuses an upload that grows past the limit without saying its size", async () => {
    const cookie = await signIn();
    // Chunked: no Content-Length, so the size is only found while reading.
    const { status, body } = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest(base + "/api/team/api/-/merge_requests/42/uploads", {
        method: "POST", headers: { cookie, "X-File-Name": "stream.bin", "Transfer-Encoding": "chunked" },
      }, (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
      });
      req.on("error", reject);
      const chunk = Buffer.alloc(1024 * 1024);
      for (let i = 0; i < 11; i++) req.write(chunk);
      req.end();
    });
    expect(status).toBe(413);
    expect(JSON.parse(body).error).toContain("too big");
  });

  it("makes file names from the browser safe to pass on", () => {
    expect(uploadName("shot.png")).toBe("shot.png");
    expect(uploadName(encodeURIComponent("résumé (final).pdf"))).toBe("résumé (final).pdf");
    expect(uploadName("..%2F..%2Fetc%2Fpasswd")).toBe("passwd");
    expect(uploadName("C:%5Cdocs%5Cplan.docx")).toBe("plan.docx");
    expect(uploadName("a%00b%0A.png")).toBe("ab.png");
    expect(uploadName("..")).toBeNull();
    expect(uploadName("%2F")).toBeNull();
    expect(uploadName("%E0%A4%A")).toBeNull(); // not valid percent-encoding
    const long = uploadName("x".repeat(300) + ".png")!;
    expect(long).toHaveLength(200);
    expect(long.endsWith("x.png")).toBe(true);
  });

  it("attaches files in the comment box: the paperclip, a drop, a pasted image, and a send that waits for them", async () => {
    const { html } = await openMap(await signIn());
    expect(html).toContain(`"uploadMax":${UPLOAD_MAX_BYTES}`);
    const { errors, window } = await runPage(html, { url: "http://map.test/team/api/-/merge_requests/42#changes" });
    expect(errors).toEqual([]);
    const doc = window.document;
    // Each upload answers when the test says so.
    const sent: { url: string; headers: Record<string, string>; body: unknown; answer: (status: number, j: unknown) => void }[] = [];
    (window as unknown as { fetch: unknown }).fetch = (url: string, init: RequestInit) =>
      new Promise((resolve) => {
        if (!url.endsWith("/uploads")) return resolve(new Response("{}", { status: 200 }));
        sent.push({
          url, headers: init.headers as Record<string, string>, body: init.body,
          answer: (status, j) => resolve(new Response(JSON.stringify(j), { status, headers: { "Content-Type": "application/json" } })),
        });
      });
    const settle = () => new Promise((r) => setTimeout(r, 10));
    const card = doc.querySelector('.fsec[data-path="src/auth.ts"]')!;
    (card.querySelector(".code > .dl.add .ln") as HTMLElement).click();
    const box = card.querySelector(".composer.new")!;
    const ta = box.querySelector("textarea")!;
    const err = box.querySelector(".err")!;
    expect(box.querySelector(".mdhint")!.textContent).toContain("Drag files here, paste an image, or attach a file.");

    // The paperclip opens the file picker; the files picked go in where the cursor is.
    const picker = box.querySelector("input.mdfile") as HTMLInputElement;
    let opened = 0;
    picker.addEventListener("click", (e) => { opened++; e.preventDefault(); });
    (box.querySelector(".tool-attach") as HTMLElement).click();
    expect(opened).toBe(1);
    ta.value = "See ";
    ta.setSelectionRange(4, 4);
    const shot = new window.File(["png"], "shot.png", { type: "image/png" });
    const notes = new window.File(["text"], "notes.txt", { type: "text/plain" });
    Object.defineProperty(picker, "files", { value: [shot, notes], configurable: true });
    picker.dispatchEvent(new window.Event("change"));
    expect(ta.value).toBe("See {Uploading shot.png…}\n{Uploading notes.txt…}");
    expect(sent.map((s) => s.url)).toEqual(["/api/team/api/-/merge_requests/42/uploads", "/api/team/api/-/merge_requests/42/uploads"]);
    expect(sent[0].headers).toEqual({ "Content-Type": "image/png", "X-File-Name": "shot.png" });
    expect(sent[0].body).toBe(shot);

    // Sending waits for them.
    (box.querySelector(".hbtn.primary") as HTMLElement).click();
    expect(err.textContent).toBe("Wait for the files to finish uploading, then send.");
    expect(posted.some((c) => c.body.includes("Uploading"))).toBe(false);

    // Typing meanwhile is kept; each placeholder becomes GitLab's Markdown when its file is in.
    ta.value += " thanks";
    sent[1].answer(201, { markdown: "[notes.txt](/uploads/abc/notes.txt)" });
    await settle();
    expect(ta.value).toBe("See {Uploading shot.png…}\n[notes.txt](/uploads/abc/notes.txt) thanks");
    sent[0].answer(201, { markdown: "![shot.png](/uploads/abc/shot.png)" });
    await settle();
    expect(ta.value).toBe("See ![shot.png](/uploads/abc/shot.png)\n[notes.txt](/uploads/abc/notes.txt) thanks");
    expect(box.querySelector(".mded")!.classList.contains("uploading")).toBe(false);
    // The preview links to the file on GitLab (no image is loaded from there).
    (box.querySelectorAll(".mdtab")[1] as HTMLElement).click();
    expect(box.querySelector(".mdprev a")!.getAttribute("href")).toBe("https://gitlab.test/team/api/uploads/abc/shot.png");
    (box.querySelectorAll(".mdtab")[0] as HTMLElement).click();

    // Dropped files: the box lights up while they are over it.
    const wrap = box.querySelector(".mded")!;
    const drag = (type: string, files: File[] = []) => {
      const e = new window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, "dataTransfer", { value: { types: ["Files"], files, dropEffect: "" } });
      ta.dispatchEvent(e);
      return e;
    };
    expect(drag("dragenter").defaultPrevented).toBe(true);
    expect(wrap.classList.contains("dropping")).toBe(true);
    drag("dragleave");
    expect(wrap.classList.contains("dropping")).toBe(false);
    drag("dragenter");
    ta.value = "";
    const dropped = drag("drop", [new window.File(["x"], "log.txt", { type: "text/plain" })]);
    expect(dropped.defaultPrevented).toBe(true);
    expect(wrap.classList.contains("dropping")).toBe(false);
    expect(ta.value).toBe("{Uploading log.txt…}");
    // A refusal: the placeholder goes, and the reason shows under the box.
    sent[2].answer(413, { error: "The file is bigger than this GitLab takes." });
    await settle();
    expect(ta.value).toBe("");
    expect(err.textContent).toBe("The file is bigger than this GitLab takes.");

    // A pasted screenshot is uploaded; pasted text is left to the browser.
    const paste = (types: string[], files: File[]) => {
      const e = new window.Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(e, "clipboardData", { value: { types, files } });
      ta.dispatchEvent(e);
      return e;
    };
    const image = new window.File(["png"], "image.png", { type: "image/png" });
    expect(paste(["text/plain", "Files"], [image]).defaultPrevented).toBe(false);
    expect(sent).toHaveLength(3);
    expect(paste(["Files"], [image]).defaultPrevented).toBe(true);
    expect(ta.value).toBe("{Uploading image.png…}");
    expect(err.textContent).toBe(""); // a new upload clears the last one's error
    // Two of the same name are told apart.
    ta.setSelectionRange(ta.value.length, ta.value.length);
    paste(["Files"], [image]);
    expect(ta.value).toBe("{Uploading image.png…}{Uploading image.png (2)…}");
    sent[4].answer(201, { markdown: "![image.png](/uploads/b/image.png)" });
    sent[3].answer(201, { markdown: "![image.png](/uploads/a/image.png)" });
    await settle();
    expect(ta.value).toBe("![image.png](/uploads/a/image.png)![image.png](/uploads/b/image.png)");

    // Too big: refused here, before it is sent.
    const huge = new window.File(["x"], "video.mp4", { type: "video/mp4" });
    Object.defineProperty(huge, "size", { value: UPLOAD_MAX_BYTES + 1 });
    drag("drop", [huge]);
    expect(sent).toHaveLength(5);
    expect(err.textContent).toBe("video.mp4 is too big: files up to 10 MB can be attached.");
    window.close();
  });

  it("offers GitLab's quick actions, merge requests, issues and milestones as you type, and shows what quick actions did", async () => {
    drafts = [];
    const { html } = await openMap(await signIn());
    const posts: unknown[] = [];
    const { errors, window, fetched } = await runPage(html, {
      url: "http://map.test/team/api/-/merge_requests/42",
      fetchJson: (u, init) => {
        if (init?.method === "POST" && u.endsWith("/merge_requests/42/discussions")) {
          posts.push(JSON.parse(String(init.body)));
          return { discussion: null, fallback: false, actions: { summary: ["Added ~bug label.", "Marked as draft."], changes: {} } };
        }
        if (u.endsWith("/milestones")) return { milestones: [{ id: 3, title: "v2.0", dueDate: "2027-01-31" }, { id: 4, title: "Q1", dueDate: null }] };
        if (u.includes("/merge_requests/42/merge_requests?q=")) return { mergeRequests: [{ iid: 43, title: "Rate-limit logins", state: "opened", draft: true }] };
        if (u.includes("/merge_requests/42/issues?q=")) return { issues: [{ iid: 12, title: "Login fails", state: "closed" }] };
        if (u.endsWith("/merge_requests/42/details")) {
          return {
            title: "Draft: Trim emails on login", draft: true, state: "opened", targetBranch: "main", milestone: null,
            labels: [{ name: "bug", color: "#d9534f", textColor: "#FFFFFF", description: "" }, { name: "needs review", color: "#123456", textColor: "#FFFFFF", description: "" }],
            assignees: [], reviewers: [],
            approvals: { userHasApproved: false, userCanApprove: true, approvedBy: [], required: 2, left: 2 },
          };
        }
        return undefined;
      },
    });
    expect(errors).toEqual([]);
    const doc = window.document;
    const box = doc.querySelector("#ovnew .composer")!;
    const ta = box.querySelector("textarea")!;
    const menu = box.querySelector(".acmenu") as HTMLElement;
    const key = (k: string) => ta.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    const type = (v: string) => { ta.value = v; ta.setSelectionRange(v.length, v.length); ta.dispatchEvent(new window.Event("input", { bubbles: true })); };
    const shown = () => [...menu.querySelectorAll(".acitem b")].map((b) => b.textContent);
    const wait = () => new Promise((r) => setTimeout(r, 20));
    expect(box.querySelector(".mdhint")!.textContent).toContain("/ for a quick action");

    // / at the start of a line: GitLab's quick actions, with what they take and do.
    type("/");
    expect(menu.hidden).toBe(false);
    expect(shown().length).toBeGreaterThan(20);
    expect(shown().slice(0, 3)).toEqual(["/approve", "/unapprove", "/assign"]);
    type("Thanks\n/ass");
    expect(shown()).toEqual(["/assign", "/assign_reviewer", "/unassign", "/unassign_reviewer"]);
    expect(menu.querySelector(".achint")!.textContent).toBe("@user");
    expect(menu.querySelector(".acsub")!.textContent).toBe("Assign people");
    // Picking one writes its sign, and the people come up at once.
    key("Enter");
    expect(ta.value).toBe("Thanks\n/assign @");
    expect(menu.hidden).toBe(false);
    expect(shown()).toContain("Sara K");
    // /unassign offers who is assigned now.
    type("/unassign @");
    expect(shown()).toEqual(["Sara K"]);
    type("/wip");
    expect(shown()).toEqual(["/draft"]);
    type("not /approve"); // not at the start of a line
    expect(menu.hidden).toBe(true);
    type("```\n/");
    expect(menu.hidden).toBe(true);

    // % milestones, quoted when the title is more than a word.
    type("/milestone %");
    await wait();
    expect(shown()).toEqual(["v2.0", "Q1"]);
    key("Enter");
    expect(ta.value).toBe('/milestone %"v2.0" ');
    type("%q");
    await wait();
    key("Enter");
    expect(ta.value).toBe("%Q1 ");
    // ! merge requests and # issues, from GitLab.
    type("after !4");
    await wait();
    expect(fetched).toContain("/api/team/api/-/merge_requests/42/merge_requests?q=4");
    expect(shown()).toEqual(["!43"]);
    expect(menu.querySelector(".acsub")!.textContent).toBe("Rate-limit logins · draft");
    key("Tab");
    expect(ta.value).toBe("after !43 ");
    type("fixes #");
    await wait();
    expect(menu.querySelector(".acsub")!.textContent).toBe("Login fails · closed");
    key("Enter");
    expect(ta.value).toBe("fixes #12 ");

    // Posting quick actions only: GitLab's summary, and the page shows what changed.
    type("/label ~bug\n/draft");
    key("Escape");
    const sendBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "Comment") as HTMLButtonElement;
    sendBtn.click();
    await wait();
    await wait();
    expect(posts).toEqual([{ body: "/label ~bug\n/draft" }]);
    expect([...doc.querySelectorAll(".toast")].map((t) => t.textContent)).toContain("Added ~bug label. Marked as draft.");
    expect(fetched).toContain("/api/team/api/-/merge_requests/42/details");
    expect(doc.querySelector("#mrtitle bdi")!.textContent).toBe("Draft: Trim emails on login");
    expect(doc.querySelector("#mrmeta .labels")!.textContent).toContain("needs review");
    // No comment was kept: the box is empty again, ready for the next one.
    const again = doc.querySelector("#ovnew textarea") as HTMLTextAreaElement;
    expect(again.value).toBe("");
    expect(sendBtn.disabled).toBe(false);
    window.close();
  });

  it("signs out", async () => {
    const cookie = await signIn();
    const r = await fetch(base + "/auth/logout", { method: "POST", redirect: "manual", headers: { cookie } });
    expect(r.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await get("/team/api/-/merge_requests/42", cookie)).status).toBe(302);
  });
});
