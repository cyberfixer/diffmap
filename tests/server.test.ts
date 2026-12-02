import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp, parseProjectLink, parseReviewLink } from "../src/interfaces/server/server.js";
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
} from "../src/application/ports/merge-request.port.js";
import { createFixtureRepo, type FixtureRepo } from "./fixtures/repo.js";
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
let approved = false;
const logs: string[] = [];
const asked: { projects: unknown[]; mergeRequests: unknown[] } = { projects: [], mergeRequests: [] };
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
    diffRefs: { baseSha, headSha, startSha: baseSha }, cloneUrl: "",
  };

  const host: MergeRequestHostPort = {
    currentUser: async () => ({ name: "Ali R", username: "ali" }),
    getMergeRequest: async (path) => {
      if (path === "team/huge") return { ...mr, projectPath: "team/huge", repositoryBytes: 12 * GB };
      if (path !== "team/api") throw new HostError("nope", 404);
      return mr;
    },
    listProjects: async (opts) => {
      asked.projects.push(opts);
      if (opts.search) return { items: [project("team/api", 2 * 1024 ** 2)], page: opts.page ?? 1, hasMore: true };
      // Everything, 100 at a time: two pages.
      return opts.page === 1
        ? { items: [project("team/api", 2 * 1024 ** 2), project("team/huge", 12 * GB), project("team/guest", null), project("team/backend/auth", 1)], page: 1, hasMore: true }
        : { items: [project("sara/notes", 1)], page: 2, hasMore: false };
    },
    getProject: async (path) => {
      if (path === "Team/API") return project("team/api", 1);
      if (path !== "team/api" && path !== "team/huge") throw new HostError("nope", 404);
      return project(path, path === "team/huge" ? 12 * GB : 2 * 1024 ** 2);
    },
    listMergeRequests: async (path, opts) => {
      asked.mergeRequests.push(opts);
      return {
        items: [{
          iid: 42, title: "Trim emails on login", state: "opened", draft: true, author: { name: "Sara K", username: "sara" },
          sourceBranch: "feature/creds", targetBranch: "main", updatedAt: new Date().toISOString(),
          webUrl: `https://gitlab.test/${path}/-/merge_requests/42`, comments: 2,
        }],
        page: 1,
        hasMore: false,
      };
    },
    listDiscussions: async () => [
      {
        id: "d1", resolved: false, position: { path: "src/auth.ts", oldLine: null, newLine: 2 },
        notes: [{ id: 1, author: { name: "Sara K", username: "sara" }, body: "Why trim here?", createdAt: "2026-11-01T10:00:00Z" }],
      },
    ],
    createDiscussion: async (_mr, c) => {
      if (c.position?.path === "src/checkout.ts") throw new PositionRejectedError("not in diff");
      posted.push(c);
      return { id: "d" + posted.length, resolved: false, position: c.position ?? null, notes: [{ id: 9, author: { name: "Ali R", username: "ali" }, body: c.body, createdAt: "t" }] };
    },
    reply: async (_p, _i, _d, body) => ({ id: 10, author: { name: "Ali R", username: "ali" }, body, createdAt: "t" }),
    getApprovals: async () => ({ userHasApproved: approved, userCanApprove: true, approvedBy: approved ? [{ name: "Ali R", username: "ali" }] : [] }),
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
      { prepare: async () => repo.dir },
      (dir, b, h) =>
        new AnalyzeRangeUseCase(new GitDiffReader(dir), new GitSourceReader(dir), [new TsMorphAdapter()], [new TsMorphCallGraph()]).execute(b, h),
      { maxRepoBytes: 10 * GB },
    ),
    log: (m) => void logs.push(m),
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
    if (!html.includes('id="s1"')) return { status: r.status, html, headers: r.headers };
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

  it("shows download progress first, then the map", async () => {
    const cookie = await signIn();
    const first = await get("/team/api/-/merge_requests/42", cookie);
    const page = await first.text();
    expect(page).toContain("Download the code");
    expect(page).toContain("/api/team/api/-/merge_requests/42/status");
    const { html } = await openMap(cookie);
    expect(html).toContain('class="fsec"');
  });

  it("opens the MR as a map with its title, approve button and comments", async () => {
    const cookie = await signIn();
    const r = await openMap(cookie);
    const html = r.html;

    expect(r.status).toBe(200);
    expect(html).toContain("!42 · Trim emails on login");
    expect(html).toContain("Sara K · feature/creds → main · 1 commit");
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

  it("approves and revokes", async () => {
    const cookie = await signIn();
    const api = "/api/team/api/-/merge_requests/42";
    expect((await (await postJson(`${api}/approve`, cookie, {})).json()).userHasApproved).toBe(true);
    expect((await (await postJson(`${api}/unapprove`, cookie, {})).json()).userHasApproved).toBe(false);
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
    // Every page of projects is read, 100 at a time.
    expect(asked.projects.slice(-2)).toEqual([{ page: 1, perPage: 100 }, { page: 2, perPage: 100 }]);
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
    expect(t).toContain("2 MB");
    expect(t).toContain("3 days ago");
    // Too big: shown, but not a link, and says why.
    expect(t).not.toContain('href="/team/huge/-/merge_requests"');
    expect(t).toContain("Too big · 12 GB");
    expect(t).toContain("diffmap opens projects up to 10 GB");
    // Unknown size: can be opened.
    expect(t).toContain('href="/team/guest/-/merge_requests"');

    const sub = await (await get("/groups/team/backend", cookie)).text();
    expect(sub).toContain('<a href="/">Projects</a> / <a href="/groups/team"><bdi>Team</bdi></a> / <span><bdi>Backend</bdi></span>');
    expect(sub).toContain('href="/team/backend/auth/-/merge_requests"');
    expect(sub).toContain('<a class="back" href="/groups/team" title="Back to Team">');

    // Other spellings go to the real one; a group with none of your projects is not found.
    expect((await get("/groups/TEAM/Backend", cookie)).headers.get("location")).toBe("/groups/team/backend");
    expect((await get("/groups/nope", cookie)).status).toBe(404);
    expect((await get("/groups/team")).status).toBe(302); // signed out
  });

  it("searches all projects, with pages", async () => {
    const cookie = await signIn();
    const s = await (await get("/?q=api&page=2", cookie)).text();
    expect(asked.projects.at(-1)).toEqual({ search: "api", page: 2 });
    expect(s).toContain("Projects matching “api”");
    expect(s).toContain('<a class="back" href="/" title="Back to Projects">');
    expect(s).toContain('value="api"');
    expect(s).toContain('href="/team/api/-/merge_requests"');
    expect(s).toContain('href="/?q=api&amp;page=1" rel="prev"');
    expect(s).toContain('href="/?q=api&amp;page=3" rel="next"');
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
    expect(html).toContain("feature/creds → main");
    expect(html).toContain("2 comments");
    expect(html).toContain('<a href="/team/api/-/merge_requests" aria-current="page">Open</a>');
    expect(asked.mergeRequests.at(-1)).toEqual({ state: "opened", page: 1 });

    const merged = await (await get("/team/api/-/merge_requests?state=merged&page=3", cookie)).text();
    expect(asked.mergeRequests.at(-1)).toEqual({ state: "merged", page: 3 });
    expect(merged).toContain('aria-current="page">Merged</a>');
    // Unknown states fall back to open ones; other spellings of the path go to the real one.
    await get("/team/api/-/merge_requests?state=nope", cookie);
    expect(asked.mergeRequests.at(-1)).toEqual({ state: "opened", page: 1 });
    expect((await get("/Team/API/-/merge_requests?state=merged", cookie)).headers.get("location")).toBe("/team/api/-/merge_requests?state=merged");
    expect((await get("/team/nope/-/merge_requests", cookie)).status).toBe(404);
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

  it("signs out", async () => {
    const cookie = await signIn();
    const r = await fetch(base + "/auth/logout", { method: "POST", redirect: "manual", headers: { cookie } });
    expect(r.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await get("/team/api/-/merge_requests/42", cookie)).status).toBe(302);
  });
});
