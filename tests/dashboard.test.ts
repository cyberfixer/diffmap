import { describe, it, expect, afterAll } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../src/interfaces/server/server.js";
import { configFromEnv } from "../src/interfaces/server/config.js";
import { ReviewMergeRequestUseCase } from "../src/application/use-cases/review-merge-request.js";
import type { MergeRequestHostPort, MergeRequestInfo } from "../src/application/ports/merge-request.port.js";
import type { AnalysisResult } from "../src/domain/analysis-result.js";
import { FileViewedStore } from "../src/infrastructure/storage/file-viewed-store.js";
import { LogFile } from "../src/infrastructure/storage/log-file.js";
import { FileReportStore } from "../src/infrastructure/storage/report-store.js";
import { runPage, scriptSyntaxErrors } from "./fixtures/browser.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = mkdtempSync(join(tmpdir(), "diffmap-dash-"));
const servers: Server[] = [];
afterAll(() => {
  for (const s of servers) s.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const mrOf = (projectPath: string, iid: number, title: string): MergeRequestInfo => ({
  projectPath, iid, title, webUrl: "", state: "opened", author: { name: "Sara K", username: "sara" },
  sourceBranch: "f", targetBranch: "main", diffRefs: { baseSha: `b${iid}`, headSha: `h${iid}`, startSha: `b${iid}` }, cloneUrl: "",
  fetchRef: `refs/merge-requests/${iid}/head`, gitUser: "oauth2",
});
/** Review 3's analysis waits until the test lets it end. */
let finish3: () => void = () => {};
const gate3 = new Promise<void>((r) => (finish3 = r));
const EMPTY: AnalysisResult = { base: "b", head: "h", symbols: [], nodes: [], edges: [], files: [], exactness: { exact: 0, total: 0 } };

/** A service whose analyses end at once: review 1 works, review 2 fails. */
async function start(adminUsers: string, logStore?: LogFile, reports?: FileReportStore, removed?: string[]) {
  const host = {
    currentUser: async () => ({ name: "Ali R", username: "Ali" }),
    getMergeRequest: async (_p: string, iid: number) => mrOf("team/api", iid, iid === 2 ? "<img src=x onerror=alert(1)>" : "Trim emails"),
    listDiscussions: async () => [],
    getApprovals: async () => ({ userHasApproved: false, userCanApprove: true, approvedBy: [] }),
    listProjects: async () => ({ items: [], page: 1, hasMore: false }),
  } as unknown as MergeRequestHostPort;
  const server = createApp({
    config: configFromEnv({ GITLAB_URL: "https://gitlab.test", GITLAB_CLIENT_ID: "c", GITLAB_CLIENT_SECRET: "s", PUBLIC_URL: "http://map.test", ADMIN_USERS: adminUsers }),
    oauth: {
      authorizeUrl: (state) => `https://gitlab.test/oauth/authorize?state=${state}`,
      exchange: async () => ({ accessToken: "A", refreshToken: "R", expiresAt: Date.now() + 3600_000 }),
      refresh: async () => ({ accessToken: "A", refreshToken: "R", expiresAt: Date.now() + 3600_000 }),
    },
    hostFor: () => host,
    viewed: new FileViewedStore(join(dataDir, `viewed-${servers.length}.json`)),
    review: new ReviewMergeRequestUseCase({ prepare: async () => "/nowhere" }, async (_dir, base) => {
      if (base === "b2") throw new Error("This change is too big");
      if (base === "b3") await gate3;
      return EMPTY;
    }),
    workers: () => ({ running: 1, waiting: 2, max: 2, memoryMb: 2048 }),
    storage: async () => ({ projects: [{ name: "team_api", bytes: 5 * 1024 * 1024, lastUsed: Date.now() }], totalBytes: 5 * 1024 * 1024, maxBytes: 15 * 1024 ** 3 }),
    log: () => {},
    ...(removed ? { removeCode: async (name: string) => (name === "team_api" ? (removed.push(name), true) : false) } : {}),
    logStore,
    ...(reports ? { reports, version: "9.9.9" } : {}),
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (path: string, cookie = "") => fetch(base + path, { redirect: "manual", headers: cookie ? { cookie } : {} });
  const login = await get("/auth/login?returnTo=/");
  const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
  const cookie = (await get(`/auth/callback?code=good&state=${state}`)).headers.get("set-cookie")!.split(";")[0];
  /** Open a review and wait until its analysis has ended, one way or the other. */
  const open = async (iid: number) => {
    await get(`/team/api/-/merge_requests/${iid}`, cookie);
    for (let i = 0; i < 100; i++) {
      const s = await (await get(`/api/team/api/-/merge_requests/${iid}/status`, cookie)).json();
      if (s.state === "ready" || s.state === "error") return;
      await new Promise((res) => setTimeout(res, 20));
    }
    throw new Error("the analysis never ended");
  };
  const post = (path: string, body: unknown, ck = cookie) =>
    fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(ck ? { cookie: ck } : {}) }, body: JSON.stringify(body) });
  return { get, cookie, open, post };
}

describe("dashboard", () => {
  it("is for signed-in people listed in ADMIN_USERS only", async () => {
    const app = await start("sara, someone-else");
    // Not signed in: sign in first (the page), or a plain refusal (the data).
    const page = await app.get("/dashboard");
    expect(page.status).toBe(302);
    expect(page.headers.get("location")).toBe("/auth/login?returnTo=%2Fdashboard");
    expect((await app.get("/api/dashboard")).status).toBe(401);
    // Signed in as @Ali, who is not on the list.
    const refused = await app.get("/dashboard", app.cookie);
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain("ADMIN_USERS");
    const data = await app.get("/api/dashboard", app.cookie);
    expect(data.status).toBe(403);
    expect(JSON.stringify(await data.json())).not.toContain("team/api");
    // ...and gets no link to it.
    expect(await (await app.get("/", app.cookie)).text()).not.toContain("/dashboard");
  });

  it("keeps reviewers' reports of wrong or missing usages, as shapes, for the admins to copy", async () => {
    const reports = new FileReportStore(join(dataDir, "link-reports.json"));
    const app = await start("ali", undefined, reports);
    const missing = {
      kind: "missing", calls: "name",
      target: { ext: ".js", kind: "function", status: "modified", params: { total: 2, optional: 0, rest: false }, usages: 1 },
      site: { ext: ".js", place: "same-folder", form: "bare", shape: "call", args: 1, imported: "named-relative-direct", inDiff: true },
      code: "save(2)",
    };
    expect((await app.post("/api/reports", missing, "")).status).toBe(401); // signed in only
    expect((await app.post("/api/reports", { kind: "wrong" })).status).toBe(400);
    expect((await app.post("/api/reports", missing)).status).toBe(200);
    expect(await (await app.post("/api/reports", missing)).json()).toEqual({ ok: true, count: 2 });

    const d = await (await app.get("/api/dashboard", app.cookie)).json();
    expect(d.reports.cases).toHaveLength(1);
    expect(d.reports.cases[0]).toMatchObject({ kind: "missing", count: 2 });
    expect(d.reports.cases[0].summary).toContain("Missing usage");
    expect(d.reports.text).toContain("diffmap 9.9.9: 2 linking reports from reviewers, 1 distinct case.");
    expect(d.reports.text).toContain("JavaScript (.js)");
    expect(JSON.stringify(d.reports)).not.toContain("save(2)");
    const page = await (await app.get("/dashboard", app.cookie)).text();
    expect(page).toContain("Copy for Claude");
    // The page's script runs without errors (it asks /api/dashboard again every few seconds).
    expect(scriptSyntaxErrors(page)).toEqual([]);
    const { errors, window } = await runPage(page, { url: "http://map.test/dashboard", fetchJson: () => d });
    expect(errors).toEqual([]);
    window.close();

    expect((await app.post("/api/reports/clear", {})).status).toBe(200);
    expect((await (await app.get("/api/dashboard", app.cookie)).json()).reports.cases).toEqual([]);
  });

  it("lets admins delete a project's code from disk, but not while it is being analysed", async () => {
    const removed: string[] = [];
    const app = await start("ali", undefined, undefined, removed);
    expect(await (await app.get("/api/dashboard", app.cookie)).json()).toMatchObject({ canDeleteCode: true });
    const page = await (await app.get("/dashboard", app.cookie)).text();
    expect(page).toContain("deleteButton");
    // The page's script is valid JavaScript (an escape gone wrong in it stops the whole dashboard).
    for (const [, code] of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) expect(() => new Function(code)).not.toThrow();
    await app.open(1); // its analysis is kept in memory...
    expect((await app.post("/api/dashboard/code/delete", { name: "team_api" }, "")).status).toBe(401);
    expect((await app.post("/api/dashboard/code/delete", {})).status).toBe(400);
    expect((await app.post("/api/dashboard/code/delete", { name: "team_web" })).status).toBe(404);
    const r = await app.post("/api/dashboard/code/delete", { name: "team_api" });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(removed).toEqual(["team_api"]);
    expect(j.dashboard.review.cached).toBe(0); // ...and forgotten, so the next visit downloads the code again
    expect(j.dashboard.log.at(-1).text).toBe("code deleted from disk: team_api by @Ali (1 analysis forgotten)");
    // While it is downloaded or analysed: refused, and nothing is deleted.
    await app.get("/team/api/-/merge_requests/3", app.cookie);
    const busy = await app.post("/api/dashboard/code/delete", { name: "team_api" });
    expect(busy.status).toBe(409);
    expect((await busy.json()).error).toContain("being downloaded or analysed right now");
    expect(removed).toEqual(["team_api"]);
    finish3();
    await app.open(3);
    expect((await app.post("/api/dashboard/code/delete", { name: "team_api" })).status).toBe(200);
    // Without the means to delete, the dashboard has no button.
    const plain = await start("ali");
    expect((await (await plain.get("/api/dashboard", plain.cookie)).json()).canDeleteCode).toBe(false);
    expect((await plain.post("/api/dashboard/code/delete", { name: "team_api" })).status).toBe(501);
  });

  it("lets only admins clear the reports", async () => {
    const other = await start("someone-else", undefined, undefined, []);
    expect((await other.post("/api/dashboard/code/delete", { name: "team_api" })).status).toBe(403);
    const app = await start("someone-else", undefined, new FileReportStore(join(dataDir, "link-reports-2.json")));
    expect((await app.post("/api/reports/clear", {})).status).toBe(403);
  });

  it("keeps the log across a restart", async () => {
    const path = join(dataDir, "logs", "diffmap.log");
    const first = new LogFile(path);
    const a = await start("ali", first);
    await a.open(1);
    await a.get("/team/api/-/merge_requests/1", a.cookie); // ready now: logs "map: team/api!1 for @Ali"
    await first.close();

    // A new process: the same file, a new service.
    const b = await start("ali", new LogFile(path));
    const d = await (await b.get("/api/dashboard", b.cookie)).json();
    const texts = d.log.map((l: { text: string }) => l.text);
    expect(texts.filter((t: string) => t.startsWith("diffmap started"))).toHaveLength(2);
    expect(texts).toContain("map: team/api!1 for @Ali");
    // The lines from before come first, with their own times.
    expect(texts.indexOf("map: team/api!1 for @Ali")).toBeLessThan(texts.lastIndexOf(texts.find((t: string) => t.startsWith("diffmap started"))));
    expect(d.log.every((l: { at: number }) => typeof l.at === "number")).toBe(true);
  });

  it("shows what is running, what ran and how it ended", async () => {
    // The list ignores case and a leading @.
    const app = await start("@ali");
    expect(await (await app.get("/", app.cookie)).text()).toContain('href="/dashboard"');
    await app.open(1);
    await app.open(2);
    await app.get("/team/api/-/merge_requests/1", app.cookie); // again: from memory

    const d = await (await app.get("/api/dashboard", app.cookie)).json();
    expect(d.review.totals).toEqual({ analysed: 1, failed: 1, servedFromMemory: 1 });
    expect(d.review.running).toEqual([]);
    expect(d.review.cached).toBe(1);
    // Newest first.
    expect(d.review.recent.map((a: { iid: number; ok: boolean; error?: string }) => [a.iid, a.ok, a.error])).toEqual([
      [2, false, "This change is too big"],
      [1, true, undefined],
    ]);
    const ok = d.review.recent[1];
    expect(ok).toMatchObject({ projectPath: "team/api", title: "Trim emails", changedFiles: 0, indexState: "unsupported" });
    // How calls were found goes with it, so the dashboard can say "exact" for TypeScript without an index.
    expect(ok.exactness).toEqual({ exact: 0, total: 0 });
    expect(ok.totalMs).toBe(ok.downloadMs + ok.analysisMs);
    expect(d.workers).toEqual({ running: 1, waiting: 2, max: 2, memoryMb: 2048 });
    expect(d.storage.projects[0].name).toBe("team_api");
    expect(d.counters).toEqual({ mapsOpened: 1, signIns: 1 });
    expect(d.signedIn).toBe(1);
    expect(d.log.map((l: { text: string }) => l.text)).toContain("sign-in: @Ali");

    // The page carries the same data; a title is never written into it as HTML.
    const page = await app.get("/dashboard", app.cookie);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Latest analyses");
    expect(html).not.toContain("<img src=x");
  });
});
