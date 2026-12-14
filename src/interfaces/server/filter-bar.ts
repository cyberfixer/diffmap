import type { Label, MergeRequestFilters, Person, UserRef } from "../../application/ports/merge-request.port.js";
import { avatarHtml, labelPill } from "../html/badges.js";
import { filterParams, filterTokens, type FilterToken } from "./mr-filters.js";

/**
 * GitLab's filtered search bar, for a project's list of merge requests: one box
 * where each filter is a token (Author = @sara, Label != ~bug) and the rest of
 * the text is a search. Clicking the box lists what to filter by; after picking
 * one, pick "is" or "is not", then a value from suggestions (people and branches
 * are asked of GitLab as you type). Recent searches are kept in the browser.
 *
 * Without scripts the box is a plain search with the tokens in use, each removable.
 */

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const scriptJson = (v: unknown): string =>
  JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/** Names of the token types, as the bar shows them. */
export const TOKEN_NAMES: Record<string, string> = {
  assignee: "Assignee",
  author: "Author",
  created_after: "Created after",
  created_before: "Created before",
  draft: "Draft",
  label: "Label",
  milestone: "Milestone",
  my_reaction: "My reaction",
  reviewer: "Reviewer",
  search_within: "Search within",
  source_branch: "Source branch",
  target_branch: "Target branch",
  updated_after: "Updated after",
  updated_before: "Updated before",
};

/** GitLab's emoji names offered for "My reaction", with how they look. */
export const EMOJI: [string, string][] = [
  ["thumbsup", "👍"], ["thumbsdown", "👎"], ["tada", "🎉"], ["heart", "❤️"], ["rocket", "🚀"], ["eyes", "👀"],
  ["smile", "😄"], ["laughing", "😆"], ["confused", "😕"], ["thinking", "🤔"], ["fire", "🔥"], ["100", "💯"],
  ["white_check_mark", "✅"], ["x", "❌"], ["clap", "👏"], ["pray", "🙏"],
];

export interface FilterBarView {
  /** The list's address without a query, e.g. /team/api/-/merge_requests. */
  base: string;
  /** Kept as they are by a new search: state, sort, per_page. */
  keep: [string, string][];
  filters: MergeRequestFilters;
  /** For the person filters: the project's members and the people on this page. */
  people: UserRef[];
  me: Person;
  labels: Label[];
  milestones: string[];
  /** Where the bar asks for people and branches: /api/<project>/-/merge_requests. */
  api: string;
  /** Where recent searches are kept in the browser, per project. */
  recentKey: string;
}

/** How a token's value reads, as HTML (the script draws the same). */
function valueHtml(t: FilterToken, v: FilterBarView): string {
  const special = (x: string) => (x === "none" ? "None" : x === "any" ? "Any" : "");
  if (special(t.value) && t.type !== "draft") return esc(special(t.value));
  switch (t.type) {
    case "author":
    case "assignee":
    case "reviewer": {
      const name = t.value === "me" ? v.me.username : t.value;
      const p = name === v.me.username ? { ...v.me } : v.people.find((u) => u.username === name);
      return p ? `${avatarHtml({ name: p.name, username: p.username, avatarUrl: p.avatarUrl ?? null }, "sm")}<span>${esc(p.name)}</span>` : `<span>@${esc(name)}</span>`;
    }
    case "label":
      return labelPill(v.labels.find((l) => l.name === t.value) ?? { name: t.value, color: "#737278", textColor: "#FFFFFF", description: "" });
    case "milestone":
      return `<span>%${esc(t.value)}</span>`;
    case "my_reaction": {
      const e = EMOJI.find(([n]) => n === t.value);
      return e ? `<span class="emo">${e[1]}</span><span>${esc(t.value)}</span>` : `<span>:${esc(t.value)}:</span>`;
    }
    case "draft":
      return t.value === "yes" ? "Yes" : "No";
    case "search_within":
      return t.value === "title" ? "Titles" : "Descriptions";
    default:
      return `<span class="mono">${esc(t.value)}</span>`;
  }
}

const SEARCH_ICON = `<svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5"></circle><path d="M10.5 10.5L14 14"></path></svg>`;
const CLOCK_ICON = `<svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"></circle><path d="M8 4.5V8l2.4 1.6"></path></svg>`;
const X_ICON = `<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"></path></svg>`;

