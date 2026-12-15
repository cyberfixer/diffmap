import { describe, it, expect, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitLabClient, mergeRequestFilterQuery, toLabel } from "../src/infrastructure/gitlab/gitlab-client.js";
import { GitLabOAuth, pkcePair } from "../src/infrastructure/gitlab/gitlab-oauth.js";
import { GitRepoCache, parseBlame, parseGitProgress, parseMergeTree, receivedBytes } from "../src/infrastructure/git/git-repo-cache.js";
import { ReviewMergeRequestUseCase, quoteLine } from "../src/application/use-cases/review-merge-request.js";
import {
  type HostError,
  PositionRejectedError,
  QuickActionsOnlyError,
  RepoTooBigError,
  formatBytes,
  markOutdated,
  type MergeRequestHostPort,
  type MergeRequestInfo,
} from "../src/application/ports/merge-request.port.js";
import { createFixtureRepo, type FixtureRepo } from "./fixtures/repo.js";
import { QUICK_ACTIONS, onlyQuickActions, quickActionLines } from "../src/application/quick-actions.js";

interface Call { method: string; url: string; headers: Record<string, string>; body: string | null }

/** A fetch that records requests and answers from a route table. */
function fakeFetch(routes: Record<string, (body: unknown) => [number, unknown] | [number, unknown, Record<string, string>]>) {
  const calls: Call[] = [];
  const impl = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    const body = init.body ? String(init.body) : null;
    calls.push({ method, url, headers: init.headers as Record<string, string>, body });
    const path = url.replace(/^https:\/\/gitlab\.test/, "");
    const route = routes[`${method} ${path}`];
    const [status, data, extra] = route ? route(body && body.startsWith("{") ? JSON.parse(body) : body) : [404, { message: "404" }];
    if (data instanceof Uint8Array) return new Response(data as Uint8Array<ArrayBuffer>, { status });
    if (status === 204 || status === 304) return new Response(null, { status });
    return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...(extra ?? {}) } });
  }) as typeof fetch;
  return { impl, calls };
}

const MR_JSON = {
  iid: 42,
  title: "Shorter token lifetime",
  web_url: "https://gitlab.test/team/api/-/merge_requests/42",
  state: "opened",
  author: { name: "Sara K", username: "sara" },
  source_branch: "feature/tokens",
  target_branch: "main",
  project_id: 7,
  diff_refs: { base_sha: "b".repeat(40), head_sha: "h".repeat(40), start_sha: "s".repeat(40) },
};
const PROJECT_JSON = {
  http_url_to_repo: "https://gitlab.test/team/api.git",
  path_with_namespace: "team/api",
  name_with_namespace: "Team / API",
  description: "The API",
  web_url: "https://gitlab.test/team/api",
  last_activity_at: "2026-11-30T10:00:00Z",
  statistics: { repository_size: 5 * 1024 ** 2 },
};
const MR_PATH = "/api/v4/projects/team%2Fapi/merge_requests/42";

const mrRoutes = {
  [`GET ${MR_PATH}`]: () => [200, MR_JSON] as [number, unknown],
  "GET /api/v4/projects/7?statistics=true": () => [200, PROJECT_JSON] as [number, unknown],
};

