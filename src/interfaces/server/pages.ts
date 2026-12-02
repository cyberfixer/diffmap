import {
  formatBytes,
  type MergeRequestOrder,
  type MergeRequestState,
  type MergeRequestSummary,
  type ProjectOrder,
  type UserRef,
  type Page,
  type Person,
  type ProjectSummary,
} from "../../application/ports/merge-request.port.js";
import type { PreparingStatus } from "../../application/use-cases/review-merge-request.js";
import type { FolderSummary, FolderView } from "../../application/project-tree.js";
import { THEME_BOOT, THEME_BUTTON } from "../html/theme.js";
import { BADGE_SCRIPT, BADGE_STYLE, avatarHtml, labelPill } from "../html/badges.js";
import type { HostProfile } from "./host-profile.js";

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const DARK = "--bg:#141413; --panel:#1B1B19; --side:#171715; --line:#2C2B28; --line-strong:#45443F; --fg:#ECEBE6; --muted:#A3A199; --hover:#282724; --accent:#7AA2F7; --err:#F28B82;";

const LOGO = `<svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="6" r="2.5"></circle><circle cx="19" cy="6" r="2.5"></circle><circle cx="12" cy="18" r="2.5"></circle><path d="M7.5 6h9M6.5 8.2l4.2 7.6M17.5 8.2l-4.2 7.6"></path></svg>`;

/** A small centred page in the same look as the report. */
export function shell(title: string, body: string, maxWidth = 520, align: "center" | "top" = "center"): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<script>${THEME_BOOT}</script>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400&amp;family=IBM+Plex+Sans:wght@400;500;600&amp;display=swap">
<style>
  :root { --bg:#F6F6F3; --panel:#FFFFFF; --side:#FAFAF7; --line:#E4E3DD; --line-strong:#C9C8C1; --fg:#1C1C1A; --muted:#66655F; --hover:#EDECE7; --accent:#2457C5; --err:#8E1B12; }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) { ${DARK} }
  }
  :root[data-theme="dark"] { ${DARK} }
  :root { color-scheme: light dark; }
  :root[data-theme="light"] { color-scheme: light; }
  :root[data-theme="dark"] { color-scheme: dark; }
  * { box-sizing:border-box; }
  body { margin:0; min-height:100vh; display:flex; align-items:${align === "top" ? "flex-start" : "center"}; justify-content:center; padding:24px 16px;
         background:var(--bg); color:var(--fg); font:14px/1.5 'IBM Plex Sans', system-ui, sans-serif; }
  /* The same window look as the review page: a title bar on top of a plain panel. */
  main { width:100%; max-width:${maxWidth}px; background:var(--panel); border:1px solid var(--line-strong); border-radius:8px; overflow:hidden; }
  .brand { display:flex; align-items:center; gap:8px; min-height:44px; padding:6px 10px 6px 16px; font-weight:600; font-size:14px;
           background:var(--side); border-bottom:1px solid var(--line); }
  .brand svg { width:20px; height:20px; }
  .brand .home { display:inline-flex; align-items:center; gap:8px; color:inherit; text-decoration:none; }
  .brand .theme { margin-left:auto; display:inline-flex; align-items:center; gap:6px; min-height:30px; padding:0 9px;
                  border:1px solid var(--line-strong); border-radius:6px; background:var(--panel); color:var(--muted);
                  font:13px 'IBM Plex Sans', system-ui, sans-serif; font-weight:400; cursor:pointer; }
  .brand .theme:hover { background:var(--hover); }
  .brand .theme svg { width:15px; height:15px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }
  .body { padding:24px 24px 28px; }
  h1 { font-size:18px; line-height:1.3; margin:0 0 8px; text-wrap:balance; }
  p { margin:0 0 16px; color:var(--muted); }
  label { display:block; font-size:12px; font-weight:600; margin-bottom:6px; }
  input { width:100%; min-height:38px; padding:0 10px; border:1px solid var(--line-strong); border-radius:6px;
          background:var(--bg); color:var(--fg); font:13px 'IBM Plex Mono', ui-monospace, monospace; }
  .btn { display:inline-flex; align-items:center; justify-content:center; min-height:38px; padding:0 16px; margin-top:14px;
         border:1px solid var(--fg); border-radius:6px; background:var(--fg); color:var(--panel); font:inherit; font-weight:500;
         text-decoration:none; cursor:pointer; }
  .btn:hover { opacity:.9; }
  .btn:focus-visible, input:focus-visible, .theme:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  .foot { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:6px 16px; margin:24px -24px -28px; padding:8px 24px;
          background:var(--side); border-top:1px solid var(--line); font-size:12px; color:var(--muted); }
  .foot form { margin:0; }
  .foot button { border:0; background:none; color:var(--accent); font:inherit; cursor:pointer; padding:0; }
  code { font-family:'IBM Plex Mono', ui-monospace, monospace; font-size:12.5px; overflow-wrap:anywhere; }
  .err { color:var(--err); }
  a { color:var(--accent); }
