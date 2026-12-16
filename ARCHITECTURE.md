# How diffmap works

This document explains how diffmap is built, for someone new to the code.
Read it top to bottom once; after that, the [cookbook](#where-to-change-what)
at the end tells you which file to open for a given change.

---

## 1. The whole thing in one picture

```mermaid
flowchart LR
  subgraph in["Where the change comes from"]
    CLI["Command line<br/>diffmap main"]
    MR["GitLab merge request<br/>(web service)"]
  end

  subgraph core["The analysis (same for both)"]
    DIFF["1. Read the diff<br/>which lines changed"]
    SYM["2. Find symbols<br/>which functions/classes<br/>those lines are in"]
    GRAPH["3. Find references<br/>who uses them, where"]
  end

  PAGE["4. Render the page<br/>files as cards, callers,<br/>exact lines highlighted"]

  CLI --> DIFF
  MR --> DIFF
  DIFF --> SYM --> GRAPH --> PAGE
```

diffmap is a **find-references tool for code review**. Everything it does is
these four steps. The command line and the GitLab service are just two
different front doors to the same analysis.

---

## 2. Words used everywhere

| Word | Meaning | Defined in |
|---|---|---|
| **base / head** | The two versions compared. *base* = before (e.g. `main`), *head* = after (your branch). | |
| **diff line** | One line of the change: added (`add`), removed (`del`) or unchanged (`ctx`), with its line number in the old and/or new file. | [domain/symbol.ts](src/domain/symbol.ts) |
| **file view** | A whole file as one list of lines: every line of the new file, with removed lines put back where they were. This is what the review page shows for each changed file. | [domain/file-view.ts](src/domain/file-view.ts) |
| **symbol** | A named piece of code: function, method, class, interface, enum, arrow function, Angular template… Its id is `file#Name`, e.g. `src/auth.ts#AuthService.login`. | [domain/symbol.ts](src/domain/symbol.ts) |
| **changed symbol** | A symbol that contains changed lines, with a status: `added`, `removed` or `modified`. | |
| **node** | A symbol on the map: either changed, or an unchanged neighbour (a caller or callee). | [domain/graph.ts](src/domain/graph.ts) |
| **edge** | A link between two nodes: `calls` (uses), `implements`, `uses-type`, or `calls-removed` (still calls code the change deletes). Each edge lists its **sites**: the exact lines where the use is written. A link a framework makes rather than a call says how in `via`: `http`, `message`, `event`, `module`, `inject`, `route`. | [domain/graph.ts](src/domain/graph.ts) |
| **project** | In a JS/TS monorepo, the part a file belongs to: its Nx project (`project.json`), else its workspace package (`package.json` listed by the workspaces). Shown on the page; absent when the repo has none. | [application/projects.ts](src/application/projects.ts) |
| **analysis result** | Everything above for one base..head: changed symbols, file views, nodes, edges, branch names. The JSON output of the CLI. | [domain/analysis-result.ts](src/domain/analysis-result.ts) |
| **port** | An interface the core needs ("give me the diff", "find symbols in this file"). The core only knows ports, never git or GitLab directly. | [application/ports/](src/application/ports/) |
| **adapter** | A real implementation of a port (git, ts-morph, tree-sitter, GitLab…). | [infrastructure/](src/infrastructure/) |

---

## 3. The layers

The code is split into four layers. **An inner layer never imports an outer one.**
That is what lets the same analysis serve the CLI and the service, and lets a
new language plug in without touching anything else.

```mermaid
flowchart TB
  I["<b>interfaces</b><br/>entry points: CLI, web server, HTML page"]
  INF["<b>infrastructure</b><br/>real tools: git, ts-morph, tree-sitter,<br/>SCIP, GitLab, worker threads, files"]
  A["<b>application</b><br/>use cases + ports (interfaces)<br/>+ language-neutral logic"]
  D["<b>domain</b><br/>plain data types, no logic"]
  I --> A
  I --> INF
  INF --> A
  A --> D
  INF --> D
```

| Folder | What lives there |
|---|---|
| [src/domain/](src/domain/) | Data shapes only: `ChangedSymbol`, `FileView`, `GraphNode`, `GraphEdge`, `AnalysisResult`. |
| [src/application/](src/application/) | The two use cases ([analyze-range](src/application/use-cases/analyze-range.ts), [review-merge-request](src/application/use-cases/review-merge-request.ts)), the ports, and logic every language shares: [symbol-mapping](src/application/symbol-mapping.ts) (changed lines → symbols), [call-graph-walk](src/application/call-graph-walk.ts) (keep the neighbourhood of the change), [file-view](src/application/file-view.ts), [projects](src/application/projects.ts) (a monorepo's packages and projects). |
| [src/infrastructure/](src/infrastructure/) | Everything that touches the outside world or a specific language. |
| [src/interfaces/](src/interfaces/) | [cli/](src/interfaces/cli/), [html/](src/interfaces/html/) (the page), [server/](src/interfaces/server/) (the web service). |
| [src/index.ts](src/index.ts), [src/server.ts](src/server.ts) | The two programs: they create the adapters and plug them into the use cases ("wiring"). |

---

## 4. Journey 1: `diffmap main --format html`

```mermaid
sequenceDiagram
  participant U as You
  participant CLI as cli/index.ts
  participant L as language-support.ts
  participant UC as AnalyzeRangeUseCase
  participant G as git
  participant R as render-html.ts
  U->>CLI: diffmap main --format html
  CLI->>L: load languages (TypeScript, tree-sitter grammars, Angular)
  CLI->>UC: execute("main", "HEAD")
  UC->>G: git diff main...HEAD, git cat-file --batch (old + new files, one process)
  UC->>UC: file views, changed symbols, call graph
  UC-->>CLI: AnalysisResult
  CLI->>R: renderHtml(result)
  R-->>U: one self-contained report.html
```

1. **[cli/index.ts](src/interfaces/cli/index.ts)** reads the options. With `--scip`, it reads the index files.
2. **[language-support.ts](src/infrastructure/language-support.ts)** loads every language once and returns three lists: *parsers* (find symbols), *graphs* (find references), *highlighters* (colours; HTML, XML, JSON, YAML and Prisma are only coloured, by the lexers in [parsers/markup/](src/infrastructure/parsers/markup/)). With an index, `withIndex()` puts the SCIP graph in front.
3. **[AnalyzeRangeUseCase](src/application/use-cases/analyze-range.ts)** does the analysis (next section) and returns an `AnalysisResult`.
4. **[render-html.ts](src/interfaces/html/render-html.ts)** turns it into one HTML file that needs no server.

---

## 5. How the analysis works

Inside [AnalyzeRangeUseCase.execute](src/application/use-cases/analyze-range.ts), for a change from `main` to your branch:

```mermaid
flowchart TB
  A["git diff main...HEAD<br/><i>git-diff-reader.ts + parse-diff.adapter.ts</i>"] --> B["FileChange per file:<br/>added / removed line numbers"]
  B --> C["old file + new file<br/><i>git-source-reader.ts</i>"]
  C --> D["FileView: the whole file,<br/>removed lines put back in place<br/><i>application/file-view.ts</i>"]
  C --> E["Changed symbols:<br/>which symbol holds each changed line<br/><i>symbol-mapping.ts + a language parser</i>"]
  E --> F["Call graph over the whole repo at head:<br/>who uses the changed symbols, and what they use<br/><i>a graph builder + call-graph-walk.ts</i>"]
  D --> R["AnalysisResult"]
  E --> R
  F --> R
```

**Finding changed symbols** ([symbol-mapping.ts](src/application/symbol-mapping.ts)):
the language lists all symbols of the old and the new file. Each changed line
belongs to the **smallest** symbol around it, so a change in a method marks the
method, not the whole class. The status comes from whether the symbol exists in
the whole old file and the whole new file: in both = `modified`, only new =
`added`, only old = `removed`.

**Finding references**: a graph builder reads every file of its language in the
repo at head and records every use (`A calls B on line 42`). Then
[walkNeighbourhood](src/application/call-graph-walk.ts) keeps only what matters
for this change: the changed symbols, `--depth` hops of callers and callees, and
every call into removed code. Unchanged neighbours carry their **whole source**,
so the page can show a caller in full even though its file did not change.

**Calls into removed code** cannot be resolved at head, where that code no longer
exists. For TypeScript they are asked of the repo **before the change**: when the
change removes something, the use case also hands the graph builder the merge base
(`base` in [call-graph.port.ts](src/application/ports/call-graph.port.ts): unchanged
files as at head, changed ones at their old version, and the diff). The builder lists
the names at head that point at nothing and could have used removed code (written like
a removed symbol, or imported under another name from a repo file that no longer has
it), finds each one's line at the base through the diff
([base-lines.ts](src/application/base-lines.ts)), turns its project into the base
(only the changed files are read again), and asks the compiler what the name pointed
to there ([removed-uses.ts](src/infrastructure/parsers/typescript/removed-uses.ts)).
So `this.prisma.user.count()` is never a caller of a removed `CountController.count`,
while a renamed import or `@Field(() => User)` of a removed `User` is. A use on a line
the change wrote has no "before"; there, and when no base is given, TypeScript
matches by name: `fn()` only reaches a removed function, `x.fn()` a removed method of
x's class, and a name imported from a package is never repo code. The other
languages match calls into removed code by name, with their usual rules.

**Projects of a monorepo**: the use case reads the repo's `package.json` files,
`project.json` (Nx), `pnpm-workspace.yaml` and `nx.json` at head, and
[projects.ts](src/application/projects.ts) gives each file view and node its `project`:
the nearest folder with a `project.json` (its `name`), else a package the workspaces
globs list (its `name`). The repo's root is never a project, so a repo of one project
shows none. The service gets the same result from its worker.

---

## 6. Languages: three ways to find references

```mermaid
flowchart LR
  F["a source file"] --> Q{"which language?"}
  Q -->|".ts .tsx"| TS["TypeScript compiler (ts-morph)<br/><b>exact</b>"]
  Q -->|"covered by a CI index"| SC["SCIP index from CI<br/><b>exact</b>"]
  Q -->|"other supported languages"| TSI["tree-sitter + name matching<br/><b>usually right</b>"]
  Q -->|"Angular decorators/templates"| NG["Angular graph<br/>selectors, pipes, bindings"]
  Q -->|"Nest and Angular wiring"| FW["Framework graph<br/>URLs, message names, modules, routes"]
  Q -->|"anything else"| P["plain card, no symbols"]
```

| Engine | Folder | How it finds references |
|---|---|---|
| **TypeScript** | [parsers/typescript/](src/infrastructure/parsers/typescript/) | Loads the whole repo into the TypeScript type checker and asks it what each call points to. Exact. There is no node_modules, so imports are resolved from the repo itself ([tsconfig-resolution.ts](src/infrastructure/parsers/typescript/tsconfig-resolution.ts)): as a bundler does (`./x.js` finds `x.ts`), with the nearest tsconfig's `baseUrl` and `paths` (following `extends`; `tsconfig.base.json` for Nx); what they do not resolve may be a package of the monorepo (`@org/shared`), found by name among the repo's package.json files ([workspace-resolution.ts](src/infrastructure/parsers/typescript/workspace-resolution.ts): `exports` with its conditions and `./*` patterns, `types`, `main`..., and `imports` for `#x`), and taken to its **source** when they point at a build that is not in the repo (`dist/index.d.ts` → `src/index.ts`). A package that is not in the repo stays unresolved. [scripts/measure-ts-links.ts](scripts/measure-ts-links.ts) counts, for a repo, the imports found and the calls linked to its own code. |
| **tree-sitter** | [parsers/tree-sitter/](src/infrastructure/parsers/tree-sitter/) | Parses 14 languages. Each language has its own file in [languages/](src/infrastructure/parsers/tree-sitter/languages/) (`kotlin.ts`, `swift.ts`, `java.ts`, ...): which syntax nodes are definitions and calls, what its grammar cannot read (`prepare`), how it writes a variable's type (`variableTypes`), and which languages it can call (`family`: Java, Kotlin and Scala together, C and C++ together, "apple" for Swift and Objective-C, every other language alone). A call is only ever linked to code of the caller's family. [shared.ts](src/infrastructure/parsers/tree-sitter/languages/shared.ts) holds helpers several languages are built from; [scripts/compare-links.ts](scripts/compare-links.ts) shows, per language, what a change did to a real repo, so a change meant for one language can be seen to leave the others alone. A call to `update()` is matched **by name**, narrowed to what the caller can reach ([tree-sitter-call-graph.ts](src/infrastructure/parsers/tree-sitter/tree-sitter-call-graph.ts), [visibility.ts](src/infrastructure/parsers/tree-sitter/visibility.ts)): `self.x()` → same class; `Svc.x()`, a typed variable, field or property, or a chain through declared return types (`repo.find(id).total()`) → that class or the parent that declares it; a library type → not linked; else same file, then imported files or the same folder; else only if the name is unique. Several left: those that accept the argument count, then the one the file imports. Types' parents give "implements" links. [scripts/measure-links.ts](scripts/measure-links.ts) counts how calls in a repo were linked. [scripts/measure-accuracy.ts](scripts/measure-accuracy.ts) checks those links against a compiler: given a SCIP index of the same checkout, it counts per language the links that are right, wrong, unconfirmed (the compiler could not tell) and missed. **Swift** gets more, since it has no index to fall back on (flags and rules in its entry in languages.ts): names carry argument labels (`tableView(_:cellForRowAt:)`) and calls must fit them; properties with code are symbols and reading one is a use; `#selector(x)` and functions passed by name are uses; a plain `x()` is the type's own first; the files of a module see each other without imports. These uses need the names of every property first, so Swift files are read a second time ([engine.ts](src/infrastructure/parsers/tree-sitter/engine.ts) `uses`). Objective-C calls reach Swift code by the names Objective-C sees (`objcNames` in swift.ts: `@objc(name)`, or the selector the Swift compiler makes for an `@objc` method). Swift's grammar is newer than tree-sitter-wasms has and lives in [grammars/](grammars/README.md). |
| **SCIP index** | [scip/](src/infrastructure/scip/) | Reads an index made in CI by the language's own compiler (scip-typescript, scip-java, scip-clang, rust-analyzer). Exact references and "implements" links for the files it covers; other files fall back to the engines above. [scip-index.ts](src/infrastructure/scip/scip-index.ts) is a small built-in reader for the format. |
| **Angular** | [parsers/angular/](src/infrastructure/parsers/angular/) | Reads `@Component`, `@Directive`, `@Pipe` and links templates to what they use: `<app-x>` → component, `[appY]` → directive, `\| pipe` → `transform()`, `(click)="save()"` → method. Runs next to the others. |
| **Frameworks** (NestJS, Angular) | [parsers/frameworks/](src/infrastructure/parsers/frameworks/) | Links code a framework calls for you, by the strings both sides write; no link when they do not agree. **HTTP** ([nest-http.ts](src/infrastructure/parsers/frameworks/nest-http.ts)): ``this.http.get(`${environment.apiUrl}/users/${id}`)``, `fetch`, `axios` → the controller method whose route it is: `@Controller` + `@Get(':id')`, the app's `setGlobalPrefix` and URI version (per Nest app of a monorepo: the folder of its `main.ts`), `RouterModule.register`. URLs are read from literals, templates, `+`, constants, `this.base` and every `environment*.ts` ([strings.ts](src/infrastructure/parsers/frameworks/strings.ts)); an unknown start is any base URL, an unknown piece one segment; the closest route wins. **Messages** ([nest-messages.ts](src/infrastructure/parsers/frameworks/nest-messages.ts)): `client.send/emit` → `@MessagePattern/@EventPattern`, EventEmitter2 `emit` → `@OnEvent` (wildcards), a socket.io client's `emit` → `@SubscribeMessage`. **DI** ([nest-di.ts](src/infrastructure/parsers/frameworks/nest-di.ts)): `@Module` lists → classes, `@Inject(TOKEN)` → what `{ provide: TOKEN }` uses. **Angular routes** ([angular-routes.ts](src/infrastructure/parsers/frameworks/angular-routes.ts)): `component`, `loadComponent`, `loadChildren` → what they open. HTTP and messages are `calls`; DI and routes `uses-type`. A use whose target the change removed (an endpoint deleted, or its path changed, read from the base version of the file: `baseFiles` in the graph input) is `calls-removed`. Runs next to the others, also with a SCIP index; not exact, but the TypeScript files stay exact in the header. [scripts/measure-framework-links.ts](scripts/measure-framework-links.ts) counts how the uses in a repo were linked. |

The header of the page says whether the calls for this change are **exact** or
**matched by name** (`exactness` in the result; each graph builder answers `isExact(file)`).

---

## 7. The page

[render-html.ts](src/interfaces/html/render-html.ts) builds the HTML on the
server side (or in the CLI). The browser then only adds behaviour.

```mermaid
flowchart LR
  R["render-html.ts<br/>files, sidebar, header<br/>+ a DIFFMAP data object"] --> P["the page"]
  S["html-style.ts<br/>colours (light/dark), layout"] --> P
  C["html-client.ts<br/>selection, back/forward,<br/>usages panel, folding, viewed"] --> P
  M["html-client-mr.ts<br/>comments, replies, reactions,<br/>edit, delete, resolve ✓, approve,<br/>request changes, re-request review,<br/>merge, stack, sidebar, blame,<br/>Overview while the changes load<br/>(service only)"] --> P
  T["theme.ts, xcode-style.ts<br/>Auto / Light / Dark button,<br/>Xcode's colours button"] --> P
```

- **Cards (left column):** one per changed file, with old and new line numbers.
  In a monorepo, the file's project is a small label in the card's header, and on a
  caller outside the change when it is shown; the usages list tags the files of other
  projects and says how many other projects use the symbol.
  Far unchanged lines are folded; files over 500 lines (HTML over 300) start collapsed.
- **Callers outside the change (right column):** pre-rendered but hidden; shown
  for the selected symbol only. Each caller is shown whole.
- **The `DIFFMAP` object** in the page holds, per changed symbol, its before/after
  lines and every place it is used, with the id of the row to highlight.
- **[html-client.ts](src/interfaces/html/html-client.ts)** underlines the name of
  each changed symbol and highlights the selected symbol's lines. A definition is
  shown where the parser says its name is written (`nameAt`, line and column), not
  on an attribute or decorator before it. Selecting takes
  the code column to the definition; the panel under the code lists the usages
  and shows the code around the one picked (callers outside the change in full),
  without moving the code column. It also keeps the back/forward history, fills
  the "Removed code" list (calls into code the change removes), and handles
  folding, collapsing files and the per-file "viewed" ticks.
- **Big changes:** each file section and each sidebar entry has
  `content-visibility: auto`, so the browser lays out only what is near the
  screen. The panel sizes are CSS properties registered as not inherited, and a
  drag applies them once per frame. Measured on a made-up change of 400 files ×
  300 lines: one resize step went from about 960 ms to one frame.
- **[html-client-mr.ts](src/interfaces/html/html-client-mr.ts)** is added only on
  the service: comment threads under their lines, comments on a whole file under
  its name (a position with no line), the comment box, Approve.
- **Changed letters:** [intraline.ts](src/application/intraline.ts) pairs each
  removed line with the added line that replaced it and finds the characters
  that differ; render-html.ts wraps them in `<span class="chg">`.
- **Xcode's colours:** [xcode-style.ts](src/interfaces/html/xcode-style.ts) holds the
  values of Xcode's Default (Light) and Default (Dark) themes, on when `<html>` has
  `data-style="xcode"`. Besides its kind (keyword, type...), a token can carry a detail
  (`HighlightDetail` in the highlighter port: a declaration, a type called like a function,
  documentation, `#if`...), and the analysis lists the names the repo defines
  (`names` in the result), so that a project's own type or function is told from a
  library's. diffmap's own colours look only at the kind.
- **Right-to-left text:** `bidiHtml` in render-html.ts wraps each Arabic or Hebrew
  run of a code line in `<bdi>`; in files without a highlighter, a line whose
  first letter is right-to-left gets `dir="rtl"`.

---

## 8. Journey 2: opening a merge request in the service

One diffmap serves one GitLab (`GITLAB_URL`). A signed-in person starts on the
groups and projects as folders (`/`, then `/groups/<group>`; built by
[project-tree.ts](src/application/project-tree.ts) from all the projects they are
a member of, kept for a minute per session), opens a project's list of merge requests
(`/<project>/-/merge_requests`), and from there a merge request as a map
(`/<project>/-/merge_requests/<iid>`). The paths mirror GitLab's own, so a GitLab
link with its host swapped for diffmap's opens the same thing.

Projects bigger than `MAX_REPO_GB` (default 10 GB) are refused before anything is
downloaded: the GitLab client reads each project's `statistics.repository_size`,
the lists mark such projects **Too big**, and the review use case throws
`RepoTooBigError` (a 413 page) for their merge requests. GitLab only shows that size
to Reporters and up, so the repo cache also stops a `git fetch` whose received bytes
pass the limit, and removes what it got.


```mermaid
sequenceDiagram
  participant B as Browser
  participant S as server.ts
  participant GL as GitLab
  participant UC as ReviewMergeRequestUseCase
  participant RC as git-repo-cache.ts
  participant W as worker thread

  B->>S: GET /team/api/-/merge_requests/42
  S-->>B: not signed in → GitLab sign-in (OAuth + PKCE)
  B->>GL: sign in, authorize
  GL-->>S: /auth/callback?code=…
  S->>GL: exchange code for the user's token
  S-->>B: session cookie, back to the MR
  B->>S: GET the MR again
  S->>UC: open(MR) as this user
  UC->>GL: MR details (also checks the user may see it)
  UC->>GL: is there a diffmap-index CI job for this commit?
  UC->>RC: fetch the code of base and head
  UC->>W: analyse (off the main thread)
  S->>GL: comments, approvals
  S-->>B: the Overview at once; the Changes tab shows the progress (polls /status)
  W-->>UC: AnalysisResult (cached per base..head)
  B->>S: load the page again, in the background
  S-->>B: the map; shown when the reviewer opens Changes
```

| Part | File | What it does |
|---|---|---|
| Settings | [server/config.ts](src/interfaces/server/config.ts) | Reads `GITLAB_URL`, the client id/secret (`GITLAB_CLIENT_*`), `PUBLIC_URL`, folders, size limits, worker count, index job name. |
| Sign-in | [gitlab/gitlab-oauth.ts](src/infrastructure/gitlab/gitlab-oauth.ts), [server/sessions.ts](src/interfaces/server/sessions.ts) | **Full mode:** "Sign in with GitLab" (authorization code + PKCE + one-time state); tokens refresh shortly before they expire. **View-only mode** (no client ID/secret configured): each person pastes their own access token at `/auth/token`; diffmap checks it and its scopes with GitLab. Either way, sessions and tokens are kept **in memory only**: a restart signs everyone out. |
| GitLab API | [gitlab/gitlab-client.ts](src/infrastructure/gitlab/gitlab-client.ts) | The user's projects (with or without their size), a project's merge requests (with label colours), MR details (labels, assignees, reviewers, milestone, head pipeline), labels, milestones, members, participants, updating labels/assignees/reviewers/milestone, notifications (subscribe), re-requesting a review (GraphQL), discussions (with reactions, read in one GraphQL query), new comments, replies, editing and deleting comments, reactions, resolving threads, reviewer states and requesting changes (Draft Notes API), merge status and merging, stacks (merge requests that target each other's branches), approvals, and finding the CI index, all **as the signed-in user**. |
| Code | [git/git-repo-cache.ts](src/infrastructure/git/git-repo-cache.ts) | One bare git repo per project on the data volume. Fetches only the target branch and `refs/merge-requests/<iid>/head`, with the user's token. Reports git's progress, and stops a download that grows past `MAX_REPO_GB`. Lists the files that conflict with the target branch (fetched again, then `git merge-tree`, git 2.38+). Blames a file (`git blame --porcelain`, at the head or the merge base, kept in memory) for the **Blame** button (`GET …/blame?path=&side=new\|old`). |
| Jobs and cache | [review-merge-request.ts](src/application/use-cases/review-merge-request.ts) | Getting an MR ready runs as a background job with a status the page polls. Until it is ready the page is the Overview only (`pending` in `MrPage`; the Changes tab shows the progress); once it is, the page loads the full page in the background and puts it in place (`document.write`) when the reviewer opens Changes, loading it again first if a comment or approval was made from the page since. Results are cached per `project@base..head` (last 20). Without an index, it looks again after a minute in case CI finished. |
| Worker threads | [worker/](src/infrastructure/worker/) | The analysis is heavy, synchronous work; it runs in worker threads (`ANALYSIS_WORKERS`, default 2, each limited to `ANALYSIS_MEMORY_MB`, default 2048) so the server keeps answering everyone else and one huge change cannot take it down. |
| Dashboard | [server/dashboard-page.ts](src/interfaces/server/dashboard-page.ts) | `/dashboard` and `/api/dashboard`, for `ADMIN_USERS` only (it names projects and review titles). The review use case keeps what is running and the last 50 analyses; the worker pool and the repo cache report load and disk use; the server keeps its latest log lines. All in memory. |
| Routes | [server/server.ts](src/interfaces/server/server.ts) | Pages (project list, a project's merge requests, the MR map), sign-in, and the JSON API used by the page (`/api/<project>/-/merge_requests/<iid>/…`: discussions, notes, approve, unapprove, viewed, since, status). `since` gives one file's changes since the commit it was viewed at (`GitRepoCache.changesSince`, rendered by `changesSinceHtml`). The list of a project's merge requests reads its filters from the address with [mr-filters.ts](src/interfaces/server/mr-filters.ts) (GitLab's parameter names); the GitLab client turns them into GitLab's API query (`mergeRequestFilterQuery`). Its search bar, GitLab's filtered search, is [filter-bar.ts](src/interfaces/server/filter-bar.ts); it asks `/api/<project>/-/merge_requests/counts`, `/users` and `/branches` for tab counts and suggestions. In view-only mode the write routes answer 403 and the page has no comment box or Approve button. |
| Pages | [server/pages.ts](src/interfaces/server/pages.ts) | Sign-in, the project list (start page), a project's merge requests, errors, the progress screen. To show quickly, the lists leave out what costs GitLab most and ask for it after the page shows: project sizes (`/api/projects/sizes`) and each merge request's approvals and pipeline (`/api/<project>/-/merge_requests/summary`). The chosen sort order is kept in a cookie. |
| Markdown (descriptions, comments) | [html/markdown.ts](src/interfaces/html/markdown.ts) | One function, used on the server for the description and put in the page as code for comments, so it uses nothing from outside its own body. It escapes every character and only writes its own markup; links to this GitLab's merge requests and `!12` stay in diffmap. |
| Labels and pipelines | [html/badges.ts](src/interfaces/html/badges.ts) | Labels in GitLab's colours (scoped labels split in two) and pipeline status badges, drawn the same on the server and in the browser. |
| Profile pictures | [server/server.ts](src/interfaces/server/server.ts) (`/avatar`), [html/badges.ts](src/interfaces/html/badges.ts) | The pages load pictures from `/avatar?src=<GitLab's avatar URL>`. The server only fetches GitLab uploads (from `GITLAB_URL`, whatever host GitLab wrote) and Gravatar, only for signed-in people, only PNG, JPEG, GIF or WebP up to 1 MB, and keeps them in memory for a day. Initials show under each picture until it loads, and stay when it can't. |
| Overview tab | [html/html-client-mr.ts](src/interfaces/html/html-client-mr.ts) | The review page's Overview: activity, the comment box, and the details with their pickers; they use `GET …/labels`, `GET …/members?q=` and `POST …/details`. |
| Logs | [server/safe-log.ts](src/interfaces/server/safe-log.ts), [storage/log-file.ts](src/infrastructure/storage/log-file.ts) | Every log line passes through safe-log: no query strings, sign-in codes or tokens are ever written. Lines go to stdout and to `$DATA_DIR/logs/diffmap.log` (JSON lines, 5 MB then `.1`); at startup the newest 200 are read back for the dashboard. On SIGTERM/SIGINT the service notes it and writes out the last lines before exiting. |

**Comments:** a click on a line number in a changed file posts a GitLab diff
comment at that line. A line in a file outside the MR (a caller card) can't carry
one in GitLab, so it becomes a general comment that quotes `file:line` and the code.

---

## 9. What is stored where

| Data | Where | Lifetime |
|---|---|---|
| Sessions, GitLab tokens | memory of the server | until sign-out or restart |
| Project code (bare git repos) | `CACHE_DIR` (default `/data/repos`) | only new commits fetched; least recently used projects removed above `CACHE_MAX_GB` (default 15); review refs older than 30 days dropped |
| Analyses | memory, the 20 most recently opened MR versions | until restart |
| What was read from each file (symbols, calls) | `diffmap-outlines.json` in the project's git folder (`CACHE_DIR/<project>.git/`, or `.git/` for the CLI) | rewritten by each analysis with the files it met; ignored after diffmap's reading rules or a grammar change; removed with the project |
| "Viewed" ticks on the service | `DATA_DIR/viewed.json`, per GitLab user and MR, each with the version of the file's change that was viewed (`changeVersion` in render-html.ts) and the head and base commits the page was at (`version@head@base`); a tick counts only while the version matches, and the commits let the page show what changed since | kept |
| "Viewed" ticks in a CLI report | the browser (localStorage) | per browser |
| Theme choice, and Xcode's colours on or off | the browser (localStorage `diffmap:theme`, `diffmap:style`) | per browser |

---

## 10. Tests

`npm test` runs everything ([vitest](https://vitest.dev)). Many tests build a small
real git repo on the fly ([tests/fixtures/repo.ts](tests/fixtures/repo.ts)).

| Test file | Covers |
|---|---|
| [typescript.test.ts](tests/typescript.test.ts), [graph.test.ts](tests/graph.test.ts) | TypeScript symbols, statuses, call graph, call sites, branch names |
| [tsconfig.test.ts](tests/tsconfig.test.ts), [monorepo.test.ts](tests/monorepo.test.ts) | TypeScript imports through tsconfig aliases; monorepo packages (npm, pnpm, `exports`, `imports`), projects (Nx, workspaces) |
| [tree-sitter.test.ts](tests/tree-sitter.test.ts), [name-matching.test.ts](tests/name-matching.test.ts) | Other languages, highlighting, the narrowing rules |
| [swift.test.ts](tests/swift.test.ts) | Swift and iOS: labelled names, properties with code, uses that are not calls, modules, what the grammar cannot read |
| [scip.test.ts](tests/scip.test.ts) | Reading indexes and exact calls (with a tiny index writer in the test) |
| [angular.test.ts](tests/angular.test.ts) | Templates, selectors, pipes, bindings |
| [nest.test.ts](tests/nest.test.ts) | Framework links in an Nx-like repo: HTTP routes (changed, deleted, params, versions, prefixes), messages and events, modules and tokens, Angular routes |
| [file-view.test.ts](tests/file-view.test.ts), [highlight.test.ts](tests/highlight.test.ts), [html.test.ts](tests/html.test.ts) | Whole-file views, TypeScript colours, the page |
| [gitlab.test.ts](tests/gitlab.test.ts), [server.test.ts](tests/server.test.ts), [storage.test.ts](tests/storage.test.ts), [safe-log.test.ts](tests/safe-log.test.ts) | GitLab client (fake GitLab), sign-in, comments, approve, progress, viewed, log safety |
| [cli.test.ts](tests/cli.test.ts) | The shape of the JSON output |

The browser scripts are plain JavaScript in TypeScript strings, which neither the
compiler nor the linter reads. [tests/fixtures/browser.ts](tests/fixtures/browser.ts)
checks them as a browser would: every inline `<script>` of a page must parse, and the
page is loaded in [jsdom](https://github.com/jsdom/jsdom) with its scripts running,
where any error they throw fails the test. [server.test.ts](tests/server.test.ts)
does this for every page the service sends (sign-in, lists, new merge request, the
Overview, the map), [html.test.ts](tests/html.test.ts) for a report file and
[dashboard.test.ts](tests/dashboard.test.ts) for the dashboard. What the scripts do
when clicked is still checked by hand in a headless browser; see the commit messages.

---

## Where to change what

| I want to… | Open |
|---|---|
| Support a new language (tree-sitter has a grammar) | a new file in [parsers/tree-sitter/languages/](src/infrastructure/parsers/tree-sitter/languages/), added to the list in [languages.ts](src/infrastructure/parsers/tree-sitter/languages.ts) + the grammar list in the [Dockerfile](Dockerfile) + a test in [tree-sitter.test.ts](tests/tree-sitter.test.ts) |
| Link what a framework calls by a URL, a name or a list (Nest routes, messages, modules; Angular routes) | [parsers/frameworks/](src/infrastructure/parsers/frameworks/): a reader per kind, called from [framework-graph.ts](src/infrastructure/parsers/frameworks/framework-graph.ts); a `via` word in [domain/graph.ts](src/domain/graph.ts) for a new kind; a test in [nest.test.ts](tests/nest.test.ts); numbers before and after from [scripts/measure-framework-links.ts](scripts/measure-framework-links.ts) |
| Make name matching smarter | [tree-sitter-call-graph.ts](src/infrastructure/parsers/tree-sitter/tree-sitter-call-graph.ts) (`narrow`), [visibility.ts](src/infrastructure/parsers/tree-sitter/visibility.ts) |
| Change how Swift is read | [languages/swift.ts](src/infrastructure/parsers/tree-sitter/languages/swift.ts); a newer grammar goes in [grammars/](grammars/README.md) |
| Change how TypeScript imports are found (aliases, monorepo packages) | [tsconfig-resolution.ts](src/infrastructure/parsers/typescript/tsconfig-resolution.ts), [workspace-resolution.ts](src/infrastructure/parsers/typescript/workspace-resolution.ts), [application/projects.ts](src/application/projects.ts) (which files are packages and projects) |
| Recognise a new kind of TypeScript symbol | [parsers/typescript/symbols.ts](src/infrastructure/parsers/typescript/symbols.ts) |
| Change how calls into removed TypeScript code are found | [parsers/typescript/removed-uses.ts](src/infrastructure/parsers/typescript/removed-uses.ts) (before the change), `removedCalled` in [ts-morph-call-graph.ts](src/infrastructure/parsers/typescript/ts-morph-call-graph.ts) (by name) |
| Change what the page looks like | [html-style.ts](src/interfaces/html/html-style.ts) (colours, layout), [xcode-style.ts](src/interfaces/html/xcode-style.ts) (Xcode's colours), [render-html.ts](src/interfaces/html/render-html.ts) (markup) |
| Change how the page behaves | [html-client.ts](src/interfaces/html/html-client.ts), and [html-client-mr.ts](src/interfaces/html/html-client-mr.ts) for comments |
| Add a CLI option | [cli/index.ts](src/interfaces/cli/index.ts) |
| Add a service setting | [server/config.ts](src/interfaces/server/config.ts), [src/server.ts](src/server.ts), `.env.example`, README |
| Call another GitLab API | the port [merge-request.port.ts](src/application/ports/merge-request.port.ts), then [gitlab-client.ts](src/infrastructure/gitlab/gitlab-client.ts) |
| Add a route to the service | [server/server.ts](src/interfaces/server/server.ts) |
| Change the GitLab wording or URL shapes | [host-profile.ts](src/interfaces/server/host-profile.ts) |
