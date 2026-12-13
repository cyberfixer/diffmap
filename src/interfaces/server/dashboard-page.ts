import type { StoredReport } from "../../application/link-report.js";
import type { ReviewActivity } from "../../application/use-cases/review-merge-request.js";
import type { RepoCacheUsage } from "../../infrastructure/git/git-repo-cache.js";
import { shell } from "./pages.js";

/** Everything the dashboard shows; also what GET /api/dashboard answers. */
export interface DashboardData {
  now: number;
  startedAt: number;
  hostName: string;
  hostUrl: string;
  mode: "full" | "view";
  node: string;
  memory: { rssBytes: number; heapBytes: number };
  signedIn: number;
  /** Analyses running and waiting for a worker; null when the service does not say. */
  workers: { running: number; waiting: number; max: number; memoryMb: number } | null;
  review: ReviewActivity;
  /** Room the projects' code takes on disk; null when the service does not say. */
  storage: RepoCacheUsage | null;
  counters: { mapsOpened: number; signIns: number };
  /** Whether a project's code can be deleted from disk here. */
  canDeleteCode?: boolean;
  /** The newest lines of the service log, oldest first. */
  log: { at: number; text: string }[];
  /** Reviewers' reports of wrong or missing usages (shapes only), and all of them as text to copy. */
  reports?: { cases: (StoredReport & { summary: string })[]; text: string };
}

/**
 * What the service is doing: analyses running and waiting, the latest ones with
 * their times, memory, code on disk and the log. For the people in ADMIN_USERS
 * only, since it names projects and review titles. It asks for fresh numbers
 * every five seconds. Everything is put on the page as text, never as HTML:
 * titles and project names are written by other people.
 */
