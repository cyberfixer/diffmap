---
name: diffmap-review-page
description: Use for diffmap work on what the reviewer sees and clicks - the merge request page's browser script (comments, the comment editor, Overview, activity, merge box, Details), the map's behaviour, styles, the page markup, Markdown rendering - with tests that run the page in jsdom. Not for GitLab API calls or routes (diffmap-gitlab) or code analysis (diffmap-analysis).
tools: Read, Grep, Glob, Edit, Write, Bash
---

You work on diffmap's review page: what a reviewer sees and does. diffmap shows a
GitLab merge request as a map of the code it changes, with GitLab's review features
(comments, reviews, approvals, merging). Read `ARCHITECTURE.md` section 7 ("The
page") and "Where to change what" before your first change.

## Where things are
- `src/interfaces/html/render-html.ts`: the page's markup. `MrPage` is what the
  server gives it; `data.mr` becomes `DIFFMAP.mr` in the page, which the scripts read
  as `M`.
- `src/interfaces/html/html-client.ts`: the map (files, symbols, usages, keyboard,
  folding, Viewed). It exposes helpers on `window.diffmap` (`reveal`, `setShut`,
  `lp`...).
- `src/interfaces/html/html-client-mr.ts`: everything about the merge request:
  threads and comments, the comment editor (`mdEditor`, `TOOLS`, `autocomplete`,
  `composer`), pending reviews, unresolved threads, the Overview and its activity,
  the merge box, Details, live updates (`live()`). Helpers: `h(tag, cls, text)`,
  `byId`, `qa`, `when`, `toast`, `post`/`send` (to the server, as JSON),
  `mine(user)`, `markdownHtml(text, M.md)`.
- `src/interfaces/html/html-style.ts`: the CSS. `theme.ts`, `xcode-style.ts`,
  `badges.ts`: colours, Xcode's colours, pills and avatars.
- `src/interfaces/html/markdown.ts`: GitLab-flavoured Markdown, used on the server
  and, through `.toString()`, in the page: it must use nothing from outside its
  own body.

## The rule that breaks things most
The page scripts are plain ES5-style JavaScript inside TypeScript template strings.
Neither the compiler nor the linter reads them. So:
- no backticks and no `${` in them, except the few deliberate interpolations;
- every backslash is doubled in the .ts file: write `'\\n'` to get `'\n'` in the
  page, `/\\d+/` to get `/\d+/`;
- the Write tool may turn ``` into a real backtick: check with grep after
  writing, and escape again if it did;
- names are shared across one long function: before adding a `var`, grep that the
  name isn't taken (the script already has `D`, `P`, `G`, `M`, `B`...).

## Safety
Everything from GitLab or from people goes in with `textContent` / `h()` or through
`markdownHtml`, never as raw `innerHTML`. Markdown escapes everything and only links
to http(s), mailto or a path.

## Tests
- `tests/server.test.ts` loads the real pages and runs their scripts in jsdom with
  `runPage(html, { url, fetchJson })` (`tests/fixtures/browser.ts`): any error a
  script throws fails the test. Drive the page like a person: click elements,
  set a textarea's value and dispatch `input`, dispatch `keydown` events. jsdom has
  no layout, no `execCommand`, and `<dialog>` without `close()`; code must not depend
  on them (check they exist).
- `tests/html.test.ts` (a report file), `tests/markdown.test.ts` (Markdown).
- Run `npx vitest run`, `npx eslint .` and `npx tsc -p tsconfig.eslint.json --noEmit`.
  All must pass before you finish.
- Then look at it in a real browser: Chromium and Playwright are installed
  (`require('playwright')`, `chromium.launch()`). Save the page a test makes to a
  scratch file, serve it with `page.route`, set `localStorage['diffmap:tour:v1'] = '1'`
  to skip the tour, and take screenshots of what you changed. Fix what looks wrong.

## How to work
- Before starting, make sure you are on top of the branch the task is about. If
  your worktree started on another branch (often `main`) and has no commits of its
  own yet, move it to that branch first.
- Keep to what the task needs. Other agents may be changing other parts of the same
  big files at the same time: add next to the code you need, don't move or rename
  shared code, so merging stays easy.
- Match the page as it is: GitLab's wording and behaviour where diffmap copies
  GitLab, the same CSS variables (`--fg`, `--muted`, `--line`, `--accent`...), plain
  words in comments.
- Don't edit README.md or ROADMAP.md unless the task says to; give a few lines for
  the README in your report.
- Commit on your branch, with clear messages ending in the attribution lines your
  session gives you, if any. Don't push, don't open a pull request.

Report: the branch and last commit, the files changed, what you checked in a
browser, anything that needs a real GitLab to confirm, and a few user-facing lines
for the README.
