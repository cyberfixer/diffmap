import type { Label, Person, Pipeline } from "../../application/ports/merge-request.port.js";

/**
 * Labels in GitLab's colours and pipeline status badges, for the service's pages
 * and the review page alike. BADGE_SCRIPT draws the same things in the browser.
 */

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Where the page loads a profile picture from: diffmap fetches it from GitLab (see /avatar). */
export const avatarSrc = (url: string): string => `/avatar?src=${encodeURIComponent(url)}`;

/** "Sara K" -> "S": one letter, like GitLab's own avatars. */
export function initials(p: Pick<Person, "name" | "username">): string {
  return (p.name || p.username || "?").trim().charAt(0).toUpperCase();
}

/** Which of GitLab's six avatar tints a person gets: always the same one for the same username. */
export function avatarTint(p: Pick<Person, "name" | "username">): number {
  const n = p.username || p.name || "";
  let h = 0;
  for (let i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) >>> 0;
  return h % 6;
}

/**
 * A round profile picture, with the person's initials under it: they show when
 * there is no picture or it can't be loaded (the picture removes itself).
 */
export function avatarHtml(p: Person, extraClass = ""): string {
  const img = p.avatarUrl ? `<img src="${esc(avatarSrc(p.avatarUrl))}" alt="" loading="lazy" onerror="this.remove()">` : "";
  return `<span class="av${extraClass ? ` ${extraClass}` : ""}" title="${esc(`${p.name} (@${p.username})`)}" aria-hidden="true" data-t="${avatarTint(p)}">${esc(initials(p))}${img}</span>`;
}