${align === "top" ? LIST_STYLE + BADGE_STYLE : ""}
</style>
</head>
<body><main><div class="brand"><a class="home" href="/" title="All projects">${LOGO}<span>diffmap</span></a>${THEME_BUTTON}</div><div class="body">${body}</div></main></body>
</html>`;
}

export function signInPage(host: HostProfile, returnTo: string, mode: "full" | "view" = "full", error = ""): string {
  if (mode === "full") {
    return shell(
      "Sign in · diffmap",
      `<h1>Review ${host.reviewName}s as a map</h1>
<p>Sign in with your ${host.name} account at <code>${esc(host.url)}</code>. diffmap only sees what you can see in ${host.name}.</p>
<a class="btn" href="/auth/login?returnTo=${encodeURIComponent(returnTo)}">Sign in with ${host.name}</a>`
    );
  }
  // View mode: no OAuth application; each person uses their own read-only token.
  return shell(
    "Sign in · diffmap",
    `<h1>Review ${host.reviewName}s as a map</h1>
<p>This diffmap is <b>view-only</b>. Sign in with a ${host.name} access token of your own; diffmap only sees what you can see in ${host.name}.</p>
<ol style="margin:0 0 16px; padding-left:20px; color:var(--muted)">
  <li><a href="${esc(host.token.createUrl)}" target="_blank" rel="noopener">Create a token in ${host.name}</a> (${esc(host.token.howTo)}).</li>
  <li>Paste it here. It stays in diffmap's memory only and is forgotten when you sign out.</li>
</ol>
<form method="post" action="/auth/token">
  <input type="hidden" name="returnTo" value="${esc(returnTo)}">
  <label for="t">${host.name} access token</label>
  <input id="t" name="token" type="password" required autocomplete="off" spellcheck="false" autofocus>
  ${error ? `<p class="err" style="margin:10px 0 0">${esc(error)}</p>` : ""}
  <button class="btn" type="submit">Sign in</button>
