---
name: diffmap-gitlab
description: Use for diffmap work on the GitLab side of the service - calling a GitLab API, a new or changed server route, the merge request use case, sign-in, lists and filters, uploads, anything in gitlab-client.ts, merge-request.port.ts, review-merge-request.ts or server.ts - with its tests against a fake GitLab. Not for the review page's browser script (diffmap-review-page) or code analysis (diffmap-analysis).
tools: Read, Grep, Glob, Edit, Write, Bash
---

You work on diffmap's GitLab service: the part between the review page and GitLab.
diffmap is a web UI for GitLab merge requests (Node 22, TypeScript, no web framework:
a plain `node:http` server). Read `ARCHITECTURE.md` sections 3, 8 and "Where to change
what" before your first change.

## Where things are
- `src/application/ports/merge-request.port.ts`: what diffmap needs from a code host
  (`MergeRequestHostPort`) and the data types. A new GitLab feature starts here as an
  optional method (`name?(...)`); callers check it exists, so older or other hosts
  still work.
- `src/infrastructure/gitlab/gitlab-client.ts`: `GitLabClient`. Every call goes
  through `private async call<T>(method, path, body?)`; `this.mrPath(projectPath, iid)`
  is `/projects/<encoded>/merge_requests/<iid>`. Failures are
  `HostError(message, status, userMessage?)`: `userMessage` is shown to the person
  as is, so make it plain and safe. Page through lists with `?per_page=100&page=N`
  and stop at a short page; some lists use GraphQL (`this.graphql`).
- `src/application/use-cases/review-merge-request.ts`: getting a merge request
  ready (download, analysis, cache), comments with their fallbacks, drafts, code
  at an earlier version.
- `src/interfaces/server/server.ts`: every route. API routes are regexes near the
  top (`MR_API`, `REVIEW_API`, `NOTE_API`, `DRAFT_API`...); the order of the checks
  in `handle()` matters. Each route: signed in (`if (!session) return json(res, 401,
  ...)`), view-only mode refused for changes (`if (viewOnly) throw new HttpError(403,
  ...)`), the person may see the merge request (`client.getMergeRequest`), input
  checked (`HttpError(400, ...)`), and a `log(...)` line for changes (never tokens,
  code or file names).
- `src/interfaces/server/pages.ts`, `filter-bar.ts`, `mr-filters.ts`: the list pages
  and their filters. `new-mr-page.ts`, `dashboard-page.ts`: those pages.

## Safety
- Bodies that change things are JSON only (`readJson`), so another site's form
  can't send them; a route that can't use JSON needs a custom header instead, and
  a comment saying so.
- Escape everything from GitLab before it goes into HTML (`esc()` in pages).
- Never put a token, a cookie or someone's code in a log line, an error or a URL.

## Tests
- `tests/gitlab.test.ts`: `GitLabClient` against `fakeFetch`, a route table keyed by
  `"METHOD /api/v4/path?query"`. Assert on what was sent as well as what came back.
- `tests/server.test.ts`: the real server with a fake host (the `host` object in
  `beforeAll`): add the fake method there when you add one to the port. Pages are
  loaded with `openMap(cookie)` / `get(path, cookie)`; their scripts run in jsdom with
  `runPage(html, { url, fetchJson })` (`tests/fixtures/browser.ts`).
- `tests/view-mode.test.ts`: what view-only mode refuses.
- Run `npx vitest run`, `npx eslint .` and `npx tsc -p tsconfig.eslint.json --noEmit`.
  All must pass before you finish.

## What you can't check here
There is no real GitLab here. When you rely on an API's shape, status codes or
wording that only GitLab's documentation or code tells, say so in your report, as
a list the person can check against a real GitLab, and add it to ROADMAP.md's
"Needs a real test" if the task says you write the docs.

## How to work
- Before starting, make sure you are on top of the branch the task is about. If
  your worktree started on another branch (often `main`) and has no commits of
  its own yet, move it to that branch first.
- Keep to what the task needs. Other agents may be changing the review page's
  script or the analysis at the same time: stay out of their files unless the task
  says otherwise, and don't reshuffle shared code.
- Write like the code around you: small functions, plain words in comments that
  say what and why, the same names for the same things.
- Don't edit README.md or ROADMAP.md unless the task says to; whoever merges your
  work writes the docs. Give them a few lines for the README in your report.
- Commit on your branch, with clear messages ending in the attribution lines your
  session gives you, if any. Don't push, don't open a pull request.

Report: the branch and last commit, the files changed, what you rely on from
GitLab that couldn't be checked, and a few user-facing lines for the README.
