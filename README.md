# diffmap

Review code changes as a map. diffmap finds which functions a change touches and
where they are used, and shows everything on one page: the changed files, the
code that calls them, highlighted. It feels like an editor, but
focused on the change, so reviewers don't get lost.

There are two ways to use it:

1. **[Command line](#1-command-line)**: make a review page for any two branches or
   commits in a repo on your machine. The quickest way to try it.
2. **[Service for GitLab (Docker)](#2-service-for-gitlab-docker)**: a web UI for
   GitLab merge requests. Pick a project, pick a merge request, and see it as a map;
   read its description, comment on lines, approve, merge, move through a stack, and
   track what you have viewed, without going back to GitLab. Works with self-hosted
   GitLab and gitlab.com.

## Languages

| Language | Finds | Calls | Exact with a [CI index](#exact-calls-from-ci) |
|---|---|---|---|
| TypeScript | everything | **exact** (TypeScript compiler, with the repo's `tsconfig.json` aliases) | — |
| JavaScript | functions, classes, methods, arrow functions | matched by name | ✅ scip-typescript |
| Java | classes, records, interfaces, enums, methods, constructors, method references | matched by name | ✅ scip-java |
| Kotlin | classes, interfaces, enums, objects, functions, constructors, properties with a getter | matched by name | ✅ scip-java |
| Swift | classes, structs, enums, actors, protocols and what they require, extensions, functions, `init`, subscripts, properties with code (computed, set up by a closure, with `didSet`) | matched by name and [argument labels](#swift-and-ios) | — |
| Objective-C (`.m`, `.mm`) | classes, categories, methods, protocols, C functions | matched by name and argument labels, [together with Swift](#swift-and-ios) | — |
| C# | classes, records, structs, interfaces, enums, methods, constructors, properties with code | matched by name | — |
| Scala | classes, objects, traits, functions | matched by name | — |
| Go | functions, methods, structs, interfaces | matched by name | — |
| Rust | functions, structs, enums, traits, impl blocks | matched by name | ✅ rust-analyzer |
| C++ | functions, classes, structs, namespaces | matched by name | ✅ scip-clang |
| C | functions, structs | matched by name | ✅ scip-clang |
| Python | functions, classes | matched by name | — |
| PHP | classes, interfaces, traits, enums, methods, functions | matched by name | — |
| Ruby | classes, modules, methods | matched by name | — |
| Angular templates | components, directives, pipes | [linked from templates](#angular) | — |
| Anything else (YAML, SQL, Markdown…) | shown as plain diff cards | — | — |

"Matched by name" means a call to `update()` links to a function called `update`
that the calling code can reach: `self.update()` / `this.update()` → the same
class; `Svc.update()` or a variable whose type is written down (in the method,
or on a field, property or constructor parameter of its class) → that class;
the same through calls and fields, using declared return types
(`var o = repo.find(id); o.total()`, `repo.find(id).total()`);
calls on a library type (`items.add()`) are left out;
`Type::make()` in Rust and C++ → that type, `module::run()` → a plain function, `std::` never;
in Rust and Java, a method a known type does not write itself (a derive, Lombok) is not taken from another type;
when several same-named methods are left, those that accept the number of
arguments passed;
of same-named classes, the one the file imports;
a method the class inherits → the parent that declares it; otherwise the same
file, then files it imports or shares a folder with. A method that implements an
interface, protocol or trait method (or overrides a parent's) gets an
"implemented by" link, so changing it also shows who calls the interface. It is
usually right, but not compiler-exact. The page header always says which
applies: *Calls: exact* or *Calls: matched by name*.

---

## 1. Command line

### Install (once)

You need Node.js 22 or newer and git.

```bash
git clone https://github.com/cyberfixer/diffmap.git
cd diffmap
npm install
npm run build
npm link        # makes the `diffmap` command available everywhere
```

`npm link` puts `diffmap` on your PATH, pointing at this folder. After pulling
new changes, run `npm run build` again; no need to link again. To remove it:
`npm unlink -g diffmap`.

### Use

Go to any git repository and run:

```bash
cd /path/to/your/repo
diffmap main --format html > report.html
```

Open `report.html` in your browser. More examples:

```bash
diffmap main --format html > report.html              # your branch vs main
diffmap main..feature/login --format html > r.html     # another branch vs main
diffmap HEAD~1 --format html > last.html               # just the last commit
diffmap main --scip index.scip --format html > r.html  # with exact calls
diffmap main > result.json                             # raw data instead of a page
```

### Options

```
diffmap <base>[..<head>] [--format json|html] [--depth N] [--scip FILE]... [--no-cache]
```

| Option | Meaning | Default |
|---|---|---|
| `<base>` | Branch or commit to compare against, e.g. `main` | required |
| `..<head>` | Branch or commit to review | `HEAD` |
| `--format` | `html` (review page) or `json` (raw data) | `json` |
| `--depth` | Levels of callers and callees to include | `1` |
| `--scip` | A SCIP index for exact calls (see [Exact calls](#exact-calls-from-ci)); can be repeated | none |
| `--no-cache` | Parse every file again. By default diffmap keeps what it read from each file in `.git/diffmap-outlines.json` and only parses files whose text changed | cache on |

<details>
<summary>Without npm link</summary>

Run the script directly: `node /path/to/diffmap/bin/diffmap.js main --format html > report.html`
</details>

## 2. Service for GitLab (Docker)

People sign in, pick one of their GitLab projects, pick a merge request, and see
it as a map. They only ever see projects they can already see in GitLab.
Projects whose code is bigger than 10 GB are refused ([`MAX_REPO_GB`](#step-2-run-it)).

It runs in one of two modes:

| Mode | Setup | People sign in with | Comment & approve |
|---|---|---|---|
| **Full** | a GitLab OAuth application (ID + secret), [step 1](#step-1-optional-create-an-oauth-application) | "Sign in with GitLab" | ✅ goes straight to GitLab |
| **View-only** | nothing; leave the client ID and secret empty | their own access token | ❌ (existing comments are shown) |

View-only mode is the quickest start: skip step 1. The sign-in page links to
GitLab's token page; each person creates a token and pastes it. The token
stays in diffmap's memory only and is forgotten on sign-out.

### Step 1 (optional): create an OAuth application

*Full mode only. For view-only mode skip this step.*

| GitLab | Where |
|---|---|
| Self-hosted, for everyone | **Admin Area → Applications → Add new application** |
| gitlab.com, or just for you | **Preferences → Applications → Add new application** (https://gitlab.com/-/user_settings/applications) |

- **Redirect URI:** `<PUBLIC_URL>/auth/callback`, e.g. `http://localhost:8080/auth/callback`
- **Confidential:** yes · **Scopes:** `api`

Copy the application **ID** and **secret**.

### Step 2: run it

In the `diffmap` folder (clone it as in [Install](#install-once) if you haven't):

```bash
cp .env.example .env     # set GITLAB_URL, PUBLIC_URL, and the client ID/secret for full mode
docker compose up -d --build
```

`.env` holds your secrets, so it is in `.gitignore` and never committed.
Check: `curl http://localhost:8080/healthz` prints `ok`.
The log says which GitLab and mode it runs: `docker compose logs`.

<details>
<summary>Plain Docker instead of compose</summary>

```bash
docker build -t diffmap .
docker run -d --name diffmap -p 8080:8080 -v diffmap-data:/data --env-file .env diffmap
```
</details>

| Setting | Meaning |
|---|---|
| `GITLAB_URL` | Your GitLab, e.g. `https://gitlab.company.com` or `https://gitlab.com` |
| `GITLAB_CLIENT_ID`, `GITLAB_CLIENT_SECRET` | From step 1; leave both empty for view-only mode |
| `PUBLIC_URL` | Address people use to open this diffmap (must match the callback URL) |
| `PORT` | Port inside the container (default `8080`) |
| `DATA_DIR` | Where diffmap keeps its files (default `/data`; keep it on a volume) |
| `CACHE_DIR` | Where project code is kept (default `$DATA_DIR/repos`) |
| `CACHE_MAX_GB` | Disk limit for project code (default `15`, `0` = no limit). Above it, projects not opened for the longest time are removed; they download again when next opened |
| `MAX_REPO_GB` | Biggest project diffmap opens (default `10`, `0` = no limit). Bigger projects are marked **Too big** in the list and never downloaded. The size is GitLab's own (the repository size it shows to Reporters and up); where GitLab doesn't say, a download that grows past the limit is stopped and removed |
| `ADMIN_USERS` | Usernames (comma-separated) who may open the [dashboard](#dashboard) at `/dashboard`. Empty by default: nobody can |
| `ANALYSIS_WORKERS` | Reviews analysed at the same time (default `2`; about one per CPU core is fine if memory allows) |
| `ANALYSIS_MEMORY_MB` | Memory limit of each analysis (default `2048`). The container needs at most about `ANALYSIS_WORKERS` × this + 200 MB |
| `INDEX_JOB`, `INDEX_ARTIFACT` | CI job with the exact index (default `diffmap-index`, `index.scip`) |
| `NODE_EXTRA_CA_CERTS`, `GIT_SSL_CAINFO` | Path to your CA file if GitLab uses an internal certificate |

### Step 3: open a merge request

Open diffmap and sign in. The start page shows your projects (those you are a
member of) the way GitLab does: **groups are folders**. Open a group to see its
subgroups, then its projects, each with the size of its code; the path at the top
leads back up. Its address mirrors GitLab's (`/groups/team/backend`). Type in the
box to search all your projects at once. Click a project to see its **merge
requests** (Open, Merged, Closed or All), each with its labels in GitLab's colours,
its pipeline's status and how many have approved, and click one to open it as a map.

To see the merge requests of **a whole group** at once, as in GitLab, click
**Merge requests** on the group's page (`/groups/team/-/merge_requests`). It lists
those of every project in the group and its subgroups, with the same tabs, filters
and sort order; each says which project it is in (`api!42`) and opens as a map. A
pasted link to a group, or to a group's merge requests, opens it here too.

**New merge request** (on a project's list, or on a group's, where you pick the
project first) works like GitLab's: pick the source branch and the branch it will be
merged into (the project's default branch to start with; branches are suggested as
you type), then **Compare branches and continue**. The next step shows what merging
would bring, its commits and changed files, and the form: title and description
(filled in from the commit when there is one), draft, assignees ("Assign to me"),
reviewers, labels, milestone, and whether to delete the source branch and squash
when merged (as the project's settings say). **Create merge request** opens it in
GitLab and takes you to its map. If one is already open for the same branches, you
are told and taken to it instead. Not in view-only mode.

**Sort by** next to each list picks the order: projects and groups by name or last
activity, merge requests by created date, updated date or title, either way round. The last pick is remembered in your browser. Long lists
come in pages (50 entries in a folder, 20 merge requests, or 50 or 100 if you pick).

**Filtering merge requests** works like GitLab's filtered search bar. Click the
bar to list what to filter by: Assignee, Author, Created after / before, Draft,
Label, Milestone, My reaction, Reviewer, Search within, Source branch, Target
branch, Updated after / before. Pick one, then `=` (is) or `!=` (is not), then a
value: the project's members (you first, and more as you type), its labels in
their colours, its milestones, branches as you type, reactions, or a day. Where it
makes sense, *None* and *Any* are offered too. Each filter becomes a token in the
bar; anything else you type is searched for in titles and descriptions.

- **Approved by me** / **Not approved by me**, next to the bar, show only the merge
  requests you approved, or only the ones you haven't; click again to show all.
  GitLab's API can't filter by who *hasn't* approved, so for that diffmap asks for
  the ones you approved and leaves them out. (On GitLab FOSS, which ignores approval
  filters, it checks each merge request's approvals instead: slower, and the tabs
  show no counts.)
- **Waiting on me**, beside them, is the author's side: your own open merge
  requests where a reviewer requested changes or threads that block merging are
  unresolved. GitLab can't filter by either, so diffmap asks for your 100 most
  recently updated open ones and picks these out (the tabs show no counts then).
  In every list, an open merge request says **Changes requested** and
  **Unresolved threads** when that is so.
- The keyboard works throughout: ↑ ↓ and Enter pick, Esc goes back, Backspace in
  an empty bar takes the last token back to change it, and typing a filter's name
  with `:` (`author:`, `label:`) picks it. `/` jumps to the bar.
- Click a token to change it; × removes it and searches again. × at the right of
  the bar clears everything.
- The clock at the left lists your **recent searches** in this project (kept in
  your browser).
- The tabs say how many merge requests each state has with these filters. Next to
  the bar, sort by created date, updated date or title, and the button beside it
  turns the order round. **Show** at the bottom picks 20, 50 or 100 a page.

The address uses GitLab's own names (`author_username`, `label_name[]`,
`not[label_name][]`, `milestone_title`, `reviewer_id=None`…), so a filtered list
can be bookmarked or shared, and **Open in GitLab** opens the same list there with
the same filters. The folders open quickly: diffmap reads your projects without their
The folders open quickly: diffmap reads your projects without their
sizes and fills the sizes in after the page shows.

Every page has a **back button** at the top left to the level above: from a map to
its project's merge requests, from there to the project's group, from a group to
the group above it, and up to the list of projects. The breadcrumbs next to it
jump to any level, and the diffmap logo goes straight to the list of projects.

Projects bigger than `MAX_REPO_GB` (10 GB by default) are marked **Too big** and
can't be opened; their merge requests link to GitLab instead.

Links work too. Paste a GitLab link into the box on the start page (a merge
request opens as a map, any other page of a project opens its list), or change
only the host of a merge request's URL to your diffmap:

| On GitLab | On diffmap |
|---|---|
| `https://gitlab.company.com/team/api/-/merge_requests/42` | `http://localhost:8080/team/api/-/merge_requests/42` |
| `https://gitlab.company.com/team/api/-/merge_requests` | `http://localhost:8080/team/api/-/merge_requests` |

The first time, you sign in. The merge request opens on its **Overview** at once,
even before its code is downloaded and analysed: you can read and write comments,
approve, request changes and merge straight away. Meanwhile the **Changes** tab
shows the steps (download the code, analyse the changes) with git's real download
progress. When they are done, the page loads the changes in the background, so
**Changes** opens without waiting; a comment in the activity opens them at its line.

In full mode you can also:

- **Comment:** point at a line; a blue **+** appears next to its line number.
  Click the + or the number, type, and press **Comment** (Ctrl+Enter). The
  status bar and the **Comments** tab say this too. The comment appears in GitLab as a normal
  line comment. A line in a file that isn't part of the review (a caller
  somewhere else) is posted as a general comment that quotes the line, because
  GitLab can't attach a comment there.
- **Writing a comment** works like GitLab's box, in every box that takes one (line,
  file and general comments, replies, edits, Request changes, Submit review):
  - **Write / Preview** tabs: Preview shows the comment as it will look
    (Ctrl+Shift+P switches).
  - A toolbar: Insert suggestion (on a line), **bold** (Ctrl+B), *italic*
    (Ctrl+I), ~~strikethrough~~ (Ctrl+Shift+X), quote, code (Ctrl+E; a code block
    for several lines), link (Ctrl+K), bulleted, numbered and task lists, a
    collapsible section and a table. A button again takes its marks off. On a Mac,
    ⌘ instead of Ctrl. Ctrl+Z undoes them.
  - Lists carry on: Enter on a list item starts the next (the next number, an
    empty box); Enter on an empty item ends the list.
  - Suggestions as you type: `@` people (those taking part first, then the
    project's members), `:` emoji (after two letters), `~` labels. ↑ ↓ to pick,
    Enter or Tab to put it in, Esc to close.
  - The box grows with the text. Comments show @mentions (linked to the person in
    GitLab), `:emoji:`, `<details>` collapsible sections and suggested changes
    the way GitLab does.
  - **Quick actions:** start a line with `/` to pick one of GitLab's (`/approve`,
    `/assign @…`, `/assign_reviewer @…`, `/label ~…`, `/milestone %…`, `/draft`,
    `/ready`, `/merge`, `/title`, `/rebase`, `/submit_review`, `/estimate`,
    `/spend` and more), each shown with what it takes and what it does; its
    argument then gets its own suggestions. GitLab runs them when you post: a
    comment of quick actions only leaves no comment, diffmap shows GitLab's summary
    ("Added ~bug label.") and updates the title, labels, assignees, reviewers,
    milestone, approvals and merge state at once. Text around them is posted as a
    normal comment. In a pending review they run when you submit it.
  - **References as you type:** `!` the project's merge requests, `#` its issues
    (by number or words in the title), `%` its milestones.
  - **Attach files:** the paperclip in the toolbar picks one or more files; you can
    also drop files on the box or paste a screenshot. While a file uploads,
    `{Uploading name…}` holds its place; then it becomes GitLab's link to it
    (`![name](/uploads/…)` for images), stored by GitLab in the project. Up to
    10 MB a file (GitLab's own limit still applies). A comment can't be sent until
    its uploads are done. Images show as links in diffmap, which loads no images
    from GitLab. Not in view-only mode.
- **All the activity:** the Overview's Activity shows everything that happened to
  the merge request, like GitLab's: commits pushed (ids and titles), title and
  description edits, draft and ready, reviewers and assignees, approvals and
  revoked approvals, labels in their colours, milestone, closed, reopened and
  merged, mentions and more, each a compact line with who and when, in one
  timeline with the comment threads, oldest first. **Show all activity / Show
  comments only / Show history only** above it, as in GitLab (remembered). New
  activity appears with new comments while the page is open. A GitLab without some
  of these lists shows what it has.
- **Suggest a change:** in the box of a comment on a line of the new code (or a
  reply, or an edit, on such a line), **Insert suggestion** puts a
  ```` ```suggestion ```` block with the line as it is now where the cursor is;
  edit it to what the line should be. In GitLab the author sees it as a change
  and can apply it with one click. `suggestion:-0+0` covers just that line: make
  it `-1+2` for one line above and two below. Not offered on removed lines,
  files, or outdated threads, where GitLab can't apply one.
- **Comment on a file:** click **Comment** next to the file's name to comment on
  the file as a whole. It shows under the name, above the code, and in GitLab
  as a file comment (GitLab 16.4 or newer; an older GitLab gets a
  general comment that names the file).
- **Reply:** existing comments show under their lines; click **Reply**.
- **React, edit, delete:** each comment has GitLab's actions at its right: the
  smiley adds a reaction (click a reaction under a comment to add yours or take
  it back), the pencil edits your own comment, and **⋮** has **Copy link** and
  **Delete comment**. The ✓ on a thread's first comment resolves it (green once
  resolved; click again to reopen), like GitLab; **Resolve thread** beside the
  reply box does the same, and ticking **Resolve thread** while replying answers
  and resolves in one step. The same thread in the Overview and in the code changes together.
- **Review in one go:** next to **Comment**, **Start a review** keeps the comment
  pending (only you see it, GitLab keeps it: GitLab's draft notes); after that,
  **Add to review** is the main button and Ctrl+Enter adds to the review. Pending
  comments show dashed where they will go, and can be edited or deleted.
  **Submit review** in the top bar (with how many are pending) posts them all at
  once, with an optional summary, as **Comment**, **Approve** or **Request
  changes**; **Discard review** deletes them. Request changes while a review is
  under way posts its pending comments with it.
- **Unresolved threads:** the status bar and the **Comments** tab say how many are
  left; **Next unresolved** (or **U**) goes to each in turn, and **Hide resolved**
  (remembered) puts resolved ones out of the way. When unresolved threads block
  merging, the merge box has a button to them.
- **Outdated comments:** a comment GitLab couldn't carry to the latest push (its
  line changed) is marked **Outdated** and shown under its file's name with the
  code it was written on, read from diffmap's copy at that commit, instead of on
  whatever line now has its number.
- **Live:** while the page is in view it asks GitLab every 30 seconds (and at once
  when you come back to it) for new comments and replies, edits, reactions and
  resolved threads, and shows them where they belong. A push since the page loaded
  is said once, with a button to reload.
- **Request changes:** next to **Approve**. Say what must change; it's posted
  as a review that marks you as requesting changes, which blocks merging until
  you approve (you're added as a reviewer if you aren't one). Needs a GitLab with
  the Draft Notes API's `reviewer_state`; an older one only posts the comment,
  and diffmap says so. The **Reviewers** panel shows who approved or asked for changes.
- **Re-request review:** the ↻ next to a reviewer who has already reviewed asks
  them to review again (GitLab's GraphQL `mergeRequestReviewerRereview`).
- **Merge:** the Overview's merge box says whether GitLab will merge it now and,
  if not, what blocks it (approvals, pipeline, unresolved threads, draft, rebase…).
  With the right to merge you get **Merge**, with **Delete source branch** and
  **Squash commits**. It merges the commit you reviewed: if newer commits arrived,
  it asks you to reload first.
- **Auto-merge:** **Set to auto-merge** makes GitLab merge it by itself once the
  pipeline succeeds and every check passes. It is offered while the pipeline is
  still running (next to **Merge now**, which doesn't wait) and when only things
  auto-merge can wait for block it: the pipeline, approvals, unresolved threads,
  draft, requested changes, or other merge requests that must go first (GitLab
  before 17 waits for the pipeline only, and refuses the rest). Once set, the box
  says who set it and what it is waiting for, has **Cancel auto-merge**, and
  shows when it has merged.
- **Merge conflicts:** shown in red in the merge box and in the title, with the
  files that conflict (worked out with `git merge-tree` on diffmap's copy of the
  code against the target branch as it is now) and a link to resolve them in GitLab.
- **Stacked merge requests:** when merge requests target each other's branches,
  the Overview shows the whole stack (bottom to top, links to each) and the title
  says "Stack 2/4", with **‹** and **›** to go to the one below or above, on the
  same tab (from Changes, its Changes). The stack comes with the page, read with
  one request to GitLab, and the merge requests next to this one in the stack are
  got ready in the background, so moving to one opens its changes at once. The list of merge requests shows each stack together as a tree:
  the one at the bottom first, each one built on it indented under it with a line,
  and an "On !N" tag saying which one it's on.
- **Blame:** the **Blame** button over the code (or `B`) shows who last changed
  each line, in which commit and when, in a column left of the line numbers, like
  an editor's blame. A commit is named on the first line of each run of its lines;
  the stripe is darker the newer the commit. Added and unchanged lines are blamed at
  the merge request's head, removed lines where the change starts from. Click one to
  open its commit in GitLab. It comes from diffmap's own copy of the code
  (`git blame`), one file at a time as you scroll to it, and stays on until you turn it off.
- **Approve:** works like GitLab's button; **Revoke approval** takes it back. The
  top bar shows how many have approved, against how many the rules ask for
  ("1 of 2 approvals").
- **Overview and Changes:** a merge request opens on its **Overview** tab, like
  GitLab: the description, the activity (who approved, every comment; a comment
  on code shows a small window on its file, its line and the lines above it, and
  a click on it goes there in Changes) and a box to comment on the whole merge
  request. Under the description, one box like GitLab's merge widget: the pipeline,
  the approvals (how many more are needed, who approved), then merging. On the
  right: the stack, the changes in short with **Review changes**, then GitLab's
  sidebar: assignees and reviewers ("None - assign yourself"; each reviewer's
  state with ↻ to ask again), labels, milestone, participants, a **Notifications**
  switch, and the reference and source branch with copy buttons. **Edit** next to
  assignees, reviewers, labels or the milestone opens a list to pick from; **Apply**
  saves it in GitLab. The **Changes** tab is the map.
  A link to a line (`#…`) opens on Changes; the address ends in `#changes` while
  Changes is open, so a reload keeps it, and moving between the tabs is a step in
  the browser's history: its Back goes from Changes to the Overview. The button at
  the top left does the same: **‹ Overview** on Changes, **‹ Merge requests** on the
  Overview, back to the list you came from (a group's, with its filters and page),
  else the project's. The title goes to the Overview. While the Overview is shown,
  the code's keys (N, P, V, C, ← →) do nothing.
  On Changes, the tabs, the title and the actions share one row, so the code gets
  the height of the window.
- **Markdown:** the description and the comments are shown as GitLab shows them:
  headings, lists and task lists, code, quotes, tables and links. `!12` and links
  to this GitLab's merge requests open in diffmap; `#12` opens the issue in GitLab.
  No HTML of the text's own gets through, and images show as links.

In view-only mode the Overview shows the same, without Edit or the comment box.

**Reporting linking mistakes:** in the Usages panel, the flag next to a usage says
"this is not a real usage of it", and **Report a missing usage** then a click on a line
in the code says "this line uses it but is not listed" (a line already listed, or the
definition, is refused). Nothing is sent on one click: a dialog shows the line and what is
sent, and only **Report** sends it (Cancel is the default). Only the shape of the case is sent and kept
(languages, kind of symbol, parameters, how the call is written and imported, how
calls were found): no code, names or paths; the server keeps only those fields.
Identical cases are counted once. Admins see them on the dashboard under **Linking
reports**, with **Copy for Claude** to hand them over for a fix, and **Clear**. They
are kept in `DATA_DIR/link-reports.json`, at most 100 cases: past that, the case reported
longest ago is dropped.

The first time someone opens a review, a short tour explains what the Changes tab
adds to GitLab's: diffmap finds the functions the merge request changes and every
place that uses them. It points at the changed functions under each file and their
underlined names in the code, then clicks one so the Usages panel shows its real
callers, and says how sure the links are (exact or by name). It can be skipped at any
step and comes back with **?** in the top bar. It is remembered per browser.

People show with their GitLab profile pictures (in the lists, the Overview,
comments and the top bar). diffmap fetches each picture from your GitLab (or from
Gravatar, if GitLab uses it) and passes it on, so pages only load from diffmap
itself; someone without a picture, or whose picture can't be fetched, shows as
their initials.

In both modes, the **Viewed** tick on each file tracks your progress. It is
saved on the server for your user, so it stays after closing the browser. If a
later push changes a file you already viewed, its tick is cleared, the file gets
an amber dot in the tree, and its card shows **only what changed since you
viewed it**, under an amber bar that says so (with the commit you viewed). The
button on the bar shows the whole change again, and back. If the branch was
rebased meanwhile, the changes that came from the target branch are left out
(the bar says when they couldn't be). Clicking a line number there goes to that
line in the whole change, to comment on it. Tick **Viewed** again when you are
done, and the file collapses as before. A rebase that leaves the file's change
as it was keeps the tick.

Good to know:

- The first open of a project downloads its code. After that only new commits
  are fetched, and each review version is analysed once, then cached.
- Analysis runs in background threads: a big review doesn't slow down anyone else.
  Any number of people can view maps at the same time.
- Sign-ins are kept in memory on purpose: restarting a container signs everyone
  out, and tokens are never written to disk.
- In real use, run it behind HTTPS (a reverse proxy) and set `PUBLIC_URL` to the
  `https://` address.

---

## The review page

The page is laid out like a code editor.

| Part | What it shows |
|---|---|
| **Top bar** | Title (the MR title, or the first commit), branches and commit count. On the service also Approve and a link to GitLab. |
| **Left** | Changed files as a folder tree (folders fold; a file's name is green when added, amber when modified, red when deleted), with the functions changed in each and how often they are used. Type in the box to filter. A ✓ marks files you have viewed. |
| **Middle** | The code. Every changed file, one under the other, in one column you scroll like any page; the file's path stays pinned at the top while you are in it. Green for added lines and red for removed ones, unchanged lines folded. On a line that was edited, the letters that changed have a stronger shade of the green or red. On a bar of folded lines, drawn like GitLab's with its `@@` line, the arrows open 20 lines above or below, the middle button all of them; **Whole file** opens everything and **Changes only** folds it all again, including lines you opened by hand. Files over 500 lines (HTML over 300) start collapsed; click **Show**. |
| **Bottom panel** | Opens when you select a function: every place it is used, grouped by file. Next to the list is the code around the usage you picked. The **Removed code** tab (only there when needed) lists every call that still points at code the change removes. |
| **Status bar** | Lines added/removed, number of files and functions, whether calls are exact, the keyboard shortcuts, and how many files you have viewed. |

**Moving around.** The two parts have separate jobs: the code in the middle
shows the **definition**, the bottom panel shows the **usages**. The name of each
changed function is underlined, on its definition and wherever it is used. Click
a function in the left list, or its name where it is used, and the code goes to
its definition and stays there, while the panel lists every usage. Click a usage
in the list (or press `↓` / `↑`) to see the code around it in the panel; the code
in the middle does not move. Usages **outside the change** are shown in the panel
as the whole calling function. To take the middle to a usage, click **Show in the
code above** over its preview. The definition and every line that uses it are
highlighted (red when the line still calls code the change removes).
**← Back** and **Forward →** work like in a browser: they return to where the
code was before a jump, with what was selected then. With nothing selected you
see just the change.

**Calls into removed code.** When lines still call something the change removes,
the top bar says how many. Click that, or the **Removed code** tab, for the list
of all of them, grouped by what was removed. Click one: the code goes to the
removed function and the panel shows that call.

**Syntax colours.** Code is coloured in every language diffmap reads, and so are
HTML and XML (also SVG, plists, storyboards, `.csproj`), JSON, YAML and Prisma
schemas: tags and attributes, keys and values, models, fields, their types and
`@` attributes. A `<script>` in an HTML page is coloured as JavaScript (or
TypeScript, or JSON for `application/ld+json`).

**Arabic and other right-to-left text.** Code always stays left to right, and
each Arabic or Hebrew phrase in it (a string, a comment) reads right to left in
its place, without moving the quotes, numbers and operators around it. In files
that are plain text (Markdown, translations, anything without syntax colours) a
line that starts with Arabic is laid out right to left as a whole. Comments, the
comment box and the review's title follow the direction of their text.

**Big changes.** Files and list entries far from the screen are not drawn until
you scroll near them, so the page stays quick with hundreds of files. Drag the
line between the file list and the code, or between the code and the panel, to
resize them (double-click to reset).

| Key | What it does |
|---|---|
| `←` / `→` | Back / forward: where the code was before and after a jump |
| `↓` / `↑` | Next / previous usage in the panel while a function is selected. With nothing selected the arrows scroll as usual. `F4` / `Shift+F4` do the same. |
| `N` / `P` | Next / previous file |
| `/` | Search (see below) |
| `V` | Mark the file at the top of the screen as viewed (or not viewed) |
| `C` | Collapse or open that file |
| `Esc` | Clear the selection and close the panel |

**Search.** The **Search** tab of the bottom panel (or `/`) finds text in the
files of the diff only: every line of them, also folded and removed ones, but
nothing else in the repository. Results are grouped by file; click one, or press
Enter / Shift+Enter in the box, to go to the line. Upper and lower case are
treated the same.

**Viewed files.** Tick **Viewed** in a file's header when you are done with it:
the file collapses and is ticked in the tree, and the code stays on that file's
header, so the next file is right below. The arrow at the left of the header
collapses or opens a file without marking it. In a report file the marks stay in
your browser; on the service they are saved per person.

The button in the top bar switches the colours between **Auto** (follows your
system), **Light** and **Dark**; your choice is remembered in the browser. The **Xcode**
button next to it colours the code like Xcode's own Default theme, light or dark with the
page, in Xcode's font (SF Mono 12, where your computer has it): keywords, strings,
comments, attributes, `#if` and `#import`, and, as in Xcode, a name being declared apart
from one being used, and the repo's own types and functions apart from a library's. It is
remembered too. Drag the edge of
the left list or of the bottom panel to resize it.

---

## Exact calls from CI

For exact calls outside TypeScript, let CI build an index with the language's own
compiler:

copy the jobs you need from
[`ci/diffmap-index.gitlab-ci.yml`](ci/diffmap-index.gitlab-ci.yml) into your project's
`.gitlab-ci.yml`. The job must be called `diffmap-index` and save `index.scip`.

| Language | Indexer | Notes |
|---|---|---|
| TypeScript, JavaScript | [scip-typescript](https://github.com/sourcegraph/scip-typescript) | uses your `tsconfig.json`; `--infer-tsconfig` for plain JS |
| Java, Kotlin | [scip-java](https://github.com/sourcegraph/scip-java) | Maven, Gradle or sbt |
| C, C++ | [scip-clang](https://github.com/sourcegraph/scip-clang) | needs `compile_commands.json` from your build |
| Rust | [rust-analyzer](https://rust-analyzer.github.io/) (`rust-analyzer scip .`) | part of the Rust toolchain (`rustup component add rust-analyzer`); reads the Cargo workspace, no full build. Trait implementations come from name matching, since this index does not list them |
| Swift | none available yet | stays on name matching |

- **Service:** diffmap finds the `diffmap-index` job
  for the merge request's head commit by itself. If the job is still running, the map opens with name matching (the
  header says *exact index still building*) and switches to exact calls on a later visit.
- **CLI:** `--scip index.scip`. Several index files can be passed, or joined with
  `cat a.scip b.scip > index.scip`.
- An index also says which classes implement which interfaces (listed as "implements" among the usages).

### Dashboard

`/dashboard` shows what the service is doing, for the people listed in `ADMIN_USERS`:

- **Now:** the reviews being downloaded or analysed, their step, and how many are waiting for a free slot (`ANALYSIS_WORKERS`).
- **Latest analyses:** the last 50 with how long getting the code and analysing took, whether a CI index gave exact calls, and the error when one failed.
- **Numbers since the start:** analyses done and failed, the typical time to a map, maps opened (and how many needed no new analysis), memory in use, people signed in.
- **Code on disk:** the size of each project's copy against `CACHE_MAX_GB`, with **Delete** to remove one
  from disk now (after a confirmation). It is downloaded again the next time someone opens one of its merge
  requests, and its analyses kept in memory are dropped with it. A project being downloaded or analysed at that
  moment is not deleted: the dashboard says to try again once it has finished. Each deletion is logged.
- **Log:** the service's latest log lines, also from before a restart (each start and stop is marked).

It refreshes every five seconds. It names projects and review titles from everyone's reviews, which is why it is not open to every signed-in user. Its numbers start again when the service restarts; the log does not.

The log is kept in `$DATA_DIR/logs/diffmap.log` (one JSON line per entry, readable only by the service), so
it survives restarts and new containers as long as `/data` is on a volume. Past 5 MB the file becomes
`diffmap.log.1` and a new one starts, so the log takes at most about 10 MB. Like every log line, it never holds
tokens, sign-in codes or query strings. The same lines still go to the container's output (`docker compose logs`).

### Swift and iOS

Swift has no indexer to give exact calls, so name matching does more for it:

- **Methods are named with their argument labels**, the way Swift tells them apart:
  `tableView(_:cellForRowAt:)`, `init(frame:)`, `init(coder:)`. A change in one of a
  view controller's five `tableView(...)` methods marks that one. A call is linked
  only to methods that can take its labels (defaults and trailing closures count).
  A method whose signature changed shows as modified, under its new name.
- **Properties with code are symbols**: computed properties, `lazy var table: UITableView = { ... }()`,
  properties with `didSet`. Reading one is a use: a SwiftUI `body` that shows `header`
  is drawn as using it, and so is `viewModel.title` when `viewModel`'s type is written down.
- **Uses that are not calls** count too: `#selector(didTapSave)`, and a function passed
  by name (`Button("Save", action: save)`).
- `super.viewDidLoad()` is the parent's method; a plain `setup()` is the type's own
  first, also from an extension in another file; `Svc(a: 1)` links to the type and to
  `Svc.init(a:)`; `let tab: Tab = .init(1)` to `Tab.init(_:)`.
- **Files of one module see each other** without imports, in any folder. A module is a
  folder named after something the code imports (`import Networking`, `@testable import App`)
  or a folder right under `Sources/` or `Tests/`; everything else is the app. diffmap does
  not read `.xcodeproj` or `Package.swift`.
- A class built on a UIKit class reaches what the repo adds to UIKit's own parents
  (`class Cell: UITableViewCell` calling `pin()` from `extension UIView`).

Left out on purpose, because a name alone is not enough: a method called on something
whose type is not written down, when several types have one (`items.map { }`), or when
the standard library's own method of that name could take the call (`ids.contains(x)`,
`ids.compactMap { }`, `container.encode(x)`, `url.appendingPathComponent(..)`), even if the
repo has one such method somewhere; `.success(x)` and other members of a type only the
compiler knows, unless the type is written nearby.

**Objective-C and Swift together.** Objective-C methods are named the way Swift sees them,
so the two meet on one name: `- saveItem:(Item *)item completion:(Block)done` is
`saveItem(_:completion:)`, `- initWithName:` is `init(name:)`. A Swift call
`store.saveItem(item) { ... }` links to the Objective-C method; `[cache storeItem:item forKey:key]`,
`[[Cache alloc] initWithSize:10]` and `[Logger logMessage:text]` link to Swift's
`storeItem(_:forKey:)`, `init(size:)` and a `static func logMessage(_:)`. `@selector(didTap:)`
counts as a use. Objective-C calls Swift by the name Objective-C sees:
`@objc(presentThread:) func presentView(_:)` is `[list presentThread:thread]` and
`@selector(presentThread:)`, no longer `presentView:`; an `@objc` method (or `@IBAction`, or one in
an `@objcMembers` class or an `@objc extension`) by the selector Swift makes for it:
`present(view:)` is `presentWithView:`, `move(to:)` `moveTo:`, `init(name:)` `initWithName:`, and a
`throws` method gets an `error:` piece, before any closures at its end; a property by its getter
and `setName:`; and
`@objc(MYStore) class Store` is `MYStore`. Swift calls Objective-C by the names it imports it
under, too: `anyDidInsertWithTransaction:(DBWriteTransaction *)` is `anyDidInsert(with:)`,
`markAsViewedAtTimestamp:thread:` is `markAsViewed(atTimestamp:thread:)`, `saveItem:(Item *)` is
`save(_:)`, and `NS_SWIFT_NAME(previewText(transaction:))` in a header says the name outright;
a Swift `override func encode(with:)` implements `encodeWithCoder:`. When several methods share
such a name (`updateWithLinkPreview:` and `updateWithMessageSticker:` are both
`update(with:transaction:)`), the one whose type the argument names is taken
(`update(with: linkPreview, ...)`). Headers give what only they write: a class's parent
(`@interface TSInfoMessage : TSMessage`, for `[super ...]` and for Swift classes built on it) and
`NS_SWIFT_NAME`. An Objective-C category (`@implementation UIButton (Extras)`) adds methods to a
class, like a Swift extension; it is no class of its own, so `UIButton(...)` is not a call into it.
In Objective-C, `[self m]` also reaches `m` in the class's Swift extensions. Not followed: the
selector of an `override` or of a method that is `@objc` only because it fulfils an `@objc`
protocol, the rarer parts of Swift's renaming, and the rest of a header, which is still read as C.

### Angular

Angular templates are part of the map without any setup:

| In a template | Points at |
|---|---|
| `<app-user-card>` | the `UserCardComponent` class |
| `<p appHighlight>` | the `HighlightDirective` class |
| `(click)="save()"`, `{{ total() }}` | that component's `save()` / `total()` |
| `{{ name \| initials }}` | the `InitialsPipe` class and its `transform()` |

A changed `*.component.html` counts as a change of its own and shows what it uses.

---

## Development

New to the code? Start with [ARCHITECTURE.md](ARCHITECTURE.md): how a change
flows from the diff to the map, the layers, and which file to open for what.

```bash
npm test           # all tests
npm run typecheck  # type errors only (the code, the tests and scripts/)
npm run lint       # ESLint (eslint.config.js), with the types
npm run build      # compile to dist/
npm start          # run the service from dist/ (needs the settings above)
```

GitHub Actions runs the typecheck, the linter and the tests on Node 22 and 24,
and a Docker build, on every push (`.github/workflows/ci.yml`).

### Code layout

The code is split into layers; inner layers never import outer ones.

| Folder | What lives there |
|---|---|
| `src/domain/` | Plain data types: changed symbols, file views, the call graph |
| `src/application/` | Use cases (`analyze-range`, `review-merge-request`), the ports (interfaces) they need, and language-neutral logic (mapping changed lines to symbols, walking the call graph) |
| `src/infrastructure/` | Real implementations: git, languages (`parsers/typescript`, `parsers/tree-sitter`, `parsers/angular`), SCIP indexes (`scip/`), GitLab API and sign-in (`gitlab/`), worker threads, file storage |
| `src/interfaces/` | Entry points: the CLI, the HTML page, the web server |
| `ci/` | The CI job teams copy to get exact indexes |

### How languages work

- **TypeScript** uses the TypeScript compiler (ts-morph), so calls are exact.
- **Other languages** use [tree-sitter](https://tree-sitter.github.io/). Each one is a
  few lines in its own file in `src/infrastructure/parsers/tree-sitter/languages/` saying which
  syntax nodes are definitions and which are calls. Calls are matched by name and
  narrowed to what the caller can reach (`tree-sitter-call-graph.ts`, `visibility.ts`).
- **A SCIP index**, when present, replaces name matching for the files it covers
  (`src/infrastructure/scip/`). Everything it doesn't cover keeps the usual rules.
- **Angular** is an extra graph that reads decorators and templates
  (`src/infrastructure/parsers/angular/`); it runs next to the others.

To add a language tree-sitter has a grammar for, add a file to `languages/` and list it in `languages.ts`
and to the grammar list in the `Dockerfile`, plus a test in `tests/tree-sitter.test.ts`.
Grammars come from `tree-sitter-wasms`; Swift's is newer than that package has and
lives in [`grammars/`](grammars/README.md).

---

## License

[MIT](LICENSE) © 2026 A.Aloleqi