</form>`
  );
}

/** The style of the list pages (projects, merge requests). */
const LIST_STYLE = `
  .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
  .search { display:flex; gap:8px; margin:0 0 16px; }
  .search .btn { margin-top:0; flex:none; }
  .search input { font:14px 'IBM Plex Sans', system-ui, sans-serif; }
  .crumbs { font-size:13px; color:var(--muted); overflow-wrap:anywhere; }
  .nav { display:flex; align-items:center; gap:6px 12px; flex-wrap:wrap; margin:0 0 10px; }
  .back { display:inline-flex; align-items:center; gap:2px; min-height:28px; padding:0 10px 0 6px; border:1px solid var(--line-strong);
          border-radius:6px; color:var(--fg); text-decoration:none; font-size:13px; }
  .back:hover { background:var(--hover); }
  .back:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  .back svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
  .crumbs a { text-decoration:none; }
  .crumbs a:hover { text-decoration:underline; }
  .list { list-style:none; margin:0; padding:0; border:1px solid var(--line); border-radius:6px; overflow:hidden; }
  .list li + li { border-top:1px solid var(--line); }
  .row { display:flex; align-items:center; gap:16px; padding:10px 14px; color:inherit; text-decoration:none; min-height:56px; }
  a.row:hover { background:var(--hover); }
  a.row:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
  .row.off { color:var(--muted); }
  .row .ic { flex:none; width:32px; height:32px; display:flex; align-items:center; justify-content:center; border-radius:6px;
             background:var(--side); border:1px solid var(--line); color:var(--muted); }
  .row .ic svg { width:18px; height:18px; fill:none; stroke:currentColor; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; }
  .row .ic.folder { color:var(--accent); }
  .row .chev { flex:none; color:var(--muted); font-size:16px; line-height:1; }
  .count { margin:14px 0 6px; font-size:12px; font-weight:600; color:var(--muted); text-transform:uppercase; letter-spacing:.04em; }
  .count:first-of-type { margin-top:0; }
  .head { display:flex; align-items:baseline; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:8px; }
  .head a { font-size:13px; text-decoration:none; }
  .head a:hover { text-decoration:underline; }
  .row .main { display:flex; flex-direction:column; gap:2px; min-width:0; flex:1; }
  .row .name { font-weight:500; overflow-wrap:anywhere; }
  .row .sub, .row .desc { font-size:12.5px; color:var(--muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .row .meta { flex:none; font-size:12.5px; color:var(--muted); text-align:right; display:flex; flex-direction:column; align-items:flex-end; gap:2px; }
  .ref { color:var(--muted); font-weight:400; font-family:'IBM Plex Mono', ui-monospace, monospace; font-size:12.5px; }
  .pill { display:inline-block; padding:0 6px; margin-left:6px; border:1px solid var(--line-strong); border-radius:999px;
          font-size:11.5px; font-weight:500; color:var(--muted); vertical-align:1px; white-space:nowrap; }
  .pill.big { border-color:var(--err); color:var(--err); margin-left:0; }
  .notice { padding:10px 12px; border:1px solid var(--err); border-radius:6px; color:var(--err); }
  .tabbar { display:flex; align-items:flex-end; justify-content:space-between; gap:8px 16px; flex-wrap:wrap; margin:0 0 12px; border-bottom:1px solid var(--line); }
  .tabbar .sort { margin-bottom:6px; }
  .foot .me { display:inline-flex; align-items:center; gap:8px; }
  .row .sub .av { margin-right:2px; vertical-align:-4px; }
  .people { display:inline-flex; align-items:center; gap:6px; }
  .people .sep { color:var(--muted); }
  .people .avstack .av { box-shadow:0 0 0 2px var(--panel); }
  a.row:hover .avstack .av { box-shadow:0 0 0 2px var(--hover); }
  .tabs { display:flex; gap:4px; }
  .bar { display:flex; justify-content:flex-end; margin:-6px 0 10px; }
  .sort { display:flex; align-items:center; gap:8px; margin:0; font-size:13px; color:var(--muted); }
  .sort label { margin:0; font-size:13px; font-weight:400; }
  .sort select { min-height:30px; padding:0 8px; border:1px solid var(--line-strong); border-radius:6px; background:var(--panel); color:var(--fg); font:13px 'IBM Plex Sans', system-ui, sans-serif; }
  .sort select:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  .mrs .labels { margin-top:4px; }
  .status { display:inline-flex; align-items:center; gap:10px; min-height:16px; }
  .appr { display:inline-flex; align-items:center; gap:3px; font-size:12.5px; color:var(--muted); }
  .appr.ok { color:var(--pipe-ok); }
  .appr svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:2.2; stroke-linecap:round; stroke-linejoin:round; }
  .tabs a { padding:6px 10px; margin-bottom:-1px; display:block; color:var(--muted); text-decoration:none; border-bottom:2px solid transparent; }
  .tabs a:hover { color:var(--fg); }
  .tabs a[aria-current="page"] { color:var(--fg); font-weight:500; border-bottom-color:var(--accent); }
  .empty { padding:24px 14px; text-align:center; color:var(--muted); border:1px dashed var(--line-strong); border-radius:6px; margin:0; }
  .pager { display:flex; justify-content:space-between; align-items:center; margin-top:12px; font-size:13px; color:var(--muted); }
  .pager a { text-decoration:none; }
  .pager a:hover { text-decoration:underline; }
  @media (max-width:560px) {
    .row { flex-wrap:wrap; gap:4px 12px; }
    .row .main { flex-basis:calc(100% - 44px); }
    .row .chev { display:none; }
    .row .meta { flex-basis:100%; padding-left:44px; flex-direction:row; justify-content:flex-start; gap:8px; text-align:left; }
    .search { flex-direction:column; }
  }`;

/** "5 min ago", "3 days ago": how long ago a time was. */
export function ago(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  const steps: [number, string][] = [[60, "s"], [60, "min"], [24, "h"], [30, "day"], [12, "month"], [Infinity, "year"]];
  let n = s;
  for (const [size, unit] of steps) {
    if (n < size) {
      if (unit === "s") return "just now";
      const plural = n !== 1 && (unit === "day" || unit === "month" || unit === "year") ? "s" : "";
      return `${n} ${unit}${plural} ago`;
    }
    n = Math.floor(n / size);
  }
  return "";
}

/** "Previous" and "Next" links under a list; `href(page)` builds the link of a page. */
function pager(page: Page<unknown>, href: (page: number) => string): string {
  if (page.page <= 1 && !page.hasMore) return "";
  return `<nav class="pager" aria-label="Pages">
  <span>${page.page > 1 ? `<a href="${esc(href(page.page - 1))}" rel="prev">← Previous</a>` : ""}</span>
  <span>Page ${page.page}</span>
  <span>${page.hasMore ? `<a href="${esc(href(page.page + 1))}" rel="next">Next →</a>` : ""}</span>
</nav>`;
}

function footer(user: Person, admin: boolean, extra = ""): string {
  return `<div class="foot"><span class="me">${avatarHtml(user)}<span>Signed in as <b>${esc(user.name)}</b> (@${esc(user.username)})${extra}${admin ? ` · <a href="/dashboard">Dashboard</a>` : ""}</span></span>
<form method="post" action="/auth/logout"><button type="submit">Sign out</button></form></div>`;
}

const FOLDER_ICON = `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.4l2 2h8.6A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"></path></svg>`;
const PROJECT_ICON = `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z"></path><path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3"></path><path d="M9 7h6"></path></svg>`;

/**
 * A back button to the level above, then the breadcrumb links of a group or
 * project path: [‹ Backend]  Projects / Team / Backend / API.
 */
function crumbs(host: HostProfile, parents: { path: string; name: string }[], last?: string): string {
  const links = [`<a href="/">Projects</a>`, ...parents.map((p) => `<a href="${esc(host.groupPathFor(p.path))}"><bdi>${esc(p.name)}</bdi></a>`)];
  if (last) links.push(`<span><bdi>${esc(last)}</bdi></span>`);
  const up = parents.at(-1);
  const [href, label] = up ? [host.groupPathFor(up.path), up.name] : ["/", "Projects"];
  const back = `<a class="back" href="${esc(href)}" title="Back to ${esc(label)}"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"></path></svg><bdi>${esc(label)}</bdi></a>`;
  return `<div class="nav">${back}<nav class="crumbs" aria-label="Breadcrumb">${links.join(" / ")}</nav></div>`;
}

/** The groups above a project, with GitLab's names for them when its full name has them. */
export function projectParents(project: Pick<ProjectSummary, "path" | "name">): { path: string; name: string }[] {
  const parts = project.path.split("/");
  const names = project.name.split(" / ");
  return parts.slice(0, -1).map((part, i) => ({
    path: parts.slice(0, i + 1).join("/"),
    name: names.length === parts.length ? names[i] : part,
  }));
}

export interface ProjectsView {
  user: Person;
  host: HostProfile;
  /** A folder (a group, or the top) to show, one page of it... */
  folder?: FolderView;
  folderPage?: number;
  /** ...or the results of a search. */
  results?: Page<ProjectSummary>;
  search: string;
  order: ProjectOrder;
  /** The size limit in bytes, or null for none; bigger projects are shown but can't be opened. */
  maxRepoBytes: number | null;
  /** True when the person has more projects than diffmap lists at once. */
  truncated?: boolean;
  admin?: boolean;
}

/** How wide the list pages are, in pixels. */
const LIST_WIDTH = 1200;

/** Entries of a folder shown on one page. */
export const FOLDER_PAGE_SIZE = 50;

const PROJECT_ORDERS: [ProjectOrder, string][] = [["name", "Name"], ["activity", "Last activity"]];
const MR_ORDERS: [MergeRequestOrder, string][] = [["updated", "Last updated"], ["created", "Newest"], ["title", "Title"]];

/** A "Sort by" menu that reloads the page in the order picked (and a button without scripts). */
function sortMenu<T extends string>(id: string, options: [T, string][], current: T, keep: Record<string, string>): string {
  const hidden = Object.entries(keep)
    .filter(([, v]) => v)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("");
  return `<form method="get" class="sort">${hidden}<label for="${id}">Sort by</label>
<select id="${id}" name="sort" onchange="this.form.submit()">${options
    .map(([value, name]) => `<option value="${value}"${value === current ? " selected" : ""}>${name}</option>`)
    .join("")}</select><noscript><button type="submit">Sort</button></noscript></form>`;
}

/** The start page and the group pages: groups as folders, then projects, like GitLab. */
export function projectsPage(v: ProjectsView): string {
  const { host } = v;
  const tooBig = (p: ProjectSummary) => v.maxRepoBytes !== null && p.repositoryBytes !== null && p.repositoryBytes > v.maxRepoBytes;
  const projectRow = (p: ProjectSummary, fullPath: boolean): string => {
    const main = `<span class="ic">${PROJECT_ICON}</span><span class="main"><span class="name"><bdi>${esc(fullPath ? p.name : p.name.split(" / ").pop()!)}</bdi></span><span class="sub mono">${esc(p.path)}</span>${
      p.description ? `<span class="desc"><bdi>${esc(p.description)}</bdi></span>` : ""
    }</span>`;
    const size = p.repositoryBytes !== null ? formatBytes(p.repositoryBytes) : "";
    const when = `<span>${esc(ago(p.lastActivityAt))}</span>`;
    if (tooBig(p)) {
      const why = `Its code is ${size}; diffmap opens projects up to ${formatBytes(v.maxRepoBytes!)}.`;
      return `<li class="row off" title="${esc(why)}">${main}<span class="meta"><span class="pill big">Too big · ${esc(size)}</span>${when}</span></li>`;
    }
    // Sizes GitLab didn't send with the list are asked for after the page shows (data-size).
    const sizeEl = size ? `<span>${esc(size)}</span>` : `<span class="size" data-size="${esc(p.path)}"></span>`;
    return `<li><a class="row" href="${esc(host.projectPathFor(p.path))}">${main}<span class="meta">${sizeEl}${when}</span></a></li>`;
  };
  const folderRow = (f: FolderSummary): string => {
    const counts = [
      f.folderCount ? `${f.folderCount} subgroup${f.folderCount === 1 ? "" : "s"}` : "",
      `${f.projectCount} project${f.projectCount === 1 ? "" : "s"}`,
    ].filter(Boolean).join(" · ");
    return `<li><a class="row" href="${esc(host.groupPathFor(f.path))}"><span class="ic folder">${FOLDER_ICON}</span><span class="main"><span class="name"><bdi>${esc(f.name)}</bdi></span><span class="sub mono">${esc(f.path)}</span></span><span class="meta"><span>${esc(counts)}</span><span>${esc(ago(f.lastActivityAt))}</span></span><span class="chev" aria-hidden="true">›</span></a></li>`;
  };

  const searchBox = `<form method="get" action="/" class="search" role="search">
  <label for="q" class="sr">Search projects, or paste a ${host.reviewName} link</label>
  <input id="q" name="q" value="${esc(v.search)}" placeholder="Search all projects, or paste a ${host.name} link" autocomplete="off" spellcheck="false">
  <input type="hidden" name="sort" value="${v.order}">
  <button class="btn" type="submit">Search</button>
</form>`;
  const limit = v.maxRepoBytes !== null ? ` Projects bigger than ${formatBytes(v.maxRepoBytes)} can't be opened.` : "";

  let head: string;
  let body: string;
  let sort: string;
  if (v.results) {
    const r = v.results;
    head = `${crumbs(host, [], "Search")}<h1>Projects matching “${esc(v.search)}”</h1>`;
    sort = sortMenu("sort", PROJECT_ORDERS, v.order, { q: v.search });
    body = r.items.length
      ? `<ul class="list">${r.items.map((p) => projectRow(p, true)).join("")}</ul>`
      : `<p class="empty">No projects match “${esc(v.search)}”.</p>`;
    body += pager(r, (page) => `/?${new URLSearchParams({ q: v.search, sort: v.order, page: String(page) })}`);
  } else {
    const f = v.folder!;
    head = f.path
      ? `${crumbs(host, f.parents, f.name)}<div class="head"><h1><bdi>${esc(f.name)}</bdi></h1><a href="${esc(`${host.url}/${f.path}`)}">Open in ${host.name}</a></div>`
      : `<h1>Projects</h1><p>Your groups and projects in ${host.name} at <code>${esc(host.url.replace(/^https?:\/\//, ""))}</code>. Open a group to see what is in it, and a project to see its ${host.reviewName}s.${limit}</p>`;
    sort = sortMenu("sort", PROJECT_ORDERS, v.order, {});
    // Folders first, then projects, FOLDER_PAGE_SIZE entries a page.
    const page = Math.max(1, v.folderPage ?? 1);
    const all = f.folders.length + f.projects.length;
    const from = (page - 1) * FOLDER_PAGE_SIZE;
    const to = from + FOLDER_PAGE_SIZE;
    const folders = f.folders.slice(from, to);
    const projects = f.projects.slice(Math.max(0, from - f.folders.length), Math.max(0, to - f.folders.length));
    const parts: string[] = [];
    if (folders.length) parts.push(`<h2 class="count">${f.path ? "Subgroups" : "Groups"} · ${f.folders.length}</h2><ul class="list">${folders.map(folderRow).join("")}</ul>`);
    if (projects.length) parts.push(`<h2 class="count">Projects · ${f.projects.length}</h2><ul class="list">${projects.map((p) => projectRow(p, false)).join("")}</ul>`);
    body = parts.length ? parts.join("\n") : `<p class="empty">You are not a member of any project in ${host.name} yet.</p>`;
    const here = f.path ? host.groupPathFor(f.path) : "/";
    body += pager({ items: [], page, hasMore: to < all }, (n) => `${here}?${new URLSearchParams({ page: String(n) })}`);
    if (v.truncated) body += `<p style="margin:12px 0 0">You have more projects than diffmap lists at once; search to find the others.</p>`;
  }
  return shell(
    `${v.folder?.path ? v.folder.name : "Projects"} · diffmap`,
    `${head}
${searchBox}
<div class="bar">${sort}</div>
${body}
${footer(v.user, v.admin ?? false)}
${sizesScript(v.maxRepoBytes)}`,
    LIST_WIDTH,
    "top",
  );
}

/** Fill in the sizes the list came without, and mark projects too big to open. */
function sizesScript(maxBytes: number | null): string {
  return `<script>
(function () {
  var max = ${maxBytes === null ? "null" : maxBytes};
  var cells = [].slice.call(document.querySelectorAll('[data-size]'));
  if (!cells.length) return;
  function fmt(n) {
    var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i === 0 ? n : n >= 100 ? Math.round(n) : Math.round(n * 10) / 10) + ' ' + u[i];
  }
  for (var i = 0; i < cells.length; i += 50) (function (part) {
    var q = part.map(function (c) { return 'p=' + encodeURIComponent(c.getAttribute('data-size')); }).join('&');
    fetch('/api/projects/sizes?' + q, { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (!j) return;
      part.forEach(function (c) {
        var b = j.sizes[c.getAttribute('data-size')];
        if (typeof b !== 'number') return;
        c.textContent = fmt(b);
        if (max === null || b <= max) return;
        // Too big: the row stops being a link and says why.
        var a = c.closest('a.row');
        if (!a) return;
        a.removeAttribute('href');
        a.classList.add('off');
        a.setAttribute('aria-disabled', 'true');
        a.title = 'Its code is ' + fmt(b) + '; diffmap opens projects up to ' + fmt(max) + '.';
        c.className = 'pill big';
        c.textContent = 'Too big · ' + fmt(b);
      });
    }).catch(function () {});
  })(cells.slice(i, i + 50));
})();
</script>`;
}

export interface MergeRequestsView {
  user: Person;
  host: HostProfile;
  project: ProjectSummary;
  state: MergeRequestState;
  order: MergeRequestOrder;
  mergeRequests: Page<MergeRequestSummary>;
  maxRepoBytes: number | null;
  admin?: boolean;
}

const STATES: [MergeRequestState, string][] = [["opened", "Open"], ["merged", "Merged"], ["closed", "Closed"], ["all", "All"]];

/** Assignees and reviewers as small overlapping pictures, like GitLab's list. */
function people(m: MergeRequestSummary): string {
  const stack = (label: string, list: UserRef[] = []) =>
    list.length
      ? `<span class="avstack" title="${esc(`${label}: ${list.map((u) => u.name).join(", ")}`)}" aria-label="${esc(`${label}: ${list.map((u) => u.name).join(", ")}`)}">${list
          .slice(0, 4)
          .map((u) => avatarHtml(u, "sm"))
          .join("")}</span>`
      : "";
  const a = stack("Assignees", m.assignees);
  const r = stack("Reviewers", m.reviewers);
  return a || r ? `<span class="people">${a}${a && r ? `<span class="sep" aria-hidden="true">·</span>` : ""}${r}</span>` : "";
}

/** A project's merge requests, each opening as a map, with labels, approvals and pipeline like GitLab's list. */
export function mergeRequestsPage(v: MergeRequestsView): string {
  const { host, project } = v;
  const base = host.projectPathFor(project.path);
  const tooBig = v.maxRepoBytes !== null && project.repositoryBytes !== null && project.repositoryBytes > v.maxRepoBytes;
  const stateLabel = (s: string) => (s === "merged" ? "Merged" : s === "closed" ? "Closed" : s === "locked" ? "Locked" : "");
  const row = (m: MergeRequestSummary): string => {
    const pills = `${m.draft ? `<span class="pill">Draft</span>` : ""}${v.state === "all" && stateLabel(m.state) ? `<span class="pill">${stateLabel(m.state)}</span>` : ""}`;
    const labels = m.labels?.length ? `<span class="labels">${m.labels.map(labelPill).join("")}</span>` : "";
    const inner = `<span class="main"><span class="name"><span class="ref">${esc(host.refPrefix)}${m.iid}</span> <bdi>${esc(m.title)}</bdi>${pills}</span>
<span class="sub">${avatarHtml(m.author, "sm")} by ${esc(m.author.name)} · <span class="mono">${esc(m.sourceBranch)} → ${esc(m.targetBranch)}</span></span>${labels}</span>
<span class="meta"><span class="status" data-iid="${m.iid}"></span>${people(m)}<span>${esc(ago(m.updatedAt))}</span>${m.comments ? `<span>${m.comments} comment${m.comments === 1 ? "" : "s"}</span>` : ""}</span>`;
    // A project too big to download: the merge requests open in GitLab instead.
    return tooBig
      ? `<li><a class="row" href="${esc(m.webUrl)}" title="Opens in ${host.name}">${inner}</a></li>`
      : `<li><a class="row" href="${esc(host.pathFor(project.path, m.iid))}">${inner}</a></li>`;
  };
  const label = STATES.find(([s]) => s === v.state)?.[1].toLowerCase() ?? "";
  const list = v.mergeRequests.items.length
    ? `<ul class="list mrs">${v.mergeRequests.items.map(row).join("")}</ul>`
    : `<p class="empty">No ${v.state === "all" ? "" : `${label} `}${host.reviewName}s.</p>`;
  const query = (extra: Record<string, string>) => {
    const q = new URLSearchParams({ ...(v.state !== "opened" ? { state: v.state } : {}), sort: v.order, ...extra }).toString();
    return q ? `${base}?${q}` : base;
  };
  const tabs = STATES.map(
    ([s, name]) =>
      `<a href="${esc(`${base}?${new URLSearchParams({ ...(s !== "opened" ? { state: s } : {}), sort: v.order })}`)}"${s === v.state ? ` aria-current="page"` : ""}>${name}</a>`,
  ).join("");
  return shell(
    `${project.name} · diffmap`,
    `${crumbs(host, projectParents(project), project.name.split(" / ").pop()!)}
<h1><bdi>${esc(project.name.split(" / ").pop()!)}</bdi></h1>
${project.description ? `<p><bdi>${esc(project.description)}</bdi></p>` : ""}
${
  tooBig
    ? `<p class="notice">This project's code is ${formatBytes(project.repositoryBytes!)}, and diffmap opens projects up to ${formatBytes(v.maxRepoBytes!)}, so its ${host.reviewName}s can't be shown as a map. They open in ${host.name}.</p>`
    : ""
}
<div class="tabbar"><nav class="tabs" aria-label="${host.reviewName}s by state">${tabs}</nav>${sortMenu("sort", MR_ORDERS, v.order, { state: v.state === "opened" ? "" : v.state })}</div>
${list}
${pager(v.mergeRequests, (page) => query({ page: String(page) }))}
${footer(v.user, v.admin ?? false, ` · <a href="${esc(project.webUrl)}">Open in ${host.name}</a>`)}
<script>${BADGE_SCRIPT}</script>
<script>
(function () {
  var cells = [].slice.call(document.querySelectorAll('.status[data-iid]'));
  if (!cells.length) return;
  var iids = cells.map(function (c) { return c.getAttribute('data-iid'); }).join(',');
  fetch(${JSON.stringify(`/api/${project.path.split("/").map(encodeURIComponent).join("/")}/-/merge_requests/summary?iids=`).replace(/</g, "\\u003c")} + iids, { credentials: 'same-origin' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      if (!j) return;
      cells.forEach(function (c) {
        var s = j.items[c.getAttribute('data-iid')];
        if (!s) return;
        if (s.pipeline) c.appendChild(window.diffmapBadges.pipeline(s.pipeline, true));
        var a = s.approvals;
        if (a && (a.count || a.required)) {
          var e = document.createElement('span');
          e.className = 'appr' + (a.required && a.left === 0 || !a.required && a.count ? ' ok' : '');
          e.textContent = a.required ? a.count + '/' + a.required : String(a.count);
          e.title = a.required ? a.count + ' of ' + a.required + ' approvals' : a.count + ' approval' + (a.count === 1 ? '' : 's');
          e.insertAdjacentHTML('afterbegin', '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>');
          c.appendChild(e);
        }
      });
    }).catch(function () {});
})();
</script>`,
    LIST_WIDTH,
    "top",
  );
}

export function errorPage(title: string, message: string, back = "/"): string {
  return shell(`${title} · diffmap`, `<h1>${esc(title)}</h1><p>${esc(message)}</p><a class="btn" href="${esc(back)}">Back</a>`);
}

/**
 * Shown while an MR's code downloads and is analysed. It asks the server for
 * progress about once a second and reloads into the map when it is ready.
 */
export function loadingPage(title: string, statusUrl: string, status: PreparingStatus): string {
  return shell(
    `${title} · diffmap`,
    `<style>
  .steps { list-style:none; padding:0; margin:20px 0 16px; display:flex; flex-direction:column; gap:10px; }
  .steps li { display:flex; align-items:center; gap:10px; color:var(--muted); }
  .steps li::before { content:""; width:12px; height:12px; border-radius:999px; border:2px solid var(--line-strong); flex:none; }
  .steps li.on { color:var(--fg); font-weight:500; }
  .steps li.on::before { border-color:var(--accent); background:var(--accent); animation:pulse 1.2s infinite; }
  @media (prefers-reduced-motion: reduce) { .steps li.on::before, .fill.unknown { animation:none; } }
  .steps li.done::before { border-color:var(--accent); background:var(--accent); }
  @keyframes pulse { 50% { opacity:.4; } }
  .track { height:4px; border-radius:2px; background:var(--line); overflow:hidden; position:relative; }
  .fill { height:4px; width:0; background:var(--accent); transition:width .4s; }
  .fill.unknown { width:30%; position:absolute; animation:slide 1.4s ease-in-out infinite; }
  @keyframes slide { from { left:-30%; } to { left:100%; } }
  .detail { display:flex; justify-content:space-between; gap:12px; margin-top:8px; font-size:13px; color:var(--muted); }
  #err { display:none; }
</style>
<h1>${esc(title)}</h1>
<p>Getting this review ready. Big projects take longer the first time; after that only new commits are fetched.</p>
<ol class="steps">
  <li id="s1">Download the code</li>
  <li id="s2">Analyse the changes</li>
  <li id="s3">Open the map</li>
</ol>
<div class="track" role="progressbar" aria-label="Progress" id="bar"><div class="fill unknown" id="fill"></div></div>
<div class="detail"><span id="step" aria-live="polite">${esc(status.step)}</span><span id="time"></span></div>
<div class="detail"><span id="more">${esc(status.detail)}</span></div>
<div id="err"><p class="err" id="errmsg" style="margin:16px 0 0"></p><button class="btn" type="button" onclick="location.reload()">Try again</button></div>
<script>
(function () {
  var url = ${JSON.stringify(statusUrl).replace(/</g, "\\u003c")};
  var started = ${status.startedAt};
  function $(id) { return document.getElementById(id); }
  function show(s) {
    var at = s.state === 'downloading' ? 1 : s.state === 'analysing' ? 2 : 3;
    [1, 2, 3].forEach(function (i) {
      $('s' + i).className = i < at ? 'done' : i === at ? 'on' : '';
    });
    $('step').textContent = s.step;
    $('more').textContent = s.detail || '';
    var f = $('fill');
    if (typeof s.percent === 'number') {
      f.className = 'fill'; f.style.width = s.percent + '%';
      $('bar').setAttribute('aria-valuenow', s.percent);
    } else {
      f.className = 'fill unknown'; f.style.width = '';
      $('bar').removeAttribute('aria-valuenow');
    }
    if (s.startedAt) started = s.startedAt;
  }
  function tick() {
    var sec = Math.max(0, Math.round((Date.now() - started) / 1000));
    $('time').textContent = sec < 60 ? sec + ' s' : Math.floor(sec / 60) + ' min ' + (sec % 60) + ' s';
  }
  function poll() {
    fetch(url, { credentials: 'same-origin' }).then(function (r) {
      if (r.status === 401) { location.reload(); return null; }
      return r.json();
    }).then(function (s) {
      if (!s) return;
      if (s.error && !s.state) throw new Error(s.error);
      show(s);
      if (s.state === 'ready') { location.reload(); return; }
      if (s.state === 'error') throw new Error(s.error || 'Something went wrong.');
      setTimeout(poll, 900);
    }).catch(function (e) {
      $('errmsg').textContent = 'Could not get the merge request ready: ' + e.message;
      $('err').style.display = 'block';
    });
  }
  show(${JSON.stringify(status).replace(/</g, "\\u003c")});
  setInterval(tick, 1000); tick();
  setTimeout(poll, 600);
})();
</script>`
  );
}