/** The bar, as a GET form: it works without scripts, and the script takes it over. */
export function filterBarHtml(v: FilterBarView): string {
  const tokens = filterTokens(v.filters);
  const params = filterParams(v.filters);
  const url = (p: [string, string][]) => {
    const q = new URLSearchParams([...v.keep, ...p]).toString();
    return q ? `${v.base}?${q}` : v.base;
  };
  // Without a script, × on a token reloads the list without it.
  const without = (t: FilterToken) => {
    const rest = filterTokens(v.filters).filter((x) => x !== t && !(x.type === t.type && x.op === t.op && x.value === t.value));
    const f: MergeRequestFilters = {};
    // Rebuild the filters from the tokens left (search text stays).
    if (v.filters.search) f.search = v.filters.search;
    for (const r of rest) applyToken(f, r);
    return url(filterParams(f));
  };
  const pills = tokens
    .map(
      (t, i) =>
        `<span class="tok" data-i="${i}"><span class="tk-t">${esc(TOKEN_NAMES[t.type] ?? t.type)}</span><span class="tk-o" title="${t.op === "=" ? "is" : "is not"}">${t.op}</span><span class="tk-v">${valueHtml(t, v)}<a class="tk-x" href="${esc(without(t))}" aria-label="Remove ${esc(TOKEN_NAMES[t.type] ?? t.type)} filter">${X_ICON}</a></span></span>`,
    )
    .join("");
  const hidden = [...v.keep, ...params.filter(([k]) => k !== "search")]
    .map(([k, x]) => `<input type="hidden" name="${esc(k)}" value="${esc(x)}">`)
    .join("");
  const data = {
    base: v.base,
    keep: v.keep,
    tokens: tokens.map((t, i) => ({ ...t, html: valueHtml(t, v), i })),
    names: TOKEN_NAMES,
    me: { name: v.me.name, username: v.me.username, avatarUrl: v.me.avatarUrl ?? null },
    people: v.people.map((u) => ({ name: u.name, username: u.username, avatarUrl: u.avatarUrl })),
    labels: v.labels.map((l) => ({ name: l.name, color: l.color, textColor: l.textColor, description: l.description })),
    milestones: v.milestones,
    emoji: EMOJI,
    api: v.api,
    recentKey: v.recentKey,
  };
  const any = tokens.length > 0 || !!v.filters.search;
  return `<form class="fsb" id="fsb" method="get" action="${esc(v.base)}" role="search" aria-label="Search or filter merge requests">${hidden}
<button class="fsb-recent" id="fsb-recent" type="button" title="Recent searches" aria-label="Recent searches" aria-haspopup="true" aria-expanded="false">${CLOCK_ICON}</button>
<div class="fsb-box" id="fsb-box"><span class="fsb-toks" id="fsb-toks">${pills}</span><input class="fsb-in" id="fsb-in" name="search" value="${esc(v.filters.search ?? "")}" placeholder="${any ? "" : "Search or filter results…"}" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="fsb-dd" aria-label="Search or filter results"></div>
${any ? `<a class="fsb-clear" id="fsb-clear" href="${esc(url([]))}" title="Clear" aria-label="Clear">${X_ICON}</a>` : ""}
<button class="fsb-go" type="submit" title="Search" aria-label="Search">${SEARCH_ICON}</button>
<div class="fsb-dd" id="fsb-dd" role="listbox" hidden></div>
</form>
<script type="application/json" id="fsb-data">${scriptJson(data)}</script>
<script>${FILTER_BAR_SCRIPT}</script>`;
}

/** Put one token back into filters (the opposite of filterTokens). */
export function applyToken(f: MergeRequestFilters, t: FilterToken): void {
  const not = t.op === "!=";
  switch (t.type) {
    case "author": f[not ? "notAuthor" : "author"] = t.value; break;
    case "assignee": f[not ? "notAssignee" : "assignee"] = t.value; break;
    case "reviewer": f[not ? "notReviewer" : "reviewer"] = t.value; break;
    case "label": (not ? (f.notLabels ??= []) : (f.labels ??= [])).push(t.value); break;
    case "milestone": f[not ? "notMilestone" : "milestone"] = t.value; break;
    case "my_reaction": f[not ? "notMyReaction" : "myReaction"] = t.value; break;
    case "draft": f.draft = t.value === "yes" ? "yes" : "no"; break;
    case "source_branch": f.sourceBranch = t.value; break;
    case "target_branch": f.targetBranch = t.value; break;
    case "created_after": f.createdAfter = t.value; break;
    case "created_before": f.createdBefore = t.value; break;
    case "updated_after": f.updatedAfter = t.value; break;
    case "updated_before": f.updatedBefore = t.value; break;
    case "search_within": if (t.value === "title" || t.value === "description") f.searchIn = t.value; break;
  }
}

