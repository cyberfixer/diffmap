import { XCODE_STYLE } from "./xcode-style.js";

/** Dark-mode colour tokens, used for the system setting and for an explicit "dark" choice. */
const DARK_TOKENS = `
--bg:#18171d; --panel:#18171d; --side:#1f1e24; --line:#3a383f; --line-strong:#535158; --input:#737278;
--fg:#ececef; --fg2:#dcdcde; --muted:#bfbfc3; --faint:#a4a3a8; --chip:#1f1e24; --hover:#28272d;
--mod-fg:#e9be74; --add-bg:#15291e; --add-gut:#1b3a29; --add-fg:#7dc99a; --add-edge:#2f6b43; --add-hl:#25583a;
--del-bg:#311a1d; --del-gut:#4a2328; --del-fg:#f57f6c; --del-edge:#7a3a3a; --del-hl:#6b2a31;
--warn-bg:#33270f; --warn-gut:#4a3814; --warn-fg:#e9be74; --warn-edge:#7a5a1e;
--use-bg:#0b2c4f; --use-gut:#123f6e; --ed-bg:#18171d; --gap-bg:#1f1e24; --gap-gut:#28272d; --gap-edge:#3a383f; --accent:#63a6e9; --accent-bg:#0b2c4f;
--confirm:#1f75cb; --confirm-edge:#428fdc; --ok-bg:#0d4a27; --ok-fg:#91d4a8;
--tk-keyword:#d99bf0; --tk-string:#7dc99a; --tk-comment:#a4a3a8; --tk-number:#e9be74;
--tk-function:#9dc7f1; --tk-type:#f5c48a; --tk-decorator:#7dc99a;
`;

/**
 * Stylesheet for the HTML report, laid out like a code editor: a title bar, the
 * changed files as a tree on the left, every changed file in one scrolling code
 * column, a usages panel docked under the code, and a status bar.
 */