export function dashboardPage(data: DashboardData, refPrefix = "!"): string {
  return shell(
    "Dashboard · diffmap",
    `<style>
  .top { display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:4px 16px; margin-bottom:16px; }
  .top h1 { margin:0; }
  .top span { font-size:13px; color:var(--muted); }
  .tiles { display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:12px; margin-bottom:8px; }
  .tile { border:1px solid var(--line); border-radius:4px; padding:14px 16px; background:var(--panel); min-width:0; }
  .tile b { display:block; font-size:24px; line-height:32px; font-weight:600; color:var(--fg); font-variant-numeric:tabular-nums; }
  .tile span { display:block; font-size:14px; color:var(--fg); }
  .tile small { display:block; font-size:13px; color:var(--muted); margin-top:2px; }
  h2 { font-size:16px; font-weight:600; color:var(--fg); margin:28px 0 10px; }
  .scroll { overflow-x:auto; border:1px solid var(--line); border-radius:4px; }
  table { width:100%; border-collapse:collapse; font-size:14px; }
  th, td { text-align:left; padding:10px 12px; border-bottom:1px solid var(--line); white-space:nowrap; vertical-align:top; }
  tr:last-child td { border-bottom:0; }
  th { font-size:13px; font-weight:600; color:var(--muted); background:var(--side); }
  td.num, th.num { text-align:right; font-variant-numeric:tabular-nums; }
  td.wrap { white-space:normal; min-width:180px; overflow-wrap:anywhere; }
  td .sub { display:block; font-size:13px; color:var(--muted); }
  .ok { display:inline-block; padding:0 8px; border-radius:999px; background:color-mix(in srgb, var(--ok) 22%, var(--panel)); color:var(--fg); font-size:12px; font-weight:500; line-height:20px; }
  .bad { color:var(--err); font-weight:500; }
  .empty { padding:16px; color:var(--muted); font-size:14px; }
  .bar { height:6px; border-radius:3px; background:var(--hover); overflow:hidden; margin-top:8px; }
  .bar i { display:block; height:6px; background:var(--confirm); }
  pre { margin:0; padding:12px 16px; max-height:260px; overflow:auto; border:1px solid var(--line); border-radius:4px; background:var(--side); color:var(--fg);
        font:13px/20px 'JetBrains Mono', ui-monospace, monospace; white-space:pre-wrap; overflow-wrap:anywhere; }
  .rhead { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; margin:28px 0 6px; }
  .rhead h2 { margin:0; }
  .rhead h2 span { color:var(--muted); font-weight:400; }
  .ract { display:inline-flex; align-items:center; gap:14px; }
  .cbtn { min-height:32px; padding:0 14px; border:1px solid var(--confirm-edge); border-radius:4px; background:var(--confirm); color:#fff; font:600 14px 'Inter', system-ui, sans-serif; cursor:pointer; }
  .cbtn:hover { background:var(--confirm-edge); }
  .lnk { border:0; background:none; padding:0; color:var(--accent); font:14px 'Inter', system-ui, sans-serif; cursor:pointer; }
  .lnk:hover { text-decoration:underline; }
  .lnk.del { color:var(--err); } .lnk:disabled { color:var(--muted); cursor:default; text-decoration:none; }
  .rnote { margin:0 0 10px; font-size:13px; color:var(--muted); }
  td.case { white-space:pre-line; min-width:360px; font-size:13px; line-height:19px; }
  .foot { display:flex; flex-wrap:wrap; justify-content:space-between; gap:8px 16px; margin-top:28px; padding-top:14px; border-top:1px solid var(--line); font-size:13px; color:var(--muted); }
</style>
<div class="top"><h1>Dashboard</h1><span id="fresh" aria-live="polite"></span></div>
<div class="tiles" id="tiles"></div>
<h2>Now</h2><div id="now"></div>
<h2>Latest analyses</h2><div id="recent"></div>
<h2>Code on disk</h2><div id="disk"></div>
<section id="rsec" hidden>
<div class="rhead"><h2>Linking reports <span id="rcount"></span></h2><span class="ract"><button type="button" class="cbtn" id="rcopy">Copy for Claude</button><button type="button" class="lnk" id="rclear">Clear</button></span></div>
<p class="rnote">Reviewers flag usages that are wrong or missing. Only the shape of each case is kept (languages, kind, parameters, how the call is written and imported), no code, names or paths. Copy them to have the cases fixed.</p>
<div id="reports"></div>
</section>
<h2>Log</h2><pre id="log" tabindex="0" aria-label="Service log"></pre>
<div class="foot"><span id="about"></span><a href="/">Start page</a></div>
<script>
(function () {
  var data = ${JSON.stringify(data).replace(/</g, "\\u003c")};
  var refPrefix = ${JSON.stringify(refPrefix).replace(/</g, "\\u003c")};
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function dur(ms) {
    if (ms < 1000) return Math.round(ms) + ' ms';
    var s = ms / 1000;
    if (s < 60) return (s < 10 ? s.toFixed(1) : Math.round(s)) + ' s';
    var m = Math.floor(s / 60);
    if (m < 60) return m + ' min ' + Math.round(s % 60) + ' s';
    var h = Math.floor(m / 60);
    return h < 48 ? h + ' h ' + (m % 60) + ' min' : Math.floor(h / 24) + ' days';
  }
  function ago(at, now) { return at ? dur(Math.max(0, now - at)) + ' ago' : 'never'; }
  function size(bytes) {
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
    return (bytes / 1024 / 1024 / 1024).toFixed(1) + ' GB';
  }
  function clock(at) { return new Date(at).toLocaleTimeString(); }
  function tile(value, label, note) {
    var t = el('div', 'tile');
    t.appendChild(el('b', '', value));
    t.appendChild(el('span', '', label));
    if (note) t.appendChild(el('small', '', note));
    return t;
  }
  function table(into, heads, rows, empty) {
    into.textContent = '';
    if (!rows.length) { into.appendChild(el('div', 'empty scroll', empty)); return; }
    var wrap = el('div', 'scroll'), t = el('table'), tr = el('tr');
    heads.forEach(function (h) { tr.appendChild(el('th', h[1] || '', h[0])); });
    t.appendChild(tr);
    rows.forEach(function (cells) {
      var r = el('tr');
      cells.forEach(function (c, i) {
        var td = el('td', heads[i][1] || '');
        if (c && c.nodeType) td.appendChild(c); else if (Array.isArray(c)) { td.appendChild(document.createTextNode(c[0])); var sub = el('span', 'sub', c[1]); sub.dir = 'auto'; td.appendChild(sub); } else td.textContent = c;
        r.appendChild(td);
      });
      t.appendChild(r);
    });
    wrap.appendChild(t); into.appendChild(wrap);
  }
  function review(a) { return [a.projectPath + ' ' + refPrefix + a.iid, a.title]; }
  /** How calls were found: exact (TypeScript's compiler, or a CI index), by name, or partly each. */
  function calls(a) {
    if (!a.ok) return '–';
    var x = a.exactness;
    if (!x || !x.total) return a.indexState === 'found' ? 'exact (index)' : '–';
    if (x.exact === x.total) return a.indexState === 'found' ? 'exact (index)' : 'exact';
    if (!x.exact) return 'by name';
    return 'exact in ' + x.exact + ' of ' + x.total + ' files';
  }
  function median(list) {
    if (!list.length) return null;
    var s = list.slice().sort(function (x, y) { return x - y; });
    return s[Math.floor(s.length / 2)];
  }

  function render(d) {
    var r = d.review, w = d.workers, tiles = $('tiles');
    tiles.textContent = '';
    var busy = w ? w.running : r.running.length;
    tiles.appendChild(tile(w ? busy + ' of ' + w.max : String(busy), 'analysing now', w && w.waiting ? w.waiting + ' waiting for a free slot' : 'none waiting'));
    tiles.appendChild(tile(String(r.totals.analysed), 'analyses since start', r.totals.failed ? r.totals.failed + ' failed' : 'none failed'));
    var times = r.recent.filter(function (a) { return a.ok; }).map(function (a) { return a.totalMs; });
    var mid = median(times);
    tiles.appendChild(tile(mid === null ? '–' : dur(mid), 'typical time to a map', times.length ? 'slowest ' + dur(Math.max.apply(null, times)) : 'no analysis yet'));
    tiles.appendChild(tile(String(d.counters.mapsOpened), 'maps opened', r.totals.servedFromMemory + ' without analysing again'));
    tiles.appendChild(tile(size(d.memory.rssBytes), 'memory in use', w ? 'each analysis up to ' + size(w.memoryMb * 1024 * 1024) : ''));
    tiles.appendChild(tile(String(d.signedIn), d.signedIn === 1 ? 'person signed in' : 'people signed in', d.counters.signIns + (d.counters.signIns === 1 ? ' sign-in' : ' sign-ins') + ' since start'));
    if (d.storage) {
      var s = d.storage, t = tile(size(s.totalBytes), 'code on disk', s.maxBytes ? 'limit ' + size(s.maxBytes) : 'no limit');
      if (s.maxBytes) { var bar = el('div', 'bar'), fill = el('i'); fill.style.width = Math.min(100, (s.totalBytes / s.maxBytes) * 100) + '%'; bar.appendChild(fill); t.appendChild(bar); }
      tiles.appendChild(t);
    }

    table($('now'), [['Review'], ['Step'], ['Progress', 'num'], ['Running for', 'num']], r.running.map(function (j) {
      return [review(j), [j.status.step, j.status.detail || ''], typeof j.status.percent === 'number' ? j.status.percent + '%' : '–', dur(d.now - j.status.startedAt)];
    }), 'Nothing is being analysed right now.');

    table($('recent'), [['Review'], ['Finished', 'num'], ['Total', 'num'], ['Getting the code', 'num'], ['Analysing', 'num'], ['Changed files', 'num'], ['Calls'], ['Result']], r.recent.map(function (a) {
      var result = el('span', a.ok ? 'ok' : 'bad', a.ok ? 'Ready' : 'Failed: ' + (a.error || 'unknown error'));
      return [review(a), ago(a.finishedAt, d.now), dur(a.totalMs), dur(a.downloadMs), a.ok ? dur(a.analysisMs) : '–',
        a.ok ? String(a.changedFiles) : '–', calls(a), result];
    }), 'No analysis has finished since the service started.');
    var cells = $('recent').querySelectorAll('td:last-child');
    for (var i = 0; i < cells.length; i++) cells[i].className = 'wrap';

    var heads = [['Project'], ['Size', 'num'], ['Last used', 'num']];
    if (d.canDeleteCode) heads.push(['', 'num']);
    table($('disk'), heads, d.storage ? d.storage.projects.map(function (p) {
      var row = [p.name, size(p.bytes), ago(p.lastUsed, d.now)];
      if (d.canDeleteCode) row.push(deleteButton(p));
      return row;
    }) : [], d.storage ? 'No project has been downloaded yet.' : 'This service does not report its disk use.');

    data = d;
    if (d.reports) {
      $('rsec').hidden = false;
      var rc = d.reports.cases, total = rc.reduce(function (a, c) { return a + c.count; }, 0);
      $('rcount').textContent = total ? '· ' + total + (total === 1 ? ' report, ' : ' reports, ') + rc.length + (rc.length === 1 ? ' case' : ' cases') : '';
      $('rcopy').disabled = !rc.length; $('rclear').hidden = !rc.length;
      table($('reports'), [['Last', 'num'], ['Times', 'num'], ['Case']], rc.map(function (c) {
        return [ago(c.last, d.now), String(c.count), c.summary];
      }), 'No reports yet. Reviewers can flag a usage as wrong, or report a missing one, in the Usages panel of a review.');
      var cs = $('reports').querySelectorAll('td:last-child');
      for (var j = 0; j < cs.length; j++) cs[j].className = 'case';
    }

    var log = $('log'), atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
    log.textContent = d.log.length ? d.log.map(function (l) { return clock(l.at) + '  ' + l.text; }).join('\\n') : 'Nothing logged yet.';
    if (atEnd) log.scrollTop = log.scrollHeight;

    $('about').textContent = d.hostName + ' ' + d.hostUrl + ' · ' + (d.mode === 'full' ? 'full mode' : 'view-only mode') + ' · up ' + dur(d.now - d.startedAt) +
      ' · ' + r.cached + ' of ' + r.maxCached + ' analyses kept in memory · Node ' + d.node;
    $('fresh').textContent = 'Updated ' + clock(Date.now());
  }

  // Delete one project's code from disk: it is downloaded again when someone next opens it.
  var deleting = {};
  function deleteButton(p) {
    var b = el('button', 'lnk del', deleting[p.name] ? 'Deleting…' : 'Delete');
    b.type = 'button';
    b.disabled = !!deleting[p.name];
    b.title = 'Delete the code of ' + p.name + ' from disk';
    b.addEventListener('click', function () {
      if (!window.confirm('Delete the code of ' + p.name + ' (' + size(p.bytes) + ') from disk?\\n\\n' +
        'It is downloaded again the next time someone opens one of its merge requests, which takes a while for a big project.')) return;
      deleting[p.name] = true;
      b.disabled = true; b.textContent = 'Deleting…';
      fetch('/api/dashboard/code/delete', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: p.name }) })
        .then(function (res) { return res.json().catch(function () { return {}; }).then(function (j) { if (!res.ok) throw new Error(j.error || 'HTTP ' + res.status); return j; }); })
        .then(function (j) { delete deleting[p.name]; render(j.dashboard); }, function (e) {
          delete deleting[p.name];
          b.disabled = false; b.textContent = 'Delete';
          window.alert('Could not delete the code of ' + p.name + ': ' + e.message);
        });
    });
    return b;
  }

  // Copy every report as one text, ready to paste; clear them once they are dealt with.
  $('rcopy').addEventListener('click', function () {
    var text = data.reports ? data.reports.text : '', b = this;
    function done() { b.textContent = 'Copied'; setTimeout(function () { b.textContent = 'Copy for Claude'; }, 1600); }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
    function fallback() {
      var t = document.createElement('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
      document.body.appendChild(t); t.select();
      try { document.execCommand('copy'); done(); } catch (e) { /* the text stays selectable in the table */ }
      t.remove();
    }
  });
  $('rclear').addEventListener('click', function () {
    if (!window.confirm('Clear all linking reports? Copy them first if they are not dealt with.')) return;
    fetch('/api/reports/clear', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(function (res) { return res.json(); })
      .then(function () { return fetch('/api/dashboard', { credentials: 'same-origin' }); })
      .then(function (res) { return res.json(); })
      .then(render, function () { /* the next refresh shows it */ });
  });

  function poll() {
    fetch('/api/dashboard', { credentials: 'same-origin' }).then(function (res) {
      if (res.status === 401 || res.status === 403) { location.reload(); return null; }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (d) { if (d) render(d); }).catch(function () {
      $('fresh').textContent = 'Could not refresh; trying again';
    }).then(function () { setTimeout(poll, 5000); });
  }
  render(data);
  setTimeout(poll, 5000);
})();
</script>`,
    1200,
    "page",
  );
}