export const FILTER_BAR_STYLE = `
  .listbar { display:flex; align-items:flex-start; gap:8px; padding:12px; margin:0 0 0; background:var(--side); border:1px solid var(--line); border-top:0; flex-wrap:wrap; }
  .fsb { --tk-bg:var(--hover); --tk-bg2:color-mix(in srgb, var(--line) 85%, var(--panel)); --tk-bg3:color-mix(in srgb, var(--line-strong) 60%, var(--panel));
         position:relative; flex:1 1 480px; min-width:0; display:flex; align-items:stretch; margin:0; border:1px solid var(--input); border-radius:4px; background:var(--panel); }
  .fsb:focus-within { border-color:var(--accent); box-shadow:0 0 0 1px var(--accent); }
  .fsb svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
  .fsb-recent, .fsb-go, .fsb-clear { flex:none; display:inline-flex; align-items:center; justify-content:center; width:34px; min-height:32px; padding:0;
      border:0; background:transparent; color:var(--muted); cursor:pointer; }
  .fsb-recent { border-right:1px solid var(--line); border-radius:3px 0 0 3px; }
  .fsb-go { border-left:1px solid var(--line); border-radius:0 3px 3px 0; }
  .fsb-recent:hover, .fsb-go:hover, .fsb-clear:hover { background:var(--hover); color:var(--fg); text-decoration:none; }
  .fsb-box { flex:1; min-width:0; display:flex; flex-wrap:wrap; align-items:center; gap:4px; padding:3px 6px; cursor:text; }
  .fsb-toks { display:contents; }
  .fsb-in { flex:1 1 120px; min-width:120px; width:auto !important; min-height:24px !important; padding:0 2px !important; border:0 !important; outline:0; background:transparent;
      box-shadow:none !important; font:14px 'Inter', system-ui, sans-serif; color:var(--fg); }
  .fsb-in:focus-visible { outline:0 !important; }
  /* A token: name, operator and value, each its own segment, like GitLab's. */
  .tok { display:inline-flex; align-items:stretch; max-width:100%; min-height:24px; border-radius:4px; font-size:13px; line-height:16px; cursor:pointer; }
  .tok > span { display:inline-flex; align-items:center; gap:4px; padding:0 6px; white-space:nowrap; }
  .tk-t { background:var(--tk-bg); color:var(--fg); border-radius:4px 0 0 4px; }
  .tk-o { background:var(--tk-bg2); color:var(--fg); font-family:'JetBrains Mono', ui-monospace, monospace; font-size:12px; font-variant-ligatures:none; font-feature-settings:"liga" 0, "calt" 0; }
  .tk-v { background:var(--tk-bg3); color:var(--fg); border-radius:0 4px 4px 0; overflow:hidden; text-overflow:ellipsis; max-width:280px; }
  .tok.pending .tk-v:empty, .tok.pending .tk-o:empty { display:none; }
  .tok.pending .tk-t:last-child, .tok.pending .tk-o:last-of-type { border-radius:4px; }
  .tok.pending .tk-o:not(:empty) { border-radius:0 4px 4px 0; }
  .tk-v .gl-label { min-height:16px; font-size:12px; line-height:16px; }
  .tk-v .av.sm { width:16px; height:16px; font-size:9px; }
  .tk-v .emo { font-size:14px; }
  .tk-x { display:inline-flex; align-items:center; margin:0 -2px 0 2px; padding:1px; border:0; border-radius:3px; background:transparent; color:var(--muted); cursor:pointer; }
  .tk-x:hover { background:var(--line-strong); color:var(--fg); }
  .tk-x svg { width:12px; height:12px; }
  .fsb-dd { position:absolute; z-index:20; top:calc(100% + 4px); left:0; width:min(340px, 100%); max-height:380px; overflow:auto; padding:4px; background:var(--panel);
      border:1px solid var(--line-strong); border-radius:6px; box-shadow:0 8px 28px rgba(0,0,0,.18); }
  .fsb-dd .hd { padding:6px 8px 4px; font-size:12px; font-weight:600; color:var(--muted); }
  .fsb-dd .it { display:flex; align-items:center; gap:8px; width:100%; min-height:32px; padding:4px 8px; border:0; border-radius:4px; background:transparent;
      color:var(--text); font:14px 'Inter', system-ui, sans-serif; text-align:left; cursor:pointer; }
  .fsb-dd .it.on, .fsb-dd .it:hover { background:var(--hover); color:var(--fg); }
  .fsb-dd .it .sub { margin-left:auto; color:var(--muted); font-size:12px; }
  .fsb-dd .it .op { flex:none; width:22px; font-family:'JetBrains Mono', ui-monospace, monospace; color:var(--muted); font-variant-ligatures:none; font-feature-settings:"liga" 0, "calt" 0; }
  .fsb-dd .it .dot { flex:none; width:12px; height:12px; border-radius:50%; }
  .fsb-dd .it .emo { width:18px; text-align:center; }
  .fsb-dd .it .un { color:var(--muted); font-size:12px; }
  .fsb-dd .sep { height:1px; margin:4px 0; background:var(--line); }
  .fsb-dd .none { padding:8px; color:var(--muted); font-size:13px; }
  .fsb-dd input[type=date] { margin:4px 0; }
  .fsb-dd .clr { color:var(--accent); }
  .tabs a .cnt { display:inline-block; min-width:20px; margin-left:6px; padding:0 6px; border-radius:999px; background:var(--hover); color:var(--muted);
      font-size:12px; font-weight:500; line-height:18px; text-align:center; }
  .tabs a .cnt:empty { display:none; }
  .sortctl { flex:none; display:flex; align-items:stretch; margin:0; }
  .sortctl select { min-height:34px; padding:0 8px; border:1px solid var(--line-strong); border-radius:4px 0 0 4px; background:var(--panel); color:var(--text);
      font:500 14px 'Inter', system-ui, sans-serif; }
  .sortctl .sdir { display:inline-flex; align-items:center; justify-content:center; width:34px; border:1px solid var(--line-strong); border-left:0;
      border-radius:0 4px 4px 0; background:var(--panel); color:var(--text); }
  .sortctl .sdir:hover { background:var(--hover); text-decoration:none; }
  .sortctl .sdir svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
  .myappr { flex:none; display:flex; align-items:stretch; margin:0; }
  .myappr a { display:inline-flex; align-items:center; gap:6px; min-height:34px; padding:0 12px; border:1px solid var(--line-strong);
      background:var(--panel); color:var(--text); font:500 14px 'Inter', system-ui, sans-serif; white-space:nowrap; }
  .myappr a:first-child { border-radius:4px 0 0 4px; }
  .myappr a + a { border-left:0; border-radius:0 4px 4px 0; }
  .myappr a:only-child { border-radius:4px; }
  .myappr a:hover { background:var(--hover); text-decoration:none; }
  .myappr a[aria-pressed="true"] { background:var(--accent-bg); color:var(--accent); }
  .myappr svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
  .listfoot { display:flex; align-items:center; justify-content:center; gap:16px; flex-wrap:wrap; margin-top:-8px; }
  .listfoot .pager { margin-top:0; }
  .psize { display:flex; align-items:center; gap:8px; margin:0; font-size:14px; color:var(--muted); }
  .psize label { margin:0; font-size:14px; font-weight:400; color:var(--muted); }
  .psize select { min-height:32px; padding:0 8px; border:1px solid var(--line-strong); border-radius:4px; background:var(--panel); color:var(--text); font:14px 'Inter', system-ui, sans-serif; }
  @media (max-width:560px) { .sortctl { flex:1 1 100%; } .sortctl select { flex:1; } }
`;