export const STYLE = `
  :root {
    --bg:#ffffff; --panel:#ffffff; --side:#fbfafd; --line:#dcdcde; --line-strong:#bfbfc3; --input:#89888d;
    --fg:#28272d; --fg2:#3a383f; --muted:#626168; --faint:#737278; --chip:#fbfafd; --hover:#ececef;
    --mod-fg:#9e5400; --add-bg:#ecfdf0; --add-gut:#ddfbe6; --add-fg:#217645; --add-edge:#9bd4af; --add-hl:#c7f0d2;
    --del-bg:#fbe9eb; --del-gut:#f9d7dc; --del-fg:#ae1800; --del-edge:#f3a7ad; --del-hl:#fac5cd;
    /* Amber, not red: a line that still calls removed code is itself kept, not removed. */
    --warn-bg:#fdf3e1; --warn-gut:#fae3b8; --warn-fg:#8f4700; --warn-edge:#e9be74;
    --use-bg:#e9f3fc; --use-gut:#cbe2f9; --ed-bg:#ffffff; --gap-bg:#fbfafd; --gap-gut:#ececef; --gap-edge:#dcdcde; --accent:#1068bf; --accent-bg:#e9f3fc;
    --confirm:#1f75cb; --confirm-edge:#1068bf; --ok-bg:#c3e6cd; --ok-fg:#24663b;
    --tk-keyword:#7a2fa8; --tk-string:#217645; --tk-comment:#737278; --tk-number:#9e5400;
    --tk-function:#0b5cad; --tk-type:#8f4700; --tk-decorator:#217645;
    --sans:'Inter', system-ui, sans-serif; --mono:'JetBrains Mono', ui-monospace, monospace;
  }
  /* Dark colours: from the system setting, unless the reader picked light or dark (data-theme). */
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) { ${DARK_TOKENS} }
  }
  :root[data-theme="dark"] { ${DARK_TOKENS} }
  :root { color-scheme: light dark; }
  :root[data-theme="light"] { color-scheme: light; }
  :root[data-theme="dark"] { color-scheme: dark; }
  /* Panel sizes. Not inherited, so dragging a divider doesn't restyle every line of code. */
  @property --lw { syntax:"<length>"; inherits:false; initial-value:270px; }
  @property --dh { syntax:"<length-percentage>"; inherits:false; initial-value:40%; }
  * { box-sizing:border-box; }
  [hidden] { display:none !important; }
  html, body { margin:0; height:100%; }
  body { background:var(--bg); color:var(--fg2); font:14px/20px var(--sans); display:flex; flex-direction:column; overflow:hidden; }
  button { font:inherit; color:inherit; }
  button:focus-visible, input:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  .mono { font-family:var(--mono); }
  /* Code shows the characters typed: no ligatures (=> stays =>). */
  .mono, .dl, .ref, #q, code, pre { font-variant-ligatures:none; font-feature-settings:"liga" 0, "calt" 0; }
  .add { color:var(--add-fg); } .del { color:var(--del-fg); }

  /* ── title bar: a top bar (way back, brand, code colours, theme, who), then the review's own header ── */
  header.top { flex:none; background:var(--panel); border-bottom:1px solid var(--line); }
  .bar1 { display:flex; flex-wrap:wrap; align-items:center; gap:6px 12px; min-height:48px; padding:4px 16px; background:var(--side); border-bottom:1px solid var(--line); }
  .bar1 .sp { flex:1; }
  .bar2 { display:flex; flex-wrap:wrap; align-items:flex-start; justify-content:space-between; gap:10px 24px; padding:14px 24px; }
  .brand { display:flex; align-items:center; gap:8px; font-weight:700; font-size:15px; color:var(--fg); }
  .brand svg { stroke:var(--logo, #6e49cb); }
  :root[data-theme="dark"] .brand svg { --logo:#ac93e6; }
  @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) .brand svg { --logo:#ac93e6; } }
  a.brand { color:var(--fg); text-decoration:none; }
  .hbtn.back { padding:0 10px 0 6px; gap:2px; text-decoration:none; }
  .title { flex:1 1 420px; min-width:0; display:flex; flex-direction:column; gap:6px; }
  .title .t { font-size:20px; line-height:28px; font-weight:600; color:var(--fg); overflow-wrap:anywhere; }
  .title .s { font-size:13px; color:var(--muted); overflow-wrap:anywhere; }
  .title a { color:inherit; text-decoration:none; } .title a:hover { text-decoration:underline; }
  .acts { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
  .pill { display:inline-flex; align-items:center; gap:6px; padding:0 10px; min-height:24px; border:1px solid var(--line); border-radius:999px; font-size:13px; color:var(--fg2); }
  .pill.warn { color:var(--warn-fg); border-color:var(--warn-edge); background:var(--warn-bg); }
  button.pill.warn:hover { border-color:var(--warn-fg); }
  button.pill { cursor:pointer; font-family:inherit; }
  button.pill:hover { border-color:var(--del-fg); }
  .hbtn, .theme { display:inline-flex; align-items:center; justify-content:center; gap:6px; min-height:32px; padding:0 12px;
          border:1px solid var(--line-strong); border-radius:4px; background:var(--panel); color:var(--fg2);
          font-size:14px; font-weight:500; text-decoration:none; cursor:pointer; }
  .hbtn:hover, .theme:hover { background:var(--hover); }
  .hbtn.primary { background:var(--confirm); color:#fff; border-color:var(--confirm-edge); font-weight:600; }
  .hbtn.primary:hover { background:var(--confirm-edge); }
  .hbtn:disabled { opacity:.5; cursor:not-allowed; }
  .theme { padding:0 10px; }
  .theme svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }
  .theme[aria-pressed="true"] { border-color:var(--accent); background:var(--accent-bg); color:var(--accent); }
  .who { display:flex; align-items:center; gap:8px; margin:0; padding-left:12px; border-left:1px solid var(--line); font-size:14px; color:var(--fg); }
  .link { border:0; background:none; padding:0; color:var(--accent); cursor:pointer; font-size:14px; }
  .link:hover { text-decoration:underline; }
  /* ── reporting a wrong or missing usage ── */
  .refrow { display:flex; align-items:center; gap:2px; }
  .refrow .ref { flex:1; min-width:0; }
  .rflag { flex:none; width:28px; height:24px; padding:0; border:0; border-radius:4px; background:transparent; color:var(--muted);
           display:inline-flex; align-items:center; justify-content:center; cursor:pointer; opacity:0; }
  .refrow:hover .rflag, .rflag:focus-visible, .rflag.done, .refrow .ref.on + .rflag { opacity:1; }
  @media (hover:none) { .rflag { opacity:1; } }
  .rflag:hover { background:var(--hover); color:var(--del-fg); }
  .rflag.done { color:var(--add-fg); cursor:default; }
  .rflag svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
  .rmiss { margin-left:8px; border:0; background:none; padding:0; color:var(--accent); font:13px var(--sans); cursor:pointer; white-space:nowrap; }
  .rmiss:hover { text-decoration:underline; }
  .pickbar { flex:none; display:flex; align-items:center; gap:12px; padding:8px 16px; background:var(--accent-bg); color:var(--fg);
             border-bottom:1px solid var(--line); font-size:14px; }
  body.picking #ed .dl { cursor:crosshair; }
  body.picking #ed .dl:hover { outline:2px solid var(--confirm); outline-offset:-2px; }
  .pickbar .ptx { flex:1; min-width:0; display:flex; flex-direction:column; gap:2px; }
  .pickbar .ptx span { color:var(--muted); font-size:13px; }
  #ed .dl.picked { outline:2px solid var(--confirm); outline-offset:-2px; background:var(--accent-bg); }
  /* Reporting a usage: the line, and what is sent, before anything is. */
  .rpdlg .dbody p { padding:16px 16px 0; }
  .rpdlg .rpline { margin:12px 16px 0; border:1px solid var(--line); border-radius:4px; overflow:hidden; }
  .rpdlg .rpwhere { padding:6px 10px; background:var(--side); border-bottom:1px solid var(--line); color:var(--muted); font-size:12px; }
  .rpdlg pre { margin:0; padding:8px 10px; font-size:12.5px; white-space:pre-wrap; overflow-wrap:anywhere; max-height:120px; overflow:auto; }
  .rpdlg .rpnote { padding-bottom:16px; font-size:12.5px; color:var(--muted); }
  .rpdlg .rpmore { margin-right:auto; }

  /* ── merge request: Overview and Changes tabs ── */
  .mrtabs { display:flex; gap:4px; padding:0 24px; border-top:1px solid var(--line); }
  .mtab { display:inline-flex; align-items:center; min-height:44px; padding:0 12px; border:0; background:transparent; color:var(--muted); font:14px var(--sans); cursor:pointer; }
  .mtab:hover { color:var(--fg); box-shadow:inset 0 -2px 0 var(--line-strong); }
  .mtab[aria-selected="true"] { color:var(--fg); font-weight:600; box-shadow:inset 0 -2px 0 var(--confirm); }
  /* The merge request's place in its stack, with the ones below (‹) and above (›) it. */
  .stknav { display:inline-flex; align-items:stretch; border:1px solid var(--accent); border-radius:999px; overflow:hidden; font-size:13px; line-height:22px; }
  .stknav .stkpill { padding:0 8px; color:var(--accent); white-space:nowrap; }
  .stknav .stkstep { padding:0 8px; color:var(--accent); text-decoration:none; font-weight:600; }
  .stknav a.stkstep:hover { background:var(--accent-bg); }
  .stknav .stkstep.off { color:var(--line-strong); }
  .mtab em { font-style:normal; margin-left:6px; padding:0 6px; border-radius:999px; background:var(--hover); color:var(--fg2); font-size:12px; font-weight:500; line-height:18px; }
  /* Both tabs sit in the same place and stay laid out; switching only shows one and hides the
     other, so the code (thousands of rows on a big merge request) is not laid out again each time. */
  .panes { flex:1; min-height:0; display:grid; grid-template:minmax(0, 1fr) / minmax(0, 1fr); }
  .panes > .ov, .panes > .work { grid-area:1 / 1; min-height:0; }
  body.tab-ov .work { visibility:hidden; }
  body:not(.tab-ov) .ov { visibility:hidden; }
  .ov { overflow:auto; background:var(--bg); }
  .ovin { max-width:1200px; margin:0 auto; padding:24px; display:flex; flex-wrap:wrap; align-items:flex-start; gap:24px 32px; }
  .ovmain { flex:999 1 560px; min-width:0; display:flex; flex-direction:column; gap:12px; }
  .ovside { flex:1 1 280px; max-width:360px; display:flex; flex-direction:column; gap:16px; }
  .ovcard { border:1px solid var(--line); border-radius:4px; background:var(--panel); }
  .ovch { display:flex; align-items:center; gap:8px; padding:12px 16px; background:var(--side); border-bottom:1px solid var(--line); color:var(--muted); }
  .ovch b { color:var(--fg); }
  .ovdesc { padding:16px 20px; color:var(--fg); line-height:22px; overflow-wrap:anywhere; unicode-bidi:plaintext; }
  .ovdesc.nil { white-space:pre-wrap; }
  .ovdesc.nil { color:var(--muted); }
  .ovh { margin:12px 0 0; font-size:16px; font-weight:600; color:var(--fg); }
  .ovact { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:12px; }
  .ovact .ev { display:flex; align-items:center; gap:10px; padding-left:4px; color:var(--muted); }
  .ovact .ev b { color:var(--fg); }
  .ovact .ok { flex:none; width:24px; height:24px; border-radius:50%; display:inline-flex; align-items:center; justify-content:center; background:var(--ok-bg); color:var(--ok-fg); }
  .ovact .ok svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:2.6; stroke-linecap:round; stroke-linejoin:round; }
  .ovact .thread { margin:0; max-width:none; }
  /* The activity's filter, by its heading; and what it hides. */
  .ovah { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-top:12px; }
  .ovah .ovh { margin:0; }
  .ovfilter { padding:3px 6px; border:1px solid var(--line); border-radius:4px; background:var(--panel); color:var(--fg); font:13px var(--sans); }
  #ovact[data-show="comments"] > li.ev, #ovact[data-show="history"] > li:not(.ev) { display:none; }
  /* Something that happened (commits pushed, labels, approvals...): a line, like GitLab's system notes. */
  .ovact .sys { align-items:flex-start; font-size:13px; line-height:20px; }
  .ovact .evi { flex:none; width:24px; height:24px; border:1px solid var(--line); border-radius:50%; display:inline-flex; align-items:center; justify-content:center; background:var(--panel); color:var(--muted); }
  .ovact .evi svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
  .ovact .sys[data-kind="approval"] .evi { border-color:transparent; background:var(--ok-bg); color:var(--ok-fg); }
  .ovact .sys[data-kind="unapproval"] .evi { border-color:transparent; background:var(--del-bg); color:var(--del-fg); }
  .ovact .evb { flex:1; min-width:0; padding-top:2px; overflow-wrap:anywhere; }
  .ovact .evh .av { margin-right:6px; vertical-align:-5px; }
  .ovact .evx .gl-label { vertical-align:1px; }
  .ovact .evx a, .ovact .evm { color:var(--accent); text-decoration:none; }
  .ovact .evx code { padding:1px 4px; border-radius:4px; background:var(--hover); font:.9em var(--mono); }
  .ovact .evmore { margin-top:4px; color:var(--fg2); }
  .ovact .evmore ul { padding-left:18px; }
  /* A comment on code: a small window on its file, its line and the lines above it. */
  .ocode { margin:12px 16px 0; border:1px solid var(--line); border-radius:4px; overflow:hidden; background:var(--panel); }
  .och { display:flex; align-items:center; gap:10px; width:100%; min-height:34px; padding:6px 12px; border:0; background:var(--side);
         color:var(--fg); font:12.5px var(--mono); text-align:left; cursor:pointer; }
  .ocode:has(.ocb) .och { border-bottom:1px solid var(--line); }
  .och:hover .ocp { color:var(--accent); text-decoration:underline; }
  .och .ocp { min-width:0; overflow-wrap:anywhere; }
  .och .ocl { flex:none; margin-left:auto; color:var(--muted); font-family:var(--sans); }
  .ocb { padding:2px 0; cursor:pointer; }
  [data-style="xcode"] .ocb { background:var(--xc-bg); }
  .ocb .dl .lo, .ocb .dl .ln { width:44px; }
  .ocb .dl.here .lo { box-shadow:inset 3px 0 0 var(--accent); }
  .ocb .dl.ctx.here { background:var(--accent-bg); }
  /* Its line numbers go to the line, like the rest of it; they don't start a comment. */
  body.mr-write .ocb .dl .lo, body.mr-write .ocb .dl .ln, body.mr-write .ocb .dl .sg { cursor:pointer; }
  body.mr-write .ocb .dl:hover .sg::after { content:none; }
  body.mr-write .ocb .dl.ctx .lo:hover, body.mr-write .ocb .dl.ctx .ln:hover { background:transparent; color:var(--faint); }
  body.mr-write .ocb .dl.add .lo:hover, body.mr-write .ocb .dl.add .ln:hover { background:var(--add-gut); color:var(--add-fg); }
  body.mr-write .ocb .dl.del .lo:hover, body.mr-write .ocb .dl.del .ln:hover { background:var(--del-gut); color:var(--del-fg); }
  .ovact .nil { color:var(--muted); }
  #ovnew .composer { margin:0; max-width:none; }
  #ovnew .composer .row .hbtn.cbtn { display:none; }
  .ovsum { padding:14px 16px; display:flex; flex-direction:column; gap:10px; }
  .ovsum h3 { margin:0; font-size:14px; font-weight:600; color:var(--fg); }
  .ovsum .add, .ovsum .del { font-weight:600; }
  .ovv { display:flex; align-items:center; gap:10px; font-size:13px; color:var(--muted); }
  .ovv b { color:var(--fg); }
  .ovv .bar { flex:1; width:auto; }
  .ovsum .hbtn { width:100%; min-height:36px; }
  /* While the changes are got ready: the Overview works, the Changes tab shows the progress. */
  .spin { display:inline-block; flex:none; width:12px; height:12px; border-radius:50%; border:2px solid var(--line-strong); border-top-color:var(--accent); animation:mspin 1s linear infinite; }
  .spin.ok { animation:none; border-color:var(--ok-fg); background:var(--ok-fg); }
  .mtab em.wait { display:inline-flex; align-items:center; padding:0 6px; min-height:18px; }
  .mtab em.bad { background:var(--del-bg); color:var(--del-fg); }
  .ovprep { display:flex; align-items:center; gap:8px; font-size:13px; color:var(--muted); }
  .panes > .prep { grid-area:1 / 1; min-height:0; overflow:auto; background:var(--bg); }
  .prep { display:none; }
  body.pending:not(.tab-ov) .prep { display:block; }
  body.pending .work { visibility:hidden; }
  .prepin { max-width:560px; margin:48px auto; padding:0 24px; color:var(--fg2); }
  .prepin h2 { margin:0 0 8px; font-size:20px; font-weight:600; color:var(--fg); }
  .prepin p { margin:0; color:var(--muted); line-height:22px; }
  .prepin .err { margin:16px 0 8px; color:var(--del-fg); }
  .steps { list-style:none; padding:0; margin:20px 0 16px; display:flex; flex-direction:column; gap:4px; }
  .steps li { display:flex; align-items:center; gap:12px; min-height:32px; color:var(--muted); }
  .steps li::before { content:""; width:20px; height:20px; border-radius:999px; border:2px solid var(--line-strong); flex:none; box-sizing:border-box; }
  .steps li.on { color:var(--fg); font-weight:600; }
  .steps li.on::before { border-top-color:var(--confirm); animation:mspin .8s linear infinite; }
  .steps li.done { color:var(--fg2); }
  .steps li.done::before { border-color:var(--ok-fg); background:var(--ok-fg) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 12.5l4.5 4.5L19 7.5'/%3E%3C/svg%3E") center / 12px no-repeat; }
  .prep .track, .ovsum .track { height:8px; border-radius:4px; background:var(--hover); overflow:hidden; position:relative; }
  .prep .fill, .ovsum .fill { height:8px; width:0; border-radius:4px; background:var(--confirm); transition:width .4s; }
  .prep .fill.unknown, .ovsum .fill.unknown { width:30%; position:absolute; animation:pslide 1.4s ease-in-out infinite; }
  @keyframes pslide { from { left:-30%; } to { left:100%; } }
  .prep .detail { display:flex; justify-content:space-between; gap:12px; margin-top:8px; font-size:13px; color:var(--muted); }
  .prep .detail #prstep { color:var(--fg2); }
  @media (prefers-reduced-motion: reduce) { .spin, .steps li.on::before, .prep .fill.unknown, .ovsum .fill.unknown { animation:none; } }
  /* The merge box, under the description: can it be merged, conflicts, the Merge button. */
  /* One card, like GitLab's merge widget: pipeline, approvals, then merging, split by lines. */
  .msec { padding:14px 16px; display:flex; flex-direction:column; gap:10px; }
  .msec + .msec { border-top:1px solid var(--line); }
  .msec:empty { display:none; }
  .mlink { margin-left:8px; color:var(--accent); font-size:13px; font-weight:400; text-decoration:none; }
  .mlink:hover { text-decoration:underline; }
  .mby { display:flex; flex-wrap:wrap; align-items:center; gap:4px; }
  .mrow { display:flex; align-items:flex-start; gap:10px; }
  .mtx b { color:var(--fg); font-weight:600; } .msub { color:var(--muted); font-size:13px; margin-top:2px; }
  .mic { flex:none; width:22px; height:22px; border-radius:50%; display:inline-flex; align-items:center; justify-content:center; color:#fff;
         font:700 13px/1 var(--sans); background:var(--line-strong); }
  .mic.ok { background:var(--pipe-ok); } .mic.ok::after { content:"✓"; }
  .mic.bad { background:var(--del-fg); } .mic.bad::after { content:"!"; }
  .mic.warn { background:#c17d10; } .mic.warn::after { content:"!"; }
  .mic.merged { background:#7b58cf; } .mic.merged::after { content:"✓"; }
  /* Auto-merge: a clock, in the accent colour. */
  .mic.auto { background:var(--accent); }
  .mic.auto::after { content:""; width:14px; height:14px;
    background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='white' stroke-width='1.8' stroke-linecap='round'%3E%3Ccircle cx='8' cy='8' r='6'/%3E%3Cpath d='M8 4.5V8l2.4 1.6'/%3E%3C/svg%3E") center / 14px no-repeat; }
  .mic.neutral { background:none; border:2px solid var(--line-strong); width:18px; height:18px; margin:2px; }
  .mic.wait { background:none; border:2px solid var(--line-strong); border-top-color:var(--accent); animation:mspin 1s linear infinite; width:18px; height:18px; margin:2px; }
  @keyframes mspin { to { transform:rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .mic.wait { animation:none; } }
  .mact { display:flex; flex-wrap:wrap; align-items:center; gap:8px 16px; padding-left:32px; }
  .mact .err { color:var(--del-fg); font-size:13px; }
  .mopt { display:inline-flex; align-items:center; gap:6px; font-size:14px; color:var(--fg); cursor:pointer; }
  .mnote { margin:0; padding-left:32px; color:var(--muted); font-size:13px; }
  .mact .mnote { padding-left:0; }
  .mfiles ul { list-style:none; margin:6px 0 0; padding:0 0 0 32px; display:flex; flex-direction:column; gap:2px; }
  .mfiles li { font-size:13px; } .mfiles .nil { color:var(--muted); }
  .mfiles button { border:0; background:none; padding:0; color:var(--accent); font:13px var(--mono); cursor:pointer; text-align:left; }
  .mfiles button:hover { text-decoration:underline; }
  .mfiles .mono { font:13px var(--mono); }
  /* The stack: merge requests that target each other's branches, top first. */
  .ovstack { padding:14px 16px; display:flex; flex-direction:column; gap:8px; }
  .ovstack h3 { margin:0; display:flex; align-items:center; justify-content:space-between; font-size:14px; font-weight:600; color:var(--fg); }
  .ovstack h3 .cnt { font-weight:400; font-size:13px; color:var(--muted); }
  .ovstack .hint { margin:0; font-size:12px; color:var(--muted); }
  .stk { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; }
  .stk li { position:relative; }
  .stk li + li::before { content:""; position:absolute; left:11px; top:-6px; height:12px; border-left:2px solid var(--line-strong); }
  .stk .si { display:flex; gap:10px; align-items:flex-start; padding:6px 6px; border-radius:4px; color:inherit; text-decoration:none; }
  .stk a.si:hover { background:var(--hover); }
  .stk .dot { flex:none; width:10px; height:10px; margin:5px 1px 0 1px; border:2px solid var(--line-strong); border-radius:50%; background:var(--panel); }
  .stk li.cur .dot { border-color:var(--accent); background:var(--accent); }
  .stk li.cur .si { background:var(--accent-bg); }
  .stk .st { min-width:0; display:flex; flex-direction:column; }
  .stk .tt { font-size:13px; color:var(--fg); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .stk .sref { color:var(--muted); font-family:var(--mono); font-size:12px; }
  .stk .br { font:11.5px var(--mono); color:var(--muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .stk .pill { min-height:18px; padding:0 6px; margin-left:6px; font-size:11px; }
  .pill.bad { color:var(--del-fg); border-color:var(--del-edge); background:var(--del-bg); font-weight:600; cursor:pointer; font-family:var(--sans); }
  .pill.stkpill { color:var(--accent); border-color:var(--accent); }
  .mrside .rst { margin-left:auto; flex:none; font-size:12px; color:var(--muted); }
  .mrside .rst.ok { color:var(--pipe-ok); } .mrside .rst.bad { color:var(--del-fg); }
  .ovact .no { flex:none; width:24px; height:24px; border-radius:50%; display:inline-flex; align-items:center; justify-content:center; background:var(--del-bg); color:var(--del-fg); }
  .ovact .no svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:2.6; stroke-linecap:round; }
  .rqdlg .dbody { padding:16px; display:flex; flex-direction:column; gap:10px; }
  .rqdlg .dbody p { margin:0; padding:0; color:var(--muted); }
  .rqdlg .dbody .mdprev p { margin:0 0 12px; color:var(--fg); } /* the preview reads as the comment will */
  .rqdlg .dbody .mdprev > :last-child { margin-bottom:0; }
  .rqdlg textarea { width:100%; min-height:110px; resize:vertical; padding:8px 10px; border:1px solid var(--input); border-radius:4px;
                    background:var(--panel); color:var(--fg); font:14px/20px var(--sans); unicode-bidi:plaintext; }
  .rqdlg .err { color:var(--del-fg); font-size:13px; }
  .rqdlg .err:empty { display:none; }

  /* ── the diff toolbar: what changed, how calls were found, how much is viewed ── */
  .dbar { flex:none; display:flex; flex-wrap:wrap; align-items:center; gap:4px 12px; min-height:44px; padding:6px 16px 6px 24px;
          background:var(--side); border-bottom:1px solid var(--line); font-size:14px; color:var(--muted); }
  .dbar .mono { font-weight:600; }
  .dbar .calls { padding:0 8px; border-radius:999px; background:var(--hover); color:var(--fg2); font-size:12px; font-weight:500; line-height:20px; }
  .dbar .calls.ok { background:var(--ok-bg); color:var(--ok-fg); }

  /* ── explorer and editor ── */
  .work { --lw:270px; position:relative; flex:1; min-height:0; display:grid; grid-template-columns:var(--lw) minmax(0, 1fr); }
  /* Dividers: 12px to grab, on the edge between two panels. */
  .rz { position:absolute; z-index:6; touch-action:none; }
  .rz.l { top:0; bottom:0; right:-7px; width:12px; cursor:col-resize; }
  .rz.b { left:0; right:0; top:-6px; height:12px; cursor:row-resize; }
  .rz.l:hover, .rz.l.on { background:linear-gradient(var(--accent), var(--accent)) center / 3px 100% no-repeat; }
  .rz.b:hover, .rz.b.on { background:linear-gradient(var(--accent), var(--accent)) center / 100% 3px no-repeat; }
  body.resizing { user-select:none; }
  body.resizing .ed, body.resizing .dpane, body.resizing .side-list { pointer-events:none; }
  aside.side { position:relative; background:var(--panel); border-right:1px solid var(--line); display:flex; flex-direction:column; min-height:0; }
  .side-head { display:flex; flex-direction:column; gap:8px; padding:12px 12px 10px 12px; }
  .cap { font-size:11px; font-weight:600; letter-spacing:.06em; text-transform:uppercase; color:var(--muted); }
  #filter { width:100%; height:32px; padding:0 10px; border:1px solid var(--input); border-radius:4px; background:var(--panel);
            color:var(--fg); font:14px var(--sans); }
  .side-list { flex:1; overflow:auto; padding:0 8px 12px; font-size:13px; }
  .tf-dir, .sf-file, .sf-sym { display:flex; align-items:center; gap:6px; width:100%; min-height:28px; padding:0 8px; border:0;
            border-radius:4px; background:transparent; cursor:pointer; text-align:left; white-space:nowrap; }
  .tf-dir:hover, .sf-file:hover, .sf-sym:hover { background:var(--hover); }
  .tf-dir { color:var(--fg2); font-family:var(--sans); }
  .tf-dir .dn { overflow:hidden; text-overflow:ellipsis; }
  .tf-dir .chev, .fold .chev { flex:none; width:0; height:0; border:4px solid transparent; border-top:5px solid currentColor; margin-top:4px; transition:transform .1s; }
  .tf-dir[aria-expanded="false"] .chev, .fold[aria-expanded="false"] .chev { transform:rotate(-90deg); }
  .tf-dir[aria-expanded="false"] + .tf-kids { display:none; }
  .tf-kids { margin-left:14px; padding-left:4px; border-left:1px solid var(--line); }
  /* Like the files in the code column: entries far from the screen are not laid out. */
  .sf { content-visibility:auto; contain-intrinsic-size:auto 26px; }
  .sf-file .p { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; font:500 14px var(--sans); color:var(--fg); }
  .sf-file.fs-added .p { color:var(--add-fg); }
  .sf-file.fs-modified .p { color:var(--mod-fg); }
  .sf-file.fs-deleted .p { color:var(--del-fg); text-decoration:line-through; }
  .sf-file .n { flex:none; font:12px var(--sans); }
  .sf-file .vw { flex:none; width:16px; text-align:center; color:var(--accent); font-family:var(--sans); font-size:15px; font-weight:700; line-height:1; }
  .sf-file.seen .p, .sf-file.seen .n { opacity:.55; }
  .sf-sym { padding-left:22px; color:var(--fg2); }
  .sf-sym .nm { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; }
  .sf-sym .ct { flex:none; color:var(--muted); font:12px var(--sans); }
  .sf-sym.on { background:var(--accent-bg); color:var(--accent); font-weight:600; }
  .glyph { flex:none; width:16px; height:16px; border-radius:3px; font:600 10px/16px var(--mono); text-align:center;
           color:var(--mod-fg); background:color-mix(in srgb, var(--mod-fg) 16%, var(--panel)); }
  .glyph.st-added { color:var(--add-fg); background:color-mix(in srgb, var(--add-fg) 16%, var(--panel)); }
  .glyph.st-removed { color:var(--del-fg); background:color-mix(in srgb, var(--del-fg) 16%, var(--panel)); }
  .nm.st-removed, .wn.st-removed { color:var(--del-fg); text-decoration:line-through; }
  .wn.st-added { color:var(--add-fg); }

  main.main { position:relative; min-width:0; min-height:0; display:flex; flex-direction:column; background:var(--panel); }
  /* Files sit on the page's background as separate cards, so where one ends and the next starts is plain. */
  .ed { flex:1; min-height:0; overflow-y:auto; overflow-x:hidden; background:var(--ed-bg); padding:0 16px 40vh; }
  /* The space above the first file is its margin, not the editor's padding: a sticky header stops below
     the scroll area's padding, which would leave a strip above it where the code scrolls through. */
  .ed > .fsec:first-of-type { margin-top:16px; }
  .empty { padding:40px; text-align:center; color:var(--muted); }

  /* ── one changed file ── */
  /* A file far from the screen is not laid out or painted until it comes near, which keeps big changes quick. */
  /* Each file is a card with its own border, like a merge request's Changes tab. */
  .fsec { content-visibility:auto; contain-intrinsic-size:auto 500px; background:var(--panel);
          border:1px solid var(--line); border-radius:4px; margin-bottom:16px; }
  /* The end of a file: a labelled rule, then the gap before the next file's header. */
  .fend { display:flex; align-items:center; gap:10px; padding:4px 16px 8px; color:var(--faint); font:11px var(--mono); user-select:none; }
  .fend-line { flex:1; height:1px; background:var(--line); }
  .fsec.shut .fend, .fsec.big .fend { display:none; }
  .fh { position:sticky; top:0; z-index:2; display:flex; align-items:center; gap:8px; min-height:44px; padding:4px 8px;
        background:var(--chip); border-bottom:1px solid var(--line); border-radius:4px 4px 0 0; font-size:13px; }
  .fsec.shut .fh, .fsec.big .fh { border-radius:4px; }
  .fsec.shut .fh { border-bottom:0; }
  .fsec .fname { font-size:13px; }
  .fh.arrive { animation:arrive 1s ease-out; }
  @keyframes arrive { 0% { background:var(--accent-bg); } 100% { } }
  .fold { flex:none; display:inline-flex; align-items:center; justify-content:center; width:28px; height:28px; border:0; border-radius:4px;
          background:transparent; color:var(--muted); cursor:pointer; }
  .fold:hover { background:var(--hover); color:var(--fg); }
  .fpath { flex:1; min-width:0; font:13px/1.4 var(--mono); overflow-wrap:anywhere; }
  .fdir { color:var(--muted); } .fname { font-weight:600; color:var(--fg); }
  .fsec.seen .fpath { opacity:.6; }
  .cmeta { flex:none; font:600 13px var(--sans); display:flex; gap:6px; }
  .cbtn { display:inline-flex; align-items:center; gap:4px; flex:none; min-height:28px; border:1px solid var(--line-strong); background:var(--panel);
          color:var(--fg2); border-radius:4px; padding:0 10px; font-size:13px; font-weight:500; cursor:pointer; }
  .cbtn.copy { border-color:transparent; background:transparent; color:var(--muted); padding:0 6px; }
  .cbtn:hover { color:var(--fg); background:var(--hover); }
  .cbtn.done { color:var(--add-fg); }
  .cbtn[aria-pressed="true"] { color:var(--fg); background:var(--hover); }
  .vf { flex:none; display:inline-flex; align-items:center; gap:6px; min-height:28px; padding:0 8px; border:1px solid transparent; border-radius:4px;
        color:var(--fg2); font-size:13px; cursor:pointer; user-select:none; }
  .vf input { margin:0; width:16px; height:16px; accent-color:var(--confirm); }
  .fsec.seen .vf { border-color:var(--accent); color:var(--accent); background:var(--accent-bg); }
  .fsec.stale .vf { border-color:var(--mod-fg); }
  .fsec.stale .vf::before { content:"Changed since you viewed it"; color:var(--mod-fg); margin-right:4px; }
  .sf-file.stale .vw { color:var(--mod-fg); }
  /* A file that changed after it was viewed: only what changed since, under a yellow bar. */
  .since-bar { display:flex; align-items:center; flex-wrap:wrap; gap:6px 10px; padding:6px 12px; font-size:13px; line-height:20px;
               color:var(--fg); background:color-mix(in srgb, var(--mod-fg) 14%, var(--panel)); border-bottom:1px solid color-mix(in srgb, var(--mod-fg) 45%, var(--panel)); }
  .since-bar svg { flex:none; width:16px; height:16px; fill:none; stroke:var(--mod-fg); stroke-width:1.6; stroke-linecap:round; }
  .since-bar .st { flex:1; min-width:0; }
  .since-bar code { font:12px var(--mono); }
  .since-bar .add { color:var(--add-fg); } .since-bar .del { color:var(--del-fg); }
  .since-bar .since-toggle { flex:none; }
  .since { padding:4px 0 8px; }
  .fsec.since-on > .code, .fsec.since-on > .bigbar, .fsec.since-on .expand { display:none; }
  .fsec:not(.since-on) > .since { display:none; }
  .fsec.shut .since-bar, .fsec.shut .since { display:none; }
  .since .dl:not(.del) .ln { cursor:pointer; }
  .sgap { display:flex; align-items:center; min-height:28px; padding:0 12px 0 108px; background:var(--gap-bg); color:var(--faint); font:13px/20px var(--mono); }
  .fsec.shut .code, .fsec.shut .bigbar, .fsec.shut .expand { display:none; }
  .fsec.big .code, .fsec.big .expand { display:none; }
  .fsec:not(.big) .bigbar { display:none; }
  .bigbar { display:block; width:100%; border:0; padding:10px 16px; text-align:left; background:var(--chip); color:var(--muted);
            font:13px var(--sans); cursor:pointer; }
  .bigbar:hover { color:var(--fg); background:var(--hover); }
  .bigbar b { color:var(--accent); font-weight:500; }

  /* ── code rows ── */
  .code { padding:4px 0 8px; }
  .dl { display:flex; font:13px/20px var(--mono); min-height:20px; color:var(--fg); }
  .dl .lo, .dl .ln { width:48px; flex:none; padding-right:10px; text-align:right; color:var(--faint); user-select:none; }
  .dl .sg { width:20px; flex:none; text-align:center; user-select:none; }
  .dl .tx { flex:1; min-width:0; padding-right:16px; white-space:pre-wrap; overflow-wrap:anywhere; }
  /* A line of plain text that starts with Arabic or Hebrew is laid out right to left. */
  .dl .tx[dir="rtl"] { padding-left:16px; }
  .dl.add { background:var(--add-bg); } .dl.add .lo, .dl.add .ln { background:var(--add-gut); color:var(--add-fg); } .dl.add .sg { color:var(--add-fg); }
  .dl.del { background:var(--del-bg); } .dl.del .lo, .dl.del .ln { background:var(--del-gut); color:var(--del-fg); } .dl.del .sg { color:var(--del-fg); }
  /* On an edited line, the letters that changed: a stronger shade of the line's colour. */
  .dl.add .chg { background:var(--add-hl); border-radius:2px; }
  .dl.del .chg { background:var(--del-hl); border-radius:2px; }
  /* Only a symbol's name is clickable, so a line with two names is never ambiguous.
     A row whose name could not be marked stays clickable as a whole (nosym). */
  .dl.def.nosym, .dl.call.nosym { cursor:pointer; }
  .dl.sel { box-shadow:inset 3px 0 0 var(--fg); }
  .dl.hit { box-shadow:inset 3px 0 0 var(--accent); }
  .dl.ctx.hit { background:var(--use-bg); } .dl.ctx.hit .lo, .dl.ctx.hit .ln { background:var(--use-gut); color:var(--accent); }
  /* A line that still calls removed code: amber, and labelled, so it never reads as a removed line. */
  .dl.hit.bad { box-shadow:inset 3px 0 0 var(--warn-fg); }
  .dl.ctx.hit.bad { background:var(--warn-bg); } .dl.ctx.hit.bad .lo, .dl.ctx.hit.bad .ln { background:var(--warn-gut); color:var(--warn-fg); }
  .dl.hit.bad .tx::after { content:"⚠ calls removed code"; margin-left:12px; padding:0 6px; border:1px solid var(--warn-edge); border-radius:3px;
                           background:var(--warn-bg); color:var(--warn-fg); font:11px/16px var(--sans); white-space:nowrap; }
  /* Where a jump lands: the line glows and fades, and the name itself pulses once. */
  .dl.flash .tx { animation:flash 1.4s ease-out; }
  .dl.flash .lo, .dl.flash .ln { animation:flashgut 1.4s ease-out; }
  @keyframes flash { 0% { background:var(--accent-bg); } 100% { } }
  @keyframes flashgut { 0% { background:var(--accent); color:var(--panel); } 100% { } }
  .sym.land { animation:land .9s ease-out; }
  @keyframes land { 0% { box-shadow:0 0 0 0 var(--accent); background:var(--accent-bg); } 70% { box-shadow:0 0 0 7px transparent; } 100% { box-shadow:0 0 0 0 transparent; } }
  @media (prefers-reduced-motion: reduce) { .dl.flash .tx, .dl.flash .lo, .dl.flash .ln, .sym.land, .fh.arrive { animation:none; } }
  /* The name of a changed symbol: click it like in an editor (definition <-> usages). */
  .sym { border-radius:3px; text-decoration:underline; text-decoration-color:var(--line-strong); text-underline-offset:3px; }
  .sym { cursor:pointer; }
  .sym:hover { background:var(--accent-bg); text-decoration-color:var(--accent); }
  .sym.cur { background:var(--accent-bg); text-decoration-color:var(--accent); font-weight:600; }
  .fsec:not(.whole) .dl.far:not(.shown) { display:none; }
  .fsec.whole .gap { display:none; }
  /* Folded unchanged lines: open some from the top, some from the bottom, or all. */
  /* A tinted band across the file, with an "expand" marker where the line numbers are, so hidden lines are plain to see. */
  /* Folded unchanged lines, like GitLab's: icon buttons where the line numbers are (show 20 from the
     bottom, all, 20 from the top), then the @@ line of what follows. */
  .gap { display:flex; align-items:center; min-height:28px; background:var(--gap-bg); color:var(--faint); font:13px/20px var(--mono); }
  .gap .gx { flex:none; width:96px; display:flex; justify-content:center; gap:2px; }
  .gap .gx button { width:30px; height:24px; padding:0; border:0; border-radius:4px; background:transparent; color:var(--muted);
                    display:inline-flex; align-items:center; justify-content:center; cursor:pointer; }
  .gap .gx button:hover { background:var(--hover); color:var(--fg); }
  .gap .gx svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
  .gap .gh { flex:1; min-width:0; padding:0 12px 0 20px; white-space:pre; overflow:hidden; text-overflow:ellipsis; }
  .deco { color:var(--muted); font:11px var(--mono); padding:2px 12px 0 116px; }
  .tk-keyword { color:var(--tk-keyword); } .tk-string { color:var(--tk-string); }
  .tk-comment { color:var(--tk-comment); font-style:italic; } .tk-number { color:var(--tk-number); }
  .tk-function { color:var(--tk-function); } .tk-type { color:var(--tk-type); } .tk-decorator { color:var(--tk-decorator); }

  /* ── usages panel, docked under the code ── */
  .dock { position:relative; flex:none; display:flex; flex-direction:column; border-top:1px solid var(--line-strong); background:var(--panel); }
  .dock.open { height:var(--dh, 40%); min-height:150px; max-height:80%; }
  .dock:not(.open) .rz, .dock:not(.open) .dpane, .dock:not(.open) .cpane, .dock:not(.open) .spane { display:none; }
  .dtabs { flex:none; display:flex; align-items:stretch; gap:4px; min-height:44px; padding:0 8px; }
  .dock.open .dtabs { border-bottom:1px solid var(--line); }
  .dtab { min-height:44px; padding:0 12px; border:0; background:transparent; color:var(--muted); cursor:pointer; }
  .dtab:hover { color:var(--fg); }
  .dtab[aria-selected="true"] { color:var(--fg); font-weight:600; box-shadow:inset 0 -2px 0 var(--confirm); }
  .dtab.warn, .dtab.warn[aria-selected="true"] { color:var(--warn-fg); }
  .dtab.warn[aria-selected="true"] { box-shadow:inset 0 -2px 0 var(--warn-fg); }
  .dtab em { font-style:normal; margin-left:6px; padding:0 6px; border-radius:999px; background:var(--hover); color:var(--fg2); font-size:12px; font-weight:500; }
  .what { flex:1; min-width:0; display:flex; align-items:center; gap:8px; margin-left:10px; overflow:hidden; white-space:nowrap; font-size:13px; color:var(--muted); }
  .what .wn { flex:none; font:600 13px var(--mono); color:var(--fg); }
  .what .wl { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; border:0; background:none; padding:0; color:inherit;
              font:12px var(--mono); cursor:pointer; }
  .what .wl:hover { color:var(--fg); text-decoration:underline; }
  .what .wf { flex:none; } .what .wf.bad { color:var(--del-fg); }
  .mini { flex:none; align-self:center; min-height:28px; border:0; background:transparent; color:var(--fg2); border-radius:4px; padding:0 8px; font-size:13px; cursor:pointer; white-space:nowrap; }
  .mini:hover { color:var(--fg); background:var(--hover); }
  .mini:disabled { opacity:.4; cursor:default; background:transparent; color:var(--muted); }
  .dpane { flex:1; min-height:0; display:grid; grid-template-columns:minmax(220px, 36%) minmax(0, 1fr); }
  .ulist { min-width:0; overflow:auto; padding:6px; border-right:1px solid var(--line); }
  .rf { padding:8px 8px 2px; font-size:12px; font-weight:600; color:var(--muted); overflow-wrap:anywhere; }
  .rf.out::after, .ph .po { content:"outside the diff"; margin-left:6px; padding:0 5px; border:1px dashed var(--faint); border-radius:3px;
                   font:11px var(--sans); color:var(--muted); white-space:nowrap; }
  .ref { display:flex; align-items:baseline; gap:8px; width:100%; padding:4px 8px; border:0; border-radius:4px;
         background:transparent; cursor:pointer; text-align:left; color:var(--fg2); font:13px/20px var(--mono); }
  .ref:hover { background:var(--hover); }
  .ref.on { background:var(--accent-bg); }
  .ref .rn { flex:none; min-width:3ch; text-align:right; color:var(--faint); }
  .ref .rt { flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; unicode-bidi:plaintext; }
  .ref .tag { flex:none; font:11px var(--sans); color:var(--muted); white-space:nowrap; }
  .ref.bad .rn, .ref.bad .rp { color:var(--warn-fg); }
  .ref .tag.bad { color:var(--warn-fg); }
  .ref .rp { flex:none; max-width:45%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--muted); }
  .rf .gone { color:var(--del-fg); text-decoration:line-through; font-weight:600; }
  .ref.resolved { opacity:.6; }
  .none { padding:10px 8px; color:var(--muted); }
  .prev { position:relative; min-width:0; overflow:auto; }
  .ph { position:sticky; top:0; z-index:1; display:flex; align-items:center; gap:8px; min-height:30px; padding:2px 12px;
        background:var(--side); border-bottom:1px solid var(--line); font-size:13px; color:var(--muted); }
  .ph .pp { min-width:0; overflow-wrap:anywhere; }
  /* search in the files of the diff */
  .spane { flex:1; min-height:0; display:flex; flex-direction:column; }
  .sbar { flex:none; display:flex; align-items:center; gap:12px; padding:8px 12px; border-bottom:1px solid var(--line); }
  #q { flex:0 1 420px; min-width:0; height:32px; padding:0 10px; border:1px solid var(--input); border-radius:4px; background:var(--panel);
       color:var(--fg); font:13px var(--mono); }
  #qn { font-size:12px; color:var(--muted); }
  .slist { flex:1; min-height:0; overflow:auto; padding:6px; }
  .slist mark { background:var(--accent-bg); color:var(--accent); font-weight:600; border-radius:2px; }
  /* A search hit: + or − like the diff, and a note when its line is out of sight (collapsed file, folded lines). */
  .ref .rs { flex:none; width:1ch; text-align:center; color:var(--faint); }
  .ref.add .rn, .ref.add .rs { color:var(--add-fg); } .ref.del .rn, .ref.del .rs, .ref.del .rt { color:var(--del-fg); }
  .ref.del .rt { text-decoration:line-through; text-decoration-color:color-mix(in srgb, var(--del-fg) 45%, transparent); }
  .rf .rshut { margin-left:6px; padding:0 5px; border:1px dashed var(--faint); border-radius:3px; font:11px var(--sans); font-weight:400; color:var(--muted); white-space:nowrap; }
  .cpane { flex:1; min-height:0; overflow:auto; padding:10px 16px 16px; display:flex; flex-direction:column; gap:14px; }
  .cpane h3 { margin:0 0 4px; font-size:12px; font-weight:600; color:var(--muted); }
  .cpane .thread, .cpane .composer { margin:6px 0; max-width:720px; }
  .cpane .ref { font-family:var(--sans); }
  .cpane .ref .rn { font-family:var(--mono); min-width:0; }

  /* ── status bar ── */
  footer.status { flex:none; display:flex; flex-wrap:wrap; align-items:center; gap:2px 18px; min-height:32px; padding:4px 16px; background:var(--side);
                  border-top:1px solid var(--line); font-size:12px; color:var(--muted); }
  .keys { margin-left:auto; display:inline-flex; flex-wrap:wrap; gap:2px 14px; }
  .keys span { white-space:nowrap; }
  kbd { display:inline-block; min-width:18px; margin-right:3px; padding:0 4px; border:1px solid var(--line-strong); border-bottom-width:2px;
        border-radius:3px; background:var(--panel); color:var(--fg2); font:500 11px/15px var(--mono); text-align:center; }
  .vprog { margin-left:auto; display:inline-flex; align-items:center; gap:10px; }
  .vprog b { color:var(--fg); font-weight:600; }
  .bar { display:block; width:120px; height:6px; border-radius:3px; background:var(--line); overflow:hidden; }
  .bar span { display:block; height:6px; width:0; background:var(--confirm); transition:width .2s; }

  /* ── merge-request mode: comments on lines ── */
  body.mr-write .dl .lo, body.mr-write .dl .ln { cursor:pointer; }
  body.mr-write .dl .lo:hover, body.mr-write .dl .ln:hover { background:var(--accent-bg); color:var(--accent); }
  body.mr-write .ro .dl .lo, body.mr-write .ro .dl .ln { cursor:default; background:none; color:var(--faint); }
  /* A blue "+" appears next to the line number of the line under the pointer: click it (or the number) to comment. */
  body.mr-write .dl .sg { position:relative; cursor:pointer; }
  body.mr-write .dl:hover .sg::after { content:"+"; position:absolute; left:-1px; top:1px; width:18px; height:18px; border-radius:4px;
                                       background:var(--confirm); color:#fff; font:600 14px/18px var(--sans); text-align:center; }
  body.mr-write .ro .dl .sg { cursor:default; }
  body.mr-write .ro .dl:hover .sg::after { content:none; }
  .plus { display:inline-block; width:16px; height:16px; margin-right:6px; border-radius:3px; background:var(--confirm); color:#fff;
          font:600 13px/16px var(--sans); text-align:center; vertical-align:-2px; }
  .chint { margin:0; color:var(--muted); }
  .dl.has-c .lo { box-shadow:inset 3px 0 0 var(--accent); }
  /* Blame: who last changed each line, in a column before the line numbers. */
  .dl .bl { display:none; }
  body.blame-on #ed .dl .bl { display:flex; align-items:baseline; gap:8px; flex:none; width:300px; padding:0 8px 0 11px; border-right:1px solid var(--line);
    background:var(--side); color:var(--muted); font:12px/20px var(--sans); white-space:nowrap; overflow:hidden; text-decoration:none; user-select:none;
    box-shadow:inset 3px 0 0 color-mix(in srgb, var(--accent) calc(15% + var(--age, 0) * 85%), transparent); }
  body.blame-on #ed .dl a.bl:hover .bs { color:var(--accent); text-decoration:underline; }
  body.blame-on #ed .dl .bl.cont { box-shadow:inset 3px 0 0 color-mix(in srgb, var(--accent) calc(15% + var(--age, 0) * 85%), transparent); }
  body.blame-on #ed .dl .bl.cont > * { visibility:hidden; }
  .dl .bl .ba { flex:none; max-width:96px; overflow:hidden; text-overflow:ellipsis; color:var(--fg2); font-weight:500; }
  .dl .bl .bs { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; }
  .dl .bl .bt { flex:none; color:var(--faint); }
  /* A file not blamed yet keeps the column empty, so the code doesn't move when it comes. */
  body.blame-on #ed .fsec:not(.bl-done) .dl::before { content:""; flex:none; width:300px; border-right:1px solid var(--line); background:var(--side); }
  body.blame-on #ed .fsec.bl-wait .dl::before { background:linear-gradient(90deg, var(--side) 30%, var(--hover) 50%, var(--side) 70%) 0 0 / 300% 100%; animation:blwait 1.4s linear infinite; }
  @keyframes blwait { from { background-position:100% 0; } to { background-position:0 0; } }
  @media (prefers-reduced-motion: reduce) { body.blame-on #ed .fsec.bl-wait .dl::before { animation:none; } }
  @media (max-width: 900px) { body.blame-on #ed .dl .bl, body.blame-on #ed .fsec:not(.bl-done) .dl::before { width:160px; } .dl .bl .bs { display:none; } }
  .thread, .composer { margin:8px 16px 12px 116px; max-width:720px; border:1px solid var(--line); border-radius:4px; background:var(--panel);
                       font:14px/20px var(--sans); color:var(--fg); cursor:auto; }
  .thread.resolved { opacity:.65; }
  /* New commits since the page loaded. */
  .pushbar { position:fixed; z-index:60; top:64px; left:50%; transform:translateX(-50%); display:flex; align-items:center; gap:12px;
             max-width:min(640px, 92vw); padding:8px 8px 8px 14px; border:1px solid var(--accent); border-radius:6px; background:var(--panel);
             box-shadow:0 4px 16px rgba(0,0,0,.18); font-size:14px; color:var(--fg); }
  /* Unresolved threads: how many, the next one, and resolved ones out of the way. */
  .cbar { display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; font-size:13px; color:var(--muted); }
  .cbar .cbn { margin-right:auto; } .cbar .cbn b { color:var(--fg); font-weight:600; }
  .cbar label { display:inline-flex; align-items:center; gap:4px; cursor:pointer; }
  body.hide-res .thread.resolved, body.hide-res .cpane .ref.resolved, body.hide-res #ovact li:has(> .thread.resolved) { display:none; }
  footer.status .unres { color:var(--warn-fg, var(--fg)); }
  .thread.flash { animation:tflash 1.2s ease-out; }
  @keyframes tflash { from { box-shadow:0 0 0 3px var(--accent); } to { box-shadow:0 0 0 3px transparent; } }
  @media (prefers-reduced-motion: reduce) { .thread.flash { animation:none; outline:2px solid var(--accent); } }
  /* Your review: pending comments, and the dialog that submits them. */
  .thread.pending { border-style:dashed; border-color:var(--line-strong); }
  .note.pending { background:var(--side); }
  .thread .note.pending { border-top:1px dashed var(--line-strong); }
  .pill.pend { margin-left:4px; font-size:11px; vertical-align:1px; }
  .note.pending .nact .link { font-size:13px; }
  .composer .row .crsv { display:flex; align-items:center; gap:4px; margin-right:auto; font-size:13px; color:var(--muted); cursor:pointer; }
  #review .rvn { margin-left:6px; padding:0 6px; border-radius:9px; background:var(--accent); color:#fff; font-style:normal; font-size:12px; }
  .rvpick { display:flex; flex-direction:column; gap:8px; margin:12px 0 4px; }
  .rvopt { display:flex; align-items:flex-start; gap:8px; cursor:pointer; }
  .rvopt input { margin-top:3px; }
  .rvopt b { display:block; font-weight:600; }
  .rvopt .rvwhy { display:block; font-size:13px; color:var(--muted); }
  .rvopt:has(input:disabled) { opacity:.5; cursor:default; }
  .rvdlg .row .rvdrop { margin-right:auto; }
  .link.danger { color:var(--del-fg); }
  /* Written on an earlier version: says so, and shows the code it was about then. */
  .tout { margin:12px 16px 0; border:1px solid var(--line); border-radius:4px; overflow:hidden; }
  .tout .toh { display:flex; align-items:center; gap:8px; padding:4px 10px; font-size:13px; color:var(--muted); background:var(--side); }
  .tout .toh .pill { flex:none; }
  .tout .toc { margin:0; padding:2px 0; font:12px/18px var(--mono); border-top:1px solid var(--line); overflow-x:auto; }
  .tout .tol { display:flex; white-space:pre; }
  .tout .tol .ton { flex:none; width:44px; padding-right:8px; text-align:right; color:var(--faint); user-select:none; }
  .tout .tol .tot { flex:1; padding-left:8px; unicode-bidi:plaintext; }
  .tout .tol.here { background:var(--accent-bg); }
  .tout .tol.here .ton { box-shadow:inset 3px 0 0 var(--accent); }
  .tout .tom { padding:4px 10px; font-size:12px; color:var(--faint); border-top:1px solid var(--line); }
  /* Comments on a file as a whole: under its name, above its code. */
  .fcs { background:var(--side); border-bottom:1px solid var(--line); }
  .fcs:empty, .fsec.shut .fcs { display:none; }
  .fcs .thread, .fcs .composer { margin:8px 16px; }
  .composer textarea, .nb { unicode-bidi:plaintext; }
  .note { padding:12px 16px; } .note + .note { border-top:1px solid var(--line); }
  .nh { display:flex; align-items:flex-start; gap:8px; font-size:14px; color:var(--muted); margin-bottom:4px; }
  .nh .who { flex:1; min-width:0; padding-top:4px; } .nh b { color:var(--fg); font-weight:600; }
  .nh .av { margin-right:6px; vertical-align:-4px; }
  .nb { overflow-wrap:anywhere; color:var(--fg); }
  /* Markdown, as GitLab shows it: descriptions and comments. */
  .md > :first-child { margin-top:0; } .md > :last-child { margin-bottom:0; }
  .md p, .md ul, .md ol, .md blockquote, .md pre, .md .mdtable { margin:0 0 12px; }
  .md h1, .md h2, .md h3, .md h4, .md h5, .md h6 { margin:20px 0 10px; color:var(--fg); font-weight:600; line-height:1.3; }
  .md h1 { font-size:1.6em; padding-bottom:6px; border-bottom:1px solid var(--line); }
  .md h2 { font-size:1.35em; padding-bottom:4px; border-bottom:1px solid var(--line); }
  .md h3 { font-size:1.15em; } .md h4, .md h5, .md h6 { font-size:1em; }
  .md ul, .md ol { padding-left:24px; } .md li + li { margin-top:2px; } .md li > ul, .md li > ol { margin:2px 0 0; }
  .md li.task { list-style:none; margin-left:-20px; } .md li.task input { margin:0 6px 0 0; vertical-align:-2px; }
  .md code { padding:1px 5px; border-radius:4px; background:var(--hover); font:.9em var(--mono); }
  .md pre { padding:10px 12px; border:1px solid var(--line); border-radius:4px; background:var(--side); overflow:auto; line-height:20px; }
  .md pre code { padding:0; background:none; font-size:13px; white-space:pre; }
  .md blockquote { padding:0 0 0 12px; border-left:3px solid var(--line-strong); color:var(--muted); }
  .md hr { margin:16px 0; border:0; border-top:1px solid var(--line); }
  .md a { color:var(--accent); text-decoration:none; } .md a:hover { text-decoration:underline; }
  .md .mdimg::before { content:"🖼 "; }
  .md .mdtable { overflow:auto; }
  /* Mentions, collapsible sections and suggested changes. */
  .md .mdmention { padding:0 3px; border-radius:4px; background:var(--accent-bg); color:var(--accent); }
  .md details.mddet { margin:0 0 12px; }
  .md details.mddet > summary { cursor:pointer; font-weight:600; }
  .md details.mddet > summary + * { margin-top:8px; }
  .md .mdsug { margin:0 0 12px; overflow:hidden; border:1px solid var(--line); border-radius:4px; }
  .md .mdsugh { padding:4px 10px; border-bottom:1px solid var(--line); background:var(--side); color:var(--muted); font-size:12px; font-weight:600; }
  .md .mdsug pre { margin:0; padding:2px 0; border:0; border-radius:0; background:var(--panel); }
  .md .mdsa { display:block; padding:0 10px; background:var(--add-bg); }
  .md .mdsa::before { content:"+ "; color:var(--add-fg); }
  .md .mdsd { display:block; padding:0 10px; color:var(--muted); font-style:italic; }
  .md table { border-collapse:collapse; } .md th, .md td { padding:6px 10px; border:1px solid var(--line); text-align:left; }
  .md th { background:var(--side); font-weight:600; color:var(--fg); }
  /* A comment's actions (react, edit, more), at the right of its header, like GitLab's. */
  .nact { flex:none; display:flex; gap:2px; margin:0 -6px 0 0; }
  .nbtn { display:inline-flex; align-items:center; justify-content:center; width:28px; height:28px; padding:0; border:0; border-radius:4px;
          background:none; color:var(--muted); cursor:pointer; }
  .nbtn:hover, .nbtn[aria-expanded=true] { background:var(--hover); color:var(--fg); }
  .nbtn svg { fill:none; stroke:currentColor; stroke-width:1.4; stroke-linecap:round; stroke-linejoin:round; }
  .nbtn svg .dot { stroke-width:2.4; }
  /* Resolve thread (✓): green once resolved, like GitLab. */
  .nbtn.rsvic.on { color:var(--pipe-ok); }
  .nbtn.rsvic.on svg circle { fill:var(--pipe-ok); stroke:var(--pipe-ok); }
  .nbtn.rsvic.on svg path { stroke:#fff; stroke-width:1.8; }
  .note :focus-visible, .tfoot :focus-visible, .epick :focus-visible, .nmenu :focus-visible, .cdlg :focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  /* Reactions under a comment: one pill per emoji; yours are blue. */
  .awards { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:8px; }
  .aw { display:inline-flex; align-items:center; gap:4px; height:28px; padding:0 8px; border:1px solid var(--line-strong); border-radius:14px;
        background:var(--panel); color:var(--fg); font:13px var(--sans); cursor:pointer; }
  .aw:hover { background:var(--hover); }
  .aw.me { background:var(--accent-bg); border-color:var(--accent); }
  .aw .e { font-size:15px; line-height:1; }
  .aw .c { color:var(--muted); font-variant-numeric:tabular-nums; } .aw.me .c { color:var(--accent); font-weight:600; }
  .aw:disabled { cursor:default; }
  .awards .nbtn { border-radius:14px; }
  .epick, .nmenu { position:fixed; z-index:30; background:var(--panel); border:1px solid var(--line-strong); border-radius:6px;
                   box-shadow:0 4px 12px rgba(0,0,0,.16); font:14px/20px var(--sans); }
  .epick { display:grid; grid-template-columns:repeat(7, 34px); gap:2px; padding:6px; }
  .epick button { width:34px; height:34px; padding:0; border:0; border-radius:4px; background:none; font-size:20px; line-height:1; cursor:pointer; }
  .epick button:hover { background:var(--hover); }
  .epick button.me { background:var(--accent-bg); }
  .nmenu { display:flex; flex-direction:column; min-width:180px; padding:4px 0; }
  .nmenu button { padding:8px 16px; border:0; background:none; color:var(--fg); font:inherit; text-align:left; cursor:pointer; }
  .nmenu button:hover { background:var(--hover); }
  .nmenu button.danger { color:var(--del-fg); }
  /* Under a thread: the reply box and Resolve thread. */
  .tfoot { display:flex; gap:8px; margin:0 16px 12px; }
  .tfoot .link { flex:1; min-height:32px; padding:0 10px; border:1px solid var(--line-strong); border-radius:4px; background:var(--panel);
                 color:var(--muted); font:inherit; text-align:left; cursor:text; }
  .tfoot .link:hover { text-decoration:none; border-color:var(--input); }
  .thread .composer { margin:0 16px 12px; max-width:none; }
  .thread .note .composer { margin:8px 0 0; }
  .hbtn.danger { background:#dd2b0e; color:#fff; border-color:#c91c00; font-weight:600; }
  .hbtn.danger:hover { background:#c91c00; }
  .cdlg { width:min(480px, 92vw); padding:0; border:1px solid var(--line-strong); border-radius:8px; background:var(--panel); color:var(--fg);
          font:14px/20px var(--sans); box-shadow:0 8px 24px rgba(0,0,0,.24); }
  .cdlg::backdrop { background:rgba(5,5,6,.4); }
  .cdlg h2 { margin:0; padding:16px; border-bottom:1px solid var(--line); font-size:16px; }
  .cdlg p { margin:0; padding:16px; }
  .cdlg .row { display:flex; justify-content:flex-end; gap:8px; padding:12px 16px; border-top:1px solid var(--line); background:var(--side); border-radius:0 0 8px 8px; }
  .composer { padding:12px; display:flex; flex-direction:column; gap:8px; background:var(--side); }
  .composer textarea { width:100%; min-height:72px; resize:vertical; padding:8px 10px; border:1px solid var(--input);
                       border-radius:4px; background:var(--panel); color:var(--fg); font:14px/20px var(--sans); }
  .composer .row { display:flex; gap:8px; align-items:center; justify-content:flex-end; }
  .composer .hint { font-size:12px; color:var(--muted); }
  .composer .err { font-size:12px; color:var(--del-fg); margin-right:auto; }
  /* ── the comment editor, like GitLab's: Write / Preview, the toolbar, suggestions as you type ── */
  .mded { position:relative; border:1px solid var(--input); border-radius:4px; background:var(--panel); }
  .mded:focus-within { border-color:var(--accent); box-shadow:0 0 0 1px var(--accent); }
  .mdhead { display:flex; flex-wrap:wrap; align-items:center; gap:2px 4px; padding:0 6px; border-bottom:1px solid var(--line); }
  .mdtabs { display:flex; margin-right:auto; }
  .mdtab { margin-bottom:-1px; padding:7px 10px 6px; border:0; border-bottom:2px solid transparent; background:none; color:var(--muted);
           font:500 13px var(--sans); cursor:pointer; }
  .mdtab:hover { color:var(--fg); }
  .mdtab[aria-selected="true"] { color:var(--fg); border-bottom-color:var(--accent); }
  .mdtools { display:flex; flex-wrap:wrap; align-items:center; gap:1px; padding:2px 0; }
  .mdtools[hidden] { display:none; }
  .mdtool { display:inline-flex; align-items:center; justify-content:center; gap:4px; min-width:28px; height:28px; padding:0 5px; border:0;
            border-radius:4px; background:none; color:var(--muted); font:13px var(--sans); cursor:pointer; }
  .mdtool:hover { background:var(--hover); color:var(--fg); }
  .mdtool:focus-visible { outline:2px solid var(--accent); outline-offset:-1px; }
  .mdtool svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.4; stroke-linecap:round; stroke-linejoin:round; }
  .mdtool svg .dot { stroke-width:2.6; }
  .mdtool .tg { font:700 14px/1 var(--sans); } .mdtool i.tg { font:italic 600 15px/1 Georgia, serif; } .mdtool s.tg { font-weight:600; }
  .mdsep { width:1px; height:16px; margin:0 4px; background:var(--line); }
  .mded textarea.mdta { display:block; width:100%; min-height:88px; max-height:420px; margin:0; padding:8px 10px; border:0; border-radius:0;
                        box-shadow:none; outline:none; background:transparent; color:var(--fg); font:14px/20px var(--sans); resize:vertical; }
  .mdprev { padding:8px 10px; overflow:auto; font:14px/20px var(--sans); color:var(--fg); }
  .mdprev .mdnone { color:var(--muted); }
  .mdhint { padding:4px 10px; border-top:1px solid var(--line); font-size:12px; color:var(--faint); }
  .mdhint[hidden] { display:none; }
  .mdhint .mdattach { font-size:12px; }
  /* Files dragged over a comment box: it lights up and says what a drop does. */
  .mded.dropping { border-color:var(--accent); box-shadow:0 0 0 2px var(--accent); }
  .mded.dropping::after { content:"Drop files to attach them"; position:absolute; inset:0; z-index:2; display:flex; align-items:center;
    justify-content:center; border-radius:4px; background:color-mix(in srgb, var(--accent) 12%, var(--panel)); color:var(--accent);
    font-weight:600; pointer-events:none; }
  .mdfile { display:none; }
  .acmenu { position:absolute; z-index:70; min-width:220px; max-width:320px; max-height:264px; overflow:auto; margin:0; padding:4px 0;
            list-style:none; border:1px solid var(--line-strong); border-radius:6px; background:var(--panel); box-shadow:0 6px 20px rgba(0,0,0,.18); }
  .acmenu[hidden] { display:none; }
  .acitem { display:flex; align-items:center; gap:8px; padding:5px 10px; font-size:13px; white-space:nowrap; cursor:pointer; }
  .acitem:hover { background:var(--hover); }
  .acitem[aria-selected="true"] { background:var(--accent-bg); }
  .acitem b { overflow:hidden; text-overflow:ellipsis; font-weight:600; }
  .acsub { overflow:hidden; text-overflow:ellipsis; color:var(--muted); }
  .acemoji { font-size:16px; line-height:1; }
  .acsw { flex:none; width:12px; height:12px; border-radius:3px; }
  .acmenu.cmds { max-width:440px; }
  .achint { flex:none; color:var(--faint); font:12px var(--mono); }
  /* ── merge request: pipeline and labels under the title, approvals, the Details panel ── */
  .title .m { display:flex; flex-wrap:wrap; align-items:center; gap:4px 10px; }
  .title .m:empty { display:none; }
  .title .m .pipe { color:inherit; }
  .title .m .pipe.t-ok { color:var(--pipe-ok); } .title .m .pipe.t-bad { color:var(--pipe-bad); } .title .m .pipe.t-run { color:var(--pipe-run); }
  .title .m .pipe.t-wait { color:var(--pipe-wait); } .title .m .pipe.t-neutral { color:var(--pipe-neutral); }
  .pill.appr.ok { color:var(--pipe-ok); border-color:currentColor; }
  .mrside { border:1px solid var(--line); border-radius:4px; background:var(--panel); font-size:14px; }
  .mrside section { padding:14px 16px; border-bottom:1px solid var(--line); }
  .mrside section:last-child { border-bottom:0; }
  .mrside .st { display:flex; align-items:center; justify-content:space-between; margin-bottom:8px; font-weight:600; color:var(--fg); }
  .mrside .st button { border:0; background:none; color:var(--accent); font:inherit; font-weight:500; cursor:pointer; padding:0; }
  .mrside .st button:hover { text-decoration:underline; }
  .mrside .nil { color:var(--muted); }
  .mrside .ppl { display:flex; flex-direction:column; align-items:stretch; gap:6px; }
  .mrside .u { display:flex; align-items:center; gap:8px; min-width:0; }
  .mrside .av { width:24px; height:24px; font-size:12px; }
  .mrside .u .nm { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .mrside .u .un { color:var(--muted); font-family:var(--mono); font-size:11.5px; }
  .mrside .avs { display:flex; flex-wrap:wrap; gap:4px; }
  .mrside .avs .av { width:28px; height:28px; }
  .mrside .labels { display:flex; flex-wrap:wrap; gap:4px; }
  .pick { display:flex; flex-direction:column; gap:6px; }
  .pick input[type=search] { width:100%; min-height:32px; padding:0 10px; border:1px solid var(--input); border-radius:4px; background:var(--panel);
                             color:var(--fg); font:13px var(--sans); }
  .pick ul { list-style:none; margin:0; padding:0; max-height:260px; overflow:auto; border:1px solid var(--line); border-radius:4px; }
  .pick li label { display:flex; align-items:center; gap:8px; padding:6px 8px; cursor:pointer; }
  .pick li label:hover { background:var(--hover); }
  .pick li + li { border-top:1px solid var(--line); }
  .pick .msg { padding:8px; color:var(--muted); }
  .pick .row { display:flex; gap:8px; justify-content:flex-end; }
  .pick .row button { min-height:32px; padding:0 12px; border:1px solid var(--line-strong); border-radius:4px; background:var(--panel); color:var(--fg);
                      font:inherit; cursor:pointer; }
  .pick .row button.primary { background:var(--confirm); color:#fff; border-color:var(--confirm-edge); font-weight:600; }
  .pick .row button:disabled { opacity:.5; cursor:default; }
  /* Reviewer row: state icon and "re-request review" at the end, like GitLab. */
  .mrside .rend { margin-left:auto; flex:none; display:inline-flex; align-items:center; gap:2px; }
  .mrside .rsi { display:inline-flex; color:var(--muted); }
  .mrside .rsi.ok { color:var(--pipe-ok); } .mrside .rsi.bad { color:var(--del-fg); }
  .mrside .rsi svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.4; stroke-linecap:round; stroke-linejoin:round; }
  .mrside .nbtn svg { width:16px; height:16px; }
  .mrside .lnk { border:0; background:none; padding:0; color:var(--accent); font:inherit; cursor:pointer; }
  .mrside .lnk:hover { text-decoration:underline; }
  .mrside .lnk:disabled { color:var(--muted); cursor:default; text-decoration:none; }
  .mrside .mst { color:var(--fg); font-weight:600; text-decoration:none; }
  .mrside a.mst:hover { color:var(--accent); text-decoration:underline; }
  .mrside .un { color:var(--muted); font-size:13px; margin-top:2px; }
  .mrside .sw { display:flex; align-items:center; justify-content:space-between; gap:12px; cursor:pointer; color:var(--fg); }
  .mrside .sw input { appearance:none; -webkit-appearance:none; flex:none; position:relative; width:32px; height:18px; margin:0; border-radius:9px;
                      background:var(--line-strong); cursor:pointer; transition:background .15s; }
  .mrside .sw input::after { content:""; position:absolute; top:2px; left:2px; width:14px; height:14px; border-radius:50%; background:#fff; transition:left .15s; }
  .mrside .sw input:checked { background:var(--confirm); }
  .mrside .sw input:checked::after { left:16px; }
  .mrside .sw input:disabled { opacity:.6; cursor:default; }
  @media (prefers-reduced-motion: reduce) { .mrside .sw input, .mrside .sw input::after { transition:none; } }
  .mrside .cprow { display:flex; align-items:center; gap:8px; min-height:28px; }
  .mrside .cprow + .cprow { margin-top:4px; }
  .mrside .cprow .cl { flex:none; color:var(--muted); font-size:13px; }
  .mrside .cprow .cv { flex:1; min-width:0; text-align:right; font:12.5px var(--mono); color:var(--fg2); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .mrside :focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  .toast { position:fixed; bottom:40px; left:50%; transform:translateX(-50%); max-width:90vw; padding:10px 16px; border-radius:4px;
           background:#1f1e24; color:#fff; font-size:14px; z-index:20; box-shadow:0 4px 12px rgba(0,0,0,.16); }

  /*
   * Changes tab: the code gets the height. The tabs, the title and the actions share one row
   * under the top bar (the author and branches are in the title's tooltip and on the Overview).
   */
  @media (min-width: 801px) {
    body.mr:not(.tab-ov) header.top { display:flex; flex-wrap:wrap; align-items:center; }
    body.mr:not(.tab-ov) .bar1 { flex:1 0 100%; }
    body.mr:not(.tab-ov) .mrtabs { order:1; flex:none; border-top:0; padding:0 0 0 12px; }
    body.mr:not(.tab-ov) .mtab { min-height:40px; }
    body.mr:not(.tab-ov) .bar2 { order:2; flex:1 1 0; min-width:0; align-items:center; gap:4px 12px; padding:4px 16px 4px 12px; }
    body.mr:not(.tab-ov) .title { flex:1 1 380px; flex-direction:row; align-items:center; gap:10px; padding-left:12px; border-left:1px solid var(--line); }
    body.mr:not(.tab-ov) .title .t { flex:0 1 auto; min-width:120px; font-size:15px; line-height:20px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    body.mr:not(.tab-ov) .title .s, body.mr:not(.tab-ov) .title .m .labels { display:none; }
    body.mr:not(.tab-ov) .title .m { flex:none; flex-wrap:nowrap; }
    body.mr:not(.tab-ov) .acts { flex:none; flex-wrap:nowrap; margin-left:auto; }
    body.mr:not(.tab-ov) .acts .hbtn { min-height:28px; }
    body.mr .dbar { min-height:38px; padding-top:3px; padding-bottom:3px; }
  }
  @media (max-width: 800px) {
    .work { grid-template-columns:minmax(0, 1fr); grid-template-rows:auto minmax(0, 1fr); }
    .rz.l { display:none; }
    aside.side { border-right:0; border-bottom:1px solid var(--line); max-height:28vh; }
    .dpane { grid-template-columns:minmax(0, 1fr); grid-template-rows:minmax(60px, 40%) minmax(0, 1fr); }
    .ulist { border-right:0; border-bottom:1px solid var(--line); }
    .what .wl, .what .wf { display:none; }
    .thread, .composer { margin-left:16px; }
    .bar2 { padding:12px 16px; } .dbar { padding-left:16px; }
    .gap .gx { width:auto; padding:0 4px; }
    .gap .gh { padding-left:8px; }
    .keys { display:none; }
  }
${XCODE_STYLE}`;
