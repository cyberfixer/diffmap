import {
  formatBytes,
  type GroupSummary,
  type Label,
  type MergeRequestFilters,
  type Milestone,
  type MergeRequestOrder,
  type MergeRequestState,
  type MergeRequestSummary,
  type ProjectOrder,
  type UserRef,
  type Page,
  type Person,
  type ProjectSummary,
} from "../../application/ports/merge-request.port.js";
import type { FolderSummary, FolderView } from "../../application/project-tree.js";
import { FAVICON_LINK, THEME_BOOT, THEME_BUTTON } from "../html/theme.js";
import { BADGE_SCRIPT, BADGE_STYLE, avatarHtml, avatarTint, initials, labelPill } from "../html/badges.js";
import type { HostProfile } from "./host-profile.js";
import { PER_PAGE, filterParams, withMe } from "./mr-filters.js";
import { FILTER_BAR_STYLE, filterBarHtml } from "./filter-bar.js";

const encodePath = (p: string): string => p.split("/").map(encodeURIComponent).join("/");
export const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const LIGHT =
  "--bg:#ffffff; --panel:#ffffff; --side:#fbfafd; --line:#dcdcde; --line-strong:#bfbfc3; --input:#89888d; --fg:#28272d; --text:#3a383f; --muted:#626168;" +
  " --faint:#a4a3a8; --hover:#ececef; --accent:#1068bf; --accent-bg:#e9f3fc; --err:#c91c00; --err-bg:#fdd4cd; --err-fg:#a31700; --confirm:#1f75cb;" +
  " --confirm-edge:#1068bf; --ok:#108548; --logo:#6e49cb;";
const DARK =
  "--bg:#18171d; --panel:#18171d; --side:#1f1e24; --line:#3a383f; --line-strong:#535158; --input:#737278; --fg:#ececef; --text:#dcdcde; --muted:#bfbfc3;" +
  " --faint:#737278; --hover:#28272d; --accent:#63a6e9; --accent-bg:#0b2c4f; --err:#f57f6c; --err-bg:#4a1c16; --err-fg:#fcb5aa; --confirm:#1f75cb;" +
  " --confirm-edge:#428fdc; --ok:#52b87a; --logo:#ac93e6;";

const LOGO = `<svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="6" r="2.5"></circle><circle cx="19" cy="6" r="2.5"></circle><circle cx="12" cy="18" r="2.5"></circle><path d="M7.5 6h9M6.5 8.2l4.2 7.6M17.5 8.2l-4.2 7.6"></path></svg>`;

/** Fonts of every page (Inter for text, JetBrains Mono for code), served by diffmap itself and cached. */
export const FONTS_LINK = `<link rel="stylesheet" href="/fonts/fonts.css">`;

/**
 * A page of the service, in GitLab's look: a top bar (diffmap, the colour theme and,
 * when signed in, who you are), then the page. "center" is a small card in the
 * middle (sign-in, progress, errors); "top" a list page; "page" a wide page of its own.
 */
export function shell(title: string, body: string, maxWidth = 520, align: "center" | "top" | "page" = "center", me = "", side = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
${FAVICON_LINK}
<script>${THEME_BOOT}</script>
${FONTS_LINK}
<style>
  :root { ${LIGHT} }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) { ${DARK} }
  }
  :root[data-theme="dark"] { ${DARK} }
  :root { color-scheme: light dark; }
  :root[data-theme="light"] { color-scheme: light; }
  :root[data-theme="dark"] { color-scheme: dark; }
  * { box-sizing:border-box; }
  body { margin:0; min-height:100vh; background:var(${align === "center" ? "--side" : "--bg"}); color:var(--text); font:14px/20px 'Inter', system-ui, sans-serif; }
  .topbar { display:flex; flex-wrap:wrap; align-items:center; gap:8px 16px; min-height:48px; padding:4px 16px; background:var(--side); border-bottom:1px solid var(--line); }
  .topbar .home { display:inline-flex; align-items:center; gap:8px; color:var(--fg); font-weight:700; font-size:15px; text-decoration:none; }
  .topbar .home svg { width:22px; height:22px; color:var(--logo); }
  .topbar .sp { flex:1; }
  .topbar .theme { display:inline-flex; align-items:center; gap:6px; min-height:32px; padding:0 10px;
                   border:1px solid var(--line-strong); border-radius:4px; background:var(--panel); color:var(--text);
                   font:500 14px 'Inter', system-ui, sans-serif; cursor:pointer; }
  .topbar .theme:hover { background:var(--hover); }
  .topbar .theme svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }
  .topbar .me { display:inline-flex; align-items:center; gap:8px; padding-left:16px; border-left:1px solid var(--line); color:var(--fg); }
  .topbar .me .un { color:var(--muted); }
  .topbar form { margin:0; }
  .topbar .lnk { border:0; background:none; padding:0; color:var(--accent); font:inherit; cursor:pointer; }
  .topbar .lnk:hover { text-decoration:underline; }
  main { width:100%; max-width:${maxWidth}px; margin:0 auto; }
  main.center { margin:72px auto 48px; padding:28px; background:var(--panel); border:1px solid var(--line); border-radius:8px; }
  main.top, main.page { padding:24px 24px 48px; }
  h1 { font-size:${align === "center" ? "20px; line-height:28px" : "24px; line-height:32px"}; font-weight:600; color:var(--fg); margin:0 0 8px; text-wrap:balance; }
  p { margin:0 0 16px; color:var(--muted); }
  label { display:block; font-size:14px; font-weight:600; color:var(--fg); margin-bottom:6px; }
  input { width:100%; min-height:36px; padding:0 10px; border:1px solid var(--input); border-radius:4px;
          background:var(--panel); color:var(--fg); font:14px 'Inter', system-ui, sans-serif; }
  .btn { display:inline-flex; align-items:center; justify-content:center; min-height:36px; padding:0 16px; margin-top:16px;
         border:1px solid var(--confirm-edge); border-radius:4px; background:var(--confirm); color:#fff; font:inherit; font-weight:600;
         text-decoration:none; cursor:pointer; }
  main.center .btn { width:100%; min-height:40px; }
  .btn:hover { background:var(--confirm-edge); }
  .btn:focus-visible, input:focus-visible, .theme:focus-visible, select:focus-visible, a:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  code { font-family:'JetBrains Mono', ui-monospace, monospace; font-size:13px; color:var(--text); overflow-wrap:anywhere; }
  code, pre, .mono, .ref { font-variant-ligatures:none; font-feature-settings:"liga" 0, "calt" 0; }
  .err { color:var(--err); }
  .info { padding:10px 12px; border-radius:4px; background:var(--accent-bg); color:var(--fg); }
  a { color:var(--accent); text-decoration:none; }
  a:hover { text-decoration:underline; }