/** The browser side of the bar. No template-literal syntax, so it can live in a TS string. */
const FILTER_BAR_SCRIPT = String.raw`
(function () {
  var D = JSON.parse(document.getElementById('fsb-data').textContent);
  var form = document.getElementById('fsb'), box = document.getElementById('fsb-box'), toksEl = document.getElementById('fsb-toks');
  var input = document.getElementById('fsb-in'), dd = document.getElementById('fsb-dd'), recentBtn = document.getElementById('fsb-recent');
  var B = window.diffmapBadges;
  var X = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"></path></svg>';
  // What can be filtered by, GitLab's order (alphabetical). one: a single token per operator.
  var TYPES = [
    { k: 'assignee', kind: 'user', ops: ['=', '!='], special: true, one: true },
    { k: 'author', kind: 'user', ops: ['=', '!='], one: true },
    { k: 'created_after', kind: 'date', ops: ['='], one: true },
    { k: 'created_before', kind: 'date', ops: ['='], one: true },
    { k: 'draft', kind: 'list', ops: ['='], one: true, values: [['yes', 'Yes'], ['no', 'No']] },
    { k: 'label', kind: 'label', ops: ['=', '!='], special: true },
    { k: 'milestone', kind: 'milestone', ops: ['=', '!='], special: true, one: true },
    { k: 'my_reaction', kind: 'emoji', ops: ['=', '!='], special: true, one: true },
    { k: 'reviewer', kind: 'user', ops: ['=', '!='], special: true, one: true },
    { k: 'search_within', kind: 'list', ops: ['='], one: true, values: [['title', 'Titles'], ['description', 'Descriptions']] },
    { k: 'source_branch', kind: 'branch', ops: ['='], one: true },
    { k: 'target_branch', kind: 'branch', ops: ['='], one: true },
    { k: 'updated_after', kind: 'date', ops: ['='], one: true },
    { k: 'updated_before', kind: 'date', ops: ['='], one: true }
  ];
  function typeOf(k) { for (var i = 0; i < TYPES.length; i++) if (TYPES[i].k === k) return TYPES[i]; return null; }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  var tokens = D.tokens.map(function (t) { return { type: t.type, op: t.op, value: t.value, html: t.html }; });
  var pending = null; // { type, op } while a token is being made
  var items = [], at = -1, mode = null; // the dropdown's entries, the highlighted one, and what it lists

  // ── tokens in the box ──
  function valueEl(t) {
    var s = el('span', 'tk-v');
    if (t.html) { s.innerHTML = t.html; return s; }
    if (t.value === 'none' || t.value === 'any') { s.textContent = t.value === 'none' ? 'None' : 'Any'; return s; }
    var ty = typeOf(t.type);
    if (ty.kind === 'user') {
      var u = person(t.value);
      if (u) { s.appendChild(B.avatar(u, 'sm')); s.appendChild(el('span', '', u.name)); } else s.textContent = '@' + t.value;
    } else if (ty.kind === 'label') s.appendChild(B.label(label(t.value) || { name: t.value, color: '#737278', textColor: '#FFFFFF' }));
    else if (ty.kind === 'milestone') s.textContent = '%' + t.value;
    else if (ty.kind === 'emoji') { var e = emoji(t.value); s.innerHTML = e ? '<span class="emo">' + e + '</span><span>' + esc(t.value) + '</span>' : ':' + esc(t.value) + ':'; }
    else if (ty.kind === 'list') ty.values.forEach(function (v) { if (v[0] === t.value) s.textContent = v[1]; });
    else { s.appendChild(el('span', 'mono', t.value)); }
    return s;
  }
  function tokenEl(t, i) {
    var e = el('span', 'tok' + (t.op === '!=' ? ' ne' : ''));
    e.appendChild(el('span', 'tk-t', D.names[t.type] || t.type));
    var o = el('span', 'tk-o', t.op); o.title = t.op === '=' ? 'is' : 'is not';
    e.appendChild(o);
    var v = valueEl(t), x = el('button', 'tk-x');
    x.type = 'button'; x.innerHTML = X; x.setAttribute('aria-label', 'Remove ' + (D.names[t.type] || t.type) + ' filter');
    x.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
    x.addEventListener('click', function (ev) { ev.stopPropagation(); tokens.splice(i, 1); submit(); });
    v.appendChild(x);
    e.appendChild(v);
    // Click a token to change it: it comes back to the box, with its value to edit.
    e.addEventListener('click', function () { tokens.splice(i, 1); edit(t); });
    return e;
  }
  function draw() {
    toksEl.textContent = '';
    tokens.forEach(function (t, i) { toksEl.appendChild(tokenEl(t, i)); });
    if (pending) {
      var p = el('span', 'tok pending' + (pending.op === '!=' ? ' ne' : ''));
      p.appendChild(el('span', 'tk-t', D.names[pending.type]));
      if (pending.op) p.appendChild(el('span', 'tk-o', pending.op));
      toksEl.appendChild(p);
    }
    input.placeholder = tokens.length || pending || input.value ? '' : 'Search or filter results…';
  }
  function edit(t) {
    pending = { type: t.type, op: t.op };
    input.value = t.value === 'none' || t.value === 'any' ? '' : t.value;
    draw(); input.focus(); open();
  }

  // ── lookups ──
  function person(name) {
    if (name === 'me' || name === D.me.username) return D.me;
    for (var i = 0; i < D.people.length; i++) if (D.people[i].username === name) return D.people[i];
    return null;
  }
  function label(name) { for (var i = 0; i < D.labels.length; i++) if (D.labels[i].name === name) return D.labels[i]; return null; }
  function emoji(name) { for (var i = 0; i < D.emoji.length; i++) if (D.emoji[i][0] === name) return D.emoji[i][1]; return ''; }
  function has(type, op, value) {
    return tokens.some(function (t) { return t.type === type && t.op === op && (value === undefined || t.value === value); });
  }
  /** Asked of the server as you type: people and branches. */
  var cache = {}, timer = null;
  function ask(what, q, done) {
    var key = what + ':' + q;
    if (cache[key]) return done(cache[key]);
    clearTimeout(timer);
    timer = setTimeout(function () {
      fetch(D.api + '/' + what + '?q=' + encodeURIComponent(q), { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { cache[key] = (j && j[what]) || []; done(cache[key]); })
        .catch(function () { done([]); });
    }, cache[what + ':'] ? 150 : 0);
  }

  // ── the dropdown ──
  function close() { dd.hidden = true; dd.textContent = ''; items = []; at = -1; mode = null; input.setAttribute('aria-expanded', 'false'); recentBtn.setAttribute('aria-expanded', 'false'); }
  function show() { dd.hidden = !dd.childNodes.length; input.setAttribute('aria-expanded', String(!dd.hidden)); }
  function item(content, pick, opts) {
    var b = el('button', 'it');
    b.type = 'button'; b.tabIndex = -1;
    b.setAttribute('role', 'option');
    if (typeof content === 'string') b.textContent = content; else content.forEach(function (c) { b.appendChild(c); });
    b.addEventListener('mousedown', function (e) { e.preventDefault(); });
    b.addEventListener('click', function () { pick(); });
    b.addEventListener('mousemove', function () { highlight(items.indexOf(b)); });
    dd.appendChild(b);
    items.push(b);
    b._pick = pick;
    return b;
  }
  function head(text) { dd.appendChild(el('div', 'hd', text)); }
  function sep() { dd.appendChild(el('div', 'sep')); }
  function highlight(i) {
    if (at >= 0 && items[at]) items[at].classList.remove('on');
    at = i;
    if (at >= 0 && items[at]) { items[at].classList.add('on'); items[at].scrollIntoView({ block: 'nearest' }); }
  }
  function match(text, q) { return !q || text.toLowerCase().indexOf(q.toLowerCase()) >= 0; }

  function open() {
    dd.textContent = ''; items = []; at = -1; mode = 'bar';
    var q = input.value.trim();
    if (!pending) {
      // What to filter by. With text typed, the first choice is to search for it.
      if (q) { item([el('span', '', 'Search for this text')], submit); highlight(0); }
      var list = TYPES.filter(function (t) {
        var free = t.ops.some(function (o) { return !(t.one && has(t.k, o)); });
        return free && match(D.names[t.k], q);
      });
      if (list.length && q) sep();
      list.forEach(function (t) {
        item([el('span', '', D.names[t.k])], function () {
          pending = { type: t.k, op: null };
          input.value = '';
          var ops = t.ops.filter(function (o) { return !(t.one && has(t.k, o)); });
          if (ops.length === 1) pending.op = ops[0];
          draw(); open();
        });
      });
    } else if (!pending.op) {
      var ty = typeOf(pending.type);
      ty.ops.forEach(function (o) {
        if (ty.one && has(ty.k, o)) return;
        item([el('span', 'op', o), el('span', '', o === '=' ? 'is' : 'is not')], function () { pending.op = o; input.value = ''; draw(); open(); });
      });
      highlight(0);
    } else values(q);
    show();
  }

  /** Suggestions for the value of the token being made. */
  function values(q) {
    var ty = typeOf(pending.type), op = pending.op;
    function pick(v, html) {
      if (ty.kind === 'user' || ty.kind === 'label' || ty.kind === 'milestone') v = String(v).replace(/^[@~%]/, '');
      tokens.push({ type: ty.k, op: op, value: v, html: html || null });
      pending = null; input.value = '';
      draw(); open();
    }
    if (ty.special && op === '=') {
      ['none', 'any'].forEach(function (v) { if (match(v, q)) item(v === 'none' ? 'None' : 'Any', function () { pick(v); }); });
      if (items.length) sep();
    }
    var typed = function (exists) {
      if (q && !exists) item([el('span', '', 'Use “' + q + '”')], function () { pick(q); });
    };
    if (ty.kind === 'list') ty.values.forEach(function (v) { if (match(v[1], q)) item(v[1], function () { pick(v[0]); }); });
    else if (ty.kind === 'label') {
      var exact = false;
      D.labels.forEach(function (l) {
        if (!match(l.name, q) || has('label', op, l.name)) return;
        if (l.name === q) exact = true;
        var dot = el('span', 'dot'); dot.style.background = /^#[0-9a-f]{3,8}$/i.test(l.color) ? l.color : '#737278';
        item([dot, el('span', '', l.name)], function () { pick(l.name); });
      });
      if (!D.labels.length && !q) dd.appendChild(el('div', 'none', 'This project has no labels.'));
      typed(exact);
    } else if (ty.kind === 'milestone') {
      var exactM = false;
      D.milestones.forEach(function (m) { if (match(m, q)) { if (m === q) exactM = true; item([el('span', '', m)], function () { pick(m); }); } });
      typed(exactM);
    } else if (ty.kind === 'emoji') {
      var exactE = false;
      D.emoji.forEach(function (e) {
        if (!match(e[0], q)) return;
        if (e[0] === q) exactE = true;
        item([el('span', 'emo', e[1]), el('span', '', e[0])], function () { pick(e[0]); });
      });
      typed(exactE);
    } else if (ty.kind === 'date') {
      var d = el('input'); d.type = 'date'; d.value = /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : '';
      d.setAttribute('aria-label', D.names[ty.k]);
      d.addEventListener('change', function () { if (d.value) { pick(d.value); input.focus(); } });
      d.addEventListener('mousedown', function (e) { e.stopPropagation(); });
      dd.appendChild(d);
      var today = new Date(), days = function (n) { var x = new Date(today.getTime() - n * 864e5); return x.toISOString().slice(0, 10); };
      [['Today', 0], ['A week ago', 7], ['A month ago', 30], ['Three months ago', 91]].forEach(function (p) {
        var v = days(p[1]);
        item([el('span', '', p[0]), el('span', 'sub', v)], function () { pick(v); });
      });
      if (/^\d{4}-\d{2}-\d{2}$/.test(q)) item([el('span', '', 'Use ' + q)], function () { pick(q); });
    } else if (ty.kind === 'user') {
      var draw1 = function (list) {
        if (mode !== 'bar' || !pending || pending.type !== ty.k) return;
        var seen = {};
        var all = [D.me].concat(list, D.people).filter(function (u) {
          if (seen[u.username] || (q && !match(u.name + ' ' + u.username, q))) return false;
          seen[u.username] = true;
          return !has(ty.k, op, u.username);
        });
        all.slice(0, 20).forEach(function (u) {
          var b = item([B.avatar(u, 'sm'), el('span', '', u.name), el('span', 'un', '@' + u.username)], function () { pick(u.username); });
          if (u.username === D.me.username) b.appendChild(el('span', 'sub', 'you'));
        });
        typed(all.some(function (u) { return u.username === q.replace(/^@/, ''); }));
        if (at < 0 && items.length) highlight(0);
        show();
      };
      draw1([]);
      ask('users', q, function (list) { if (pending && pending.type === ty.k && input.value.trim() === q) { dd.textContent = ''; items = []; at = -1; if (ty.special && op === '=') { ['none', 'any'].forEach(function (v) { if (match(v, q)) item(v === 'none' ? 'None' : 'Any', function () { pick(v); }); }); if (items.length) sep(); } draw1(list); } });
      return;
    } else if (ty.kind === 'branch') {
      dd.appendChild(el('div', 'none', 'Finding branches…'));
      ask('branches', q, function (list) {
        if (!pending || pending.type !== ty.k || input.value.trim() !== q) return;
        dd.textContent = ''; items = []; at = -1;
        list.forEach(function (b) { item([el('span', 'mono', b)], function () { pick(b); }); });
        typed(list.indexOf(q) >= 0);
        if (!items.length) dd.appendChild(el('div', 'none', 'No branches match.'));
        if (items.length) highlight(0);
        show();
      });
    }
    if (at < 0 && items.length) highlight(0);
  }

  // ── recent searches, kept in this browser per project ──
  function recent() { try { return JSON.parse(localStorage.getItem(D.recentKey) || '[]'); } catch (e) { return []; } }
  function describe() {
    var parts = tokens.map(function (t) {
      var v = t.value === 'none' ? 'None' : t.value === 'any' ? 'Any' : t.value;
      var ty = typeOf(t.type);
      if (ty.kind === 'user' && v !== 'None' && v !== 'Any') v = '@' + v;
      if (ty.kind === 'label' && v !== 'None' && v !== 'Any') v = '~' + v;
      if (ty.kind === 'milestone' && v !== 'None' && v !== 'Any') v = '%' + v;
      return D.names[t.type] + ' ' + t.op + ' ' + v;
    });
    var q = input.value.trim();
    if (q) parts.push(q);
    return parts.join(' · ');
  }
  function remember(query) {
    if (!query) return;
    var list = recent().filter(function (r) { return r.q !== query; });
    list.unshift({ q: query, label: describe() });
    try { localStorage.setItem(D.recentKey, JSON.stringify(list.slice(0, 5))); } catch (e) { /* private mode */ }
  }
  recentBtn.addEventListener('click', function () {
    if (mode === 'recent') { close(); return; }
    dd.textContent = ''; items = []; at = -1; mode = 'recent';
    var list = recent();
    head('Recent searches');
    if (!list.length) dd.appendChild(el('div', 'none', "You don't have any recent searches."));
    list.forEach(function (r) { item([el('span', '', r.label)], function () { location.href = url(r.q); }); });
    if (list.length) {
      sep();
      var c = item([el('span', 'clr', 'Clear recent searches')], function () { try { localStorage.removeItem(D.recentKey); } catch (e) { /* ignore */ } close(); });
      c.classList.add('clr');
    }
    dd.hidden = false;
    recentBtn.setAttribute('aria-expanded', 'true');
  });

  // ── searching ──
  function filterQuery() {
    var p = [], q = input.value.trim();
    function gl(v) { return v === 'none' ? 'None' : v === 'any' ? 'Any' : v; }
    if (q) p.push(['search', q]);
    tokens.forEach(function (t) {
      var not = t.op === '!=', v = t.value;
      switch (t.type) {
        case 'author': p.push([not ? 'not[author_username]' : 'author_username', v]); break;
        case 'assignee': case 'reviewer':
          if (not) p.push(['not[' + t.type + '_username]', v]);
          else if (v === 'none' || v === 'any') p.push([t.type + '_id', gl(v)]);
          else p.push([t.type + '_username', v]);
          break;
        case 'label': p.push([not ? 'not[label_name][]' : 'label_name[]', gl(v)]); break;
        case 'milestone': p.push([not ? 'not[milestone_title]' : 'milestone_title', gl(v)]); break;
        case 'my_reaction': p.push([not ? 'not[my_reaction_emoji]' : 'my_reaction_emoji', gl(v)]); break;
        case 'search_within': if (q) p.push(['in', v]); break;
        default: p.push([t.type, v]); // draft, source_branch, target_branch, created_after...
      }
    });
    return new URLSearchParams(p).toString();
  }
  function url(query) {
    var q = new URLSearchParams(D.keep).toString();
    var all = [q, query].filter(Boolean).join('&');
    return D.base + (all ? '?' + all : '');
  }
  function submit() {
    var query = filterQuery();
    remember(query);
    location.href = url(query);
  }
  form.addEventListener('submit', function (e) { e.preventDefault(); submit(); });

  // ── typing ──
  box.addEventListener('mousedown', function (e) { if (e.target === box) { e.preventDefault(); input.focus(); open(); } });
  input.addEventListener('focus', function () { if (mode !== 'recent') open(); });
  input.addEventListener('click', function () { if (dd.hidden) open(); });
  input.addEventListener('input', function () { draw(); open(); });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (dd.hidden) open();
      if (!items.length) return;
      e.preventDefault();
      highlight(e.key === 'ArrowDown' ? (at + 1) % items.length : (at <= 0 ? items.length : at) - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!dd.hidden && at >= 0 && items[at]) items[at]._pick();
      else submit();
    } else if (e.key === 'Escape') {
      if (pending) { pending = null; input.value = ''; draw(); open(); } else close();
    } else if (e.key === 'Backspace' && !input.value) {
      // Step back: the operator, then the token being made, then the last token, to change it.
      if (pending && pending.op && typeOf(pending.type).ops.length > 1) { pending.op = null; draw(); open(); e.preventDefault(); }
      else if (pending) { pending = null; draw(); open(); e.preventDefault(); }
      else if (tokens.length) { edit(tokens.pop()); e.preventDefault(); }
    } else if (!pending && (e.key === ':' || e.key === '=')) {
      // "author:" or "label=" picks that filter, as typing a token's name does in GitLab.
      var name = input.value.trim().toLowerCase().replace(/[\s-]+/g, '_');
      var ty = typeOf(name) || TYPES.filter(function (t) { return D.names[t.k].toLowerCase().replace(/[\s-]+/g, '_') === name; })[0];
      if (ty) { e.preventDefault(); pending = { type: ty.k, op: ty.ops.length === 1 ? '=' : null }; input.value = ''; draw(); open(); }
    }
  });
  document.addEventListener('mousedown', function (e) { if (!form.contains(e.target)) close(); });
  document.addEventListener('keydown', function (e) { if (e.key === '/' && document.activeElement === document.body) { e.preventDefault(); input.focus(); } });
  draw();
})();
`;
