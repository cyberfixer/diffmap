import {
  formatBytes,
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
import type { PreparingStatus } from "../../application/use-cases/review-merge-request.js";
import type { FolderSummary, FolderView } from "../../application/project-tree.js";
import { THEME_BOOT, THEME_BUTTON } from "../html/theme.js";
import { BADGE_SCRIPT, BADGE_STYLE, avatarHtml, avatarTint, initials, labelPill } from "../html/badges.js";
import type { HostProfile } from "./host-profile.js";
import { PER_PAGE, filterParams } from "./mr-filters.js";

const esc = (s: string): string =>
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
export function shell(title: string, body: string, maxWidth = 520, align: "center" | "top" | "page" = "center", me = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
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
${align === "top" ? LIST_STYLE + BADGE_STYLE : ""}
</style>
</head>
<body><header class="topbar"><a class="home" href="/" title="All projects">${LOGO}<span>diffmap</span></a><span class="sp"></span>${THEME_BUTTON}${me}</header><main class="${align}">${body}</main></body>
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
  .mrf { flex-direction:column; flex-wrap:nowrap; align-items:stretch; gap:10px; }
  .mrf .search { flex:none; }
  .mrf .search select, .mrf .grid select { min-height:32px; padding:0 8px; border:1px solid var(--input); border-radius:4px; background:var(--panel); color:var(--text); font:14px 'Inter', system-ui, sans-serif; }
  .mrf .search select { flex:none; width:auto; }
  .quick { display:flex; flex-wrap:wrap; gap:8px; }
  .qf { display:inline-flex; align-items:center; min-height:28px; padding:0 12px; border:1px solid var(--line-strong); border-radius:999px; background:var(--panel);
        color:var(--text); font-size:13px; font-weight:500; }
  .qf:hover { background:var(--hover); text-decoration:none; }
  .qf.on { border-color:var(--confirm-edge); background:var(--accent-bg); color:var(--accent); }
  .more > summary { display:inline-flex; align-items:center; gap:6px; min-height:28px; cursor:pointer; color:var(--text); font-size:14px; font-weight:600; list-style:none; }
  .more > summary::-webkit-details-marker { display:none; }
  .more > summary::after { content:""; width:6px; height:6px; margin-left:2px; border-right:1.6px solid currentColor; border-bottom:1.6px solid currentColor; transform:rotate(45deg) translateY(-2px); }
  .more[open] > summary::after { transform:rotate(-135deg) translateY(-1px); }
  .more > summary em { font-style:normal; min-width:20px; padding:0 6px; border-radius:999px; background:var(--confirm); color:#fff; font-size:12px; line-height:18px; text-align:center; }
  .more .grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(230px, 1fr)); gap:12px 16px; padding:12px 0 4px; }
  .fld { display:flex; flex-direction:column; gap:4px; min-width:0; }
  .fld label, .flab { margin:0; font-size:13px; font-weight:600; color:var(--fg); }
  .fld input { min-height:32px; }
  .fld .range { display:flex; align-items:center; gap:6px; }
  .fld .range span { color:var(--muted); font-size:13px; }
  .fld .range input { min-width:0; flex:1; padding:0 6px; }
  .dd { position:relative; }
  .dd > summary { display:flex; align-items:center; justify-content:space-between; min-height:32px; padding:0 10px; border:1px solid var(--input); border-radius:4px;
                  background:var(--panel); color:var(--text); font-size:14px; cursor:pointer; list-style:none; }
  .dd > summary::-webkit-details-marker { display:none; }
  .dd > summary::after { content:""; width:6px; height:6px; border-right:1.6px solid var(--muted); border-bottom:1.6px solid var(--muted); transform:rotate(45deg) translateY(-2px); }
  .dd > summary:focus-visible, .more > summary:focus-visible, .qf:focus-visible, .chip:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  .ddp { position:absolute; z-index:5; top:calc(100% + 4px); left:0; right:0; min-width:240px; padding:6px; background:var(--panel); border:1px solid var(--line-strong);
         border-radius:6px; box-shadow:0 8px 24px rgba(0,0,0,.16); }
  .ddq { margin-bottom:6px; min-height:30px !important; }
  .ddl { max-height:260px; overflow:auto; display:flex; flex-direction:column; }
  .ddl .lbl { display:flex; align-items:center; gap:8px; min-height:32px; padding:0 6px; margin:0; border-radius:4px; font-weight:400; cursor:pointer; }
  .ddl .lbl:hover { background:var(--hover); }
  .ddl .lbl input { width:16px; height:16px; min-height:0; margin:0; flex:none; accent-color:var(--confirm); }
  .ddl .lbl i { color:var(--muted); }
  .ddl .none { margin:6px; font-size:13px; }
  .mrf .acts { display:flex; align-items:center; gap:12px; padding-top:8px; }
  .mrf .acts .btn { margin-top:0; min-height:32px; }
  .btn2 { display:inline-flex; align-items:center; min-height:32px; padding:0 12px; border:1px solid var(--line-strong); border-radius:4px; color:var(--text); font-weight:500; }
  .btn2:hover { background:var(--hover); text-decoration:none; }
  .chips { display:flex; flex-wrap:wrap; align-items:center; gap:6px 8px; padding-top:10px; border-top:1px solid var(--line); }
  .chip { display:inline-flex; align-items:center; gap:6px; min-height:28px; padding:0 8px 0 10px; border:1px solid var(--line-strong); border-radius:4px;
          background:var(--panel); color:var(--text); font-size:13px; }
  .chip:hover { border-color:var(--err); text-decoration:none; }
  .chip:hover svg { color:var(--err); }
  .chip svg { color:var(--muted); }
  .chip .gl-label { vertical-align:0; }
  .chips .clear { font-size:13px; margin-left:4px; }
  .tabs { display:flex; }
  .sort { display:flex; align-items:center; gap:8px; margin:0; font-size:14px; color:var(--muted); }
  .sort label { margin:0; font-size:14px; font-weight:400; color:var(--muted); }
  .sort select { min-height:32px; padding:0 8px; border:1px solid var(--line-strong); border-radius:4px; background:var(--panel); color:var(--text); font:500 14px 'Inter', system-ui, sans-serif; }
  .mrs .status, .mrs .meta > .facts { display:inline-flex; align-items:center; gap:14px; min-height:20px; }
  .appr { display:inline-flex; align-items:center; gap:3px; font-size:13px; color:var(--muted); }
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
const COMMENT_ICON = `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 5h16v11H9l-5 4z"></path></svg>`;

/** Who is signed in, at the right of the top bar: Dashboard (admins), the person, Sign out. */
function userMenu(user: Person, admin: boolean): string {
  return `${admin ? `<a href="/dashboard">Dashboard</a>` : ""}<span class="me">${avatarHtml(user)}<span>${esc(user.name)} <span class="un">@${esc(user.username)}</span></span></span>
<form method="post" action="/auth/logout"><button type="submit" class="lnk">Sign out</button></form>`;
}

/** A square letter picture for a group or project, tinted like GitLab's. */
function letterIcon(name: string, path: string): string {
  return `<span class="ic" aria-hidden="true" data-t="${avatarTint({ name, username: path })}">${esc(initials({ name, username: path }))}</span>`;
}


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
const MR_ORDERS: [MergeRequestOrder, string][] = [
  ["updated", "Last updated"],
  ["updated_asc", "Least recently updated"],
  ["created", "Newest"],
  ["created_asc", "Oldest"],
  ["title", "Title, A to Z"],
  ["title_desc", "Title, Z to A"],
];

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
      ? `${crumbs(host, f.parents, f.name)}<div class="head"><div class="proj">${letterIcon(f.name, f.path)}<h1><bdi>${esc(f.name)}</bdi></h1></div><a class="open" href="${esc(`${host.url}/${f.path}`)}">Open in ${host.name}${EXT_ICON}</a></div>`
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
  /** The filters the list is narrowed by ("me" kept as "me"). */
  filters?: MergeRequestFilters;
  perPage?: number;
  /** What the filters offer to pick from. */
  choices?: { labels: Label[]; milestones: Milestone[]; members: UserRef[] };
  /** GitLab refused the filters (an older GitLab may not know one). */
  refused?: boolean;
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

const FILTER_ICON = `<svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3.5h12M4.5 8h7M7 12.5h2"></path></svg>`;
const X_ICON = `<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"></path></svg>`;

/** Reactions offered in the "My reaction" filter (GitLab's names). */
const REACTIONS: [string, string][] = [["thumbsup", "👍 Thumbs up"], ["thumbsdown", "👎 Thumbs down"], ["tada", "🎉 Tada"], ["eyes", "👀 Eyes"], ["rocket", "🚀 Rocket"], ["heart", "❤️ Heart"]];

/**
 * The filters of a project's list of merge requests: a search box, quick filters
 * for "mine", every filter GitLab's list has under "More filters", and the
 * filters in use as chips that each take one away. One GET form, so it works
 * without scripts; a little script leaves empty fields out of the address.
 */
function mrFilters(
  v: MergeRequestsView,
  f: MergeRequestFilters,
  perPage: number,
  params: [string, string][],
  href: (o: { params?: [string, string][]; perPage?: number }) => string,
): string {
  const { host } = v;
  const me = v.user.username;
  const choices = v.choices ?? { labels: [], milestones: [], members: [] };

  // People to suggest: the project's members, and everyone on this page of the list.
  const people = new Map<string, string>();
  const addPerson = (u: { username: string; name: string }) => {
    if (!people.has(u.username)) people.set(u.username, u.name);
  };
  choices.members.forEach(addPerson);
  for (const m of v.mergeRequests.items) [m.author, ...(m.assignees ?? []), ...(m.reviewers ?? [])].forEach(addPerson);
  const personName = (u: string) => (u === "me" ? `you (${me})` : u === "none" ? "nobody" : u === "any" ? "anybody" : people.has(u) ? `${people.get(u)} (${u})` : u);
  const peopleOpts = [...people].sort((a, b) => a[1].localeCompare(b[1])).map(([u, n]) => `<option value="${esc(u)}">${esc(n)}</option>`).join("");
  const branches = [...new Set(v.mergeRequests.items.flatMap((m) => [m.sourceBranch, m.targetBranch]))].sort();
  const labelByName = new Map(choices.labels.map((l) => [l.name, l]));
  const labelHtml = (name: string) =>
    labelPill(labelByName.get(name) ?? { name, color: "#737278", textColor: "#FFFFFF", description: "" });
  const milestoneName = (m: string) => (m === "none" ? "no milestone" : m === "any" ? "any milestone" : m);
  const reactionName = (r: string) => (r === "none" ? "no reaction" : r === "any" ? "any reaction" : REACTIONS.find(([k]) => k === r)?.[1] ?? `:${r}:`);

  // ── the filters in use, as chips ──
  const without = (name: string, value: string) => params.filter(([k, x]) => !(k === name && x === value) && !(name === "q" && k === "in"));
  const chipText = (k: string, x: string): string => {
    switch (k) {
      case "q": return `Search: “${esc(x)}”${f.searchIn ? ` in ${f.searchIn}` : ""}`;
      case "author": return `Author: ${esc(personName(x))}`;
      case "not_author": return `Not by: ${esc(personName(x))}`;
      case "assignee": return `Assignee: ${esc(personName(x))}`;
      case "reviewer": return `Reviewer: ${esc(personName(x))}`;
      case "label": return x === "none" ? "No label" : x === "any" ? "Any label" : `Label: ${labelHtml(x)}`;
      case "not_label": return `Without: ${labelHtml(x)}`;
      case "milestone": return `Milestone: ${esc(milestoneName(x))}`;
      case "draft": return x === "yes" ? "Drafts only" : "No drafts";
      case "source": return `From: <span class="mono">${esc(x)}</span>`;
      case "target": return `Into: <span class="mono">${esc(x)}</span>`;
      case "reaction": return `My reaction: ${esc(reactionName(x))}`;
      case "created_from": return `Created from ${esc(x)}`;
      case "created_to": return `Created until ${esc(x)}`;
      case "updated_from": return `Updated from ${esc(x)}`;
      case "updated_to": return `Updated until ${esc(x)}`;
      default: return "";
    }
  };
  const chips = params
    .filter(([k]) => k !== "in")
    .map(([k, x]) => `<a class="chip" href="${esc(href({ params: without(k, x) }))}" title="Remove this filter"><span>${chipText(k, x)}</span>${X_ICON}<span class="sr">Remove</span></a>`)
    .join("");

  // ── quick filters: each one a link that turns it on, or off when it is on ──
  const quick = ([
    ["assignee", "me", "Assigned to me"],
    ["reviewer", "me", "Review requests for me"],
    ["author", "me", "Created by me"],
    ["draft", "no", "Hide drafts"],
  ] as const)
    .map(([k, x, text]) => {
      const on = params.some(([pk, px]) => pk === k && px === x);
      const next = on ? without(k, x) : [...params.filter(([pk]) => pk !== k), [k, x] as [string, string]];
      return `<a class="qf${on ? " on" : ""}" href="${esc(href({ params: next }))}" aria-pressed="${on}">${on ? "✓ " : ""}${text}</a>`;
    })
    .join("");

  // ── More filters ──
  const opt = (value: string, text: string, current: string | undefined) =>
    `<option value="${esc(value)}"${value === (current ?? "") ? " selected" : ""}>${esc(text)}</option>`;
  const text = (name: string, label: string, value: string | undefined, extra = "") =>
    `<div class="fld"><label for="f-${name}">${label}</label><input id="f-${name}" name="${name}" value="${esc(value ?? "")}" autocomplete="off" spellcheck="false"${extra}></div>`;
  const select = (name: string, label: string, options: string) =>
    `<div class="fld"><label for="f-${name}">${label}</label><select id="f-${name}" name="${name}">${options}</select></div>`;
  const labelBox = (name: string, title: string, picked: string[], special: boolean) => {
    const names = [...new Set([...picked.filter((l) => l !== "none" && l !== "any"), ...choices.labels.map((l) => l.name)])];
    const box = (value: string, inner: string) =>
      `<label class="lbl"><input type="checkbox" name="${name}" value="${esc(value)}"${picked.includes(value) ? " checked" : ""}>${inner}</label>`;
    const rows = [
      ...(special ? [box("none", "<i>No label</i>"), box("any", "<i>Any label</i>")] : []),
      ...names.map((n) => box(n, labelHtml(n))),
    ].join("");
    const summary = picked.length ? `${picked.length} picked` : "Any";
    return `<div class="fld"><span class="flab">${title}</span><details class="dd"><summary>${summary}</summary><div class="ddp">${
      names.length > 8 ? `<input class="ddq" type="search" placeholder="Find a label" aria-label="Find a label">` : ""
    }<div class="ddl">${rows || `<p class="none">This project has no labels.</p>`}</div></div></details></div>`;
  };
  const milestones = [...new Set([...(f.milestone && f.milestone !== "none" && f.milestone !== "any" ? [f.milestone] : []), ...choices.milestones.map((m) => m.title)])];
  const reactions = [...REACTIONS, ...(f.myReaction && !REACTIONS.some(([k]) => k === f.myReaction) && f.myReaction !== "none" && f.myReaction !== "any" ? [[f.myReaction, `:${f.myReaction}:`] as [string, string]] : [])];
  const more = params.filter(([k]) => k !== "q" && k !== "in").length + (perPage !== PER_PAGE[0] ? 1 : 0);
  const panel = `<details class="more"${more ? " open" : ""}><summary>${FILTER_ICON}More filters${more ? ` <em>${more}</em>` : ""}</summary>
<div class="grid">
  ${text("author", "Author", f.author, ` list="dl-people" placeholder="Username, or me"`)}
  ${text("not_author", "Not by", f.notAuthor, ` list="dl-people" placeholder="Username, or me"`)}
  ${text("assignee", "Assignee", f.assignee, ` list="dl-people2" placeholder="Username, me, none or any"`)}
  ${text("reviewer", "Reviewer", f.reviewer, ` list="dl-people2" placeholder="Username, me, none or any"`)}
  ${labelBox("label", "Labels (all of them)", f.labels ?? [], true)}
  ${labelBox("not_label", "Without labels", f.notLabels ?? [], false)}
  ${select("milestone", "Milestone", opt("", "Any or none", f.milestone) + opt("none", "No milestone", f.milestone) + opt("any", "Has a milestone", f.milestone) + milestones.map((m) => opt(m, m, f.milestone)).join(""))}
  ${select("draft", "Drafts", opt("", "Show drafts", f.draft) + opt("no", "Hide drafts", f.draft) + opt("yes", "Only drafts", f.draft))}
  ${text("source", "Source branch", f.sourceBranch, ` list="dl-branches" placeholder="feature/…"`)}
  ${text("target", "Target branch", f.targetBranch, ` list="dl-branches" placeholder="main"`)}
  ${select("reaction", "My reaction", opt("", "Any or none", f.myReaction) + opt("any", "I reacted", f.myReaction) + opt("none", "I didn't react", f.myReaction) + reactions.map(([k, t]) => opt(k, t, f.myReaction)).join(""))}
  ${select("per_page", "Per page", PER_PAGE.map((n) => opt(String(n), String(n), String(perPage))).join(""))}
  <div class="fld"><span class="flab">Created</span><div class="range"><input type="date" name="created_from" value="${esc(f.createdAfter ?? "")}" aria-label="Created on or after"><span>to</span><input type="date" name="created_to" value="${esc(f.createdBefore ?? "")}" aria-label="Created on or before"></div></div>
  <div class="fld"><span class="flab">Updated</span><div class="range"><input type="date" name="updated_from" value="${esc(f.updatedAfter ?? "")}" aria-label="Updated on or after"><span>to</span><input type="date" name="updated_to" value="${esc(f.updatedBefore ?? "")}" aria-label="Updated on or before"></div></div>
</div>
<div class="acts"><button class="btn" type="submit">Apply filters</button>${params.length || perPage !== PER_PAGE[0] ? `<a class="btn2" href="${esc(href({ params: [], perPage: PER_PAGE[0] }))}">Clear all</a>` : ""}</div>
</details>`;

  const keep = [
    ...(v.state === "opened" ? [] : [["state", v.state]]),
    ["sort", v.order],
  ].map(([k, x]) => `<input type="hidden" name="${k}" value="${esc(x)}">`).join("");
  return `<form method="get" class="filters mrf" id="mrf" role="search" aria-label="Filter ${host.reviewName}s">${keep}
<div class="search"><label for="f-q" class="sr">Search ${host.reviewName}s</label><input id="f-q" name="q" type="search" value="${esc(f.search ?? "")}" placeholder="Search titles and descriptions" autocomplete="off" spellcheck="false"><select name="in" aria-label="Search in">${opt("", "Title and description", f.searchIn)}${opt("title", "Title only", f.searchIn)}${opt("description", "Description only", f.searchIn)}</select><button class="btn" type="submit">Search</button></div>
<div class="quick" aria-label="Quick filters">${quick}</div>
${panel}
${chips ? `<div class="chips" aria-label="Filters in use">${chips}<a class="clear" href="${esc(href({ params: [] }))}">Clear all</a></div>` : ""}
<datalist id="dl-people"><option value="me">You (${esc(me)})</option>${peopleOpts}</datalist>
<datalist id="dl-people2"><option value="me">You (${esc(me)})</option><option value="none">Nobody</option><option value="any">Anybody</option>${peopleOpts}</datalist>
<datalist id="dl-branches">${branches.map((b) => `<option value="${esc(b)}"></option>`).join("")}</datalist>
</form>
<script>
(function () {
  var form = document.getElementById('mrf');
  // Leave empty fields out of the address.
  form.addEventListener('submit', function () {
    [].forEach.call(form.elements, function (e) { if (e.name && !e.value && e.type !== 'checkbox') e.disabled = true; });
    if (form.elements.per_page && form.elements.per_page.value === '${PER_PAGE[0]}') form.elements.per_page.disabled = true;
  });
  // Find a label in a long list.
  [].forEach.call(form.querySelectorAll('.ddq'), function (q) {
    q.addEventListener('input', function () {
      var t = q.value.trim().toLowerCase();
      [].forEach.call(q.parentNode.querySelectorAll('.lbl'), function (l) { l.hidden = t !== '' && l.textContent.toLowerCase().indexOf(t) < 0; });
    });
    q.addEventListener('keydown', function (e) { if (e.key === 'Enter') e.preventDefault(); });
  });
  // A label list says how many are picked; one dropdown open at a time, closed on Escape or a click outside.
  [].forEach.call(form.querySelectorAll('.dd'), function (d) {
    d.addEventListener('change', function () {
      var n = d.querySelectorAll('input[type=checkbox]:checked').length;
      d.querySelector('summary').textContent = n ? n + ' picked' : 'Any';
    });
    d.addEventListener('toggle', function () {
      if (d.open) [].forEach.call(form.querySelectorAll('.dd[open]'), function (o) { if (o !== d) o.open = false; });
    });
  });
  document.addEventListener('click', function (e) {
    [].forEach.call(form.querySelectorAll('.dd[open]'), function (d) { if (!d.contains(e.target)) d.open = false; });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') [].forEach.call(form.querySelectorAll('.dd[open]'), function (d) { d.open = false; d.querySelector('summary').focus(); });
  });
})();
</script>`;
}

/** A project's merge requests, each opening as a map, with labels, approvals and pipeline like GitLab's list. */
export function mergeRequestsPage(v: MergeRequestsView): string {
  const { host, project } = v;
  const base = host.projectPathFor(project.path);
  const tooBig = v.maxRepoBytes !== null && project.repositoryBytes !== null && project.repositoryBytes > v.maxRepoBytes;
  const stateLabel = (s: string) => (s === "merged" ? "Merged" : s === "closed" ? "Closed" : s === "locked" ? "Locked" : "");
  // Stacked merge requests: one that targets another's branch sits on top of it.
  const byBranch = new Map(v.mergeRequests.items.filter((m) => m.state === "opened").map((m) => [m.sourceBranch, m]));
  const parentOf = (m: MergeRequestSummary): MergeRequestSummary | undefined => {
    const below = m.state === "opened" ? byBranch.get(m.targetBranch) : undefined;
    return below && below.iid !== m.iid ? below : undefined;
  };
  const row = (m: MergeRequestSummary): string => {
    const below = parentOf(m);
    const stacked = below && below.iid !== m.iid
      ? `<span class="pill stk" title="Stacked: this one targets ${esc(host.refPrefix)}${below.iid}'s branch, ${esc(below.sourceBranch)}">${STACK_ICON}On ${esc(host.refPrefix)}${below.iid}</span>`
      : "";
    const pills = `${stacked}${m.draft ? `<span class="pill">Draft</span>` : ""}${v.state === "all" && stateLabel(m.state) ? `<span class="pill">${stateLabel(m.state)}</span>` : ""}`;
    const labels = m.labels?.length ? `<span class="labels">${m.labels.map(labelPill).join("")}</span>` : "";
    const comments = m.comments
      ? `<span class="cm" title="${m.comments} comment${m.comments === 1 ? "" : "s"}">${COMMENT_ICON}<span class="sr">${m.comments} comment${m.comments === 1 ? "" : "s"}</span><span aria-hidden="true">${m.comments}</span></span>`
      : "";
    const inner = `<span class="main"><span class="name"><bdi>${esc(m.title)}</bdi>${pills}</span>
<span class="sub"><span class="ref">${esc(host.refPrefix)}${m.iid}</span> · ${avatarHtml(m.author, "sm")} by ${esc(m.author.name)} · <span class="mono">${esc(m.sourceBranch)}</span> → <span class="mono">${esc(m.targetBranch)}</span></span>${labels}</span>
<span class="meta"><span class="facts"><span class="status" data-iid="${m.iid}"></span>${people(m)}${comments}</span><span>Updated ${esc(ago(m.updatedAt))}</span></span>`;
    // A project too big to download: the merge requests open in GitLab instead.
    return tooBig
      ? `<a class="row" href="${esc(m.webUrl)}" title="Opens in ${host.name}">${inner}</a>`
      : `<a class="row" href="${esc(host.pathFor(project.path, m.iid))}">${inner}</a>`;
  };
  // Stacks are listed together, as a tree: the one at the bottom first, and the ones
  // built on it indented under it. A stack sits where its first member would be.
  const kidsOf = new Map<number, MergeRequestSummary[]>();
  for (const m of v.mergeRequests.items) {
    const p = parentOf(m);
    if (p) kidsOf.set(p.iid, [...(kidsOf.get(p.iid) ?? []), m]);
  }
  const done = new Set<number>();
  const tree = (m: MergeRequestSummary): string => {
    done.add(m.iid);
    const kids = (kidsOf.get(m.iid) ?? []).map((k) => (done.has(k.iid) ? "" : tree(k))).join("");
    return `<li>${row(m)}${kids ? `<ul class="stree">${kids}</ul>` : ""}</li>`;
  };
  // The one at the bottom of m's stack (if branches loop, where the walk comes back round).
  const rootOf = (m: MergeRequestSummary): MergeRequestSummary => {
    const seen = new Set([m.iid]);
    let r = m;
    for (let p = parentOf(r); p && !seen.has(p.iid); p = parentOf(r)) seen.add((r = p).iid);
    return r;
  };
  const items: string[] = [];
  for (const m of v.mergeRequests.items) {
    if (done.has(m.iid)) continue;
    const root = rootOf(m);
    if (!kidsOf.has(root.iid)) {
      done.add(m.iid);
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
      : filtered
        ? `<p class="empty">No ${v.state === "all" ? "" : `${label} `}${host.reviewName}s match these filters. <a href="${esc(clearAll)}">Clear the filters</a></p>`
        : `<p class="empty">No ${v.state === "all" ? "" : `${label} `}${host.reviewName}s.</p>`;
  const query = (extra: Record<string, string>) => href({ page: Number(extra.page) });
  const tabs = STATES.map(
    ([s, name]) => `<a href="${esc(href({ state: s }))}"${s === v.state ? ` aria-current="page"` : ""}>${name}</a>`,
  ).join("");
  const filterBox = mrFilters(v, filters, perPage, fparams, href);
  return shell(
    `${project.name} · diffmap`,
    `${crumbs(host, projectParents(project), project.name.split(" / ").pop()!)}
<div class="head"><div class="proj">${letterIcon(project.name.split(" / ").pop()!, project.path)}<div><h1><bdi>${esc(project.name.split(" / ").pop()!)}</bdi></h1>${project.description ? `<p><bdi>${esc(project.description)}</bdi></p>` : ""}</div></div><a class="open" href="${esc(project.webUrl)}">Open in ${host.name}${EXT_ICON}</a></div>
${
  tooBig
    ? `<p class="notice">This project's code is ${formatBytes(project.repositoryBytes!)}, and diffmap opens projects up to ${formatBytes(v.maxRepoBytes!)}, so its ${host.reviewName}s can't be shown as a map. They open in ${host.name}.</p>`
    : ""
}
${filterBox}
<div class="tabbar"><nav class="tabs" aria-label="${host.reviewName}s by state">${tabs}</nav>${sortMenu("sort", MR_ORDERS, v.order, [
    ...(v.state === "opened" ? [] : [["state", v.state] as [string, string]]),
    ...fparams,
    ...(perPage !== PER_PAGE[0] ? [["per_page", String(perPage)] as [string, string]] : []),
  ])}</div>
${list}
${pager(v.mergeRequests, (page) => query({ page: String(page) }))}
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
    userMenu(v.user, v.admin ?? false),
  );
}

export function errorPage(title: string, message: string, back = "/"): string {
  return shell(
    `${title} · diffmap`,
    `<div style="text-align:center"><span aria-hidden="true" style="display:inline-flex; align-items:center; justify-content:center; width:64px; height:64px; margin-bottom:12px; border-radius:50%; background:var(--err-bg); color:var(--err-fg)"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M12 7.5v5.5M12 16.5v.01"></path></svg></span><h1>${esc(title)}</h1><p>${esc(message)}</p><a class="btn" href="${esc(back)}">Back</a></div>`,
  );
}

/**
 * Shown while an MR's code downloads and is analysed. It asks the server for
 * progress about once a second and reloads into the map when it is ready.
 */
export function loadingPage(title: string, statusUrl: string, status: PreparingStatus): string {
  return shell(
    `${title} · diffmap`,
    `<style>
  .steps { list-style:none; padding:0; margin:20px 0 16px; display:flex; flex-direction:column; gap:4px; }
  .steps li { display:flex; align-items:center; gap:12px; min-height:32px; color:var(--muted); }
  .steps li::before { content:""; width:20px; height:20px; border-radius:999px; border:2px solid var(--line-strong); flex:none; }
  .steps li.on { color:var(--fg); font-weight:600; }
  .steps li.on::before { border-color:color-mix(in srgb, var(--confirm) 30%, var(--panel)); border-top-color:var(--confirm); animation:spin .8s linear infinite; }
  @media (prefers-reduced-motion: reduce) { .steps li.on::before, .fill.unknown { animation:none; } }
  .steps li.done { color:var(--text); }
  .steps li.done::before { border-color:var(--ok); background:var(--ok) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 12.5l4.5 4.5L19 7.5'/%3E%3C/svg%3E") center / 12px no-repeat; }
  @keyframes spin { to { transform:rotate(360deg); } }
  .track { height:8px; border-radius:4px; background:var(--hover); overflow:hidden; position:relative; }
  .fill { height:8px; width:0; border-radius:4px; background:var(--confirm); transition:width .4s; }
  .fill.unknown { width:30%; position:absolute; animation:slide 1.4s ease-in-out infinite; }
  @keyframes slide { from { left:-30%; } to { left:100%; } }
  .detail { display:flex; justify-content:space-between; gap:12px; margin-top:8px; font-size:13px; color:var(--muted); }
  .detail #step { color:var(--text); }
  #err { display:none; }
  #err .btn { width:auto; }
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