describe("GitLabClient", () => {
  it("reads a merge request as the signed-in user", async () => {
    const f = fakeFetch(mrRoutes);
    const mr = await new GitLabClient("https://gitlab.test/", async () => "tok", f.impl).getMergeRequest("team/api", 42);

    expect(mr).toMatchObject({
      projectPath: "team/api",
      iid: 42,
      title: "Shorter token lifetime",
      author: { name: "Sara K", username: "sara" },
      sourceBranch: "feature/tokens",
      targetBranch: "main",
      cloneUrl: "https://gitlab.test/team/api.git",
    });
    expect(mr.diffRefs.headSha).toBe("h".repeat(40));
    expect(f.calls[0].headers.Authorization).toBe("Bearer tok");
  });

  it("reads the description and when it was opened, for the Overview", async () => {
    const f = fakeFetch({
      ...mrRoutes,
      [`GET ${MR_PATH}`]: () => [200, { ...MR_JSON, description: "Why:\n- shorter", created_at: "2026-12-01T09:00:00Z" }],
    });
    const mr = await new GitLabClient("https://gitlab.test/", async () => "tok", f.impl).getMergeRequest("team/api", 42);
    expect(mr).toMatchObject({ description: "Why:\n- shorter", createdAt: "2026-12-01T09:00:00Z" });
    // GitLab sends null for an empty description.
    const g = fakeFetch({ ...mrRoutes, [`GET ${MR_PATH}`]: () => [200, { ...MR_JSON, description: null }] });
    expect((await new GitLabClient("https://gitlab.test/", async () => "tok", g.impl).getMergeRequest("team/api", 42)).description).toBe("");
  });

  it("keeps line positions and drops system notes from discussions", async () => {
    const f = fakeFetch({
      [`GET ${MR_PATH}/discussions?per_page=100&page=1`]: () => [
        200,
        [
          { id: "d1", notes: [{ id: 1, body: "added 1 commit", system: true, author: { name: "x", username: "x" }, created_at: "t" }] },
          {
            id: "d2",
            notes: [
              {
                id: 2, body: "Why 900?", system: false, resolvable: true, resolved: false,
                author: { name: "Ali", username: "ali" }, created_at: "2026-11-01T10:00:00Z",
                position: { new_path: "src/config.ts", old_path: "src/config.ts", new_line: 2, old_line: null },
              },
            ],
          },
          { id: "d3", notes: [{ id: 3, body: "LGTM", system: false, author: { name: "Ali", username: "ali" }, created_at: "t" }] },
        ],
      ],
    });
    const ds = await new GitLabClient("https://gitlab.test", async () => "t", f.impl).listDiscussions("team/api", 42);

    expect(ds.map((d) => d.id)).toEqual(["d2", "d3"]);
    expect(ds[0].position).toEqual({ path: "src/config.ts", oldLine: null, newLine: 2 });
    expect(ds[0].resolved).toBe(false);
    expect(ds[1].position).toBeNull();
  });

  it("gathers the merge request's activity from system notes and label, milestone and state events, oldest first", async () => {
    const sara = { name: "Sara K", username: "sara" };
    const ali = { name: "Ali R", username: "ali" };
    const note = (id: number, body: string, at: string, system = true, author = sara) => ({ id, body, system, author, created_at: at });
    const f = fakeFetch({
      [`GET ${MR_PATH}/notes?sort=asc&order_by=created_at&per_page=100&page=1`]: () => [200, [
        note(1, "added 2 commits\n\n<ul><li>abc12345 - Trim &lt;email&gt; on login</li><li>def67890 - Add tests</li></ul>\n\n[Compare with previous version](/team/api/-/merge_requests/42/diffs?diff_id=1&start_sha=abc)", "2026-11-01T10:00:00Z"),
        note(2, "Looks good", "2026-11-01T11:00:00Z", false, ali), // a comment: not activity
        note(3, "requested review from @ali", "2026-11-01T10:30:00Z"),
        note(4, "approved this merge request", "2026-11-03T09:00:00Z", true, ali),
        note(5, "changed title from **{-Draft: -}Trim emails** to **Trim emails{+ on login+}**", "2026-11-01T10:05:00Z"),
        note(6, "marked this merge request as **ready**", "2026-11-01T10:06:00Z"),
        note(7, "merged", "2026-11-04T08:00:00Z", true, ali), // older GitLab: the state event says it too
      ]],
      [`GET ${MR_PATH}/resource_label_events?per_page=100&page=1`]: () => [200, [
        { id: 11, user: sara, created_at: "2026-11-02T10:00:00Z", label: { id: 1, name: "bug", color: "#d9534f", description: "Broken" }, action: "add" },
        { id: 12, user: sara, created_at: "2026-11-02T10:00:00Z", label: { id: 2, name: "wip", color: "#eeeeee" }, action: "remove" },
        { id: 13, user: sara, created_at: "2026-11-02T10:00:00Z", label: null, action: "add" }, // deleted since
      ]],
      [`GET ${MR_PATH}/resource_milestone_events?per_page=100&page=1`]: () => [200, [
        { id: 21, user: ali, created_at: "2026-11-02T12:00:00Z", milestone: { id: 3, title: "v2.0", web_url: "https://gitlab.test/team/api/-/milestones/3" }, action: "add" },
      ]],
      [`GET ${MR_PATH}/resource_state_events?per_page=100&page=1`]: () => [200, [
        { id: 31, user: ali, created_at: "2026-11-04T08:00:01Z", state: "merged" },
        { id: 32, user: sara, created_at: "2026-11-03T08:00:00Z", state: "reopened" },
      ]],
    });
    const events = await new GitLabClient("https://gitlab.test", async () => "t", f.impl).listActivity("team/api", 42);

    expect(events.map((e) => [e.id, e.kind])).toEqual([
      ["note:1", "commit"],
      ["note:5", "edit"],
      ["note:6", "draft"],
      ["note:3", "review"],
      ["label:11", "label"],
      ["milestone:21", "milestone"],
      ["state:32", "state"],
      ["note:4", "approval"],
      ["note:7", "state"],
    ]);
    // The commits as a Markdown list (their ids as code, their titles as GitLab escaped them, unescaped), without GitLab's compare link.
    expect(events[0]).toMatchObject({ author: sara, createdAt: "2026-11-01T10:00:00Z" });
    expect(events[0].text).toBe("added 2 commits\n\n- `abc12345` - Trim <email> on login\n- `def67890` - Add tests");
    expect(events[1].text).toBe("changed title from **~~Draft:~~ Trim emails** to **Trim emails on login**");
    expect(events[4].labels).toEqual({
      added: [{ name: "bug", color: "#d9534f", textColor: "#FFFFFF", description: "Broken" }],
      removed: [{ name: "wip", color: "#eeeeee", textColor: "#333238", description: "" }],
    });
    expect(events[5].milestone).toEqual({ title: "v2.0", webUrl: "https://gitlab.test/team/api/-/milestones/3", removed: false });
    expect(events[6]).toMatchObject({ state: "reopened", author: sara });
  });

  it("keeps the activity it can read when one of GitLab's lists fails, and fails only when none answers", async () => {
    const ali = { name: "Ali R", username: "ali" };
    const f = fakeFetch({
      [`GET ${MR_PATH}/notes?sort=asc&order_by=created_at&per_page=100&page=1`]: () => [500, { message: "boom" }],
      [`GET ${MR_PATH}/resource_state_events?per_page=100&page=1`]: () => [200, [{ id: 1, user: ali, created_at: "2026-11-04T08:00:00Z", state: "closed" }]],
      // No label or milestone events on this GitLab (404).
    });
    const client = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    expect(await client.listActivity("team/api", 42)).toEqual([
      { id: "state:1", kind: "state", author: ali, createdAt: "2026-11-04T08:00:00Z", state: "closed" },
    ]);
    // A list longer than a page is read to its end.
    const page = (n: number, from: number) => Array.from({ length: n }, (_x, i) => ({ id: from + i, user: ali, created_at: "2026-11-04T08:00:00Z", state: "closed" }));
    const paged = fakeFetch({
      [`GET ${MR_PATH}/resource_state_events?per_page=100&page=1`]: () => [200, page(100, 1)],
      [`GET ${MR_PATH}/resource_state_events?per_page=100&page=2`]: () => [200, page(3, 101)],
    });
    expect(await new GitLabClient("https://gitlab.test", async () => "t", paged.impl).listActivity("team/api", 42)).toHaveLength(103);
    await expect(new GitLabClient("https://gitlab.test", async () => "t", fakeFetch({}).impl).listActivity("team/api", 42)).rejects.toThrow(/404/);
  });

  it("keeps the version a comment was written on, and marks threads of an earlier one outdated", async () => {
    const note = (id: number, head: string, extra: Record<string, unknown> = {}) => ({
      id: String(id),
      notes: [{
        id, body: "x", system: false, resolvable: true, resolved: false, author: { name: "Ali", username: "ali" }, created_at: "t",
        position: { new_path: "src/config.ts", old_path: "src/config.ts", new_line: 2, old_line: null, head_sha: head, base_sha: "b".repeat(40), ...extra },
      }],
    });
    const f = fakeFetch({
      [`GET ${MR_PATH}/discussions?per_page=100&page=1`]: () => [200, [
        note(1, "h".repeat(40)),
        note(2, "o".repeat(40), { old_path: "src/settings.ts", new_line: null, old_line: 7 }),
      ]],
    });
    const ds = await new GitLabClient("https://gitlab.test", async () => "t", f.impl).listDiscussions("team/api", 42);
    expect(ds[1].position).toEqual({
      path: "src/config.ts", oldLine: 7, newLine: null, headSha: "o".repeat(40), baseSha: "b".repeat(40), oldPath: "src/settings.ts",
    });
    markOutdated(ds, "h".repeat(40));
    expect(ds.map((d) => !!d.outdated)).toEqual([false, true]);
    // A push that brings the head back (or a host that doesn't say the version): current again.
    markOutdated(ds, "o".repeat(40));
    expect(ds.map((d) => !!d.outdated)).toEqual([true, false]);
    expect(markOutdated([{ id: "x", resolved: false, position: { path: "a", oldLine: null, newLine: 1 }, notes: [] }], "h")[0].outdated).toBeUndefined();
  });

  it("reads the reactions on comments in one GraphQL query", async () => {
    const queries: unknown[] = [];
    const f = fakeFetch({
      [`GET ${MR_PATH}/discussions?per_page=100&page=1`]: () => [200, [
        { id: "d1", notes: [{ id: 5, body: "Why?", system: false, resolvable: true, resolved: true, author: { name: "Ali", username: "ali" }, created_at: "t" }] },
        { id: "d2", notes: [{ id: 6, body: "LGTM", system: false, author: { name: "Ali", username: "ali" }, created_at: "t" }] },
      ]],
      "POST /api/graphql": (body) => {
        queries.push((body as { variables: unknown }).variables);
        return [200, { data: { project: { mergeRequest: { notes: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            { id: "gid://gitlab/DiscussionNote/5", awardEmoji: { nodes: [
              { name: "thumbsup", user: { name: "Sara K", username: "sara", avatarUrl: "/uploads/-/system/user/avatar/3/a.png" } },
              { name: "tada", user: { name: "Omar", username: "omar", avatarUrl: null } },
              { name: "thumbsup", user: { name: "Omar", username: "omar", avatarUrl: null } },
            ] } },
            { id: "gid://gitlab/Note/6", awardEmoji: { nodes: [] } },
          ],
        } } } } }];
      },
    });
    const ds = await new GitLabClient("https://gitlab.test", async () => "t", f.impl).listDiscussions("team/api", 42);

    expect(queries).toEqual([{ path: "team/api", iid: "42", after: null }]);
    expect(ds[0].resolvable).toBe(true);
    expect(ds[1].resolvable).toBe(false);
    expect(ds[0].notes[0].awards).toEqual([
      { name: "thumbsup", users: [
        { name: "Sara K", username: "sara", avatarUrl: "/uploads/-/system/user/avatar/3/a.png" },
        { name: "Omar", username: "omar" },
      ] },
      { name: "tada", users: [{ name: "Omar", username: "omar" }] },
    ]);
    expect(ds[1].notes[0].awards).toEqual([]);
  });

  it("reads reactions one comment at a time where GraphQL has none, and never fails the page over them", async () => {
    const f = fakeFetch({
      [`GET ${MR_PATH}/discussions?per_page=100&page=1`]: () => [200, [
        { id: "d1", notes: [
          { id: 5, body: "Why?", system: false, author: { name: "Ali", username: "ali" }, created_at: "t" },
          { id: 6, body: "Because", system: false, author: { name: "Sara", username: "sara" }, created_at: "t" },
        ] },
      ]],
      // An older GitLab: no awardEmoji on notes.
      "POST /api/graphql": () => [200, { errors: [{ message: "Field 'awardEmoji' doesn't exist on type 'Note'" }] }],
      [`GET ${MR_PATH}/notes/5/award_emoji?per_page=100`]: () => [200, [{ id: 1, name: "eyes", user: { name: "Sara", username: "sara" } }]],
      [`GET ${MR_PATH}/notes/6/award_emoji?per_page=100`]: () => [500, {}],
    });
    const ds = await new GitLabClient("https://gitlab.test", async () => "t", f.impl).listDiscussions("team/api", 42);
    expect(ds[0].notes[0].awards).toEqual([{ name: "eyes", users: [{ name: "Sara", username: "sara" }] }]);
    expect(ds[0].notes[1].awards).toEqual([]);
  });

  it("gives and takes back the signed-in user's reaction, once", async () => {
    let awards = [{ id: 70, name: "thumbsup", user: { name: "Sara", username: "sara" } }];
    const f = fakeFetch({
      "GET /api/v4/user": () => [200, { name: "Ali", username: "ali" }],
      [`GET ${MR_PATH}/notes/5/award_emoji?per_page=100`]: () => [200, awards],
      [`POST ${MR_PATH}/notes/5/award_emoji`]: (b) => {
        const a = { id: 71, name: (b as { name: string }).name, user: { name: "Ali", username: "ali" } };
        awards = [...awards, a];
        return [201, a];
      },
      [`DELETE ${MR_PATH}/notes/5/award_emoji/71`]: () => ((awards = awards.filter((a) => a.id !== 71)), [204, null]),
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);

    expect(await gl.setAward("team/api", 42, 5, "thumbsup", true)).toEqual([
      { name: "thumbsup", users: [{ name: "Sara", username: "sara" }, { name: "Ali", username: "ali" }] },
    ]);
    // Already given: nothing is sent again.
    await gl.setAward("team/api", 42, 5, "thumbsup", true);
    expect(f.calls.filter((c) => c.method === "POST")).toHaveLength(1);
    // Taking it back removes only Ali's, not Sara's.
    expect(await gl.setAward("team/api", 42, 5, "thumbsup", false)).toEqual([{ name: "thumbsup", users: [{ name: "Sara", username: "sara" }] }]);
    expect(f.calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual([`https://gitlab.test${MR_PATH}/notes/5/award_emoji/71`]);
    // The user is asked for once.
    expect(f.calls.filter((c) => c.url.endsWith("/api/v4/user"))).toHaveLength(1);
  });

  it("edits and deletes a comment, and resolves a thread", async () => {
    const f = fakeFetch({
      [`PUT ${MR_PATH}/notes/5`]: (b) => [200, { id: 5, body: (b as { body: string }).body, system: false, author: { name: "Ali", username: "ali" }, created_at: "t" }],
      [`DELETE ${MR_PATH}/notes/5`]: () => [204, null],
      [`PUT ${MR_PATH}/discussions/d1?resolved=true`]: () => [200, {
        id: "d1", notes: [{ id: 5, body: "x", system: false, resolvable: true, resolved: true, author: { name: "Ali", username: "ali" }, created_at: "t" }],
      }],
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    expect((await gl.editNote("team/api", 42, 5, "Better words")).body).toBe("Better words");
    await expect(gl.deleteNote("team/api", 42, 5)).resolves.toBeUndefined();
    expect((await gl.resolveDiscussion("team/api", 42, "d1", true)).resolved).toBe(true);
  });

  it("uploads a file for a comment as GitLab's form, and passes on why GitLab refused one", async () => {
    const sent: { url: string; method?: string; headers: Record<string, string>; form: FormData }[] = [];
    let answer: [number, unknown] = [201, {
      alt: "shot", url: "/uploads/66dbcd21ec5d24ed6ea225176098d52b/shot.png",
      full_path: "/-/project/7/uploads/66dbcd21ec5d24ed6ea225176098d52b/shot.png",
      markdown: "![shot](/uploads/66dbcd21ec5d24ed6ea225176098d52b/shot.png)",
    }];
    const impl = (async (input: string | URL, init: RequestInit = {}) => {
      // The multipart body read back the way GitLab would.
      sent.push({ url: String(input), method: init.method, headers: init.headers as Record<string, string>, form: await new Response(init.body).formData() });
      return new Response(JSON.stringify(answer[1]), { status: answer[0], headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    const gl = new GitLabClient("https://gitlab.test/", async () => "tok", impl);
    expect(await gl.uploadFile("team/api", "shot.png", "image/png", new Uint8Array([1, 2, 3]))).toEqual({
      alt: "shot", url: "/uploads/66dbcd21ec5d24ed6ea225176098d52b/shot.png", markdown: "![shot](/uploads/66dbcd21ec5d24ed6ea225176098d52b/shot.png)",
    });
    expect(sent[0]).toMatchObject({ url: "https://gitlab.test/api/v4/projects/team%2Fapi/uploads", method: "POST", headers: { Authorization: "Bearer tok" } });
    expect(sent[0].headers["Content-Type"]).toBeUndefined(); // fetch writes the multipart one, with its boundary
    const file = sent[0].form.get("file") as File;
    expect([file.name, file.type, [...new Uint8Array(await file.arrayBuffer())]]).toEqual(["shot.png", "image/png", [1, 2, 3]]);

    // An older GitLab without "markdown": made from the url.
    answer = [201, { alt: "notes.txt", url: "/uploads/abc/notes.txt" }];
    expect((await gl.uploadFile("team/api", "notes.txt", "text/plain", new Uint8Array([1]))).markdown).toBe("[notes.txt](/uploads/abc/notes.txt)");

    // Refusals, said plainly.
    const refusal = (status: number, body: unknown) => {
      answer = [status, body];
      return gl.uploadFile("team/api", "x.bin", "application/octet-stream", new Uint8Array([1])).catch((e: HostError) => [e.status, e.userMessage]);
    };
    expect(await refusal(413, { message: "413 Request Entity Too Large" })).toEqual([413, "The file is bigger than this GitLab takes."]);
    expect(await refusal(400, { message: "400 Bad request - file is invalid" })).toEqual([400, "GitLab refused the file: file is invalid"]);
    expect(await refusal(400, { error: "file is missing" })).toEqual([400, "GitLab refused the file: file is missing"]);
    expect(await refusal(403, { message: "403 Forbidden" })).toEqual([403, "GitLab didn't let you upload files to this project."]);
    expect(await refusal(404, { message: "404 Project Not Found" })).toEqual([404, undefined]); // the usual "can't see it"
  });

  it("reads whether a merge request can be merged, also from a GitLab before detailed statuses", async () => {
    const f = fakeFetch({
      [`GET ${MR_PATH}?with_merge_status_recheck=true`]: () => [200, {
        ...MR_JSON, sha: "h".repeat(40), detailed_merge_status: "conflict", has_conflicts: true, squash_on_merge: true,
        force_remove_source_branch: false, user: { can_merge: true },
      }],
      "GET /api/v4/projects/team%2Fapi/merge_requests/43?with_merge_status_recheck=true": () => [200, { ...MR_JSON, iid: 43, merge_status: "can_be_merged" }],
      // Just marked ready: GitLab's detailed status still says draft until it checks again.
      "GET /api/v4/projects/team%2Fapi/merge_requests/45?with_merge_status_recheck=true": () => [200, { ...MR_JSON, iid: 45, draft: false, detailed_merge_status: "draft_status" }],
      "GET /api/v4/projects/team%2Fapi/merge_requests/46?with_merge_status_recheck=true": () => [200, { ...MR_JSON, iid: 46, draft: true, detailed_merge_status: "mergeable" }],
      "GET /api/v4/projects/team%2Fapi/merge_requests/44?with_merge_status_recheck=true": () => [200, {
        ...MR_JSON, iid: 44, state: "merged", merged_by: { name: "Omar", username: "omar" }, merged_at: "2026-12-01T10:00:00Z",
      }],
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    expect(await gl.getMergeState("team/api", 42)).toMatchObject({
      state: "opened", status: "conflict", hasConflicts: true, canMerge: true, squash: true, removeSourceBranch: false, headSha: "h".repeat(40), targetBranch: "main",
    });
    expect(await gl.getMergeState("team/api", 43)).toMatchObject({ status: "mergeable", canMerge: false, removeSourceBranch: true });
    expect(await gl.getMergeState("team/api", 44)).toMatchObject({ state: "merged", mergedBy: { name: "Omar", username: "omar" } });
    expect(await gl.getMergeState("team/api", 45)).toMatchObject({ draft: false, status: "checking" });
    expect(await gl.getMergeState("team/api", 46)).toMatchObject({ draft: true, status: "draft_status" });
  });

  it("merges with the head the reviewer saw, and says why GitLab refused", async () => {
    let body: unknown = null;
    const f = fakeFetch({
      [`PUT ${MR_PATH}/merge`]: (b) => ((body = b), [200, { ...MR_JSON, state: "merged", merged_by: { name: "Ali", username: "ali" } }]),
      "PUT /api/v4/projects/team%2Fapi/merge_requests/43/merge": () => [409, { message: "SHA does not match HEAD of source branch" }],
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    const ms = await gl.merge("team/api", 42, { sha: "h".repeat(40), squash: true, removeSourceBranch: true, whenPipelineSucceeds: true });
    expect(ms.state).toBe("merged");
    expect(body).toEqual({ sha: "h".repeat(40), squash: true, should_remove_source_branch: true, merge_when_pipeline_succeeds: true, auto_merge: true });
    await expect(gl.merge("team/api", 43, { sha: "x", squash: false, removeSourceBranch: false, whenPipelineSucceeds: false }))
      .rejects.toMatchObject({ userMessage: expect.stringContaining("New commits were pushed") });
  });

  it("sets auto-merge, says who set it and what the pipeline is doing, and cancels it", async () => {
    const waiting = {
      ...MR_JSON, sha: "h".repeat(40), detailed_merge_status: "ci_still_running", merge_when_pipeline_succeeds: true,
      merge_user: { name: "Ali", username: "ali" }, head_pipeline: { id: 9, status: "running", web_url: "p" }, user: { can_merge: true },
    };
    let cancelled = 0;
    const f = fakeFetch({
      [`GET ${MR_PATH}?with_merge_status_recheck=true`]: () => [200, cancelled ? { ...waiting, merge_when_pipeline_succeeds: false, merge_user: null } : waiting],
      [`POST ${MR_PATH}/cancel_merge_when_pipeline_succeeds`]: () => (cancelled++ ? [406, { message: "406 Not Acceptable" }] : [201, { ...waiting, merge_when_pipeline_succeeds: false, merge_user: null }]),
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    expect(await gl.getMergeState("team/api", 42)).toMatchObject({
      autoMerge: true, autoMergeBy: { name: "Ali", username: "ali" }, pipeline: "running", status: "ci_still_running",
    });
    expect(await gl.cancelAutoMerge("team/api", 42)).toMatchObject({ autoMerge: false, autoMergeBy: null });
    // Not set any more (someone else cancelled it): the state as it is now.
    expect(await gl.cancelAutoMerge("team/api", 42)).toMatchObject({ autoMerge: false });
  });

  it("requests changes as a reviewer, with a review that carries the comment", async () => {
    const sent: { method: string; path: string; body: unknown }[] = [];
    const log = (method: string, path: string, res: [number, unknown]) => (b: unknown) => (sent.push({ method, path, body: b }), res);
    const f = fakeFetch({
      ...mrRoutes,
      "GET /api/v4/user": () => [200, { id: 3, name: "Ali", username: "ali" }],
      [`GET ${MR_PATH}`]: () => [200, { ...MR_JSON, reviewers: [{ id: 9, name: "Omar", username: "omar" }] }],
      [`PUT ${MR_PATH}`]: log("PUT", "mr", [200, MR_JSON]),
      [`POST ${MR_PATH}/draft_notes`]: log("POST", "draft", [201, { id: 77 }]),
      [`POST ${MR_PATH}/draft_notes/bulk_publish`]: log("POST", "publish", [204, null]),
      [`GET ${MR_PATH}/reviewers`]: () => [200, [
        { user: { id: 9, name: "Omar", username: "omar" }, state: "unreviewed" },
        { user: { id: 3, name: "Ali", username: "ali" }, state: "requested_changes" },
      ]],
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    const mr = await gl.getMergeRequest("team/api", 42);
    expect(await gl.requestChanges(mr, "Please add a test")).toEqual({ applied: true });
    expect(sent).toEqual([
      { method: "PUT", path: "mr", body: { reviewer_ids: [9, 3] } }, // Ali becomes a reviewer, Omar stays
      { method: "POST", path: "draft", body: { note: "Please add a test" } },
      { method: "POST", path: "publish", body: { reviewer_state: "requested_changes" } },
    ]);
    expect((await gl.reviewerStates("team/api", 42))[1]).toEqual({ user: { id: 3, name: "Ali", username: "ali", avatarUrl: null }, state: "requested_changes" });
  });

  it("still posts the comment on a GitLab without draft notes", async () => {
    let posted: unknown = null;
    const f = fakeFetch({
      ...mrRoutes,
      "GET /api/v4/user": () => [200, { id: 3, name: "Ali", username: "ali" }],
      [`GET ${MR_PATH}`]: () => [200, { ...MR_JSON, reviewers: [{ id: 3, name: "Ali", username: "ali" }] }],
      [`POST ${MR_PATH}/discussions`]: (b) => ((posted = b), [201, { id: "d9", notes: [{ id: 1, body: "x", system: false, author: { name: "Ali", username: "ali" }, created_at: "t" }] }]),
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    const mr = await gl.getMergeRequest("team/api", 42);
    expect(await gl.requestChanges(mr, "Please add a test")).toEqual({ applied: false });
    expect(posted).toEqual({ body: "Please add a test" });
    expect(f.calls.some((c) => c.method === "PUT")).toBe(false); // already a reviewer
  });

  it("keeps pending comments as GitLab draft notes: on lines, files, the whole merge request, and replies", async () => {
    const sent: { method: string; path: string; body: unknown }[] = [];
    const log = (method: string, path: string, res: [number, unknown]) => (b: unknown) => (sent.push({ method, path, body: b }), res);
    const blank = { base_sha: null, start_sha: null, head_sha: null, old_path: null, new_path: null, position_type: null, old_line: null, new_line: null };
    const f = fakeFetch({
      ...mrRoutes,
      [`GET ${MR_PATH}/draft_notes?per_page=100`]: () => [200, [
        { id: 1, note: "On a line", discussion_id: null, resolve_discussion: false,
          position: { base_sha: "b".repeat(40), start_sha: "s".repeat(40), head_sha: "h".repeat(40), old_path: "a.ts", new_path: "a.ts", position_type: "text", old_line: null, new_line: 4 } },
        { id: 2, note: "Overall", discussion_id: null, resolve_discussion: false, position: blank },
        { id: 3, note: "Done", discussion_id: "abc123", resolve_discussion: true, position: blank },
      ]],
      [`POST ${MR_PATH}/draft_notes`]: (b) => {
        sent.push({ method: "POST", path: "draft", body: b });
        if ((b as { position?: { new_path: string } }).position?.new_path === "gone.ts") return [400, { message: "line_code is invalid" }];
        return [201, { id: 9, note: (b as { note: string }).note, discussion_id: (b as { in_reply_to_discussion_id?: string }).in_reply_to_discussion_id ?? null, position: blank }];
      },
      [`PUT ${MR_PATH}/draft_notes/9`]: log("PUT", "draft 9", [200, { id: 9, note: "Edited", position: blank }]),
      [`DELETE ${MR_PATH}/draft_notes/9`]: log("DELETE", "draft 9", [204, null]),
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    const mr = await gl.getMergeRequest("team/api", 42);
    expect(await gl.listDrafts("team/api", 42)).toEqual([
      { id: 1, body: "On a line", position: { path: "a.ts", oldLine: null, newLine: 4, headSha: "h".repeat(40), baseSha: "b".repeat(40) }, discussionId: null, resolve: false },
      { id: 2, body: "Overall", position: null, discussionId: null, resolve: false },
      { id: 3, body: "Done", position: null, discussionId: "abc123", resolve: true },
    ]);
    await gl.createDraft(mr, { body: "Here", position: { path: "a.ts", oldLine: null, newLine: 4 } });
    expect((await gl.createDraft(mr, { body: "Yes", discussionId: "abc123", resolve: true })).discussionId).toBe("abc123");
    await expect(gl.createDraft(mr, { body: "x", position: { path: "gone.ts", oldLine: 1, newLine: null } })).rejects.toBeInstanceOf(PositionRejectedError);
    expect((await gl.editDraft("team/api", 42, 9, "Edited")).body).toBe("Edited");
    await gl.deleteDraft("team/api", 42, 9);
    expect(sent.slice(0, 2)).toEqual([
      { method: "POST", path: "draft", body: { note: "Here", position: {
        position_type: "text", base_sha: "b".repeat(40), start_sha: "s".repeat(40), head_sha: "h".repeat(40), old_path: "a.ts", new_path: "a.ts", new_line: 4,
      } } },
      { method: "POST", path: "draft", body: { note: "Yes", in_reply_to_discussion_id: "abc123", resolve_discussion: true } },
    ]);
    expect(sent.slice(3)).toEqual([{ method: "PUT", path: "draft 9", body: { note: "Edited" } }, { method: "DELETE", path: "draft 9", body: null }]);
  });

  it("submits a review: the summary and pending comments at once, with a verdict", async () => {
    let sent: { method: string; path: string; body: unknown }[] = [];
    let reviewedRefused = false;
    const f = fakeFetch({
      ...mrRoutes,
      "GET /api/v4/user": () => [200, { id: 3, name: "Ali", username: "ali" }],
      [`POST ${MR_PATH}/draft_notes`]: (b) => (sent.push({ method: "POST", path: "draft", body: b }), [201, { id: 50 }]),
      [`POST ${MR_PATH}/draft_notes/bulk_publish`]: (b) => {
        sent.push({ method: "POST", path: "publish", body: b });
        return reviewedRefused && (b as { reviewer_state?: string }).reviewer_state ? [400, { message: "reviewer_state is invalid" }] : [204, null];
      },
      [`POST ${MR_PATH}/approve`]: (b) => (sent.push({ method: "POST", path: "approve", body: b }), [201, {}]),
      [`GET ${MR_PATH}/approvals`]: () => [200, { user_has_approved: true, user_can_approve: false, approved_by: [] }],
      [`PUT ${MR_PATH}`]: (b) => (sent.push({ method: "PUT", path: "mr", body: b }), [200, MR_JSON]),
      [`GET ${MR_PATH}/reviewers`]: () => [200, [{ user: { id: 3, name: "Ali", username: "ali" }, state: "requested_changes" }]],
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    const mr = await gl.getMergeRequest("team/api", 42);

    expect(await gl.submitReview(mr, { body: "Looks close", verdict: "comment" })).toEqual({ applied: true });
    expect(sent).toEqual([
      { method: "POST", path: "draft", body: { note: "Looks close" } },
      { method: "POST", path: "publish", body: { reviewer_state: "reviewed" } },
    ]);

    // A GitLab that doesn't take the state (or a user who isn't a reviewer): posted all the same.
    sent = [];
    reviewedRefused = true;
    expect(await gl.submitReview(mr, { verdict: "comment" })).toEqual({ applied: false });
    expect(sent).toEqual([
      { method: "POST", path: "publish", body: { reviewer_state: "reviewed" } },
      { method: "POST", path: "publish", body: {} },
    ]);

    sent = [];
    reviewedRefused = false;
    await gl.submitReview(mr, { verdict: "approve" });
    expect(sent).toEqual([
      { method: "POST", path: "publish", body: {} },
      { method: "POST", path: "approve", body: { sha: "h".repeat(40) } },
    ]);

    // Requesting changes with only pending comments: no empty comment is added.
    sent = [];
    expect(await gl.submitReview(mr, { verdict: "request_changes" })).toEqual({ applied: true });
    expect(sent).toEqual([
      { method: "PUT", path: "mr", body: { reviewer_ids: [3] } },
      { method: "POST", path: "publish", body: { reviewer_state: "requested_changes" } },
    ]);
  });

  it("finds the merge requests stacked below and above this one", async () => {
    const mrJson = (iid: number, source: string, target: string, extra = {}) => ({
      iid, title: `MR ${iid}`, state: "opened", author: { name: "S", username: "s" }, source_branch: source, target_branch: target,
      updated_at: "t", web_url: `https://gitlab.test/team/api/-/merge_requests/${iid}`, source_project_id: 7, target_project_id: 7, ...extra,
    });
    const L = "/api/v4/projects/team%2Fapi/merge_requests?state=opened&per_page=20";
    const f = fakeFetch({
      [`${"GET"} ${L}&source_branch=part-1`]: () => [200, [mrJson(40, "part-1", "main")]],
      [`GET ${L}&target_branch=part-2`]: () => [200, [
        mrJson(44, "part-3b", "part-2"), mrJson(42, "part-3", "part-2"),
        mrJson(50, "part-2", "part-2", { source_project_id: 99 }), // a fork's branch of the same name
      ]],
      [`GET ${L}&target_branch=part-3`]: () => [200, []],
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    const mr: MergeRequestInfo = {
      projectPath: "team/api", iid: 41, title: "Draft: part 2", webUrl: "w", state: "opened", author: { name: "S", username: "s" },
      sourceBranch: "part-2", targetBranch: "part-1", defaultBranch: "main",
      diffRefs: { baseSha: "b", headSha: "h", startSha: "s" }, cloneUrl: "", fetchRef: "", gitUser: "oauth2",
    };
    const stack = await gl.listStack(mr);
    expect(stack.map((s) => [s.iid, s.sourceBranch, s.targetBranch])).toEqual([
      [40, "part-1", "main"], [41, "part-2", "part-1"], [42, "part-3", "part-2"],
    ]);
    expect(stack[1].draft).toBe(true);
    // It stopped at the default branch: nobody asked for merge requests from main.
    expect(f.calls.some((c) => c.url.includes("source_branch=main"))).toBe(false);
  });

  it("reads a stack from one list of the project's open merge requests", async () => {
    const mrJson = (iid: number, source: string, target: string, extra = {}) => ({
      iid, title: `MR ${iid}`, state: "opened", draft: iid === 41, author: { name: "S", username: "s" }, source_branch: source, target_branch: target,
      updated_at: "t", web_url: `https://gitlab.test/team/api/-/merge_requests/${iid}`, source_project_id: 7, target_project_id: 7, ...extra,
    });
    const f = fakeFetch({
      "GET /api/v4/projects/team%2Fapi/merge_requests?state=opened&per_page=100": () => [200, [
        mrJson(42, "part-3", "part-2"), mrJson(40, "part-1", "main"), mrJson(44, "part-3b", "part-2"), mrJson(39, "other", "main"),
        mrJson(50, "part-2", "part-2", { source_project_id: 99 }),
      ]],
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    const mr: MergeRequestInfo = {
      projectPath: "team/api", iid: 41, title: "Part 2", draft: true, webUrl: "w", state: "opened", author: { name: "S", username: "s" },
      sourceBranch: "part-2", targetBranch: "part-1", defaultBranch: "main",
      diffRefs: { baseSha: "b", headSha: "h", startSha: "s" }, cloneUrl: "", fetchRef: "", gitUser: "oauth2",
    };
    const stack = await gl.listStack(mr);
    expect(stack.map((s) => [s.iid, s.draft])).toEqual([[40, false], [41, true], [42, false]]);
    expect(f.calls).toHaveLength(1);
  });

  it("posts quick actions where GitLab runs them, and reads what they did", async () => {
    const posted: unknown[] = [];
    const f = fakeFetch({
      ...mrRoutes,
      // The notes API: 202 and GitLab's summary for quick actions only, the note when text is left.
      [`POST ${MR_PATH}/notes`]: (body) => {
        posted.push(body);
        const text = (body as { body: string }).body;
        if (text === "/approve") return [400, { message: "400 Bad request - Note {:commands_only=>[\"Could not apply approve command.\"], :commands=>[\"Failed to apply commands.\"]}" }];
        if (text.startsWith("/")) return [202, { commands_changes: { add_label_ids: [1] }, summary: ["Added ~bug label."] }];
        return [201, { id: 77, body: "Looks good", system: false, author: { name: "Me", username: "me" }, created_at: "t" }];
      },
      // The discussions API refuses the empty comment that is left after the quick actions ran.
      [`POST ${MR_PATH}/discussions`]: (body) => {
        const b = body as { body: string; position?: unknown };
        if (b.position) return [400, { message: '400 Bad request - Note {:note=>["can\'t be blank"]}' }];
        return [400, { message: '400 Bad request - Note {:commands_only=>["Assigned @sara.", "Set the milestone to %\\"v2.0\\"."]}' }];
      },
      [`POST ${MR_PATH}/discussions/d1/notes`]: () => [400, { message: '400 Bad request - Note {note: ["can\'t be blank"]}' }],
      [`POST ${MR_PATH}/discussions/d2/notes`]: () => [400, { message: "400 Bad request - Note {:note=>[\"can't be blank\"]}" }],
    });
    const client = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    const mr = await client.getMergeRequest("team/api", 42);

    expect(await client.postNote("team/api", 42, "/label ~bug")).toEqual({ noteId: null, actions: { summary: ["Added ~bug label."], changes: { add_label_ids: [1] } } });
    expect(await client.postNote("team/api", 42, "Looks good\n/label ~bug")).toEqual({ noteId: 77, actions: null });
    expect(posted).toEqual([{ body: "/label ~bug" }, { body: "Looks good\n/label ~bug" }]);
    // A quick action GitLab couldn't apply: its words, for the person.
    await expect(client.postNote("team/api", 42, "/approve")).rejects.toMatchObject({ userMessage: expect.stringContaining("Could not apply approve command.") });

    // Threads: GitLab's 400 for the empty comment means the quick actions ran.
    const general = await client.createDiscussion(mr, { body: "/assign @sara\n/milestone %v2.0" }).catch((e: unknown) => e);
    expect(general).toBeInstanceOf(QuickActionsOnlyError);
    expect((general as QuickActionsOnlyError).result.summary).toEqual(["Assigned @sara.", 'Set the milestone to %"v2.0".']);
    // On a line, it is not taken for a line GitLab refuses.
    const line = await client.createDiscussion(mr, { body: "/approve", position: { path: "a.ts", oldLine: null, newLine: 4 } }).catch((e: unknown) => e);
    expect(line).toBeInstanceOf(QuickActionsOnlyError);
    await expect(client.createDiscussion(mr, { body: "text", position: { path: "a.ts", oldLine: null, newLine: 4 } })).rejects.toBeInstanceOf(PositionRejectedError);
    await expect(client.reply("team/api", 42, "d1", "/ready")).rejects.toBeInstanceOf(QuickActionsOnlyError);
    await expect(client.reply("team/api", 42, "d2", "/draft")).rejects.toBeInstanceOf(QuickActionsOnlyError);
    // A comment without quick actions that GitLab refuses is an error as before.
    await expect(client.reply("team/api", 42, "d2", "plain")).rejects.not.toBeInstanceOf(QuickActionsOnlyError);
  });

  it("finds issues by words of the title, and by number", async () => {
    const issue = (iid: number, title: string) => ({ iid, title, state: "opened", web_url: `https://gitlab.test/team/api/-/issues/${iid}` });
    const f = fakeFetch({
      "GET /api/v4/projects/team%2Fapi/issues?per_page=10&order_by=updated_at&search=login": () => [200, [issue(3, "Login fails")]],
      "GET /api/v4/projects/team%2Fapi/issues?per_page=10&order_by=updated_at&search=12": () => [200, [issue(4, "12 factor"), issue(12, "Twelve")]],
      "GET /api/v4/projects/team%2Fapi/issues/12": () => [200, issue(12, "Twelve")],
      "GET /api/v4/projects/team%2Fnone/issues?per_page=10&order_by=updated_at": () => [403, { message: "403 Forbidden" }],
    });
    const client = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    expect(await client.searchIssues("team/api", "login")).toEqual([{ iid: 3, title: "Login fails", state: "opened", webUrl: "https://gitlab.test/team/api/-/issues/3" }]);
    expect((await client.searchIssues("team/api", "12")).map((i) => i.iid)).toEqual([12, 4]);
    // Issues turned off: none to offer.
    expect(await client.searchIssues("team/none", "")).toEqual([]);
  });

  it("posts a line comment with the MR's diff refs, and reports a refused line", async () => {
    const posted: unknown[] = [];
    const f = fakeFetch({
      ...mrRoutes,
      [`POST ${MR_PATH}/discussions`]: (body) => {
        posted.push(body);
        const b = body as { position?: { new_line?: number } };
        if (b.position?.new_line === 999) return [400, { message: "line_code can't be blank" }];
        return [201, { id: "d9", notes: [{ id: 9, body: "hi", system: false, author: { name: "Me", username: "me" }, created_at: "t" }] }];
      },
    });
    const client = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    const mr = await client.getMergeRequest("team/api", 42);

    const d = await client.createDiscussion(mr, { body: "hi", position: { path: "a.ts", oldLine: 3, newLine: 4 } });
    expect(d.id).toBe("d9");
    expect(posted[0]).toEqual({
      body: "hi",
      position: {
        position_type: "text",
        base_sha: "b".repeat(40),
        start_sha: "s".repeat(40),
        head_sha: "h".repeat(40),
        old_path: "a.ts",
        new_path: "a.ts",
        old_line: 3,
        new_line: 4,
      },
    });

    await expect(
      client.createDiscussion(mr, { body: "x", position: { path: "a.ts", oldLine: null, newLine: 999 } })
    ).rejects.toBeInstanceOf(PositionRejectedError);

    // Both lines null: a comment on the file as a whole.
    await client.createDiscussion(mr, { body: "file", position: { path: "a.ts", oldLine: null, newLine: null } });
    expect((posted[2] as { position: unknown }).position).toEqual({
      position_type: "file",
      base_sha: "b".repeat(40),
      start_sha: "s".repeat(40),
      head_sha: "h".repeat(40),
      old_path: "a.ts",
      new_path: "a.ts",
    });
  });

  it("approves at the head commit", async () => {
    const approvals = {
      user_has_approved: true, user_can_approve: true, approved_by: [{ user: { name: "Me", username: "me" } }],
      approvals_required: 2, approvals_left: 1,
    };
    const f = fakeFetch({
      ...mrRoutes,
      [`POST ${MR_PATH}/approve`]: () => [201, {}],
      [`GET ${MR_PATH}/approvals`]: () => [200, approvals],
    });
    const client = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    const a = await client.approve(await client.getMergeRequest("team/api", 42));

    expect(a).toEqual({ userHasApproved: true, userCanApprove: true, approvedBy: [{ name: "Me", username: "me" }], required: 2, left: 1 });
    expect(f.calls.find((c) => c.url.endsWith("/approve"))!.body).toBe(JSON.stringify({ sha: "h".repeat(40) }));
  });
});

describe("GitLabClient lists", () => {
  it("lists the projects the user is a member of, newest activity first, with their size", async () => {
    const f = fakeFetch({
      "GET /api/v4/projects?membership=true&archived=false&statistics=true&order_by=last_activity_at&sort=desc&per_page=20&search=api&search_namespaces=true&page=2":
        () => [200, [PROJECT_JSON, { ...PROJECT_JSON, path_with_namespace: "team/web", statistics: undefined, description: null }], { "x-next-page": "3" }],
    });
    const page = await new GitLabClient("https://gitlab.test", async () => "tok", f.impl).listProjects({ search: "api", page: 2 });
    expect(page.page).toBe(2);
    expect(page.hasMore).toBe(true);
    expect(page.items[0]).toEqual({
      path: "team/api", name: "Team / API", description: "The API", webUrl: "https://gitlab.test/team/api",
      lastActivityAt: "2026-11-30T10:00:00Z", repositoryBytes: 5 * 1024 ** 2,
    });
    // Guests get no statistics: the size is unknown, not zero.
    expect(page.items[1]).toMatchObject({ path: "team/web", description: "", repositoryBytes: null });
  });

  it("lists a project's merge requests by state; no next page means the last one", async () => {
    const f = fakeFetch({
      "GET /api/v4/projects/team%2Fapi/merge_requests?state=merged&order_by=created_at&sort=desc&per_page=20&with_labels_details=true&page=1": () => [
        200,
        [{
          ...MR_JSON, state: "merged", draft: true, updated_at: "2026-12-01T09:00:00Z", user_notes_count: 3,
          labels: [{ name: "priority::high", color: "#dc143c", text_color: "#FFFFFF", description: "Soon" }],
          blocking_discussions_resolved: false, // merged: no longer anything to answer
        }],
        { "x-next-page": "" },
      ],
      "GET /api/v4/projects/team%2Fapi/merge_requests?state=opened&order_by=updated_at&sort=desc&per_page=20&with_labels_details=true&page=1": () => [
        200, [{ ...MR_JSON, blocking_discussions_resolved: false }, { ...MR_JSON, iid: 43, blocking_discussions_resolved: true }],
      ],
    });
    const page = await new GitLabClient("https://gitlab.test", async () => "tok", f.impl).listMergeRequests("team/api", { state: "merged", order: "created" });
    expect(page.hasMore).toBe(false);
    expect(page.items).toEqual([
      {
        projectPath: "team/api", iid: 42, title: "Shorter token lifetime", state: "merged", draft: true, author: { name: "Sara K", username: "sara" },
        sourceBranch: "feature/tokens", targetBranch: "main", updatedAt: "2026-12-01T09:00:00Z",
        webUrl: "https://gitlab.test/team/api/-/merge_requests/42", comments: 3,
        labels: [{ name: "priority::high", color: "#dc143c", textColor: "#FFFFFF", description: "Soon" }],
        assignees: [], reviewers: [],
      },
    ]);
    // Open ones say when threads that block merging are left unresolved.
    const open = await new GitLabClient("https://gitlab.test", async () => "tok", f.impl).listMergeRequests("team/api", { state: "opened" });
    expect(open.items.map((m) => m.unresolved)).toEqual([true, undefined]);
  });

  it("narrows the list of merge requests with GitLab's own filters", async () => {
    expect(mergeRequestFilterQuery({
      search: "login", searchIn: "title", author: "sara", notAuthor: "bot", assignee: "none", reviewer: "omar",
      labels: ["bug", "ui"], notLabels: ["wontfix"], milestone: "any", draft: "no", sourceBranch: "feature/a", targetBranch: "main",
      createdAfter: "2026-11-01", createdBefore: "2026-11-30", updatedAfter: "2026-12-01", updatedBefore: "2026-12-02", myReaction: "thumbsup",
    })).toEqual([
      ["search", "login"], ["in", "title"], ["author_username", "sara"], ["not[author_username]", "bot"], ["assignee_id", "None"],
      ["reviewer_username", "omar"], ["labels", "bug,ui"], ["not[labels]", "wontfix"], ["milestone", "Any"], ["wip", "no"],
      ["source_branch", "feature/a"], ["target_branch", "main"],
      ["created_after", "2026-11-01T00:00:00Z"], ["created_before", "2026-11-30T23:59:59Z"],
      ["updated_after", "2026-12-01T00:00:00Z"], ["updated_before", "2026-12-02T23:59:59Z"], ["my_reaction_emoji", "thumbsup"],
    ]);
    expect(mergeRequestFilterQuery({ labels: ["none"], reviewer: "any", milestone: "none", myReaction: "none" })).toEqual([
      ["reviewer_id", "Any"], ["labels", "None"], ["milestone", "None"], ["my_reaction_emoji", "None"],
    ]);
    const f = fakeFetch({
      "GET /api/v4/projects/team%2Fapi/merge_requests?state=opened&order_by=title&sort=desc&per_page=50&with_labels_details=true&author_username=sara&wip=yes&page=2": () => [200, []],
    });
    const c = new GitLabClient("https://gitlab.test", async () => "tok", f.impl);
    expect((await c.listMergeRequests("team/api", { order: "title_desc", perPage: 50, page: 2, filters: { author: "sara", draft: "yes" } })).items).toEqual([]);
  });

  it("counts each state's merge requests with the filters, and finds branches", async () => {
    const list = "/api/v4/projects/team%2Fapi/merge_requests";
    const f = fakeFetch({
      [`GET ${list}?state=opened&per_page=1&author_username=sara&not%5Blabels%5D=wip`]: () => [200, [], { "x-total": "12" }],
      [`GET ${list}?state=merged&per_page=1&author_username=sara&not%5Blabels%5D=wip`]: () => [200, [], { "x-total": "340" }],
      [`GET ${list}?state=closed&per_page=1&author_username=sara&not%5Blabels%5D=wip`]: () => [200, [], { "x-total": "0" }],
      // Over 10,000, GitLab doesn't say.
      [`GET ${list}?state=all&per_page=1&author_username=sara&not%5Blabels%5D=wip`]: () => [200, [], {}],
      "GET /api/v4/projects/team%2Fapi/repository/branches?per_page=20&search=fea": () => [200, [{ name: "feature/a" }, { name: "feature/b" }]],
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    expect(await gl.countMergeRequests("team/api", { author: "sara", notLabels: ["wip"] })).toEqual({ opened: 12, merged: 340, closed: 0, all: null });
    expect(await gl.searchBranches("team/api", "fea")).toEqual(["feature/a", "feature/b"]);
    expect(mergeRequestFilterQuery({ notAssignee: "bot", notReviewer: "omar", notMilestone: "v1", notMyReaction: "eyes" })).toEqual([
      ["not[assignee_username]", "bot"], ["not[reviewer_username]", "omar"], ["not[milestone]", "v1"], ["not[my_reaction_emoji]", "eyes"],
    ]);
  });

  it("filters by who approved, and leaves out what someone approved, which GitLab's API can't", async () => {
    expect(mergeRequestFilterQuery({ approvedBy: "sara" })).toEqual([["approved_by_usernames[]", "sara"]]);
    expect(mergeRequestFilterQuery({ approvedBy: "none", notApprovedBy: "ali" })).toEqual([["approved_by_ids", "None"]]);
    const list = "/api/v4/projects/team%2Fapi/merge_requests";
    const mr = (iid: number) => ({ ...MR_JSON, iid, web_url: `https://gitlab.test/team/api/-/merge_requests/${iid}` });
    const approvals = (...who: string[]) => () =>
      [200, { user_has_approved: false, user_can_approve: true, approved_by: who.map((u) => ({ user: { name: u, username: u } })) }] as [number, unknown];
    const f = fakeFetch({
      // Does this GitLab filter by approver? The first one it gives was approved by ali: yes.
      [`GET ${list}?state=all&per_page=1&approved_by_usernames%5B%5D=ali`]: () => [200, [mr(5)]],
      [`GET ${list}/5/approvals`]: approvals("ali"),
      // The ones ali approved, with the same filters...
      [`GET ${list}?state=opened&order_by=updated_at&sort=desc&per_page=100&with_labels_details=true&reviewer_username=ali&approved_by_usernames%5B%5D=ali&page=1`]: () => [200, [mr(5), mr(3)]],
      // ...are left out of the list.
      [`GET ${list}?state=opened&order_by=updated_at&sort=desc&per_page=100&with_labels_details=true&reviewer_username=ali&page=1`]: () => [200, [mr(6), mr(5), mr(4), mr(3), mr(2)]],
      [`GET ${list}?state=opened&per_page=1&reviewer_username=ali`]: () => [200, [], { "x-total": "5" }],
      [`GET ${list}?state=merged&per_page=1&reviewer_username=ali`]: () => [200, [], { "x-total": "9" }],
      [`GET ${list}?state=closed&per_page=1&reviewer_username=ali`]: () => [200, [], { "x-total": "0" }],
      [`GET ${list}?state=all&per_page=1&reviewer_username=ali`]: () => [200, [], {}],
      [`GET ${list}?state=opened&per_page=1&reviewer_username=ali&approved_by_usernames%5B%5D=ali`]: () => [200, [], { "x-total": "2" }],
      [`GET ${list}?state=merged&per_page=1&reviewer_username=ali&approved_by_usernames%5B%5D=ali`]: () => [200, [], { "x-total": "9" }],
      [`GET ${list}?state=closed&per_page=1&reviewer_username=ali&approved_by_usernames%5B%5D=ali`]: () => [200, [], { "x-total": "0" }],
      [`GET ${list}?state=all&per_page=1&reviewer_username=ali&approved_by_usernames%5B%5D=ali`]: () => [200, [], { "x-total": "11" }],
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    const filters = { reviewer: "ali", notApprovedBy: "ali" };
    const first = await gl.listMergeRequests("team/api", { perPage: 2, filters });
    expect(first.items.map((m) => m.iid)).toEqual([6, 4]);
    expect(first.hasMore).toBe(true);
    const second = await gl.listMergeRequests("team/api", { perPage: 2, page: 2, filters });
    expect(second.items.map((m) => m.iid)).toEqual([2]);
    expect(second.hasMore).toBe(false);
    // Counts: all of them less the approved ones; unknown where GitLab doesn't say.
    expect(await gl.countMergeRequests("team/api", filters)).toEqual({ opened: 3, merged: 0, closed: 0, all: null });
    // GitLab was asked once whether it filters by approver.
    expect(f.calls.filter((c) => c.url.includes("state=all&per_page=1&approved_by")).length).toBe(1);
  });

  it("asks each merge request's approvals where GitLab can't filter by approver (GitLab FOSS)", async () => {
    const list = "/api/v4/projects/team%2Fapi/merge_requests";
    const mr = (iid: number) => ({ ...MR_JSON, iid, web_url: `https://gitlab.test/team/api/-/merge_requests/${iid}` });
    const approvals = (...who: string[]) => () =>
      [200, { user_has_approved: false, user_can_approve: true, approved_by: who.map((u) => ({ user: { name: u, username: u } })) }] as [number, unknown];
    const f = fakeFetch({
      // The filter is ignored: the first one it gives wasn't approved by ali.
      [`GET ${list}?state=all&per_page=1&approved_by_usernames%5B%5D=ali`]: () => [200, [mr(9)]],
      [`GET ${list}/9/approvals`]: approvals("sara"),
      [`GET ${list}?state=opened&order_by=updated_at&sort=desc&per_page=20&with_labels_details=true&page=1`]: () => [200, [mr(9), mr(8), mr(7)]],
      [`GET ${list}/8/approvals`]: approvals("Ali", "sara"),
      [`GET ${list}/7/approvals`]: approvals(),
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    const page = await gl.listMergeRequests("team/api", { filters: { notApprovedBy: "ali" } });
    expect(page.items.map((m) => m.iid)).toEqual([9, 7]);
    expect(page.hasMore).toBe(false);
    // Counts can't be had cheaply: unknown, not wrong.
    expect(await gl.countMergeRequests("team/api", { notApprovedBy: "ali" })).toEqual({ opened: null, merged: null, closed: null, all: null });
  });

  it("lists a whole group's merge requests, each with its project, and counts them", async () => {
    const list = "/api/v4/groups/team%2Fbackend/merge_requests";
    const f = fakeFetch({
      [`GET ${list}?state=opened&order_by=updated_at&sort=desc&per_page=20&with_labels_details=true&reviewer_username=omar&page=1`]: () => [200, [
        { ...MR_JSON, iid: 7, references: { full: "team/backend/auth!7" }, web_url: "https://gitlab.test/team/backend/auth/-/merge_requests/7" },
        // An older GitLab without references: the project is read from the web address.
        { ...MR_JSON, iid: 3, references: undefined, web_url: "https://gitlab.test/team/backend/pay%20ments/-/merge_requests/3" },
      ]],
      [`GET ${list}?state=opened&per_page=1`]: () => [200, [], { "x-total": "2" }],
      [`GET ${list}?state=merged&per_page=1`]: () => [200, [], { "x-total": "5" }],
      [`GET ${list}?state=closed&per_page=1`]: () => [200, [], { "x-total": "0" }],
      [`GET ${list}?state=all&per_page=1`]: () => [200, [], { "x-total": "7" }],
      "GET /api/v4/groups/team%2Fbackend?with_projects=false": () => [200, {
        full_path: "team/backend", name: "Backend", full_name: "Team / Backend", description: null, web_url: "https://gitlab.test/groups/team/backend",
      }],
      "GET /api/v4/groups/team%2Fbackend/members/all?per_page=20&query=om": () => [200, [
        { id: 7, name: "Omar", username: "omar", avatar_url: null }, { id: 7, name: "Omar", username: "omar", avatar_url: null },
      ]],
      "GET /api/v4/groups/team%2Fbackend/labels?include_ancestor_groups=true&include_descendant_groups=true&per_page=100&page=1": () => [200, [
        { name: "bug", color: "#d9534f", text_color: "#FFFFFF", description: null }, { name: "bug", color: "#000000", text_color: "#FFFFFF", description: null },
      ]],
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    const page = await gl.listGroupMergeRequests("team/backend", { filters: { reviewer: "omar" } });
    expect(page.items.map((m) => `${m.projectPath}!${m.iid}`)).toEqual(["team/backend/auth!7", "team/backend/pay ments!3"]);
    expect(await gl.countGroupMergeRequests("team/backend", {})).toEqual({ opened: 2, merged: 5, closed: 0, all: 7 });
    expect(await gl.getGroup("team/backend")).toEqual({
      path: "team/backend", name: "Backend", fullName: "Team / Backend", description: "", webUrl: "https://gitlab.test/groups/team/backend",
    });
    expect(await gl.searchGroupMembers("team/backend", "om")).toEqual([{ id: 7, name: "Omar", username: "omar", avatarUrl: null }]);
    expect((await gl.listGroupLabels("team/backend")).map((l) => l.color)).toEqual(["#d9534f"]);
  });

  it("compares two branches and opens a merge request, as GitLab's New merge request does", async () => {
    let sent: unknown = null;
    const f = fakeFetch({
      "GET /api/v4/projects/team%2Fapi/repository/branches/feature%2Fnew": () => [200, { name: "feature/new" }],
      "GET /api/v4/projects/team%2Fapi/repository/branches/nope": () => [404, { message: "404 Branch Not Found" }],
      "GET /api/v4/projects/team%2Fapi/repository/compare?from=main&to=feature%2Fnew&straight=false": () => [200, {
        commits: [
          { id: "a".repeat(40), short_id: "aaaaaaa", title: "First", message: "First\n", author_name: "Sara K", created_at: "2026-12-01T09:00:00Z" },
          { id: "b".repeat(40), short_id: "bbbbbbb", title: "Second", message: "Second\n", author_name: "Sara K", created_at: "2026-12-02T09:00:00Z" },
        ],
        diffs: [
          { old_path: "a.ts", new_path: "a.ts", new_file: false, deleted_file: false, renamed_file: false, diff: "@@ -1,2 +1,2 @@\n-old\n+new\n+more\n ctx\n" },
          { old_path: "b.ts", new_path: "c.ts", new_file: false, deleted_file: false, renamed_file: true, diff: "" },
        ],
      }],
      "POST /api/v4/projects/team%2Fapi/merge_requests": (body) => ((sent = body), [201, { iid: 9, web_url: "https://gitlab.test/team/api/-/merge_requests/9" }]),
      "GET /api/v4/projects/team%2Fapi?statistics=true": () => [200, { ...PROJECT_JSON, default_branch: "develop", remove_source_branch_after_merge: false, squash_option: "always" }],
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    expect(await gl.branchExists("team/api", "feature/new")).toBe(true);
    expect(await gl.branchExists("team/api", "nope")).toBe(false);
    const c = await gl.compareBranches("team/api", "feature/new", "main");
    expect(c.commits.map((x) => x.shortId)).toEqual(["bbbbbbb", "aaaaaaa"]); // newest first
    expect(c.files).toEqual([
      { path: "a.ts", oldPath: "a.ts", status: "modified", added: 2, removed: 1 },
      { path: "c.ts", oldPath: "b.ts", status: "renamed", added: 0, removed: 0 },
    ]);
    expect(await gl.createMergeRequest("team/api", {
      sourceBranch: "feature/new", targetBranch: "main", title: "Add it", description: "Why", draft: true,
      assigneeIds: [1], reviewerIds: [7], labels: ["bug", "ui"], milestoneId: 3, removeSourceBranch: true, squash: false,
    })).toEqual({ iid: 9, webUrl: "https://gitlab.test/team/api/-/merge_requests/9" });
    expect(sent).toEqual({
      source_branch: "feature/new", target_branch: "main", title: "Draft: Add it", description: "Why",
      assignee_ids: [1], reviewer_ids: [7], labels: "bug,ui", milestone_id: 3, remove_source_branch: true, squash: false,
    });
    // Already marked as a draft: not twice.
    await gl.createMergeRequest("team/api", { sourceBranch: "x", targetBranch: "main", title: "Draft: Add it", draft: true });
    expect(sent).toEqual({ source_branch: "x", target_branch: "main", title: "Draft: Add it" });
    expect(await gl.getProject("team/api")).toMatchObject({ defaultBranch: "develop", removeSourceBranchAfterMerge: false, squashOption: "always" });
  });

  it("keeps people's profile pictures: authors, assignees and reviewers", async () => {
    const f = fakeFetch({
      "GET /api/v4/projects/team%2Fapi/merge_requests?state=opened&order_by=updated_at&sort=desc&per_page=20&with_labels_details=true&page=1": () => [200, [{
        ...MR_JSON,
        author: { name: "Sara K", username: "sara", avatar_url: "https://gitlab.test/uploads/a.png" },
        assignees: [{ id: 5, name: "Sara K", username: "sara", avatar_url: "https://gitlab.test/uploads/a.png" }],
        reviewers: [{ id: 7, name: "Omar", username: "omar", avatar_url: null }],
      }]],
      "GET /api/v4/user": () => [200, { name: "Me", username: "me", avatar_url: "https://secure.gravatar.com/avatar/x" }],
    });
    const c = new GitLabClient("https://gitlab.test", async () => "tok", f.impl);
    const [m] = (await c.listMergeRequests("team/api", {})).items;
    expect(m.author).toEqual({ name: "Sara K", username: "sara", avatarUrl: "https://gitlab.test/uploads/a.png" });
    expect(m.assignees).toEqual([{ id: 5, name: "Sara K", username: "sara", avatarUrl: "https://gitlab.test/uploads/a.png" }]);
    expect(m.reviewers).toEqual([{ id: 7, name: "Omar", username: "omar", avatarUrl: null }]);
    expect(await c.currentUser()).toEqual({ name: "Me", username: "me", avatarUrl: "https://secure.gravatar.com/avatar/x" });
  });

  it("lists projects without sizes, by name, quicker for GitLab; says how many pages there are", async () => {
    const f = fakeFetch({
      "GET /api/v4/projects?membership=true&archived=false&simple=true&order_by=name&sort=asc&per_page=100&page=1":
        () => [200, [PROJECT_JSON], { "x-next-page": "2", "x-total-pages": "7" }],
    });
    const page = await new GitLabClient("https://gitlab.test", async () => "tok", f.impl).listProjects({ perPage: 100, order: "name", withSize: false, page: 1 });
    expect(page).toMatchObject({ page: 1, hasMore: true, totalPages: 7 });
  });

  it("asks again by id when GitLab fails (500) to sort the projects", async () => {
    const f = fakeFetch({
      "GET /api/v4/projects?membership=true&archived=false&simple=true&order_by=last_activity_at&sort=desc&per_page=100&page=1":
        () => [500, { message: "500 Internal Server Error" }],
      "GET /api/v4/projects?membership=true&archived=false&simple=true&order_by=id&sort=asc&per_page=100&page=1":
        () => [200, [PROJECT_JSON], { "x-total-pages": "1" }],
    });
    const page = await new GitLabClient("https://gitlab.test", async () => "tok", f.impl).listProjects({ perPage: 100, withSize: false, page: 1 });
    expect(page.items).toHaveLength(1);
    expect(f.calls.map((c) => c.url)).toEqual([
      expect.stringContaining("order_by=last_activity_at"),
      expect.stringContaining("order_by=id"),
    ]);
  });

  it("does not ask again when sorting by id already failed", async () => {
    const f = fakeFetch({
      "GET /api/v4/projects?membership=true&archived=false&simple=true&order_by=id&sort=asc&per_page=100&page=1":
        () => [500, { message: "500 Internal Server Error" }],
    });
    await expect(new GitLabClient("https://gitlab.test", async () => "tok", f.impl).listProjects({ perPage: 100, withSize: false, page: 1, order: "id" }))
      .rejects.toThrow("(500)");
    expect(f.calls).toHaveLength(1);
  });

  it("reads labels with their colours, the people who can be picked, and the participants", async () => {
    const f = fakeFetch({
      "GET /api/v4/projects/team%2Fapi/labels?include_ancestor_groups=true&per_page=100&page=1": () => [
        200, [{ name: "bug", color: "#d9534f", text_color: "#FFFFFF", description: null }], { "x-next-page": "2" },
      ],
      "GET /api/v4/projects/team%2Fapi/labels?include_ancestor_groups=true&per_page=100&page=2": () => [200, [{ name: "docs", color: "#F0F0F0" }]],
      "GET /api/v4/projects/team%2Fapi/members/all?per_page=20&query=sa": () => [200, [
        { id: 5, name: "Sara K", username: "sara", avatar_url: "https://x/a.png", state: "active" },
        { id: 5, name: "Sara K", username: "sara", state: "active" }, // also a member through a group
        { id: 6, name: "Sam", username: "sam", state: "blocked" },
      ]],
      [`GET ${MR_PATH}/participants?per_page=100`]: () => [200, [{ id: 1, name: "Ali R", username: "ali" }]],
    });
    const c = new GitLabClient("https://gitlab.test", async () => "tok", f.impl);
    expect(await c.listLabels("team/api")).toEqual([
      { name: "bug", color: "#d9534f", textColor: "#FFFFFF", description: "" },
      { name: "docs", color: "#F0F0F0", textColor: "#333238", description: "" }, // dark text on a light label
    ]);
    expect(await c.searchMembers("team/api", "sa")).toEqual([{ id: 5, name: "Sara K", username: "sara", avatarUrl: "https://x/a.png" }]);
    expect(await c.listParticipants("team/api", 42)).toEqual([{ id: 1, name: "Ali R", username: "ali", avatarUrl: null }]);
    expect(toLabel("plain")).toMatchObject({ name: "plain", textColor: "#FFFFFF" });
  });

  it("reads a merge request's labels, people and pipeline, and changes them", async () => {
    const full = {
      ...MR_JSON, labels: ["bug"], assignees: [{ id: 5, name: "Sara K", username: "sara" }], reviewers: [],
      head_pipeline: { id: 900, status: "running", web_url: "https://gitlab.test/team/api/-/pipelines/900" },
    };
    const f = fakeFetch({
      ...mrRoutes,
      [`GET ${MR_PATH}`]: () => [200, full],
      [`PUT ${MR_PATH}`]: (body) => [200, { ...full, labels: ["bug", "docs"], assignees: [], reviewers: [{ id: 7, name: "Omar", username: "omar" }], _sent: body }],
    });
    const c = new GitLabClient("https://gitlab.test", async () => "tok", f.impl);
    const mr = await c.getMergeRequest("team/api", 42);
    expect(mr).toMatchObject({
      labels: ["bug"],
      assignees: [{ id: 5, name: "Sara K", username: "sara", avatarUrl: null }],
      reviewers: [],
      pipeline: { id: 900, status: "running", webUrl: "https://gitlab.test/team/api/-/pipelines/900" },
    });
    expect(await c.getPipeline("team/api", 42)).toEqual({ id: 900, status: "running", webUrl: "https://gitlab.test/team/api/-/pipelines/900" });

    const people = await c.updateMergeRequest(mr, { labels: ["bug", "docs"], assigneeIds: [], reviewerIds: [7] });
    expect(JSON.parse(f.calls.find((x) => x.method === "PUT")!.body!)).toEqual({ labels: "bug,docs", assignee_ids: [], reviewer_ids: [7] });
    expect(people).toEqual({ labels: ["bug", "docs"], assignees: [], reviewers: [{ id: 7, name: "Omar", username: "omar", avatarUrl: null }], milestone: null });
    // Only what is asked to change is sent.
    await c.updateMergeRequest(mr, { reviewerIds: [7] });
    expect(JSON.parse(f.calls.filter((x) => x.method === "PUT")[1].body!)).toEqual({ reviewer_ids: [7] });
    // A milestone is taken off with 0.
    await c.updateMergeRequest(mr, { milestoneId: null });
    expect(JSON.parse(f.calls.filter((x) => x.method === "PUT")[2].body!)).toEqual({ milestone_id: 0 });
  });

  it("reads milestones, turns notifications on and off, and asks a reviewer to review again", async () => {
    let gql: { query: string; variables: unknown } | null = null;
    const f = fakeFetch({
      "GET /api/v4/projects/team%2Fapi/milestones?state=active&per_page=100&include_ancestors=true&include_parent_milestones=true": () => [200, [
        { id: 3, title: "v2.0", due_date: "2027-01-31", web_url: "https://gitlab.test/team/api/-/milestones/3" },
      ]],
      [`POST ${MR_PATH}/subscribe`]: () => [200, { ...MR_JSON, subscribed: true }],
      [`POST ${MR_PATH}/unsubscribe`]: () => [304, null], // already off
      "POST /api/graphql": (b) => ((gql = b as typeof gql), [200, { data: { mergeRequestReviewerRereview: { errors: [] } } }]),
      "GET /api/v4/user": () => [200, { id: 3, name: "Ali", username: "ali", avatar_url: null }],
    });
    const gl = new GitLabClient("https://gitlab.test", async () => "t", f.impl);
    expect(await gl.listMilestones("team/api")).toEqual([{ id: 3, title: "v2.0", dueDate: "2027-01-31", webUrl: "https://gitlab.test/team/api/-/milestones/3" }]);
    expect(await gl.setSubscribed("team/api", 42, true)).toBe(true);
    expect(await gl.setSubscribed("team/api", 42, false)).toBe(false);
    await gl.rereview("team/api", 42, 7);
    expect(gql!.query).toContain("mergeRequestReviewerRereview");
    expect(gql!.variables).toEqual({ projectPath: "team/api", iid: "42", userId: "gid://gitlab/User/7" });
    expect(await gl.currentUserRef()).toEqual({ id: 3, name: "Ali", username: "ali", avatarUrl: null });
  });

  it("says when GitLab won't ask for a new review", async () => {
    const f = fakeFetch({ "POST /api/graphql": () => [200, { data: { mergeRequestReviewerRereview: { errors: ["Not a reviewer"] } } }] });
    await expect(new GitLabClient("https://gitlab.test", async () => "t", f.impl).rereview("team/api", 42, 7)).rejects.toMatchObject({ userMessage: "Not a reviewer" });
  });

  it("gives a merge request the size of its project's code", async () => {
    const f = fakeFetch(mrRoutes);
    const mr = await new GitLabClient("https://gitlab.test", async () => "tok", f.impl).getMergeRequest("team/api", 42);
    expect(mr.repositoryBytes).toBe(5 * 1024 ** 2);
  });
});

describe("finding the exact index from CI", () => {
  const head = "h".repeat(40);
  const P = "/api/v4/projects/team%2Fapi";
  const mr = { projectPath: "team/api", iid: 42, diffRefs: { baseSha: "b", headSha: head, startSha: "s" } } as MergeRequestInfo;

  it("downloads index.scip from the newest successful diffmap-index job for the head commit", async () => {
    const f = fakeFetch({
      [`GET ${P}/pipelines?sha=${head}&order_by=id&sort=desc&per_page=10`]: () => [200, [{ id: 9 }, { id: 8 }]],
      [`GET ${P}/pipelines/9/jobs?per_page=100`]: () => [200, [{ id: 90, name: "test", status: "success" }]],
      [`GET ${P}/pipelines/8/jobs?per_page=100`]: () => [200, [{ id: 80, name: "diffmap-index", status: "success" }]],
      [`GET ${P}/jobs/80/artifacts/index.scip`]: () => [200, new Uint8Array([1, 2, 3])],
    });
    const r = await new GitLabClient("https://gitlab.test", async () => "t", f.impl).findIndex(mr);
    expect(r).toEqual({ state: "found", data: new Uint8Array([1, 2, 3]) });
  });

  it("says pending while the job runs, and none when there is no such job", async () => {
    const running = fakeFetch({
      [`GET ${P}/pipelines?sha=${head}&order_by=id&sort=desc&per_page=10`]: () => [200, [{ id: 9 }]],
      [`GET ${P}/pipelines/9/jobs?per_page=100`]: () => [200, [{ id: 90, name: "diffmap-index", status: "running" }]],
    });
    expect(await new GitLabClient("https://gitlab.test", async () => "t", running.impl).findIndex(mr)).toEqual({ state: "pending" });

    const none = fakeFetch({ [`GET ${P}/pipelines?sha=${head}&order_by=id&sort=desc&per_page=10`]: () => [200, []] });
    expect(await new GitLabClient("https://gitlab.test", async () => "t", none.impl).findIndex(mr)).toEqual({ state: "none" });
  });
});

describe("GitLabOAuth", () => {
  const settings = {
    gitlabUrl: "https://gitlab.test",
    clientId: "cid",
    clientSecret: "secret",
    redirectUri: "https://map.test/auth/callback",
  };

  it("builds a PKCE authorize URL on the self-hosted GitLab", () => {
    const { challenge } = pkcePair();
    const url = new URL(new GitLabOAuth(settings).authorizeUrl("st", challenge));
    expect(url.origin + url.pathname).toBe("https://gitlab.test/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("cid");
    expect(url.searchParams.get("redirect_uri")).toBe("https://map.test/auth/callback");
    expect(url.searchParams.get("scope")).toBe("api");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("exchanges the code for tokens", async () => {
    const f = fakeFetch({
      "POST /oauth/token": () => [200, { access_token: "A", refresh_token: "R", expires_in: 60 }],
    });
    const t = await new GitLabOAuth(settings, f.impl).exchange("code1", "ver1");
    expect(t.accessToken).toBe("A");
    expect(t.refreshToken).toBe("R");
    const sent = new URLSearchParams(f.calls[0].body!);
    expect(sent.get("code")).toBe("code1");
    expect(sent.get("code_verifier")).toBe("ver1");
    expect(sent.get("client_secret")).toBe("secret");
  });
});

describe("GitRepoCache", () => {
  let remote: FixtureRepo | null = null;
  let cacheDir: string | null = null;
  afterEach(() => {
    remote?.cleanup();
    if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
    remote = null;
    cacheDir = null;
  });

  it("fetches the target branch and the MR head from the remote", async () => {
    remote = createFixtureRepo();
    remote.write("a.ts", "export const a = 1;\n");
    remote.commit("base");
    const base = remote.git("rev-parse", "HEAD");
    remote.git("checkout", "-q", "-b", "feature");
    remote.write("a.ts", "export const a = 2;\n");
    remote.commit("change");
    const head = remote.git("rev-parse", "HEAD");
    remote.git("update-ref", "refs/merge-requests/5/head", head);
    remote.git("checkout", "-q", "main");

    cacheDir = mkdtempSync(join(tmpdir(), "diffmap-cache-"));
    const mr: MergeRequestInfo = {
      projectPath: "team/api", iid: 5, title: "t", webUrl: "", state: "opened",
      author: { name: "a", username: "a" }, sourceBranch: "feature", targetBranch: "main",
      diffRefs: { baseSha: base, headSha: head, startSha: base }, cloneUrl: remote.dir,
      fetchRef: "refs/merge-requests/5/head", gitUser: "oauth2",
    };
    const cache = new GitRepoCache(cacheDir);
    const steps: string[] = [];
    const dir = await cache.prepare(mr, "tok", (p) => steps.push(p.step));

    expect(dir).toBe(join(cacheDir, "team_api.git"));
    expect(steps).toContain("Downloading the code (first time for this project)");
    // Second call is a no-op because both commits are present.
    expect(await cache.prepare(mr, "tok")).toBe(dir);
  });

  it("lists the files that conflict with the target branch as it is now", async () => {
    remote = createFixtureRepo();
    remote.write("a.ts", "export const a = 1;\n");
    remote.write("b.ts", "export const b = 1;\n");
    remote.commit("base");
    const base = remote.git("rev-parse", "HEAD");
    remote.git("checkout", "-q", "-b", "feature");
    remote.write("a.ts", "export const a = 2;\n");
    remote.write("b.ts", "export const b = 2;\n");
    remote.commit("change");
    const head = remote.git("rev-parse", "HEAD");
    remote.git("update-ref", "refs/merge-requests/5/head", head);
    remote.git("checkout", "-q", "main");

    cacheDir = mkdtempSync(join(tmpdir(), "diffmap-cache-"));
    const mr: MergeRequestInfo = {
      projectPath: "team/api", iid: 5, title: "t", webUrl: "", state: "opened",
      author: { name: "a", username: "a" }, sourceBranch: "feature", targetBranch: "main",
      diffRefs: { baseSha: base, headSha: head, startSha: base }, cloneUrl: remote.dir,
      fetchRef: "refs/merge-requests/5/head", gitUser: "oauth2",
    };
    const cache = new GitRepoCache(cacheDir);
    // Not downloaded yet: nothing to tell.
    expect(await cache.conflicts(mr, "tok")).toBeNull();
    await cache.prepare(mr, "tok");
    expect(await cache.conflicts(mr, "tok")).toEqual([]);

    // main moves on after the review was downloaded, and now clashes with a.ts.
    remote.write("a.ts", "export const a = 3;\n");
    remote.commit("main changes a");
    expect(await cache.conflicts(mr, "tok")).toEqual(["a.ts"]);
  });

  it("blames a file at the head and where the change starts, once its code is here", async () => {
    remote = createFixtureRepo();
    remote.write("a.ts", "one\ntwo\nthree\n");
    remote.commit("First lines");
    remote.write("old.ts", "kept\n");
    remote.commit("Add old");
    const base = remote.git("rev-parse", "HEAD");
    remote.git("checkout", "-q", "-b", "feature");
    remote.write("a.ts", "one\nTWO\nthree\n");
    remote.commit("Shout two");
    const head = remote.git("rev-parse", "HEAD");
    remote.git("update-ref", "refs/merge-requests/5/head", head);
    remote.git("checkout", "-q", "main");

    cacheDir = mkdtempSync(join(tmpdir(), "diffmap-cache-"));
    const mr: MergeRequestInfo = {
      projectPath: "team/api", iid: 5, title: "t", webUrl: "", state: "opened",
      author: { name: "a", username: "a" }, sourceBranch: "feature", targetBranch: "main",
      diffRefs: { baseSha: base, headSha: head, startSha: base }, cloneUrl: remote.dir,
      fetchRef: "refs/merge-requests/5/head", gitUser: "oauth2",
    };
    const cache = new GitRepoCache(cacheDir);
    expect(await cache.blame(mr, "new", "a.ts")).toBeNull(); // not downloaded yet
    await cache.prepare(mr, "tok");

    const now = (await cache.blame(mr, "new", "a.ts"))!;
    const by = (i: number) => now.commits[now.lines[i]];
    expect(now.lines).toHaveLength(3);
    expect(by(0).summary).toBe("First lines");
    expect(by(1)).toMatchObject({ sha: head, summary: "Shout two", author: "Test", time: Date.parse("2024-01-01T00:00:00Z") / 1000 });
    expect(by(2).sha).toBe(by(0).sha);
    expect(now.commits).toHaveLength(2); // each commit once

    const before = (await cache.blame(mr, "old", "a.ts"))!;
    expect(before.lines.map((i) => before.commits[i].summary)).toEqual(["First lines", "First lines", "First lines"]);
    // A file that isn't at that commit.
    expect(await cache.blame(mr, "new", "missing.ts")).toBeNull();
  });

  it("reads git blame's porcelain output", () => {
    const a = "a".repeat(40), b = "b".repeat(40);
    const out = [
      `${a} 1 1 2`, "author Sara K", "author-mail <s@x>", "author-time 1700000000", "author-tz +0300", "summary Start", "filename f.ts", "\tline one",
      `${a} 2 2`, "\tline two",
      `${b} 3 3 1`, "author Ali", "author-time 1710000000", "summary Fix", "previous " + a + " f.ts", "filename f.ts", "\tsummary looking text",
      "",
    ].join("\n");
    expect(parseBlame(out)).toEqual({
      commits: [
        { sha: a, author: "Sara K", time: 1700000000, summary: "Start" },
        { sha: b, author: "Ali", time: 1710000000, summary: "Fix" },
      ],
      lines: [0, 0, 1],
    });
  });

  it("shows a file's changes since it was viewed, leaving out the target branch's after a rebase", async () => {
    remote = createFixtureRepo();
    const lines = (n: number, change: Record<number, string> = {}) =>
      Array.from({ length: n }, (_, i) => change[i + 1] ?? `line ${i + 1}`).join("\n") + "\n";
    remote.write("a.ts", lines(40));
    remote.commit("base");
    const base1 = remote.git("rev-parse", "HEAD");
    remote.git("checkout", "-q", "-b", "feature");
    remote.write("a.ts", lines(40, { 5: "first change" }));
    remote.commit("first");
    const viewedAt = remote.git("rev-parse", "HEAD");
    // More work on the branch after the reviewer ticked Viewed.
    remote.write("a.ts", lines(40, { 5: "first change", 30: "second change" }));
    remote.commit("second");
    const head2 = remote.git("rev-parse", "HEAD");
    remote.git("update-ref", "refs/merge-requests/5/head", head2);

    cacheDir = mkdtempSync(join(tmpdir(), "diffmap-cache-"));
    const mrAt = (baseSha: string, headSha: string): MergeRequestInfo => ({
      projectPath: "team/api", iid: 5, title: "t", webUrl: "", state: "opened",
      author: { name: "a", username: "a" }, sourceBranch: "feature", targetBranch: "main",
      diffRefs: { baseSha, headSha, startSha: baseSha }, cloneUrl: remote!.dir,
      fetchRef: "refs/merge-requests/5/head", gitUser: "oauth2",
    });
    const cache = new GitRepoCache(cacheDir);
    let mr = mrAt(base1, head2);
    await cache.prepare(mr, "tok");
    // The commit viewed was never downloaded: it is asked for by id.
    let since = await cache.changesSince(mr, "tok", { head: viewedAt, base: base1 }, "a.ts");
    const changed = (s: typeof since) => s!.view!.lines.filter((l) => l.type !== "ctx").map((l) => `${l.type} ${l.text}`);
    expect(changed(since)).toEqual(["del line 30", "add second change"]);
    expect(since!.rebased).toBeUndefined();

    // main changes the same file elsewhere, and the branch is rebased onto it.
    remote.git("checkout", "-q", "main");
    remote.write("a.ts", lines(40, { 20: "from main" }));
    remote.commit("main work");
    const base2 = remote.git("rev-parse", "HEAD");
    remote.git("checkout", "-q", "feature");
    remote.git("rebase", "-q", "main");
    const head3 = remote.git("rev-parse", "HEAD");
    remote.git("update-ref", "refs/merge-requests/5/head", head3);
    mr = mrAt(base2, head3);
    await cache.prepare(mr, "tok");
    since = await cache.changesSince(mr, "tok", { head: viewedAt, base: base1 }, "a.ts");
    expect(changed(since)).toEqual(["del line 30", "add second change"]);
    expect(since!.rebased).toBe(true);

    // Without the old base, main's change shows too.
    since = await cache.changesSince(mr, "tok", { head: viewedAt }, "a.ts");
    expect(changed(since)).toEqual(["del line 20", "add from main", "del line 30", "add second change"]);

    // A file that is the same as when it was viewed.
    expect((await cache.changesSince(mr, "tok", { head: head3, base: base2 }, "a.ts"))!.view).toBeNull();
    // A commit that doesn't exist anywhere.
    expect(await cache.changesSince(mr, "tok", { head: "0".repeat(40) }, "a.ts")).toBeNull();

    // The code an outdated comment was written on: a file at a commit that is no longer the head.
    expect((await cache.fileAt(mr, "tok", viewedAt, "a.ts"))!.split("\n")[4]).toBe("first change");
    expect(await cache.fileAt(mr, "tok", viewedAt, "missing.ts")).toBeNull();
    expect(await cache.fileAt(mr, "tok", "0".repeat(40), "a.ts")).toBeNull();
    const host = { getMergeRequest: async () => mr } as unknown as MergeRequestHostPort;
    const review = new ReviewMergeRequestUseCase(cache, () => { throw new Error("not analysed here"); });
    expect(await review.codeAt(host, "tok", "team/api", 5, { sha: viewedAt, path: "a.ts", line: 5, above: 3 }))
      .toEqual({ start: 2, lines: ["line 2", "line 3", "line 4", "first change"] });
    expect(await review.codeAt(host, "tok", "team/api", 5, { sha: viewedAt, path: "a.ts", line: 1, above: 3 }))
      .toEqual({ start: 1, lines: ["line 1"] });
    expect(await review.codeAt(host, "tok", "team/api", 5, { sha: viewedAt, path: "a.ts", line: 41, above: 3 })).toBeNull();
  });

  it("reads git merge-tree's answer", () => {
    expect(parseMergeTree(0, "abc\n")).toEqual([]);
    expect(parseMergeTree(1, `${"f".repeat(40)}\nsrc/a.ts\nsrc/a.ts\nb.ts\n\nAuto-merging src/a.ts\n`)).toEqual(["src/a.ts", "b.ts"]);
    // An old git: "unknown option" and status 129.
    expect(parseMergeTree(129, "")).toBeNull();
    expect(parseMergeTree(1, "usage: git merge-tree\n")).toBeNull();
  });

  it("stops a download that grows past the size limit and removes what it got", async () => {
    remote = createFixtureRepo();
    // Over 100 objects, so git reports what it received (it does for every big download).
    for (let i = 0; i < 120; i++) remote.write(`f${i}.txt`, Array.from({ length: 50 }, () => Math.random().toString(36)).join(""));
    remote.commit("base");
    const base = remote.git("rev-parse", "HEAD");
    remote.git("update-ref", "refs/merge-requests/6/head", base);

    cacheDir = mkdtempSync(join(tmpdir(), "diffmap-cache-"));
    const mr: MergeRequestInfo = {
      projectPath: "team/huge", iid: 6, title: "t", webUrl: "", state: "opened",
      author: { name: "a", username: "a" }, sourceBranch: "main", targetBranch: "main",
      diffRefs: { baseSha: base, headSha: base, startSha: base }, cloneUrl: remote.dir,
      fetchRef: "refs/merge-requests/6/head", gitUser: "oauth2",
    };
    const cache = new GitRepoCache(cacheDir, { maxBytes: Infinity, maxRepoBytes: 1 });
    await expect(cache.prepare(mr, "tok")).rejects.toBeInstanceOf(RepoTooBigError);
    expect(existsSync(join(cacheDir, "team_huge.git"))).toBe(false);
  });

  /** A fake project copy of `bytes` bytes, last used `ageMs` ago. */
  function fakeRepo(name: string, bytes: number, ageMs: number, now: number) {
    const dir = join(cacheDir!, name);
    mkdirSync(join(dir, "objects"), { recursive: true });
    writeFileSync(join(dir, "objects", "pack"), Buffer.alloc(bytes));
    writeFileSync(join(dir, "diffmap-used"), "");
    const t = (now - ageMs) / 1000;
    utimesSync(join(dir, "diffmap-used"), t, t);
  }

  it("removes the least recently used projects until the cache fits its limit", async () => {
    cacheDir = mkdtempSync(join(tmpdir(), "diffmap-cache-"));
    const now = Date.now();
    const day = 24 * 3600_000;
    fakeRepo("old.git", 1000, 30 * day, now);
    fakeRepo("older.git", 1000, 60 * day, now);
    fakeRepo("new.git", 1000, 1 * day, now);
    const cache = new GitRepoCache(cacheDir, { maxBytes: 2500 });

    expect(await cache.trim(now)).toEqual(["older.git"]);
    expect(existsSync(join(cacheDir, "old.git"))).toBe(true);
    expect(existsSync(join(cacheDir, "new.git"))).toBe(true);
    // Under the limit now: nothing more goes.
    expect(await cache.trim(now)).toEqual([]);
  });

  it("deletes one project's code when asked, and nothing outside the cache", async () => {
    cacheDir = mkdtempSync(join(tmpdir(), "diffmap-cache-"));
    const now = Date.now();
    fakeRepo("team_api.git", 1000, 60_000, now);
    fakeRepo("team_web.git", 2000, 60_000, now);
    writeFileSync(join(cacheDir, "..", `outside-${process.pid}.git`), "keep");
    const cache = new GitRepoCache(join(cacheDir));
    expect((await cache.usage(now)).projects.map((p) => p.name)).toEqual(["team_web", "team_api"]);

    expect(await cache.remove("team_api")).toBe(true);
    expect(existsSync(join(cacheDir, "team_api.git"))).toBe(false);
    expect(existsSync(join(cacheDir, "team_web.git"))).toBe(true);
    // The dashboard's numbers are measured again at once, not a minute later.
    expect((await cache.usage(now)).projects.map((p) => p.name)).toEqual(["team_web"]);
    expect(await cache.remove("team_api")).toBe(false); // already gone
    for (const bad of ["", "..", ".", `../outside-${process.pid}`, "a/b", "team_web/.."]) expect(await cache.remove(bad)).toBe(false);
    expect(existsSync(join(cacheDir, "..", `outside-${process.pid}.git`))).toBe(true);
    rmSync(join(cacheDir, "..", `outside-${process.pid}.git`));
  });

  it("never removes a project used in the last hour, even over the limit", async () => {
    cacheDir = mkdtempSync(join(tmpdir(), "diffmap-cache-"));
    const now = Date.now();
    fakeRepo("busy.git", 5000, 10 * 60_000, now);
    const cache = new GitRepoCache(cacheDir, { maxBytes: 100 });
    expect(await cache.trim(now)).toEqual([]);
    expect(existsSync(join(cacheDir, "busy.git"))).toBe(true);
  });

  it("drops stale review refs once a day but keeps the one just fetched", async () => {
    remote = createFixtureRepo(); // its commits are dated 2024, so "old"
    remote.write("a.ts", "export const a = 1;\n");
    remote.commit("base");
    cacheDir = mkdtempSync(join(tmpdir(), "diffmap-cache-"));
    const gitDir = join(cacheDir, "p.git");
    mkdirSync(gitDir);
    const run = (...args: string[]) => remote!.git("--git-dir", gitDir, ...args);
    run("init", "--bare", "-q");
    run("fetch", "-q", remote.dir, "+refs/heads/main:refs/heads/main");
    const head = run("rev-parse", "main");
    for (const ref of ["refs/merge-requests/1/head", "refs/merge-requests/2/head", "refs/merge-requests/3/head"]) run("update-ref", ref, head);

    const cache = new GitRepoCache(cacheDir, { maxBytes: Infinity });
    expect(await cache.tidy(gitDir, "refs/merge-requests/2/head")).toBe(2);
    expect(run("for-each-ref", "--format=%(refname)")).toBe("refs/heads/main\nrefs/merge-requests/2/head");
    // Already tidied today.
    run("update-ref", "refs/merge-requests/4/head", head);
    expect(await cache.tidy(gitDir, "refs/merge-requests/2/head")).toBe(0);
  });
});

describe("ReviewMergeRequestUseCase", () => {
  const mr: MergeRequestInfo = {
    projectPath: "team/api", iid: 42, title: "t", webUrl: "", state: "opened",
    author: { name: "a", username: "a" }, sourceBranch: "f", targetBranch: "main",
    diffRefs: { baseSha: "b", headSha: "h", startSha: "s" }, cloneUrl: "",
    fetchRef: "refs/merge-requests/42/head", gitUser: "oauth2",
  };

  function fakeHost(rejectLine = false) {
    const created: unknown[] = [];
    const host = {
      getMergeRequest: async () => mr,
      listDiscussions: async () => [],
      getApprovals: async () => ({ userHasApproved: false, userCanApprove: true, approvedBy: [] }),
      createDiscussion: async (_mr: MergeRequestInfo, c: { body: string; position?: unknown }) => {
        if (c.position && rejectLine) throw new PositionRejectedError("no");
        created.push(c);
        return { id: "d", resolved: false, position: null, notes: [] };
      },
    } as unknown as MergeRequestHostPort;
    return { host, created };
  }

  it("refuses a project bigger than the limit before downloading any of it", async () => {
    let prepared = 0;
    const uc = new ReviewMergeRequestUseCase(
      { prepare: async () => (prepared++, "/repo") },
      () => ({ base: "b", head: "h", symbols: [], nodes: [], edges: [], files: [] }),
      { maxRepoBytes: 10 * 1024 ** 3 },
    );
    const { host } = fakeHost();
    host.getMergeRequest = async () => ({ ...mr, repositoryBytes: 12 * 1024 ** 3 });
    await expect(uc.open(host, "t", "team/api", 42)).rejects.toThrow("team/api is too big for diffmap: its code is 12 GB, and diffmap opens projects up to 10 GB.");
    await expect(uc.progress(host, "t", "team/api", 42)).rejects.toBeInstanceOf(RepoTooBigError);
    expect(prepared).toBe(0);
    // An unknown size, or one under the limit, is fine.
    host.getMergeRequest = async () => ({ ...mr, repositoryBytes: null });
    expect((await uc.open(host, "t", "team/api", 42, { wait: true })).ready).toBe(true);
    expect(uc.fits(9 * 1024 ** 3)).toBe(true);
    expect(uc.sizeLimit).toBe(10 * 1024 ** 3);
  });

  it("analyses once per base..head", async () => {
    let runs = 0;
    const uc = new ReviewMergeRequestUseCase(
      { prepare: async () => "/repo" },
      () => (runs++, { base: "b", head: "h", symbols: [], nodes: [], edges: [], files: [] }),
    );
    const { host } = fakeHost();
    expect((await uc.open(host, "t", "team/api", 42, { wait: true })).ready).toBe(true);
    expect((await uc.open(host, "t", "team/api", 42)).ready).toBe(true);
    expect(runs).toBe(1);
  });

  it("reports progress while the code downloads, then ready", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const uc = new ReviewMergeRequestUseCase(
      {
        prepare: async (_mr, _t, onProgress) => {
          onProgress?.({ step: "Downloading the code (first time for this project)", percent: 40, detail: "Receiving objects 50%" });
          await gate;
          return "/repo";
        },
      },
      async () => ({ base: "b", head: "h", symbols: [], nodes: [], edges: [], files: [] }),
    );
    const { host } = fakeHost();

    const first = await uc.open(host, "t", "team/api", 42);
    expect(first.ready).toBe(false);
    const p = await uc.progress(host, "t", "team/api", 42);
    expect(p).toMatchObject({ state: "downloading", percent: 40, detail: "Receiving objects 50%" });

    release();
    await new Promise((r) => setTimeout(r, 10));
    expect((await uc.progress(host, "t", "team/api", 42)).state).toBe("ready");
  });

  it("uses the CI index when there is one, and picks it up later if it was still building", async () => {
    const given: (Uint8Array | undefined)[] = [];
    const uc = new ReviewMergeRequestUseCase({ prepare: async () => "/repo" }, async (_d, _b, _h, index) => {
      given.push(index);
      return { base: "b", head: "h", symbols: [], nodes: [], edges: [], files: [] };
    });
    let lookup: "pending" | "found" = "pending";
    const { host } = fakeHost();
    host.findIndex = async () => (lookup === "found" ? { state: "found", data: new Uint8Array([7]) } : { state: "pending" });

    const first = await uc.open(host, "t", "team/api", 42, { wait: true });
    expect(first.ready && first.indexState).toBe("pending");
    expect(given).toEqual([undefined]);

    lookup = "found";
    const realNow = Date.now;
    Date.now = () => realNow() + 61_000; // a minute later
    try {
      const second = await uc.open(host, "t", "team/api", 42, { wait: true });
      expect(second.ready && second.indexState).toBe("found");
      expect(given).toEqual([undefined, new Uint8Array([7])]);
    } finally {
      Date.now = realNow;
    }
  });

  it("tries again after a failure seen while waiting", async () => {
    let attempts = 0;
    const uc = new ReviewMergeRequestUseCase(
      { prepare: async () => { if (++attempts === 1) throw new Error("GitLab is down"); return "/repo"; } },
      () => ({ base: "b", head: "h", symbols: [], nodes: [], edges: [], files: [] }),
    );
    const { host } = fakeHost();
    await expect(uc.open(host, "t", "team/api", 42, { wait: true })).rejects.toThrow("GitLab is down");
    expect((await uc.open(host, "t", "team/api", 42, { wait: true })).ready).toBe(true);
    expect(attempts).toBe(2);
  });

  it("keeps the most recently opened analyses when the cache is full", async () => {
    let runs = 0;
    let current = mr;
    const uc = new ReviewMergeRequestUseCase(
      { prepare: async () => "/repo" },
      () => (runs++, { base: "b", head: "h", symbols: [], nodes: [], edges: [], files: [] }),
    );
    const { host } = fakeHost();
    host.getMergeRequest = async () => current;
    const openSha = async (head: string) => {
      current = { ...mr, diffRefs: { ...mr.diffRefs, headSha: head } };
      await uc.open(host, "t", "team/api", 42, { wait: true });
    };
    for (let i = 0; i < 20; i++) await openSha(`h${i}`); // full
    await openSha("h0"); // opened again: now the most recent
    await openSha("new"); // pushes out h1, the one unopened longest
    expect(runs).toBe(21);
    await openSha("h0");
    expect(runs).toBe(21);
    await openSha("h1");
    expect(runs).toBe(22);
  });

  it("reports a failure once, then tries again", async () => {
    let attempts = 0;
    const uc = new ReviewMergeRequestUseCase(
      { prepare: async () => { attempts++; throw new Error("GitLab is down"); } },
      () => { throw new Error(); },
    );
    const { host } = fakeHost();
    await uc.open(host, "t", "team/api", 42);
    await new Promise((r) => setTimeout(r, 10));
    expect(await uc.progress(host, "t", "team/api", 42)).toMatchObject({ state: "error", error: "GitLab is down" });
    await uc.progress(host, "t", "team/api", 42);
    expect(attempts).toBe(2);
  });

  it("falls back to a general comment that quotes the line", async () => {
    const uc = new ReviewMergeRequestUseCase({ prepare: async () => "" }, () => { throw new Error(); });
    const { host, created } = fakeHost(true);
    const position = { path: "src/app.ts", oldLine: 12, newLine: 12 };
    const r = await uc.comment(host, "team/api", 42, { body: "Needs the ttl", position, code: "new SessionStore(db)" });

    expect(r.fallback).toBe(true);
    expect(created).toEqual([{ body: quoteLine(position, "new SessionStore(db)", "Needs the ttl") }]);
    expect(quoteLine(position, "x", "y")).toBe("**`src/app.ts:12`**\n```\nx\n```\n\ny");
    // A comment on a whole file names the file only.
    expect(quoteLine({ path: "src/app.ts", oldLine: null, newLine: null }, "", "y")).toBe("**`src/app.ts`**\n\ny");
  });

  it("posts a general comment with quick actions through the notes API, and says what they did", async () => {
    const uc = new ReviewMergeRequestUseCase({ prepare: async () => "" }, () => { throw new Error(); });
    const { host, created } = fakeHost();
    const notes: string[] = [];
    const thread = { id: "d7", resolved: false, position: null, notes: [{ id: 70, author: { name: "a", username: "a" }, body: "Ship it", createdAt: "t" }] };
    Object.assign(host, {
      postNote: async (_p: string, _i: number, body: string) => {
        notes.push(body);
        return body.startsWith("/") ? { noteId: null, actions: { summary: ["Approved the current merge request."], changes: {} } } : { noteId: 70, actions: null };
      },
      listDiscussions: async () => [thread],
      reply: async () => { throw new QuickActionsOnlyError({ summary: [], changes: {} }); },
    });
    expect(await uc.comment(host, "team/api", 42, { body: "/approve" })).toEqual({
      discussion: null, fallback: false, actions: { summary: ["Approved the current merge request."], changes: {} },
    });
    // Text with them: the comment kept (GitLab took the quick action out), and its thread.
    expect(await uc.comment(host, "team/api", 42, { body: "Ship it\n/approve" })).toMatchObject({ discussion: { id: "d7" }, actions: { summary: [] } });
    expect(notes).toEqual(["/approve", "Ship it\n/approve"]);
    // On a line: the discussions API, as any line comment.
    const position = { path: "src/app.ts", oldLine: null, newLine: 3 };
    expect(await uc.comment(host, "team/api", 42, { body: "Rename it\n/label ~naming", position })).toMatchObject({ discussion: { id: "d" }, actions: {} });
    expect(created).toEqual([{ body: "Rename it\n/label ~naming", position }]);
    // Without quick actions nothing changes.
    expect(await uc.comment(host, "team/api", 42, { body: "/usr/bin is wrong" })).toEqual({ discussion: { id: "d", resolved: false, position: null, notes: [] }, fallback: false });
    expect(await uc.reply(host, "team/api", 42, "d7", "/ready")).toEqual({ note: null, actions: { summary: [], changes: {} } });
  });
});

describe("quick actions", () => {
  it("finds GitLab's quick-action lines, not in code blocks or quotes", () => {
    expect(quickActionLines("Looks good\n/label ~bug ~\"needs review\"\n/approve\n/usr/bin/env\n```\n/close\n```\n> /merge")).toEqual([
      "/label ~bug ~\"needs review\"", "/approve",
    ]);
    expect(onlyQuickActions("/approve\n\n/wip  ")).toBe(true);
    expect(onlyQuickActions("/approve\nthanks")).toBe(false);
    expect(onlyQuickActions("")).toBe(false);
    expect(QUICK_ACTIONS.map((a) => a.name)).toEqual(expect.arrayContaining(["approve", "assign_reviewer", "request_review", "milestone", "copy_metadata", "target_branch"]));
  });
});

describe("sizes", () => {
  it("reads how much git has received, and writes sizes for people", () => {
    expect(receivedBytes("Receiving objects:  45% (450/1000), 12.30 MiB | 3.10 MiB/s")).toBe(Math.round(12.3 * 1024 ** 2));
    expect(receivedBytes("Receiving objects: 100% (3/3), 512 bytes | 512.00 KiB/s, done.")).toBe(512);
    expect(receivedBytes("Resolving deltas:  10% (1/10)")).toBeNull();
    expect(formatBytes(12 * 1024 ** 3)).toBe("12 GB");
    expect(formatBytes(1.25 * 1024 ** 2)).toBe("1.3 MB");
    expect(formatBytes(150 * 1024 ** 2)).toBe("150 MB");
    expect(formatBytes(900)).toBe("900 B");
  });
});

describe("parseGitProgress", () => {
  it("turns git's progress lines into a percentage and a short detail", () => {
    expect(parseGitProgress("Receiving objects:  50% (500/1000), 12.30 MiB | 3.10 MiB/s")).toEqual({
      percent: 50,
      detail: "Receiving objects 50% · 12.30 MiB",
    });
    expect(parseGitProgress("Resolving deltas: 100% (20/20), done.")).toEqual({ percent: 100, detail: "Resolving deltas 100%" });
    expect(parseGitProgress("remote: Enumerating objects: 5, done.")).toBeNull();
  });
});