${align === "top" ? LIST_STYLE + BADGE_STYLE + FILTER_BAR_STYLE : ""}${side ? SIDE_STYLE : ""}
</style>
</head>
<body><header class="topbar"><a class="home" href="/" title="All projects">${LOGO}<span>diffmap</span></a><span class="sp"></span>${THEME_BUTTON}${me}</header>${
    side ? `<div class="layout">${side}<main class="${align}">${body}</main></div>` : `<main class="${align}">${body}</main>`
  }</body>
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
<p class="info">This diffmap is <b>view-only</b>. Sign in with a ${host.name} access token of your own; diffmap only sees what you can see in ${host.name}.</p>
<ol style="margin:0 0 16px; padding-left:20px; color:var(--muted); display:flex; flex-direction:column; gap:4px">
  <li><a href="${esc(host.token.createUrl)}" target="_blank" rel="noopener">Create a token in ${host.name}</a> (${esc(host.token.howTo)}).</li>
  <li>Paste it here. It stays in diffmap's memory only and is forgotten when you sign out.</li>
</ol>
<form method="post" action="/auth/token">
  <input type="hidden" name="returnTo" value="${esc(returnTo)}">
  <label for="t">${host.name} access token</label>
  <input id="t" name="token" type="password" required autocomplete="off" spellcheck="false" autofocus>
  ${error ? `<p class="err" style="margin:8px 0 0; font-size:13px">${esc(error)}</p>` : ""}
  <button class="btn" type="submit">Sign in</button>