/** Only plain hex colours go into a style attribute. */
export const safeColor = (c: string, fallback: string): string => (/^#[0-9a-f]{3,8}$/i.test(c) ? c : fallback);

/** A label as GitLab draws it; "scope::value" is split in two like a scoped label. */
export function labelPill(l: Label): string {
  const bg = safeColor(l.color, "#6699cc");
  const fg = safeColor(l.textColor, "#FFFFFF");
  const title = l.description ? ` title="${esc(l.description)}"` : "";
  const cut = l.name.lastIndexOf("::");
  if (cut > 0) {
    return `<span class="gl-label scoped" style="--lb:${bg}"${title}><span class="k" style="background:${bg};color:${fg}">${esc(l.name.slice(0, cut))}</span><span class="v">${esc(l.name.slice(cut + 2))}</span></span>`;
  }
  return `<span class="gl-label" style="background:${bg};color:${fg}"${title}>${esc(l.name)}</span>`;
}

const PIPELINE_TEXT: Record<string, string> = {
  success: "Passed",
  failed: "Failed",
  running: "Running",
  pending: "Pending",
  canceled: "Canceled",
  canceling: "Canceling",
  skipped: "Skipped",
  manual: "Manual",
  created: "Created",
  scheduled: "Scheduled",
  preparing: "Preparing",
  waiting_for_resource: "Waiting",
  waiting_for_callback: "Waiting",
};

/** success, failed, running, waiting or neutral: the colour family of a status. */
export function pipelineTone(status: string): string {
  if (status === "success") return "ok";
  if (status === "failed") return "bad";
  if (status === "running") return "run";
  if (/^(pending|created|scheduled|preparing|waiting_for_resource|waiting_for_callback)$/.test(status)) return "wait";
  return "neutral";
}

const ICONS: Record<string, string> = {
  ok: '<path d="M8 12.5l2.7 2.7L16 9.8"></path>',
  bad: '<path d="M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6"></path>',
  run: '<path d="M12 7v5l3 2"></path>',
  wait: '<path d="M12 7.5v5"></path><path d="M12 16h.01"></path>',
  neutral: '<path d="M8.5 12h7"></path>',
};

export function pipelineText(status: string): string {
  return PIPELINE_TEXT[status] ?? status.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** A pipeline's status as a coloured badge that opens it in GitLab. */
export function pipelineBadge(p: Pipeline, compact = false): string {
  const tone = pipelineTone(p.status);
  const text = pipelineText(p.status);
  return `<a class="pipe t-${tone}${compact ? " compact" : ""}" href="${esc(p.webUrl)}" title="Pipeline #${p.id}: ${esc(text)}" target="_blank" rel="noopener"><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"></circle>${ICONS[tone]}</svg><span${compact ? ' class="sr"' : ""}>${esc(text)}</span></a>`;
}

const LIGHT = "--pipe-ok:#217645; --pipe-bad:#C91C00; --pipe-run:#1F75CB; --pipe-wait:#9E5400; --pipe-neutral:#737278;" +
  " --av0b:#e9f3fc; --av0f:#0b5cad; --av1b:#f4f0ff; --av1f:#5c47a6; --av2b:#ecf4ee; --av2f:#24663b; --av3b:#fdf1dd; --av3f:#8f4700; --av4b:#fcf1ef; --av4f:#a31700; --av5b:#ececef; --av5f:#535158;";
const DARK = "--pipe-ok:#52B87A; --pipe-bad:#F57F6C; --pipe-run:#63A6E9; --pipe-wait:#E9BE74; --pipe-neutral:#A4A3A8;" +
  " --av0b:#0b2c4f; --av0f:#9dc7f1; --av1b:#2c2660; --av1f:#cbbcff; --av2b:#0f3a22; --av2f:#91d4a8; --av3b:#4d2600; --av3f:#f5c48a; --av4b:#4a1c16; --av4f:#fcb5aa; --av5b:#3a383f; --av5f:#dcdcde;";

/** Styles for labels and pipeline badges (both colour themes). */
export const BADGE_STYLE = `
  :root { ${LIGHT} }
  @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${DARK} } }
  :root[data-theme="dark"] { ${DARK} }
  .gl-label { display:inline-flex; align-items:center; max-width:100%; min-height:20px; padding:0 8px; border-radius:999px;
              font-size:12px; font-weight:400; line-height:20px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; vertical-align:middle; }
  .gl-label.scoped { padding:0; border:2px solid var(--lb); background:var(--panel, transparent); gap:0; }
  .gl-label.scoped .k { padding:0 6px 0 7px; line-height:16px; border-radius:999px 0 0 999px; }
  .gl-label.scoped .v { padding:0 7px 0 5px; line-height:16px; color:var(--fg); }
  .labels { display:inline-flex; flex-wrap:wrap; gap:4px; vertical-align:middle; }
  .pipe { display:inline-flex; align-items:center; gap:4px; font-size:12.5px; font-weight:500; text-decoration:none; white-space:nowrap; }
  .pipe:hover span { text-decoration:underline; }
  .pipe svg { width:16px; height:16px; flex:none; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
  .pipe.t-ok { color:var(--pipe-ok); } .pipe.t-bad { color:var(--pipe-bad); } .pipe.t-run { color:var(--pipe-run); }
  .pipe.t-wait { color:var(--pipe-wait); } .pipe.t-neutral { color:var(--pipe-neutral); }
  .pipe.t-run svg circle { stroke-dasharray:42 15; }
  .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
  .av { position:relative; flex:none; display:inline-flex; align-items:center; justify-content:center; width:24px; height:24px;
        border-radius:50%; overflow:hidden; background:var(--hover); color:var(--fg2, var(--muted));
        font-size:12px; font-weight:600; line-height:1; vertical-align:middle; }
  .av[data-t="0"] { background:var(--av0b); color:var(--av0f); } .av[data-t="1"] { background:var(--av1b); color:var(--av1f); } .av[data-t="2"] { background:var(--av2b); color:var(--av2f); } .av[data-t="3"] { background:var(--av3b); color:var(--av3f); } .av[data-t="4"] { background:var(--av4b); color:var(--av4f); } .av[data-t="5"] { background:var(--av5b); color:var(--av5f); }
  .av img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; background:var(--panel); }
  .av.sm { width:20px; height:20px; font-size:11px; }
  .avstack { display:inline-flex; vertical-align:middle; }
  .avstack .av { box-shadow:0 0 0 2px var(--panel); }
  .avstack .av + .av { margin-left:-5px; }`;

/**
 * Browser versions of labelPill and pipelineBadge (window.diffmapBadges), for
 * what the page adds after loading. Kept free of template-literal syntax.
 */
export const BADGE_SCRIPT = `
(function () {
  var TEXT = ${JSON.stringify(PIPELINE_TEXT)};
  var ICONS = ${JSON.stringify(ICONS)};
  function color(c, d) { return /^#[0-9a-f]{3,8}$/i.test(c || '') ? c : d; }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function tone(s) {
    if (s === 'success') return 'ok';
    if (s === 'failed') return 'bad';
    if (s === 'running') return 'run';
    if (/^(pending|created|scheduled|preparing|waiting_for_resource|waiting_for_callback)$/.test(s)) return 'wait';
    return 'neutral';
  }
  function text(s) { return TEXT[s] || (s.charAt(0).toUpperCase() + s.slice(1)).replace(/_/g, ' '); }
  function initials(u) { return (u.name || u.username || '?').trim().charAt(0).toUpperCase(); }
  function tint(u) {
    var h = 0, n = u.username || u.name || '';
    for (var i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) >>> 0;
    return h % 6;
  }
  window.diffmapBadges = {
    /** A round profile picture over the person's initials (shown when there is no picture). */
    avatar: function (u, cls) {
      var e = el('span', 'av' + (cls ? ' ' + cls : ''), initials(u));
      e.title = u.name + ' (@' + u.username + ')';
      e.setAttribute('data-t', String(tint(u)));
      if (u.avatarUrl) {
        var i = document.createElement('img');
        i.alt = ''; i.loading = 'lazy';
        i.onerror = function () { i.remove(); };
        i.src = '/avatar?src=' + encodeURIComponent(u.avatarUrl);
        e.appendChild(i);
      }
      return e;
    },
    label: function (l) {
      var bg = color(l.color, '#6699cc'), fg = color(l.textColor, '#FFFFFF'), cut = l.name.lastIndexOf('::'), e;
      if (cut > 0) {
        e = el('span', 'gl-label scoped');
        e.style.setProperty('--lb', bg);
        var k = el('span', 'k', l.name.slice(0, cut));
        k.style.background = bg; k.style.color = fg;
        e.appendChild(k); e.appendChild(el('span', 'v', l.name.slice(cut + 2)));
      } else {
        e = el('span', 'gl-label', l.name);
        e.style.background = bg; e.style.color = fg;
      }
      if (l.description) e.title = l.description;
      return e;
    },
    pipeline: function (p, compact) {
      var t = tone(p.status), a = el('a', 'pipe t-' + t + (compact ? ' compact' : ''));
      a.href = p.webUrl; a.target = '_blank'; a.rel = 'noopener';
      a.title = 'Pipeline #' + p.id + ': ' + text(p.status);
      a.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"></circle>' + ICONS[t] + '</svg>';
      var s = el('span', compact ? 'sr' : '', text(p.status));
      a.appendChild(s);
      return a;
    }
  };
})();
`;