</form>`
  );
}

/** The style of the list pages (projects, merge requests). */
const LIST_STYLE = `
  .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
  .filters { display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; padding:12px; margin:0 0 20px;
             background:var(--side); border:1px solid var(--line); border-radius:4px; }
  .search { flex:1 1 420px; display:flex; gap:8px; margin:0; }
  .search .btn { margin-top:0; flex:none; min-height:32px; }
  .search input { min-height:32px; font:14px 'Inter', system-ui, sans-serif; }
  .crumbs { font-size:14px; color:var(--muted); overflow-wrap:anywhere; }
  .crumbs a { color:var(--muted); }
  .crumbs span { color:var(--fg); font-weight:600; }
  .nav { display:flex; align-items:center; gap:6px 12px; flex-wrap:wrap; margin:0 0 16px; }
  .back { display:inline-flex; align-items:center; gap:2px; min-height:28px; padding:0 10px 0 6px; border:1px solid var(--line-strong);
          border-radius:4px; color:var(--text); text-decoration:none; font-size:13px; font-weight:500; }
  .back:hover { background:var(--hover); text-decoration:none; }
  .back svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
  .list { list-style:none; margin:0 0 28px; padding:0; border-top:1px solid var(--line); }
  .list li { border-bottom:1px solid var(--line); }
  .row { display:flex; align-items:center; gap:16px; padding:12px 16px; color:inherit; text-decoration:none; min-height:60px; }
  a.row:hover { background:var(--side); text-decoration:none; }
  a.row:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
  .row.off { color:var(--muted); }
  .row .ic { flex:none; width:32px; height:32px; display:flex; align-items:center; justify-content:center; border-radius:4px;
             background:var(--av5b); color:var(--av5f); font-size:14px; font-weight:600; }
  .row .ic[data-t="0"] { background:var(--av0b); color:var(--av0f); } .row .ic[data-t="1"] { background:var(--av1b); color:var(--av1f); }
  .row .ic[data-t="2"] { background:var(--av2b); color:var(--av2f); } .row .ic[data-t="3"] { background:var(--av3b); color:var(--av3f); }
  .row .ic[data-t="4"] { background:var(--av4b); color:var(--av4f); }
  .row.off .ic { background:var(--hover); color:var(--muted); }
  .row .chev { flex:none; color:var(--muted); font-size:18px; line-height:1; }
  .count { margin:0; padding:0 0 8px; font-size:16px; font-weight:600; color:var(--fg); }
  .head { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:12px; }
  .head h1 { margin:0; }
  .head .open { display:inline-flex; align-items:center; gap:6px; min-height:32px; padding:0 12px; border:1px solid var(--line-strong);
                border-radius:4px; color:var(--text); font-weight:500; }
  .head .open:hover { background:var(--hover); text-decoration:none; }
  .head .acts { display:flex; flex-wrap:wrap; gap:8px; }
  .head .btn.new { margin-top:0; min-height:32px; padding:0 12px; }
  .head .acts svg { width:16px; height:16px; }
  .proj { display:flex; align-items:center; gap:16px; min-width:0; }
  .proj .ic { flex:none; width:48px; height:48px; border-radius:6px; display:flex; align-items:center; justify-content:center;
              background:var(--av0b); color:var(--av0f); font-size:22px; font-weight:600; }
  .proj p { margin:0; }
  .row .main { display:flex; flex-direction:column; gap:2px; min-width:0; flex:1; }
  .row .name { font-weight:600; color:var(--fg); overflow-wrap:anywhere; }
  .row.off .name { color:var(--muted); }
  .row .sub, .row .desc { font-size:13px; color:var(--muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .row .desc { color:var(--text); }
  .row .meta { flex:none; font-size:13px; color:var(--muted); text-align:right; display:flex; flex-direction:column; align-items:flex-end; gap:4px; }
  .mrs .row { align-items:flex-start; }
  .mrs .row .main { gap:4px; }
  .mrs .sub { display:flex; align-items:center; flex-wrap:wrap; gap:4px 6px; white-space:normal; }
  .mrs .sub .mono { color:var(--accent); }
  .mono { font-family:'JetBrains Mono', ui-monospace, monospace; font-size:12.5px; }
  .ref { color:var(--muted); font-weight:400; font-family:'JetBrains Mono', ui-monospace, monospace; font-size:12.5px; }
  .pill { display:inline-block; padding:0 8px; margin-left:8px; border-radius:999px; background:var(--hover);
          font-size:12px; font-weight:500; line-height:20px; color:var(--text); vertical-align:1px; white-space:nowrap; }
  .pill.big { background:var(--err-bg); color:var(--err-fg); margin-left:0; }
  .pill.stk { display:inline-flex; align-items:center; gap:4px; background:var(--accent-bg); color:var(--accent); }
  /* A stack: one box, the base first, each one built on it indented under it with a line. */
  .list li.sgrp { box-shadow:inset 3px 0 0 var(--accent); }
  .scap { display:flex; align-items:center; gap:6px; padding:10px 16px 0; font-size:12px; font-weight:600; color:var(--accent); }
  .scap span { font-weight:400; color:var(--muted); }
  .stree { list-style:none; margin:0; padding:0; }
  .list .stree li { border-bottom:0; position:relative; }
  .stree .stree { margin-left:28px; }
  .stree .stree > li { border-top:1px dashed var(--line); }
  .stree .stree > li::before { content:""; position:absolute; left:-14px; top:-1px; width:12px; height:31px;
                               border-left:2px solid var(--line-strong); border-bottom:2px solid var(--line-strong); border-bottom-left-radius:6px; }
  .stree .stree > li:not(:last-child)::after { content:""; position:absolute; left:-14px; top:-1px; bottom:0; border-left:2px solid var(--line-strong); }
  .notice { padding:10px 12px; border-radius:4px; background:var(--err-bg); color:var(--err-fg); }
  .tabbar { display:flex; align-items:flex-end; justify-content:space-between; gap:8px 16px; flex-wrap:wrap; margin:20px 0 0; border-bottom:1px solid var(--line); }
  .tabbar .sort { margin-bottom:6px; }
  .tabbar + .list, .tabbar + .empty { border-top:0; margin-top:0; }
  .row .sub .av { margin-right:2px; }
  .people { display:inline-flex; align-items:center; gap:6px; }
  .people .sep { color:var(--muted); }
  .people .avstack .av { box-shadow:0 0 0 2px var(--panel); }
  a.row:hover .avstack .av { box-shadow:0 0 0 2px var(--side); }
  .tabs { display:flex; }
  .sort { display:flex; align-items:center; gap:8px; margin:0; font-size:14px; color:var(--muted); }
  .sort label { margin:0; font-size:14px; font-weight:400; color:var(--muted); }
  .sort select { min-height:32px; padding:0 8px; border:1px solid var(--line-strong); border-radius:4px; background:var(--panel); color:var(--text); font:500 14px 'Inter', system-ui, sans-serif; }
  .mrs .status, .mrs .meta > .facts { display:inline-flex; align-items:center; gap:14px; min-height:20px; }
  .appr { display:inline-flex; align-items:center; gap:3px; font-size:13px; color:var(--muted); }
  .pill.chg { color:var(--pipe-bad, #c0392b); border-color:currentColor; }
  .pill.unres { color:var(--pipe-wait, #b7791f); border-color:currentColor; }
  .appr.ok { color:var(--pipe-ok); }
  .appr svg, .cm svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:2.2; stroke-linecap:round; stroke-linejoin:round; }
  .cm { display:inline-flex; align-items:center; gap:4px; }
  .tabs a { padding:10px 14px; display:block; color:var(--muted); text-decoration:none; }
  .tabs a:hover { color:var(--fg); text-decoration:none; box-shadow:inset 0 -2px 0 var(--line-strong); }
  .tabs a[aria-current="page"] { color:var(--fg); font-weight:600; box-shadow:inset 0 -2px 0 var(--confirm); }
  .empty { padding:32px 16px; text-align:center; color:var(--muted); border:1px dashed var(--line-strong); border-radius:4px; margin:0 0 28px; }
  .pager { display:flex; justify-content:center; align-items:center; gap:12px; margin-top:-8px; font-size:14px; color:var(--muted); }
  .pager a { display:inline-flex; align-items:center; min-height:32px; padding:0 12px; border:1px solid var(--line-strong); border-radius:4px; color:var(--text); }
  .pager a:hover { background:var(--hover); text-decoration:none; }
  @media (max-width:560px) {
    .row { flex-wrap:wrap; gap:4px 12px; }
    .row .main { flex-basis:calc(100% - 48px); }
    .row .chev { display:none; }
    .row .meta { flex-basis:100%; padding-left:48px; flex-direction:row; flex-wrap:wrap; justify-content:flex-start; gap:8px; text-align:left; }
    .search { flex-direction:column; }
    .topbar .me .un { display:none; }
  }`;

/** The left sidebar of a group or project, like GitLab's: what it is, then its pages. */
const SIDE_STYLE = `
  .layout { display:flex; align-items:flex-start; min-height:calc(100vh - 49px); }
  .layout > main { flex:1; min-width:0; }
  .sidenav { flex:none; width:256px; position:sticky; top:0; align-self:stretch; max-height:100vh; overflow-y:auto;
             padding:8px; background:var(--side); border-right:1px solid var(--line); }
  .sidenav .ctx { display:flex; align-items:center; gap:10px; padding:8px; margin-bottom:4px; border-radius:4px; color:var(--fg);
                  font-weight:600; text-decoration:none; overflow-wrap:anywhere; }
  .sidenav .ctx:hover { background:var(--hover); text-decoration:none; }
  .sidenav .ctx .ic { flex:none; width:32px; height:32px; display:flex; align-items:center; justify-content:center; border-radius:4px;
                      background:var(--av5b); color:var(--av5f); font-size:14px; font-weight:600; }
  .sidenav .ctx .ic[data-t="0"] { background:var(--av0b); color:var(--av0f); } .sidenav .ctx .ic[data-t="1"] { background:var(--av1b); color:var(--av1f); }
  .sidenav .ctx .ic[data-t="2"] { background:var(--av2b); color:var(--av2f); } .sidenav .ctx .ic[data-t="3"] { background:var(--av3b); color:var(--av3f); }
  .sidenav .ctx .ic[data-t="4"] { background:var(--av4b); color:var(--av4f); }
  .sidenav .ctx .k { display:block; font-size:12px; font-weight:400; color:var(--muted); line-height:16px; }
  .sidenav ul { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:2px; }
  .sidenav li.sep { height:1px; margin:6px 8px; background:var(--line); }
  .sidenav ul a { position:relative; display:flex; align-items:center; gap:10px; min-height:32px; padding:6px 8px; border-radius:4px;
                  color:var(--text); text-decoration:none; }
  .sidenav ul a:hover { background:var(--hover); color:var(--fg); text-decoration:none; }
  .sidenav ul a[aria-current="page"] { background:var(--hover); color:var(--fg); font-weight:600; }
  .sidenav ul a[aria-current="page"]::before { content:""; position:absolute; left:0; top:6px; bottom:6px; width:3px; border-radius:2px; background:var(--confirm); }
  .sidenav ul a:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
  .sidenav ul svg { flex:none; width:16px; height:16px; color:var(--muted); }
  .sidenav ul a[aria-current="page"] svg { color:var(--fg); }
  .sidenav .lbl { flex:1; min-width:0; }
  .sidenav .cnt:empty { display:none; }
  .sidenav .cnt { padding:0 6px; border-radius:999px; background:var(--line); color:var(--text); font-size:12px; font-weight:500; line-height:18px; }
  @media (max-width:860px) {
    .layout { display:block; min-height:0; }
    .sidenav { position:static; width:auto; max-height:none; display:flex; align-items:center; gap:4px 8px; flex-wrap:wrap;
               border-right:0; border-bottom:1px solid var(--line); }
    .sidenav .ctx { margin:0; }
    .sidenav ul { flex-direction:row; flex-wrap:wrap; }
    .sidenav li.sep { display:none; }
    .sidenav ul a[aria-current="page"]::before { left:8px; right:8px; top:auto; bottom:0; width:auto; height:2px; }
  }`;

const OVERVIEW_ICON = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>`;

/**
 * The left sidebar of a group or a project, like GitLab's: the group or project at
 * the top, then its pages (the group's overview, the merge requests), then GitLab.
 */
export function sideNav(
  host: HostProfile,
  at: { kind: "group" | "project"; path: string; name: string; webUrl: string },
  current: "overview" | "mrs",
): string {
  const mrsHref = at.kind === "group" ? host.groupListPathFor(at.path) : host.projectPathFor(at.path);
  const home = at.kind === "group" ? host.groupPathFor(at.path) : mrsHref;
  const item = (href: string, icon: string, label: string, here: boolean, extra = "") =>
    `<li><a href="${esc(href)}"${here ? ` aria-current="page"` : ""}>${icon}<span class="lbl">${label}</span>${extra}</a></li>`;
  const items = [
    at.kind === "group" ? item(host.groupPathFor(at.path), OVERVIEW_ICON, "Group overview", current === "overview") : "",
    item(
      mrsHref,
      MR_ICON,
      `${cap(host.reviewName)}s`,
      current === "mrs",
      current === "mrs" ? `<span class="cnt" data-count="opened" title="Open ${host.reviewName}s"></span>` : "",
    ),
    `<li class="sep" role="separator"></li>`,
    item(at.webUrl, EXT_ICON, `Open in ${host.name}`, false),
  ].join("");
  return `<aside class="sidenav" aria-label="${at.kind === "group" ? "Group" : "Project"}"><a class="ctx" href="${esc(home)}">${letterIcon(at.name, at.path)}<span><span class="k">${
    at.kind === "group" ? "Group" : "Project"
  }</span><bdi>${esc(at.name)}</bdi></span></a><nav aria-label="${at.kind === "group" ? "Group" : "Project"} pages"><ul>${items}</ul></nav></aside>`;
}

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

const EXT_ICON = `<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"></path></svg>`;
const MR_ICON = `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"></circle><circle cx="6" cy="18" r="2.5"></circle><circle cx="18" cy="18" r="2.5"></circle><path d="M6 8.5v7M18 15.5V9a3 3 0 0 0-3-3h-4M13 3.5L10.5 6 13 8.5"></path></svg>`;
export const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const COMMENT_ICON = `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 5h16v11H9l-5 4z"></path></svg>`;

/** Who is signed in, at the right of the top bar: Dashboard (admins), the person, Sign out. */
export function userMenu(user: Person, admin: boolean): string {
  return `${admin ? `<a href="/dashboard">Dashboard</a>` : ""}<span class="me">${avatarHtml(user)}<span>${esc(user.name)} <span class="un">@${esc(user.username)}</span></span></span>
<form method="post" action="/auth/logout"><button type="submit" class="lnk">Sign out</button></form>`;
}

/** A square letter picture for a group or project, tinted like GitLab's. */
export function letterIcon(name: string, path: string): string {
  return `<span class="ic" aria-hidden="true" data-t="${avatarTint({ name, username: path })}">${esc(initials({ name, username: path }))}</span>`;
}


/**
 * A back button to the level above, then the breadcrumb links of a group or
 * project path: [‹ Backend]  Projects / Team / Backend / API.
 */
export function crumbs(
  host: HostProfile,
  parents: { path: string; name: string }[],
  last?: string,
  /** Links after the groups (a project's list, say); back then goes to the last of them. */
  more: { href: string; name: string }[] = [],
): string {
  const links = [
    `<a href="/">Projects</a>`,
    ...parents.map((p) => `<a href="${esc(host.groupPathFor(p.path))}"><bdi>${esc(p.name)}</bdi></a>`),
    ...more.map((m) => `<a href="${esc(m.href)}"><bdi>${esc(m.name)}</bdi></a>`),
  ];
  if (last) links.push(`<span><bdi>${esc(last)}</bdi></span>`);
  const up = parents.at(-1);
  const [href, label] = more.length ? [more.at(-1)!.href, more.at(-1)!.name] : up ? [host.groupPathFor(up.path), up.name] : ["/", "Projects"];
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
export const LIST_WIDTH = 1200;

/** Entries of a folder shown on one page. */
export const FOLDER_PAGE_SIZE = 50;

const PROJECT_ORDERS: [ProjectOrder, string][] = [["name", "Name"], ["activity", "Last activity"]];

/** A "Sort by" menu that reloads the page in the order picked (and a button without scripts). */
function sortMenu<T extends string>(id: string, options: [T, string][], current: T, keep: Record<string, string> | [string, string][]): string {
  const hidden = (Array.isArray(keep) ? keep : Object.entries(keep))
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
    const shown = fullPath ? p.name : p.name.split(" / ").pop()!;
    const main = `${letterIcon(shown, p.path)}<span class="main"><span class="name"><bdi>${esc(shown)}</bdi></span><span class="sub">${esc(p.path)}</span>${
      p.description ? `<span class="desc"><bdi>${esc(p.description)}</bdi></span>` : ""
    }</span>`;
    const size = p.repositoryBytes !== null ? formatBytes(p.repositoryBytes) : "";
    const when = `<span>Updated ${esc(ago(p.lastActivityAt))}</span>`;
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
    return `<li><a class="row" href="${esc(host.groupPathFor(f.path))}">${letterIcon(f.name, f.path)}<span class="main"><span class="name"><bdi>${esc(f.name)}</bdi></span><span class="sub">${esc(f.path)}</span></span><span class="meta"><span>${esc(counts)}</span><span>Updated ${esc(ago(f.lastActivityAt))}</span></span><span class="chev" aria-hidden="true">›</span></a></li>`;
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
      ? `${crumbs(host, f.parents, f.name)}<div class="head"><div class="proj">${letterIcon(f.name, f.path)}<h1><bdi>${esc(f.name)}</bdi></h1></div><div class="acts"><a class="open" href="${esc(`${host.url}/${f.path}`)}">Open in ${host.name}${EXT_ICON}</a></div></div>`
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
<div class="filters">${searchBox}${sort}</div>
${body}
${sizesScript(v.maxRepoBytes)}`,
    LIST_WIDTH,
    "top",
    userMenu(v.user, v.admin ?? false),
    v.folder?.path ? sideNav(host, { kind: "group", path: v.folder.path, name: v.folder.name, webUrl: `${host.url}/${v.folder.path}` }, "overview") : "",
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
  /** The project whose merge requests are listed... */
  project?: ProjectSummary;
  /** ...or the group, whose list holds every project's in it and in its subgroups. */
  group?: GroupSummary;
  state: MergeRequestState;
  order: MergeRequestOrder;
  mergeRequests: Page<MergeRequestSummary>;
  maxRepoBytes: number | null;
  admin?: boolean;
  /** The filters the list is narrowed by ("me" kept as "me"). */
  filters?: MergeRequestFilters;
  perPage?: number;
  /** What the filters offer to pick from. */
  choices?: { labels: Label[]; milestones: Milestone[]; members: UserRef[] };
  /** GitLab refused the filters (an older GitLab may not know one). */
  refused?: boolean;
  /** "Waiting on me" only looked through the most recently updated of the person's merge requests. */
  partial?: boolean;
  /** Offer "New merge request" (not in view-only mode). */
  canCreate?: boolean;
}

const STATES: [MergeRequestState, string][] = [["opened", "Open"], ["merged", "Merged"], ["closed", "Closed"], ["all", "All"]];

const STACK_ICON = `<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M8 2l6 3-6 3-6-3z"></path><path d="M2 8l6 3 6-3M2 11l6 3 6-3"></path></svg>`;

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

/**
 * A project's merge requests, or a group's (every project's in it), each opening as
 * a map, with labels, approvals and pipeline like GitLab's list.
 */
export function mergeRequestsPage(v: MergeRequestsView): string {
  const { host, project, group } = v;
  if (!project && !group) throw new Error("A list of merge requests needs a project or a group.");
  const base = project ? host.projectPathFor(project.path) : host.groupListPathFor(group!.path);
  const tooBig = !!project && v.maxRepoBytes !== null && project.repositoryBytes !== null && project.repositoryBytes > v.maxRepoBytes;
  const stateLabel = (s: string) => (s === "merged" ? "Merged" : s === "closed" ? "Closed" : s === "locked" ? "Locked" : "");
  /** The project of a merge request: in a group's list, each says its own. */
  const projectOf = (m: MergeRequestSummary): string => m.projectPath ?? project?.path ?? "";
  /** A merge request's number is only unique in its project. */
  const key = (m: MergeRequestSummary): string => `${projectOf(m)}!${m.iid}`;
  /** "!42" in a project's list; "api!42" (the project inside the group) in a group's. */
  const ref = (m: MergeRequestSummary): string => {
    if (project) return `${host.refPrefix}${m.iid}`;
    const p = projectOf(m);
    const inside = p.startsWith(`${group!.path}/`) ? p.slice(group!.path.length + 1) : p;
    return `${inside}${host.refPrefix}${m.iid}`;
  };
  // Stacked merge requests: one that targets another's branch (in the same project) sits on top of it.
  const byBranch = new Map(v.mergeRequests.items.filter((m) => m.state === "opened").map((m) => [`${projectOf(m)}\n${m.sourceBranch}`, m]));
  const parentOf = (m: MergeRequestSummary): MergeRequestSummary | undefined => {
    const below = m.state === "opened" ? byBranch.get(`${projectOf(m)}\n${m.targetBranch}`) : undefined;
    return below && key(below) !== key(m) ? below : undefined;
  };
  const row = (m: MergeRequestSummary): string => {
    const below = parentOf(m);
    const stacked = below
      ? `<span class="pill stk" title="Stacked: this one targets ${esc(host.refPrefix)}${below.iid}'s branch, ${esc(below.sourceBranch)}">${STACK_ICON}On ${esc(host.refPrefix)}${below.iid}</span>`
      : "";
    // What the author has to answer: a reviewer's request for changes, threads left open.
    const asks = `${m.changesRequestedBy?.length ? `<span class="pill chg" title="${esc(`Changes requested by ${m.changesRequestedBy.join(", ")}`)}">Changes requested</span>` : ""}${
      m.unresolved ? `<span class="pill unres" title="Threads that must be resolved before merging are still open">Unresolved threads</span>` : ""
    }`;
    const pills = `${stacked}${m.draft ? `<span class="pill">Draft</span>` : ""}${v.state === "all" && stateLabel(m.state) ? `<span class="pill">${stateLabel(m.state)}</span>` : ""}${asks}`;
    const labels = m.labels?.length ? `<span class="labels">${m.labels.map(labelPill).join("")}</span>` : "";
    const comments = m.comments
      ? `<span class="cm" title="${m.comments} comment${m.comments === 1 ? "" : "s"}">${COMMENT_ICON}<span class="sr">${m.comments} comment${m.comments === 1 ? "" : "s"}</span><span aria-hidden="true">${m.comments}</span></span>`
      : "";
    const inner = `<span class="main"><span class="name"><bdi>${esc(m.title)}</bdi>${pills}</span>
<span class="sub"><span class="ref"${project ? "" : ` title="${esc(projectOf(m))}"`}>${esc(ref(m))}</span> · ${avatarHtml(m.author, "sm")} by ${esc(m.author.name)} · <span class="mono">${esc(m.sourceBranch)}</span> → <span class="mono">${esc(m.targetBranch)}</span></span>${labels}</span>
<span class="meta"><span class="facts"><span class="status" data-iid="${m.iid}" data-project="${esc(projectOf(m))}"${m.state === "opened" && !m.changesRequestedBy ? " data-ask" : ""}></span>${people(m)}${comments}</span><span>Updated ${esc(ago(m.updatedAt))}</span></span>`;
    // A project too big to download: the merge requests open in GitLab instead.
    return tooBig || !projectOf(m)
      ? `<a class="row" href="${esc(m.webUrl)}" title="Opens in ${host.name}">${inner}</a>`
      : `<a class="row" href="${esc(host.pathFor(projectOf(m), m.iid))}">${inner}</a>`;
  };
  // Stacks are listed together, as a tree: the one at the bottom first, and the ones
  // built on it indented under it. A stack sits where its first member would be.
  const kidsOf = new Map<string, MergeRequestSummary[]>();
  for (const m of v.mergeRequests.items) {
    const p = parentOf(m);
    if (p) kidsOf.set(key(p), [...(kidsOf.get(key(p)) ?? []), m]);
  }
  const done = new Set<string>();
  const tree = (m: MergeRequestSummary): string => {
    done.add(key(m));
    const kids = (kidsOf.get(key(m)) ?? []).map((k) => (done.has(key(k)) ? "" : tree(k))).join("");
    return `<li>${row(m)}${kids ? `<ul class="stree">${kids}</ul>` : ""}</li>`;
  };
  // The one at the bottom of m's stack (if branches loop, where the walk comes back round).
  const rootOf = (m: MergeRequestSummary): MergeRequestSummary => {
    const seen = new Set([key(m)]);
    let r = m;
    for (let p = parentOf(r); p && !seen.has(key(p)); p = parentOf(r)) seen.add(key((r = p)));
    return r;
  };
  const items: string[] = [];
  for (const m of v.mergeRequests.items) {
    if (done.has(key(m))) continue;
    const root = rootOf(m);
    if (!kidsOf.has(key(root))) {
      done.add(key(m));
      items.push(`<li>${row(m)}</li>`);
      continue;
    }
    const before = done.size;
    const t = tree(root);
    const n = done.size - before;
    items.push(
      `<li class="sgrp"><div class="scap">${STACK_ICON}Stack · ${n} ${host.reviewName}s<span> · merge from the top down</span></div><ul class="stree root">${t}</ul></li>`,
    );
  }
  const label = STATES.find(([s]) => s === v.state)?.[1].toLowerCase() ?? "";
  const filters = v.filters ?? {};
  const perPage = v.perPage ?? PER_PAGE[0];
  const fparams = filterParams(filters);
  const filtered = fparams.length > 0;
  /** The address of this list with other state, order, filters or page. */
  const href = (o: { state?: MergeRequestState; order?: MergeRequestOrder; params?: [string, string][]; page?: number; perPage?: number } = {}) => {
    const state = o.state ?? v.state;
    const pp = o.perPage ?? perPage;
    const q = new URLSearchParams([
      ...(state !== "opened" ? [["state", state]] : []),
      ["sort", o.order ?? v.order],
      ...(o.params ?? fparams),
      ...(pp !== PER_PAGE[0] ? [["per_page", String(pp)]] : []),
      ...(o.page && o.page > 1 ? [["page", String(o.page)]] : []),
    ]).toString();
    return q ? `${base}?${q}` : base;
  };
  const clearAll = href({ params: [] });
  const list = v.mergeRequests.items.length
    ? `<ul class="list mrs">${items.join("")}</ul>`
    : v.refused
      ? `<p class="empty">${host.name} refused these filters; an older ${host.name} may not know one of them. <a href="${esc(clearAll)}">Clear the filters</a></p>`
      : filters.waitingOnMe && fparams.length === 1
        ? `<p class="empty">Nothing waits on you: no reviewer requested changes on your open ${host.reviewName}s, and no threads are left unresolved.</p>`
      : filters.myApproval && fparams.length === 1
        ? `<p class="empty">No ${v.state === "all" ? "" : `${label} `}${host.reviewName}s ${filters.myApproval === "yes" ? "you approved" : "left that you haven't approved"}.</p>`
      : filtered
        ? `<p class="empty">No ${v.state === "all" ? "" : `${label} `}${host.reviewName}s match these filters. <a href="${esc(clearAll)}">Clear the filters</a></p>`
        : `<p class="empty">No ${v.state === "all" ? "" : `${label} `}${host.reviewName}s.</p>`;
  const query = (extra: Record<string, string>) => href({ page: Number(extra.page) });
  const apiBase = project ? `/api/${encodePath(project.path)}/-/merge_requests` : `/api/groups/${encodePath(group!.path)}/-/merge_requests`;
  // The tabs, like GitLab's: each with how many it holds with these filters (asked for after the page shows).
  const tabs = STATES.map(
    ([s, name]) => `<a href="${esc(href({ state: s }))}"${s === v.state ? ` aria-current="page"` : ""}>${name}<span class="cnt" data-count="${s}"></span></a>`,
  ).join("");
  // Sort: what by, and a button that turns the order round.
  const field = v.order.replace(/_(asc|desc)$/, "");
  const ascending = v.order === "title" || v.order.endsWith("_asc");
  const orderOf = (f: string, asc: boolean): MergeRequestOrder =>
    (f === "title" ? (asc ? "title" : "title_desc") : asc ? `${f}_asc` : f) as MergeRequestOrder;
  const hiddenInputs = (pairs: [string, string][]) => pairs.map(([k, x]) => `<input type="hidden" name="${esc(k)}" value="${esc(x)}">`).join("");
  const stateParam: [string, string][] = v.state === "opened" ? [] : [["state", v.state]];
  const perPageParam: [string, string][] = perPage !== PER_PAGE[0] ? [["per_page", String(perPage)]] : [];
  const sortFields: [string, string][] = [["created", "Created date"], ["updated", "Updated date"], ["title", "Title"]];
  const sortCtl = `<form method="get" class="sortctl" action="${esc(base)}">${hiddenInputs([...stateParam, ...fparams, ...perPageParam])}<label for="sort" class="sr">Sort by</label><select id="sort" name="sort" onchange="this.form.submit()">${sortFields
    .map(([f, name]) => `<option value="${orderOf(f, ascending)}"${f === field ? " selected" : ""}>${name}</option>`)
    .join("")}</select><noscript><button type="submit">Sort</button></noscript><a class="sdir" href="${esc(href({ order: orderOf(field, !ascending) }))}" title="Sort direction: ${ascending ? "ascending" : "descending"}" aria-label="Sort direction: ${ascending ? "ascending" : "descending"}. Turn it round.">${
    ascending
      ? `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 13V3M1.5 5.5L4 3l2.5 2.5M9 4h3M9 8h4M9 12h5"></path></svg>`
      : `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 3v10M1.5 10.5L4 13l2.5-2.5M9 4h5M9 8h4M9 12h3"></path></svg>`
  }</a></form>`;
  // Everyone to suggest in the person filters: the project's (or group's) members and the people on this page.
  const suggested = new Map<string, UserRef>();
  for (const u of v.choices?.members ?? []) suggested.set(u.username, u);
  for (const m of v.mergeRequests.items) {
    for (const u of [...(m.assignees ?? []), ...(m.reviewers ?? [])]) if (!suggested.has(u.username)) suggested.set(u.username, u);
    if (!suggested.has(m.author.username)) suggested.set(m.author.username, { id: 0, name: m.author.name, username: m.author.username, avatarUrl: m.author.avatarUrl ?? null });
  }
  // Two buttons: only the ones I approved, or only the ones I haven't. Click again for all.
  const mine = filters.myApproval;
  const waiting = !!filters.waitingOnMe;
  const { myApproval: _, waitingOnMe: _w, ...barFilters } = filters;
  const CHECK = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5"></path></svg>`;
  const CIRCLE = `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5"></circle></svg>`;
  const approvalButton = (value: "yes" | "no", icon: string, text: string) =>
    `<a href="${esc(href({ params: filterParams({ ...filters, myApproval: mine === value ? undefined : value }) }))}" role="button" aria-pressed="${mine === value}" title="${
      mine === value ? "Show all again" : `Only ${host.reviewName}s ${value === "yes" ? "you approved" : "you haven't approved"}`
    }">${icon}${text}</a>`;
  const approvalCtl = `<div class="myappr" role="group" aria-label="My approval">${approvalButton("yes", CHECK, "Approved by me")}${approvalButton("no", CIRCLE, "Not approved by me")}</div>`;
  // The author's side: their own open ones where a reviewer asked for changes or threads are open.
  const INBOX = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 9.5h3l1 2h3l1-2h3"></path><path d="M2.5 9.5l1.5-6h8l1.5 6v3.5h-11z"></path></svg>`;
  const waitingCtl = `<div class="myappr" role="group" aria-label="Waiting on me"><a href="${esc(href({ state: "opened", params: filterParams({ ...filters, waitingOnMe: waiting ? undefined : true }) }))}" role="button" aria-pressed="${waiting}" title="${
    waiting ? "Show all again" : `Your open ${host.reviewName}s where a reviewer requested changes or threads are unresolved`
  }">${INBOX}Waiting on me</a></div>`;
  const bar = filterBarHtml({
    base,
    // The search bar's tokens don't hold these buttons: they are kept as they are, like the state.
    keep: [
      ...stateParam, ["sort", v.order], ...perPageParam,
      ...(mine ? ([["my_approval", mine]] as [string, string][]) : []),
      ...(waiting ? ([["waiting", "me"]] as [string, string][]) : []),
    ],
    filters: barFilters,
    people: [...suggested.values()],
    me: v.user,
    labels: v.choices?.labels ?? [],
    milestones: (v.choices?.milestones ?? []).map((m) => m.title),
    api: apiBase,
    recentKey: project ? `diffmap:recent-searches:${project.path}` : `diffmap:recent-searches:group:${group!.path}`,
  });
  // How many to show on a page, at the bottom like GitLab's.
  const pageSize = `<form method="get" class="psize" action="${esc(base)}">${hiddenInputs([...stateParam, ["sort", v.order], ...fparams])}<label for="psize">Show</label><select id="psize" name="per_page" onchange="this.form.submit()">${PER_PAGE.map(
    (n) => `<option value="${n}"${n === perPage ? " selected" : ""}>${n} items</option>`,
  ).join("")}</select><noscript><button type="submit">Show</button></noscript></form>`;
  // The same list in GitLab, with the same filters.
  const glList = `${project ? project.webUrl : group!.webUrl}/-/merge_requests?${new URLSearchParams([...stateParam, ...filterParams(withMe(filters, v.user.username))])}`;
  const newHref = project ? host.newPathFor(project.path) : `${host.groupListPathFor(group!.path)}/new`;
  const openIn = `<div class="acts"><a class="open" href="${esc(glList)}" title="This list in ${host.name}, with the same filters">Open in ${host.name}${EXT_ICON}</a>${
    v.canCreate ? `<a class="btn new" href="${esc(newHref)}">New ${host.reviewName}</a>` : ""
  }</div>`;
  let title: string;
  let top: string;
  if (project) {
    const name = project.name.split(" / ").pop()!;
    title = project.name;
    top = `${crumbs(host, projectParents(project), name)}
<div class="head"><div class="proj">${letterIcon(name, project.path)}<div><h1><bdi>${esc(name)}</bdi></h1>${project.description ? `<p><bdi>${esc(project.description)}</bdi></p>` : ""}</div></div>${openIn}</div>`;
  } else {
    const g = group!;
    const here = [...projectParents({ path: g.path, name: g.fullName }), { path: g.path, name: g.name }];
    title = `${cap(host.reviewName)}s · ${g.fullName}`;
    top = `${crumbs(host, here, `${cap(host.reviewName)}s`)}
<div class="head"><div class="proj">${letterIcon(g.name, g.path)}<div><h1>${cap(host.reviewName)}s</h1><p>In every project of <bdi>${esc(g.fullName)}</bdi> and its subgroups.</p></div></div>${openIn}</div>`;
  }
  return shell(
    `${title} · diffmap`,
    `${top}
${
  tooBig
    ? `<p class="notice">This project's code is ${formatBytes(project.repositoryBytes!)}, and diffmap opens projects up to ${formatBytes(v.maxRepoBytes!)}, so its ${host.reviewName}s can't be shown as a map. They open in ${host.name}.</p>`
    : ""
}
<div class="tabbar"><nav class="tabs" aria-label="${host.reviewName}s by state">${tabs}</nav></div>
<script>${BADGE_SCRIPT}</script>
<div class="listbar">${bar}${waitingCtl}${approvalCtl}${sortCtl}</div>
${v.partial ? `<p class="notice">Only your 100 most recently updated open ${host.reviewName}s were looked through.</p>` : ""}
${list}
<div class="listfoot">${pager(v.mergeRequests, (page) => query({ page: String(page) }))}${v.mergeRequests.items.length || v.mergeRequests.page > 1 ? pageSize : ""}</div>
<script>
(function () {
  // How many each tab holds with these filters, like GitLab's tabs.
  fetch(${JSON.stringify(apiBase + "/counts").replace(/</g, "\\u003c")} + location.search, { credentials: 'same-origin' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      if (!j || !j.counts) return;
      [].forEach.call(document.querySelectorAll('[data-count]'), function (c) {
        var n = j.counts[c.getAttribute('data-count')];
        if (typeof n === 'number') c.textContent = n.toLocaleString('en-US');
      });
    }).catch(function () {});
})();
</script>
<script>
(function () {
  // Pipelines and approvals, asked for each project on the page (a group's list holds many).
  var byProject = {};
  [].forEach.call(document.querySelectorAll('.status[data-iid][data-project]'), function (c) {
    var p = c.getAttribute('data-project');
    if (p) (byProject[p] = byProject[p] || []).push(c);
  });
  Object.keys(byProject).forEach(function (p) {
    var cells = byProject[p];
    var iids = cells.map(function (c) { return c.getAttribute('data-iid'); }).join(',');
    var ask = cells.filter(function (c) { return c.hasAttribute('data-ask'); }).map(function (c) { return c.getAttribute('data-iid'); }).join(',');
    var at = '/api/' + p.split('/').map(encodeURIComponent).join('/') + '/-/merge_requests/summary?iids=';
    fetch(at + iids + (ask ? '&ask=' + ask : ''), { credentials: 'same-origin' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      if (!j) return;
      cells.forEach(function (c) {
        var s = j.items[c.getAttribute('data-iid')];
        if (!s) return;
        if (s.pipeline) c.appendChild(window.diffmapBadges.pipeline(s.pipeline, true));
        // A reviewer asked for changes: said by the title, like the list's other pills.
        var name = c.closest('.row') && c.closest('.row').querySelector('.name');
        if (name && c.hasAttribute('data-ask') && s.changesRequestedBy && s.changesRequestedBy.length) {
          var p = document.createElement('span');
          p.className = 'pill chg';
          p.textContent = 'Changes requested';
          p.title = 'Changes requested by ' + s.changesRequestedBy.join(', ');
          name.appendChild(p);
        }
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
  });
})();
</script>`,
    LIST_WIDTH,
    "top",
    userMenu(v.user, v.admin ?? false),
    project
      ? sideNav(host, { kind: "project", path: project.path, name: project.name.split(" / ").pop()!, webUrl: project.webUrl }, "mrs")
      : sideNav(host, { kind: "group", path: group!.path, name: group!.name, webUrl: group!.webUrl }, "mrs"),
  );
}

export function errorPage(title: string, message: string, back = "/"): string {
  return shell(
    `${title} · diffmap`,
    `<div style="text-align:center"><span aria-hidden="true" style="display:inline-flex; align-items:center; justify-content:center; width:64px; height:64px; margin-bottom:12px; border-radius:50%; background:var(--err-bg); color:var(--err-fg)"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M12 7.5v5.5M12 16.5v.01"></path></svg></span><h1>${esc(title)}</h1><p>${esc(message)}</p><a class="btn" href="${esc(back)}">Back</a></div>`,
  );
}

